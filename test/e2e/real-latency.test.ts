/** Design, "Automated checks for the goals": 250 ms, direct and through 40 ms each way. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { openDm, openTable, startBrowser, startProxy, startServer, tokenButton } from './real-helpers.ts';

const MOVES = 50;

/** Input time on the DM page, from the event's own timestamp. */
async function watchInput(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const type of ['keydown', 'pointerup']) {
      window.addEventListener(type, (e) => {
        (window as unknown as { inputAt: number }).inputAt = performance.timeOrigin + e.timeStamp;
      }, true);
    }
  });
}

/** First animation frame at which the table's token sits at rest on the square. */
function restsAt(page: Page, col: number, row: number): Promise<number> {
  return page.evaluate(([c, r]) => new Promise<number>((resolve, reject) => {
    // Default fit on 1920 x 1080: 40 px per inch, the 40 x 22 map's top left at (160, 100).
    const x = 160 + (c! + 0.5) * 40;
    const y = 100 + (r! + 0.5) * 40;
    const from = performance.now();
    const frame = (): void => {
      const box = document.querySelector('.token')!.getBoundingClientRect();
      if (Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y) < 0.5) {
        resolve(performance.timeOrigin + performance.now());
      } else if (performance.now() - from > 5000) reject(new Error(`token never reached ${c},${r}`));
      else requestAnimationFrame(frame);
    };
    frame();
  }), [col, row] as const);
}

async function measure(t: TestContext, delayMs: number): Promise<void> {
  const server = await startServer(t);
  const proxy = delayMs ? await startProxy(t, server.port, delayMs) : null;
  const url = proxy?.url ?? server.url;
  const browser = await startBrowser(t);
  const table = await openTable(browser, url);
  const dm = await openDm(browser, url);
  await watchInput(dm.page);
  const token = tokenButton(dm.page);
  let col = 19;
  let row = 10;
  const times: Record<string, number[]> = { keys: [], pad: [], tap: [], drag: [] };

  for (let i = 0; i < MOVES; i++) {
    const kind = (['keys', 'pad', 'tap', 'drag'] as const)[i % 4]!;
    const right = Math.floor(i / 4) % 2 === 0;
    const jump = kind === 'keys' || kind === 'pad' ? 1 : 6;
    col += right ? jump : -jump;
    const stage = (await dm.page.locator('#map-image').boundingBox())!;
    const at = { x: stage.x + ((col + 0.5) / 40) * stage.width, y: stage.y + ((row + 0.5) / 22) * stage.height };
    if (kind === 'keys') await token.focus();
    const rested = restsAt(table.page, col, row);
    if (kind === 'keys') await dm.page.keyboard.press(right ? 'ArrowRight' : 'ArrowLeft');
    else if (kind === 'pad') await dm.page.getByRole('button', { name: right ? 'Right' : 'Left', exact: true }).click();
    else if (kind === 'tap') {
      await token.click();
      await dm.page.mouse.click(at.x, at.y);
    } else {
      const box = (await token.boundingBox())!;
      await dm.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await dm.page.mouse.down();
      await dm.page.mouse.move(at.x, at.y, { steps: 4 });
      await dm.page.mouse.up();
    }
    const end = await rested;
    const start = await dm.page.evaluate(() => (window as unknown as { inputAt: number }).inputAt);
    times[kind]!.push(end - start);
  }

  const all = Object.values(times).flat().sort((a, b) => a - b);
  const ms = (n: number | undefined): string => `${n?.toFixed(0)} ms`;
  t.diagnostic(`delay ${delayMs} ms each way, ${all.length} moves: min ${ms(all[0])}, median ${ms(all[25])}, `
    + `95th ${ms(all[47])}, max ${ms(all.at(-1))}`);
  for (const [kind, list] of Object.entries(times)) t.diagnostic(`${kind}: max ${ms(Math.max(...list))}`);
  assert.equal(all.length, MOVES);
  assert.ok(all[0]! > delayMs * 2, 'a measurement shorter than the network delay is wrong');
  assert.ok(all.at(-1)! < 250, `slowest move took ${ms(all.at(-1))}`);
  assert.deepEqual([...table.problems, ...dm.problems], []);
}

test('50 moves rest on the table page in under 250 ms', (t) => measure(t, 0));
test('50 moves rest in under 250 ms through a proxy adding 40 ms each way', (t) => measure(t, 40));
