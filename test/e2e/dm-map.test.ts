/** The DM's map: pan and zoom, and each tool, against the real server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, CDPSession, Locator, Page } from 'playwright';
import { WebSocket } from 'ws';
import type { Command, CommandName, Point, ServerMessage, TableView } from '../../src/shared/protocol.ts';
import { countSquares, decodeSet, emptySet, encodeSet, putSquare } from '../../src/shared/squares.ts';
import { TABLE_COOKIE } from '../server/helpers.ts';
import { addToken, wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { joinAsDm, openPage, sleep, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const LANDSCAPE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true };
const SIZES = { laptop: LAPTOP, phone: PHONE };
const COLS = 40;
const ROWS = 22;

interface Table { view(): TableView; close(): void }

/** A table display with no page, whose mouse is allowed: it reports a full HD screen and keeps what it is sent. */
async function openTable(t: TestContext, server: Server): Promise<Table> {
  const socket = new WebSocket(`${server.url.replace('http', 'ws')}/ws?role=table&client=table-1`, {
    headers: { origin: server.url, cookie: TABLE_COOKIE },
  });
  t.after(() => socket.terminate());
  let view: TableView | null = null;
  socket.on('message', (data) => {
    const message = JSON.parse(String(data)) as ServerMessage;
    if (message.t === 'view' && message.view.role === 'table') view = message.view;
  });
  await until(() => view !== null, 'the table view');
  const status = { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: null } as const;
  socket.send(JSON.stringify({ t: 'cmd', id: 1, cmd: { name: 'table.status', status } }));
  return {
    view() {
      assert.ok(view);
      return view;
    },
    close: () => socket.close(),
  };
}

interface Rig { server: Server; net: Wire; page: Page; problems: string[]; table: Table }

async function setUp(t: TestContext, options: BrowserContextOptions = LAPTOP): Promise<Rig> {
  const server = await startServer(t);
  const table = await openTable(t, server);
  const browser = await startBrowser(t);
  let net: Wire | null = null;
  const opened = await openPage(browser, server.url, options, async (page) => {
    net = await wire(page);
  });
  assert.ok(net);
  await joinAsDm(opened.page);
  return { server, net, table, ...opened };
}

const sent = <K extends CommandName>(net: Wire, name: K): Extract<Command, { name: K }>[] =>
  net.commands.filter((c): c is Extract<Command, { name: K }> => c.name === name);
const chooseTool = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Tools' }).getByRole('button', { name }).click();
const button = (page: Page, name: string) => page.locator('#action-bar').getByRole('button', { name, exact: true });
const says = (page: Page, text: string) => page.locator('#action-bar').getByText(text, { exact: true }).waitFor();
const picture = async (page: Page) => {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const box = await page.locator('#map-image').boundingBox();
  assert.ok(box);
  return box;
};

/** Screen point at the middle of a square, counted from 0. */
async function square(page: Page, col: number, row: number): Promise<Point> {
  const box = await picture(page);
  return { x: box.x + ((col + 0.5) / COLS) * box.width, y: box.y + ((row + 0.5) / ROWS) * box.height };
}

/** One finger or the mouse, as the device has it. */
async function drag(page: Page, from: Point, to: Point): Promise<void> {
  const isTouch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  if (!isTouch) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    return;
  }
  await fingers(page, [from], [to]);
}

/** Playwright has no touch drag, so it goes through the DevTools protocol. */
async function fingers(page: Page, from: Point[], to: Point[]): Promise<void> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const at = (share: number): Point[] => from.map((p, i) => ({
    x: p.x + ((to[i]?.x ?? p.x) - p.x) * share, y: p.y + ((to[i]?.y ?? p.y) - p.y) * share,
  }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: from.map((p, id) => ({ ...p, id })) });
  for (let i = 1; i <= 5; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 5).map((p, id) => ({ ...p, id })) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

function boxSet(from: [number, number], to: [number, number]): string {
  const set = emptySet(COLS, ROWS);
  for (let row = from[1]; row <= to[1]; row++) {
    for (let col = from[0]; col <= to[0]; col++) putSquare(set, COLS, { col, row }, true);
  }
  return encodeSet(set);
}
async function hide(net: Wire, from: [number, number], to: [number, number]): Promise<void> {
  const gridId = net.view()?.open.play?.gridId ?? '';
  assert.deepEqual(await net.inject({ name: 'areas.set', gridId, action: 'hide', squares: boxSet(from, to) }), { ok: true });
}
const revealedCount = (table: Table): number => countSquares(decodeSet(table.view().map.revealed, COLS, ROWS) ?? new Uint8Array());

test('mouse: wheel, drag, buttons and keys pan and zoom this screen only', async (t) => {
  const { net, page, problems } = await setUp(t);
  const whole = await picture(page);
  const point = await square(page, 10, 5);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, -500);
  await until(async () => (await picture(page)).width > whole.width * 1.5, 'the zoom');
  const held = await square(page, 10, 5);
  assert.ok(Math.hypot(held.x - point.x, held.y - point.y) < 1.5, 'the point under the mouse stays');

  const before = await picture(page);
  await drag(page, { x: 500, y: 400 }, { x: 560, y: 370 });
  const after = await picture(page);
  assert.ok(Math.abs(after.x - before.x - 60) < 1 && Math.abs(after.y - before.y + 30) < 1);

  await page.getByRole('button', { name: 'Whole map' }).click();
  assert.ok(Math.abs((await picture(page)).width - whole.width) < 1);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  assert.ok(Math.abs((await picture(page)).width - whole.width * 1.5) < 2);
  await page.getByRole('button', { name: 'Zoom out' }).click();

  const map = page.getByRole('application', { name: 'Map' });
  await map.focus();
  await page.keyboard.press('+');
  const zoomed = await picture(page);
  await page.keyboard.press('ArrowRight');
  const small = zoomed.x - (await picture(page)).x;
  await page.keyboard.press('Shift+ArrowLeft');
  const large = (await picture(page)).x - (zoomed.x - small);
  assert.ok(small > 20 && large > small * 2);
  await page.keyboard.press('0');
  assert.ok(Math.abs((await picture(page)).width - whole.width) < 1);

  // Without a token selected the pad pans.
  await page.getByRole('button', { name: 'Zoom in' }).click();
  const still = await picture(page);
  await page.getByRole('group', { name: 'Pan map' }).getByRole('button', { name: 'Right', exact: true }).click();
  assert.ok((await picture(page)).x < still.x);
  assert.deepEqual(net.commands.filter((c) => c.name !== 'sound.status'), []); // which every page sends once
  assert.deepEqual(problems, []);
});

