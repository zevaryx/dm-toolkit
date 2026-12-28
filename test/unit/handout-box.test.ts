import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minLetterPx, pictureBox, textBoxes, textPlaces } from '../../src/shared/handout-box.ts';
import type { Box } from '../../src/shared/handout-box.ts';
import type { ScreenCorner } from '../../src/shared/protocol.ts';

const HD = { w: 1920, h: 1080 };
const WIDE = { w: 1600, h: 900 };
const CORNERS: ScreenCorner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];

/** Within 0.05 px, as the vectors are rounded. */
function close(actual: Box, [left, top, w, h]: [number, number, number, number]): void {
  const expected = { left, top, w, h };
  for (const key of ['left', 'top', 'w', 'h'] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) <= 0.05, `${key}: ${JSON.stringify(actual)}`);
  }
}

test('the vectors', () => {
  close(pictureBox(HD, WIDE, 0, null), [71.1, 40, 1777.8, 1000]);
  close(pictureBox(HD, WIDE, 0, 'bottom-right'), [40, 127.1, 1468, 825.75]);
  close(pictureBox(HD, WIDE, 90, 'bottom-right'), [492.75, 40, 562.5, 1000]);
  const free = textBoxes(HD, null);
  close(free.upper, [40, 40, 1840, 480]);
  close(free.lower, [40, 560, 1840, 480]);
  const besideVideo = textBoxes(HD, 'bottom-left');
  close(besideVideo.upper, [412, 40, 1468, 480]);
  close(besideVideo.lower, [412, 560, 1468, 480]);
  assert.equal(minLetterPx(HD), 30);
});

test('a wide picture goes above or below the video, and half a turn changes nothing', () => {
  const strip = { w: 4000, h: 500 };
  close(pictureBox(HD, strip, 0, 'bottom-right'), [40, 317, 1840, 230]);
  close(pictureBox(HD, strip, 180, 'top-left'), [40, 533, 1840, 230]);
  close(pictureBox(HD, strip, 270, 'top-left'), [1083.5, 40, 125, 1000]);
  assert.deepEqual(pictureBox(HD, WIDE, 180, 'top-left'), pictureBox(HD, WIDE, 0, 'top-left'));
});

test('everything stays 40 px clear of the edges and of the video in each corner', () => {
  const screens = [HD, { w: 1024, h: 768 }, { w: 1080, h: 1920 }, { w: 3840, h: 2160 }];
  const pictures = [WIDE, { w: 900, h: 1600 }, { w: 10, h: 10 }, { w: 1920, h: 200 }];
  for (const screen of screens) {
    for (const corner of CORNERS) {
      const left = corner.endsWith('left') ? 16 : screen.w - 16 - 356;
      const top = corner.startsWith('top') ? 16 : screen.h - 16 - 200;
      const boxes = pictures.flatMap((picture) => ([0, 90] as const).map((turn) => pictureBox(screen, picture, turn, corner)));
      const { upper, lower } = textBoxes(screen, corner);
      for (const b of [...boxes, upper, lower]) {
        const words = `${JSON.stringify(screen)} ${corner} ${JSON.stringify(b)}`;
        const slack = 40 - 1e-6;
        assert.ok(b.w > 0 && b.h > 0, words);
        assert.ok(b.left >= slack && b.top >= slack, words);
        assert.ok(b.left + b.w <= screen.w - slack && b.top + b.h <= screen.h - slack, words);
        assert.ok(b.left + b.w <= left - slack || b.left >= left + 356 + slack
          || b.top + b.h <= top - slack || b.top >= top + 200 + slack, words);
      }
    }
  }
});

test('for both long sides a text lies there twice; once, it has the whole free area', () => {
  for (const corner of [null, ...CORNERS]) {
    const { upper, lower } = textBoxes(HD, corner);
    assert.deepEqual(textPlaces(HD, corner, true), [{ box: upper, isTurned: true }, { box: lower, isTurned: false }]);
    const [only, ...others] = textPlaces(HD, corner, false);
    assert.deepEqual([others, only.isTurned], [[], false]);
    // As wide as beside the video, and all the way down.
    assert.deepEqual(only.box, { ...upper, h: 1000 });
  }
});

test('a screen that is too small gives empty boxes, not negative ones', () => {
  for (const corner of [null, ...CORNERS]) {
    const { upper, lower } = textBoxes({ w: 200, h: 100 }, corner);
    for (const b of [upper, lower, pictureBox({ w: 60, h: 60 }, WIDE, 0, corner)]) assert.ok(b.w >= 0 && b.h >= 0);
  }
});
