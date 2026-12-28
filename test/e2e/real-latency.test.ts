/**
 * Design, "Phase 1 still holds": moves and hides within 250 ms and reveals within 1 s, seen on the
 * table page, on a 200 x 200 map with 100 tokens, direct and through 40 ms each way.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import sharp from 'sharp';
import type { DmClient } from './dm-client.ts';
import { openTable, startBrowser, startDmClient, startProxy, startServer } from './real-helpers.ts';

const MOVES = 40;
const AREAS = 10;
const SIDE = 200;
const CELL = 20;
const NAME = 'Runner';

/** A light picture with detail in it, so that its tiles are not unusually small. */
async function largeMap(): Promise<Uint8Array<ArrayBuffer>> {
  const px = SIDE * CELL;
  const noise = { type: 'gaussian', mean: 170, sigma: 20 } as const;
  const picture = await sharp({ create: { width: px, height: px, channels: 3, background: '#aaa', noise } })
    .jpeg({ quality: 80 }).toBuffer();
  return Uint8Array.from(picture);
}

async function setTable(dm: DmClient): Promise<void> {
  const mapId = await dm.upload(await largeMap(), 'Large');
  await dm.must({
    name: 'map.grid', mapId, drawLines: true,
    grid: { x0: 0, y0: 0, cellW: CELL, cellH: CELL, cols: SIDE, rows: SIDE },
  });
  await dm.areas('reveal');
  for (let i = 0; i < 5; i++) {
    await dm.must({
      name: 'token.add', mapId, kind: 'monster', art: 'goblin', text: `Goblin ${i}`, label: `Gob ${i}`,
      size: 'medium', count: i === 4 ? 19 : 20, near: { col: 88 + i * 6, row: 95 }, hp: null, rules: null, player: null,
    });
  }
  for (const { id } of dm.view().open.tokens) await dm.must({ name: 'token.shown', tokenId: id, shown: true });
  await dm.addToken({ text: NAME, at: { col: 100, row: 104 } });
  await dm.must({ name: 'table.show', mapId });
  assert.equal(dm.view().open.tokens.length, 100);
}

/** The first animation frame in which the token rests on the square. Default fit, centre (100, 100). */
function restsAt(page: Page, col: number, row: number): Promise<number> {
  return page.evaluate(([name, x, y]) => new Promise<number>((resolve, reject) => {
    const from = performance.now();
    const frame = (): void => {
      const box = document.querySelector(`.token[data-label="${name}"]`)!.getBoundingClientRect();
      if (Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y) < 0.5) resolve(Date.now());
      else if (performance.now() - from > 5000) reject(new Error('The token never got there'));
      else requestAnimationFrame(frame);
    };
    frame();
  }), [NAME, 960 + (col + 0.5 - 100) * 40, 540 + (row + 0.5 - 100) * 40] as const);
}

/** The first animation frame in which the canvas is dark, or not, in the middle of every one of these squares. */
function turns(page: Page, to: 'black' | 'picture', squares: readonly (readonly [number, number])[]): Promise<number> {
  return page.evaluate(([wanted, list]) => new Promise<number>((resolve, reject) => {
    const from = performance.now();
    const frame = (): void => {
      const canvas = document.querySelector<HTMLCanvasElement>('#picture canvas')!;
      const k = canvas.width / 48; // the light is 48 squares wide
      const g = canvas.getContext('2d')!;
      const all = list.every(([col, row]) => {
        const { data } = g.getImageData((col - 76 + 0.5) * k, Math.round((row - 86 + 0.5) * k), 1, 1);
        return (data[0]! > 40) === (wanted === 'picture');
      });
      if (all) resolve(Date.now());
      else if (performance.now() - from > 5000) reject(new Error(`Never ${wanted}`));
      else requestAnimationFrame(frame);
    };
    frame();
  }), [to, squares] as const);
}

const ms = (n: number): string => `${n.toFixed(0)} ms`;

function report(t: TestContext, what: string, times: number[], limit: number): void {
  const sorted = [...times].sort((a, b) => a - b);
  const [median = 0, max = 0] = [sorted[sorted.length >> 1], sorted.at(-1)];
  t.diagnostic(`${what}: ${sorted.length} times, median ${ms(median)}, max ${ms(max)}`);
  assert.ok(max < limit, `the slowest ${what} took ${ms(max)}`);
}

async function measure(t: TestContext, delayMs: number): Promise<void> {
  const server = await startServer(t);
  const url = delayMs ? (await startProxy(t, server.port, delayMs)).url : server.url;
  await setTable(await startDmClient(t, server.url));
  const dm = await startDmClient(t, url); // has the table's map open
  const browser = await startBrowser(t);
  const { page, problems } = await openTable(browser, url);
  const runner = dm.tokenId(NAME);

  const byDm: number[] = [];
  let col = 100;
  for (let i = 0; i < MOVES; i++) {
    col = 95 + ((i * 7) % 11);
    const rested = restsAt(page, col, 104);
    const from = Date.now();
    const saved = dm.moveToken(runner, { col, row: 104 });
    byDm.push((await rested) - from);
    await saved;
  }
  report(t, 'move by the DM', byDm, 250);

  // A room of 6 x 5 squares over four tiles.
  const corners = [[101, 101], [106, 101], [101, 105], [106, 105]] as const;
  const [hides, reveals]: [number[], number[]] = [[], []];
  for (let i = 0; i < AREAS; i++) {
    for (const [action, to, times] of [['hide', 'black', hides], ['reveal', 'picture', reveals]] as const) {
      const seen = turns(page, to, corners);
      const from = Date.now();
      const saved = dm.areas(action, [101, 101, 6, 5]);
      times.push((await seen) - from);
      await saved;
    }
  }
  report(t, 'hide', hides, 250);
  report(t, 'reveal', reveals, 1000);
  assert.deepEqual(problems, []);
}

test('moves, hides and reveals on a large map are in time', (t) => measure(t, 0));
test('they are in time through a proxy adding 40 ms each way', (t) => measure(t, 40));
