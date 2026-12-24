/** The table's map: tiles, hiding, table view changes, tokens, measuring and players' moves. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Page, Route } from 'playwright';
import sharp from 'sharp';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';
import type { DmClient } from './dm-client.ts';
import { wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import {
  brightnessAt, HD, openTable, pictureReady, sampleSquare, sleep, startBrowser, startDmClient, startServer, until,
} from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

/** Holds tile requests back while `held` is true. */
interface Gate { held: boolean; asked: string[]; release(): void }

async function gateTiles(page: Page): Promise<Gate> {
  let waiting: (() => void)[] = [];
  const gate: Gate = {
    held: false, asked: [],
    release() {
      gate.held = false;
      for (const go of waiting.splice(0)) go();
    },
  };
  await page.route('**/tiles/*', async (route: Route) => {
    gate.asked.push(route.request().url().split('/').at(-1) ?? '');
    if (gate.held) await new Promise<void>((resolve) => waiting.push(resolve));
    await route.continue().catch(() => undefined); // the page may have given up on it
  });
  return gate;
}

interface Rig { server: Server; browser: Browser; dm: DmClient; page: Page; problems: string[]; net: Wire; gate: Gate }

async function setUp(
  t: TestContext,
  o: { before?(dm: DmClient): Promise<void>; prepare?(page: Page): Promise<void>; options?: BrowserContextOptions } = {},
): Promise<Rig> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  await o.before?.(dm);
  let net: Wire | null = null;
  let gate: Gate | null = null;
  const { page, problems } = await openTable(browser, server.url, async (p) => {
    net = await wire(p);
    gate = await gateTiles(p);
    await o.prepare?.(p);
  }, o.options ?? HD);
  assert.ok(net);
  assert.ok(gate);
  return { server, browser, dm, page, problems, net, gate };
}

const picture = (page: Page) => page.locator('#board').getAttribute('data-picture');
const token = (page: Page, label: string) => page.locator(`.token[data-label="${label}"]`);
const message = (page: Page) => page.locator('#message-top');
const isBlack = async (page: Page, col: number, row: number) => (await brightnessAt(page, sampleSquare(col, row))) < 3;
const mapId = (dm: DmClient) => dm.view().open.id;

async function columnOf(page: Page, label: string): Promise<number> {
  return Number(await token(page, label).getAttribute('data-col'));
}
async function click(page: Page, col: number, row: number): Promise<void> {
  const { x, y } = sampleSquare(col, row);
  await page.mouse.click(x, y);
}
async function isHeld(page: Page): Promise<boolean> {
  return (await page.locator('.token.held').count()) > 0;
}

test('a hide is black at once and a hidden token gone, while every tile is held back', async (t) => {
  const { dm, page, gate, problems } = await setUp(t, {
    before: async (d) => {
      await d.addToken({ text: 'Goblin', kind: 'monster', art: 'goblin', at: { col: 10, row: 10 } });
      await d.addToken({ text: 'Thora', at: { col: 20, row: 10 } });
    },
  });
  assert.equal(await isBlack(page, 11, 11), false);
  gate.held = true;
  const asked = gate.asked.length;
  await dm.areas('hide', [9, 9, 4, 4]);
  const took = await until(() => isBlack(page, 11, 11), 'the hide', 1000);
  assert.ok(took < 250, `${took} ms`);
  assert.equal(await token(page, 'Goblin').count(), 0);
  assert.equal(await page.getByText('Goblin').count(), 0);
  assert.equal(await token(page, 'Thora').count(), 1);
  assert.equal(await isBlack(page, 14, 11), false, 'the rest of the tile stays');
  assert.equal(await picture(page), 'loading');
  await until(() => gate.asked.length > asked, 'new addresses');
  gate.release();
  await pictureReady(page);
  assert.equal(await isBlack(page, 11, 11), true);

  // Revealed again: black until its tile comes, and hidden before it came: never shown.
  gate.held = true;
  await dm.areas('reveal', [9, 9, 4, 4]);
  await sleep(200);
  assert.equal(await isBlack(page, 11, 11), true);
  await dm.areas('hide', [9, 9, 4, 4]);
  gate.release();
  await pictureReady(page);
  assert.equal(await isBlack(page, 11, 11), true);
  await dm.areas('reveal');
  await until(async () => !(await isBlack(page, 11, 11)), 'the reveal', 1000);
  assert.deepEqual(problems, []);
});