test('phone: one finger pans, two fingers pan and zoom in any tool, and the page stays put', async (t) => {
  const { net, page, problems } = await setUp(t, PHONE);
  const whole = await picture(page);
  await chooseTool(page, 'Areas');
  await fingers(page, [{ x: 150, y: 350 }, { x: 240, y: 350 }], [{ x: 60, y: 350 }, { x: 330, y: 350 }]);
  const zoomed = await picture(page);
  assert.ok(Math.abs(zoomed.width / whole.width - 3) < 0.2, String(zoomed.width / whole.width));
  await says(page, 'Drag over squares, then press Reveal or Hide.');

  await fingers(page, [{ x: 150, y: 350 }, { x: 240, y: 350 }], [{ x: 110, y: 370 }, { x: 200, y: 370 }]);
  const panned = await picture(page);
  assert.ok(Math.abs(panned.x - zoomed.x + 40) < 2 && Math.abs(panned.y - zoomed.y - 20) < 2);

  await chooseTool(page, 'Move');
  await drag(page, { x: 200, y: 350 }, { x: 150, y: 330 });
  assert.ok(Math.abs((await picture(page)).x - panned.x + 50) < 2);
  assert.equal(await page.evaluate(() => window.visualViewport?.scale), 1);
  assert.deepEqual(net.commands.filter((c) => c.name !== 'sound.status'), []); // which every page sends once
  assert.deepEqual(problems, []);
});

test('the middle of the map stays in the middle when the screen changes', async (t) => {
  const { page } = await setUp(t);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await drag(page, { x: 500, y: 400 }, { x: 420, y: 380 });
  const middle = async (): Promise<Point> => {
    const map = await picture(page);
    const view = await page.locator('#viewport').boundingBox();
    assert.ok(view);
    return { x: (view.x + view.width / 2 - map.x) / map.width, y: (view.y + view.height / 2 - map.y) / map.height };
  };
  const before = await middle();
  await page.setViewportSize({ width: 1000, height: 700 });
  await sleep(100);
  const after = await middle();
  assert.ok(Math.abs(before.x - after.x) < 0.005 && Math.abs(before.y - after.y) < 0.005);
});

