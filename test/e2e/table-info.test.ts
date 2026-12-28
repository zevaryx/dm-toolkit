/**
 * What the table shows of a fight and of handouts. The real server, with these parts of its table
 * views written over on the way to the page, and the handout addresses answered by the test.
 *
 * SHOTS=/some/dir also takes pictures to look at by eye.
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Page, Route } from 'playwright';
import sharp from 'sharp';
import type {
  ClientMessage, OutVideo, ScreenCorner, ServerMessage, TableHandout, TableStatus, TableTurn, TableView,
} from '../../src/shared/protocol.ts';
import type { DmClient } from './dm-client.ts';
import {
  HD, openTable, sampleSquare, sleep, startBrowser, startDmClient, startServer, until,
} from './real-helpers.ts';
import { outVideo, routeYouTube } from './sound-rig.ts';

const CORNERS: ScreenCorner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];

interface Patch {
  turn: TableTurn | null;
  handout: TableHandout | null;
  /** The labels of the tokens that are Bloodied. */
  bloodied: string[];
  video: OutVideo | null;
}

/** An answer to GET /handout/<id>. `held`: not until `release`. */
type Answer = { jpeg: Buffer } | 404 | 'broken';

interface Rig {
  page: Page; dm: DmClient; problems: string[];
  /** Writes these over the newest view and every later one. */
  show(patch: Partial<Patch>): void;
  id(label: string): string;
  /** The `handout` of every table status the page has sent. */
  states: TableStatus['handout'][];
  answers: Map<string, Answer>;
  asked: string[];
  hold(): void;
  release(): void;
  /** Cuts the page's connection and refuses new ones. */
  cut(): void;
}

async function setUp(t: TestContext, before?: (dm: DmClient) => Promise<void>): Promise<Rig> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  await before?.(dm);

  const patch: Patch = { turn: null, handout: null, bloodied: [], video: null };
  let last: { view: TableView; now: number; at: number } | null = null;
  let deliver: (() => void) | null = null;
  let isDown = false;
  const closers: (() => void)[] = [];
  const states: Rig['states'] = [];
  const answers: Rig['answers'] = new Map();
  const asked: string[] = [];
  let waiting: (() => void)[] = [];
  let isHeld = false;

  const { page, problems } = await openTable(browser, server.url, async (p) => {
    await routeYouTube(p, 'plays');
    await p.route('**/handout/*', async (route: Route) => {
      const id = route.request().url().split('/').at(-1) ?? '';
      asked.push(id);
      if (isHeld) await new Promise<void>((resolve) => waiting.push(resolve));
      const answer = answers.get(id) ?? 404;
      const done = answer === 'broken' ? route.abort('connectionreset')
        : answer === 404 ? route.fulfill({ status: 404, body: 'Not found' })
          : route.fulfill({ contentType: 'image/jpeg', body: answer.jpeg });
      await done.catch(() => undefined); // the page may have given up on it
    });
    await p.routeWebSocket(/\/ws\?/, (socket) => {
      if (isDown) return void socket.close();
      const toServer = socket.connectToServer();
      closers.push(() => {
        void socket.close();
        void toServer.close();
      });
      const send = (): void => {
        if (!last) return;
        const view: TableView = {
          ...last.view, turn: patch.turn, handout: patch.handout,
          tokens: last.view.tokens.map((token) => ({ ...token, bloodied: patch.bloodied.includes(token.label) })),
          sound: { ...last.view.sound, video: patch.video },
        };
        const now = Math.round(last.now + performance.now() - last.at);
        socket.send(JSON.stringify({ t: 'view', view, now } satisfies ServerMessage));
      };
      deliver = send;
      socket.onMessage((data) => {
        const { cmd } = JSON.parse(String(data)) as ClientMessage;
        if (cmd.name === 'table.status') states.push(cmd.status.handout);
        toServer.send(data);
      });
      toServer.onMessage((data) => {
        const message = JSON.parse(String(data)) as ServerMessage;
        if (message.t !== 'view' || message.view.role !== 'table') return socket.send(data);
        last = { view: message.view, now: message.now, at: performance.now() };
        send();
      });
    });
  }, HD);

  return {
    page, dm, problems, states, answers, asked,
    show(next) {
      Object.assign(patch, next);
      deliver?.();
    },
    id(label) {
      const token = last?.view.tokens.find((x) => x.label === label);
      assert.ok(token, `no ${label} at the table`);
      return token.id;
    },
    hold() {
      isHeld = true;
    },
    release() {
      isHeld = false;
      for (const go of waiting.splice(0)) go();
    },
    cut() {
      isDown = true;
      for (const close of closers) close();
    },
  };
}

