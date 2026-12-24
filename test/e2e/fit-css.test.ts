/** Checks toCss against project() as Chromium draws it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { BOARD_PX_PER_IN, homography, project, toCss } from '../../src/shared/fit.ts';
import type { Corners } from '../../src/shared/protocol.ts';

test('toCss matches project at dpr 1 and 2', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const corners: Corners = [{ x: 120, y: 90 }, { x: 1800, y: 40 }, { x: 1700, y: 1050 }, { x: 60, y: 940 }];
  const h = homography(corners, 44, 24);
  const points = [[0, 0], [44, 0], [44, 24], [0, 24], [22, 12], [3.5, 19.5]] as const;

  for (const dpr of [1, 2]) {
    const page = await browser.newPage({
      deviceScaleFactor: dpr,
      viewport: { width: 1920 / dpr, height: 1080 / dpr },
    });
    const markers = points.map(([x, y]) =>
      `<div class="m" style="left:${x * BOARD_PX_PER_IN - 0.5}px;top:${y * BOARD_PX_PER_IN - 0.5}px"></div>`,
    ).join('');
    await page.setContent(
      `<style>body{margin:0}#board{position:absolute;left:0;top:0;transform-origin:0 0}
      .m{position:absolute;width:1px;height:1px}</style>
      <div id="board" style="transform:${toCss(h, dpr)}">${markers}</div>`,
    );
    const centres = await page.locator('.m').evaluateAll((elements) =>
      elements.map((element) => {
        const r = element.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }),
    );
    assert.equal(centres.length, points.length);
    points.forEach(([x, y], i) => {
      const expected = project(h, { x, y });
      const actual = centres[i];
      assert.ok(actual);
      assert.ok(Math.abs(actual.x - expected.x / dpr) <= 0.5, `x at dpr ${dpr}, point ${i}`);
      assert.ok(Math.abs(actual.y - expected.y / dpr) <= 0.5, `y at dpr ${dpr}, point ${i}`);
    });
    await page.close();
  }
});
