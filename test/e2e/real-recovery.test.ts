/** Design, "Automated checks for the goals": Wi-Fi drop and server restart, without a reload. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import type { DmClient } from './dm-client.ts';
import {
  openTable, pictureReady, sleep, startBrowser, startDmClient, startProxy, startServer, until,
} from './real-helpers.ts';

const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { kept: boolean }).kept = true));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { kept?: boolean }).kept === true);
const column = (page: Page) => page.locator('.token').getAttribute('data-col');

const addToken = (dm: DmClient) => dm.addToken({ text: 'Thora', at: { col: 19, row: 10 } });

async function drop(t: TestContext, mode: 'resend' | 'discard'): Promise<void> {
  const server = await startServer(t);
  const proxy = await startProxy(t, server.port);
  const browser = await startBrowser(t);
  const table = await openTable(browser, proxy.url);
  const dm = await startDmClient(t, server.url);
  const token = await addToken(dm);
  await until(async () => (await table.page.locator('.token').count()) === 1, 'the token');
  await mark(table.page);

  const blockedAt = performance.now();
  proxy.block();
  await dm.moveToken(token, { col: 24, row: 10 });
  await table.page.locator('#lost-top').waitFor({ state: 'visible' });
  const shownAfter = performance.now() - blockedAt;
  assert.ok(await table.page.locator('#picture canvas').isVisible(), 'the last picture is kept');
  assert.equal(await column(table.page), '19', 'nothing got through while blocked');
  await dm.waitFor((v) => v.tableCount === 0, 'that the table is gone');
  await sleep(15_000 - (performance.now() - blockedAt));

  proxy.unblock(mode);
  const took = await until(async () => (await column(table.page)) === '24', 'the new position', 20_000);
  await table.page.locator('#lost').waitFor({ state: 'hidden' });
  t.diagnostic(`${mode}: frame after ${shownAfter.toFixed(0)} ms, position ${took.toFixed(0)} ms after unblock`);
  assert.ok(took < 8000, `took ${took.toFixed(0)} ms`);
  assert.ok(await marked(table.page), 'the page reloaded');
  await dm.waitFor((v) => v.table?.map === 'ready', 'a table that is ready');
  assert.equal(dm.view().tableCount, 1, 'the table is not counted twice');
  assert.deepEqual(table.problems, []);
}

test('table recovers from a 15 s silent drop, held data delivered late', (t) => drop(t, 'resend'));
test('table recovers from a 15 s silent drop, old connection dead for ever', (t) => drop(t, 'discard'));

test('the table recovers from a server restart on the same port without a reload', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url);
  const before = await startDmClient(t, server.url);
  const token = await addToken(before);
  await before.moveToken(token, { col: 24, row: 10 });
  await until(async () => (await table.page.locator('.token').count()) === 1 && (await column(table.page)) === '24', 'the move');
  await mark(table.page);

  await server.stop();
  await table.page.locator('#lost-top').waitFor();
  await server.start();
  const took = await until(() => table.page.locator('#lost').isHidden(), 'the table', 10_000);
  await pictureReady(table.page);
  const dm = await startDmClient(t, server.url);
  await dm.moveToken(token, { col: 25, row: 10 });
  await until(async () => (await column(table.page)) === '25', 'a move after the restart');
  t.diagnostic(`table back ${took.toFixed(0)} ms after the server`);
  assert.ok(await marked(table.page), 'the table reloaded');
  assert.deepEqual(table.problems, []);
});