async function fighters(dm: DmClient): Promise<void> {
  await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await dm.addToken({ text: 'Goblin 1', kind: 'monster', art: 'goblin', at: { col: 20, row: 8 }, conditions: ['prone'] });
  await dm.addToken({ text: 'secret wolf', label: '', kind: 'monster', art: 'wolf', at: { col: 26, row: 12 }, size: 'large' });
}

const picture = (colour: string, w: number, h: number): Promise<Buffer> =>
  sharp({ create: { width: w, height: h, channels: 3, background: colour } }).jpeg().toBuffer();
const asPicture = (id: string, w = 1600, h = 900, turn: 0 | 90 | 180 | 270 = 0): TableHandout =>
  ({ id, kind: 'picture', w, h, turn });
const asText = (text: string, id = 'letter'): TableHandout => ({ id, kind: 'text', text });

const token = (page: Page, label: string) => page.locator(`.token[data-label="${label}"]`);
const words = (page: Page) => Promise.all(['#turn-top', '#turn-bottom'].map(async (id) =>
  (await page.locator(id).isVisible()) ? page.locator(id).textContent() : null));
const says = (page: Page, text: string | null) =>
  until(async () => (await words(page)).every((w) => w === text), `the words ${text}`, 3000);
const boxes = (page: Page, selector: string) => page.locator(selector).evaluateAll((all) => all.map((e) => {
  const { x, y, width, height } = e.getBoundingClientRect();
  return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, w: Math.round(width * 10) / 10, h: Math.round(height * 10) / 10 };
}));
const layer = (page: Page) => page.locator('#handout');
const boardShown = (page: Page) => page.locator('#board').evaluate((e) => getComputedStyle(e).visibility === 'visible');
async function click(page: Page, col: number, row: number): Promise<void> {
  const { x, y } = sampleSquare(col, row);
  await page.mouse.click(x, y);
}
const held = (page: Page) => page.locator('.token.held').count();
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('the turn: arrowheads outside the token, and the words at both long edges', async (t) => {
  const { page, dm, show, id, cut, problems } = await setUp(t, fighters);
  await says(page, null);
  assert.ok(await page.locator('#turn-mark').isHidden());

  show({ turn: { tokenId: id('Kira') } });
  await says(page, 'Kira\'s turn');
  const [body] = await boxes(page, '.token[data-label="Kira"]');
  const [mark] = await boxes(page, '#turn-mark path');
  assert.ok(body && mark);
  assert.ok(mark.x < body.x - 10 && mark.y < body.y - 10 && mark.x + mark.w > body.x + body.w + 10
    && mark.y + mark.h > body.y + body.h + 10, JSON.stringify({ body, mark }));
  assert.equal(await page.locator('#turn-mark').evaluate((e) => getComputedStyle(e).transitionDuration), '0s');
  const [top, bottom] = [(await boxes(page, '#turn-top'))[0]!, (await boxes(page, '#turn-bottom'))[0]!];
  assert.equal(top.y, 0);
  assert.equal(bottom.y + bottom.h, 1080);
  assert.ok(Math.abs(top.x + top.w / 2 - 960) < 1);
  const style = (selector: string) => page.locator(selector).evaluate((e) => {
    const { transform, fontSize, pointerEvents } = getComputedStyle(e);
    return [transform, fontSize, pointerEvents];
  });
  assert.deepEqual(await style('#turn-top'), ['matrix(-1, 0, 0, -1, 0, 0)', '40px', 'none']);
  assert.deepEqual(await style('#turn-bottom'), ['none', '40px', 'none']);

  // A new turn moves the mark and draws no token again.
  await page.evaluate(() => {
    for (const part of document.querySelectorAll('#tokens path')) part.setAttribute('data-old', '');
  });
  const parts = await page.locator('#tokens path').count();
  show({ turn: { tokenId: id('Goblin 1') } });
  await says(page, 'Goblin 1\'s turn');
  assert.equal(await page.locator('#tokens path[data-old]').count(), parts);
  const [goblin] = await boxes(page, '.token[data-label="Goblin 1"]');
  const [moved] = await boxes(page, '#turn-mark path');
  assert.ok(goblin && moved && Math.abs(moved.x + moved.w / 2 - goblin.x - goblin.w / 2) < 1);

  // The labels of the marked token keep clear of the arrowheads; the others stay where they were.
  const clear = async (label: string): Promise<boolean> => {
    const [arrows] = await boxes(page, '#turn-mark path');
    const found = await page.locator('.labels', { hasText: label }).locator('.label').evaluateAll((all) =>
      all.map((e) => e.getBoundingClientRect()).map(({ y, height }) => ({ top: y, bottom: y + height })));
    const [square] = await boxes(page, `.token[data-label="${label}"]`);
    return found.every((l) => l.bottom <= arrows!.y + 1 || l.top >= arrows!.y + arrows!.h - 1) && square !== undefined;
  };
  assert.ok(await clear('Goblin 1'));
  assert.equal(await page.locator('.labels.marked').count(), 1);
  // Its labels lie above those of its neighbours, and below every token.
  const layers = (selector: string) => page.locator(selector).evaluateAll((all) => all.map((e) => Number(getComputedStyle(e).zIndex)));
  const [marked] = await layers('.labels.marked');
  assert.ok(marked !== undefined && (await layers('.labels:not(.marked)')).every((z) => z < marked));
  assert.ok((await layers('#tokens .token')).every((z) => z > marked));

  // It goes with its token.
  await dm.moveToken(dm.tokenId('Goblin 1'), { col: 22, row: 9 });
  await until(async () => Math.abs((await boxes(page, '#turn-mark path'))[0]!.x - moved.x - 80) < 1, 'the mark', 2000);

  show({ turn: { tokenId: id('') } });
  await says(page, 'A monster\'s turn');
  show({ turn: { name: '<b>Tom</b>' } });
  await says(page, '<b>Tom</b>\'s turn');
  assert.ok(await page.locator('#turn-mark').isHidden(), 'no arrowheads for a player out of sight');

  // Fit, and then a lost connection, take their place.
  show({ turn: { tokenId: id('Kira') } });
  await dm.must({ name: 'fit.open' });
  await says(page, null);
  await dm.must({ name: 'fit.cancel' });
  await says(page, 'Kira\'s turn');
  show({ turn: null });
  await says(page, null);
  assert.ok(await page.locator('#turn-mark').isHidden());
  show({ turn: { tokenId: id('Kira') } });
  cut();
  await page.locator('#lost').waitFor();
  await says(page, null);
  assert.deepEqual(problems, []);
});

