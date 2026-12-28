/**
 * Pictures of signing in, the welcome and the password in Setup, with a stand-in for the server's new routes,
 * for looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots-access.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BrowserContextOptions, Page } from 'playwright';
import { fakeAccess, PASSWORD, PUBLIC, SETUP_KEY } from './dm-access-fake.ts';
import type { Access, AccessFake } from './dm-access-fake.ts';
import { openPage, startBrowser, startServer } from './real-helpers.ts';

const dir = process.env['SHOTS'];
const SIZES: readonly [string, BrowserContextOptions][] = [
  ['phone', { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }],
  ['laptop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }],
];

test('screenshots of signing in', { skip: dir ? false : 'set SHOTS to a directory', timeout: 300_000 }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const problems: string[][] = [];

  for (const [size, options] of SIZES) {
    let number = 0;
    const shot = async (page: Page, name: string): Promise<void> => {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.waitForTimeout(400);
      number += 1;
      await page.screenshot({ path: join(dir ?? '', `${size}-${String(number).padStart(2, '0')}-${name}.png`) });
    };
    const open = async (start: Partial<Access>, hash = ''): Promise<{ page: Page; net: AccessFake }> => {
      let net: AccessFake | null = null;
      const opened = await openPage(browser, `${server.url}/${hash}`, options, async (page) => {
        net = await fakeAccess(page, server.url, start);
      });
      problems.push(opened.problems);
      assert.ok(net);
      return { net, page: opened.page };
    };
    const press = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
    const field = (page: Page, label: string) => page.getByLabel(label, { exact: true }).filter({ visible: true });
    const seen = (page: Page, text: string): Promise<void> => page.getByText(text).filter({ visible: true }).first().waitFor();
    const connected = (page: Page): Promise<void> => page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();

    const welcome = await open({ signedIn: true, welcome: true });
    await connected(welcome.page);
    await shot(welcome.page, 'welcome');
    await press(welcome.page, 'Set a password');
    await shot(welcome.page, 'welcome-password-form');

    const signIn = await open({ way: 'password', password: PASSWORD });
    await field(signIn.page, 'Password').waitFor();
    await shot(signIn.page, 'sign-in');
    await field(signIn.page, 'Password').fill('not the password');
    await press(signIn.page, 'Sign in');
    await seen(signIn.page, 'That password is not right.');
    await signIn.page.locator('summary').click();
    await shot(signIn.page, 'sign-in-wrong');
    signIn.net.next('/api/join', { status: 429, error: 'locked', retryAfterSec: 60 });
    await press(signIn.page, 'Sign in');
    await seen(signIn.page, 'Too many tries.');
    await shot(signIn.page, 'sign-in-waiting');

    const https = await open({ way: 'https', publicUrl: PUBLIC, password: PASSWORD });
    await seen(https.page, 'This connection is not encrypted');
    await shot(https.page, 'https-link');

    const chosen = await open({ way: 'setup', isPublic: true }, `#setup=${SETUP_KEY}`);
    await field(chosen.page, 'New password').waitFor();
    await shot(chosen.page, 'choose-by-link');

    const unfinished = await open({ way: 'setup', isPublic: true });
    await seen(unfinished.page, 'Setup is not finished');
    await shot(unfinished.page, 'setup-not-finished');

    const setup = await open({ signedIn: true });
    const { page } = setup;
    await connected(page);
    await page.locator('#tabs').getByRole('button', { name: 'Setup', exact: true }).click();
    await shot(page, 'setup-not-set');
    await press(page, 'Set a password');
    await field(page, 'New password').fill('sevenly');
    await field(page, 'Type it again').fill('seven');
    await press(page, 'Set password');
    await page.locator('#password-setup').scrollIntoViewIfNeeded();
    await shot(page, 'setup-form-errors');
    await field(page, 'New password').fill(PASSWORD);
    await field(page, 'Type it again').fill(PASSWORD);
    await press(page, 'Set password');
    await seen(page, 'Set. DM devices sign in with your password.');
    await connected(page);
    await page.locator('#setup').evaluate((e) => e.scrollTo(0, 0));
    await shot(page, 'setup-set');
    await press(page, 'Change password');
    await page.locator('#password-setup').scrollIntoViewIfNeeded();
    await shot(page, 'setup-change-form');
    await press(page, 'Cancel');
    await page.locator('#version').scrollIntoViewIfNeeded();
    await shot(page, 'setup-version');
  }
  assert.deepEqual(problems.flat(), []);
});
