/**
 * QR codes of one kind: bytes, version 4 (33 modules a side), level Q. That holds the longest address
 * for phones, so there are no tables for other sizes. The rules are those of ISO/IEC 18004.
 */
import type { QrCode } from './protocol.ts';
import { emptySet, encodeSet, putSquare } from './squares.ts';

const SIZE = 33;
/** The data is cut into two blocks, each with its own bytes for error correction. */
const BLOCKS = 2;
const BLOCK_BYTES = 24;
const CHECK_BYTES = 26;
/** Four bits for the kind of data and eight for the length take up a byte and a half. */
const MAX_BYTES = BLOCKS * BLOCK_BYTES - 2;
const BYTE_MODE = 0b0100;
const LEVEL_Q = 0b11;
const PAD_BYTES = [0xec, 0x11];
const TIMING = 6;
/** The middles of the three large marks and of the small one. */
const FINDERS = [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]] as const;
const ALIGNMENT = SIZE - 7;

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Row by row. Null: free for data. */
type Modules = (boolean | null)[];

// ---- The bytes

/** In the field of 256 elements that QR codes use. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >> 7) * 0x11d);
    if ((b >> bit) & 1) product ^= a;
  }
  return product;
}

/** The Reed-Solomon polynomial, without its first coefficient, which is 1. */
function makeGenerator(): number[] {
  let generator = [1];
  for (let i = 0, root = 1; i < CHECK_BYTES; i += 1, root = multiply(root, 2)) {
    const times = generator.map((c) => multiply(c, root));
    generator = [...generator, 0].map((c, at) => c ^ (times[at - 1] ?? 0));
  }
  return generator.slice(1);
}
const GENERATOR = makeGenerator();

function checkBytes(block: readonly number[]): number[] {
  let rest = Array<number>(CHECK_BYTES).fill(0);
  for (const byte of block) {
    const factor = byte ^ (rest[0] ?? 0);
    rest = GENERATOR.map((c, i) => (rest[i + 1] ?? 0) ^ multiply(c, factor));
  }
  return rest;
}

function dataBytes(text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > MAX_BYTES) throw new Error(`A code holds ${MAX_BYTES} bytes, not ${bytes.length}.`);
  // Everything after the four bits of the mode is shifted by half a byte. The last half ends the data.
  const parts = [BYTE_MODE, bytes.length, ...bytes, 0];
  const data = parts.slice(1).map((byte, i) => (((parts[i] ?? 0) & 15) << 4) | (byte >> 4));
  for (let i = 0; data.length < BLOCKS * BLOCK_BYTES; i += 1) data.push(PAD_BYTES[i % 2] ?? 0);
  return data;
}

/** One byte of each block in turn: first the data, then the error correction. */
function codeBytes(text: string): number[] {
  const data = dataBytes(text);
  const blocks = Array.from({ length: BLOCKS }, (_, i) => data.slice(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES));
  const interleave = (parts: number[][]): number[] =>
    (parts[0] ?? []).flatMap((_, i) => parts.map((part) => part[i] ?? 0));
  return [...interleave(blocks), ...interleave(blocks.map(checkBytes))];
}

// ---- The square

/** The 15 bits that say level Q and which mask, the highest first. */
export function formatBits(mask: number): string {
  const data = (LEVEL_Q << 3) | mask;
  let rest = data;
  for (let i = 0; i < 10; i += 1) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
  return (((data << 10) | rest) ^ 0x5412).toString(2).padStart(15, '0');
}

function drawFormat(modules: Modules, bits: string): void {
  const put = (x: number, y: number, bit: string | undefined): void => void (modules[y * SIZE + x] = bit === '1');
  for (let i = 0; i < 15; i += 1) {
    const bit = bits[i];
    // Around the mark at the top left, past the timing lines.
    if (i < 8) put(i < 6 ? i : i + 1, 8, bit);
    else put(8, i === 8 ? 7 : 14 - i, bit);
    // Again, up from the bottom left and on to the top right.
    if (i < 7) put(8, SIZE - 1 - i, bit);
    else put(SIZE - 15 + i, 8, bit);
  }
}

