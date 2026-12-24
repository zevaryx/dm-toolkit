/** Sets of grid squares, token footprints and distance. */
import type { Measure, Square, TokenSize } from './protocol.ts';

/** One bit per square, row by row: square i is bit `i & 7` of byte `i >> 3`. */
export type SquareSet = Uint8Array;

const FEET_PER_SQUARE = 5;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function emptySet(cols: number, rows: number): SquareSet {
  return new Uint8Array(Math.ceil((cols * rows) / 8));
}

/** -1 for a square left, right or above the map, which would otherwise wrap into another row. */
function indexOf(cols: number, { col, row }: Square): number {
  return col >= 0 && col < cols && row >= 0 ? row * cols + col : -1;
}

export function hasSquare(set: SquareSet, cols: number, at: Square): boolean {
  const i = indexOf(cols, at);
  return i >= 0 && ((set[i >> 3] ?? 0) & (1 << (i & 7))) !== 0;
}

/** `at` must be on the map: the set does not know how many rows it has. */
export function putSquare(set: SquareSet, cols: number, at: Square, on: boolean): void {
  const i = indexOf(cols, at);
  const byte = set[i >> 3];
  if (i < 0 || byte === undefined) return;
  const bit = 1 << (i & 7);
  set[i >> 3] = on ? byte | bit : byte & ~bit;
}

export function countSquares(set: SquareSet): number {
  let count = 0;
  for (const byte of set) {
    for (let rest = byte; rest !== 0; rest &= rest - 1) count += 1;
  }
  return count;
}

export function encodeSet(set: SquareSet): string {
  // btoa rather than Buffer: the pages use this too.
  return btoa(String.fromCharCode(...set));
}

/** Null unless `text` is exactly what encodeSet gives for a map of this size. */
export function decodeSet(text: string, cols: number, rows: number): SquareSet | null {
  const squares = cols * rows;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return null;
  const length = Math.ceil(squares / 8);
  if (text.length !== 4 * Math.ceil(length / 3) || !BASE64.test(text)) return null;
  const set = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  // atob ignores the spare bits of the last character.
  if (set.length !== length || encodeSet(set) !== text) return null;
  const used = squares & 7;
  if (used !== 0 && (set[length - 1] ?? 0) >> used !== 0) return null;
  return set;
}

/** Squares along each side. Tiny covers 1. */
export function sizeInSquares(size: TokenSize): 1 | 2 | 3 | 4 {
  switch (size) {
    case 'tiny':
    case 'small':
    case 'medium': return 1;
    case 'large': return 2;
    case 'huge': return 3;
    case 'gargantuan': return 4;
  }
}

/** The squares a token covers, row by row. `at` is its top left square. */
export function footprint(at: Square, size: TokenSize): Square[] {
  const side = sizeInSquares(size);
  return Array.from({ length: side * side }, (_, i) => ({
    col: at.col + (i % side),
    row: at.row + Math.floor(i / side),
  }));
}

/** 5 ft a square, diagonals included. */
export function distanceFt({ from, to }: Measure): number {
  return FEET_PER_SQUARE * Math.max(Math.abs(to.col - from.col), Math.abs(to.row - from.row));
}
