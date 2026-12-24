/** A full table fit with skewed corners, by table mouse and DM nudges, to Save and past a restart. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser, Page } from 'playwright';
import { homography, project } from '../../src/shared/fit.ts';
import type { Mat3 } from '../../src/shared/fit.ts';
import type { Fit, Point } from '../../src/shared/protocol.ts';
import { viewOrigin } from '../../src/shared/table-view.ts';
import { openTable, pictureReady, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

const W = 40;
const H = 20;

/** Brightness at projector pixels of a screenshot. */
async function reader(browser: Browser, page: Page): Promise<(points: Point[]) => Promise<number[]>> {
  const shot = (await page.screenshot()).toString('base64');
  const blank = await browser.newPage();
  await blank.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const g = canvas.getContext('2d')!;
    g.drawImage(image, 0, 0);
    (window as unknown as { g: CanvasRenderingContext2D }).g = g;
  }, shot);
  return (points) => blank.evaluate((list) => list.map(({ x, y }) => {
    const [r = 0, g = 0, b = 0] = (window as unknown as { g: CanvasRenderingContext2D })
      .g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    return (r + g + b) / 3;
  }), points);
}

/** How far, in px, the nearest line is from table point `at`, scanning toward `beside`. */
async function lineError(
  read: (p: Point[]) => Promise<number[]>, h: Mat3, at: Point, beside: Point, find: 'bright' | 'dark',
): Promise<number> {
  const a = project(h, at);
  const b = project(h, beside);
  const n = Math.hypot(b.x - a.x, b.y - a.y);
  const offsets = Array.from({ length: 33 }, (_, i) => (i - 16) / 2);
  const values = await read(offsets.map((o) => ({ x: a.x + ((b.x - a.x) / n) * o, y: a.y + ((b.y - a.y) / n) * o })));
  const best = find === 'bright' ? Math.max(...values) : Math.min(...values);
  const hits = offsets.filter((_, i) => Math.abs(values[i]! - best) < 8);
  return Math.abs(hits.reduce((s, o) => s + o, 0) / hits.length);
}

