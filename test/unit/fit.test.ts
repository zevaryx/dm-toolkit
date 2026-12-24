import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOARD_PX_PER_IN, checkFit, defaultCorners, homography, invert, mapOrigin, mapOverflows,
  project, rescale, sameScreen, toCss, withCorner,
} from '../../src/shared/fit.ts';
import type { Corners, Fit, Point } from '../../src/shared/protocol.ts';

const screen = { w: 1920, h: 1080 };
const corners = (...p: [number, number][]): Corners => {
  const [a, b, c, d] = p.map(([x, y]) => ({ x, y }));
  assert.ok(a && b && c && d);
  return [a, b, c, d];
};
const vector1 = corners([80, 60], [1840, 60], [1840, 1020], [80, 1020]);

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
}
function closePoint(actual: Point, expected: Point, tolerance = 1e-9): void {
  close(actual.x, expected.x, tolerance);
  close(actual.y, expected.y, tolerance);
}

test('vector 1: straight rectangle', () => {
  homography(vector1, 44, 24).forEach((n, i) => close(n, [40, 0, 80, 0, 40, 60, 0, 0, 1][i] ?? NaN));
  defaultCorners(screen, 44, 24).forEach((p, i) => closePoint(p, vector1[i] ?? { x: NaN, y: NaN }));
});

test('vector 2: perspective', () => {
  const h = homography(corners([100, 50], [1360, 40], [1360, 680], [100, 850]), 40, 20);
  h.forEach((n, i) => close(n, [40, 0, 100, 0, 40, 50, 0.00625, 0, 1][i] ?? NaN));
  closePoint(project(h, { x: 20, y: 10 }), { x: 800, y: 400 });
});

test('vector 3: map origin and first square', () => {
  const origin = mapOrigin(44, 24, 40, 22);
  assert.deepEqual(origin, { x: 2, y: 1 });
  const centre = project(homography(vector1, 44, 24), { x: origin.x + 0.5, y: origin.y + 0.5 });
  closePoint(centre, { x: 180, y: 120 });
});

test('vector 4: rescale', () => {
  const size = rescale(44, 24, 9.8, 10);
  assert.ok(size);
  close(size.widthIn, 43.12);
  close(size.heightIn, 24);
});

test('rescale accepts 8 to 12 only', () => {
  assert.ok(rescale(44, 24, 8, 12));
  for (const bad of [7.99, 12.01, 0, NaN, Infinity]) {
    assert.equal(rescale(44, 24, bad, 10), null);
    assert.equal(rescale(44, 24, 10, bad), null);
  }
});

