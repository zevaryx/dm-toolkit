import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, Page } from 'playwright';
import { fakeYouTube, restartWith, shortServerTest, skewableClock, wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { HD, joinAsDm, openPage, startBrowser, startServer, until } from './real-helpers.ts';
import type { Opened, Server } from './real-helpers.ts';

type Wired = Opened & { net: Wire };

async function setUp(t: TestContext): Promise<{
  server: Server; table: Wired; dm(options?: BrowserContextOptions): Promise<Wired>;
}> {
  const server = await startServer(t);
  const browser = await startBrowser(t, 'document-user-activation-required');
  async function open(url: string, options: BrowserContextOptions, prepare?: (page: Page) => Promise<void>): Promise<Wired> {
    let net: Wire | null = null;
    const opened = await openPage(browser, url, options, async (page) => {
      net = await wire(page);
      await prepare?.(page);
    });
    assert.ok(net);
    return { ...opened, net };
  }
  const table = await open(`${server.url}/table`, HD, async (page) => {
    await fakeYouTube(page);
    await skewableClock(page);
  });
  return {
    server, table,
    async dm(options = {}) {
      const dm = await open(server.url, options);
      await joinAsDm(dm.page);
      return dm;
    },
  };
}

const start = (page: Page) => page.getByRole('button', { name: 'Start session' });
const statuses = (net: Wire) => net.commands.flatMap((c) => (c.name === 'table.status' ? [c.status] : []));
const samples = (net: Wire) => net.commands.flatMap((c) => (c.name === 'test.sample' ? [c.sample] : []));

test('start session, map and token, then a lost connection and recovery', async (t) => {
  const { server, table } = await setUp(t);
  const { page, problems, net } = table;
  await page.getByText('Press once to turn on sound.').waitFor();
  await until(async () => start(page).evaluate((b) => b === document.activeElement), 'focus on the button');
  await page.keyboard.press('Enter');
  await start(page).waitFor({ state: 'hidden' });
  await page.locator('#map-image').waitFor();
  await until(() => statuses(net).some((s) => s.audioReady && s.map === 'ready' && s.screen.w === 1920), 'table.status');

  // Default fit: 40 px per inch, the 40 x 22 map centred.
  const token = page.locator('.token');
  const box = await token.boundingBox();
  assert.ok(box);
  assert.ok(Math.abs(box.x + box.width / 2 - (160 + 19.5 * 40)) < 2);
  assert.ok(Math.abs(box.y + box.height / 2 - (100 + 10.5 * 40)) < 2);
  assert.equal((await page.locator('body').innerText()).trim(), '');

  await page.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await server.stop();
  await page.locator('#lost-top').waitFor();
  assert.equal(await page.locator('#lost-top').textContent(), 'Reconnecting…');
  assert.ok(await page.locator('#map-image').isVisible());
  await restartWith(server, { token: { col: 30, row: 10 } });
  await page.locator('#lost').waitFor({ state: 'hidden' });
  await until(async () => (await token.getAttribute('data-col')) === '30', 'the new position');
  assert.equal(await page.evaluate(() => document.documentElement.dataset['kept']), 'yes');
  await until(() => page.evaluate(() => document.body.classList.contains('idle')), 'the cursor to hide');
  assert.deepEqual(problems, []);
});

test('waiting and map failure messages, and the retry', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let broken = true;
  let net: Wire | null = null;
  const { page } = await openPage(browser, `${server.url}/table`, HD, async (p) => {
    net = await wire(p);
    net.down();
    await p.route('**/maps/sample.png', (route) => (broken ? route.abort() : route.continue()));
  });
  await page.getByRole('status').getByText('Waiting for the DM\'s computer…').waitFor();
  assert.ok(net);
  (net as Wire).up();
  await page.getByRole('status').getByText('Map could not load. Check the DM screen.').waitFor();
  broken = false;
  await page.locator('#map-image').waitFor();
});

test('a window too small to describe is not reported to the server', async (t) => {
  const { table } = await setUp(t);
  const { page, net, problems } = table;
  await until(() => statuses(net).length > 0, 'table.status');
  await page.setViewportSize({ width: 800, height: 150 });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 800, height: 600 });
  await until(() => statuses(net).some((s) => s.screen.h === 600), 'the new size');
  assert.ok(statuses(net).every((s) => s.screen.h >= 200));
  assert.deepEqual(problems, []);
});

