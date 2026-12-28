/** Signing in, the welcome, and the password in Setup, against a stand-in for the server's new routes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import { fakeAccess, HOME, LOCAL_KEY, PASSWORD, PUBLIC, SETUP_KEY } from './dm-access-fake.ts';
import type { Access, AccessFake } from './dm-access-fake.ts';
import { CODE, openPage, openTable, startBrowser, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const SIZES: readonly [string, BrowserContextOptions][] = [
  ['phone', { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true }],
  ['laptop', { viewport: { width: 1280, height: 800 } }],
];
const NARROW = { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true };

interface Opened { page: Page; net: AccessFake; problems: string[] }
type Open = (options: BrowserContextOptions, start?: Partial<Access>, hash?: string) => Promise<Opened>;

async function rig(t: TestContext): Promise<{ server: Server; browser: Browser; open: Open }> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const open: Open = async (options, start = {}, hash = '') => {
    let net: AccessFake | null = null;
    const opened = await openPage(browser, `${server.url}/${hash}`, options, async (page) => {
      net = await fakeAccess(page, server.url, start);
    });
    assert.ok(net);
    return { net, ...opened };
  };
  return { server, browser, open };
}

const press = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
const seen = (page: Page, text: string): Promise<void> => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
const head = (page: Page, name: string): Promise<void> => page.getByRole('heading', { name, exact: true }).waitFor();
const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);
const connected = (page: Page): Promise<void> => page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
/** A password field, by its label. */
const field = (page: Page, label: string): Locator => page.getByLabel(label, { exact: true }).filter({ visible: true });
const invalid = async (what: Locator): Promise<boolean> => await what.getAttribute('aria-invalid') === 'true';
/** What the screen reader is told about the field. */
const described = (what: Locator): Promise<string> => what.evaluate((e) => (e.getAttribute('aria-describedby') ?? '')
  .split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
const noSidewaysScroll = async (page: Page): Promise<void> => {
  const wide = await page.evaluate(() => [...document.querySelectorAll('html, #join, #welcome, #setup')]
    .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.id || e.tagName));
  assert.deepEqual(wide, [], 'something scrolls sideways');
};

async function paste(page: Page, target: Locator, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await target.focus();
  await page.keyboard.press('ControlOrMeta+V');
}

async function openSetup(page: Page): Promise<void> {
  await page.locator('#tabs').getByRole('button', { name: 'Setup', exact: true }).click();
  await head(page, 'DM password');
}

