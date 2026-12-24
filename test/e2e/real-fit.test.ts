/** A full table fit with skewed corners, by table mouse and DM pad, to Save and past a restart. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser, Page } from 'playwright';
import { homography, mapOrigin, project } from '../../src/shared/fit.ts';
import type { Mat3 } from '../../src/shared/fit.ts';
import type { Fit, Point } from '../../src/shared/protocol.ts';
import { openDm, openTable, startBrowser, startServer, until } from './real-helpers.ts';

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

test('skewed fit by mouse and DM pad, save, restart, squares drawn where the homography says', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url);
  const dm = await openDm(browser, server.url);
  const d = dm.page;
  const p = table.page;
  const button = (name: string) => d.getByRole('button', { name, exact: true });

  await button('Table fit').click();
  await d.getByLabel('Width (inches)').fill(String(W));
  await d.getByLabel('Height (inches)').fill(String(H));
  await button('Next').click();
  await d.getByRole('heading', { name: 'Step 2 of 3: Put each corner on its mark' }).waitFor();
  await p.getByText('TOP', { exact: true }).waitFor();

  // Table mouse: click to pick up, click to drop. Defaults for 40 x 20: (160,140) to (1760,940).
  for (const [from, to] of [[[160, 140], [233, 117]], [[1760, 940], [1651, 1013]]] as const) {
    await p.mouse.click(from[0] + 4, from[1] + 3);
    await p.mouse.move(to[0] + 4, to[1] + 3, { steps: 8 });
    await p.mouse.click(to[0] + 4, to[1] + 3);
    await p.waitForTimeout(100); // the drop is one command; the next click must not be read as part of it
  }

  // DM pad: coarse is 20 px, fine is 1 px.
  const press = async (name: string, times: number) => {
    for (let i = 0; i < times; i++) {
      await button(name).press('Enter');
      await p.waitForTimeout(60);
    }
  };
  await button('Corner 2').click();
  await button('Coarse').click();
  await press('Left', 4);
  await press('Down', 3);
  await button('Fine').click();
  await press('Right', 3);
  await button('Corner 4').click();
  await button('Coarse').click();
  await press('Up', 2);
  await press('Right', 2);
  await button('Fine').click();
  await press('Down left', 5);

  await button('Next').click();
  await d.getByRole('heading', { name: 'Step 3 of 3: Check with a ruler' }).waitFor();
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

  await button('Save').click();
  await d.getByText('Table fit saved.').first().waitFor();
  const saved = (JSON.parse(await readFile(join(server.dataDir, 'state.json'), 'utf8')) as { fit: Fit }).fit;
  for (const [i, corner] of saved.corners.entries()) {
    assert.ok(Math.hypot(corner.x - corners[i]!.x, corner.y - corners[i]!.y) <= 1,
      `corner ${i + 1} is ${JSON.stringify(corner)}, expected ${JSON.stringify(corners[i])}`);
  }
  assert.equal(saved.widthIn, W);
  assert.equal(saved.heightIn, H);

  // Restart, and load both pages afresh, as at the next session.
  await server.stop();
  await server.start();
  await p.reload();
  await p.locator('#map-image').waitFor();
  await d.reload();
  await d.getByText('Done', { exact: true }).waitFor({ state: 'attached' });

  const final = homography(saved.corners, saved.widthIn, saved.heightIn);
  const origin = mapOrigin(saved.widthIn, saved.heightIn, 40, 22);
  const squares: [number, number][] = [
    [20, 11], [21, 12], [0, 0], [1, 1], [39, 0], [40, 0], [39, 21], [40, 22], [0, 21], [0, 22],
  ];
  const worstElement = await mapError(p, final, origin, squares);

  // The printed lines of the map image itself, on open ground at the four corners and on open floor.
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
    + `map image lines ${worstLine.toFixed(2)} px, token centre ${tokenError.toFixed(2)} px`);
  assert.ok(worstGrid <= 2, 'ruler grid is off the homography');
  assert.ok(worstElement <= 0.5, 'board is off the homography');
  assert.ok(worstLine <= 1, 'map image lines are off the homography');
  assert.ok(tokenError <= 2, 'token is off its square');
  assert.deepEqual([...table.problems, ...dm.problems], []);
});