for (const [size, options] of Object.entries(SIZES)) {
  test(`move, ${size}: second token, show, hide, large tokens and Esc`, async (t) => {
    const { net, page, table, problems } = await setUp(t, options);
    const press = async (col: number, row: number): Promise<void> => {
      const p = await square(page, col, row);
      if (size === 'phone') await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
    };
    await addToken(net, { name: 'Kira', at: { col: 5, row: 5 } });
    await addToken(net, { name: 'Goblin boss', kind: 'monster', at: { col: 15, row: 8 }, shown: false });
    await addToken(net, { name: 'Ogre', kind: 'monster', size: 'large', at: { col: 25, row: 8 } });
    await page.getByRole('button', { name: 'Goblin boss, monster, Medium, hidden from players, column 16, row 9' }).waitFor();
    await says(page, 'Tap a token to select it.');

    await press(5, 5);
    await says(page, 'Kira. Tap a square.');
    await press(15, 8);
    await says(page, 'Goblin boss. Tap a square.');
    assert.equal(sent(net, 'token.move').length, 0, 'a tap on another token selects it');
    assert.equal(table.view().tokens.length, 2);
    await button(page, 'Show to players').click();
    await says(page, 'Goblin boss is now shown to players.');
    await until(() => table.view().tokens.length === 3, 'the token at the table');
    await button(page, 'Hide from players').click();
    await says(page, 'Goblin boss is now hidden from players.');
    await until(() => table.view().tokens.length === 2, 'the token to go');

    await hide(net, [14, 7], [16, 9]);
    await sleep(600); // a press that shows is ignored just after an answer
    await button(page, 'Show to players').click();
    await says(page, 'Goblin boss is now shown to players. Players will see it when the area is revealed.');
    assert.equal(table.view().tokens.length, 2);
    await page.getByRole('button', { name: 'Goblin boss, monster, Medium, in a hidden area, column 16, row 9' }).waitFor();
    await page.keyboard.press('Escape');
    await says(page, 'Tap a token to select it.');

    // A tap at the far edge keeps a large token on the map.
    await press(25, 8);
    await press(39, 3);
    await page.getByRole('button', { name: 'Ogre, monster, Large, column 39, row 4' }).waitFor();
    const move = sent(net, 'token.move').at(-1);
    assert.deepEqual([move?.to, move?.mapId], [{ col: 38, row: 3 }, net.view()?.open.id]);
    assert.deepEqual(problems, []);
  });

  test(`areas, ${size}: select, reveal, hide, undo and the whole map`, async (t) => {
    const { net, page, table, problems } = await setUp(t, options);
    await addToken(net, { name: 'Goblin 1', kind: 'monster', at: { col: 3, row: 3 } });
    await addToken(net, { name: 'Goblin 3', kind: 'monster', at: { col: 4, row: 3 }, shown: false });
    await hide(net, [0, 0], [9, 21]);
    await until(() => revealedCount(table) === 660, 'the hidden area');
    await chooseTool(page, 'Areas');
    assert.ok(await button(page, 'Reveal').isDisabled() && await button(page, 'Hide').isDisabled());

    await drag(page, await square(page, 2, 2), await square(page, 7, 5));
    await says(page, '24 squares selected.');
    await says(page, 'Already hidden. Reveal also shows: Goblin 1.');
    assert.equal(revealedCount(table), 660, 'selecting reveals nothing');
    assert.ok(await button(page, 'Hide').isDisabled());
    const corner = await square(page, 7, 5);
    if (size === 'phone') await page.touchscreen.tap(corner.x, corner.y);
    else await page.mouse.click(corner.x, corner.y);
    await says(page, '23 squares selected.');

    net.failNext('areas.set', 'save-failed');
    await button(page, 'Reveal').click();
    await says(page, 'Not sent. Try again.');
    await button(page, 'Reveal').click();
    await says(page, '23 squares revealed.');
    await until(() => revealedCount(table) === 683 && table.view().tokens.length === 1, 'the reveal');

    await drag(page, await square(page, 3, 3), await square(page, 4, 3));
    await says(page, 'Already revealed. Hide also removes from the table: Goblin 1.');
    await button(page, 'Hide').click();
    await says(page, '2 squares hidden.');
    await until(() => table.view().tokens.length === 0, 'the hide');
    await sleep(600); // a press that reveals is ignored just after an answer
    await button(page, 'Undo hide').click();
    await until(() => revealedCount(table) === 683, 'the undo');
    net.failNext('areas.undo', 'stale');
    await button(page, 'Undo reveal').click();
    await says(page, 'Something else changed first. Check the button and try again.');
    await button(page, 'Undo reveal').click();
    await until(() => revealedCount(table) === 660, 'the second undo');

    await button(page, 'Select all').click();
    await says(page, '880 squares selected.');
    await button(page, 'Reveal').click();
    const dialog = page.getByRole('dialog', { name: 'Reveal the whole map to players?' });
    await dialog.getByRole('button', { name: 'Not yet' }).click();
    assert.equal(revealedCount(table), 660);
    await button(page, 'Reveal').click();
    await dialog.getByRole('button', { name: 'Reveal' }).click();
    await says(page, '880 squares revealed.');
    assert.equal(revealedCount(table), 880);
    assert.deepEqual(problems, []);
  });

  test(`measure, ${size}: private, shown, hidden end and leaving`, async (t) => {
    const { net, page, table, problems } = await setUp(t, options);
    await hide(net, [30, 0], [39, 21]);
    await chooseTool(page, 'Measure');
    await drag(page, await square(page, 2, 3), await square(page, 9, 5));
    await says(page, '35 ft, 7 squares');
    await page.locator('#measure-label').getByText('35 ft', { exact: true }).waitFor();
    assert.equal(sent(net, 'measure.show').length, 0);
    const show = page.getByLabel('Show at the table');
    await show.check();
    await until(() => table.view().measure !== null, 'the line at the table');
    assert.deepEqual(table.view().measure, { from: { col: 2, row: 3 }, to: { col: 9, row: 5 } });

    await drag(page, await square(page, 2, 3), await square(page, 32, 3));
    await says(page, 'Not shown at the table: one end is in a hidden area.');
    await until(() => table.view().measure === null, 'the line to go');
    assert.ok(await show.isChecked());

    await drag(page, await square(page, 2, 3), await square(page, 3, 3));
    await says(page, '5 ft, 1 square');
    await until(() => table.view().measure !== null, 'the new line');
    await button(page, 'Clear').click();
    await until(() => table.view().measure === null, 'Clear');

    // Two taps, then leaving the tool.
    for (const [col, row] of [[5, 5], [5, 9]] as const) {
      const p = await square(page, col, row);
      if (size === 'phone') await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
    }
    await says(page, '20 ft, 4 squares');
    await until(() => table.view().measure !== null, 'the tapped line');
    await chooseTool(page, 'Move');
    await until(() => table.view().measure === null, 'leaving the tool');
    await chooseTool(page, 'Measure');
    assert.equal(await show.isChecked(), false);
    assert.deepEqual(problems, []);
  });

  test(`table, ${size}: frame, pad, scale and lock`, async (t) => {
    const { net, page, table, problems } = await setUp(t, options);
    await chooseTool(page, 'Table');
    await says(page, '1 square = 1 inch');
    await page.locator('#frame polygon').first().waitFor({ state: 'attached' });
    await drag(page, await square(page, 20, 11), await square(page, 23, 9));
    await until(() => table.view().map.centre.x === 23, 'the frame');
    assert.deepEqual(table.view().map.centre, { x: 23, y: 9 });
    assert.equal(sent(net, 'table.move').length, 1, 'once, on release');

    const pad = page.getByRole('group', { name: 'Move table view' });
    await pad.getByRole('button', { name: 'Down left' }).click();
    await until(() => table.view().map.centre.x === 22 && table.view().map.centre.y === 10, 'the pad');
    assert.ok(await button(page, '1 inch squares').isHidden());
    await button(page, 'Smaller squares').click();
    await says(page, '1 square = 3/4 inch');
    await until(() => table.view().map.scale === 0.75, 'the scale');
    await button(page, '1 inch squares').click();
    await until(() => table.view().map.scale === 1, 'the scale back');
    await button(page, 'Bring table here').click();
    await until(() => table.view().map.centre.x === 20 && table.view().map.centre.y === 11, 'Bring table here');

    await button(page, 'Lock table view').click();
    await page.locator('header').getByText('Table locked').waitFor();
    await says(page, 'Unlock the table view first.');
    for (const name of ['Smaller squares', 'Larger squares', 'Bring table here', 'Follow this screen']) {
      assert.ok(await button(page, name).isDisabled(), name);
    }
    const moves = sent(net, 'table.move').length;
    await drag(page, await square(page, 20, 11), await square(page, 25, 11));
    assert.equal(sent(net, 'table.move').length, moves);
    assert.equal(await button(page, 'Lock table view').getAttribute('aria-pressed'), 'true');
    await button(page, 'Lock table view').click();
    await page.locator('header').getByText('Table locked').waitFor({ state: 'hidden' });
    assert.deepEqual(problems, []);
  });
}