test('Bloodied is the first word of the conditions, and adds no dashed ring', async (t) => {
  const { page, show } = await setUp(t, async (dm) => {
    await fighters(dm);
    await dm.addToken({
      text: 'Ogre', kind: 'monster', art: 'ogre', at: { col: 15, row: 14 }, size: 'large',
      conditions: ['blinded', 'charmed'],
    });
  });
  const lines = (label: string) => page.locator('.labels', { hasText: label }).locator('.conditions').allTextContents();
  show({ bloodied: ['Kira', 'Goblin 1', 'Ogre'] });
  await page.getByRole('img', { name: 'Kira, player, Bloodied', exact: true }).waitFor();
  assert.deepEqual(await lines('Kira'), ['Bloodied', 'Bloodied']);
  assert.deepEqual(await lines('Goblin 1'), ['Bloodied, Prone', 'Bloodied, Prone']);
  assert.deepEqual(await lines('Ogre'), ['Bloodied, Blinded +1', 'Bloodied, Blinded +1']);
  assert.equal(await token(page, 'Kira').locator('[stroke-dasharray]').count(), 0);
  show({ bloodied: [] });
  await page.getByRole('img', { name: 'Kira, player', exact: true }).waitFor();
  assert.deepEqual(await lines('Kira'), []);
});