test('a dragged window edge reports only the size it settles on', async (t) => {
  const { table } = await setUp(t);
  const { page, net, problems } = table;
  await until(() => statuses(net).some((s) => s.map === 'ready'), 'table.status');
  await page.waitForTimeout(800); // the sound check reports too
  const before = statuses(net).length;
  for (let width = 1900; width >= 1800; width -= 10) await page.setViewportSize({ width, height: 1080 });
  await until(() => statuses(net).some((s) => s.screen.w === 1800), 'the settled size');
  await page.waitForTimeout(300);
  assert.ok(statuses(net).length - before <= 2, 'far fewer than one per resize');
  assert.equal(statuses(net).at(-1)?.screen.w, 1800);
  assert.deepEqual(problems, []);
});

test('table fit from both pages: size, mouse and keys, ruler grid, save', async (t) => {
  const { table, dm: openDm } = await setUp(t);
  const tv = table.page;
  const dm = await openDm();
  const phone = dm.page;
  await start(tv).click();

  await phone.getByRole('button', { name: 'Table fit' }).click();
  const title = phone.getByRole('heading', { name: 'Step 1 of 3: Mark the table' });
  await title.waitFor();
  assert.ok(await title.evaluate((h) => h === document.activeElement));
  await phone.getByText('Check it is square: both diagonals should measure 50 1/8 in.').waitFor();
  await phone.locator('#size-decimals').getByText('Use decimals, for example 10.25.').waitFor();
  await phone.getByLabel('Width (inches)').fill('5');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByText('Enter a size between 10 and 100 inches.').waitFor();
  await phone.getByLabel('Width (inches)').fill('40.5');
  await phone.getByLabel('Height (inches)').fill('22');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByRole('heading', { name: 'Step 2 of 3: Put each corner on its mark' }).waitFor();
  await tv.locator('#top-edge').waitFor();
  assert.ok(await tv.locator('#map-image').isHidden());

  const draft = () => {
    const activity = dm.net.view()?.activity;
    return activity?.kind === 'fit' ? activity.draft : null;
  };
  const corner = (i: number) => draft()?.corners[i] ?? { x: 0, y: 0 };
  const first = { ...corner(0) };
  await phone.getByRole('button', { name: 'Right', exact: true }).click();
  await until(() => corner(0).x === first.x + 1, 'a fine nudge');
  await phone.getByRole('button', { name: 'Coarse' }).click();
  await phone.getByRole('button', { name: 'Down', exact: true }).click();
  await until(() => corner(0).y === first.y + 20, 'a coarse nudge');

  // Holding a button repeats.
  const left = await phone.getByRole('button', { name: 'Left', exact: true }).boundingBox();
  assert.ok(left);
  await phone.mouse.move(left.x + 24, left.y + 24);
  await phone.mouse.down();
  await until(() => corner(0).x <= first.x - 39, 'repeats');
  await phone.mouse.up();

  await phone.keyboard.press('3');
  await until(() => draft()?.selected === 2, 'corner 3 selected');
  const third = { ...corner(2) };
  await phone.keyboard.press('Shift+ArrowLeft');
  await until(() => corner(2).x === third.x - 20, 'keys on the DM page');

  // Keys and mouse on the table.
  const second = { ...corner(1) };
  await tv.keyboard.press('2');
  await tv.keyboard.press('ArrowDown');
  await until(() => corner(1).y === second.y + 1, 'keys on the table');
  await tv.mouse.click(second.x, second.y + 1);
  await tv.mouse.move(second.x - 90, second.y + 70, { steps: 3 });
  await tv.mouse.click(second.x - 90, second.y + 70);
  await until(() => Math.abs(corner(1).x - (second.x - 90)) <= 1, 'the dropped corner');

  // Keys pressed while a nudge is on its way are added up and sent as one.
  const nudges = () => table.net.commands.flatMap((c) => (c.name === 'fit.nudge' ? [c.dy] : []));
  const before = nudges().length;
  const y = corner(1).y;
  table.net.hold('fit.nudge');
  for (let i = 0; i < 5; i++) await tv.keyboard.press('ArrowDown');
  await tv.keyboard.press('Shift+ArrowDown');
  await tv.keyboard.press('Shift+ArrowDown');
  assert.deepEqual(nudges().slice(before), [1]);
  table.net.release();
  await until(() => corner(1).y === y + 45, 'the combined nudges');
  assert.deepEqual(nudges().slice(before), [1, 20, 20, 4]);

  // A selection made while nudges wait is not undone by them, and the next arrow moves it.
  const [two, four] = [corner(1), corner(3)];
  table.net.hold('fit.nudge');
  await tv.keyboard.press('ArrowDown');
  await tv.keyboard.press('ArrowDown');
  await tv.keyboard.press('4');
  await tv.keyboard.press('ArrowUp');
  table.net.release();
  await until(() => corner(3).y === four.y - 1 && draft()?.selected === 3, 'corner 4 moved');
  assert.equal(corner(1).y, two.y + 2);
  await phone.keyboard.press('3');
  await until(() => draft()?.selected === 2, 'corner 3 selected again');

  dm.net.failNext('fit.nudge', 'corners-cross');
  await phone.keyboard.press('ArrowUp');
  await phone.getByText('Corners cannot cross.').waitFor();

  await phone.getByRole('button', { name: 'Reset corners' }).click();
  const dialog = phone.getByRole('dialog', { name: 'Reset all 4 corners?' });
  await dialog.waitFor();
  assert.ok(await dialog.getByRole('button', { name: 'Keep' }).evaluate((b) => b === document.activeElement));
  await phone.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(!dm.net.commands.some((c) => c.name === 'fit.reset'));

  await phone.locator('#to-3').click();
  await phone.getByRole('heading', { name: 'Step 3 of 3: Check with a ruler' }).waitFor();
  await until(async () => (await tv.locator('#fit-layer line').count()) > 500, 'the grid and rulers');
  await phone.getByRole('button', { name: 'Squares measure wrong?' }).click();
  await phone.getByLabel('10 squares across measure').fill('9.8');
  await phone.getByLabel('10 squares down measure').fill('10');
  await phone.getByRole('button', { name: 'Adjust' }).click();
  await until(() => Math.abs((draft()?.widthIn ?? 0) - 39.69) < 0.001, 'the rescale');
  await until(async () => (await phone.getByLabel('10 squares across measure').inputValue()) === '', 'cleared fields');
  const adjusted = phone.locator('#adjusted');
  await adjusted.getByText('Adjusted. Measure again.').waitFor();
  await phone.getByLabel('10 squares down measure').pressSequentially('1');
  assert.equal(await adjusted.textContent(), '');

  dm.net.failNext('fit.save', 'save-failed');
  await phone.getByRole('button', { name: 'Save' }).click();
  await phone.getByText('Could not save. Your changes are still here. Try again.').waitFor();
  await phone.getByRole('button', { name: 'Save' }).click();
  await phone.getByText('Table fit saved.').first().waitFor();
  await phone.locator('#fit-state').getByText('Done', { exact: true }).waitFor();
  await tv.locator('#map-image').waitFor();

  // Cancel asks first, and a lost table disables the steps.
  await phone.getByRole('button', { name: 'Table fit' }).click();
  await title.waitFor();
  await tv.close();
  await phone.getByText('Table display disconnected. Waiting…').waitFor();
  // Offline, the DM's own connection is the problem to report, not the table.
  dm.net.down();
  await phone.locator('#fit-waiting').getByText('Not connected. Trying again.').waitFor();
  dm.net.up();
  await phone.getByText('Table display disconnected. Waiting…').waitFor();
  assert.ok(await phone.getByRole('button', { name: 'Next' }).isDisabled());
  await phone.getByRole('button', { name: 'Cancel' }).first().click();
  await phone.getByRole('button', { name: 'Discard' }).click();
  await phone.getByRole('button', { name: 'Table fit' }).waitFor();
  assert.deepEqual([...table.problems, ...dm.problems], []);
});

