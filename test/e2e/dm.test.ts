import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join as joinPath } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, Page } from 'playwright';
import { addToken, restartWith, shortServerTest, wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { CODE, joinAsDm as join, openPage, openTable, startBrowser, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const LANDSCAPE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true };

async function setUp(t: TestContext, options: BrowserContextOptions = {}): Promise<{
  server: Server; net: Wire; page: Page; problems: string[];
}> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let net: Wire | null = null;
  const opened = await openPage(browser, server.url, options, async (page) => {
    net = await wire(page);
  });
  assert.ok(net);
  return { server, net, ...opened };
}

const moves = (net: Wire): number => net.commands.filter((c) => c.name === 'token.move').length;

/** On the map. The Tokens tab lists it too. */
const token = (page: Page) => page.getByRole('button', { name: /^Token, player, / });
const selected = (page: Page) => page.locator('.token.selected');

/** Signs in, with one token called Token where phase 1 had it. */
async function joinAsDm(page: Page, net: Wire): Promise<void> {
  await join(page);
  await addToken(net, { name: 'Token', at: { col: 19, row: 10 } });
  await token(page).waitFor();
}
const at = (page: Page, col: number, row: number) =>
  page.getByRole('button', { name: `Token, player, Medium, column ${col}, row ${row}`, exact: true });

/** Screen point at the middle of a square, numbered from 1 as people see it. */
async function square(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  const box = await page.locator('#map-image').boundingBox();
  assert.ok(box);
  return { x: box.x + ((col - 0.5) / 40) * box.width, y: box.y + ((row - 0.5) / 22) * box.height };
}

test('join: short, wrong, locked and right codes', async (t) => {
  const { server, page, problems } = await setUp(t);
  const code = page.getByLabel('Join code');
  const submit = page.getByRole('button', { name: 'Join', exact: true });
  const alert = page.getByRole('alert');

  await code.fill('123');
  await code.press('Enter');
  await alert.getByText('Enter all 6 digits.').waitFor();

  await code.fill('111 111');
  await submit.click();
  await alert.getByText('That code is not right. Check the app window and try again.').waitFor();
  assert.equal(await page.evaluate(() => {
    const field = document.activeElement;
    return field instanceof HTMLInputElement ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : '';
  }), '111 111');

  // The real server locks for a minute, so its answer is stood in for with a shorter one.
  await page.route('**/api/join', (route) => route.fulfill({ status: 429, json: { error: 'locked', retryAfterSec: 2 } }));
  await code.fill('000000');
  await submit.click();
  await page.getByText(/^Too many tries\. Wait \d+ seconds\.$/).first().waitFor();
  assert.ok(await submit.isDisabled());
  await until(() => submit.isEnabled(), 'the countdown to end');
  await page.unroute('**/api/join');

  await code.fill(' 482 913 ');
  await submit.click();
  await page.locator('#viewport[data-picture="ready"]').waitFor();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();

  // The server forgets its signed-in devices.
  await server.stop();
  await rm(joinPath(server.dataDir, 'devices.json'));
  await server.start();
  await page.getByText('This device needs the code again.').waitFor();
  assert.deepEqual(problems, []);
});

test('join says when the app cannot be reached, and signing out returns to it', async (t) => {
  const { net, page } = await setUp(t);
  await page.route('**/api/join', (route) => route.abort());
  await page.getByLabel('Join code').fill(CODE);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByText('Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.').waitFor();
  await page.unroute('**/api/join');
  await joinAsDm(page, net);
  await page.getByRole('button', { name: 'Setup' }).click();
  await page.route('**/api/signout', (route) => route.abort());
  await page.getByRole('button', { name: 'Sign out this device' }).click();
  await page.locator('#signout-error').getByText('Not sent. Try again.').waitFor();
  await page.unroute('**/api/signout');
  await page.getByRole('button', { name: 'Sign out this device' }).click();
  await page.getByRole('heading', { name: 'Join as DM' }).waitFor();
  assert.equal(await page.getByText('This device needs the code again.').count(), 0);
});

