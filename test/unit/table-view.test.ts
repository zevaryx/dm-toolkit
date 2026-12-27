import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homography, project } from '../../src/shared/fit.ts';
import type { Corners, Point } from '../../src/shared/protocol.ts';
import {
  fitsTable, litArea, snapCentre, squareToTable, tableToSquare, videoArea, viewOrigin,
} from '../../src/shared/table-view.ts';
import { generator } from './random.ts';

const corners = (...p: [number, number][]): Corners => {
  const [a, b, c, d] = p.map(([x, y]) => ({ x, y }));
  assert.ok(a && b && c && d);
  return [a, b, c, d];
};
const vector1 = corners([80, 60], [1840, 60], [1840, 1020], [80, 1020]);
const vector2 = corners([100, 50], [1360, 40], [1360, 680], [100, 850]);
const screen = { w: 1920, h: 1080 };

function closePoint(actual: Point, expected: Point, tolerance = 1e-9): void {
  assert.ok(
    Math.hypot(actual.x - expected.x, actual.y - expected.y) <= tolerance,
    `(${actual.x}, ${actual.y}) is not (${expected.x}, ${expected.y})`,
  );
}

test('vectors on fit vector 1', () => {
  const h = homography(vector1, 44, 24);
  const rows = [
    { centre: [20, 11], scale: 1, origin: [2, 1], square: [0, 0], px: [180, 120] },
    { centre: [25, 11], scale: 1, origin: [-3, 1], square: [0, 0], px: [-20, 120] },
    { centre: [20, 11], scale: 0.5, origin: [12, 6.5], square: [0, 0], px: [570, 330] },
    { centre: [20, 11], scale: 2, origin: [-18, -10], square: [19, 10], px: [920, 500] },
  ] as const;
  for (const { centre, scale, origin, square, px } of rows) {
    const found = viewOrigin(44, 24, { x: centre[0], y: centre[1] }, scale);
    closePoint(found, { x: origin[0], y: origin[1] });
    const middle = { x: square[0] + 0.5, y: square[1] + 0.5 };
    closePoint(project(h, squareToTable(found, scale, middle)), { x: px[0], y: px[1] });
  }
});

test('vectors on fit vector 2', () => {
  const h = homography(vector2, 40, 20);
  const origin = viewOrigin(40, 20, { x: 20, y: 11 }, 1);
  closePoint(origin, { x: 0, y: -1 });
  closePoint(project(h, squareToTable(origin, 1, { x: 20, y: 11 })), { x: 800, y: 400 });
  closePoint(project(h, squareToTable(origin, 1, { x: 30, y: 11 })), { x: 1094.737, y: 378.947 }, 0.001);
});

test('lit area of vector 1', () => {
  const lit = litArea({ screen, corners: vector1, widthIn: 44, heightIn: 24 });
  corners([-24, -13.5], [24, -13.5], [24, 13.5], [-24, 13.5])
    .forEach((p, i) => closePoint(lit[i] ?? { x: NaN, y: NaN }, p));
});

test('video area in each corner of vector 1', () => {
  const fit = { screen, corners: vector1, widthIn: 44, heightIn: 24 };
  const close = (actual: Corners, [left, top, right, bottom]: number[]): void => {
    assert.ok(left !== undefined && top !== undefined && right !== undefined && bottom !== undefined);
    corners([left, top], [right, top], [right, bottom], [left, bottom])
      .forEach((p, i) => closePoint(actual[i] ?? { x: NaN, y: NaN }, p, 0.05));
  };
  close(videoArea(fit, 1, 'bottom-right'), [14.7, 8.1, 23.6, 13.1]);
  close(videoArea(fit, 1, 'bottom-left'), [-23.6, 8.1, -14.7, 13.1]);
  close(videoArea(fit, 1, 'top-right'), [14.7, -13.1, 23.6, -8.1]);
  close(videoArea(fit, 1, 'top-left'), [-23.6, -13.1, -14.7, -8.1]);
  // Twice the projector pixels for each CSS pixel.
  close(videoArea(fit, 2, 'top-left'), [-23.2, -12.7, -5.4, -2.7]);
});

test('fitsTable', () => {
  const lit = litArea({ screen, corners: vector1, widthIn: 44, heightIn: 24 });
  assert.ok(fitsTable(lit, 40, 22));
  assert.ok(fitsTable(lit, 48, 27)); // exactly fills the screen
  assert.equal(fitsTable(lit, 49, 22), false);
  assert.equal(fitsTable(lit, 40, 28), false);
  // With perspective the lit area is not a rectangle.
  const slanted = litArea({ screen, corners: vector2, widthIn: 40, heightIn: 20 });
  assert.ok(fitsTable(slanted, 30, 16));
  assert.equal(fitsTable(slanted, 80, 16), false);
});

test('snapCentre moves in whole squares from the middle and stays on the map', () => {
  assert.deepEqual(snapCentre({ x: 23.4, y: 10.6 }, 40, 22), { x: 23, y: 11 });
  assert.equal(snapCentre({ x: 23.4, y: 0 }, 41, 22).x, 23.5);
  assert.equal(snapCentre({ x: -5, y: 0 }, 41, 22).x, 0.5);
  assert.deepEqual(snapCentre({ x: 1e9, y: -1e9 }, 40, 22), { x: 40, y: 0 });
  assert.deepEqual(snapCentre({ x: 7, y: 7 }, 1, 1), { x: 0.5, y: 0.5 });
});

test('property: table and square points round-trip', () => {
  const random = generator(7);
  for (let n = 0; n < 500; n++) {
    const scale = 0.25 + random() * 1.75;
    const origin = viewOrigin(44, 24, { x: random() * 200, y: random() * 200 }, scale);
    const s = { x: random() * 200, y: random() * 200 };
    closePoint(tableToSquare(origin, scale, squareToTable(origin, scale, s)), s, 1e-9);
  }
});