test('follow: the table moves when a pan ends, and never with zoom, Whole map or turning', async (t) => {
  const { net, page, table } = await setUp(t, PHONE);
  await chooseTool(page, 'Table');
  await button(page, 'Follow this screen').click();
  await until(async () => await button(page, 'Follow this screen').getAttribute('aria-pressed') === 'true', 'follow');
  const follows = (): number => sent(net, 'table.move').length;
  assert.equal(follows(), 0);
  await chooseTool(page, 'Move');

  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  // Fingers that only spread, away from the middle of the screen.
  await fingers(page, [{ x: 60, y: 200 }, { x: 120, y: 200 }], [{ x: 40, y: 200 }, { x: 140, y: 200 }]);
  await page.getByRole('button', { name: 'Whole map' }).click();
  await page.setViewportSize(LANDSCAPE.viewport);
  await sleep(500);
  assert.equal(follows(), 0);
  assert.deepEqual(table.view().map.centre, { x: 20, y: 11 });

  await page.setViewportSize(PHONE.viewport);
  await sleep(100);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  const cell = (await picture(page)).width / COLS;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 300 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 150, y: 300 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200 - 3 * cell, y: 300 }] });
  await sleep(400);
  assert.equal(follows(), 0, 'not during the pan');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(() => table.view().map.centre.x === 23, 'the table to follow');
  assert.equal(follows(), 1);

  // Presses of the pad in a row move the table once.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Left', exact: true }).click();
  await until(() => follows() === 2, 'the pad');
  await sleep(500);
  assert.equal(follows(), 2);
});

test('keyboard: areas, measure and table', async (t) => {
  const { net, page, table } = await setUp(t);
  const map = page.getByRole('application', { name: 'Map' });
  await chooseTool(page, 'Areas');
  await page.locator('#tools button').last().focus();
  await page.keyboard.press('Tab');
  assert.ok(await map.evaluate((m) => m === document.activeElement));
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await says(page, '4 squares selected.');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await says(page, '5 squares selected.');
  await page.keyboard.press('Escape');
  await says(page, 'Drag over squares, then press Reveal or Hide.');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Move', exact: true, pressed: true }).waitFor();

  await chooseTool(page, 'Measure');
  await map.focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await says(page, '15 ft, 3 squares');

  await chooseTool(page, 'Table');
  await map.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ArrowUp');
  await until(() => table.view().map.centre.x === 25 && table.view().map.centre.y === 10, 'the frame');
  assert.ok(sent(net, 'table.move').every((c) => !c.follow));
});