test('password sign-in: every state', async (t) => {
  const { open } = await rig(t);
  for (const [size, options] of SIZES) {
    const { page, net, problems } = await open(options, { way: 'password', password: PASSWORD });
    await head(page, 'Sign in as DM');
    const password = field(page, 'Password');
    const submit = page.locator('.access-card button[type="submit"]');
    assert.ok(await focused(password), size);
    assert.equal(await password.getAttribute('type'), 'password');
    assert.equal(await password.getAttribute('autocomplete'), 'current-password');
    assert.equal(await password.getAttribute('autocapitalize'), 'off');
    assert.equal(await password.getAttribute('spellcheck'), 'false');
    const user = page.locator('.access-card input[autocomplete="username"]');
    assert.deepEqual([await user.inputValue(), await user.getAttribute('tabindex'), await user.getAttribute('aria-hidden')], ['DM', '-1', 'true']);
    assert.ok(await page.getByLabel('Remember this device').filter({ visible: true }).isChecked());

    await password.press('Enter');
    await seen(page, 'Enter your password.');
    assert.equal(net.posts.length, 0);

    await password.fill('not the password');
    await password.press('Enter');
    await page.getByRole('alert').getByText('That password is not right. Try again.').waitFor();
    assert.ok(await invalid(password));
    assert.match(await described(password), /That password is not right/);
    assert.ok(await focused(password));
    assert.equal(await password.evaluate((e) => e instanceof HTMLInputElement && e.selectionEnd), 'not the password'.length);

    await password.fill('x'.repeat(129));
    assert.equal(await invalid(password), false, 'typing takes the error mark away');
    await password.press('Enter');
    await seen(page, 'That password is not right. Try again.');
    assert.equal(net.posts.length, 1, 'a password that is too long is not sent');

    net.next('/api/join', { status: 503, error: 'busy' });
    await password.fill('something long enough');
    await submit.click();
    await seen(page, 'The app is busy. Try again in a moment.');

    net.next('/api/join', 'abort');
    await submit.click();
    await seen(page, 'Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.');

    net.next('/api/join', 'hold');
    await submit.click();
    await page.getByRole('button', { name: 'Signing in…' }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Signing in…' }).isDisabled());
    net.release();
    await seen(page, 'That password is not right. Try again.');

    net.next('/api/join', { status: 429, error: 'locked', retryAfterSec: 2 });
    await submit.click();
    await page.getByText(/^Too many tries\. Wait \d seconds\.$/).first().waitFor();
    assert.ok(await submit.isDisabled());
    await page.getByText('You can try again.', { exact: true }).waitFor({ state: 'attached' });
    assert.ok(await submit.isEnabled());

    // The details open by keyboard.
    const forgot = page.locator('summary');
    await forgot.focus();
    await page.keyboard.press('Enter');
    await page.getByText(/run it once with --reset-password\. On Windows you can use Reset DM password/).waitFor();

    await password.fill('');
    await paste(page, password, PASSWORD);
    assert.equal(await password.inputValue(), PASSWORD);
    await page.getByLabel('Show password').check();
    assert.equal(await password.getAttribute('type'), 'text');
    await noSidewaysScroll(page);
    await page.getByLabel('Remember this device').filter({ visible: true }).uncheck();
    await submit.click();
    await connected(page);
    assert.deepEqual(net.posts.at(-1), { path: '/api/join', body: { password: PASSWORD, remember: false } });
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    assert.ok(!stored.includes(PASSWORD));

    // Signed out by a change on another device.
    net.signedIn = false;
    net.reason = 'expired';
    await net.kick();
    await seen(page, 'This device needs the password again.');
    assert.equal(await field(page, 'Password').inputValue(), '');
    assert.deepEqual(problems, []);
  }
});

test('token pictures wait for the sign-in, because the public address refuses them before it', async (t) => {
  const { open } = await rig(t);
  const asked: string[] = [];
  const { page } = await open(SIZES[1]![1], { way: 'password', password: PASSWORD });
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await page.reload();
  await head(page, 'Sign in as DM');
  await page.waitForLoadState('networkidle');
  assert.deepEqual(asked.filter((path) => path.startsWith('/art/')), []);
  await field(page, 'Password').fill(PASSWORD);
  await press(page, 'Sign in');
  await connected(page);
  await press(page, 'Add token');
  await page.waitForFunction(() => {
    const pictures = [...document.querySelectorAll<HTMLImageElement>('img[src^="/art/"]')];
    return pictures.length > 0 && pictures.some((one) => one.naturalWidth > 0);
  });
});

test('the app wants another way than the screen offers', async (t) => {
  const { open } = await rig(t);
  for (const [, options] of SIZES) {
    const { page, net, problems } = await open(options);
    const code = page.getByLabel('Join code');
    await code.waitFor();
    net.password = PASSWORD;
    net.way = 'password';
    await code.fill(CODE);
    await press(page, 'Join');
    await head(page, 'Sign in as DM');
    await seen(page, 'A password was set. Sign in with it.');
    assert.ok(await focused(field(page, 'Password')));

    net.password = null;
    net.way = 'code';
    await field(page, 'Password').fill(PASSWORD);
    await press(page, 'Sign in');
    await head(page, 'Join as DM');
    await seen(page, 'The password was removed. Enter the join code.');
    await code.fill(CODE);
    await press(page, 'Join');
    await connected(page);
    assert.deepEqual(problems, []);
  }
});

test('the card with the link to the public address, and setup that is not finished', async (t) => {
  const { open } = await rig(t);
  for (const [, options] of SIZES) {
    const https = await open(options, { way: 'https', publicUrl: PUBLIC, password: PASSWORD });
    await head(https.page, 'Sign in as DM');
    await seen(https.page, 'This connection is not encrypted, so the password is not used here.');
    const link = https.page.getByRole('link', { name: `Open ${PUBLIC}` });
    assert.equal(await link.getAttribute('href'), PUBLIC);
    assert.ok(await focused(link));
    assert.equal(await https.page.locator('#join input:visible').count(), 0);
    assert.ok((await link.boundingBox() ?? { height: 0 }).height >= 44);
    await noSidewaysScroll(https.page);

    const bad = await open(options, { way: 'https', publicUrl: 'javascript:alert(1)' });
    await seen(bad.page, 'This connection is not encrypted, so the password is not used here.');
    assert.equal(await bad.page.getByRole('link').count(), 0);

    const unfinished = await open(options, { way: 'setup', isPublic: true });
    await head(unfinished.page, 'Setup is not finished');
    await seen(unfinished.page, 'If you are the DM: open the setup link that the app prints when it starts.');
    assert.equal(await unfinished.page.locator('#join input:visible').count(), 0);
    assert.deepEqual([...https.problems, ...bad.problems, ...unfinished.problems], []);
  }
});

test('the app cannot be reached through the public address', async (t) => {
  const { open } = await rig(t);
  const { page, net } = await open({}, { way: 'password', password: PASSWORD, isPublic: true });
  await head(page, 'Sign in as DM');
  net.next('/api/join', 'abort');
  await field(page, 'Password').fill(PASSWORD);
  await press(page, 'Sign in');
  await seen(page, 'Cannot reach the app. Check your internet connection, and that the app is running at home.');
});

test('choosing a password by setup link', async (t) => {
  const { open } = await rig(t);
  for (const [, options] of SIZES) {
    const { page, net, problems } = await open(options, { way: 'setup', isPublic: true, publicUrl: PUBLIC }, `#setup=${SETUP_KEY}`);
    await head(page, 'Choose your password');
    assert.equal(new URL(page.url()).hash, '', 'the key is out of the address');
    const next = field(page, 'New password');
    const again = field(page, 'Type it again');
    assert.ok(await focused(next));
    assert.equal(await next.getAttribute('autocomplete'), 'new-password');
    assert.equal(await page.getByRole('button', { name: 'Cancel' }).count(), 0);
    await seen(page, 'At least 12 characters. A few words together work well.');
    assert.equal(await page.getByText('At home, this is not encrypted.').count(), 0, 'the link is always https');
    await seen(page, 'Other DM devices will be signed out. Players are not affected.');

    await press(page, 'Set password');
    await seen(page, 'Enter a password.');
    assert.ok(await focused(next));
    await next.fill('sevenly');
    await again.fill('sevenly');
    await press(page, 'Set password');
    await seen(page, 'Use at least 12 characters. This one has 7.');
    assert.ok(await invalid(next));
    assert.match(await described(next), /This one has 7/);
    await next.fill('x'.repeat(129));
    await press(page, 'Set password');
    await seen(page, 'Use 128 characters or fewer.');
    await next.fill(PASSWORD);
    await press(page, 'Set password');
    await seen(page, 'The two passwords are not the same.');
    assert.ok(await focused(again));
    assert.ok(await invalid(again));
    assert.equal(net.posts.length, 0);

    await again.fill('');
    await paste(page, again, PASSWORD);
    await page.getByLabel('Show passwords').check();
    assert.equal(await again.getAttribute('type'), 'text');
    await noSidewaysScroll(page);

    net.next('/api/setup', { status: 422, error: 'bad-password' });
    await press(page, 'Set password');
    await seen(page, 'Choose a password you have not used at home before.');
    assert.ok(await focused(next));
    net.next('/api/setup', { status: 507, error: 'save-failed' });
    await press(page, 'Set password');
    await seen(page, 'The password was not saved. Check the free space on the computer that runs the app.');

    await press(page, 'Set password');
    await connected(page);
    assert.deepEqual(net.posts.at(-1), { path: '/api/setup', body: { key: SETUP_KEY, next: PASSWORD } });
    assert.deepEqual(problems, []);
  }
});

test('setup links that do not work', async (t) => {
  const dead = 'This setup link does not work any more. Restart the app to get a new one.';
  const { open } = await rig(t);
  const old = await open({}, { way: 'setup', isPublic: true }, '#setup=old');
  await field(old.page, 'New password').fill(PASSWORD);
  await field(old.page, 'Type it again').fill(PASSWORD);
  await press(old.page, 'Set password');
  await seen(old.page, dead);
  assert.ok(await old.page.getByRole('button', { name: 'Set password' }).isDisabled());

  const used = await open({}, { way: 'password', password: PASSWORD, isPublic: true }, `#setup=${SETUP_KEY}`);
  await head(used.page, 'Sign in as DM');
  await seen(used.page, 'This setup link was already used. Sign in with your password.');
  assert.equal(new URL(used.page.url()).hash, '');

  // Another device was first.
  const late = await open({}, { way: 'setup', isPublic: true }, `#setup=${SETUP_KEY}`);
  await field(late.page, 'New password').fill(PASSWORD);
  await field(late.page, 'Type it again').fill(PASSWORD);
  late.net.password = PASSWORD;
  late.net.way = 'password';
  await press(late.page, 'Set password');
  await head(late.page, 'Sign in as DM');
  await seen(late.page, 'This setup link was already used. Sign in with your password.');
  // The link is pasted into the tab that says setup is not finished.
  const pasted = await open({}, { way: 'setup', isPublic: true });
  await head(pasted.page, 'Setup is not finished');
  await pasted.page.evaluate((key) => { window.location.hash = `setup=${key}`; }, SETUP_KEY);
  await head(pasted.page, 'Choose your password');
  assert.equal(new URL(pasted.page.url()).hash, '');
  assert.deepEqual([...old.problems, ...used.problems, ...late.problems], []);
});

test('a key in the address is used up and taken out', async (t) => {
  const { open } = await rig(t);
  const good = await open({}, {}, `#key=${LOCAL_KEY}`);
  await connected(good.page);
  assert.equal(new URL(good.page.url()).hash, '');
  assert.deepEqual(good.net.posts, [{ path: '/api/join', body: { key: LOCAL_KEY, remember: true } }]);

  // Also when signed in already.
  const again = await open({}, { signedIn: true }, `#key=stale`);
  await until(() => again.net.posts.length === 1, 'the key to be posted');
  assert.equal(new URL(again.page.url()).hash, '');

  const bad = await open({}, {}, '#key=wrong');
  await head(bad.page, 'Join as DM');
  assert.equal(new URL(bad.page.url()).hash, '');
});

test('the welcome', async (t) => {
  const { server, browser, open } = await rig(t);
  for (const [size, options] of SIZES) {
    const { page, net, problems } = await open(options, { welcome: true });
    await page.getByLabel('Join code').fill(CODE);
    await press(page, 'Join');
    const title = page.getByRole('heading', { name: 'Welcome to D&D DM Toolkit' });
    await title.waitFor();
    await connected(page);
    assert.ok(await focused(title), size);
    assert.ok(await page.locator('#play').isHidden());
    await seen(page, 'You can find all of this again in Setup.');
    await seen(page, HOME.table);
    await seen(page, 'Waiting for the table display.');
    const welcome = page.locator('#welcome');
    const phone = welcome.locator('section', { hasText: 'Use your phone too' }).locator('p');
    assert.equal(await phone.innerText().then((words) => words.replace(/\s+/g, ' ')),
      `Connect your phone to the same Wi-Fi. Open ${HOME.dm} and enter the code 482 913.`);
    await seen(page, 'Used this app before and your maps are missing? See "Move your data" in the install guide.');
    await noSidewaysScroll(page);

    const table = await openTable(browser, server.url);
    await seen(page, 'Table display connected.');
    await table.page.context().close();
    await seen(page, 'Waiting for the table display.');

    const set = page.getByRole('button', { name: 'Set a password' });
    assert.equal(await set.getAttribute('aria-expanded'), 'false');
    await set.press('Enter');
    assert.equal(await set.getAttribute('aria-expanded'), 'true');
    assert.ok(await focused(field(page, 'New password')));
    await field(page, 'New password').fill('half');
    await page.keyboard.press('Escape');
    assert.ok(await focused(set));
    assert.equal(await set.getAttribute('aria-expanded'), 'false');
    await set.click();
    assert.equal(await field(page, 'New password').inputValue(), '');
    await press(page, 'Cancel');
    assert.ok(await focused(set));

    await set.click();
    await field(page, 'New password').fill(PASSWORD);
    await field(page, 'Type it again').fill(PASSWORD);
    await press(page, 'Set password');
    await seen(page, 'Password set.');
    await set.waitFor({ state: 'hidden' });
    await page.getByText('and sign in with your password.').waitFor();
    await connected(page);
    assert.ok(await page.locator('#join').isHidden());
    assert.ok(await focused(page.getByRole('button', { name: 'Start playing' })));

    net.next('/api/welcome', 'abort');
    await press(page, 'Start playing');
    await seen(page, 'Not sent. Try again.');
    await press(page, 'Start playing');
    await welcome.waitFor({ state: 'hidden' });
    await page.locator('#viewport[data-picture="ready"]').waitFor();
    assert.deepEqual(problems, []);
  }
});

test('the welcome with a public address, and without a known address', async (t) => {
  const { open } = await rig(t);
  const shown = async (start: Partial<Access>): Promise<Page> => {
    const { page } = await open(NARROW, { signedIn: true, welcome: true, ...start });
    await head(page, 'Welcome to D&D DM Toolkit');
    await connected(page);
    await noSidewaysScroll(page);
    return page;
  };
  const words = async (page: Page): Promise<string> => (await page.locator('#welcome').innerText()).replace(/\s+/g, ' ');

  const inUse = await shown({ publicUrl: PUBLIC, password: PASSWORD });
  assert.match(await words(inUse), /Open https:\/\/dnd\.example\.com and sign in with your password\./);
  assert.doesNotMatch(await words(inUse), /same Wi-Fi/);

  const off = await shown({ publicUrl: PUBLIC });
  await seen(off, 'Not set. Your public address is off. Open the setup link that the app prints when it starts.');
  assert.equal(await off.getByRole('button', { name: 'Set a password' }).count(), 0);

  const none = await shown({ home: null });
  await seen(none, 'No Wi-Fi or network found. Connect to Wi-Fi, then start the app again.');
  assert.doesNotMatch(await words(none), /Use your phone/);

  const docker = await shown({ home: null, install: 'docker' });
  assert.match(await words(docker), /Open http:\/\/SERVER-ADDRESS:3000\/table\. SERVER-ADDRESS is the home address of the computer running Docker\./);
});

test('Setup: not set, set, and the two forms', async (t) => {
  const { open } = await rig(t);
  for (const [size, options] of SIZES) {
    const { page, net, problems } = await open(options, { signedIn: false });
    await page.getByLabel('Join code').fill(CODE);
    await press(page, 'Join');
    await connected(page);
    await openSetup(page);
    const setup = page.locator('#setup');
    await seen(page, 'Not set. DM devices use the join code.');
    await seen(page, '482 913');
    assert.ok(await page.getByText(`Table: ${HOME.table}`).isHidden(), 'the list says it until a table is connected');
    await seen(page, `DM on another device: ${HOME.dm}`);
    await seen(page, 'Version 1.2.0');
    await seen(page, 'To update, close the app and run the installer again. Your data is kept.');

    const button = setup.locator('#password-setup > button');
    await button.press('Enter');
    assert.ok(await focused(field(page, 'New password')), size);
    assert.equal(await field(page, 'Current password').count(), 0);
    await page.keyboard.press('Escape');
    assert.ok(await focused(button));
    await button.click();
    await field(page, 'New password').fill(PASSWORD);
    await field(page, 'Type it again').fill(PASSWORD);
    await noSidewaysScroll(page);
    await press(page, 'Set password');
    await seen(page, 'Set. DM devices sign in with your password.');
    await seen(page, 'To go back to the join code, stop the app and run it once with --reset-password.');
    await page.locator('#live').getByText('Password set.').waitFor({ state: 'attached' });
    assert.ok(await focused(button));
    assert.equal(await button.innerText(), 'Change password');
    assert.ok(await page.locator('#join-code').isHidden());
    // The server ended this device's connection too: it connects again without a sign-in screen.
    await connected(page);
    assert.ok(await page.locator('#join').isHidden());
    assert.ok(await page.locator('#setup').isVisible());

    await button.click();
    const current = field(page, 'Current password');
    assert.ok(await focused(current));
    assert.equal(await current.getAttribute('autocomplete'), 'current-password');
    const submit = page.locator('#password-setup button[type="submit"]');
    assert.equal(await submit.innerText(), 'Change password');
    await submit.click();
    await seen(page, 'Enter a password.');
    assert.ok(await focused(current));
    await current.fill('not the current one');
    await field(page, 'New password').fill('another good password');
    await field(page, 'Type it again').fill('another good password');
    await submit.click();
    await seen(page, 'That is not your current password.');
    assert.ok(await focused(current));
    assert.ok(await invalid(current));
    await current.fill(PASSWORD);

    net.next('/api/password', { status: 503, error: 'busy' });
    await submit.click();
    await seen(page, 'The app is busy. Try again in a moment.');
    net.next('/api/password', { status: 507, error: 'save-failed' });
    await submit.click();
    await seen(page, 'The password was not saved. Check the free space on the computer that runs the app.');
    net.next('/api/password', 'abort');
    await submit.click();
    await seen(page, 'No answer from the app. Reload this page to check the password.');
    net.next('/api/password', { status: 429, error: 'locked', retryAfterSec: 2 });
    await submit.click();
    await page.getByText(/^Too many tries\. Wait \d seconds\.$/).first().waitFor();
    assert.ok(await submit.isDisabled());
    await until(() => submit.isEnabled(), 'the countdown to end');

    net.next('/api/password', 'hold');
    await submit.click();
    await page.getByRole('button', { name: 'Saving…' }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Saving…' }).isDisabled());
    net.release();
    await page.locator('#live').getByText('Password changed.').waitFor({ state: 'attached' });
    assert.ok(await focused(button));
    assert.equal(await field(page, 'Current password').count(), 0);
    await connected(page);
    assert.ok(await page.locator('#join').isHidden());
    assert.deepEqual(problems, []);
  }
});

test('Setup: a countdown ends with its form, and the Table line waits for a table', async (t) => {
  const { server, browser, open } = await rig(t);
  const { page, net, problems } = await open({}, { signedIn: true });
  await connected(page);
  await openSetup(page);
  await press(page, 'Set a password');
  await field(page, 'New password').fill(PASSWORD);
  await field(page, 'Type it again').fill(PASSWORD);
  net.next('/api/password', { status: 429, error: 'locked', retryAfterSec: 2 });
  await press(page, 'Set password');
  const live = page.locator('#live');
  await live.getByText('Too many tries. Wait 2 seconds.').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => said.push(document.getElementById('live')?.textContent ?? ''))
      .observe(document.getElementById('live') ?? document.body, { childList: true, characterData: true, subtree: true });
  });
  await press(page, 'Cancel');
  await page.waitForTimeout(3000);
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'said')), [], 'nothing is said of a form that is gone');

  const line = page.getByText(`Table: ${HOME.table}`);
  assert.ok(await line.isHidden());
  const table = await openTable(browser, server.url);
  await line.waitFor();
  await table.page.close();
  await line.waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
});