test('a table view change holds the old picture, and removals still show at once on it', async (t) => {
  const { dm, page, gate } = await setUp(t, {
    before: async (d) => {
      await d.addToken({ text: 'Goblin', kind: 'monster', art: 'goblin', at: { col: 10, row: 10 } });
      await d.addToken({ text: 'Orc', kind: 'monster', art: 'orc', at: { col: 25, row: 10 } });
      await d.must({ name: 'measure.show', mapId: mapId(d), from: { col: 3, row: 3 }, to: { col: 9, row: 3 } });
    },
  });
  const left = () => page.locator('#map-layer').evaluate((e) => e.getBoundingClientRect().left);
  assert.equal(await left(), 160);

  // The new scale needs every tile again.
  gate.held = true;
  const from = performance.now();
  await dm.must({ name: 'table.scale', mapId: mapId(dm), scale: 0.5 });
  await until(async () => (await picture(page)) === 'loading', 'the change', 1000);
  assert.equal(await left(), 160, 'the old view stays');
  assert.equal(await isBlack(page, 11, 11), false, 'the old picture stays');

  await dm.areas('hide', [9, 9, 4, 4]);
  await until(() => isBlack(page, 11, 11), 'the hide on the held picture', 250);
  assert.equal(await token(page, 'Goblin').count(), 0);
  await dm.must({ name: 'token.delete', tokenId: dm.tokenId('Orc') });
  await until(async () => (await token(page, 'Orc').count()) === 0, 'the deletion', 250);
  await dm.must({ name: 'measure.clear' });
  await until(() => page.locator('#measure').isHidden(), 'the measurement to go', 250);
  assert.equal(await left(), 160, 'still the old view');

  await until(async () => (await left()) !== 160, 'the switch without tiles', 3000);
  const held = performance.now() - from;
  assert.ok(held > 1700 && held < 2500, `held ${held.toFixed(0)} ms`);
  gate.release();
  await pictureReady(page);

  // With its tiles there, the switch comes early and in one step: never a partly drawn picture.
  gate.held = true;
  await dm.must({ name: 'table.scale', mapId: mapId(dm), scale: 1 });
  await sleep(300);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const board = document.getElementById('board')!;
    const layer = document.getElementById('map-layer')!;
    const look = (): void => {
      const at = Math.round(layer.getBoundingClientRect().left);
      seen.push(`${at} ${board.dataset['picture']}`);
      requestAnimationFrame(look);
    };
    look();
  });
  gate.release();
  await pictureReady(page);
  const seen = await page.evaluate(() => [...new Set((window as unknown as { seen: string[] }).seen)]);
  assert.ok(seen.every((s) => !s.startsWith('160 ') || s === '160 ready'), seen.join(', '));

  // A pan copies what is already drawn.
  const asked = gate.asked.length;
  await dm.must({ name: 'table.move', mapId: mapId(dm), centre: { x: 25, y: 11 }, follow: false });
  await until(async () => (await left()) === -40, 'the pan');
  await pictureReady(page);
  assert.ok(gate.asked.length - asked <= 6, `${gate.asked.length - asked} tiles for a pan`);
});

test('another map at the table drops the old picture and tokens at once', async (t) => {
  const { dm, page, gate } = await setUp(t, {
    before: async (d) => void (await d.addToken({ text: 'Thora', at: { col: 20, row: 10 } })),
  });
  const cave = await dm.starterMap('cave', false);
  await dm.areas('reveal');
  gate.held = true;
  await dm.must({ name: 'table.show', mapId: cave });
  await until(async () => (await page.locator('#picture canvas').count()) === 0
    && (await page.locator('.token').count()) === 0, 'the old map to go', 250);
  await message(page).getByText('Loading map…').waitFor();
  gate.release();
  await pictureReady(page);
  await message(page).waitFor({ state: 'hidden' });
  assert.equal(await isBlack(page, 20, 11), false);

  // Nothing revealed: black, with no message.
  await dm.areas('hide');
  await until(() => isBlack(page, 20, 11), 'black');
  await sleep(1200);
  assert.ok(await message(page).isHidden());
  assert.equal(await picture(page), 'ready');
});

