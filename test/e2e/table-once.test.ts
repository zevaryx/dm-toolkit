/** Words at the table for a TV: once and upright, or twice for both long sides. The real app throughout. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import jsQR from 'jsqr';
import type { Browser, Page } from 'playwright';
import sharp from 'sharp';
import { CODE_ID } from '../../src/shared/protocol.ts';
import type { ClientMessage, ServerMessage } from '../../src/shared/protocol.ts';
import type { DmClient } from './dm-client.ts';
import { button, LAPTOP, NARROW, openDm, press, seen, startFight } from './info-rig.ts';
import {
  HD, openPage, openTable, pictureReady, PHONE_KEY, sampleSquare, startBrowser, startDmClient, startServer, until,
} from './real-helpers.ts';
import type { Opened, Server } from './real-helpers.ts';
import { routeYouTube } from './sound-rig.ts';

const HINT = 'Turn this off for a TV on a wall or stand. Text then shows once, upright.';

interface Wire {
  /** Cuts the page's connection and refuses new ones, until `up`. */
  down(): void;
  up(): void;
  /** How many connections were asked for. */
  count(): number;
  /** From now on moves are answered as for a screen that may not make them. */
  refuseMoves(): void;
}
async function wire(page: Page): Promise<Wire> {
  let isDown = false;
  let count = 0;
  let isRefusing = false;
  const closers: (() => void)[] = [];
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    count += 1;
    if (isDown) return void socket.close();
    const server = socket.connectToServer();
    socket.onMessage((data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      if (!isRefusing || cmd.name !== 'token.move') return server.send(data);
      socket.send(JSON.stringify({ t: 'result', id, result: { ok: false, error: 'mouse-off' } } satisfies ServerMessage));
    });
    closers.push(() => {
      void socket.close();
      void server.close();
    });
  });
  return {
    down() {
      isDown = true;
      for (const close of closers.splice(0)) close();
    },
    up: () => void (isDown = false),
    count: () => count,
    refuseMoves: () => void (isRefusing = true),
  };
}

interface Room extends Opened { server: Server; browser: Browser; dm: DmClient; net: Wire; turn(bothSides: boolean): Promise<void> }
async function room(t: TestContext): Promise<Room> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  let net: Wire | null = null;
  const table = await openTable(browser, server.url, async (page) => {
    await routeYouTube(page, 'plays');
    net = await wire(page);
  });
  return {
    ...table, server, browser, dm, net: net ?? assert.fail('No wire'),
    async turn(bothSides) {
      await dm.must({ name: 'table.text', bothSides });
      await table.page.locator(`body[data-text="${bothSides ? 'both' : 'once'}"]`).waitFor();
    },
  };
}

/** Every piece of text to be seen, with whether it is upside down. Digits in badges are drawn, so they are not among them. */
const texts = (page: Page): Promise<{ text: string; isTurned: boolean }[]> => page.evaluate(() => {
  const found: { text: string; isTurned: boolean }[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    const owner = node.parentElement;
    if (!text || !owner?.checkVisibility({ visibilityProperty: true })) continue;
    let sign = 1;
    for (let e: Element | null = owner; e; e = e.parentElement) {
      const css = getComputedStyle(e).transform;
      const rotated = /rotate\((-?[\d.]+)/.exec(e.getAttribute('transform') ?? '')?.[1];
      if (rotated !== undefined) sign *= Math.cos((Number(rotated) * Math.PI) / 180);
      else if (css !== 'none') sign *= new DOMMatrix(css).a;
    }
    found.push({ text, isTurned: sign < 0 });
  }
  return found;
});
const turned = async (page: Page): Promise<string[]> => (await texts(page)).filter((x) => x.isTurned).map((x) => x.text);
const upright = async (page: Page): Promise<string[]> => (await texts(page)).filter((x) => !x.isTurned).map((x) => x.text);
/** Both ways: each text once more, upside down; or none is. */
async function facesBoth(page: Page, words: string[]): Promise<void> {
  await until(async () => (await turned(page)).length > 0, 'the turned words');
  const [up, down] = [await upright(page), await turned(page)];
  for (const word of words) assert.deepEqual([up.filter((x) => x === word).length, down.filter((x) => x === word).length], [1, 1], word);
}
async function facesOnce(page: Page, words: string[]): Promise<void> {
  await until(async () => (await turned(page)).length === 0, 'no turned words');
  const up = await upright(page);
  for (const word of words) assert.equal(up.filter((x) => x === word).length, 1, `${word} in ${up.join(' | ')}`);
}

interface Rect { x: number; y: number; width: number; height: number }
const rects = (page: Page, selector: string): Promise<Rect[]> => page.locator(selector).evaluateAll((all) => all.map((e) => {
  const { x, y, width, height } = e.getBoundingClientRect();
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}));
const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function decode(page: Page, half: 'left' | 'right'): Promise<string | undefined> {
  // JPEG: the server in this process lets sharp read nothing else.
  const { data, info } = await sharp(await page.screenshot({ type: 'jpeg', quality: 90 }))
    .extract({ left: half === 'left' ? 0 : 960, top: 0, width: 960, height: 1080 })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR.default(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

test('a fight and a measurement: labels, conditions, numbers and the turn, switched live', { timeout: 90_000 }, async (t) => {
  const { page, dm, turn, problems } = await room(t);
  await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 }, conditions: ['prone'] });
  await dm.addToken({ text: 'Goblin 1', kind: 'monster', art: 'goblin', at: { col: 20, row: 8 }, conditions: ['poisoned'] });
  await startFight(dm, { Kira: 15, 'Goblin 1': 9 });
  await dm.must({ name: 'measure.show', mapId: dm.view().open.id, from: { col: 2, row: 14 }, to: { col: 9, row: 14 } });
  const words = ['Kira', 'Prone', 'Goblin 1', 'Poisoned', 'Kira\'s turn', '35 ft'];
  const badge = page.locator('.token[data-label="Goblin 1"] g[transform^="rotate(180"]');
  await page.getByText('Kira\'s turn').first().waitFor();
  await page.locator('#measure text').first().waitFor({ state: 'attached' });
  await facesBoth(page, words);
  assert.equal(await badge.count(), 1);

  await turn(false);
  await facesOnce(page, words);
  assert.equal(await badge.count(), 0);
  assert.equal(await page.locator('#turn-top').isVisible(), false);
  const [line] = await rects(page, '#turn-bottom');
  assert.ok(line && line.y + line.height === 1080, 'the lower one stays');
  // What changes later keeps to it.
  await dm.nextTurn();
  await page.locator('#turn-bottom').getByText('Goblin 1\'s turn').waitFor();
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Kira'), condition: 'blinded', on: true });
  await page.getByText(/Blinded/).first().waitFor();
  await facesOnce(page, ['Goblin 1\'s turn']);

  await turn(true);
  await facesBoth(page, ['Kira', 'Goblin 1\'s turn', '35 ft']);
  assert.equal(await badge.count(), 1);
  assert.deepEqual(problems, []);
});