test('a hold survives a turn and Bloodied, and ends with a handout', async (t) => {
  const { page, show, id, dm } = await setUp(t, fighters);
  await click(page, 10, 10);
  assert.equal(await held(page), 1);
  show({ turn: { tokenId: id('Kira') }, bloodied: ['Kira'] });
  await says(page, 'Kira\'s turn');
  assert.equal(await held(page), 1);
  show({ handout: asText('Stop') });
  await layer(page).waitFor();
  await until(async () => (await held(page)) === 0, 'the hold to end', 500);
  assert.ok(await page.locator('#message-top').isHidden());

  // Nothing can be picked up under it, and the words are gone.
  await click(page, 10, 10);
  assert.equal(await held(page), 0);
  await says(page, null);
  assert.equal(await boardShown(page), false);

  // The board goes on being drawn.
  await dm.moveToken(dm.tokenId('Kira'), { col: 12, row: 10 });
  await until(async () => (await token(page, 'Kira').getAttribute('data-col')) === '12', 'the move');
  const from = performance.now();
  show({ handout: null });
  await layer(page).waitFor({ state: 'hidden' });
  assert.ok(performance.now() - from < 250);
  assert.equal(await boardShown(page), true);
  await says(page, 'Kira\'s turn');
  await click(page, 12, 10);
  assert.equal(await held(page), 1);
});

test('a text handout lies there twice, as large as fits, and is only ever text', async (t) => {
  const { page, show, states, problems } = await setUp(t);
  const text = 'Meet me at the mill.\n\n<img src=x onerror=alert(1)>\tBring the key.';
  show({ handout: asText(text) });
  await layer(page).waitFor();
  const copies = page.locator('#handout p');
  assert.deepEqual(await copies.allTextContents(), [text, text]);
  assert.equal(await page.locator('#handout img').count(), 0);
  assert.deepEqual(await copies.evaluateAll((all) => all.map((e) => [e.getAttribute('dir'), getComputedStyle(e).whiteSpace])),
    [['auto', 'pre-wrap'], ['auto', 'pre-wrap']]);
  assert.deepEqual(await boxes(page, '.handout-text'),
    [{ x: 40, y: 40, w: 1840, h: 480 }, { x: 40, y: 560, w: 1840, h: 480 }]);
  assert.deepEqual(await page.locator('.handout-text').evaluateAll((all) => all.map((e) => getComputedStyle(e).transform)),
    ['matrix(-1, 0, 0, -1, 0, 0)', 'none']);
  await until(() => states.at(-1)?.state === 'shown', 'the state', 2000);
  assert.equal(states.at(-1)?.id, 'letter');

  const sizes = () => copies.evaluateAll((all) => all.map((e) => Number.parseFloat(getComputedStyle(e).fontSize)));
  const fitsBoxes = () => page.locator('.handout-text').evaluateAll((all) => all.every((box) => {
    const p = box.firstElementChild!;
    return p.scrollHeight <= box.clientHeight && p.scrollWidth <= box.clientWidth;
  }));
  show({ handout: asText('Run') });
  await until(async () => (await copies.first().textContent()) === 'Run', 'the new text', 2000);
  assert.deepEqual(await sizes(), [96, 96]);
  for (const long of ['The old bridge is not safe. '.repeat(22).slice(0, 600), 'W'.repeat(600), 'a\n'.repeat(30)]) {
    show({ handout: asText(long) });
    await until(async () => (await copies.first().textContent()) === long, 'the new text', 2000);
    const [upper, lower] = await sizes();
    assert.ok(upper === lower && upper! >= 8 && upper! < 96, `${upper} px`);
    assert.ok(await fitsBoxes(), long.slice(0, 20));
  }
  // The window's size changes the boxes and the letters.
  await page.setViewportSize({ width: 1280, height: 720 });
  await until(async () => (await boxes(page, '.handout-text'))[0]?.w === 1200, 'the smaller boxes', 2000);
  assert.ok(await fitsBoxes());
  show({ handout: null });
  await layer(page).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#handout > *').count(), 0);
  await until(() => states.at(-1) === null, 'no state', 2000);
  assert.deepEqual(problems, []);
});