test('a lost connection keeps the selection, the open map and the camera', async (t) => {
  const { net, page, table, problems } = await setUp(t);
  const sample = net.view()?.open.id;
  const added = await net.inject({ name: 'map.starter', starterId: 'cave' });
  assert.ok(added.ok && added.id);
  await until(() => net.view()?.maps.length === 2, 'the second map');
  // Another device shows the cave, so the open map is no longer the table's.
  await net.inject({ name: 'table.show', mapId: added.id });
  await page.getByText('You are looking at "Sample map". The table shows "Cave".').waitFor();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await chooseTool(page, 'Areas');
  await drag(page, await square(page, 14, 8), await square(page, 17, 10));
  await says(page, '12 squares selected.');
  await says(page, 'Already revealed. This map is not at the table.');
  const before = await picture(page);

  net.down();
  await page.getByText('Not connected. Trying again.').waitFor();
  assert.ok(await button(page, 'Hide').isDisabled());
  await page.getByRole('button', { name: 'Zoom in' }).click();
  assert.ok((await picture(page)).width > before.width, 'zoom still works');
  net.up();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  await says(page, '12 squares selected.');
  assert.equal(net.view()?.open.id, sample);
  await button(page, 'Hide').click();
  await says(page, '12 squares hidden.');

  await page.getByRole('button', { name: 'Show at table' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Show "Sample map" at the table instead of "Cave"?').waitFor();
  await dialog.getByText('868 of 880 squares are revealed.').waitFor();
  await dialog.getByRole('button', { name: 'Show', exact: true }).click();
  await until(() => table.view().map.cols === COLS, 'the map at the table');
  await page.getByRole('button', { name: 'Show at table' }).waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
});

test('a token or map deleted on another device is reported', async (t) => {
  const { server, net, page } = await setUp(t);
  const id = await addToken(net, { name: 'Kira', at: { col: 5, row: 5 } });
  await page.getByRole('button', { name: /^Kira, player, / }).click();
  await net.inject({ name: 'token.delete', tokenId: id });
  await says(page, 'This token was deleted.');
  const added = await net.inject({ name: 'map.starter', starterId: 'cave' });
  assert.ok(added.ok && added.id);
  await net.inject({ name: 'table.show', mapId: added.id });
  await page.getByText(/^You are looking at/).waitFor();
  await chooseTool(page, 'Areas');
  await net.inject({ name: 'map.delete', mapId: net.view()?.open.id ?? '' });
  await page.locator('#notice-map').getByText('This map was deleted.').waitFor();
  await until(() => net.view()?.open.id === added.id, 'the map at the table');
  await page.getByRole('button', { name: 'Move', exact: true, pressed: true }).waitFor();
  assert.ok(server.lines.length > 0);
});

test('numbers and conditions are marked on the tokens', async (t) => {
  const { net, page } = await setUp(t);
  const one = await addToken(net, { name: 'Goblin 1', kind: 'monster', at: { col: 5, row: 5 } });
  await addToken(net, { name: 'Goblin 12', kind: 'monster', at: { col: 8, row: 5 } });
  await addToken(net, { name: 'Ogre', kind: 'monster', at: { col: 12, row: 5 } });
  const onMap = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}, monster, `) });
  await onMap('Ogre').waitFor();
  assert.equal(await onMap('Goblin 1').locator('.number').innerText(), '1');
  assert.equal(await onMap('Goblin 12').locator('.number').innerText(), '12');
  assert.ok(await onMap('Ogre').locator('.number').isHidden());
  const ring = onMap('Goblin 1').locator('.ring-light');
  assert.ok(await ring.isHidden());
  await net.inject({ name: 'token.condition', tokenId: one, condition: 'prone', on: true });
  await ring.waitFor();
  assert.notEqual(await ring.evaluate((r) => getComputedStyle(r).strokeDasharray), 'none');
  assert.ok(await onMap('Goblin 12').locator('.ring-light').isHidden());
});

test('phone: the other-map banner is on every tab, once', async (t) => {
  const { net, page } = await setUp(t, PHONE);
  const added = await net.inject({ name: 'map.starter', starterId: 'cave' });
  assert.ok(added.ok && added.id);
  await net.inject({ name: 'table.show', mapId: added.id });
  const banner = page.getByText('You are looking at "Sample map". The table shows "Cave".');
  for (const name of ['Tokens', 'Maps', 'Setup', 'Map']) {
    await page.locator('#tabs').getByRole('button', { name, exact: true }).click();
    await banner.waitFor();
  }
  await page.locator('#tabs').getByRole('button', { name: 'Tokens' }).click();
  await page.locator('#notice-other').getByRole('button', { name: 'Show at table' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Show', exact: true }).click();
  await page.locator('#notice-map').getByText('"Sample map" is now at the table.').waitFor();
  assert.ok(await banner.isHidden());
});

test('a question stays open when something else changes', async (t) => {
  const { net, page } = await setUp(t);
  await chooseTool(page, 'Areas');
  await hide(net, [0, 0], [3, 3]);
  await button(page, 'Select all').click();
  await button(page, 'Reveal').click();
  const dialog = page.getByRole('dialog', { name: 'Reveal the whole map to players?' });
  await dialog.waitFor();
  await addToken(net, { name: 'Kira', at: { col: 5, row: 5 } });
  await page.getByRole('button', { name: /^Kira, player, / }).waitFor({ state: 'attached' });
  assert.ok(await dialog.isVisible());
});

for (const [size, options] of Object.entries({ ...SIZES, landscape: LANDSCAPE })) {
  test(`grid steps, ${size}: placed by the map, with every tool put away`, async (t) => {
    const { net, page, problems } = await setUp(t, options);
    await chooseTool(page, 'Table');
    await page.locator('#tabs').getByRole('button', { name: 'Maps' }).click();
    await page.getByRole('button', { name: 'More: Sample map' }).click();
    await page.getByRole('button', { name: 'Grid: Sample map' }).click();
    const steps = page.locator('#grid-steps');
    await steps.getByRole('button', { name: 'Back' }).click();
    await steps.getByRole('button', { name: 'Yes, match them' }).click();
    for (const id of ['tools', 'action-bar', 'tabs', 'panel']) assert.ok(await page.locator(`#${id}`).isHidden(), id);
    const [map, box] = [await page.locator('#viewport').boundingBox(), await steps.boundingBox()];
    assert.ok(map && box);
    if (size === 'phone') assert.ok(box.y >= map.y + map.height - 1 && box.width === 390);
    else assert.ok(box.x >= map.x + map.width - 1 && box.y <= map.y + 1);

    // The keys no longer work the Table tool.
    await page.getByRole('application', { name: 'Map' }).focus();
    await page.keyboard.press('ArrowRight');
    const mark = page.locator('#overlay').getByRole('button', { name: 'Bottom right mark' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.ok(await mark.evaluate((m) => m === document.activeElement), 'Tab reaches the marks');
    await steps.getByRole('button', { name: 'Next' }).click();
    await steps.getByText('Put the mark where lines cross.').waitFor();
    assert.equal(await steps.evaluate((s) => s.scrollHeight - s.clientHeight), 0, 'nothing is cut off');
    await sleep(200);
    assert.equal(sent(net, 'table.move').length, 0);
    await steps.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('#maps').waitFor();
    assert.deepEqual(problems, []);
  });
}

test('the action bar has one height, and controls are large enough', async (t) => {
  const { page } = await setUp(t);
  for (const { viewport } of [LAPTOP, PHONE, LANDSCAPE]) {
    await page.setViewportSize(viewport);
    const heights = new Set<number>();
    for (const tool of ['Move', 'Measure', 'Areas', 'Table']) {
      await chooseTool(page, tool);
      heights.add((await page.locator('#viewport').boundingBox())?.height ?? 0);
      const panel = page.locator('.tool-panel:visible');
      const room = await panel.evaluate((p) => p.scrollHeight - p.clientHeight + (p.parentElement?.scrollHeight ?? 0) - (p.parentElement?.clientHeight ?? 0));
      assert.ok(room <= 0, `${tool} fits at ${viewport.width}: ${room}`);
    }
    assert.equal(heights.size, 1);
    const small = await page.evaluate(() => [...document.querySelectorAll('button')]
      .filter((b) => b.offsetParent !== null && (b.offsetHeight < 44 || b.offsetWidth < 44)).map((b) => b.id || b.textContent));
    assert.deepEqual(small, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
});

// ---- What a second press, a lost press or another device must not do

const hasMapFocus = (page: Page): Promise<boolean> =>
  page.getByRole('application', { name: 'Map' }).evaluate((m) => m === document.activeElement);
/** Presses Enter on the button and holds it down until well after `answered`. */
async function holdEnter(page: Page, on: Locator, answered: () => Promise<unknown>): Promise<void> {
  await on.focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await answered();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down('Enter');
    await sleep(30);
  }
  await page.keyboard.up('Enter');
}
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
async function followThisScreen(page: Page): Promise<void> {
  await chooseTool(page, 'Table');
  await button(page, 'Follow this screen').click();
  await until(async () => await button(page, 'Follow this screen').getAttribute('aria-pressed') === 'true', 'follow');
  await chooseTool(page, 'Move');
}
/** Presses buttons in one go, faster than any timer in the page. */
const pressAtOnce = (page: Page, ...selectors: string[]): Promise<void> => page.evaluate((all) => {
  for (const s of all) document.querySelector<HTMLElement>(s)?.click();
}, selectors);
const PAN_LEFT = '#move-pad [aria-label="Left"]';

test('a held or second Enter on Hide, Undo or Hide from players reveals nothing', async (t) => {
  const { net, page, table } = await setUp(t);
  await chooseTool(page, 'Areas');
  await drag(page, await square(page, 2, 2), await square(page, 7, 5));
  await holdEnter(page, button(page, 'Hide'), () => says(page, '24 squares hidden.'));
  assert.ok(await hasMapFocus(page));
  await page.keyboard.press('Enter');
  await sleep(200);
  assert.equal(revealedCount(table), 856);

  await hide(net, [20, 10], [20, 10]);
  const one = await square(page, 20, 10);
  await page.mouse.click(one.x, one.y);
  await holdEnter(page, button(page, 'Reveal'), () => says(page, '1 square revealed.'));
  await button(page, 'Undo reveal').waitFor();
  assert.ok(await hasMapFocus(page));
  await until(() => revealedCount(table) === 856, 'the reveal');
  await holdEnter(page, button(page, 'Undo reveal'), () => says(page, 'Reveal undone.'));
  await button(page, 'Undo hide').waitFor();
  await page.keyboard.press('Enter');
  await sleep(200);
  assert.ok(await hasMapFocus(page));
  assert.equal(revealedCount(table), 855, 'the hides before it stay');
  assert.equal(sent(net, 'areas.undo').length, 1);

  await chooseTool(page, 'Move');
  await addToken(net, { name: 'Goblin', kind: 'monster', at: { col: 12, row: 12 } });
  await page.getByRole('button', { name: /^Goblin, monster, / }).click();
  await holdEnter(page, button(page, 'Hide from players'), () => says(page, 'Goblin is now hidden from players.'));
  await page.keyboard.press('Enter');
  await sleep(200);
  assert.ok(await hasMapFocus(page));
  assert.equal(sent(net, 'token.shown').length, 1);
  assert.equal(table.view().tokens.length, 0);
});

/** Presses twice in the same place, the second time when the first is answered and the button has changed. */
async function pressTwice(page: Page, on: Locator, how: 'mouse' | 'touch', changed: () => Promise<unknown>): Promise<void> {
  const box = await on.boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (how === 'touch') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await changed();
  if (how === 'touch') await page.touchscreen.tap(x, y);
  else {
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  }
  await sleep(200);
}

for (const [how, options] of [['mouse', LAPTOP], ['touch', PHONE]] as const) {
  test(`${how}: a double press on Undo reveal or Hide from players reveals nothing`, async (t) => {
    const { net, page, table } = await setUp(t, options);
    await hide(net, [20, 10], [20, 10]);
    await chooseTool(page, 'Areas');
    const one = await square(page, 20, 10);
    if (how === 'touch') await page.touchscreen.tap(one.x, one.y);
    else await page.mouse.click(one.x, one.y);
    await button(page, 'Reveal').click();
    await says(page, '1 square revealed.');
    await pressTwice(page, button(page, 'Undo reveal'), how, () => button(page, 'Undo hide').and(page.locator(':enabled')).waitFor());
    assert.equal(sent(net, 'areas.undo').length, 1);
    assert.equal(revealedCount(table), 879);

    await chooseTool(page, 'Move');
    await addToken(net, { name: 'Goblin', kind: 'monster', at: { col: 12, row: 12 } });
    await page.getByRole('button', { name: /^Goblin, monster, / }).click();
    await pressTwice(page, button(page, 'Hide from players'), how,
      () => button(page, 'Show to players').and(page.locator(':enabled')).waitFor());
    assert.equal(sent(net, 'token.shown').length, 1);
    assert.equal(table.view().tokens.length, 0);

    // A later press is a new one.
    await sleep(400);
    await button(page, 'Show to players').click();
    await until(() => table.view().tokens.length === 1, 'the token to be shown');
  });
}

test('follow: a pan still held when the grid steps end does not move the table', async (t) => {
  const { net, page } = await setUp(t);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  await pressAtOnce(page, '#tab-maps', '[aria-label="More: Sample map"]', '[aria-label="Grid: Sample map"]');
  await page.locator('#grid-steps').getByText('40 x 22 squares').waitFor();
  await page.mouse.move(500, 400);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 5 });
  // By script: the mouse is busy.
  await page.evaluate(() => {
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('#grid-steps button')]
      .find((b) => b.textContent?.trim() === 'Cancel');
    cancel?.click();
  });
  await page.locator('#grid-steps').waitFor({ state: 'hidden' });
  await page.mouse.up();
  await sleep(700);
  assert.equal(sent(net, 'table.move').length, 0);
});