test('only tiles in the light are fetched, 503 is retried, 404 waits, tiles are closed, art is loaded once', async (t) => {
  const art: string[] = [];
  const { dm, page, gate, problems } = await setUp(t, {
    before: async (d) => void (await d.must({ name: 'table.scale', mapId: mapId(d), scale: 2 })),
    prepare: async (p) => {
      p.on('request', (r) => void (r.url().includes('/art/') && art.push(r.url())));
      await p.addInitScript(() => {
        const open = { now: 0, made: 0 };
        Object.assign(window, { open });
        const make = window.createImageBitmap.bind(window) as (blob: Blob) => Promise<ImageBitmap>;
        window.createImageBitmap = (async (blob: Blob) => {
          const bitmap = await make(blob);
          open.now += 1;
          open.made += 1;
          const close = bitmap.close.bind(bitmap);
          bitmap.close = () => {
            open.now -= 1;
            close();
          };
          return bitmap;
        }) as typeof window.createImageBitmap;
      });
    },
  });
  // At 2 inches a square, 24 x 13.5 squares are lit: columns 8 to 32, rows 4.25 to 17.75.
  assert.equal(gate.asked.length, 9);
  await dm.must({ name: 'table.scale', mapId: mapId(dm), scale: 1 });
  await until(() => gate.asked.length > 9, 'the rest of the map');
  await pictureReady(page);
  assert.equal(new Set(gate.asked).size, 15, 'the 40 x 22 map has 5 x 3 tiles');

  let refusals = 2;
  await page.route('**/tiles/*', async (route) => {
    if (refusals-- > 0) await route.fulfill({ status: 503, body: 'Busy' });
    else await route.fallback();
  });
  await dm.areas('hide', [9, 9, 1, 1]);
  await sleep(50);
  await pictureReady(page);
  assert.ok(refusals < 0);
  assert.ok(await message(page).isHidden(), 'being busy is not a failure');
  await page.unrouteAll({ behavior: 'wait' });

  let gone = 0;
  await page.route('**/tiles/*', (route) => {
    gone += 1;
    return route.fulfill({ status: 404, body: 'Not found' });
  });
  await dm.areas('hide', [10, 9, 1, 1]);
  await until(() => gone === 1, 'the request');
  await sleep(1500);
  assert.equal(gone, 1, 'not asked again');
  await page.unrouteAll({ behavior: 'wait' });
  await dm.addToken({ text: 'Thora', at: { col: 20, row: 10 }, art: 'wizard' }); // any new view
  await pictureReady(page);

  const open = await page.evaluate(() => (window as unknown as { open: { now: number; made: number } }).open);
  assert.ok(open.made > 20);
  assert.equal(open.now, 0, 'every decoded tile is closed');
  assert.equal(art.length, STARTER_TOKENS.length);
  assert.equal(new Set(art).size, STARTER_TOKENS.length);
  assert.deepEqual(problems, []);
});

test('a tile that is asked for again and again leaves no listeners behind', async (t) => {
  const { page, dm } = await setUp(t, {
    prepare: async (p) => void await p.addInitScript(() => {
      const count = { listeners: 0 };
      Object.assign(window, { count });
      const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
      AbortSignal.prototype.addEventListener = function (this: AbortSignal, ...args: Parameters<typeof add>) {
        count.listeners += 1;
        add.apply(this, args);
      };
      AbortSignal.prototype.removeEventListener = function (this: AbortSignal, ...args: Parameters<typeof remove>) {
        count.listeners -= 1;
        remove.apply(this, args);
      };
    }),
  });
  let refused = 0;
  await page.route('**/tiles/*', (route) => {
    refused += 1;
    return route.fulfill({ status: 503, body: 'Busy' });
  });
  await dm.areas('hide', [9, 9, 1, 1]);
  await until(() => refused >= 4, 'four tries');
  const left = await page.evaluate(() => (window as unknown as { count: { listeners: number } }).count.listeners);
  assert.ok(left <= 1, `${left} listeners for one tile`);
  await page.unrouteAll({ behavior: 'wait' });
});

