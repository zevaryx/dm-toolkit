import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOKEN_SIZES } from '../../src/shared/protocol.ts';
import {
  countSquares, decodeSet, distanceFt, emptySet, encodeSet, footprint, hasSquare, putSquare,
  sizeInSquares,
} from '../../src/shared/squares.ts';
import { generator } from './random.ts';

test('vector: three squares of a 3 x 3 map', () => {
  const set = emptySet(3, 3);
  for (const [col, row] of [[0, 0], [2, 0], [2, 2]] as const) putSquare(set, 3, { col, row }, true);
  assert.deepEqual([...set], [0x05, 0x01]);
  assert.equal(encodeSet(set), 'BQE=');
  assert.deepEqual(decodeSet('BQE=', 3, 3), set);
  assert.equal(countSquares(set), 3);
});

test('put clears as well as sets, and squares off the map are left alone', () => {
  const set = emptySet(3, 3);
  putSquare(set, 3, { col: 1, row: 1 }, true);
  for (const at of [{ col: 3, row: 0 }, { col: -1, row: 1 }, { col: 0, row: -1 }, { col: 0, row: 50 }]) {
    putSquare(set, 3, at, true);
    assert.equal(hasSquare(set, 3, at), false);
  }
  assert.equal(countSquares(set), 1);
  putSquare(set, 3, { col: 1, row: 1 }, false);
  assert.equal(countSquares(set), 0);
});

test('decode refuses a wrong length, padding bits and text that is not base64', () => {
  for (const bad of ['', 'BQ==', 'BQEA', 'BQE', 'BQF=', 'B?E=', ' BQE=']) {
    assert.equal(decodeSet(bad, 3, 3), null, bad);
  }
  assert.equal(decodeSet('BQM=', 3, 3), null); // bit 9, past the last square
  assert.ok(decodeSet('/w==', 4, 2)); // no padding bits when the squares fill the byte
  for (const size of [0, -1, 1.5, NaN]) assert.equal(decodeSet('AA==', size, 3), null, String(size));
});

test('the largest map is 5000 bytes and 6668 characters', () => {
  const set = emptySet(200, 200);
  assert.equal(set.length, 5000);
  assert.equal(encodeSet(set).length, 6668);
});

test('property: sets survive encoding', () => {
  const random = generator(3);
  for (let n = 0; n < 300; n++) {
    const cols = 1 + Math.floor(random() * 200);
    const rows = 1 + Math.floor(random() * (n < 5 ? 200 : 30));
    const set = emptySet(cols, rows);
    const wanted = new Set<number>();
    const share = random();
    for (let i = 0; i < cols * rows; i++) {
      if (random() >= share) continue;
      wanted.add(i);
      putSquare(set, cols, { col: i % cols, row: Math.floor(i / cols) }, true);
    }
    const back = decodeSet(encodeSet(set), cols, rows);
    assert.ok(back);
    assert.equal(countSquares(back), wanted.size);
    for (let i = 0; i < cols * rows; i++) {
      assert.equal(hasSquare(back, cols, { col: i % cols, row: Math.floor(i / cols) }), wanted.has(i));
    }
  }
});

test('sizes and footprints', () => {
  assert.deepEqual(TOKEN_SIZES.map(sizeInSquares), [1, 1, 1, 2, 3, 4]);
  assert.deepEqual(footprint({ col: 4, row: 7 }, 'tiny'), [{ col: 4, row: 7 }]);
  assert.deepEqual(footprint({ col: 4, row: 7 }, 'large'), [
    { col: 4, row: 7 }, { col: 5, row: 7 }, { col: 4, row: 8 }, { col: 5, row: 8 },
  ]);
  assert.equal(footprint({ col: 0, row: 0 }, 'gargantuan').length, 16);
});

test('distance', () => {
  assert.equal(distanceFt({ from: { col: 2, row: 3 }, to: { col: 9, row: 5 } }), 35);
  assert.equal(distanceFt({ from: { col: 9, row: 5 }, to: { col: 2, row: 3 } }), 35);
  assert.equal(distanceFt({ from: { col: 1, row: 1 }, to: { col: 2, row: 8 } }), 35);
  assert.equal(distanceFt({ from: { col: 1, row: 1 }, to: { col: 1, row: 1 } }), 0);
});