test('follow: pans in the grid steps never move the table', async (t) => {
  const { net, page } = await setUp(t);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  // A pan is still waiting to be sent when the steps open.
  await pressAtOnce(page, PAN_LEFT, '#tab-maps', '[aria-label="More: Sample map"]', '[aria-label="Grid: Sample map"]');
  await page.locator('#grid-steps').getByText('40 x 22 squares').waitFor();
  await sleep(200);
  const before = await picture(page);
  await press(page, 'Zoom in');
  await drag(page, { x: 500, y: 400 }, { x: 420, y: 380 });
  assert.notEqual((await picture(page)).x, before.x);
  await sleep(500);
  assert.equal(sent(net, 'table.move').length, 0);
});

test('follow: the table goes where the pan ended, and waits for a new press', async (t) => {
  const { net, page } = await setUp(t);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  await pressAtOnce(page, PAN_LEFT, PAN_LEFT, '#zoom-whole');
  await until(() => sent(net, 'table.move').length === 1, 'the pan');
  const [first] = sent(net, 'table.move');
  assert.ok(first && first.follow && first.centre.x < 18, `not the middle of the map: ${first?.centre.x}`);

  await press(page, 'Zoom in');
  await page.mouse.move(500, 400);
  await pressAtOnce(page, PAN_LEFT);
  await page.mouse.down();
  await sleep(700);
  assert.equal(sent(net, 'table.move').length, 1, 'not while the button is down');
  await page.mouse.up();
  await until(() => sent(net, 'table.move').length === 2, 'the pan after the press');
});

