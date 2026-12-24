/** Writes screenshots for checking by eye: SHOTS=/some/dir npm run test:e2e */
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { fakeYouTube, shortServerTest, skewableClock, wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { joinAsDm, openPage, startBrowser, startServer, tokenButton, until } from './real-helpers.ts';

const dir = process.env['SHOTS'];
const SIZES = {
  desktop: { viewport: { width: 1920, height: 1080 } },
  portrait: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  landscape: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true },
};

test('screenshots', { skip: dir ? false : 'set SHOTS to a directory' }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  shortServerTest(t, 6000);
  const server = await startServer(t);
  const browser = await startBrowser(t, 'document-user-activation-required');
  const [desktop, portrait, landscape] = await Promise.all(
    Object.values(SIZES).map(async (options) => (await openPage(browser, server.url, options)).page),
  );
  if (!desktop || !portrait || !landscape) throw new Error('No page');
  const dms: [string, Page][] = [['desktop', desktop], ['portrait', portrait], ['landscape', landscape]];
  const phones = dms.slice(1);
  const tv = (await openPage(browser, `${server.url}/table`, SIZES.desktop, async (page) => {
    await fakeYouTube(page);
    await skewableClock(page);
  })).page;
  const pause = (): Promise<void> => tv.waitForTimeout(400);
  const shot = (page: Page, name: string) => page.screenshot({ path: `${dir}/${name}.png` });
  const all = async (state: string): Promise<void> => {
    await pause();
    for (const [name, page] of dms) await shot(page, `dm-${name}-${state}`);
    await shot(tv, `table-${state}`);
  };
  const connected = async (): Promise<void> => {
    for (const [, page] of dms) await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  };

  await all('join');
  for (const [, page] of dms) await joinAsDm(page);
  await tv.getByRole('button', { name: 'Start session' }).click();
  await all('play');

  for (const [name, page] of phones) {
    await tokenButton(page).tap();
    await shot(page, `dm-${name}-selected`);
    await tokenButton(page).tap();
    await page.getByRole('button', { name: 'Setup' }).click();
    await shot(page, `dm-${name}-setup`);
  }

  await desktop.getByRole('button', { name: 'Table fit' }).click();
  await all('fit1');
  await desktop.getByRole('button', { name: 'Next' }).click();
  await tv.locator('#top-edge').waitFor();
  // A visibly skewed table, by the table mouse. Default corners are at (80, 60) and so on.
  for (const [from, to] of [[[80, 60], [230, 170]], [[1840, 60], [1790, 80]], [[1840, 1020], [1660, 1000]], [[80, 1020], [120, 880]]] as const) {
    await tv.mouse.click(from[0], from[1]);
    await tv.mouse.move(to[0], to[1], { steps: 5 });
    await tv.mouse.click(to[0], to[1]);
    await pause();
  }
  await desktop.getByRole('button', { name: 'Corner 2' }).click();
  await all('fit2');
  await desktop.locator('#to-3').click();
  await desktop.getByRole('button', { name: 'Squares measure wrong?' }).click();
  await desktop.getByLabel('10 squares across measure').fill('9.9');
  await desktop.getByLabel('10 squares down measure').fill('10');
  await desktop.getByRole('button', { name: 'Adjust' }).click();
  await desktop.getByText('Adjusted. Measure again.').first().waitFor();
  await all('fit3');
  await desktop.getByRole('button', { name: 'Save' }).click();
  await all('play-skewed');

  for (const [, page] of phones) await page.getByRole('button', { name: 'Map', exact: true }).click();
  await server.stop();
  await tv.waitForTimeout(8000);
  await all('lost');
  await server.start();
  await connected();

  await desktop.getByRole('button', { name: 'Start test' }).click();
  await desktop.locator('#test-fps', { hasText: 'frames per second' }).waitFor({ timeout: 15_000 });
  await all('test');
  await tv.evaluate(() => { document.documentElement.dataset['skew'] = '119950'; });
  await desktop.getByRole('button', { name: 'No', exact: true }).waitFor({ timeout: 15_000 });
  await all('asking');
  await portrait.getByRole('button', { name: 'No', exact: true }).click();
  await portrait.locator('#result-verdict').waitFor();
  await all('result');

  let net: Wire | null = null;
  const fresh = (await openPage(browser, `${server.url}/table`, SIZES.desktop, async (page) => {
    net = await wire(page);
  })).page;
  await fresh.getByRole('button', { name: 'Start session' }).waitFor();
  await shot(fresh, 'table-start');
  await until(() => net !== null, 'the page');
  (net as Wire | null)?.down();
  await fresh.reload();
  await pause();
  await shot(fresh, 'table-waiting');
});