/** Where the elements of the board really are, against `project`, for squares of the map. */
async function mapError(page: Page, h: Mat3, origin: Point, squares: [number, number][]): Promise<number> {
  const found = await page.evaluate((list) => list.map(([col, row]) => {
    const layer = document.getElementById('map-layer')!;
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;left:${col! * 40}px;top:${row! * 40}px;width:0;height:0`;
    layer.append(probe);
    const box = probe.getBoundingClientRect();
    probe.remove();
    return { x: box.x, y: box.y };
  }), squares);
  return Math.max(...squares.map(([col, row], i) => {
    const expected = project(h, { x: origin.x + col, y: origin.y + row });
    return Math.hypot(found[i]!.x - expected.x, found[i]!.y - expected.y);
  }));
}

test('skewed fit by mouse and DM nudges, save, restart, squares drawn where the homography says', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url);
  const dm = await startDmClient(t, server.url);
  await dm.addToken({ text: 'Thora', at: { col: 19, row: 10 } });
  const p = table.page;

  await dm.must({ name: 'fit.open' });
  await dm.must({ name: 'fit.size', widthIn: W, heightIn: H });
  await p.getByText('TOP', { exact: true }).waitFor();

  // Table mouse: click to pick up, click to drop. Defaults for 40 x 20: (160,140) to (1760,940).
  for (const [from, to] of [[[160, 140], [233, 117]], [[1760, 940], [1651, 1013]]] as const) {
    await p.mouse.click(from[0] + 4, from[1] + 3);
    await p.mouse.move(to[0] + 4, to[1] + 3, { steps: 8 });
    await p.mouse.click(to[0] + 4, to[1] + 3);
    await p.waitForTimeout(100); // the drop is one command; the next click must not be read as part of it
  }

  await until(() => {
    const { activity } = dm.view();
    return activity.kind === 'fit' && Math.abs(activity.draft.corners[2].y - 1013) <= 1;
  }, 'the second drop');

  // At most 20 px a nudge.
  const nudge = async (corner: 1 | 3, dx: number, dy: number, times: number) => {
    for (let i = 0; i < times; i++) await dm.must({ name: 'fit.nudge', corner, dx, dy });
  };
  await nudge(1, -20, 0, 4);
  await nudge(1, 0, 20, 3);
  await nudge(1, 1, 0, 3);
  await nudge(3, 20, -20, 2);
  await nudge(3, -5, 5, 1);

  await dm.must({ name: 'fit.step', step: 3 });
  await p.locator('#fit-layer text').first().waitFor();

  const corners = [{ x: 233, y: 117 }, { x: 1683, y: 200 }, { x: 1651, y: 1013 }, { x: 195, y: 905 }] as const;
  const h = homography([...corners], W, H);

  // The ruler grid: lines on whole inches, at the centre and near each corner.
  const read = await reader(browser, p);
  let worstGrid = 0;
  for (const [x, y] of [[20, 7], [20, 14], [4, 4], [36, 4], [36, 16], [4, 16]] as const) {
    worstGrid = Math.max(worstGrid,
      await lineError(read, h, { x, y: y + 0.6 }, { x: x + 0.3, y: y + 0.6 }, 'bright'),
      await lineError(read, h, { x: x + 0.6, y }, { x: x + 0.6, y: y + 0.3 }, 'bright'));
  }

  await dm.must({ name: 'fit.save' });
  const saved = (JSON.parse(await readFile(join(server.dataDir, 'state.json'), 'utf8')) as { fit: Fit }).fit;
  for (const [i, corner] of saved.corners.entries()) {
    assert.ok(Math.hypot(corner.x - corners[i]!.x, corner.y - corners[i]!.y) <= 1,
      `corner ${i + 1} is ${JSON.stringify(corner)}, expected ${JSON.stringify(corners[i])}`);
  }
  assert.equal(saved.widthIn, W);
  assert.equal(saved.heightIn, H);

  // Restart, and load the page afresh, as at the next session.
  await server.stop();
  await server.start();
  await p.reload();
  await pictureReady(p);

  const final = homography(saved.corners, saved.widthIn, saved.heightIn);
  const origin = viewOrigin(saved.widthIn, saved.heightIn, { x: 20, y: 11 }, 1);
  const squares: [number, number][] = [
    [20, 11], [21, 12], [0, 0], [1, 1], [39, 0], [40, 0], [39, 21], [40, 22], [0, 21], [0, 22],
  ];
  const worstElement = await mapError(p, final, origin, squares);

  // The printed lines of the map picture itself, on open ground at the four corners and on open floor.
  const image = await reader(browser, p);
  let worstLine = 0;
  for (const [col, row] of [[2, 2], [38, 2], [38, 20], [2, 20], [20, 1], [8, 11], [32, 6]] as const) {
    const x = origin.x + col;
    const y = origin.y + row + 0.25;
    const error = await lineError(image, final, { x, y }, { x: x + 0.3, y }, 'dark');
    worstLine = Math.max(worstLine, error);
  }

  // The token is centred on its square.
  const token = (await p.locator('.token').boundingBox())!;
  const centre = project(final, { x: origin.x + 19.5, y: origin.y + 10.5 });
  const tokenError = Math.hypot(token.x + token.width / 2 - centre.x, token.y + token.height / 2 - centre.y);

  t.diagnostic(`grid lines ${worstGrid.toFixed(2)} px, board points ${worstElement.toFixed(2)} px, `
    + `map picture lines ${worstLine.toFixed(2)} px, token centre ${tokenError.toFixed(2)} px`);
  assert.ok(worstGrid <= 2, 'ruler grid is off the homography');
  assert.ok(worstElement <= 0.5, 'board is off the homography');
  assert.ok(worstLine <= 1, 'map picture lines are off the homography');
  assert.ok(tokenError <= 2, 'token is off its square');
  assert.deepEqual(table.problems, []);
});