/** All that is the same in every code. The places of the format are taken, but not filled in. */
function drawFixed(): Modules {
  const modules = Array<boolean | null>(SIZE * SIZE).fill(null);
  const put = (x: number, y: number, dark: boolean): void => {
    if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) modules[y * SIZE + x] = dark;
  };
  /** Rings around a middle. `light`: which of them are light, by their distance. */
  const rings = (cx: number, cy: number, reach: number, light: readonly number[]): void => {
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        put(cx + dx, cy + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    }
  };
  for (let i = 0; i < SIZE; i += 1) {
    put(i, TIMING, i % 2 === 0);
    put(TIMING, i, i % 2 === 0);
  }
  for (const [x, y] of FINDERS) rings(x, y, 4, [2, 4]);
  rings(ALIGNMENT, ALIGNMENT, 2, [1]);
  drawFormat(modules, '');
  put(8, SIZE - 8, true);
  return modules;
}

/** In pairs of columns from the right, up and down in turn. */
function* freePlaces(fixed: Modules): Generator<number> {
  let up = true;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === TIMING) right -= 1; // the timing line has a column of its own
    for (let i = 0; i < SIZE; i += 1) {
      const y = up ? SIZE - 1 - i : i;
      for (const x of [right, right - 1]) if (fixed[y * SIZE + x] === null) yield y * SIZE + x;
    }
    up = !up;
  }
}

/** How hard the code is to read: long runs, blocks, what looks like a large mark, and too much of one colour. */
function penalty(modules: Modules): number {
  const bits = modules.map((dark) => (dark ? '1' : '0'));
  const rows = Array.from({ length: SIZE }, (_, y) => bits.slice(y * SIZE, (y + 1) * SIZE).join(''));
  const columns = Array.from({ length: SIZE }, (_, x) => rows.map((row) => row[x]).join(''));
  let sum = 0;
  for (const line of [...rows, ...columns]) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) sum += run.length - 2;
    for (let i = 0; i + 11 <= SIZE; i += 1) {
      if (line.startsWith('10111010000', i) || line.startsWith('00001011101', i)) sum += 40;
    }
  }
  for (let y = 1; y < SIZE; y += 1) {
    for (let x = 1; x < SIZE; x += 1) {
      const four = `${rows[y - 1]?.slice(x - 1, x + 1)}${rows[y]?.slice(x - 1, x + 1)}`;
      if (four === '0000' || four === '1111') sum += 3;
    }
  }
  const dark = bits.filter((bit) => bit === '1').length;
  return sum + 10 * Math.floor(Math.abs((dark * 20) / bits.length - 10));
}

/** Of the eight masks the one with the lowest penalty. Throws above 46 bytes. */
export function encodeQr(text: string): QrCode {
  const bytes = codeBytes(text);
  const fixed = drawFixed();
  const places = [...freePlaces(fixed)];
  const [best] = MASKS.map((isTurned, mask) => {
    const modules = [...fixed];
    places.forEach((at, i) => {
      // Past the last byte seven modules are left over. They count as 0.
      const isDark = (((bytes[i >> 3] ?? 0) >> (7 - (i & 7))) & 1) === 1;
      modules[at] = isDark !== isTurned(at % SIZE, Math.floor(at / SIZE));
    });
    drawFormat(modules, formatBits(mask));
    return { modules, penalty: penalty(modules) };
  }).sort((a, b) => a.penalty - b.penalty);
  const set = emptySet(SIZE, SIZE);
  best?.modules.forEach((dark, i) => putSquare(set, SIZE, { col: i % SIZE, row: Math.floor(i / SIZE) }, dark === true));
  return { size: SIZE, modules: encodeSet(set) };
}
