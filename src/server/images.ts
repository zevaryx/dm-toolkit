/** Runs image jobs in a child process, and keeps the picture files. */
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import {
  chmod, copyFile, lstat, mkdir, open, readFile, readdir, rm, rmdir, stat, statfs, unlink,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isGoodGrid } from '../shared/grid.ts';
import type { Grid } from '../shared/protocol.ts';
import { codeOf, flushFile, flushFolder, renameHeld } from './files.ts';
import type { ImageJob, ImageJobReply } from './image-job.ts';

export type ImageError = 'not-a-picture' | 'too-many-pixels' | 'damaged' | 'save-failed' | 'cancelled';
const IMAGE_ERRORS: readonly unknown[] = [
  'not-a-picture', 'too-many-pixels', 'damaged', 'save-failed', 'cancelled',
] satisfies ImageError[];

export class ImageFailure extends Error {
  readonly code: ImageError;
  readonly size: { w: number; h: number } | null;
  constructor(code: ImageError, size: { w: number; h: number } | null = null, cause?: unknown) {
    super(`The picture could not be used: ${code}`, { cause });
    this.code = code;
    this.size = size;
  }
}

/** Maps lie on black. A handout is smaller, and white where it is clear, or dark writing would vanish. */
export type PictureUse = 'map' | 'handout' | 'portrait';
/**
 * The part of an upright picture that becomes a portrait, in fractions: `x` of the width, `y` of the height, and
 * `side` of the shorter side. One that reaches past the edge is moved inside.
 */
export interface PortraitSquare { x: number; y: number; side: number }

/** The size is that of picture.jpg. */
export interface PreparedPicture { pictureId: string; widthPx: number; heightPx: number }
export interface Images {
  /**
   * Jobs run one at a time. Rejects with ImageFailure and leaves no files. `file` is copied and
   * stays where it is, so a starter map is prepared from assets/maps in the same way as an upload.
   * A portrait is picture.jpg alone, PORTRAIT_PX square. Without `square` it is the largest one, at the top left.
   */
  prepare(file: string, signal?: AbortSignal, use?: PictureUse, square?: PortraitSquare): Promise<PreparedPicture>;
  /** False if picture.jpg is missing or empty. */
  has(pictureId: string): Promise<boolean>;
  /** `grid` is in picture.jpg pixels. */
  cut(picture: PreparedPicture, grid: Grid): Promise<{ gridId: string; tilePx: number }>;
  read(pictureId: string, file: 'picture.jpg' | 'thumb.jpg'): Promise<Buffer | null>;
  /** One clean JPEG from a .tiles file. */
  cleanTile(pictureId: string, gridId: string, index: number): Promise<Buffer>;
  /** For a picture, or the tiles of one grid, that no map came to use. */
  remove(pictureId: string, gridId?: string): Promise<void>;
  /** Rejects after doing what it can if some files could not be removed. */
  sweep(inUse: { pictureIds: Set<string>; gridIds: Set<string> }): Promise<void>;
  close(): Promise<void>;                          // kills a running job
}

/** Longest side of picture.jpg. */
export const PICTURE_PX = 4096;
/** The same for a handout. A Pi must decode it next to the map. */
export const HANDOUT_PX = 1920;
/** Both sides of a portrait. */
export const PORTRAIT_PX = 384;
/** Long enough to tell PNG, JPEG and WebP apart. */
export const HEAD_BYTES = 12;
export const MIN_TILE_PX = 8;
const MAX_TILE_PX = 48;
/** Pixels of the largest view: 192 x 108 squares, which is 48 x 27 inches at 1/4 scale. */
const MAX_VIEW_PIXELS = 24e6;
const JOB_FILE = fileURLToPath(new URL('./image-job.ts', import.meta.url));
const JOB_TIMEOUT_MS = 60_000;
/** Kept free, so that a full disk does not stop a Hide. */
const KEEP_FREE_BYTES = 500_000_000;
/** More than any job writes besides the copy of the original. */
const JOB_OUTPUT_BYTES = 100_000_000;
const ID = /^[A-Za-z0-9_-]{22}$/;
const TILES_NAME = /^([A-Za-z0-9_-]{22})\.tiles$/;
const PICTURE_FILES: readonly string[] = ['original', 'picture.jpg', 'thumb.jpg'];
const LARGEST_SQUARE: PortraitSquare = { x: 0, y: 0, side: 1 };

