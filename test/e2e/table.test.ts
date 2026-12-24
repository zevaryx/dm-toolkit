import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { fakeYouTube, restartWith, shortServerTest, skewableClock, wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import type { DmClient } from './dm-client.ts';
import { HD, openPage, pictureReady, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import type { Opened, Server } from './real-helpers.ts';

type Wired = Opened & { net: Wire };

async function setUp(t: TestContext): Promise<{ server: Server; table: Wired; dm(): Promise<DmClient> }> {
  const server = await startServer(t);
  const browser = await startBrowser(t, 'document-user-activation-required');
  let net: Wire | null = null;
  const opened = await openPage(browser, `${server.url}/table`, HD, async (page) => {
    net = await wire(page);
    await fakeYouTube(page);
    await skewableClock(page);
  });
  assert.ok(net);
  return { server, table: { ...opened, net }, dm: () => startDmClient(t, server.url) };
}

const start = (page: Page) => page.getByRole('button', { name: 'Start session' });
const statuses = (net: Wire) => net.commands.flatMap((c) => (c.name === 'table.status' ? [c.status] : []));
const samples = (net: Wire) => net.commands.flatMap((c) => (c.name === 'test.sample' ? [c.sample] : []));

test('start session, map and token, then a lost connection and recovery', async (t) => {
  const { server, table, dm: joinDm } = await setUp(t);
  const dm = await joinDm();
  await dm.addToken({ text: 'Thora', at: { col: 19, row: 10 } });
  const { page, problems, net } = table;
  await page.getByText('Press once to turn on sound.').waitFor();
  await until(async () => start(page).evaluate((b) => b === document.activeElement), 'focus on the button');
  await page.keyboard.press('Enter');
  await start(page).waitFor({ state: 'hidden' });
  await pictureReady(page);
  await until(() => statuses(net).some((s) => s.audioReady && s.map === 'ready' && s.screen.w === 1920), 'table.status');

  // Default fit: 40 px per inch, the 40 x 22 map centred.
  const token = page.locator('.token');
  const box = await token.boundingBox();
  assert.ok(box);
  assert.ok(Math.abs(box.x + box.width / 2 - (160 + 19.5 * 40)) < 2);
  assert.ok(Math.abs(box.y + box.height / 2 - (100 + 10.5 * 40)) < 2);
  assert.ok(await page.locator('#message-top').isHidden());

  await page.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await server.stop();
  await page.locator('#lost-top').waitFor();
  assert.equal(await page.locator('#lost-top').textContent(), 'Reconnecting…');
  assert.ok(await page.locator('#picture canvas').isVisible());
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
    await p.route('**/tiles/*', (route) => (broken ? route.abort() : route.continue()));
  });
  await page.getByRole('status').getByText('Waiting for the DM\'s computer…').waitFor();
  assert.ok(net);
  (net as Wire).up();
  await page.getByRole('status').getByText('Map could not load. Check the DM screen.').waitFor();
  broken = false;
  await pictureReady(page);
  await page.locator('#message-top').waitFor({ state: 'hidden' });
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

test('table fit: outline, mouse and keys on the table, ruler grid, save', async (t) => {
  const { table, dm: joinDm } = await setUp(t);
  const tv = table.page;
  const dm = await joinDm();
  await start(tv).click();
  await dm.must({ name: 'fit.open' });
  await dm.must({ name: 'fit.size', widthIn: 40.5, heightIn: 22 });
  await tv.locator('#top-edge').waitFor();
  assert.ok(await tv.locator('#map-layer').isHidden());

  const draft = () => {
    const { activity } = dm.view();
    return activity.kind === 'fit' ? activity.draft : null;
  };
  const corner = (i: number) => draft()?.corners[i] ?? { x: 0, y: 0 };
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

  table.net.failNext('fit.nudge', 'corners-cross');
  await tv.keyboard.press('ArrowUp');
  await tv.getByRole('status').getByText('Corners cannot cross.').waitFor();

  await dm.must({ name: 'fit.step', step: 3 });
  await until(async () => (await tv.locator('#fit-layer line').count()) > 500, 'the grid and rulers');
  await dm.must({ name: 'fit.save' });
  await tv.locator('#map-layer').waitFor({ state: 'attached' });
  await until(() => tv.locator('#picture canvas').isVisible(), 'the map');
  assert.equal(dm.view().fitState, 'done');
  assert.deepEqual(table.problems, []);
});

test('load test with video: player uncovered, samples, result, reload', async (t) => {
  shortServerTest(t, 8000);
  const { table, dm: joinDm } = await setUp(t);
  const tv = table.page;
  const dm = await joinDm();
  await start(tv).click();
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  await dm.must({ name: 'test.start', url: 'https://youtu.be/M7lc1UVf-VE' });

  await until(() => table.net.commands.some((c) => c.name === 'test.running'), 'test.running', 15_000);
  await tv.getByText(/^Load test \d:\d\d left$/).first().waitFor();
  await tv.getByText(/^\d+ frames per second$/).first().waitFor();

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

  await dm.waitFor((v) => v.activity.kind === 'test' && v.activity.phase === 'asking', 'the question');
  await player.waitFor({ state: 'detached' });
  assert.ok(await player.count() === 0);
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await dm.must({ name: 'test.answer', smooth: true });
  const { lastTest } = dm.view();
  assert.equal(lastTest?.verdict, 'fail');
  assert.deepEqual(lastTest?.reasons, ['slow-picture']);
  await until(async () => (await tv.evaluate(() => document.documentElement.dataset['kept']).catch(() => 'yes')) === undefined, 'the reload');
  assert.deepEqual(table.problems, []);
});

test('load test without video, and stopping it, leaves the page loaded', async (t) => {
  const { table, dm: joinDm } = await setUp(t);
  const tv = table.page;
  const dm = await joinDm();
  await start(tv).click();
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  await dm.must({ name: 'test.start', url: null });
  await until(() => table.net.commands.some((c) => c.name === 'test.running'), 'test.running', 15_000);
  await tv.locator('#test-layer img').waitFor();
  assert.ok(await tv.locator('#video').isHidden());
  assert.ok(await tv.locator('#map-layer').isHidden());
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await dm.must({ name: 'test.stop' });
  assert.deepEqual(dm.view().lastTest?.reasons, ['stopped']);
  await until(() => tv.locator('#picture canvas').isVisible(), 'the map');
  assert.equal(await tv.locator('#test-layer img').count(), 0);
  assert.equal(await tv.evaluate(() => document.documentElement.dataset['kept']), 'yes');
});

test('YouTube\'s script is not fetched when this browser may be signed in as DM', async (t) => {
  const { table, dm: joinDm } = await setUp(t);
  const tv = table.page;
  let fetched = 0;
  tv.on('request', (request) => void (request.url().startsWith('https://www.youtube.com/') && fetched++));
  const dm = await joinDm();
  await start(tv).click();
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  // Signed in after the server last looked, or the answer cannot be had at all.
  for (const answer of ['signed-in', 'unreachable'] as const) {
    await tv.route('**/api/session', (route) => (answer === 'signed-in'
      ? route.fulfill({ json: { signedIn: true } })
      : route.abort()));
    await dm.must({ name: 'test.start', url: 'https://youtu.be/M7lc1UVf-VE' });
    await until(() => table.net.commands.filter((c) => c.name === 'test.failed').length === (answer === 'signed-in' ? 1 : 2), answer);
    await dm.waitFor((v) => v.activity.kind === 'play', 'the end of the test');
    assert.deepEqual(dm.view().lastTest?.reasons, ['video-not-loaded']);
    await tv.unroute('**/api/session');
  }
  assert.equal(fetched, 0);
});
