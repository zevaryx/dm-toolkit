/** Design, "Automated checks for the goals": Wi-Fi drop and server restart, without a reload. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import {
  openDm, openTable, sleep, startBrowser, startProxy, startServer, tokenButton, until,
} from './real-helpers.ts';

const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { kept: boolean }).kept = true));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { kept?: boolean }).kept === true);
const column = (page: Page) => page.locator('.token').getAttribute('data-col');

async function drop(t: TestContext, mode: 'resend' | 'discard'): Promise<void> {
  const server = await startServer(t);
  const proxy = await startProxy(t, server.port);
  const browser = await startBrowser(t);
  const table = await openTable(browser, proxy.url);
  const dm = await openDm(browser, server.url);
  await mark(table.page);

  const blockedAt = performance.now();
  proxy.block();
  await tokenButton(dm.page).focus();
  await dm.page.keyboard.press('Shift+ArrowRight');
  await table.page.locator('#lost-top').waitFor({ state: 'visible' });
  const shownAfter = performance.now() - blockedAt;
  assert.ok(await table.page.locator('#map-image').isVisible(), 'the last picture is kept');
  assert.equal(await column(table.page), '19', 'nothing got through while blocked');
  await dm.page.locator('#notice-table', { hasText: 'Table display is not connected.' }).waitFor();
  await sleep(15_000 - (performance.now() - blockedAt));

  proxy.unblock(mode);
  const took = await until(async () => (await column(table.page)) === '24', 'the new position', 20_000);
  await table.page.locator('#lost').waitFor({ state: 'hidden' });
  t.diagnostic(`${mode}: frame after ${shownAfter.toFixed(0)} ms, position ${took.toFixed(0)} ms after unblock`);
  assert.ok(took < 8000, `took ${took.toFixed(0)} ms`);
  assert.ok(await marked(table.page), 'the page reloaded');
  await dm.page.getByText('Table display: ready').waitFor({ state: 'attached' });
  assert.equal((await dm.page.locator('#screens li').allTextContents()).length, 2, 'the table is not counted twice');
  assert.deepEqual(table.problems, []);
}

test('table recovers from a 15 s silent drop, held data delivered late', (t) => drop(t, 'resend'));
test('table recovers from a 15 s silent drop, old connection dead for ever', (t) => drop(t, 'discard'));

test('both pages recover from a server restart on the same port without a reload', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url);
  const dm = await openDm(browser, server.url);
  await tokenButton(dm.page).focus();
  await dm.page.keyboard.press('Shift+ArrowRight');
  await until(async () => (await column(table.page)) === '24', 'the move');
  await mark(table.page);
  await mark(dm.page);

  await server.stop();
  await table.page.locator('#lost-top').waitFor();
  await dm.page.getByText('Not connected. Trying again.').waitFor();
  await server.start();
  const took = await until(async () => (await table.page.locator('#lost').isHidden()), 'the table', 10_000);
  await dm.page.getByRole('button', { name: 'Token, column 25, row 11' }).waitFor();
  await until(async () => tokenButton(dm.page).isEnabled(), 'moves to be allowed');
  await tokenButton(dm.page).focus();
  await dm.page.keyboard.press('ArrowRight');
  await until(async () => (await column(table.page)) === '25', 'a move after the restart');
  t.diagnostic(`table back ${took.toFixed(0)} ms after the server`);
  assert.ok(await marked(table.page), 'the table reloaded');
  assert.ok(await marked(dm.page), 'the DM page reloaded');
});
