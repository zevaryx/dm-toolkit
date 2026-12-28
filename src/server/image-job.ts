/**
 * The child process that opens untrusted pictures. It does one job and is then killed by
 * images.ts. It never gets a path or a number that came from a client without a check.
 */
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Sharp, SharpOptions } from 'sharp';
import { LIMITS, TILE_SQUARES } from '../shared/protocol.ts';
import type { Grid } from '../shared/protocol.ts';
import { HANDOUT_PX, PICTURE_PX, PORTRAIT_PX, tilePxFor } from './images.ts';
import type { ImageError, PictureUse, PortraitSquare } from './images.ts';

export type ImageJob =
  | { kind: 'prepare'; use: PictureUse; square: PortraitSquare; file: string; outDir: string }
  | {
    kind: 'cut'; file: string; out: string;
    picture: { widthPx: number; heightPx: number }; grid: Grid;
  };
/** The size of picture.jpg. `tilePx` is 0 for `prepare`. */
export type ImageJobReply =
  | { ok: true; widthPx: number; heightPx: number; tilePx: number }
  | { ok: false; error: ImageError; size: { w: number; h: number } | null };

const CHANNELS = 3;
const THUMB_PX = 160;
const QUALITY = 85;
const BLACK = '#000000';
const WHITE = '#ffffff';
/** As the circle that it is drawn in, or a dark figure on nothing would vanish. */
const GREY = '#555555';
const OPEN: SharpOptions = { limitInputPixels: LIMITS.pixels, failOn: 'error', pages: 1 };

type Done = ImageJobReply & { ok: true };

class JobError extends Error {
  readonly code: ImageError;
  readonly size: { w: number; h: number } | null;
  constructor(code: ImageError, size: { w: number; h: number } | null, cause?: unknown) {
    super(code, { cause });
    this.code = code;
    this.size = size;
  }
}

async function save(path: string, parts: readonly Uint8Array[]): Promise<void> {
  try {
    const file = await open(path, 'wx', 0o600);
    try {
      for (const part of parts) await file.writeFile(part);
    } finally {
      await file.close();
    }
  } catch (error) {
    throw new JobError('save-failed', null, error);
  }
}

/** Upright, in sRGB, 8 bit. */
function openOriginal(file: string, background = BLACK): Sharp {
  return sharp(file, OPEN).autoOrient().flatten({ background }).toColourspace('srgb');
}

/** The size of the upright picture. */
async function checkSize(file: string): Promise<{ w: number; h: number }> {
  const { autoOrient } = await sharp(file, { ...OPEN, limitInputPixels: false }).metadata();
  const { width: w, height: h } = autoOrient;
  if (Math.max(w, h) > LIMITS.sidePx || w * h > LIMITS.pixels) {
    throw new JobError('too-many-pixels', { w, h });
  }
  return { w, h };
}

/** The square is moved inside, since only here is the shape of the picture known. */
async function portrait({ square, file, outDir }: ImageJob & { kind: 'prepare' }): Promise<Done> {
  const { w, h } = await checkSize(file);
  const side = Math.max(1, Math.min(w, h, Math.round(square.side * Math.min(w, h))));
  const place = (at: number, length: number): number => Math.max(0, Math.min(Math.round(at * length), length - side));
  const jpeg = await openOriginal(file, GREY)
    .extract({ left: place(square.x, w), top: place(square.y, h), width: side, height: side })
    .resize({ width: PORTRAIT_PX, height: PORTRAIT_PX })
    .jpeg({ quality: QUALITY })
    .toBuffer();
  await save(join(outDir, 'picture.jpg'), [jpeg]);
  return { ok: true, widthPx: PORTRAIT_PX, heightPx: PORTRAIT_PX, tilePx: 0 };
}

async function prepare({ use, file, outDir }: ImageJob & { kind: 'prepare' }): Promise<Done> {
  await checkSize(file);
  const isHandout = use === 'handout';
  const longest = isHandout ? HANDOUT_PX : PICTURE_PX;
  const { data, info } = await openOriginal(file, isHandout ? WHITE : BLACK)
    .resize({ width: longest, height: longest, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: QUALITY })
    .toBuffer({ resolveWithObject: true });
  const picture = join(outDir, 'picture.jpg');
  await save(picture, [data]);
  const thumb = await sharp(picture)
    .resize({ width: THUMB_PX, height: THUMB_PX, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: QUALITY })
    .toBuffer();
  await save(join(outDir, 'thumb.jpg'), [thumb]);
  return { ok: true, widthPx: info.width, heightPx: info.height, tilePx: 0 };
}

/** Which source pixels one line of tile pixels averages, in one direction. */
interface Span { from: number; weights: number[] }

/**
 * One span for each tile pixel. A source pixel belongs to the square that contains its centre, and
 * a span uses only pixels of its own square, so nothing crosses from a hidden square to the next.
 */
