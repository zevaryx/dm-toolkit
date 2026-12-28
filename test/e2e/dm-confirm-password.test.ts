/** The password again before an export and an import, on the real server. */
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Locator } from 'playwright';
import { CONFIRM_MS } from '../../src/shared/access.ts';
import { button, isFocused, LAPTOP, openDm, press, seen } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { startBrowser, startServer, tempDir, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const PASSWORD = 'correct horse battery';
const PHONE = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
const FOR_EXPORT = 'Enter your password to export the campaign.';
const FOR_IMPORT = 'Enter your password to import a campaign.';

const section = (dm: Dm): Locator => dm.page.locator('#campaign-file');
const password = (dm: Dm): Locator => section(dm).getByLabel('Password', { exact: true });
/** The paths that the page posts to from now on. */
const recordPosts = (dm: Dm): string[] => {
  const paths: string[] = [];
  dm.page.on('request', (request) => {
    if (request.method() === 'POST') paths.push(new URL(request.url()).pathname);
  });
  return paths;
};

/** Signed in on a server with a password, with Setup open. */
async function rig(t: TestContext, options: BrowserContextOptions, browser?: Browser, hasClock = false): Promise<{ server: Server; dm: Dm; posts: string[] }> {
  const server = await startServer(t);
  const dm = await openDm(browser ?? await startBrowser(t), server.url, options, async (page) => {
    if (hasClock) await page.clock.install();
  });
  await dm.tab('Setup');
  await press(dm.setup, 'Set a password');
  for (const label of ['New password', 'Type it again']) await dm.setup.getByLabel(label, { exact: true }).fill(PASSWORD);
  await press(dm.setup, 'Set password');
  await seen(dm.setup, 'Set. DM devices sign in with your password.');
  await dm.page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  return { server, dm, posts: recordPosts(dm) };
}
async function download(dm: Dm, act: () => Promise<void>, path: string): Promise<void> {
  const coming = dm.page.waitForEvent('download');
  await act();
  await (await coming).saveAs(path);
}
async function choose(dm: Dm, name: string, path: string): Promise<void> {
  const chooser = dm.page.waitForEvent('filechooser');
  await press(section(dm), name);
  await (await chooser).setFiles(path);
}

test('an export asks for the password, once, and says what is wrong', { timeout: 120_000 }, async (t) => {
  const browser = await startBrowser(t);
  for (const options of [LAPTOP, PHONE]) {
    const { server, dm, posts } = await rig(t, options, browser);
    const { page } = dm;
    const path = join(await tempDir(t, 'file'), 'x.dmtoolkit');
    const opener = button(section(dm), 'Export campaign');

    await opener.press('Enter');
    await section(dm).getByRole('form', { name: FOR_EXPORT }).waitFor();
    assert.ok(await isFocused(password(dm)));
    assert.equal(await password(dm).getAttribute('autocomplete'), 'current-password');
    assert.equal(await opener.count(), 0);
    assert.equal(await page.evaluate(() => [document.documentElement, document.querySelector('#setup')]
      .some((e) => e !== null && e.scrollWidth > e.clientWidth + 1)), false, 'nothing scrolls sideways');
    await page.keyboard.type('half a pass');
    await section(dm).getByLabel('Show password').check();
    assert.equal(await password(dm).getAttribute('type'), 'text');
    await page.keyboard.press('Escape');
    assert.ok(await isFocused(opener));
    await opener.click();
    assert.equal(await password(dm).inputValue(), '', 'nothing typed stays');
    await press(section(dm), 'Cancel');
    assert.ok(await isFocused(opener));

    await opener.click();
    await press(section(dm), 'Continue');
    await seen(section(dm), 'Enter your password.');
    assert.deepEqual(posts, [], 'nothing was sent');
    await password(dm).fill('not the password');
    await press(section(dm), 'Continue');
    await seen(section(dm), 'That is not your password.');
    assert.ok(await isFocused(password(dm)));
    assert.equal(await password(dm).getAttribute('aria-invalid'), 'true');

    await password(dm).fill(PASSWORD);
    await download(dm, () => page.keyboard.press('Enter'), path);
    await seen(section(dm), 'Your browser is saving the file. It shows how far it is.');
    assert.ok((await stat(path)).size > 1000);
    assert.equal(await password(dm).count(), 0);
    assert.ok(await isFocused(opener));
    await download(dm, () => opener.click(), path);
    assert.deepEqual(posts, ['/api/confirm', '/api/confirm', '/api/campaign-file/export', '/api/campaign-file/export']);

    // After a restart the app remembers nothing, and the page does not know that.
    await server.stop();
    await server.start();
    await until(() => opener.isEnabled(), 'the connection');
    await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
    await opener.click();
    await password(dm).fill(PASSWORD);
    await download(dm, () => press(section(dm), 'Continue'), path);
    assert.equal(page.url(), `${server.url}/`, 'the page stays');
    assert.deepEqual(dm.problems, []);
  }
});

test('an import asks before the file is chosen, and then has a button for that', { timeout: 120_000 }, async (t) => {
  const browser = await startBrowser(t);
  for (const options of [LAPTOP, PHONE]) {
    const { server, dm } = await rig(t, options, browser);
    const { page } = dm;
    const path = join(await tempDir(t, 'file'), 'x.dmtoolkit');
    const opener = button(section(dm), 'Import campaign');
    const again = button(section(dm), 'Choose a file');
    let pickers = 0;
    page.on('filechooser', () => { pickers += 1; });

    await button(section(dm), 'Export campaign').click();
    await password(dm).fill('left behind');
    await opener.click();
    await section(dm).getByRole('form', { name: FOR_IMPORT }).waitFor();
    assert.equal(await password(dm).count(), 1, 'one form at a time');
    assert.equal(await password(dm).inputValue(), '');
    await button(section(dm), 'Export campaign').waitFor();
    await press(section(dm), 'Cancel');
    assert.ok(await isFocused(opener));

    await opener.click();
    await password(dm).fill('not the password');
    await press(section(dm), 'Continue');
    await seen(section(dm), 'That is not your password.');
    await password(dm).fill(PASSWORD);
    await press(section(dm), 'Continue');
    await again.waitFor();
    assert.ok(await isFocused(again));
    assert.equal(pickers, 0);
    await download(dm, () => press(section(dm), 'Export campaign'), path); // confirmed for both
    await choose(dm, 'Choose a file', path);
    await press(dm.dialog, 'Keep current');
    await until(() => isFocused(opener), 'the button to have its name back');

    // The app has forgotten it: the same file is sent once the password is there.
    await server.stop();
    await server.start();
    await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
    await until(() => opener.isEnabled(), 'the connection');
    await choose(dm, 'Import campaign', path);
    await password(dm).fill(PASSWORD);
    await press(section(dm), 'Continue');
    await press(dm.dialog, 'Replace');
    await seen(section(dm), 'Campaign imported. To go back, restore the backup "Before import".');

    // Told only by the answer to the upload.
    await page.route('**/api/campaign-file', (route) => route.fulfill({ status: 403, json: { error: 'confirm-password' } }), { times: 1 });
    await choose(dm, 'Import campaign', path);
    await section(dm).getByRole('form', { name: FOR_IMPORT }).waitFor();
    await press(section(dm), 'Cancel');
    assert.ok(await isFocused(opener));
    assert.equal(await section(dm).getByRole('alert').filter({ hasText: /./ }).count(), 0);
    assert.deepEqual(dm.problems, []);
  }
});

test('other answers to the password, and a sign-out takes the form away', { timeout: 60_000 }, async (t) => {
  const { server, dm } = await rig(t, LAPTOP);
  const { page } = dm;
  const next = async (status: number, json: object | null): Promise<void> => {
    await page.route('**/api/confirm', (route) => (json ? route.fulfill({ status, json }) : route.abort()), { times: 1 });
  };
  await press(section(dm), 'Export campaign');
  await password(dm).fill(PASSWORD);
  for (const [status, json, words] of [
    [503, { error: 'busy' }, 'The app is busy. Try again in a moment.'],
    [0, null, 'No answer from the app. Try again.'],
    [403, { error: 'use-https' }, 'This connection is not encrypted, so the password is not used here.'],
  ] as const) {
    await next(status, json);
    await press(section(dm), 'Continue');
    await seen(section(dm), words);
    assert.ok(await isFocused(password(dm)));
  }
  await next(429, { error: 'locked', retryAfterSec: 2 });
  await press(section(dm), 'Continue');
  await section(dm).getByText(/^Too many tries\. Wait \d seconds\.$/).waitFor();
  assert.ok(await button(section(dm), 'Continue').isDisabled());
  await until(() => button(section(dm), 'Continue').isEnabled(), 'the countdown to end');

  await page.request.post(`${server.url}/api/signout`, { headers: { origin: server.url }, data: {} });
  await page.getByRole('heading', { name: 'Sign in as DM' }).waitFor();
  await until(async () => await password(dm).count() === 0, 'the form to go');
  await page.locator('#join').getByLabel('Password', { exact: true }).fill(PASSWORD);
  await press(page.locator('#join'), 'Sign in');
  await dm.tab('Setup');
  await press(section(dm), 'Export campaign');
  assert.equal(await password(dm).inputValue(), '');
  assert.deepEqual(dm.problems, []);
});

test('"Choose a file" goes when the confirmation ends', { timeout: 60_000 }, async (t) => {
  const { dm } = await rig(t, LAPTOP, undefined, true);
  const { page } = dm;
  const opener = button(section(dm), 'Import campaign');
  const confirmed = async (words: string): Promise<void> => {
    await opener.click();
    await password(dm).fill(words);
    await press(section(dm), 'Continue');
    await button(section(dm), 'Choose a file').waitFor();
  };
  await confirmed(PASSWORD);
  await page.clock.fastForward(CONFIRM_MS);
  await opener.waitFor();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  await until(() => opener.isEnabled(), 'the connection');

  await confirmed(PASSWORD);
  await press(dm.setup, 'Change password');
  const next = 'another long password';
  for (const [label, words] of [['Current password', PASSWORD], ['New password', next], ['Type it again', next]] as const) {
    await dm.setup.getByLabel(label, { exact: true }).fill(words);
  }
  await dm.setup.locator('#password-setup button[type="submit"]').click();
  await opener.waitFor();
  await until(() => opener.isEnabled(), 'the connection');
  await confirmed(next);
  assert.deepEqual(dm.problems, []);
});