test('fitText gives the largest whole size that fits, from 8 to 96', async (t) => {
  const { page } = await setUp(t);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../src/web/common/fit-text.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'fit',
  });
  await page.evaluate(`${bundle.outputFiles[0]?.text}; window.fit = fit;`);
  const found = await page.evaluate(() => {
    const { fitText } = (window as unknown as {
      fit: { fitText(host: HTMLElement, text: string, box: { w: number; h: number }): number };
    }).fit;
    const host = document.body;
    const before = host.childElementCount;
    const measure = (size: number, text: string, width: number): number[] => {
      const p = document.createElement('div');
      p.style.cssText = `position:absolute;width:${width}px;white-space:pre-wrap;font:400 ${size}px/1.2 system-ui,sans-serif`;
      p.textContent = text;
      host.append(p);
      const result = [p.scrollWidth, p.scrollHeight];
      p.remove();
      return result;
    };
    const text = 'The king is dead, long live the queen. '.repeat(6);
    const size = fitText(host, text, { w: 900, h: 300 });
    return {
      size, at: measure(size, text, 900), above: measure(size + 1, text, 900),
      short: fitText(host, 'No', { w: 900, h: 300 }),
      empty: fitText(host, '', { w: 900, h: 300 }),
      hopeless: fitText(host, 'x'.repeat(600), { w: 100, h: 20 }),
      none: fitText(host, 'x', { w: 0, h: 0 }),
      left: host.childElementCount - before,
    };
  });
  const { size, at, above } = found;
  assert.ok(size > 8 && size < 96);
  assert.ok(at[0]! <= 900 && at[1]! <= 300, String(at));
  assert.ok(above[0]! > 900 || above[1]! > 300, String(above));
  assert.deepEqual([found.short, found.empty, found.hopeless, found.none, found.left], [96, 96, 8, 8, 0]);
});

test('a picture handout comes once loaded, and the old one stays until then', async (t) => {
  const rig = await setUp(t);
  const { page, show, states, answers, asked, problems } = rig;
  answers.set('first', { jpeg: await picture('#c04040', 1600, 900) });
  answers.set('tall', { jpeg: await picture('#40c040', 900, 1600) });

  rig.hold();
  show({ handout: asPicture('first') });
  await until(() => asked.length === 1 && states.at(-1)?.state === 'loading', 'the request', 2000);
  assert.ok(await layer(page).isHidden());
  assert.equal(await boardShown(page), true);
  rig.release();
  await layer(page).waitFor();
  await until(() => states.at(-1)?.state === 'shown', 'the state', 1000);
  assert.deepEqual(await boxes(page, '#handout img'), [{ x: 71.1, y: 40, w: 1777.8, h: 1000 }]);

  rig.hold();
  show({ handout: asPicture('tall', 900, 1600, 90) });
  await until(() => states.at(-1)?.id === 'tall', 'the state', 2000);
  assert.equal(states.at(-1)?.state, 'loading');
  assert.deepEqual(await boxes(page, '#handout img'), [{ x: 71.1, y: 40, w: 1777.8, h: 1000 }], 'the old one');
  rig.release();
  await until(() => states.at(-1)?.state === 'shown', 'the new one', 2000);
  // Turned a quarter, a tall picture lies wide.
  assert.deepEqual(await boxes(page, '#handout img'), [{ x: 71.1, y: 40, w: 1777.8, h: 1000 }]);
  assert.equal(await page.locator('#handout img').count(), 1);

  // Turning it needs no loading.
  show({ handout: asPicture('tall', 900, 1600, 180) });
  await until(async () => (await boxes(page, '#handout img'))[0]?.w === 562.5, 'the turn', 1000);
  assert.equal(asked.length, 2);

  // Take down removes everything at once, also while another is on its way.
  rig.hold();
  show({ handout: asPicture('first') });
  await until(() => asked.length === 3, 'the request', 2000);
  show({ handout: null });
  await layer(page).waitFor({ state: 'hidden' });
  rig.release();
  await sleep(300);
  assert.ok(await layer(page).isHidden());
  assert.equal(await page.locator('#handout > *').count(), 0);
  assert.deepEqual(problems, []);
});