test('a text handout: one box on the whole screen, larger letters, clear of a video', { timeout: 90_000 }, async (t) => {
  const { page, dm, turn, problems } = await room(t);
  const text = 'The old bridge is not safe. '.repeat(20).trim();
  const handoutId = await dm.must({ name: 'handout.text', text: 'Letter', body: text });
  await dm.must({ name: 'handout.show', handoutId });
  await page.locator('#handout').waitFor();
  const size = (): Promise<number> => page.locator('#handout p').first().evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize));
  const fits = (): Promise<boolean> => page.locator('.handout-text').evaluateAll((all) => all.every((box) =>
    box.firstElementChild!.scrollHeight <= box.clientHeight && box.firstElementChild!.scrollWidth <= box.clientWidth));
  await facesBoth(page, [text]);
  const before = await size();

  await turn(false);
  await facesOnce(page, [text]);
  assert.deepEqual(await rects(page, '.handout-text'), [{ x: 40, y: 40, width: 1840, height: 1000 }]);
  assert.ok(await size() > before * 1.2, `${before} px, then ${await size()}`);
  assert.ok(await fits());

  const soundId = await dm.must({ name: 'sound.youtube', url: 'https://youtu.be/M7lc1UVf-VE', text: 'Storm', group: 'music', tags: [], onTable: true });
  await dm.must({ name: 'sound.play', soundId, at: Date.now() });
  for (const corner of ['top-left', 'bottom-right'] as const) {
    await dm.must({ name: 'sound.corner', corner });
    await page.locator(`body[data-video="${corner}"] #youtube`).waitFor();
    const [[video], places] = [await rects(page, '#youtube'), await rects(page, '.handout-text')];
    assert.ok(video && places.length === 1 && places[0] && !overlaps(video, places[0]), JSON.stringify([video, places]));
    assert.ok(await fits());
    await facesOnce(page, [text]);
  }
  await turn(true);
  await facesBoth(page, [text]);
  assert.deepEqual(problems, []);
});

test('the code: both still scan, with the words once between them', { timeout: 90_000 }, async (t) => {
  const { page, dm, turn, problems } = await room(t);
  const shade = 'Hold your phone to one side, so it does not shade the code.';
  await dm.must({ name: 'handout.code' });
  await page.locator('#handout svg').nth(1).waitFor();
  await facesBoth(page, ['Scan to play', shade]);

  await turn(false);
  await facesOnce(page, ['Scan to play', 'Use your phone\'s camera. Same Wi-Fi as the DM.']);
  assert.equal((await upright(page)).includes(shade), false);
  const codes = await rects(page, '#handout svg');
  assert.equal(codes.length, 2);
  const lines = await rects(page, '.code-words p');
  assert.ok(lines.every((line) => codes.every((code) => !overlaps(line, code))));
  const [first, last] = [lines[0]!, lines.at(-1)!];
  assert.ok(Math.abs((first.y + last.y + last.height) / 2 - 540) <= 2, JSON.stringify(lines));
  for (const half of ['left', 'right'] as const) {
    assert.match(await decode(page, half) ?? '', new RegExp(`/play#${PHONE_KEY}$`), half);
  }
  await dm.must({ name: 'handout.hide', handoutId: CODE_ID });
  await page.locator('#handout').waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
});

