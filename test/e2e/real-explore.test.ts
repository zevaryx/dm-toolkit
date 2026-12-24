/** Things found by trying to break phase 1. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { openDm, openPage, openTable, sleep, startBrowser, startServer } from './real-helpers.ts';

async function running(t: TestContext) {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url, async (page: Page) => {
    await page.addInitScript(() => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + Number((window as unknown as { skew?: number }).skew ?? 0);
    });
  });
  const dm = await openDm(browser, server.url);
  await dm.page.getByRole('button', { name: 'Setup' }).click();
  await dm.page.getByLabel('Include YouTube video').uncheck();
  await dm.page.getByRole('button', { name: 'Start test' }).click();
  await dm.page.locator('#test-fps', { hasText: 'frames per second' }).waitFor();
  return { server, browser, table: table.page, dm: dm.page };
}

test('a table page that freezes for 70 s shows as zero frames, not as a disconnection', async (t) => {
  const { table, dm } = await running(t);
  // The page's clock jumps, as it does after the display stalls: 70 samples fall due at once.
  await table.evaluate(() => void ((window as unknown as { skew: number }).skew = 70_000));
  await sleep(2000);
  const result = await dm.locator('#result-verdict').textContent();
  assert.ok(await dm.getByRole('button', { name: 'Stop test' }).isVisible(),
    `the test should still be running, but the DM sees "${result}"`);
});

test('a second table display joining mid-test is not reported as "you stopped it"', async (t) => {
  const { server, browser, dm } = await running(t);
  await openPage(browser, `${server.url}/table`);
  await dm.locator('#result-verdict', { hasText: 'Not finished' }).waitFor();
  assert.doesNotMatch(await dm.locator('#result-verdict').textContent() ?? '', /you stopped it/);
});

test('on a phone, saving the table fit shows "Table fit saved."', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  await openTable(browser, server.url);
  const { page } = await openDm(browser, server.url, { viewport: { width: 390, height: 844 }, hasTouch: true });
  await page.getByRole('button', { name: 'Setup' }).click(); // where a phone opens table fit from
  await page.getByRole('button', { name: 'Table fit' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('heading', { name: /^Step 2/ }).waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Table fit' }).waitFor();
  await page.getByText('Table fit saved.').filter({ visible: true }).and(page.locator(':not(#live)'))
    .waitFor({ timeout: 3000 });
});