test('load test with video: player uncovered, samples, result, reload', async (t) => {
  shortServerTest(t, 8000);
  const { table, dm: openDm } = await setUp(t);
  const tv = table.page;
  const dm = await openDm();
  const phone = dm.page;
  await phone.getByText('Table display: waiting for Start session').waitFor();
  await phone.getByText('Press Start session on the table first.').waitFor();
  await start(tv).click();
  await phone.getByText('Table display: ready').waitFor();

  await phone.getByLabel('YouTube link').fill('https://example.com/nope');
  await phone.getByRole('button', { name: 'Start test' }).click();
  await phone.getByText('That is not a YouTube video link.').waitFor();
  await phone.getByLabel('YouTube link').fill('https://youtu.be/M7lc1UVf-VE');
  await phone.getByRole('button', { name: 'Start test' }).click();

  await until(() => table.net.commands.some((c) => c.name === 'test.running'), 'test.running', 15_000);
  await tv.getByText(/^Load test \d:\d\d left$/).first().waitFor();
  await tv.getByText(/^\d+ frames per second$/).first().waitFor();
  await phone.getByRole('button', { name: 'Stop test' }).waitFor();

  const player = tv.locator('#video iframe');
  const box = await player.boundingBox();
  assert.ok(box && box.width === 480 && box.height === 270);
  // Nothing is drawn over the player: every sampled point hits the iframe.
  const clear = await player.evaluate((frame) => {
    const r = frame.getBoundingClientRect();
    return [0.01, 0.5, 0.99].every((fx) => [0.01, 0.5, 0.99].every((fy) =>
      document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy) === frame));
  });
  assert.ok(clear);
  for (const id of ['#message-top span', '#message-bottom span']) {
    for (const text of await tv.locator(id).all()) {
      const r = await text.boundingBox();
      assert.ok(r && (r.y + r.height < box.y || r.y > box.y + box.height), 'text is clear of the player');
    }
  }

  await until(() => samples(table.net).length >= 2, 'samples', 6000);
  await tv.evaluate(() => { document.documentElement.dataset['skew'] = '119950'; });
  await until(() => samples(table.net).at(-1)?.second === 119, 'the last sample');
  // The frozen seconds are not sent: the server counts them as no frames.
  const sent = samples(table.net).map((s) => s.second);
  assert.ok(sent.length < 15, `${sent.length} samples`);
  assert.deepEqual(sent.slice(0, -1), Array.from({ length: sent.length - 1 }, (_, i) => i));
  assert.ok((samples(table.net)[0]?.frames ?? 0) > 0);

  await phone.getByText('Did the video and sound play smoothly?').first().waitFor();
  assert.ok(await player.count() === 0);
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  dm.net.failNext('test.answer', 'wrong-step');
  await phone.getByRole('button', { name: 'Yes' }).click();
  await phone.locator('#answer-error').getByText('Not sent. Try again.').waitFor();
  await phone.getByRole('button', { name: 'Yes' }).click();
  await phone.locator('#result-verdict').getByText(/^Fail\. The table display struggled: picture was slow/).waitFor();
  await until(async () => (await tv.evaluate(() => document.documentElement.dataset['kept']).catch(() => 'yes')) === undefined, 'the reload');
  assert.deepEqual([...table.problems, ...dm.problems], []);
});