test('follow: a pan that turns into a pinch still counts', async (t) => {
  const { net, page } = await setUp(t, PHONE);
  await followThisScreen(page);
  for (let i = 0; i < 3; i++) await press(page, 'Zoom in');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...at: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [200, 300]);
  await touch('touchMove', [150, 300]);
  await touch('touchMove', [100, 300]);
  await touch('touchStart', [100, 300], [200, 300]);
  await touch('touchMove', [98, 300], [202, 300]);
  await touch('touchEnd');
  await until(() => sent(net, 'table.move').length === 1, 'the table to follow');
});

test('follow: a pan that cannot move the table says so in the Move tool too', async (t) => {
  const { net, page } = await setUp(t);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  net.failNext('table.move', 'busy');
  await drag(page, { x: 500, y: 400 }, { x: 420, y: 380 });
  await page.locator('#notice-map').getByText('The app is busy. Try again in a moment.').waitFor();
});

test('follow: another device takes over, and taking it back works', async (t) => {
  const { server, net, page, table } = await setUp(t);
  const other = await startDmClient(t, server.url);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  await other.must({ name: 'table.follow', on: true, centre: null });
  await chooseTool(page, 'Table');
  await says(page, 'The table follows another device.');
  assert.equal(await button(page, 'Follow this screen').getAttribute('aria-pressed'), 'false');
  await chooseTool(page, 'Move');
  await drag(page, { x: 500, y: 400 }, { x: 420, y: 380 });
  await sleep(500);
  assert.equal(sent(net, 'table.move').length, 0);
  assert.deepEqual(table.view().map.centre, { x: 20, y: 11 });
  await followThisScreen(page);
  await other.waitFor((v) => v.tableView.following === 'other', 'the page following again');
  await until(() => table.view().map.centre.x > 20, 'the table here');
});

test('follow: after a reconnect nothing moves until the next pan', async (t) => {
  const { net, page, table } = await setUp(t);
  await followThisScreen(page);
  await press(page, 'Zoom in');
  net.down();
  await page.getByText('Not connected. Trying again.').waitFor();
  await drag(page, { x: 500, y: 400 }, { x: 420, y: 380 });
  net.up();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  await until(() => net.view()?.tableView.following === 'me', 'follow to be kept');
  await sleep(600);
  assert.equal(sent(net, 'table.move').length, 0);
  assert.deepEqual(table.view().map.centre, { x: 20, y: 11 });
  await drag(page, { x: 500, y: 400 }, { x: 440, y: 400 });
  await until(() => table.view().map.centre.x > 20, 'the next pan');
});

test('the shown measurement goes when its DM disconnects', async (t) => {
  const { server, page, table } = await setUp(t);
  const other = await startDmClient(t, server.url);
  await chooseTool(page, 'Measure');
  await drag(page, await square(page, 2, 3), await square(page, 9, 5));
  await page.getByLabel('Show at the table').check();
  await until(() => table.view().measure !== null, 'the line at the table');
  await other.waitFor((v) => v.measure !== null, 'the line on the other device');
  await page.close();
  await until(() => table.view().measure === null, 'the line to go');
  await other.waitFor((v) => v.measure === null, 'the line to go on the other device');
});