test('messages: a refusal, the load test, a lost connection, and before the first view', { timeout: 90_000 }, async (t) => {
  const { page, dm, net, turn, problems } = await room(t);
  await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  for (const bothSides of [true, false]) {
    await turn(bothSides);
    const check = bothSides ? facesBoth : facesOnce;

    await dm.must({ name: 'test.start', url: null });
    const left = page.locator('#message-top').getByText(/^Load test \d:\d\d left$/);
    await left.waitFor();
    assert.equal(await page.locator('#message-bottom').isVisible(), bothSides);
    assert.equal((await turned(page)).length > 0, bothSides);
    await dm.must({ name: 'test.stop' });
    await left.waitFor({ state: 'hidden' });
    await pictureReady(page);

    net.down();
    await page.locator('#lost-top').waitFor();
    await check(page, ['Reconnecting…']);
    // A page that is opened now knows the setting from before.
    await page.reload();
    const waiting = 'Waiting for the DM\'s computer…';
    await page.getByRole('status').getByText(waiting).waitFor();
    await check(page, [waiting]);
    net.up();
    await pictureReady(page);
  }

  net.refuseMoves();
  const [from, to] = [sampleSquare(10, 10), sampleSquare(12, 10)];
  await page.mouse.click(from.x, from.y);
  await page.mouse.click(to.x, to.y);
  await page.locator('#message-top').getByText('This screen cannot move tokens.').waitFor();
  await facesOnce(page, ['This screen cannot move tokens.']);
  assert.deepEqual(problems, []);
});

test('a screen that gets its cookie late connects again, but not while a load test measures', { timeout: 90_000 }, async (t) => {
  const server = await startServer(t, { noTable: true });
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  let isRefused = true;
  let passed = 0;
  let net: Wire | null = null;
  const { page } = await openTable(browser, server.url, async (p) => {
    net = await wire(p);
    await p.route('**/api/table', async (route) => {
      if (isRefused) return route.abort();
      await route.continue();
      passed += 1;
    });
  }, { ...HD, newTable: true });
  const count = (): number => (net as Wire | null)?.count() ?? 0;
  await dm.waitFor((v) => v.table?.audioReady === true, 'a table with sound');
  await dm.must({ name: 'test.start', url: null });
  await page.getByText(/Load test \d:\d\d left/).first().waitFor();
  const before = count();
  isRefused = false;
  await until(() => passed > 0, 'the cookie', 15_000);
  await page.waitForTimeout(1500);
  assert.equal(count(), before, 'the test goes on');
  assert.equal(dm.view().activity.kind, 'test');
  await dm.must({ name: 'test.stop' });
  await until(() => count() === before + 1, 'the new connection');
  await dm.waitFor((v) => v.tables.length === 1 && v.table !== null, 'the table');
  await page.waitForTimeout(1000);
  assert.equal(count(), before + 1, 'once');
  await dm.must({ name: 'table.allow', tableId: dm.view().tables[0]?.id ?? '' });
  await page.locator('#screen-note').waitFor({ state: 'hidden' });
});

for (const [name, options] of [['laptop', LAPTOP], ['narrow phone', NARROW]] as const) {
  test(`${name}: the switch in Setup, and what goes wrong`, { timeout: 90_000 }, async (t) => {
    const { page, server, browser, dm, turn } = await room(t);
    await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
    await facesBoth(page, ['Kira']);
    let net: Wire | null = null;
    const d = await openDm(browser, server.url, options, async (p) => void (net = await wire(p)));
    await d.tab('Setup');
    const toggle = button(d.setup, 'Table text faces both sides');
    const isOn = async (): Promise<boolean> => await toggle.getAttribute('aria-pressed') === 'true';
    assert.equal(await isOn(), true);
    await seen(d.setup, HINT);
    const hintId = await toggle.getAttribute('aria-describedby');
    assert.equal(await d.page.locator(`[id="${hintId}"]`).textContent(), HINT);

    await press(d.setup, 'Table text faces both sides');
    await until(async () => !await isOn(), 'the switch');
    await facesOnce(page, ['Kira']);
    // Another device changes it.
    await turn(true);
    await until(isOn, 'the switch');

    // Nothing sideways, and with the page's text at twice its size too.
    for (const zoom of ['100%', '200%']) {
      await d.page.evaluate((size) => document.documentElement.style.setProperty('font-size', size), zoom);
      const box = (await toggle.boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= options.viewport.width && box.height >= 44, JSON.stringify(box));
    }
    (net as Wire | null)?.down();
    await until(() => toggle.isDisabled(), 'the switch to be off without a connection', 20_000);
    assert.deepEqual(d.problems, []);
  });
}

test('the setting outlives a restart of the server', { timeout: 60_000 }, async (t) => {
  const { page, server, browser, turn } = await room(t);
  await turn(false);
  await server.stop();
  await page.locator('#lost-top').waitFor();
  await server.start();
  await page.locator('#lost').waitFor({ state: 'hidden' });
  const other = await openPage(browser, `${server.url}/table`, HD);
  await other.page.locator('body[data-text="once"]').waitFor();
});
