/**
 * The code for phones at the table, and a screen whose mouse may not move tokens. The real server,
 * with these parts of what it sends written over on the way to the page.
 *
 * SHOTS=/some/dir also takes pictures to look at by eye.
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import jsQR from 'jsqr';
import type { Page } from 'playwright';
import sharp from 'sharp';
import { CODE_ID } from '../../src/shared/protocol.ts';
import type {
  ClientMessage, OutVideo, ScreenCorner, ServerMessage, TableHandout, TableStatus, TableTurn, TableView,
} from '../../src/shared/protocol.ts';
import { encodeQr } from '../../src/shared/qr.ts';
import {
  HD, openTable, sampleSquare, startBrowser, startDmClient, startServer, until,
} from './real-helpers.ts';
import { outVideo, routeYouTube } from './sound-rig.ts';

const ADDRESS = 'http://192.168.100.200:3000/play#K7QF2M9A';
const WORDS = [
  'Scan to play', 'Use your phone\'s camera. Same Wi-Fi as the DM.',
  'Hold your phone to one side, so it does not shade the code.',
];
const theCode: TableHandout = { id: CODE_ID, kind: 'code', code: encodeQr(ADDRESS) };

interface Patch {
  handout: TableHandout | null;
  turn: TableTurn | null;
  video: OutVideo | null;
}

interface Rig {
  page: Page; problems: string[];
  show(patch: Partial<Patch>): void;
  /** Sends as the server would, after `welcome`. */
  mouse(allowed: boolean): void;
  /** The `handout` of every table status the page has sent. */
  states: TableStatus['handout'][];
  /** What the page asked for, in order: the pass, then the connection. */
  order: string[];
}

async function setUp(
  t: TestContext, o: { viewport?: typeof HD; number?: number; pass?: number | 'fails' } = {},
): Promise<Rig> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });

  const patch: Patch = { handout: null, turn: null, video: null };
  let last: { view: TableView; now: number; at: number } | null = null;
  let deliver: (() => void) | null = null;
  let toPage: ((message: ServerMessage) => void) | null = null;
  const states: Rig['states'] = [];
  const order: string[] = [];

  const { page, problems } = await openTable(browser, server.url, async (p) => {
    await routeYouTube(p, 'plays');
    await p.route('**/api/table', async (route) => {
      const request = route.request();
      order.push(`${request.method()} ${request.postData()}`);
      if (o.pass === 'fails') return route.abort();
      return route.fulfill({ status: o.pass ?? 200, json: {} });
    });
    await p.routeWebSocket(/\/ws\?/, (socket) => {
      order.push('ws');
      const toServer = socket.connectToServer();
      toPage = (message) => socket.send(JSON.stringify(message));
      const send = (): void => {
        if (!last) return;
        const view: TableView = {
          ...last.view, turn: patch.turn, handout: patch.handout,
          sound: { ...last.view.sound, video: patch.video },
        };
        const now = Math.round(last.now + performance.now() - last.at);
        socket.send(JSON.stringify({ t: 'view', view, now } satisfies ServerMessage));
      };
      deliver = send;
      socket.onMessage((data) => {
        const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
        if (cmd.name === 'table.status') states.push(cmd.status.handout);
        if (cmd.name === 'token.move') {
          toPage?.({ t: 'result', id, result: { ok: false, error: 'mouse-off' } });
          return;
        }
        toServer.send(data);
      });
      toServer.onMessage((data) => {
        const message = JSON.parse(String(data)) as ServerMessage;
        if (message.t === 'welcome') return socket.send(JSON.stringify({ ...message, screen: o.number ?? message.screen }));
        if (message.t !== 'view' || message.view.role !== 'table') return socket.send(data);
        last = { view: message.view, now: message.now, at: performance.now() };
        send();
      });
    });
  }, o.viewport ?? HD);

  return {
    page, problems, states, order,
    show(next) {
      Object.assign(patch, next);
      deliver?.();
    },
    mouse: (allowed) => toPage?.({ t: 'mouse', allowed }),
  };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS'];
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

