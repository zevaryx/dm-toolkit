import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QrCode } from '../../src/shared/protocol.ts';
import { encodeQr, formatBits } from '../../src/shared/qr.ts';
import { decodeSet, hasSquare } from '../../src/shared/squares.ts';
import { qrSide } from '../../src/web/common/qr-picture.ts';
import { generator } from './random.ts';
import { readQr } from './read-qr.ts';

const MODULE_PX = 4;
const QUIET = 4;
const LONGEST = 'http://192.168.100.200:65534/play#K7QF2M9A';

function darkAt({ size, modules }: QrCode): (col: number, row: number) => boolean {
  const set = decodeSet(modules, size, size);
  assert.ok(set);
  return (col, row) => col < size && row < size && hasSquare(set, size, { col, row });
}

function read(code: QrCode): string | null {
  const isDark = darkAt(code);
  const side = (code.size + 2 * QUIET) * MODULE_PX;
  const pixels = new Uint8Array(side * side * 4).fill(255);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      if (isDark(Math.floor(x / MODULE_PX) - QUIET, Math.floor(y / MODULE_PX) - QUIET)) {
        pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
      }
    }
  }
  return readQr(pixels, side, side);
}

/** Both copies of the format, the highest bit first. */
function formats(code: QrCode): [string, string] {
  const isDark = darkAt(code);
  const end = code.size - 1;
  const bits = (places: [number, number][]): string => places.map(([col, row]) => (isDark(col, row) ? '1' : '0')).join('');
  return [
    bits([...[0, 1, 2, 3, 4, 5, 7, 8].map((col): [number, number] => [col, 8]),
      ...[7, 5, 4, 3, 2, 1, 0].map((row): [number, number] => [8, row])]),
    bits([...[0, 1, 2, 3, 4, 5, 6].map((i): [number, number] => [8, end - i]),
      ...[7, 6, 5, 4, 3, 2, 1, 0].map((i): [number, number] => [end - i, 8])]),
  ];
}

/** One to four bytes each, printable or not. */
const LETTERS = [...'abcXYZ0189 :/#.-_%&"\\\n\u0000', 'é', 'ß', 'Ж', '€', '語', '🐉'];

test('200 random texts of 1 to 46 bytes are read by another program', () => {
  const random = generator(5);
  const masks = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const length = 1 + (i % 46);
    let text = '';
    while (Buffer.byteLength(text) < length) {
      const letter = LETTERS[Math.floor(random() * LETTERS.length)] ?? '';
      text += Buffer.byteLength(text + letter) <= length ? letter : 'a';
    }
    const code = encodeQr(text);
    assert.equal(code.size, 33);
    assert.equal(read(code), text, JSON.stringify(text));
    const [one, other] = formats(code);
    assert.equal(one, other);
    masks.add(one);
  }
  const known = Array.from({ length: 8 }, (_, mask) => formatBits(mask));
  assert.ok([...masks].every((bits) => known.includes(bits)));
  assert.ok(masks.size > 1, 'the mask depends on the text');
});

test('the longest address fits, and 47 bytes throw', () => {
  assert.equal(Buffer.byteLength(LONGEST), 42);
  assert.equal(read(encodeQr(LONGEST)), LONGEST);
  assert.deepEqual(encodeQr(LONGEST), encodeQr(LONGEST));
  assert.equal(read(encodeQr('x'.repeat(46))), 'x'.repeat(46));
  assert.throws(() => encodeQr('x'.repeat(47)), /46 bytes/);
  assert.throws(() => encodeQr(`${'x'.repeat(45)}é`), /46 bytes/, 'bytes count, not letters');
});

test('the format bits of level Q', () => {
  assert.equal(formatBits(0), '011010101011111');
  assert.equal(formatBits(7), '010101111101101');
  assert.equal(new Set(Array.from({ length: 8 }, (_, mask) => formatBits(mask))).size, 8);
});

test('qrSide: the largest side with whole screen pixels for each module', () => {
  const code = encodeQr(LONGEST);
  assert.equal(qrSide(code, 768 / 3, 1), 41 * 6);
  assert.equal(qrSide(code, 1080 / 3, 1), 41 * 8);
  assert.equal(qrSide(code, 41 * 6, 1), 41 * 6, 'a side that fits exactly');
  assert.equal(qrSide(code, 220, 2), (41 * 10) / 2);
  for (const dpr of [0.8, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.625, 3]) {
    for (let max = 60; max < 500; max += 7) {
      const side = qrSide(code, max, dpr);
      const px = (side * dpr) / 41;
      assert.ok(side <= max && Math.abs(px - Math.round(px)) < 1e-6, `${max} at ${dpr}`);
      assert.ok(((px + 1) * 41) / dpr > max, `one more pixel would fit: ${max} at ${dpr}`);
    }
    for (let px = 1; px < 20; px += 1) {
      assert.ok(Math.abs(qrSide(code, (px * 41) / dpr, dpr) - (px * 41) / dpr) < 1e-6, `${px} px at ${dpr}`);
    }
  }
  assert.equal(qrSide(code, 30, 1), 30, 'too small for one pixel each');
});