test('the largest map at the smallest scale stays within 4096 px, under a skewed fit too', async (t) => {
  const { dm, page, problems } = await setUp(t);
  const sheet = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: '#c8b090' } }).png().toBuffer();
  const id = await dm.upload(Uint8Array.from(sheet), 'Large');
  await dm.must({ name: 'map.grid', mapId: id, drawLines: true, grid: { x0: 0, y0: 0, cellW: 10, cellH: 10, cols: 200, rows: 200 } });
  await dm.areas('reveal');
  await dm.must({ name: 'table.show', mapId: id });
  await dm.must({ name: 'table.scale', mapId: id, scale: 0.25 });
  const size = () => page.locator('#picture canvas').evaluate((c) => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height]);
  await sleep(100);
  await pictureReady(page);
  assert.ok((await size()).every((side) => side > 1000 && side <= 4096), String(await size()));
  assert.ok((await brightnessAt(page, { x: 30, y: 30 })) > 100, 'the light is full');

  await dm.must({ name: 'fit.open' });
  await dm.must({ name: 'fit.size', widthIn: 44, heightIn: 24 });
  for (const [corner, x, y] of [[0, 400, 300], [1, 1500, 200], [2, 1700, 900], [3, 200, 950]] as const) {
    await dm.must({ name: 'fit.corner', corner, to: { x, y } });
  }
  await dm.must({ name: 'fit.step', step: 3 });
  await dm.must({ name: 'fit.save' });
  await sleep(100);
  await pictureReady(page);
  assert.ok((await size()).every((side) => side > 1000 && side <= 4096), String(await size()));
  assert.deepEqual(problems, []);
});

test('tokens: shape, names, numbers, conditions and labels for both sides', async (t) => {
  const { dm, page } = await setUp(t, {
    before: async (d) => {
      await d.addToken({ text: 'Thora', at: { col: 5, row: 5 } });
      await d.addToken({ text: 'Goblin 6', kind: 'monster', art: 'goblin', at: { col: 10, row: 5 }, conditions: ['prone'] });
      await d.addToken({
        text: 'Boss', label: 'Ogre', kind: 'monster', art: 'ogre', at: { col: 15, row: 5 }, size: 'large',
        conditions: ['blinded', 'charmed', 'prone', 'stunned'],
      });
      await d.addToken({ text: 'secret wolf', label: '', kind: 'monster', art: 'wolf', at: { col: 25, row: 5 }, size: 'tiny' });
    },
  });
  for (const name of ['Thora, player', 'Goblin 6, monster, Prone', 'Ogre, monster, Blinded, Charmed, Prone, Stunned', 'Monster']) {
    await page.getByRole('img', { name, exact: true }).waitFor();
  }
  assert.ok(!(await page.content()).includes('secret'));
  const box = await token(page, 'Ogre').boundingBox();
  assert.ok(box && Math.abs(box.width - 80) < 1 && Math.abs(box.x - (160 + 15 * 40)) < 1);
  assert.equal(await token(page, 'Goblin 6').locator('text').count(), 2, 'the number both ways');
  assert.equal(await token(page, 'Thora').locator('text').count(), 0);
  const dashes = (label: string) => token(page, label).locator('[stroke-dasharray]').count();
  assert.deepEqual([await dashes('Thora'), await dashes('Goblin 6')], [0, 1]);

  const ogre = page.locator('.labels', { hasText: 'Ogre' });
  assert.deepEqual(await ogre.locator('.conditions').allTextContents(), Array(2).fill('Blinded, Charmed +2'));
  assert.equal(await ogre.locator('.label.turned').count(), 1);
  for (const scale of [0.25, 1, 2] as const) {
    await dm.must({ name: 'table.scale', mapId: mapId(dm), scale });
    await sleep(100);
    await pictureReady(page);
    const height = await page.locator('.labels .name', { hasText: 'Thora' }).first().evaluate((e) => e.getBoundingClientRect().height);
    assert.ok(height >= 0.35 * 40, `${height} px at scale ${scale}`);
  }
  await dm.must({ name: 'table.scale', mapId: mapId(dm), scale: 1 });
  await sleep(100);
  await pictureReady(page);

  await click(page, 15, 5);
  await until(async () => (await ogre.locator('.conditions').first().textContent()) === 'Blinded, Charmed, Prone, Stunned', 'all conditions');
  assert.ok(await ogre.evaluate((e) => e.classList.contains('front')));
  assert.equal(await isHeld(page), false, 'monsters are not picked up');
  const shown = await until(() => ogre.evaluate((e) => !e.classList.contains('front')), 'the label to go back');
  assert.ok(shown > 4000 && shown < 6000, `${shown} ms`);
});