test('a token dropped after the connection is lost goes back and says why', async (t) => {
  const { net, page } = await setUp(t);
  await addToken(net, { name: 'Kira', at: { col: 10, row: 10 } });
  const kira = page.getByRole('button', { name: /^Kira, player, / });
  await kira.waitFor();
  const before = await kira.boundingBox();
  const [from, to] = [await square(page, 10, 10), await square(page, 15, 10)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  net.down();
  await page.getByText('Not connected. Trying again.').waitFor();
  await page.mouse.up();
  await says(page, 'Move not sent. Try again.');
  await sleep(300);
  // The notice has made the map smaller, so its place is compared with the map.
  const [now, at] = [await kira.boundingBox(), await square(page, 10, 10)];
  assert.ok(before && now && Math.abs(now.x + now.width / 2 - at.x) < 2 && Math.abs(now.y + now.height / 2 - at.y) < 2);
});

test('a press whose end was missed does not break the next one', async (t) => {
  const { net, page } = await setUp(t);
  await addToken(net, { name: 'Kira', at: { col: 10, row: 10 } });
  const kira = page.getByRole('button', { name: /^Kira, player, / });
  await kira.waitFor();
  const place = () => net.view()?.open.tokens[0]?.col;
  const [from, to] = [await square(page, 10, 10), await square(page, 15, 10)];
  const hold = async (): Promise<void> => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
  };

  // The capture is taken away: as good as a cancel.
  await hold();
  await page.locator('#viewport').evaluate((v) => v.releasePointerCapture(1));
  await page.mouse.move(to.x + 5, to.y);
  await until(async () => Math.abs((await kira.boundingBox())!.x + (await kira.boundingBox())!.width / 2 - from.x) < 2, 'Kira to go back');
  await page.mouse.up();
  assert.equal(sent(net, 'token.move').length, 0);

  // Not even that is heard.
  await page.evaluate(() => {
    const deaf = (e: Event): void => e.stopImmediatePropagation();
    for (const type of ['pointerup', 'lostpointercapture']) window.addEventListener(type, deaf, { capture: true, once: true });
  });
  await hold();
  await page.mouse.up();
  await hold();
  await page.mouse.up();
  await until(() => place() === 15, 'the second drag');
  assert.equal(sent(net, 'token.move').length, 1);
});

for (const [size, options] of Object.entries(SIZES)) {
  test(`grid marks, ${size}: a release that was missed does not leave a mark stuck`, async (t) => {
    const { page } = await setUp(t, options);
    await page.locator('#tabs').getByRole('button', { name: 'Maps' }).click();
    await press(page, 'More: Sample map');
    await press(page, 'Grid: Sample map');
    await press(page, 'Back');
    await press(page, 'Yes, match them');
    await sleep(300);
    const mark = page.locator('#overlay').getByRole('button', { name: 'Top left mark' });
    const handle = async (): Promise<Point> => {
      const b = await mark.boundingBox() ?? assert.fail('No mark');
      return { x: b.x + b.width / 2, y: b.y + b.height - 25 };
    };
    const pull = async (dx: number): Promise<void> => {
      const from = await handle();
      await drag(page, from, { x: from.x + dx, y: from.y });
    };
    // A mouse keeps its number, so there the lost capture has to end the drag. The next finger has another one.
    await page.evaluate((missed) => {
      const deaf = (e: Event): void => e.stopImmediatePropagation();
      for (const type of missed) window.addEventListener(type, deaf, { capture: true, once: true });
    }, size === 'phone' ? ['pointerup', 'lostpointercapture'] : ['pointerup']);
    await pull(-30);
    const before = (await handle()).x;
    if (size === 'laptop') {
      // Still over the mark, which hears the mouse there.
      const { x, y } = await handle();
      await page.mouse.move(x + 6, y);
      await page.mouse.move(x + 12, y);
      assert.ok(Math.abs((await handle()).x - before) < 1, 'no button is down');
    }
    await pull(30);
    assert.ok((await handle()).x - before > 20, 'the second drag');
  });
}

test('a drag cut short by another map leaves that map whole', async (t) => {
  const { net, page } = await setUp(t);
  await net.inject({ name: 'map.starter', starterId: 'cave' });
  await net.inject({ name: 'map.starter', starterId: 'temple' });
  await page.locator('#tabs').getByRole('button', { name: 'Maps' }).click();
  await press(page, 'Open: Cave');
  await page.getByText('You are looking at "Cave".').waitFor();
  await page.locator('#viewport[data-picture="ready"]').waitFor();
  for (let i = 0; i < 4; i++) await press(page, 'Zoom in');
  await page.mouse.move(500, 400);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 3 });
  await page.getByRole('button', { name: 'Open: Ruined temple' }).dispatchEvent('click');
  await page.getByText('You are looking at "Ruined temple".').waitFor();
  await page.locator('#viewport[data-picture="ready"]').waitFor();
  await page.mouse.up();
  const [map, view] = [await picture(page), await page.locator('#viewport').boundingBox()];
  assert.ok(view && map.width <= view.width + 1 && map.height <= view.height + 1, `${map.width} x ${map.height}`);
});

test('a refused measurement is read out, and so are the same words twice', async (t) => {
  const { net, page } = await setUp(t);
  await chooseTool(page, 'Measure');
  await drag(page, await square(page, 2, 3), await square(page, 9, 5));
  net.failNext('measure.show', 'busy');
  await page.getByLabel('Show at the table').click();
  await until(async () => (await page.locator('#live').textContent()) === 'Not sent. Try again.', 'the refusal');

  await page.evaluate(() => {
    const live = document.querySelector('#live');
    if (!live) return;
    live.setAttribute('data-count', '0');
    new MutationObserver(() => live.setAttribute('data-count', String(Number(live.getAttribute('data-count')) + 1)))
      .observe(live, { childList: true, characterData: true, subtree: true });
  });
  const map = page.getByRole('application', { name: 'Map' });
  await map.focus();
  for (let i = 0; i < ROWS + 3; i++) await map.press('ArrowUp');
  assert.equal(await page.locator('#live').getAttribute('data-count'), String(ROWS + 3));
});
