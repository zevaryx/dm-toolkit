import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { joinAsDm, openPage, startApp, startBrowser, until } from './helpers.ts';
import type { TestApp } from './helpers.ts';

async function setUp(t: TestContext, options: Parameters<typeof openPage>[2] = {}): Promise<{ app: TestApp; page: Page; problems: string[] }> {
  const app = await startApp();
  t.after(() => app.close());
  const browser = await startBrowser(t);
  return { app, ...await openPage(browser, app.url, options) };
}

const token = (page: Page) => page.getByRole('button', { name: /^Token, column/ });
const at = (page: Page, col: number, row: number) =>
  page.getByRole('button', { name: `Token, column ${col}, row ${row}`, exact: true });

/** Screen point at the middle of a square, numbered from 1 as people see it. */
async function square(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  const box = await page.locator('#stage').boundingBox();
  assert.ok(box);
  return { x: box.x + ((col - 0.5) / 40) * box.width, y: box.y + ((row - 0.5) / 22) * box.height };
}

test('join: short, wrong, locked and right codes', async (t) => {
  const { app, page, problems } = await setUp(t);
  const code = page.getByLabel('Join code');
  const join = page.getByRole('button', { name: 'Join', exact: true });
  const alert = page.getByRole('alert');

  await code.fill('123');
  await code.press('Enter');
  await alert.getByText('Enter all 6 digits.').waitFor();

  await code.fill('111 111');
  await join.click();
  await alert.getByText('That code is not right. Check the app window and try again.').waitFor();
  assert.equal(await page.evaluate(() => {
    const field = document.activeElement;
    return field instanceof HTMLInputElement ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : '';
  }), '111 111');

  await code.fill('000000');
  await join.click();
  await page.getByText(/^Too many tries\. Wait \d+ seconds\.$/).first().waitFor();
  assert.ok(await join.isDisabled());
  await until(() => join.isEnabled(), 'the countdown to end');

  await code.fill(' 482 913 ');
  await join.click();
  await at(page, 12, 7).waitFor();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();

  app.fake.expire();
  await page.getByText('This device needs the code again.').waitFor();
  assert.deepEqual(problems, []);
});

test('join says when the app cannot be reached, and signing out returns to it', async (t) => {
  const { app, page } = await setUp(t);
  await page.route('**/api/join', (route) => route.abort());
  await page.getByLabel('Join code').fill(app.joinCode);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByText('Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.').waitFor();
  await page.unroute('**/api/join');
  await joinAsDm(page, app);
  await page.getByRole('button', { name: 'Sign out this device' }).click();
  await page.getByRole('heading', { name: 'Join as DM' }).waitFor();
  assert.equal(await page.getByText('This device needs the code again.').count(), 0);
});

test('mouse: tap then tap, drag, and drops that are cancelled', async (t) => {
  const { app, page, problems } = await setUp(t);
  await joinAsDm(page, app);

  await token(page).click();
  await page.getByText('Token selected. Tap a square.').first().waitFor();
  const target = await square(page, 20, 10);
  await page.mouse.click(target.x, target.y);
  await at(page, 20, 10).waitFor();
  assert.ok(await page.locator('#selected-hint').isHidden());
  await until(() => app.fake.state.tokens[0]?.col === 19, 'the move');

  // Tapping the token again, or Esc, deselects.
  await token(page).click();
  await token(page).click();
  assert.ok(await page.locator('#selected-hint').isHidden());
  await token(page).click();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#selected-hint').isHidden());

  const from = await square(page, 20, 10);
  const to = await square(page, 5, 4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.getByText('Column 5, row 4').waitFor();
  await page.mouse.up();
  await at(page, 5, 4).waitFor();

  const sent = app.fake.commands.filter((c) => c.name === 'token.move').length;
  await page.mouse.move(to.x, to.y);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(to.x, to.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await at(page, 5, 4).waitFor();
  assert.equal(app.fake.commands.filter((c) => c.name === 'token.move').length, sent);
  assert.deepEqual(problems, []);
});

test('keyboard and move pad', async (t) => {
  const { app, page } = await setUp(t);
  await joinAsDm(page, app);
  await token(page).focus();
  await page.keyboard.press('ArrowRight');
  await at(page, 13, 7).waitFor();
  await page.keyboard.press('Shift+ArrowDown');
  await at(page, 13, 12).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('#selected-hint').waitFor();
  await page.keyboard.press('Space');
  await page.locator('#selected-hint').waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'Up left' }).click();
  await at(page, 12, 11).waitFor();
  const box = await page.getByRole('button', { name: 'Down', exact: true }).boundingBox();
  assert.ok(box && box.width >= 48 && box.height >= 48);

  // The edge of the map is the end.
  await token(page).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  await at(page, 1, 11).waitFor();
  await page.getByRole('button', { name: 'Left', exact: true }).click();
  await at(page, 1, 11).waitFor();
});

