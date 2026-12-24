import assert from 'node:assert/strict';
import { test } from 'node:test';
import { panBy, toPicture, toScreen, wholeMap, zoomAt } from '../../src/shared/camera.ts';
import type { Camera } from '../../src/shared/camera.ts';
import { generator } from './random.ts';

const view = { w: 800, h: 600 };
const picture = { w: 2000, h: 1100 };

test('vectors', () => {
  const whole = wholeMap(view, picture);
  assert.deepEqual(whole, { x: 1000, y: 550, zoom: 0.4 });
  assert.deepEqual(toScreen(whole, view, { x: 0, y: 0 }), { x: 0, y: 80 });
  assert.deepEqual(zoomAt(whole, view, picture, { x: 0, y: 80 }, 2), { x: 500, y: 275, zoom: 0.8 });
  assert.equal(panBy(whole, 100, 0, picture).x, 750);
});

test('panning keeps the middle of the view on the picture', () => {
  const whole = wholeMap(view, picture);
  assert.deepEqual(panBy(whole, 1e6, -1e6, picture), { x: 0, y: 1100, zoom: 0.4 });
});

test('zoom stays between the whole map and 8', () => {
  const whole = wholeMap(view, picture);
  const middle = { x: 400, y: 300 };
  assert.equal(zoomAt(whole, view, picture, middle, 0.5).zoom, 0.4);
  assert.equal(zoomAt(whole, view, picture, middle, 1000).zoom, 8);
  // A tiny picture already fills the view at more than 8.
  const tiny = { w: 40, h: 30 };
  assert.equal(wholeMap(view, tiny).zoom, 20);
  assert.equal(zoomAt(wholeMap(view, tiny), view, tiny, middle, 2).zoom, 20);
  assert.equal(zoomAt(wholeMap(view, tiny), view, tiny, middle, 0.1).zoom, 20);
});

test('property: screen points round-trip, and zoom holds the point under the pointer', () => {
  const random = generator(8);
  for (let n = 0; n < 500; n++) {
    const camera: Camera = { x: random() * 2000, y: random() * 1100, zoom: 0.4 + random() * 4 };
    const p = { x: random() * 2000, y: random() * 1100 };
    const back = toPicture(camera, view, toScreen(camera, view, p));
    assert.ok(Math.hypot(back.x - p.x, back.y - p.y) < 1e-9);

    const at = { x: random() * 800, y: random() * 600 };
    const held = toPicture(camera, view, at);
    const next = zoomAt(camera, view, picture, at, 0.5 + random() * 2);
    // At the edge the centre is clamped, and the point then slides.
    if (next.x > 0 && next.x < 2000 && next.y > 0 && next.y < 1100) {
      const now = toScreen(next, view, held);
      assert.ok(Math.hypot(now.x - at.x, now.y - at.y) < 1e-6);
    }
  }
});