test('measurement and grid lines', async (t) => {
  const { dm, page } = await setUp(t);
  const texts = page.locator('#measure text');
  await dm.must({ name: 'measure.show', mapId: mapId(dm), from: { col: 2, row: 3 }, to: { col: 9, row: 5 } });
  await until(async () => (await texts.count()) === 2, 'the measurement');
  assert.deepEqual(await texts.allTextContents(), ['35 ft', '35 ft']);
  const turned = await page.locator('#measure g').evaluateAll((all) => all.map((g) => /rotate\((\d+)\)/.exec(g.getAttribute('transform') ?? '')?.[1]));
  assert.deepEqual(turned.sort(), ['0', '180']);
  await dm.areas('hide', [9, 5, 1, 1]);
  await until(() => page.locator('#measure').isHidden(), 'the measurement to go', 250);

  const { grid } = dm.play();
  await dm.must({ name: 'map.grid', mapId: mapId(dm), grid, drawLines: true });
  await sleep(100);
  await pictureReady(page);
  assert.equal(await isBlack(page, 9, 5), true);
  const edge = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#picture canvas')!;
    const k = canvas.width / 40;
    return [...canvas.getContext('2d')!.getImageData(9 * k + 1, 5 * k, k - 2, 1).data].filter((_, i) => i % 4 < 3);
  });
  assert.ok(edge.every((v) => v === 0), 'no line on a hidden square');
});

/** The words are at the top, and gone after 3 s. */
async function says(page: Page, text: string): Promise<void> {
  await until(async () => (await message(page).isVisible()) && (await message(page).textContent()) === text, text, 7000);
  assert.equal(await page.locator('#message-bottom').textContent(), text);
  const took = await until(() => message(page).isHidden(), 'the message to go');
  assert.ok(took > 2000 && took < 3500, `${took} ms`);
}