test('a failed picture leaves what was there: a 404 for good, anything else is tried again', async (t) => {
  const { page, show, states, answers, asked } = await setUp(t);
  show({ handout: asText('Old letter') });
  await layer(page).waitFor();

  show({ handout: asPicture('gone') });
  await until(() => states.at(-1)?.state === 'failed', 'the failure', 2000);
  assert.equal(states.at(-1)?.id, 'gone');
  assert.equal(await page.locator('#handout p').first().textContent(), 'Old letter');
  show({ bloodied: [] }); // any new view
  await sleep(3500);
  assert.equal(asked.length, 1, 'not asked again');

  answers.set('flaky', 'broken');
  show({ handout: asPicture('flaky') });
  await until(() => states.at(-1)?.id === 'flaky' && states.at(-1)?.state === 'failed', 'the failure', 2000);
  assert.equal(await page.locator('#handout p').count(), 2);
  answers.set('flaky', { jpeg: await picture('#4040c0', 1600, 900) });
  await until(() => states.at(-1)?.state === 'shown', 'the next try', 5000);
  assert.equal(await page.locator('#handout p').count(), 0);
  assert.equal(await page.locator('#handout img').count(), 1);

  show({ handout: null });
  await layer(page).waitFor({ state: 'hidden' });
  assert.equal(await boardShown(page), true);
});

test('nothing lies on the video, in any corner, and the handout goes back when it goes', async (t) => {
  const { page, show, id, answers } = await setUp(t, fighters);
  answers.set('wide', { jpeg: await picture('#c0a040', 1600, 900) });
  const clearOfVideo = async (selector: string): Promise<void> => {
    const [video] = await boxes(page, '#youtube');
    assert.ok(video && video.w === 356);
    // The frame around the player counts too.
    const framed = { x: video.x - 9, y: video.y - 9, w: video.w + 18, h: video.h + 18 };
    const found = await boxes(page, selector);
    assert.ok(found.length > 0 && found.every((box) => !overlaps(box, framed)), `${selector} ${JSON.stringify([video, found])}`);
  };
  for (const corner of CORNERS) {
    show({ video: outVideo('v', { corner }), turn: { name: 'W'.repeat(40) }, handout: null });
    await page.locator(`body[data-video="${corner}"]`).waitFor();
    await page.locator('#youtube iframe').waitFor();
    await says(page, `${'W'.repeat(40)}'s turn`);
    await clearOfVideo('#turn-top, #turn-bottom');
    show({ handout: asText('Read this. '.repeat(40)) });
    await layer(page).waitFor();
    await until(async () => (await boxes(page, '.handout-text'))[0]?.x === (corner.endsWith('left') ? 412 : 40), corner, 2000);
    await clearOfVideo('.handout-text');
    show({ handout: asPicture('wide') });
    await page.locator('#handout img').waitFor();
    await clearOfVideo('#handout img');
    if (corner === 'bottom-right') {
      assert.deepEqual(await boxes(page, '#handout img'), [{ x: 40, y: 127.1, w: 1468, h: 825.8 }]);
    }
    const onTop = await page.locator('#youtube iframe').evaluate((f) => {
      const r = f.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === f;
    });
    assert.ok(onTop, corner);
  }
  // A video that fades out still counts; once it is gone the handout takes the room.
  show({ video: null, handout: asText('Read this.'), turn: { tokenId: id('Kira') } });
  await until(async () => (await boxes(page, '.handout-text'))[0]?.w === 1840, 'the whole width', 5000);
  assert.ok(await page.locator('#youtube').isHidden());
});

