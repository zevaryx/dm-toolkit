/** Writes screenshots for checking by eye: SHOTS=/some/dir npm run test:e2e */
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { fakeYouTube, joinAsDm, openPage, startApp, startBrowser, until } from './helpers.ts';

const dir = process.env['SHOTS'];
const SIZES = {
  desktop: { viewport: { width: 1920, height: 1080 } },
  portrait: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  landscape: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true },
};

test('screenshots', { skip: dir ? false : 'set SHOTS to a directory' }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const app = await startApp();
  t.after(() => app.close());
  const browser = await startBrowser(t);
  const dms: [string, Page][] = [];
  for (const [name, options] of Object.entries(SIZES)) {
    dms.push([name, (await openPage(browser, app.url, options)).page]);
  }
  const tv = (await openPage(browser, `${app.url}/table`, SIZES.desktop, fakeYouTube)).page;
  const pause = (): Promise<void> => tv.waitForTimeout(400);
  const shot = (page: Page, name: string) => page.screenshot({ path: `${dir}/${name}.png` });
  const all = async (state: string): Promise<void> => {
    await pause();
    for (const [name, page] of dms) await shot(page, `dm-${name}-${state}`);
    await shot(tv, `table-${state}`);
  };

  await all('join');
  for (const [, page] of dms) await joinAsDm(page, app);
  await tv.getByRole('button', { name: 'Start session' }).click();
  await all('play');
  const [, desktop] = dms[0] ?? [];
  if (!desktop) throw new Error('No page');

  for (const [name, page] of dms.slice(1)) {
    await page.getByRole('button', { name: /^Token/ }).tap();
    await shot(page, `dm-${name}-selected`);
    await page.getByRole('button', { name: /^Token/ }).tap();
    await page.getByRole('button', { name: 'Setup' }).click();
    await shot(page, `dm-${name}-setup`);
  }

  await desktop.getByRole('button', { name: 'Table fit' }).click();
  await all('fit1');
  await desktop.getByRole('button', { name: 'Next' }).click();
  await until(() => app.fake.state.draft?.step === 2, 'step 2');
  // A visibly skewed table.
  if (app.fake.state.draft) {
    app.fake.state.draft = {
      ...app.fake.state.draft, selected: 1,
      corners: [{ x: 230, y: 170 }, { x: 1790, y: 80 }, { x: 1660, y: 1000 }, { x: 120, y: 880 }],
    };
    app.fake.broadcast();
  }
  await all('fit2');
  await desktop.locator('#to-3').click();
  await until(() => app.fake.state.draft?.step === 3, 'step 3');
  await desktop.getByRole('button', { name: 'Squares measure wrong?' }).click();
  await all('fit3');
  await desktop.getByRole('button', { name: 'Save' }).click();
  await all('play-skewed');

  for (const [, page] of dms.slice(1)) await page.getByRole('button', { name: 'Map', exact: true }).click();
  app.fake.down();
  await tv.waitForTimeout(8000);
  await all('lost');
  app.fake.up();
  await desktop.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  app.fake.state.fit = null;
  app.fake.broadcast();
  await pause();

  for (const [, page] of dms.slice(1)) await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  await desktop.getByRole('button', { name: 'Start test' }).click();
  await until(() => app.fake.state.test?.phase === 'running', 'test.running', 15_000);
  await tv.waitForTimeout(2500);
  app.fake.broadcast();
  await all('test');
  if (app.fake.state.test) app.fake.state.test.phase = 'asking';
  app.fake.broadcast();
  await all('asking');
  await desktop.getByRole('button', { name: 'No', exact: true }).click();
  await all('result');

  app.fake.down();
  app.fake.up();
  const fresh = (await openPage(browser, `${app.url}/table`, SIZES.desktop)).page;
  await fresh.getByRole('button', { name: 'Start session' }).waitFor();
  await shot(fresh, 'table-start');
  app.fake.down();
  await fresh.reload().catch(() => undefined);
  await pause();
  await shot(fresh, 'table-waiting');
});