/** What a scanner reads in one half of the screen, from a picture of the whole of it. */
async function decode(png: Buffer, half: 'left' | 'right'): Promise<string | undefined> {
  const { width, height } = await sharp(png).metadata();
  const w = Math.floor(width / 2);
  const { data, info } = await sharp(png).extract({ left: half === 'left' ? 0 : width - w, top: 0, width: w, height })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR.default(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

const box = async (page: Page, selector: string, i = 0) => (await page.locator(selector).nth(i).boundingBox())!;
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

for (const [w, h] of [[1920, 1080], [1366, 768]] as const) {
  test(`${w} x ${h}: two codes that scan, with the words twice between them`, async (t) => {
    const { page, show, states, problems } = await setUp(t, { viewport: { viewport: { width: w, height: h } } });
    show({ handout: theCode, turn: { name: 'Kira' } });
    await page.locator('#handout svg').nth(1).waitFor();
    await until(() => states.some((s) => s?.id === CODE_ID && s.state === 'shown'), 'the status');
    assert.equal(await page.getByRole('img', { name: 'Code for phones to join' }).count(), 2);

    // JPEG: the server in this process lets sharp read nothing else.
    const png = await page.screenshot({ type: 'jpeg', quality: 90 });
    assert.equal(await decode(png, 'left'), ADDRESS);
    assert.equal(await decode(png, 'right'), ADDRESS);

    for (const [i, at] of [[0, 0.2], [1, 0.8]] as const) {
      const code = await box(page, '#handout svg', i);
      // 4 modules of quiet zone and 33 of code, each a whole number of pixels, at least 6.
      assert.equal(code.width % 41, 0);
      assert.ok(code.width / 41 >= 6 && code.width <= h / 3, `${code.width}`);
      assert.equal(code.height, code.width);
      assert.ok(Math.abs(code.x + code.width / 2 - w * at) <= 1 && Math.abs(code.y + code.height / 2 - h / 2) <= 1);
    }
    assert.deepEqual(await page.locator('.code-words').evaluateAll((all) =>
      all.map((block) => [...block.querySelectorAll('p')].map((p) => p.textContent))), [WORDS, WORDS]);
    const turned = await page.locator('.code-words').evaluateAll((all) => all.map((e) => getComputedStyle(e).transform));
    assert.deepEqual(turned, ['matrix(-1, 0, 0, -1, 0, 0)', 'none']);
    assert.deepEqual(await page.locator('.code-words').first().locator('p').evaluateAll((all) =>
      all.map((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight])),
    h === 1080 ? [['64px', '700'], ['40px', '400'], ['40px', '400']] : [['45.5111px', '700'], ['28.4444px', '400'], ['28.4444px', '400']]);
    const codes = [await box(page, '#handout svg', 0), await box(page, '#handout svg', 1)];
    const lines = await page.locator('.code-words p').all();
    for (const line of lines) {
      const at = (await line.boundingBox())!;
      assert.ok(codes.every((code) => !overlaps(at, code)) && at.y >= 0 && at.y + at.height <= h, JSON.stringify(at));
    }
    // No address in text, no turn words, and the map is not seen.
    assert.doesNotMatch(await page.locator('body').innerText(), /192\.168|K7QF2M9A/);
    assert.equal(await page.locator('#turn-bottom').isVisible(), false);
    assert.equal(await page.locator('#board').evaluate((e) => getComputedStyle(e).visibility), 'hidden');
    await shot(page, `table-code-${w}`);

    // The video stays in its corner, clear of the codes and the words.
    for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as ScreenCorner[]) {
      show({ video: outVideo('v', { corner }) });
      await page.locator(`body[data-video="${corner}"] #youtube`).waitFor();
      const video = await box(page, '#youtube');
      for (const part of [...await page.locator('#handout svg').all(), ...await page.locator('.code-words p').all()]) {
        assert.ok(!overlaps((await part.boundingBox())!, video), `${corner} over ${await part.textContent()}`);
      }
    }
    show({ video: null, handout: null });
    await page.locator('#handout').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#board').evaluate((e) => getComputedStyle(e).visibility), 'visible');
    assert.deepEqual(problems, []);
  });
}

test('the page asks for its pass before it connects, and connects without it', async (t) => {
  const { order, problems } = await setUp(t);
  assert.deepEqual(order.slice(0, 2), ['POST {}', 'ws']);
  assert.deepEqual(problems, []);
  for (const pass of [500, 'fails'] as const) {
    const other = await setUp(t, { pass });
    assert.deepEqual(other.order.slice(0, 2), ['POST {}', 'ws']);
  }
});

test('a screen that may not move says its number, and why a move was refused', async (t) => {
  const { page, mouse, show, problems } = await setUp(t, { number: 47 });
  const note = page.locator('#screen-note');
  assert.equal(await note.isVisible(), false);
  mouse(false);
  await page.getByText('Screen 47: the mouse is off until the DM allows it.').waitFor();
  const at = (await note.boundingBox())!;
  assert.equal(at.y + at.height, 1080);
  assert.ok(Math.abs(at.x + at.width / 2 - 960) <= 1);

  show({ turn: { name: 'Kira' } });
  const words = page.locator('#turn-bottom');
  await words.waitFor();
  assert.ok(!overlaps((await words.boundingBox())!, at), 'the turn words move up');
  for (const corner of ['bottom-left', 'bottom-right'] as ScreenCorner[]) {
    show({ video: outVideo('v', { corner }) });
    await page.locator(`body[data-video="${corner}"] #youtube`).waitFor();
    assert.ok(!overlaps((await note.boundingBox())!, (await box(page, '#youtube'))));
  }
  show({ video: null });

  const from = sampleSquare(10, 10);
  const to = sampleSquare(12, 10);
  await page.mouse.click(from.x, from.y);
  await page.mouse.click(to.x, to.y);
  await page.locator('#message-bottom').getByText('This screen cannot move tokens.').waitFor();
  assert.ok(!overlaps((await page.locator('#message-bottom').boundingBox())!, at));
  await shot(page, 'table-mouse-off');

  mouse(true);
  await note.waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
});