test('a handout waits out fit, under Start session and Reconnecting', async (t) => {
  const { page, show, dm, states, cut } = await setUp(t);
  show({ handout: asText('Wait') });
  await layer(page).waitFor();
  await dm.must({ name: 'fit.open' });
  await layer(page).waitFor({ state: 'hidden' });
  assert.equal(await boardShown(page), true);
  await until(() => states.at(-1)?.state === 'loading', 'the state', 2000);
  await dm.must({ name: 'fit.cancel' });
  await layer(page).waitFor();
  await until(() => states.at(-1)?.state === 'shown', 'the state', 2000);
  cut();
  await page.locator('#lost').waitFor();
  assert.ok(await layer(page).isVisible(), 'it stays while reconnecting');
  const onTop = await page.locator('#lost-bottom').evaluate((e) => {
    const r = e.getBoundingClientRect();
    e.parentElement!.style.pointerEvents = 'auto';
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e;
  });
  assert.ok(onTop);
});

test('the map leaves one connection free for a handout', async (t) => {
  const { page, dm } = await setUp(t);
  let most = 0;
  let waiting = 0;
  await page.route('**/tiles/*', async (route) => {
    waiting += 1;
    most = Math.max(most, waiting);
    await sleep(200);
    waiting -= 1;
    await route.continue().catch(() => undefined);
  });
  await dm.must({ name: 'table.scale', mapId: dm.view().open.id, scale: 0.5 });
  await until(() => most > 0 && waiting === 0, 'the tiles');
  assert.equal(most, 5);
});

const shots = process.env['SHOTS'];

test('pictures to look at', { skip: !shots }, async (t) => {
  const { page, show, id, answers } = await setUp(t, async (dm) => {
    await fighters(dm);
    // Small, and next to others: the tightest case for the arrowheads and labels.
    await dm.addToken({ text: 'Goblin 2', kind: 'monster', art: 'goblin', at: { col: 21, row: 8 } });
  });
  await mkdir(shots!, { recursive: true });
  const shoot = async (name: string): Promise<void> => {
    await sleep(500);
    await page.screenshot({ path: join(shots!, `${name}.png`) });
  };
  const map = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 900;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#d9c49a';
    g.fillRect(0, 0, 1600, 900);
    g.strokeStyle = '#7a4a20';
    g.lineWidth = 14;
    g.setLineDash([40, 20]);
    g.beginPath();
    g.moveTo(100, 700);
    g.bezierCurveTo(400, 500, 600, 800, 900, 450);
    g.lineTo(1500, 150);
    g.stroke();
    g.fillStyle = '#3a2410';
    g.textAlign = 'center';
    g.font = '90px serif';
    g.fillText('The road to Oakmill', 800, 140);
    g.textAlign = 'right';
    g.font = '48px sans-serif';
    g.fillText('bottom right corner', 1560, 870);
    return canvas.toDataURL('image/jpeg').split(',')[1]!;
  });
  answers.set('map', { jpeg: Buffer.from(map, 'base64') });
  const letter = 'To whoever finds this:\n\nThe miller is not what he seems. Do not drink the well water, and be gone from Oakmill before the new moon.\n\n— A friend';

  show({ turn: { tokenId: id('Goblin 1') }, bloodied: ['Goblin 1', 'Kira'] });
  await shoot('1-turn');
  show({ turn: { tokenId: id('Kira') }, video: outVideo('v', { corner: 'bottom-right' }) });
  await page.locator('#youtube iframe').waitFor();
  await shoot('2-turn-video');
  show({ video: null, handout: asText(letter) });
  await page.locator('#youtube').waitFor({ state: 'hidden' });
  await shoot('3-text');
  show({ handout: asPicture('map') });
  await page.locator('#handout img').waitFor();
  await shoot('4-picture');
  show({ handout: asText(letter), video: outVideo('w', { corner: 'bottom-left' }) });
  await page.locator('#youtube iframe').waitFor();
  await page.locator('#handout p').first().waitFor();
  await shoot('5-text-video');
});