function spansOf(start: number, cell: number, count: number, tilePx: number, length: number): Span[] {
  const spans: Span[] = [];
  const firstOf = (square: number): number => Math.ceil(start + square * cell - 0.5);
  for (let square = 0; square < count; square += 1) {
    const first = firstOf(square);
    const end = firstOf(square + 1);
    for (let i = 0; i < tilePx; i += 1) {
      const a = start + (square + i / tilePx) * cell;
      const b = start + (square + (i + 1) / tilePx) * cell;
      if (cell <= tilePx) {
        const nearest = Math.min(end - 1, Math.max(first, Math.floor((a + b) / 2)));
        spans.push(nearest >= 0 && nearest < length ? { from: nearest, weights: [1] } : { from: 0, weights: [] });
        continue;
      }
      const from = Math.max(first, Math.floor(a));
      const to = Math.min(end, Math.ceil(b));
      const overlaps: number[] = [];
      for (let s = from; s < to; s += 1) overlaps.push(Math.max(0, Math.min(b, s + 1) - Math.max(a, s)));
      const total = overlaps.reduce((sum, w) => sum + w, 0);
      // Outside the picture is black, so those pixels count in the total and add nothing.
      const inside = overlaps.slice(Math.max(0, -from), Math.max(0, length - from));
      spans.push({ from: Math.max(0, from), weights: inside.map((w) => w / total) });
    }
  }
  return spans;
}

/** Adds one source line, shrunk or enlarged across, to `sums`. */
function addLine(source: Uint8Array, offset: number, across: readonly Span[], weight: number, sums: Float32Array): void {
  let out = 0;
  for (const { from, weights } of across) {
    let r = 0;
    let g = 0;
    let b = 0;
    let at = offset + from * CHANNELS;
    for (const w of weights) {
      r += w * (source[at] ?? 0);
      g += w * (source[at + 1] ?? 0);
      b += w * (source[at + 2] ?? 0);
      at += CHANNELS;
    }
    sums[out] = (sums[out] ?? 0) + weight * r;
    sums[out + 1] = (sums[out + 1] ?? 0) + weight * g;
    sums[out + 2] = (sums[out + 2] ?? 0) + weight * b;
    out += CHANNELS;
  }
}

async function cut({ file, out, picture, grid }: ImageJob & { kind: 'cut' }): Promise<Done> {
  await checkSize(file);
  const { data, info } = await openOriginal(file).raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  if (info.channels !== CHANNELS) throw new Error('Expected three channels.');
  const scaleX = info.width / picture.widthPx;
  const scaleY = info.height / picture.heightPx;
  const cellW = grid.cellW * scaleX;
  const cellH = grid.cellH * scaleY;
  const { cols, rows } = grid;
  const tilePx = tilePxFor(Math.max(cellW, cellH), cols, rows);
  const across = spansOf(grid.x0 * scaleX, cellW, cols, tilePx, info.width);
  const down = spansOf(grid.y0 * scaleY, cellH, rows, tilePx, info.height);

  const lineBytes = cols * tilePx * CHANNELS;
  const sums = new Float32Array(lineBytes);
  const tiles: Buffer[] = [];
  for (let top = 0; top < rows; top += TILE_SQUARES) {
    const lines = down.slice(top * tilePx, (top + TILE_SQUARES) * tilePx);
    const band = Buffer.alloc(lines.length * lineBytes);
    lines.forEach(({ from, weights }, y) => {
      sums.fill(0);
      weights.forEach((weight, i) =>
        addLine(data, (from + i) * info.width * CHANNELS, across, weight, sums));
      for (let i = 0; i < lineBytes; i += 1) band[y * lineBytes + i] = Math.round(sums[i] ?? 0);
    });
    for (let left = 0; left < cols; left += TILE_SQUARES) {
      const width = Math.min(TILE_SQUARES, cols - left) * tilePx;
      tiles.push(await sharp(band, { raw: { width: cols * tilePx, height: lines.length, channels: CHANNELS } })
        .extract({ left: left * tilePx, top: 0, width, height: lines.length })
        .jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4' })
        .toBuffer());
    }
  }

  const offsets = Buffer.alloc((tiles.length + 1) * 4);
  let position = offsets.length;
  tiles.forEach((tile, i) => {
    offsets.writeUInt32LE(position, i * 4);
    position += tile.length;
  });
  offsets.writeUInt32LE(position, tiles.length * 4);
  await save(out, [offsets, ...tiles]);
  return { ok: true, ...picture, tilePx };
}

function toReply(error: unknown): ImageJobReply {
  return error instanceof JobError
    ? { ok: false, error: error.code, size: error.size }
    : { ok: false, error: 'damaged', size: null };
}

sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadJpegFile', 'VipsForeignLoadPngFile', 'VipsForeignLoadWebpFile'],
});
sharp.cache(false);
sharp.concurrency(1);
process.umask(0o077);
// The app is gone. A normal exit would wait for the running decode.
process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
process.once('message', (job: ImageJob) => {
  void (job.kind === 'cut' ? cut(job) : job.use === 'portrait' ? portrait(job) : prepare(job))
    .catch(toReply)
    .then((reply) => process.send?.(reply));
});