test('Setup: the password was changed elsewhere', async (t) => {
  const { open } = await rig(t);
  const { page, net } = await open({}, { signedIn: true });
  await connected(page);
  await openSetup(page);
  await press(page, 'Set a password');
  await field(page, 'New password').fill(PASSWORD);
  await field(page, 'Type it again').fill(PASSWORD);
  net.password = 'from another device';
  net.next('/api/password', { status: 409, error: 'stale' });
  await press(page, 'Set password');
  await seen(page, 'The password was changed on another device.');
  await seen(page, 'Set. DM devices sign in with your password.');

  await press(page, 'Change password');
  await field(page, 'Current password').fill(PASSWORD);
  await field(page, 'New password').fill(PASSWORD);
  await field(page, 'Type it again').fill(PASSWORD);
  net.signedIn = false;
  net.reason = 'expired';
  net.way = 'password';
  net.next('/api/password', { status: 401, error: 'signed-out' });
  await net.kick();
  await seen(page, 'This device needs the password again.');
});

test('Setup: with a public address, and each kind of install', async (t) => {
  const { open } = await rig(t);
  for (const [, options] of SIZES) {
    const off = await open(options, { signedIn: true, publicUrl: PUBLIC, install: 'docker' });
    await connected(off.page);
    await openSetup(off.page);
    await seen(off.page, 'Not set. Your public address is off. Open the setup link that the app prints when it starts.');
    assert.equal(await off.page.locator('#password-setup button:visible').count(), 0);
    await seen(off.page, '482 913');
    await seen(off.page, `DM on another device: ${HOME.dm}`);
    await seen(off.page, 'To update, run docker compose pull, then docker compose up -d. Your data is kept.');

    const on = await open(options, { signedIn: true, publicUrl: PUBLIC, password: PASSWORD, install: 'source' });
    await connected(on.page);
    await openSetup(on.page);
    await seen(on.page, `DM on another device: ${PUBLIC}`);
    await seen(on.page, 'To update, see the README.');
    await noSidewaysScroll(on.page);
  }
});

test('nothing scrolls sideways at 320 px', async (t) => {
  const { open } = await rig(t);
  const long = { publicUrl: 'https://a-rather-long-name-for-a-home-server.example.com' };
  for (const way of ['code', 'password', 'https', 'setup'] as const) {
    const { page } = await open(NARROW, { way, ...long });
    await page.locator('#join h1:visible').waitFor();
    await noSidewaysScroll(page);
  }
  const chosen = await open(NARROW, { way: 'setup' }, `#setup=${SETUP_KEY}`);
  await head(chosen.page, 'Choose your password');
  await noSidewaysScroll(chosen.page);
  const inside = await open(NARROW, { signedIn: true, password: PASSWORD, ...long });
  await connected(inside.page);
  await openSetup(inside.page);
  await press(inside.page, 'Change password');
  await noSidewaysScroll(inside.page);
});
