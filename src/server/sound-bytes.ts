/** Careful reading of an untrusted file, and the list of changes that clean it. */
import { setImmediate as nextTurn } from 'node:timers/promises';

/** Bytes to put in place of as many others: these, or zeros. */
export type Patch = { at: number; bytes: Uint8Array } | { at: number; zero: number };
export class SoundRefused extends Error {
  readonly code: 'not-a-sound' | 'damaged';
  constructor(code: 'not-a-sound' | 'damaged') {
    super(`The sound could not be used: ${code}`);
    this.code = code;
  }
}
/** `read` gives fewer bytes at the end of the file. */
export interface Bytes { size: number; read(at: number, length: number): Promise<Buffer> }

/** The most that is read, or worked on, before others get a turn. */
export const PIECE = 64 * 1024;
/** Boxes, chunks, gaps or pages. */
export const MAX_PARTS = 10_000;
const TIME_MS = 10_000;
/** Codecs add a little at both ends, which is much of a short sound. */
const SLACK_MS = 100;

export function must(ok: boolean): asserts ok {
  if (!ok) throw new SoundRefused('damaged');
}

/** Whether a length the file declares fits the one its audio data has. */
export function agrees(declaredMs: number, actualMs: number): boolean {
  return Math.abs(declaredMs - actualMs) <= actualMs * 0.1 + SLACK_MS;
}

export interface Reader {
  readonly size: number;
  /** Exactly this many bytes, at most PIECE. The file is damaged if it ends before. */
  bytes(at: number, length: number): Promise<Buffer>;
  /** A copy of a longer part. The caller limits the length. */
  part(at: number, length: number): Promise<Buffer>;
  /** Lets others run, and stops if this takes too long or is not wanted any more. */
  pause(): Promise<void>;
}

export function createReader(file: Bytes, signal: AbortSignal): Reader {
  const { size } = file;
  const end = performance.now() + TIME_MS;
  let start = 0;
  let piece: Buffer = Buffer.alloc(0);

  const reader: Reader = {
    size,
    async bytes(at, length) {
      must(at >= 0 && length <= PIECE && at + length <= size);
      if (at < start || at + length > start + piece.length) {
        await reader.pause();
        piece = await file.read(at, Math.min(PIECE, size - at));
        start = at;
        must(piece.length >= length);
      }
      return piece.subarray(at - start, at - start + length);
    },
    async part(at, length) {
      const whole = Buffer.alloc(length);
      for (let done = 0; done < length; done += PIECE) {
        whole.set(await reader.bytes(at + done, Math.min(PIECE, length - done)), done);
      }
      return whole;
    },
    async pause() {
      await nextTurn();
      signal.throwIfAborted();
      must(performance.now() < end);
    },
  };
  return reader;
}

export interface Patches {
  readonly list: Patch[];
  put(at: number, bytes: Uint8Array): void;
  /** Joined to the zeros just before it. */
  zero(at: number, length: number): void;
}

export function createPatches(): Patches {
  const list: Patch[] = [];
  return {
    list,
    put: (at, bytes) => void list.push({ at, bytes }),
    zero(at, length) {
      if (length <= 0) return;
      const last = list.at(-1);
      if (last && 'zero' in last && last.at + last.zero === at) last.zero += length;
      else list.push({ at, zero: length });
    },
  };
}
