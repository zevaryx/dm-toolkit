import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { fakeYouTube, joinAsDm, openPage, startApp, startBrowser, until } from './helpers.ts';
import type { Screen, TestApp } from './helpers.ts';

const HD = { viewport: { width: 1920, height: 1080 } };

async function setUp(t: TestContext): Promise<{ app: TestApp; table: Screen; dm(): Promise<Screen> }> {
  const app = await startApp();
  t.after(() => app.close());
  const browser = await startBrowser(t);
  const table = await openPage(browser, `${app.url}/table`, HD, async (page) => {
    await fakeYouTube(page);
    // Lets a test skip ahead in time without waiting two minutes.
    await page.addInitScript(() => {
      const real = performance.now.bind(performance);
      performance.now = () => real() + Number(document.documentElement.dataset['skew'] ?? 0);
    });
  });
  return {
    app, table,
    async dm() {
      const dm = await openPage(browser, app.url);
      await joinAsDm(dm.page, app);
      return dm;
    },
  };
}

const start = (page: Page) => page.getByRole('button', { name: 'Start session' });

test('start session, map and token, then a lost connection and recovery', async (t) => {
  const { app, table } = await setUp(t);
  const { page, problems } = table;
  await page.getByText('Press once to turn on sound.').waitFor();
  await until(async () => start(page).evaluate((b) => b === document.activeElement), 'focus on the button');
  await page.keyboard.press('Enter');
  await start(page).waitFor({ state: 'hidden' });
  await page.locator('#map-image').waitFor();
  await until(() => app.fake.commands.some((c) => c.name === 'table.status' && c.status.audioReady
    && c.status.map === 'ready' && c.status.screen.w === 1920), 'table.status');

  // Default fit: 40 px per inch, the 40 x 22 map centred.
  const token = page.locator('.token');
  const box = await token.boundingBox();
  assert.ok(box);
  assert.ok(Math.abs(box.x + box.width / 2 - (160 + 11.5 * 40)) < 2);
  assert.ok(Math.abs(box.y + box.height / 2 - (100 + 6.5 * 40)) < 2);
  assert.equal((await page.locator('body').innerText()).trim(), '');

  await page.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  app.fake.down();
  await page.locator('#lost-top').waitFor();
  assert.equal(await page.locator('#lost-top').textContent(), 'Reconnecting…');
  assert.ok(await page.locator('#map-image').isVisible());
  app.fake.state.tokens = [{ id: 't1', name: 'Token', col: 30, row: 10 }];
  app.fake.up();
  await page.locator('#lost').waitFor({ state: 'hidden' });
  await until(async () => (await token.getAttribute('data-col')) === '30', 'the new position');
  assert.equal(await page.evaluate(() => document.documentElement.dataset['kept']), 'yes');
  await until(() => page.evaluate(() => document.body.classList.contains('idle')), 'the cursor to hide');
  assert.deepEqual(problems, []);
});

test('waiting and map failure messages, and the retry', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const browser = await startBrowser(t);
  app.fake.down();
  let broken = true;
  const { page } = await openPage(browser, `${app.url}/table`, HD, async (p) => {
    await p.route('**/maps/sample.png', (route) => (broken ? route.abort() : route.continue()));
  });
  await page.getByRole('status').getByText('Waiting for the DM\'s computer…').waitFor();
  app.fake.up();
  await page.getByRole('status').getByText('Map could not load. Check the DM screen.').waitFor();
  broken = false;
  await page.locator('#map-image').waitFor();
});