test('a slow move is dashed, a refused one returns', async (t) => {
  const { app, page } = await setUp(t);
  await joinAsDm(page, app);
  app.fake.hold('token.move');
  await page.getByRole('button', { name: 'Right', exact: true }).click();
  await at(page, 13, 7).waitFor();
  await page.locator('.token.unconfirmed').waitFor();
  app.fake.release();
  await page.locator('.token.unconfirmed').waitFor({ state: 'detached' });

  app.fake.failNext('token.move', 'off-map');
  await page.getByRole('button', { name: 'Right', exact: true }).click();
  await page.getByText('Move not sent. Try again.').waitFor();
  await at(page, 13, 7).waitFor();
});

test('connection lost: dimmed, moves off, Try now, and recovery', async (t) => {
  const { app, page } = await setUp(t);
  await joinAsDm(page, app);
  app.fake.down();
  await page.getByText('Not connected. Trying again.').waitFor();
  await page.getByText('Reconnecting…', { exact: true }).first().waitFor();
  assert.ok(await token(page).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Up', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Try now' }).waitFor();
  app.fake.state.tokens = [{ id: 't1', name: 'Token', col: 2, row: 2 }];
  app.fake.up();
  await page.getByRole('button', { name: 'Try now' }).click();
  await at(page, 3, 3).waitFor();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  assert.ok(await token(page).isEnabled());
});

test('setup: screens, banners, and disabled fit and test', async (t) => {
  const { app, page } = await setUp(t);
  await joinAsDm(page, app);
  await page.getByText('Table display is not connected. Players cannot see moves.').waitFor();
  await page.getByText('Table display: not connected. On the table computer, open http://192.168.1.20:3000/table').waitFor();
  await page.getByText('482 913').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Table fit' }).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Start test' }).isDisabled());

  const video = page.getByLabel('Include YouTube video');
  await video.uncheck();
  await page.getByText('Plays a large map and sound together for 2 minutes.').waitFor();
  assert.ok(await page.getByLabel('YouTube link').isDisabled());

  app.fake.state.mapOverflows = true;
  app.fake.broadcast();
  await page.getByText('This map is bigger than the table. Edges are cut off.').waitFor();
});

test('setup: every kind of last result', async (t) => {
  const { app, page } = await setUp(t);
  await joinAsDm(page, app);
  app.fake.state.lastTest = {
    verdict: 'fail', reasons: ['slow-picture', 'video-stalls', 'stutter-reported'], withVideo: true,
    averageFps: 21.4, lowestFps: 9, videoStalls: 3, finishedAt: new Date().toISOString(),
  };
  app.fake.broadcast();
  await page.locator('#result-verdict').getByText(
    'Fail. The table display struggled: picture was slow, video stopped to load 3 times, you saw or heard stutter.',
  ).waitFor();
  await page.getByText(/Run it again without YouTube\. If that passes/).waitFor();
  await page.getByText('Average 21 frames per second, lowest 9. With YouTube.').waitFor();
  app.fake.state.lastTest = {
    verdict: 'not-finished', reasons: ['video-not-loaded'], withVideo: true,
    averageFps: null, lowestFps: null, videoStalls: 0, finishedAt: new Date().toISOString(),
  };
  app.fake.broadcast();
  await page.locator('#result-verdict').getByText('Not finished: video could not load (is there internet?)').waitFor();
});

test('phone: tabs, touch tap and touch drag', async (t) => {
  const { app, page, problems } = await setUp(t, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await joinAsDm(page, app);
  const grab = await token(page).boundingBox();
  assert.ok(grab && grab.width >= 44 && grab.height >= 44);
  assert.ok(await page.getByRole('heading', { name: 'Setup' }).isHidden());

  await token(page).tap();
  const target = await square(page, 30, 15);
  await page.touchscreen.tap(target.x, target.y);
  await at(page, 30, 15).waitFor();

  // Playwright has no touch drag, so it is sent through the DevTools protocol.
  const cdp = await page.context().newCDPSession(page);
  await page.waitForTimeout(200); // the 100 ms glide
  const from = await square(page, 30, 15);
  const to = await square(page, 8, 8);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= 5; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 5, y: from.y + ((to.y - from.y) * i) / 5 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await at(page, 8, 8).waitFor();

  await page.getByRole('button', { name: 'Setup' }).click();
  await page.getByRole('heading', { name: 'Setup' }).waitFor();
  assert.ok(await token(page).isHidden());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(problems, []);
});
