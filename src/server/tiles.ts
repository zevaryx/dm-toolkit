/** PLACEHOLDER with the interface from the design. Replaced by the real file on merge. */
import { randomBytes } from 'node:crypto';
import { TILE_SQUARES } from '../shared/protocol.ts';
import { hasSquare } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import type { Images } from './images.ts';

export interface ShownMap {
  mapId: string; pictureId: string; gridId: string;
  cols: number; rows: number; tilePx: number; revealed: SquareSet;
}
export interface Tiles {
  show(map: ShownMap): { key: string; tiles: (string | null)[] };
  get(id: string): Promise<Buffer | null>;
}

const newId = (): string => randomBytes(16).toString('base64url');

/** Gives addresses as designed, but serves no pictures. */
export function createTiles(_images: Pick<Images, 'cleanTile'>): Tiles {
  let shown = '';
  let key = '';
  let live: { mask: string; id: string | null }[] = [];
  return {
    show(map) {
      const now = `${map.mapId} ${map.pictureId} ${map.gridId}`;
      if (now !== shown) {
        shown = now;
        key = newId();
        live = [];
      }
      const next: typeof live = [];
      for (let top = 0; top < map.rows; top += TILE_SQUARES) {
        for (let left = 0; left < map.cols; left += TILE_SQUARES) {
          let mask = '';
          for (let row = top; row < Math.min(map.rows, top + TILE_SQUARES); row += 1) {
            for (let col = left; col < Math.min(map.cols, left + TILE_SQUARES); col += 1) {
              mask += hasSquare(map.revealed, map.cols, { col, row }) ? '1' : '0';
            }
          }
          const old = live[next.length];
          next.push(old?.mask === mask ? old : { mask, id: mask.includes('1') ? newId() : null });
        }
      }
      live = next;
      return { key, tiles: live.map((tile) => tile.id) };
    },
    get: () => Promise.resolve(null),
  };
}