test('load test without video, and stopping it, leaves the page loaded', async (t) => {
  const { table, dm: openDm } = await setUp(t);
  const tv = table.page;
  const dm = await openDm();
  await start(tv).click();
  await dm.page.getByLabel('Include YouTube video').uncheck();
  await dm.page.getByRole('button', { name: 'Start test' }).click();
  await until(() => table.net.commands.some((c) => c.name === 'test.running'), 'test.running', 15_000);
  await tv.locator('#test-layer img').waitFor();
  assert.ok(await tv.locator('#video').isHidden());
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await dm.page.getByRole('button', { name: 'Stop test' }).click();
  await dm.page.locator('#result-verdict').getByText('Not finished: you stopped it').waitFor();
  await tv.locator('#map-image').waitFor();
  assert.equal(await tv.locator('#test-layer img').count(), 0);
  assert.equal(await tv.evaluate(() => document.documentElement.dataset['kept']), 'yes');
});

test('phone: the question and the result of a test are brought into view', async (t) => {
  shortServerTest(t, 2500);
  const { table, dm: openDm } = await setUp(t);
  await start(table.page).click();
  const { page, problems } = await openDm({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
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

test('YouTube\'s script is not fetched when this browser may be signed in as DM', async (t) => {
  const { table, dm: openDm } = await setUp(t);
  const tv = table.page;
  let fetched = 0;
  tv.on('request', (request) => void (request.url().startsWith('https://www.youtube.com/') && fetched++));
  const dm = await openDm();
  await start(tv).click();
  // Signed in after the server last looked, or the answer cannot be had at all.
  for (const answer of ['signed-in', 'unreachable'] as const) {
    await tv.route('**/api/session', (route) => (answer === 'signed-in'
      ? route.fulfill({ json: { signedIn: true } })
      : route.abort()));
    await dm.page.getByRole('button', { name: 'Start test' }).click();
    await dm.page.getByRole('button', { name: 'Start test' }).waitFor();
    await until(() => table.net.commands.filter((c) => c.name === 'test.failed').length === (answer === 'signed-in' ? 1 : 2), answer);
    await dm.page.locator('#result-verdict').getByText('Not finished: video could not load (is there internet?)').waitFor();
    await tv.unroute('**/api/session');
  }
  assert.equal(fetched, 0);
});