/** Seeded generator (mulberry32), so a failure can be repeated. */
function generator(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function validShapes(count: number): { corners: Corners; widthIn: number; heightIn: number }[] {
  const random = generator(1);
  const near = (x: number, y: number): [number, number] => [
    x + (random() - 0.5) * 500, y + (random() - 0.5) * 300,
  ];
  const shapes = [];
  while (shapes.length < count) {
    const shape = {
      corners: corners(near(400, 250), near(1500, 250), near(1500, 830), near(400, 830)),
      widthIn: 10 + random() * 90,
      heightIn: 10 + random() * 90,
    };
    if (checkFit({ screen, ...shape }) === 'ok') shapes.push(shape);
  }
  return shapes;
}

test('property: marks map to corners, and invert undoes project', () => {
  const random = generator(2);
  for (const { corners: c, widthIn, heightIn } of validShapes(500)) {
    const h = homography(c, widthIn, heightIn);
    const inverse = invert(h);
    const marks = [[0, 0], [widthIn, 0], [widthIn, heightIn], [0, heightIn]] as const;
    marks.forEach(([x, y], i) => closePoint(project(h, { x, y }), c[i] ?? { x: NaN, y: NaN }, 1e-6));
    const pixel = { x: random() * screen.w, y: random() * screen.h };
    closePoint(project(h, project(inverse, pixel)), pixel, 0.001);
  }
});

test('property: crossed and mirrored shapes are rejected', () => {
  for (const { corners: [a, b, c, d], widthIn, heightIn } of validShapes(200)) {
    const bad: Corners[] = [
      [a, c, b, d], [a, b, d, c], // crossed
      [b, a, d, c], [a, d, c, b], // mirrored
    ];
    for (const shape of bad) {
      assert.equal(checkFit({ screen, corners: shape, widthIn, heightIn }), 'corners-cross');
    }
  }
});

test('a shape that puts part of the screen beyond the horizon is rejected', () => {
  // Convex and on screen, but the side edges meet just above the top edge.
  const shape = corners([900, 500], [1020, 500], [1900, 1000], [20, 1000]);
  assert.equal(checkFit({ screen, corners: shape, widthIn: 44, heightIn: 24 }), 'corners-cross');
});

test('checkFit limits and order', () => {
  const fit = { screen, corners: vector1, widthIn: 44, heightIn: 24 };
  assert.equal(checkFit(fit), 'ok');
  assert.equal(checkFit({ ...fit, widthIn: 10, heightIn: 100 }), 'ok');
  for (const bad of [9.99, 100.01, NaN]) {
    assert.equal(checkFit({ ...fit, widthIn: bad }), 'bad-size');
    assert.equal(checkFit({ ...fit, heightIn: bad }), 'bad-size');
  }
  const off = corners([-1, 60], [1840, 60], [1840, 1020], [80, 1020]);
  assert.equal(checkFit({ ...fit, corners: off }), 'out-of-reach');
  assert.equal(checkFit({ ...fit, corners: off, widthIn: 1 }), 'bad-size');
  const edge = corners([0, 0], [1920, 0], [1920, 1080], [0, 1080]);
  assert.equal(checkFit({ ...fit, corners: edge }), 'ok');
  const short = corners([100, 100], [139, 100], [139, 400], [100, 400]);
  assert.equal(checkFit({ ...fit, corners: short }), 'corners-cross');
});

test('default corners always pass the check', () => {
  for (const s of [screen, { w: 1280, h: 720 }, { w: 3840, h: 2160 }, { w: 1024, h: 768 }]) {
    for (const [widthIn, heightIn] of [[44, 24], [10, 10], [100, 100], [100, 10]] as const) {
      const c = defaultCorners(s, widthIn, heightIn);
      assert.equal(checkFit({ screen: s, corners: c, widthIn, heightIn }), 'ok');
    }
  }
});

test('mapOverflows means cut off by the edge of the screen', () => {
  const fit: Fit = { screen, corners: vector1, widthIn: 44, heightIn: 24, savedAt: '' };
  assert.equal(mapOverflows(fit, 40, 22), false);
  assert.equal(mapOverflows(fit, 48, 27), false); // exactly fills the screen
  assert.equal(mapOverflows(fit, 49, 22), true);
  assert.equal(mapOverflows(fit, 40, 28), true);
});

test('toCss lays the matrix out by columns and scales for dpr', () => {
  const h = homography(vector1, 44, 24);
  assert.equal(BOARD_PX_PER_IN, 40);
  assert.equal(toCss(h, 1), 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,80,60,0,1)');
  assert.equal(toCss(h, 2), 'matrix3d(0.5,0,0,0,0,0.5,0,0,0,0,1,0,40,30,0,1)');
});

test('sameScreen allows one pixel each way', () => {
  assert.ok(sameScreen(screen, { w: 1921, h: 1079 }));
  assert.ok(!sameScreen(screen, { w: 1922, h: 1080 }));
  assert.ok(!sameScreen(screen, { w: 1920, h: 1078 }));
});

test('withCorner moves one corner of a copy', () => {
  const to = { x: 1, y: 2 };
  for (const i of [0, 1, 2, 3] as const) {
    const next = withCorner(vector1, i, to);
    assert.deepEqual(next, vector1.map((p, n) => (n === i ? to : p)));
    assert.notEqual(next, vector1);
  }
  assert.deepEqual(vector1[0], { x: 80, y: 60 });
});
