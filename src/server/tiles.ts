/**
 * The only pictures a table gets: tiles with the hidden squares blacked out before encoding, each
 * under a random address that dies as soon as the tile is out of date.
 */
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { TILE_SQUARES } from '../shared/protocol.ts';
import { hasSquare } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import type { Images } from './images.ts';

export interface ShownMap {
  mapId: string; pictureId: string; gridId: string;
  cols: number; rows: number; tilePx: number; revealed: SquareSet;
}
export interface Tiles {
  /**
   * Synchronous. Tiles whose mask did not change keep their address. All other old addresses are
   * dead when this returns. A new key for another map or grid. Copies `revealed`: each address owns its
   * fixed mask, picture and grid, so a caller that changes its array later cannot keep one alive.
   */
  show(map: ShownMap): { key: string; tiles: (string | null)[] };
  /** Null for unknown and dead ids alike. Checks again after encoding. */
  get(id: string): Promise<Buffer | null>;
}

const CHANNELS = 3;
const QUALITY = 85;
const MAX_ENCODES = 2;

/** What one address stands for. Never changes. */
interface Tile {
  id: string; pictureId: string; gridId: string; index: number; tilePx: number;
  cols: number;
  /** Row by row, one for each square of the tile. */
  revealed: readonly boolean[];
}

const newId = (): string => randomBytes(16).toString('base64url');

async function encode(images: Pick<Images, 'cleanTile'>, tile: Tile): Promise<Buffer> {
  const clean = await images.cleanTile(tile.pictureId, tile.gridId, tile.index);
  if (tile.revealed.every(Boolean)) return clean;
  const { data, info } = await sharp(clean).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const { cols, tilePx, revealed } = tile;
  if (channels !== CHANNELS || width !== cols * tilePx || height * cols !== revealed.length * tilePx) {
    throw new Error('A tile does not have the expected size.');
  }
  const lineBytes = width * CHANNELS;
  const squareBytes = tilePx * CHANNELS;
  revealed.forEach((isRevealed, i) => {
    if (isRevealed) return;
    const left = (i % cols) * squareBytes;
    const top = Math.floor(i / cols) * tilePx;
    for (let y = top; y < top + tilePx; y += 1) {
      data.fill(0, y * lineBytes + left, y * lineBytes + left + squareBytes);
    }
  });
  return sharp(data, { raw: { width, height, channels: CHANNELS } })
    .jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

export function createTiles(images: Pick<Images, 'cleanTile'>): Tiles {
  // Tiles are JPEGs that image-job.ts made. Nothing else is ever decoded in this process.
  sharp.block({ operation: ['VipsForeignLoad'] });
  sharp.unblock({ operation: ['VipsForeignLoadJpegBuffer'] });
  sharp.cache(false);
  sharp.concurrency(1);

  let shown: { mapId: string; pictureId: string; gridId: string; key: string; tiles: (Tile | null)[] } | null = null;
  const alive = new Map<string, Tile>();
  /** Finished and running encodes. Entries go when their address dies. */
  const encoded = new Map<string, Promise<Buffer | null>>();
  let encoding = 0;
  const waiting: (() => void)[] = [];

  async function encodeInTurn(tile: Tile): Promise<Buffer | null> {
    if (encoding < MAX_ENCODES) encoding += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve)); // takes over a finished one's place
    try {
      return alive.has(tile.id) ? await encode(images, tile) : null;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else encoding -= 1;
    }
  }

  function start(tile: Tile): Promise<Buffer | null> {
    const job = encodeInTurn(tile);
    encoded.set(tile.id, job);
    job.catch(() => encoded.delete(tile.id)); // reported to those who asked; the next request tries again
    return job;
  }

  function tileAt(map: ShownMap, index: number, across: number, old: Tile | null | undefined): Tile | null {
    const left = (index % across) * TILE_SQUARES;
    const top = Math.floor(index / across) * TILE_SQUARES;
    const cols = Math.min(TILE_SQUARES, map.cols - left);
    const rows = Math.min(TILE_SQUARES, map.rows - top);
    const revealed = Array.from({ length: cols * rows }, (_, i) =>
      hasSquare(map.revealed, map.cols, { col: left + (i % cols), row: top + Math.floor(i / cols) }));
    if (!revealed.includes(true)) return null;
    if (old && revealed.every((on, i) => on === old.revealed[i])) return old;
    const { pictureId, gridId, tilePx } = map;
    return { id: newId(), pictureId, gridId, index, tilePx, cols, revealed };
  }

  return {
    show(map) {
      const same = shown?.mapId === map.mapId && shown.pictureId === map.pictureId &&
        shown.gridId === map.gridId ? shown : null;
      const across = Math.ceil(map.cols / TILE_SQUARES);
      const count = across * Math.ceil(map.rows / TILE_SQUARES);
      const tiles = Array.from({ length: count }, (_, i) => tileAt(map, i, across, same?.tiles[i]));
      const { mapId, pictureId, gridId } = map;
      shown = { mapId, pictureId, gridId, key: same?.key ?? newId(), tiles };
      alive.clear();
      for (const tile of tiles) if (tile) alive.set(tile.id, tile);
      for (const id of encoded.keys()) if (!alive.has(id)) encoded.delete(id);
      return { key: shown.key, tiles: tiles.map((tile) => tile?.id ?? null) };
    },
    async get(id) {
      const tile = alive.get(id);
      if (!tile) return null;
      const data = await (encoded.get(id) ?? start(tile));
      return alive.has(id) ? data : null;
    },
  };
}
