/**
 * Load test start to verdict through the real server. To avoid a 2 minute wait, the table page's
 * clock and the in-process server's Date.now are run 10 times fast, with 10 animation frames of
 * virtual time per real frame. The frame rates here are therefore not real ones.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import type { DmClient } from './dm-client.ts';
import { openTable, pictureReady, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

const SPEED = 10;

async function fastClock(page: Page): Promise<void> {
  await page.addInitScript((speed) => {
    const now = performance.now.bind(performance);
    const frame = window.requestAnimationFrame.bind(window);
    const w = window as unknown as { fast: boolean };
    let virtual: number | null = null;
    let queue: FrameRequestCallback[] = [];
    performance.now = () => virtual ?? now();
    let scheduled = false;
    const tick = (): void => {
      const steps = w.fast ? speed : 1;
      if (w.fast) virtual ??= now();
      for (let i = 0; i < steps; i++) {
        if (virtual !== null) virtual += 1000 / 60;
        const run = queue;
        queue = [];
        for (const next of run) next(performance.now());
      }
      // The last step's requests are served by the next real frame.
      if (queue.length > 0) frame(tick);
      else scheduled = false;
    };
    window.requestAnimationFrame = (callback) => {
      queue.push(callback);
      if (!scheduled) {
        scheduled = true;
        frame(tick);
      }
      return queue.length;
    };
  }, SPEED);
}

function fastServerClock(t: TestContext): () => void {
  const real = Date.now.bind(Date);
  let from: number | null = null;
  // The server's 120 s timer is shortened by the same factor.
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    timer(run, ms === 120_000 ? ms / SPEED : ms, ...args));
  t.mock.method(Date, 'now', () => (from === null ? real() : from + (real() - from) * SPEED));
  return () => void (from = real());
}

test('load test without YouTube: start, samples, question, pass verdict, saved', async (t) => {
  const startFast = fastServerClock(t);
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url, fastClock);
  const dm = await startDmClient(t, server.url);
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  await dm.must({ name: 'test.start', url: null });
  await table.page.getByText(/Load test \d:\d\d left/).first().waitFor();
  await table.page.getByRole('img', { name: 'Test map' }).waitFor();
  startFast();
  await table.page.evaluate(() => void ((window as unknown as { fast: boolean }).fast = true));

  await until(() => {
    const { activity } = dm.view();
    return activity.kind === 'test' && activity.phase === 'asking';
  }, 'the question', 25_000);
  await dm.must({ name: 'test.answer', smooth: true });
  const { lastTest } = dm.view();
  t.diagnostic(`virtual clock result: ${JSON.stringify(lastTest)}`);
  assert.equal(lastTest?.verdict, 'pass');
  assert.equal(lastTest.withVideo, false);
  await until(() => table.page.locator('#picture canvas').isVisible(), 'the map');
  assert.deepEqual(table.problems, []);
});

/** The table is back in play: map visible, and a move still arrives. */
async function recovered(dm: DmClient, table: Page): Promise<void> {
  await pictureReady(table);
  await table.getByRole('button', { name: 'Start session' }).waitFor({ state: 'hidden' });
  await dm.waitFor((v) => v.table?.map === 'ready', 'a table that is ready');
  const token = await dm.addToken({ text: 'Thora', at: { col: 19, row: 10 } });
  await dm.moveToken(token, { col: 20, row: 10 });
  await until(async () => (await table.locator('.token').getAttribute('data-col')) === '20', 'a move');
}

async function videoFailure(t: TestContext, youtube: 'unreachable' | 'never-ready'): Promise<void> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url, async (page) => {
    await page.route('https://www.youtube.com/**', (route) => (youtube === 'unreachable'
      ? route.abort('internetdisconnected')
      : route.fulfill({ contentType: 'text/javascript', body: '' })));
  });
  const dm = await startDmClient(t, server.url);
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  await table.page.evaluate(() => void ((window as unknown as { old: boolean }).old = true));
  const from = performance.now();
  await dm.must({ name: 'test.start', url: 'https://youtu.be/M7lc1UVf-VE' });
  await until(() => dm.view().lastTest !== null, 'the result', 30_000);
  assert.deepEqual(dm.view().lastTest?.reasons, ['video-not-loaded']);
  t.diagnostic(`${youtube}: result after ${(performance.now() - from).toFixed(0)} ms`);
  await until(async () => table.page.evaluate(() => !(window as unknown as { old?: boolean }).old).catch(() => false),
    'the table to reload');
  await recovered(dm, table.page);
}

test('video that cannot be fetched ends "Not finished" and the table recovers', (t) => videoFailure(t, 'unreachable'));
test('video player that never becomes ready ends "Not finished" after 20 s', (t) => videoFailure(t, 'never-ready'));