test('mouse: tap then tap, drag, and drops that are cancelled', async (t) => {
  const { net, page, problems } = await setUp(t);
  await joinAsDm(page, net);

  await token(page).click();
  await page.locator('#move-text').getByText('Token. Tap a square.').waitFor();
  const target = await square(page, 28, 10);
  await page.mouse.click(target.x, target.y);
  await at(page, 28, 10).waitFor();
  assert.equal(await selected(page).count(), 0);
  await until(() => net.view()?.open.tokens[0]?.col === 27, 'the move');

  // Tapping the token again, or Esc, deselects.
  await token(page).click();
  await token(page).click();
  assert.equal(await selected(page).count(), 0);
  await token(page).click();
  await page.keyboard.press('Escape');
  assert.equal(await selected(page).count(), 0);

  const from = await square(page, 28, 10);
  const to = await square(page, 5, 4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.getByText('Column 5, row 4').waitFor();
  await page.mouse.up();
  await at(page, 5, 4).waitFor();

  const sent = moves(net);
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
  assert.equal(moves(net), sent);
  assert.deepEqual(problems, []);
});

test('keyboard and move pad', async (t) => {
  const { net, page } = await setUp(t);
  await joinAsDm(page, net);
  await token(page).focus();
  await page.keyboard.press('ArrowRight');
  await at(page, 21, 11).waitFor();
  // The focus ring is black inside white, unlike the yellow ring of a selected token.
  const ring = await token(page).evaluate((b) => [getComputedStyle(b).outlineColor, getComputedStyle(b).boxShadow]);
  assert.deepEqual(ring, ['rgb(0, 0, 0)', 'rgb(255, 255, 255) 0px 0px 0px 6px']);
  await page.keyboard.press('Shift+ArrowDown');
  await at(page, 21, 16).waitFor();
  await page.keyboard.press('Enter');
  await selected(page).waitFor();
  await page.keyboard.press('Space');
  await selected(page).waitFor({ state: 'detached' });

  // The pad moves the selected token, and the map when there is none.
  await token(page).press('Enter');
  await page.getByRole('group', { name: 'Move Token' }).getByRole('button', { name: 'Up left' }).click();
  await at(page, 20, 15).waitFor();
  const box = await page.getByRole('button', { name: 'Down', exact: true }).boundingBox();
  assert.ok(box && box.width >= 48 && box.height >= 48);

  // The edge of the map is the end.
  await token(page).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  await at(page, 1, 15).waitFor();
  await page.getByRole('button', { name: 'Left', exact: true }).click();
  await at(page, 1, 15).waitFor();

  // A diagonal into an edge slides along it, and into a corner stops.
  await page.getByRole('button', { name: 'Up left' }).click();
  await at(page, 1, 14).waitFor();
  await token(page).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowUp');
  await at(page, 1, 1).waitFor();
  await page.getByRole('button', { name: 'Down left' }).click();
  await at(page, 1, 2).waitFor();
  await page.getByRole('button', { name: 'Up right' }).click();
  await at(page, 2, 1).waitFor();
  await page.getByRole('button', { name: 'Up right' }).click();
  await at(page, 3, 1).waitFor();
});

test('a slow move is dashed, a refused one returns', async (t) => {
  const { net, page } = await setUp(t);
  await joinAsDm(page, net);
  await token(page).click();
  net.hold('token.move');
  await page.getByRole('button', { name: 'Right', exact: true }).click();
  await at(page, 21, 11).waitFor();
  await page.locator('.token.unconfirmed').waitFor();
  net.release();
  await page.locator('.token.unconfirmed').waitFor({ state: 'detached' });

  net.failNext('token.move', 'off-map');
  await page.getByRole('button', { name: 'Right', exact: true }).click();
  await page.locator('#move-text').getByText('Move not sent. Try again.').waitFor();
  await at(page, 21, 11).waitFor();
});

test('connection lost: dimmed, moves off, Try now, and recovery', async (t) => {
  const { net, server, page } = await setUp(t);
  await joinAsDm(page, net);
  await token(page).click();
  await server.stop();
  await page.getByText('Not connected. Trying again.').waitFor();
  await page.getByText('Reconnecting…', { exact: true }).first().waitFor();
  assert.ok(await token(page).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Up', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Try now' }).waitFor();
  await server.start();
  await page.getByRole('button', { name: 'Try now' }).click();
  await at(page, 20, 11).waitFor();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  assert.ok(await token(page).isEnabled());
  await selected(page).waitFor();
});