export const isPictureId = (id: string): boolean => ID.test(id);
export const newPictureId = (): string => randomBytes(16).toString('base64url');

/** `cellPx` is the larger side of a square in pixels of the original. */
export function tilePxFor(cellPx: number, cols: number, rows: number): number {
  const inView = Math.min(cols, 192) * Math.min(rows, 108);
  const affordable = 8 * Math.floor(Math.sqrt(MAX_VIEW_PIXELS / inView) / 8);
  return Math.max(MIN_TILE_PX, Math.min(MAX_TILE_PX, 8 * Math.ceil(cellPx / 8), affordable));
}

/** By the first bytes, never by name or by what the client says. */
export function looksLikePicture(head: Buffer): boolean {
  const text = head.toString('latin1');
  return text.startsWith('\x89PNG\r\n\x1a\n') || text.startsWith('\xff\xd8\xff') ||
    (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP');
}

/** False if writing this much would leave too little space on the disk. */
export async function hasRoomFor(dir: string, bytes: number): Promise<boolean> {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize - bytes >= KEEP_FREE_BYTES;
}

async function readHead(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function sizeIn(w: unknown, h: unknown, max: number): { w: number; h: number } | null {
  if (typeof w !== 'number' || typeof h !== 'number') return null;
  const good = (v: number): boolean => Number.isSafeInteger(v) && v >= 1 && v <= max;
  return good(w) && good(h) ? { w, h } : null;
}

function isImageError(v: unknown): v is ImageError {
  return IMAGE_ERRORS.includes(v);
}

/** The child has handled an untrusted file, so its reply is not trusted either. */
function checkReply(reply: unknown): ImageJobReply | null {
  if (typeof reply !== 'object' || reply === null || !('ok' in reply)) return null;
  if (reply.ok === true) {
    if (!('widthPx' in reply && 'heightPx' in reply && 'tilePx' in reply)) return null;
    const size = sizeIn(reply.widthPx, reply.heightPx, PICTURE_PX);
    const { tilePx } = reply;
    if (!size || typeof tilePx !== 'number') return null;
    if (tilePx % 8 !== 0 || !(tilePx >= 0 && tilePx <= MAX_TILE_PX)) return null;
    return { ok: true, widthPx: size.w, heightPx: size.h, tilePx };
  }
  if (!('error' in reply) || !isImageError(reply.error)) return null;
  const { error } = reply;
  const size = 'size' in reply && typeof reply.size === 'object' && reply.size !== null &&
    'w' in reply.size && 'h' in reply.size
    ? sizeIn(reply.size.w, reply.size.h, Number.MAX_SAFE_INTEGER)
    : null;
  return { ok: false, error, size };
}

/** Large pictures make the image library write temporary files, so those go to `tempDir` too. */
function jobEnv(tempDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir, UV_THREADPOOL_SIZE: '1' };
  const { SystemRoot } = process.env; // Windows programs do not start without it
  if (SystemRoot !== undefined) env.SystemRoot = SystemRoot;
  return env;
}

/** Settles once the child is gone, so its memory is free and its files are closed. */
function runJob(job: ImageJob, tempDir: string, signal: AbortSignal): Promise<ImageJobReply & { ok: true }> {
  if (signal.aborted) return Promise.reject(new ImageFailure('cancelled'));
  return new Promise((resolve, reject) => {
    const child = fork(JOB_FILE, {
      execArgv: [], env: jobEnv(tempDir), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let reply: unknown = null;
    const kill = (): void => void child.kill('SIGKILL');
    const timer = setTimeout(kill, JOB_TIMEOUT_MS);
    const stopWaiting = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
    };
    signal.addEventListener('abort', kill, { once: true });
    child.on('message', (message) => {
      reply = message;
      kill(); // nothing is left to do, and exiting normally takes longer
    });
    child.on('error', (cause) => {
      if (child.pid !== undefined) return; // `exit` follows
      stopWaiting();
      reject(new Error('The image job could not start.', { cause }));
    });
    child.on('exit', () => {
      stopWaiting();
      const checked = checkReply(reply);
      if (signal.aborted) reject(new ImageFailure('cancelled'));
      else if (!checked) reject(new ImageFailure('damaged')); // it crashed, or was too slow
      else if (!checked.ok) reject(new ImageFailure(checked.error, checked.size));
      else resolve(checked);
    });
    child.send(job, (error) => {
      if (error) kill(); // `exit` reports it
    });
  });
}

/** `dataDir` is ours alone by now: call this after openDb, because it empties data/tmp. */
export function createImages(dataDir: string): Images {
  const tmpDir = join(dataDir, 'tmp');
  const picturesDir = join(dataDir, 'pictures');
  rmSync(tmpDir, { recursive: true, force: true }); // a link is removed, not followed
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  mkdirSync(picturesDir, { recursive: true, mode: 0o700 });

  const closing = new AbortController();
  let last: Promise<void> = Promise.resolve();

  /** One at a time. An abort while waiting rejects at once; later, only after the clean-up. */
  function inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const giveUp = (): void => reject(new ImageFailure('cancelled'));
      signal.addEventListener('abort', giveUp, { once: true });
      last = last.then(async () => {
        signal.removeEventListener('abort', giveUp);
        if (signal.aborted) return giveUp();
        try {
          resolve(await work());
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  /** Gives `work` an empty folder and removes it afterwards. Disk errors become `save-failed`. */
  async function withFolder<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = join(tmpDir, newPictureId());
    try {
      await mkdir(dir, { mode: 0o700 });
      return await work(dir);
    } catch (error) {
      if (error instanceof ImageFailure || !isDiskError(error)) throw error;
      throw new ImageFailure('save-failed', null, error);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** Moves finished files to where they stay, or leaves nothing there. */
  async function keep(from: string, to: string): Promise<void> {
    await renameHeld(from, to);
    try {
      await flushFolder(dirname(to));
    } catch (error) {
      await rm(to, { recursive: true, force: true });
      throw error;
    }
  }

  async function prepare(
    source: string, signal: AbortSignal, use: PictureUse, square: PortraitSquare,
  ): Promise<PreparedPicture> {
    if (!looksLikePicture(await readHead(source))) throw new ImageFailure('not-a-picture');
    const { size } = await stat(source);
    if (!(await hasRoomFor(dataDir, size + JOB_OUTPUT_BYTES))) throw new ImageFailure('save-failed');
    return withFolder(async (dir) => {
      const pictureId = newPictureId();
      const ready = join(dir, 'ready');
      await mkdir(ready, { mode: 0o700 });
      const isPortrait = use === 'portrait';
      const original = join(isPortrait ? dir : ready, 'original'); // that of a portrait is not kept
      await copyFile(source, original);
      await chmod(original, 0o600); // the copy has the mode of the source
      const { widthPx, heightPx } =
        await runJob({ kind: 'prepare', use, square, file: original, outDir: ready }, dir, signal);
      for (const name of isPortrait ? ['picture.jpg'] : PICTURE_FILES) await flushFile(join(ready, name));
      await flushFolder(ready);
      if (signal.aborted) throw new ImageFailure('cancelled');
      await keep(ready, join(picturesDir, pictureId));
      return { pictureId, widthPx, heightPx };
    });
  }

  async function cut(picture: PreparedPicture, grid: Grid): Promise<{ gridId: string; tilePx: number }> {
    const { pictureId, widthPx, heightPx } = picture;
    if (!isPictureId(pictureId) || !isGoodGrid({ w: widthPx, h: heightPx }, grid)) {
      throw new Error('This picture cannot be cut like this.');
    }
    if (!(await hasRoomFor(dataDir, JOB_OUTPUT_BYTES))) throw new ImageFailure('save-failed');
    return withFolder(async (dir) => {
      const gridId = newPictureId();
      const home = join(picturesDir, pictureId);
      const out = join(dir, 'tiles');
      const { tilePx } = await runJob(
        { kind: 'cut', file: join(home, 'original'), out, picture: { widthPx, heightPx }, grid },
        dir, closing.signal,
      );
      if (tilePx < MIN_TILE_PX) throw new ImageFailure('damaged');
      await flushFile(out);
      await keep(out, join(home, `${gridId}.tiles`));
      return { gridId, tilePx };
    });
  }

  /** Removes what is not in use, but only plain files with names this module gives. */
  async function sweepPicture(id: string, inUse: { pictureIds: Set<string>; gridIds: Set<string> }): Promise<void> {
    const dir = join(picturesDir, id);
    const keep = inUse.pictureIds.has(id);
    let left = 0;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const gridId = TILES_NAME.exec(entry.name)?.[1];
      const ours = entry.isFile() && (gridId !== undefined || PICTURE_FILES.includes(entry.name));
      const used = keep && (gridId === undefined || inUse.gridIds.has(gridId));
      if (ours && !used) await unlink(join(dir, entry.name));
      else left += 1;
    }
    if (!keep && left === 0) await rmdir(dir);
  }

  return {
    prepare(file, signal, use = 'map', square = LARGEST_SQUARE) {
      const either = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
      return inTurn(either, () => prepare(file, either, use, square));
    },
    cut: (picture, grid) => inTurn(closing.signal, () => cut(picture, grid)),
    async read(pictureId, file) {
      if (!isPictureId(pictureId)) return null;
      try {
        return await readFile(join(picturesDir, pictureId, file));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return null;
        throw error;
      }
    },
    async has(pictureId) {
      if (!isPictureId(pictureId)) return false;
      const info = await stat(join(picturesDir, pictureId, 'picture.jpg')).catch(() => null);
      return info !== null && info.isFile() && info.size > 0;
    },
    async cleanTile(pictureId, gridId, index) {
      if (!isPictureId(pictureId) || !isPictureId(gridId)) throw new Error('Not a picture id.');
      const file = await open(join(picturesDir, pictureId, `${gridId}.tiles`), 'r');
      try {
        const readAt = async (position: number, length: number): Promise<Buffer> => {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
          if (bytesRead !== length) throw new Error('A tile file is cut short.');
          return buffer;
        };
        const count = (await readAt(0, 4)).readUInt32LE(0) / 4 - 1;
        if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('No such tile.');
        const place = await readAt(index * 4, 8);
        const from = place.readUInt32LE(0);
        const to = place.readUInt32LE(4);
        if (to <= from || to > (await file.stat()).size) throw new Error('A tile file is damaged.');
        return await readAt(from, to - from);
      } finally {
        await file.close();
      }
    },
    async remove(pictureId, gridId) {
      if (!isPictureId(pictureId) || (gridId !== undefined && !isPictureId(gridId))) {
        throw new Error('Not a picture id.');
      }
      const home = join(picturesDir, pictureId);
      await rm(gridId === undefined ? home : join(home, `${gridId}.tiles`), { recursive: true, force: true });
    },
    async sweep(inUse) {
      if (!(await lstat(picturesDir)).isDirectory()) return;
      const failures: unknown[] = [];
      for (const entry of await readdir(picturesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isPictureId(entry.name)) continue; // links are not directories here
        try {
          await sweepPicture(entry.name, inUse);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, 'Some old pictures could not be removed.');
    },
    async close() {
      closing.abort();
      await last;
    },
  };
}

/** The disk is full, or refuses to be written to. */
function isDiskError(error: unknown): boolean {
  return error instanceof Error && 'syscall' in error;
}