test('players move their tokens by click and by drag, and can cancel', async (t) => {
  const { dm, page, net, problems } = await setUp(t, {
    before: async (d) => {
      await d.addToken({ text: 'Thora', at: { col: 10, row: 10 } });
      await d.addToken({ text: 'Bear', at: { col: 20, row: 10 }, size: 'large', art: 'bear' });
    },
  });
  const moves = () => net.commands.flatMap((c) => (c.name === 'token.move' ? [c] : []));
  const place = (name: string) => {
    const { col, row } = dm.view().open.tokens.find((x) => x.name === name)!;
    return { col, row };
  };
  const landing = page.locator('#landing');

  await click(page, 10, 10);
  assert.ok(await token(page, 'Thora').evaluate((e) => e.classList.contains('held')));
  const over = sampleSquare(13, 12);
  await page.mouse.move(over.x, over.y);
  const box = await landing.boundingBox();
  assert.ok(box && Math.abs(box.x + box.width / 2 - over.x) < 1 && Math.abs(box.y + box.height / 2 - over.y) < 1);
  await click(page, 13, 12);
  assert.equal(await columnOf(page, 'Thora'), 13, 'shown at once');
  assert.equal(await isHeld(page), false);
  await dm.waitFor(() => place('Thora').col === 13 && place('Thora').row === 12, 'the move');
  assert.ok(await landing.isHidden());

  // By its bottom right square, dragged 3 to the left.
  const [from, to] = [sampleSquare(21, 11), sampleSquare(18, 11)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await dm.waitFor(() => place('Bear').col === 17 && place('Bear').row === 10, 'the drag');
  assert.deepEqual(moves().map((c) => c.input), ['tap', 'drag']);
  assert.ok(moves().every((c) => c.mapId === undefined));

  const cancels: Record<string, () => Promise<void>> = {
    'the token again': () => click(page, 13, 12),
    Esc: () => page.keyboard.press('Escape'),
    'outside the map': () => page.mouse.click(60, 500),
  };
  for (const [how, cancel] of Object.entries(cancels)) {
    await click(page, 13, 12);
    assert.ok(await isHeld(page), how);
    await cancel();
    await until(async () => !(await isHeld(page)), how, 500);
    assert.equal(await columnOf(page, 'Thora'), 13);
  }
  // Only one at a time: with one in hand, a click on another token is a place to put it.
  await click(page, 13, 12);
  await click(page, 17, 10);
  await dm.waitFor(() => place('Thora').col === 17, 'a shared square');
  assert.equal(moves().length, 3);
  assert.ok(await message(page).isHidden());
  assert.deepEqual(problems, []);
});

test('touch: tap and tap, and drag', async (t) => {
  const { dm, page } = await setUp(t, {
    before: async (d) => void (await d.addToken({ text: 'Thora', at: { col: 10, row: 10 } })),
    options: { ...HD, hasTouch: true },
  });
  const tap = (col: number, row: number) => page.touchscreen.tap(sampleSquare(col, row).x, sampleSquare(col, row).y);
  const column = () => dm.view().open.tokens[0]?.col;
  await tap(10, 10);
  assert.ok(await isHeld(page));
  await tap(14, 10);
  await dm.waitFor(() => column() === 14, 'the tap');

  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', col: number) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [sampleSquare(col, 10)],
  });
  await touch('touchStart', 14);
  for (const col of [15, 16, 17, 18]) await touch('touchMove', col);
  await until(() => page.locator('#landing').isVisible(), 'the outline');
  await touch('touchEnd', 18);
  await dm.waitFor(() => column() === 18, 'the drag');
});

test('refusals use the exact words and the token goes back', async (t) => {
  const { dm, page, net } = await setUp(t, {
    prepare: async (p) => void await p.addInitScript(() => {
      // No answer is given up on after 5 s, by when the page would also find the connection dead.
      const timer = window.setTimeout.bind(window);
      window.setTimeout = ((run: () => void, ms?: number) => timer(run, ms === 5000 ? 4000 : ms)) as typeof window.setTimeout;
    }),
    before: async (d) => {
      await d.addToken({ text: 'Thora', at: { col: 10, row: 10 } });
      await d.addToken({ text: 'Bear', at: { col: 37, row: 10 }, size: 'large', art: 'bear' });
      await d.areas('hide', [12, 8, 3, 5]);
    },
  });
  await click(page, 10, 10);
  await click(page, 13, 10);
  await says(page, 'Cannot move there. Ask the DM.');
  assert.equal(await columnOf(page, 'Thora'), 10);

  // Partly off the map gives the same words.
  await click(page, 37, 10);
  await click(page, 39, 10);
  await says(page, 'Cannot move there. Ask the DM.');
  assert.equal(await columnOf(page, 'Bear'), 37);

  net.failNext('token.move', 'save-failed');
  await click(page, 10, 10);
  await click(page, 11, 10);
  await says(page, 'Move not made. Try again.');
  assert.equal(await columnOf(page, 'Thora'), 10);

  net.hold('token.move');
  await click(page, 10, 10);
  await click(page, 11, 10);
  assert.equal(await columnOf(page, 'Thora'), 11);
  await says(page, 'Move not made. Try again.');
  assert.equal(await columnOf(page, 'Thora'), 10);

  await dm.must({ name: 'campaign.moves', allowed: false });
  await sleep(100);
  await click(page, 10, 10);
  assert.equal(await isHeld(page), false);
  await says(page, 'The DM has turned off moves.');
});

