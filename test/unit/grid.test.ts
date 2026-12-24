import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Size } from '../../src/shared/camera.ts';
import {
  countBetween, farCrossing, isGoodGrid, isUneven, matchGrid, numberGrid, pictureToSquare,
  sizeFromName, squareToPicture,
} from '../../src/shared/grid.ts';
import type { Grid, Point } from '../../src/shared/protocol.ts';
import { generator } from './random.ts';

const size = (w: number, h: number): Size => ({ w, h });
const at = (x: number, y: number): Point => ({ x, y });
const grid = (x0: number, y0: number, cellW: number, cellH: number, cols: number, rows: number): Grid =>
  ({ x0, y0, cellW, cellH, cols, rows });

function closeGrid(actual: Grid | null, expected: Grid, tolerance = 1e-4): void {
  assert.ok(actual, 'no grid');
  for (const key of ['x0', 'y0', 'cellW', 'cellH', 'cols', 'rows'] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) <= tolerance, `${key}: ${actual[key]}, not ${expected[key]}`);
  }
}

test('match vectors', () => {
  closeGrid(matchGrid(size(2000, 1100), at(100, 50), at(1950, 1050), 37, 20), grid(0, 0, 50, 50, 40, 22));
  const uneven = matchGrid(size(1000, 800), at(130, 90), at(830, 690), 10, 10);
  closeGrid(uneven, grid(-10, -30, 70, 60, 15, 14));
  assert.ok(uneven && isUneven(uneven));
  closeGrid(matchGrid(size(1000, 700), at(5, 0), at(705, 700), 10, 10), grid(5, 0, 70, 70, 15, 10));
});

test('number vectors', () => {
  closeGrid(numberGrid(size(2000, 1100), 40), grid(0, 0, 50, 50, 40, 22));
  closeGrid(numberGrid(size(2000, 1104), 40), grid(0, 0, 50, 50.1818, 40, 22));
  closeGrid(numberGrid(size(2000, 1120), 40), grid(0, 0, 50, 50, 40, 23));
});

test('unusable marks and numbers give no grid', () => {
  const picture = size(2000, 1100);
  assert.equal(matchGrid(picture, at(100, 50), at(100, 1050), 37, 20), null);
  assert.equal(matchGrid(picture, at(500, 500), at(100, 100), 3, 3), null);
  assert.equal(matchGrid(picture, at(100, 100), at(200, 200), 0, 2), null);
  assert.equal(matchGrid(picture, at(100, 100), at(200, 200), 1.5, 2), null);
  assert.equal(matchGrid(picture, at(100, 100), at(106, 106), 3, 3), null); // cells under 4 px
  for (const across of [0, -1, 1.5, 201, NaN]) assert.equal(numberGrid(picture, across), null);
  assert.equal(numberGrid(size(100, 4000), 10), null); // 400 rows
});

test('isGoodGrid limits', () => {
  const picture = size(1000, 500);
  const good = grid(0, 0, 50, 50, 20, 10);
  assert.ok(isGoodGrid(picture, good));
  assert.ok(isGoodGrid(picture, { ...good, x0: 5 })); // a tenth of a square left uncovered
  for (const bad of [
    { x0: 5.1 }, { cols: 19 }, { cols: 21 }, { x0: -50, cols: 21 }, { cols: 20.5 }, { rows: 0 },
    { cellW: 3.9, cols: 200 }, { cellH: Infinity }, { y0: NaN },
  ]) {
    assert.equal(isGoodGrid(picture, { ...good, ...bad }), false, JSON.stringify(bad));
  }
  assert.ok(isGoodGrid(size(800, 800), grid(0, 0, 4, 4, 200, 200)));
  assert.equal(isGoodGrid(size(804, 804), grid(0, 0, 4, 4, 201, 201)), false);
});

test('squares more than 3% apart are uneven', () => {
  assert.equal(isUneven(grid(0, 0, 100, 103, 1, 1)), false);
  assert.equal(isUneven(grid(0, 0, 103.1, 100, 1, 1)), true);
});

test('square and picture points', () => {
  const g = grid(-10, -30, 70, 60, 15, 14);
  assert.deepEqual(squareToPicture(g, at(2, 2)), at(130, 90));
  assert.deepEqual(pictureToSquare(g, at(130, 90)), at(2, 2));
});

test('the second step counts squares and finds the far crossing', () => {
  const picture = size(2000, 1100);
  const a = at(100, 50);
  const rough = grid(0, 0, 50.4, 49.7, 40, 22);
  const far = farCrossing(picture, a, rough);
  assert.deepEqual(countBetween(a, far, rough), { across: 37, down: 21 });
  assert.ok(far.x <= 2000 && far.x > 2000 - 50.4 && far.y <= 1100 && far.y > 1100 - 49.7);
  assert.deepEqual(countBetween(a, a, rough), { across: 1, down: 1 });
  assert.deepEqual(farCrossing(picture, at(1990, 1090), rough), at(2040.4, 1139.7));
});

test('a size in the file name must fit the picture', () => {
  const picture = size(2000, 1100);
  for (const name of ['cave 40x22.png', 'cave_40X22_v2.png', 'cave 40 × 22.png', '2000x1100 40x22.jpg']) {
    assert.deepEqual(sizeFromName(name, picture), { cols: 40, rows: 22 }, name);
  }
  for (const name of ['cave.png', 'cave 22x40.png', 'cave 40x30.png', 'cave 2000x1100.png', 'cave 0x0.png']) {
    assert.equal(sizeFromName(name, picture), null, name);
  }
});

test('property: square and picture points round-trip', () => {
  const random = generator(4);
  for (let n = 0; n < 500; n++) {
    const g = grid(-random() * 100, -random() * 100, 4 + random() * 200, 4 + random() * 200, 10, 10);
    const p = at(random() * 12000 - 100, random() * 12000 - 100);
    const back = squareToPicture(g, pictureToSquare(g, p));
    assert.ok(Math.hypot(back.x - p.x, back.y - p.y) < 1e-6);
  }
});

test('property: random grids are recovered from two marks', () => {
  const random = generator(5);
  const whole = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
  /** A side with part squares of at least 0.11 at both ends, and two crossings inside it. */
  function side(): { length: number; start: number; cell: number; count: number; a: number; b: number } {
    const cell = 8 + random() * 100;
    const count = whole(4, 60);
    const part = (): number => 0.11 + random() * 0.89;
    const first = part();
    const start = (first - 1) * cell;
    const length = start + (count - 1 + part()) * cell;
    const a = whole(1, count - 2);
    return { length, start, cell, count, a, b: whole(a + 1, count - 1) };
  }
  for (let n = 0; n < 1000; n++) {
    const x = side();
    const y = side();
    const truth = grid(x.start, y.start, x.cell, y.cell, x.count, y.count);
    const found = matchGrid(
      size(x.length, y.length),
      squareToPicture(truth, at(x.a, y.a)),
      squareToPicture(truth, at(x.b, y.b)),
      x.b - x.a,
      y.b - y.a,
    );
    closeGrid(found, truth, 1e-6);
  }
});

test('property: a strip thinner than a tenth of a square is cut off', () => {
  const random = generator(6);
  for (let n = 0; n < 200; n++) {
    const cell = 8 + random() * 100;
    const strip = random() * 0.09 * cell;
    const picture = size(strip + 10 * cell + strip, 10 * cell);
    const found = matchGrid(picture, at(strip + cell, cell), at(strip + 9 * cell, 9 * cell), 8, 8);
    closeGrid(found, grid(strip, 0, cell, cell, 10, 10), 1e-6);
  }
});