test('table fit from both pages: size, mouse and keys, ruler grid, save', async (t) => {
  const { app, table, dm: openDm } = await setUp(t);
  const tv = table.page;
  const dm = await openDm();
  const phone = dm.page;
  await start(tv).click();

  await phone.getByRole('button', { name: 'Table fit' }).click();
  const title = phone.getByRole('heading', { name: 'Step 1 of 3: Mark the table' });
  await title.waitFor();
  assert.ok(await title.evaluate((h) => h === document.activeElement));
  await phone.getByText('Check it is square: both diagonals should measure 50 1/8 in.').waitFor();
  await phone.getByLabel('Width (inches)').fill('5');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByText('Enter a size between 10 and 100 inches.').waitFor();
  await phone.getByLabel('Width (inches)').fill('40.5');
  await phone.getByLabel('Height (inches)').fill('22');
  await phone.getByRole('button', { name: 'Next' }).click();
  await phone.getByRole('heading', { name: 'Step 2 of 3: Put each corner on its mark' }).waitFor();
  await tv.locator('#top-edge').waitFor();
  assert.ok(await tv.locator('#map-image').isHidden());

  const corner = (i: number) => app.fake.state.draft?.corners[i] ?? { x: 0, y: 0 };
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
  await until(() => app.fake.state.draft?.selected === 2, 'corner 3 selected');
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

  app.fake.failNext('fit.nudge', 'corners-cross');
  await phone.keyboard.press('ArrowUp');
  await phone.getByText('Corners cannot cross.').waitFor();

  await phone.getByRole('button', { name: 'Reset corners' }).click();
  const dialog = phone.getByRole('dialog', { name: 'Reset all 4 corners?' });
  await dialog.waitFor();
  assert.ok(await dialog.getByRole('button', { name: 'Keep' }).evaluate((b) => b === document.activeElement));
  await phone.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(!app.fake.commands.some((c) => c.name === 'fit.reset'));

  await phone.locator('#to-3').click();
  await phone.getByRole('heading', { name: 'Step 3 of 3: Check with a ruler' }).waitFor();
  await until(async () => (await tv.locator('#fit-layer line').count()) > 500, 'the grid and rulers');
  await phone.getByRole('button', { name: 'Squares measure wrong?' }).click();
  await phone.getByLabel('10 squares across measure').fill('9.8');
  await phone.getByLabel('10 squares down measure').fill('10');
  await phone.getByRole('button', { name: 'Adjust' }).click();
  await until(() => Math.abs((app.fake.state.draft?.widthIn ?? 0) - 39.69) < 0.001, 'the rescale');
  await until(async () => (await phone.getByLabel('10 squares across measure').inputValue()) === '', 'cleared fields');

  app.fake.failNext('fit.save', 'save-failed');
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
  assert.ok(await phone.getByRole('button', { name: 'Next' }).isDisabled());
  await phone.getByRole('button', { name: 'Cancel' }).first().click();
  await phone.getByRole('button', { name: 'Discard' }).click();
  await phone.getByRole('button', { name: 'Table fit' }).waitFor();
  assert.deepEqual([...table.problems, ...dm.problems], []);
});

test('load test with video: player uncovered, samples, result, reload', async (t) => {
  const { app, table, dm: openDm } = await setUp(t);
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

  await until(() => app.fake.state.test?.phase === 'running', 'test.running', 15_000);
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

  await until(() => (app.fake.state.test?.samples.length ?? 0) >= 2, 'samples', 6000);
  await tv.evaluate(() => { document.documentElement.dataset['skew'] = '119950'; });
  await until(() => app.fake.state.test?.phase === 'asking', 'the last sample');
  const samples = app.fake.state.test?.samples ?? [];
  assert.deepEqual(samples.map((s) => s.second), Array.from({ length: 120 }, (_, i) => i));
  assert.ok((samples[0]?.frames ?? 0) > 0);
  assert.equal(samples[60]?.frames, 0, 'a freeze shows as zeros');

  await phone.getByText('Did the video and sound play smoothly?').first().waitFor();
  assert.ok(await player.count() === 0);
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await phone.getByRole('button', { name: 'Yes' }).click();
  await phone.locator('#result-verdict').getByText(/^Fail\. The table display struggled: picture was slow/).waitFor();
  await until(async () => (await tv.evaluate(() => document.documentElement.dataset['kept']).catch(() => 'yes')) === undefined, 'the reload');
  assert.deepEqual([...table.problems, ...dm.problems], []);
});

test('load test without video, and stopping it, leaves the page loaded', async (t) => {
  const { app, table, dm: openDm } = await setUp(t);
  const tv = table.page;
  const dm = await openDm();
  await start(tv).click();
  await dm.page.getByLabel('Include YouTube video').uncheck();
  await dm.page.getByRole('button', { name: 'Start test' }).click();
  await until(() => app.fake.state.test?.phase === 'running', 'test.running', 15_000);
  await tv.locator('#test-layer img').waitFor();
  assert.ok(await tv.locator('#video').isHidden());
  await tv.evaluate(() => { document.documentElement.dataset['kept'] = 'yes'; });
  await dm.page.getByRole('button', { name: 'Stop test' }).click();
  await dm.page.locator('#result-verdict').getByText('Not finished: you stopped it').waitFor();
  await tv.locator('#map-image').waitFor();
  assert.equal(await tv.locator('#test-layer img').count(), 0);
  assert.equal(await tv.evaluate(() => document.documentElement.dataset['kept']), 'yes');
});