test('the hold ends with no message when its token or the view changes, or after 20 s', async (t) => {
  const { server, dm, page } = await setUp(t, {
    prepare: async (p) => void await p.addInitScript(() => {
      const timer = window.setTimeout.bind(window);
      window.setTimeout = ((run: () => void, ms?: number) => timer(run, ms === 20_000 ? 1500 : ms)) as typeof window.setTimeout;
    }),
    before: async (d) => {
      await d.addToken({ text: 'Thora', at: { col: 10, row: 10 } });
      await d.addToken({ text: 'Bram', at: { col: 15, row: 10 }, art: 'cleric' });
    },
  });
  const id = dm.tokenId('Thora');
  const endsAfter = async (what: string, change: () => Promise<unknown>): Promise<void> => {
    const col = await columnOf(page, 'Thora');
    await click(page, col, 10);
    assert.ok(await isHeld(page), what);
    const away = sampleSquare(col + 1, 12);
    await page.mouse.move(away.x, away.y);
    await change();
    await until(async () => !(await isHeld(page)), what, 1000);
    assert.ok(await message(page).isHidden(), what);
    assert.ok(await page.locator('#landing').isHidden(), what);
  };
  await endsAfter('a move by the DM', () => dm.moveToken(id, { col: 11, row: 10 }));
  await endsAfter('a table view change', () => dm.must({ name: 'table.move', mapId: mapId(dm), centre: { x: 21, y: 11 }, follow: false }));
  await dm.must({ name: 'table.move', mapId: mapId(dm), centre: { x: 20, y: 11 }, follow: false });
  await until(() => page.locator('#map-layer').evaluate((e) => e.getBoundingClientRect().left === 160), 'the old view');
  await endsAfter('hiding it', () => dm.must({ name: 'token.shown', tokenId: id, shown: false }));
  await dm.must({ name: 'token.shown', tokenId: id, shown: true });
  await until(async () => (await token(page, 'Thora').count()) === 1, 'the token');

  // Changes elsewhere leave it in hand.
  await click(page, 11, 10);
  await dm.moveToken(dm.tokenId('Bram'), { col: 16, row: 10 });
  await dm.areas('hide', [0, 0, 2, 2]);
  await until(async () => (await columnOf(page, 'Bram')) === 16, 'the other token');
  assert.ok(await isHeld(page));
  const left = await until(async () => !(await isHeld(page)), 'being left alone', 3000);
  assert.ok(left > 500);
  assert.ok(await message(page).isHidden());

  await endsAfter('deleting it', () => dm.must({ name: 'token.delete', tokenId: id }));

  // Nothing can be picked up without a connection.
  await click(page, 16, 10);
  assert.ok(await isHeld(page));
  await server.stop();
  await until(async () => !(await isHeld(page)), 'the lost connection', 1000);
  await click(page, 16, 10);
  assert.equal(await isHeld(page), false);
});

test('the browser\'s zoom, scrolling and context menu are blocked', async (t) => {
  const { page } = await setUp(t, { options: { ...HD, hasTouch: true } });
  const blocked = await page.evaluate(() => [
    new WheelEvent('wheel', { ctrlKey: true, deltaY: 100, bubbles: true, cancelable: true }),
    new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }),
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    new Event('touchmove', { bubbles: true, cancelable: true }),
    new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true, cancelable: true }),
    new KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true, cancelable: true }),
  ].map((event) => !document.body.dispatchEvent(event)));
  assert.deepEqual(blocked, Array(6).fill(true));
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).touchAction), 'none');
});