test('setup: screens, banners, and disabled fit and test', async (t) => {
  const { net, server, page } = await setUp(t);
  await joinAsDm(page, net);
  const banner = 'Table display is not connected. Players cannot see moves.';
  await page.locator('#notice-table').getByText(banner).waitFor();
  await page.locator('#live').getByText(banner).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Setup' }).click();
  await page.getByText(`Table display: not connected. On the table computer, open ${server.url}/table`).waitFor();
  await page.locator('#join-code').getByText('482 913').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Table fit' }).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Start test' }).isDisabled());

  const video = page.getByLabel('Include YouTube video');
  await video.uncheck();
  await page.getByText('Plays a large map and sound together for 2 minutes.').waitFor();
  assert.ok(await page.locator('#setup').getByLabel('YouTube link').isDisabled());

});

test('large squares: a tap on the ring beyond the token button cancels', async (t) => {
  const { net, page } = await setUp(t, { viewport: { width: 2400, height: 1300 } });
  await joinAsDm(page, net);
  const middle = (): Promise<number> => token(page).locator('.disc').evaluate((circle) => {
    const box = circle.getBoundingClientRect();
    return box.left + box.width / 2;
  });
  const unselected = await middle();
  await token(page).click();
  await selected(page).waitFor();
  assert.ok(Math.abs(await middle() - unselected) < 0.5, 'selecting does not shift the circle');
  const point = await token(page).evaluate((button) => {
    const box = button.getBoundingClientRect();
    const circle = button.querySelector('.disc')!.getBoundingClientRect();
    const x = circle.left + circle.width / 2 + circle.width / 2 + 6;
    return { x, y: circle.top + circle.height / 2, outside: x > box.right };
  });
  assert.ok(point.outside, 'the ring reaches past the button');
  const before = moves(net);
  await page.mouse.click(point.x, point.y);
  await selected(page).waitFor({ state: 'detached' });
  assert.equal(moves(net), before);
});

test('setup: every kind of last result', async (t) => {
  const { net, server, page } = await setUp(t);
  await joinAsDm(page, net);
  await page.getByRole('button', { name: 'Setup' }).click();
  const finishedAt = new Date().toISOString();
  await restartWith(server, {
    lastTest: {
      verdict: 'fail', reasons: ['slow-picture', 'video-stalls', 'stutter-reported'], withVideo: true,
      averageFps: 21.4, lowestFps: 9, videoStalls: 3, finishedAt,
    },
  });
  await page.locator('#result-verdict').getByText(
    'Fail. The table display struggled: picture was slow, video stopped to load 3 times, you saw or heard stutter.',
  ).waitFor();
  await page.getByText(/Run it again without YouTube\. If that passes/).waitFor();
  await page.getByText('Average 21 frames per second, lowest 9. With YouTube.').waitFor();
  const unfinished = { verdict: 'not-finished', withVideo: true, averageFps: null, lowestFps: null, videoStalls: 0, finishedAt } as const;
  await restartWith(server, { lastTest: { ...unfinished, reasons: ['video-not-loaded'] } });
  await page.locator('#result-verdict').getByText('Not finished: video could not load (is there internet?)').waitFor();
  // The result is above the form that starts the next test.
  const result = await page.locator('#test-result').boundingBox();
  const form = await page.locator('#test-form').boundingBox();
  assert.ok(result && form && result.y + result.height <= form.y);
});

test('phone: a tap beside the selected token, inside its grab area, moves there', async (t) => {
  const { net, page } = await setUp(t, PHONE);
  await joinAsDm(page, net);
  const beside = await square(page, 22, 11); // about 19 px from the centre, outside the ring
  const box = await token(page).boundingBox();
  assert.ok(box && beside.x < box.x + box.width, 'the neighbour is under the token button');

  // Not selected yet: the tap only selects.
  await page.touchscreen.tap(beside.x, beside.y);
  await selected(page).waitFor();
  assert.equal(moves(net), 0);
  await page.touchscreen.tap(beside.x, beside.y);
  await at(page, 22, 11).waitFor();
  await selected(page).waitFor({ state: 'detached' });
  assert.equal(net.commands.find((c) => c.name === 'token.move')?.input, 'tap');

  // On its own square it deselects, as before.
  await page.waitForTimeout(200); // the 100 ms glide
  const own = await square(page, 22, 11);
  await page.touchscreen.tap(own.x, own.y);
  await selected(page).waitFor();
  await page.touchscreen.tap(own.x, own.y);
  await selected(page).waitFor({ state: 'detached' });
  assert.equal(moves(net), 1);
});

test('phone: a tap off centre but on the selection ring deselects', async (t) => {
  const { net, page } = await setUp(t, PHONE);
  await joinAsDm(page, net);
  const centre = await square(page, 20, 11);
  const next = await square(page, 21, 11);
  const onRing = { x: centre.x + 12, y: centre.y };
  assert.ok(onRing.x > (centre.x + next.x) / 2, 'the point is past the token\'s own square');

  await page.touchscreen.tap(centre.x, centre.y);
  await selected(page).waitFor();
  await page.touchscreen.tap(onRing.x, onRing.y);
  await selected(page).waitFor({ state: 'detached' });
  assert.equal(moves(net), 0);
  assert.ok(await at(page, 20, 11).isVisible());
});

test('selecting a token never moves the map', async (t) => {
  for (const options of [PHONE, LANDSCAPE]) {
    const { net, page } = await setUp(t, options);
    await joinAsDm(page, net);
    const before = await page.locator('#viewport').boundingBox();
    await token(page).tap();
    await selected(page).waitFor();
    assert.deepEqual(await page.locator('#viewport').boundingBox(), before);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByRole('button', { name: 'Setup' }).click();
    assert.ok(await page.locator('#action-bar').isHidden());
  }
});

test('phone: tabs, touch tap and touch drag', async (t) => {
  const { net, page, problems } = await setUp(t, PHONE);
  await joinAsDm(page, net);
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

test('phone: the question and the result of a load test are brought into view', async (t) => {
  shortServerTest(t, 2500);
  const server = await startServer(t);
  const browser = await startBrowser(t);
  await openTable(browser, server.url);
  const { page, problems } = await openPage(browser, server.url, PHONE);
  await join(page);
  await page.getByRole('button', { name: 'Setup' }).click();
  await page.getByLabel('Include YouTube video').uncheck();
  await page.getByRole('button', { name: 'Start test' }).click();
  await page.getByRole('button', { name: 'Stop test' }).waitFor();
  const heading = page.getByRole('heading', { name: 'Load test' });
  const focused = () => heading.evaluate((h) => h === document.activeElement);

  // The DM goes back to the map while the test runs.
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  const yes = page.getByRole('button', { name: 'Yes' });
  await yes.waitFor({ timeout: 20_000 });
  assert.ok(await focused());
  const box = await yes.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 844);

  await yes.focus();
  await page.keyboard.press('Enter');
  await page.locator('#result-verdict').waitFor();
  assert.ok(await focused(), 'focus is not lost with the buttons');
  const verdict = await page.locator('#result-verdict').boundingBox();
  assert.ok(verdict && verdict.y >= 0 && verdict.y + verdict.height <= 844);
  assert.deepEqual(problems, []);
});
