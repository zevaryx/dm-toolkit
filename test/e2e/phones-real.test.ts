/**
 * Design, "Automated checks" of phase 5: player phones from the scan to the move, with the real server and the
 * real pages of the phone, the DM and the table.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import jsQR from 'jsqr';
import type { Browser, Locator, Page } from 'playwright';
import sharp from 'sharp';
import type { ServerMessage, Square } from '../../src/shared/protocol.ts';
import type { DmClient } from './dm-client.ts';
import { button, LAPTOP, openDm, pace, press, seen } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { drawn, grid, PORTRAIT } from './phone-rig.ts';
import {
  HD, openPage, openTable, PHONE_KEY, sampleSquare, startBrowser, startDmClient, startPhoneClient, startProxy, startServer, until,
} from './real-helpers.ts';

interface Phone { page: Page; problems: string[] }

/** What a camera reads in this part of a JPEG picture. The server in this process lets sharp read nothing else. */
async function decode(jpeg: Buffer, part: 'left' | 'right' | 'all' = 'all'): Promise<string | undefined> {
  const { width, height } = await sharp(jpeg).metadata();
  const w = part === 'all' ? width : Math.floor(width / 2);
  const { data, info } = await sharp(jpeg).extract({ left: part === 'right' ? width - w : 0, top: 0, width: w, height })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR.default(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

const tap = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
const reads = (page: Page, text: string): Promise<void> => seen(page.locator('body'), text);
const isListed = (page: Page): Promise<void> => page.getByRole('heading', { name: 'Who are you playing?' }).waitFor();

/** Opens an address in a browser of its own, as a phone that has never been here. */
const openPhone = (browser: Browser, address: string): Promise<Phone> => openPage(browser, address, { ...PORTRAIT, newTable: true });

/** Asks on the phone, and approves on the DM page: from the header button to the message. */
async function approveOn(dm: Dm, page: Page, name: string, answer: 'Approve' | 'Move here' = 'Approve'): Promise<void> {
  await tap(page, answer === 'Approve' ? `Play ${name}` : `Play ${name}, on another phone`);
  await reads(page, 'Waiting for the DM.');
  await dm.page.getByRole('button', { name: '1 asking: phones waiting to join' }).click();
  const approve = button(dm.sheet, answer === 'Approve' ? /^Approve Phone \d\d as / : /^Move here: Approve Phone \d\d as /);
  await approve.waitFor();
  await pace();
  await approve.click();
  await seen(dm.sheet, new RegExp(`^Phone \\d\\d now plays ${name}\\.$`));
  await press(dm.sheet, 'Close');
  await drawn(page);
}

/** Move, a square, Move here. */
async function moveOn(page: Page, to: Square): Promise<void> {
  await tap(page, 'Move');
  // The map may still glide to the token.
  let at = (await grid(page)).at(to.col, to.row);
  await until(async () => {
    const last = at;
    await page.waitForTimeout(100);
    at = (await grid(page)).at(to.col, to.row);
    return at.x === last.x && at.y === last.y;
  }, 'the map to stand still');
  await page.touchscreen.tap(at.x, at.y);
  await tap(page, 'Move here');
}

const place = (page: Page, name: string): Promise<string> => page.locator(`.token[data-label="${name}"]`)
  .evaluate((e) => `${(e as SVGElement).dataset['col']},${(e as SVGElement).dataset['row']}`);
const stands = (page: Page, name: string, { col, row }: Square): Promise<number> =>
  until(async () => await place(page, name) === `${col},${row}`, `${name} at ${col}, ${row}`);
const onMap = (dm: DmClient, name: string): Square => {
  const { col, row } = dm.view().open.tokens.find((x) => x.name === name) ?? assert.fail(`No ${name}`);
  return { col, row };
};
const isAt = (dm: DmClient, name: string, { col, row }: Square): Promise<unknown> => dm.waitFor(
  ({ open }) => open.tokens.some((x) => x.name === name && x.col === col && x.row === row), `${name} at ${col}, ${row}`);

async function party(dm: DmClient): Promise<void> {
  await dm.addToken({ text: 'Kira', art: 'ranger', at: { col: 10, row: 10 } });
  await dm.addToken({ text: 'Tom', art: 'paladin', at: { col: 12, row: 11 } });
}

// ---- Scan

test('the code at the table and on the DM page: scanned, approved, and the move is seen everywhere', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const client = await startDmClient(t, server.url);
  await party(client);
  const table = await openTable(browser, server.url);
  const dm = await openDm(browser, server.url, LAPTOP);
  await dm.tab('Setup');
  await press(dm.setup, 'Phones');
  await press(dm.sheet, 'Show at table');
  await table.page.locator('#handout svg').nth(1).waitFor();
  await button(dm.sheet, 'Take down').waitFor();

  const picture = await table.page.screenshot({ type: 'jpeg', quality: 80 });
  const address = await decode(picture, 'left') ?? assert.fail('The left code does not scan');
  assert.equal(await decode(picture, 'right'), address);
  assert.equal(address, `${server.url}/play#${PHONE_KEY}`);

  const kira = await openPhone(browser, address);
  await isListed(kira.page);
  assert.equal(kira.page.url(), `${server.url}/play`, 'the key leaves the address bar');
  await press(dm.sheet, 'Close');
  await approveOn(dm, kira.page, 'Kira');
  // The code is still up, and does not cover the phone.
  assert.equal(await table.page.locator('#handout').isVisible(), true);
  await press(dm.bar, /^Take down/);
  await table.page.locator('#handout').waitFor({ state: 'hidden' });
  await moveOn(kira.page, { col: 11, row: 8 });
  await isAt(client, 'Kira', { col: 11, row: 8 });
  await stands(table.page, 'Kira', { col: 11, row: 8 });
  await until(() => dm.view().open.tokens.some((x) => x.name === 'Kira' && x.col === 11 && x.row === 8), 'the move on the DM page');

  // The same from the DM page, on a laptop and on a phone.
  for (const [name, options] of [['laptop', LAPTOP], ['phone', PORTRAIT]] as const) {
    const page = name === 'laptop' ? dm : await openDm(browser, server.url, options);
    await page.tab('Setup');
    await press(page.setup, 'Phones');
    const code = page.sheet.getByRole('img', { name: 'Code for phones to join' });
    assert.equal(await decode(await code.screenshot({ type: 'jpeg', quality: 80 })), address, name);
    await press(page.sheet, 'Close');
  }
  const tom = await openPhone(browser, address);
  await isListed(tom.page);
  assert.equal(await tom.page.getByRole('button', { name: 'Play Kira, on another phone' }).isVisible(), true);
  await approveOn(dm, tom.page, 'Tom');
  await stands(tom.page, 'Kira', { col: 11, row: 8 });
  assert.deepEqual([table, dm, kira, tom].flatMap((x) => x.problems), []);
});

test('New code: the old one is refused, a guest is dropped, and an approved phone plays on', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const client = await startDmClient(t, server.url);
  await party(client);
  const dm = await openDm(browser, server.url, LAPTOP);
  const address = `${server.url}/play#${PHONE_KEY}`;
  const kira = await openPhone(browser, address);
  await approveOn(dm, kira.page, 'Kira');
  const guest = await openPhone(browser, address);
  await isListed(guest.page);

  await dm.tab('Setup');
  await press(dm.setup, 'Phones');
  await press(dm.sheet, 'New code');
  await press(dm.dialog, 'New code');
  await reads(guest.page, 'The code has changed.');
  const late = await openPhone(browser, address);
  await reads(late.page, 'This code is old or not right.');
  const code = dm.sheet.getByRole('img', { name: 'Code for phones to join' });
  let next = '';
  await until(async () => {
    next = await decode(await code.screenshot({ type: 'jpeg', quality: 80 })) ?? '';
    return next !== '' && next !== address;
  }, 'another code');
  const fresh = await openPhone(browser, next);
  await isListed(fresh.page);
  await moveOn(kira.page, { col: 9, row: 9 });
  await isAt(client, 'Kira', { col: 9, row: 9 });
  assert.deepEqual([dm, kira, guest, late, fresh].flatMap((x) => x.problems), []);
});

// ---- Return

test('stop and start the server, block the network, close and open the page: the same character, no press', { timeout: 120_000 }, async (t) => {
  const server = await startServer(t);
  const proxy = await startProxy(t, server.port);
  const browser = await startBrowser(t);
  let client = await startDmClient(t, server.url);
  await party(client);
  const dm = await openDm(browser, server.url, LAPTOP);
  const { page, problems } = await openPhone(browser, `${proxy.url}/play#${PHONE_KEY}`);
  await isListed(page);
  await approveOn(dm, page, 'Kira');
  await page.evaluate(() => Object.assign(window, { kept: true }));
  const isBack = async (at: Square, limit: number): Promise<number> => {
    const took = await until(async () => await page.locator('#lost').isHidden() && await place(page, 'Kira') === `${at.col},${at.row}`, 'the phone to be back', 20_000);
    assert.equal(await page.locator('#my-name').textContent(), 'Kira');
    assert.ok(took < limit, `took ${took.toFixed(0)} ms`);
    return took;
  };

  // A square that was chosen but not sent is dropped.
  await tap(page, 'Move');
  const square = (await grid(page)).at(11, 9);
  await page.touchscreen.tap(square.x, square.y);
  await server.stop();
  await reads(page, 'Reconnecting…');
  assert.equal(await page.getByRole('button', { name: 'Move', exact: true }).isDisabled(), true);
  await reads(page, 'Not connected. Check the Wi-Fi. If it still fails, scan the code again.');
  await server.start();
  const afterRestart = await isBack({ col: 10, row: 10 }, 8000);
  client = await startDmClient(t, server.url);

  const drops: number[] = [];
  for (const mode of ['resend', 'discard'] as const) {
    const to = mode === 'resend' ? { col: 13, row: 10 } : { col: 14, row: 9 };
    proxy.block();
    await client.moveToken(client.tokenId('Kira'), to);
    await reads(page, 'Reconnecting…');
    proxy.unblock(mode);
    drops.push(await isBack(to, 8000));
  }
  // A phone that wakes, with a connection that has died meanwhile, does not wait for the silence to be noticed.
  proxy.block();
  await client.moveToken(client.tokenId('Kira'), { col: 12, row: 9 });
  await page.waitForTimeout(3000);
  proxy.unblock('discard');
  await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
  const afterWaking = await isBack({ col: 12, row: 9 }, 2000);
  assert.equal(await page.evaluate(() => 'kept' in window), true, 'the page reloaded');
  await moveOn(page, { col: 13, row: 8 });
  await isAt(client, 'Kira', { col: 13, row: 8 });

  // Next week: the tab was closed, and the bookmark has no key.
  const context = page.context();
  await page.close();
  await client.waitFor((v) => v.phones.playing[0]?.connected === false, 'the phone away');
  const again = await context.newPage();
  await again.goto(`${proxy.url}/play`);
  await drawn(again);
  await stands(again, 'Kira', { col: 13, row: 8 });
  assert.equal(await again.locator('#before').isVisible(), false);
  assert.equal(client.view().phones.waiting.length, 0, 'nothing to approve');
  t.diagnostic(`phone back ${afterRestart.toFixed(0)} ms after the server, ${drops.map((d) => d.toFixed(0)).join(' and ')} ms after the network, ${afterWaking.toFixed(0)} ms after waking`);
  assert.deepEqual([...problems, ...dm.problems], []);
});

// ---- Taking over, locking, removing

test('the DM moves the token, locks moves, gives the character to another phone, and removes that one', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const client = await startDmClient(t, server.url);
  await party(client);
  const table = await openTable(browser, server.url);
  const dm = await openDm(browser, server.url, LAPTOP);
  const address = `${server.url}/play#${PHONE_KEY}`;
  const first = await openPhone(browser, address);
  await approveOn(dm, first.page, 'Kira');

  // The DM moves it while the player chooses.
  await tap(first.page, 'Move');
  await client.moveToken(client.tokenId('Kira'), { col: 9, row: 11 });
  await reads(first.page, 'Kira was moved. Press Move to choose again.');
  await stands(first.page, 'Kira', { col: 9, row: 11 });

  // The lock is for phones and the mouse.
  await dm.tab('Tokens');
  const lock = button(dm.tokens, 'Players can move their tokens');
  await lock.click();
  await reads(first.page, 'The DM has turned off moves.');
  assert.equal(await first.page.getByRole('button', { name: 'Move', exact: true }).isDisabled(), true);
  const [from, to] = [sampleSquare(9, 11), sampleSquare(9, 13)];
  await table.page.mouse.click(from.x, from.y);
  await table.page.mouse.click(to.x, to.y);
  await table.page.waitForTimeout(300);
  assert.deepEqual(onMap(client, 'Kira'), { col: 9, row: 11 });
  await lock.click();
  await until(() => first.page.getByRole('button', { name: 'Move', exact: true }).isEnabled(), 'moves again');
  await moveOn(first.page, { col: 10, row: 11 });
  await isAt(client, 'Kira', { col: 10, row: 11 });

  // A new phone for the same character.
  const second = await openPhone(browser, address);
  await isListed(second.page);
  await approveOn(dm, second.page, 'Kira', 'Move here');
  await reads(first.page, 'Kira is now on another phone.');
  assert.equal(await first.page.locator('.token').count(), 0);
  await moveOn(second.page, { col: 11, row: 11 });
  await isAt(client, 'Kira', { col: 11, row: 11 });

  // Removed: the map goes at once, and nothing of it is sent any more.
  const after: ServerMessage[] = [];
  let isRemoved = false;
  await second.page.close();
  const page = await second.page.context().newPage();
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    const message = JSON.parse(String(payload)) as ServerMessage;
    if (message.t === 'view' && message.view.role === 'player' && message.view.stage === 'guest') isRemoved = true;
    if (isRemoved) after.push(message);
  }));
  await page.goto(`${server.url}/play`);
  await drawn(page);
  await dm.tab('Setup');
  await press(dm.setup, 'Phones');
  await pace();
  await press(dm.sheet, /^Remove Phone \d\d from Kira$/);
  await dm.dialog.getByText(/^Remove Phone \d\d from Kira\? It cannot move Kira until you approve it again\.$/).waitFor();
  await press(dm.dialog, 'Remove');
  await reads(page, 'The DM removed this phone from Kira.');
  await seen(dm.sheet, /^Phone \d\d removed\.$/);
  assert.equal(await page.locator('#game').isVisible(), false);
  assert.equal(await page.locator('.token').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Pick again' }).isDisabled(), true);
  await client.moveToken(client.tokenId('Kira'), { col: 12, row: 13 });
  await stands(table.page, 'Kira', { col: 12, row: 13 });
  assert.doesNotMatch(JSON.stringify(after), /"map"|"tiles"|"tokens"|"turn"/);
  assert.deepEqual([table, dm, first, second].flatMap((x) => x.problems), []);
});

// ---- Only the DM's table

/** Picks a token up at the table with the mouse and puts it down. */
async function clickMove(page: Page, from: Square, to: Square): Promise<void> {
  for (const { col, row } of [from, to]) {
    const { x, y } = sampleSquare(col, row);
    await page.mouse.click(x, y);
  }
}
const noteOf = (page: Page): Locator => page.locator('#screen-note');

test('a phone that opens /table cannot move; Allow gives the mouse to the table, also after a restart', async (t) => {
  const server = await startServer(t, { noTable: true });
  const browser = await startBrowser(t);
  let client = await startDmClient(t, server.url);
  await party(client);
  const dm = await openDm(browser, server.url, LAPTOP);
  const phone = await openPhone(browser, `${server.url}/play#${PHONE_KEY}`);
  await approveOn(dm, phone.page, 'Kira');

  const fake = await phone.page.context().newPage();
  await fake.setViewportSize(HD.viewport);
  await fake.goto(`${server.url}/table`);
  await fake.locator('#board[data-picture="ready"]').waitFor({ state: 'attached' });
  const table = await openTable(browser, server.url, undefined, { ...HD, newTable: true });
  const number = async (page: Page): Promise<string> =>
    /^Screen (\d\d): the mouse is off until the DM allows it\.$/.exec(await noteOf(page).textContent() ?? '')?.[1] ?? assert.fail('No number');
  await noteOf(fake).waitFor();
  await noteOf(table.page).waitFor();
  const [mine, strange] = [await number(table.page), await number(fake)];
  assert.notEqual(mine, strange);

  const start = { col: 12, row: 11 };
  const isRefused = async (page: Page): Promise<void> => {
    const at = onMap(client, 'Tom');
    await clickMove(page, at, { col: at.col + 2, row: at.row });
    await page.locator('#message-bottom').getByText('This screen cannot move tokens.').waitFor();
    assert.deepEqual(onMap(client, 'Tom'), at);
    await page.locator('#message-bottom').getByText('This screen cannot move tokens.').waitFor({ state: 'hidden', timeout: 15_000 });
  };
  await isRefused(fake);
  await isRefused(table.page);

  await press(dm.page.locator('#notice-mouse'), `Allow the mouse of screen ${mine}`);
  await seen(dm.dialog, `Allow screen ${mine}? Check that the screen at your table shows ${mine}.`);
  await press(dm.dialog, 'Allow');
  await noteOf(table.page).waitFor({ state: 'hidden' });
  await dm.page.locator('#notice-mouse').getByRole('button').first().waitFor({ state: 'hidden' });
  await clickMove(table.page, start, { col: 14, row: 11 });
  await isAt(client, 'Tom', { col: 14, row: 11 });
  await isRefused(fake);

  await server.stop();
  await server.start();
  client = await startDmClient(t, server.url);
  await client.waitFor((v) => v.tables.length === 2, 'both screens');
  await table.page.waitForTimeout(500); // the page has its view and may be clicked
  await table.page.locator('#lost').waitFor({ state: 'hidden' });
  await fake.locator('#lost').waitFor({ state: 'hidden' });
  assert.deepEqual(client.view().tables.map((x) => x.mayMove).sort(), [false, true]);
  await clickMove(table.page, { col: 14, row: 11 }, { col: 14, row: 13 });
  await isAt(client, 'Tom', { col: 14, row: 13 });
  await isRefused(fake);
  assert.deepEqual([dm, phone, table].flatMap((x) => x.problems), []);
});

test('a table that got no cookie at first asks again, and can then be allowed', async (t) => {
  const server = await startServer(t, { noTable: true });
  const browser = await startBrowser(t);
  const client = await startDmClient(t, server.url);
  let asked = 0;
  const { page, problems } = await openTable(browser, server.url, async (p) => {
    await p.route('**/api/table', (route) => {
      asked += 1;
      return asked === 1 ? route.fulfill({ status: 500 }) : asked === 2 ? route.abort() : route.continue();
    });
  }, { ...HD, newTable: true });
  await noteOf(page).waitFor();
  const allow = async (): Promise<string> => {
    const answer = await client.send({ name: 'table.allow', tableId: client.view().tables[0]?.id ?? '' });
    return answer.ok ? 'ok' : answer.error;
  };
  assert.equal(await allow(), 'not-allowed');
  await until(async () => await allow() === 'ok', 'a table with a cookie', 20_000);
  await noteOf(page).waitFor({ state: 'hidden' });
  assert.equal(asked, 3);
  assert.equal(client.view().tables.length, 1, 'the old connection is gone');
  assert.deepEqual(problems, []);
});

// ---- Speed

const SIDE = 200;
const CELL = 20;
const PHONES = 24;
const MOVES = 30;
const LIMIT_MS = 250;
const nameOf = (i: number): string => `Player ${i + 1}`;
const MOVER = nameOf(0);
const WATCHER = nameOf(1);
/** The one that moves goes to and fro here, next to the other. */
const ENDS = [{ col: 99, row: 101 }, { col: 102, row: 101 }] as const;
const BESIDE = { col: 100, row: 103 };

async function largeMap(dm: DmClient): Promise<void> {
  const px = SIDE * CELL;
  const noise = { type: 'gaussian', mean: 170, sigma: 20 } as const;
  const picture = await sharp({ create: { width: px, height: px, channels: 3, background: '#aaa', noise } }).jpeg({ quality: 80 }).toBuffer();
  const mapId = await dm.upload(Uint8Array.from(picture), 'Large');
  await dm.must({ name: 'map.grid', mapId, drawLines: true, grid: { x0: 0, y0: 0, cellW: CELL, cellH: CELL, cols: SIDE, rows: SIDE } });
  await dm.areas('reveal');
  for (let i = 0; i < 4; i += 1) {
    await dm.must({
      name: 'token.add', mapId, kind: 'monster', art: 'goblin', text: `Goblin ${i}`, label: `Gob ${i}`,
      size: 'medium', count: 19, near: { col: 60 + i * 20, row: 80 }, hp: null, rules: null, player: null,
    });
  }
  for (const { id } of dm.view().open.tokens) await dm.must({ name: 'token.shown', tokenId: id, shown: true });
  for (let i = 0; i < PHONES; i += 1) {
    await dm.addToken({ text: nameOf(i), at: i === 0 ? ENDS[0] : i === 1 ? BESIDE : { col: 70 + i * 2, row: 115 } });
  }
  await dm.must({ name: 'table.show', mapId });
  assert.equal(dm.view().open.tokens.length, 100);
}

/** The element of a token on any of the pages. */
const tokenOn = (page: Page, name: string): Locator =>
  page.locator(`.token[data-label="${name}"], #token-layer button[aria-label^="${name},"]`);

/** Remembers where the mover is at both ends, from the places of the two tokens on this page. */
async function watch(page: Page): Promise<(end: 0 | 1) => Promise<number>> {
  const middle = async (name: string): Promise<{ x: number; y: number }> => tokenOn(page, name).evaluate((e) => {
    const box = e.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  const [mover, beside] = [await middle(MOVER), await middle(WATCHER)];
  const side = (beside.y - mover.y) / (BESIDE.row - ENDS[0].row);
  const element = await tokenOn(page, MOVER).elementHandle() ?? assert.fail('No token');
  // Date.now: all pages are on this computer.
  return (end) => page.evaluate(([e, x, y]) => new Promise<number>((resolve, reject) => {
    const from = performance.now();
    const frame = (): void => {
      const box = e.getBoundingClientRect();
      if (Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y) < 0.5) resolve(Date.now());
      else if (performance.now() - from > 5000) reject(new Error(`The token never got there: ${box.x + box.width / 2}, ${box.y + box.height / 2}, not ${x}, ${y} at ${location.pathname}`));
      else requestAnimationFrame(frame);
    };
    frame();
  }), [element, mover.x + (ENDS[end].col - ENDS[0].col) * side, mover.y] as const);
}

function report(t: TestContext, what: string, times: number[]): void {
  const sorted = [...times].sort((a, b) => a - b);
  const [median = 0, max = 0] = [sorted[sorted.length >> 1], sorted.at(-1)];
  t.diagnostic(`${what}: ${sorted.length} times, median ${median} ms, max ${max} ms`);
  assert.ok(max < LIMIT_MS, `the slowest move on ${what} took ${max} ms`);
}

test('a move is on the DM page, the table and another phone within 250 ms: 24 phones, 100 tokens, 200 x 200 squares', { timeout: 240_000 }, async (t) => {
  const server = await startServer(t);
  const client = await startDmClient(t, server.url);
  await largeMap(client);
  const browser = await startBrowser(t);
  const table = await openTable(browser, server.url);
  const dm = await openDm(browser, server.url, LAPTOP);
  const join = async (name: string): Promise<Phone> => {
    const phone = await openPhone(browser, `${server.url}/play#${PHONE_KEY}`);
    await tap(phone.page, `Play ${name}`);
    const { phones: { waiting: [request] } } = await client.waitFor((v) => v.phones.waiting.length === 1, 'the request');
    await client.must({ name: 'phone.approve', requestId: request?.id ?? '', replaces: null });
    await drawn(phone.page);
    return phone;
  };
  const mover = await join(MOVER);
  const watcher = await join(WATCHER);
  for (let i = 2; i < PHONES; i += 1) await (await startPhoneClient(t, server.url)).play(client, nameOf(i));
  assert.equal(client.view().phones.playing.filter((p) => p.connected).length, PHONES);
  await mover.page.waitForTimeout(1000); // the last views

  const watched = {
    'the DM page': await watch(dm.page), 'the table': await watch(table.page), 'another phone': await watch(watcher.page),
  };
  const times = new Map<string, number[]>(Object.keys(watched).map((name) => [name, []]));
  await mover.page.evaluate(() => {
    document.getElementById('move-here')?.addEventListener('click', () => Object.assign(window, { pressed: Date.now() }), true);
  });
  const { at } = await grid(mover.page, MOVER);
  for (let i = 0; i < MOVES; i += 1) {
    const end = i % 2 === 0 ? 1 : 0;
    await tap(mover.page, 'Move');
    const { x, y } = at(ENDS[end].col, ENDS[end].row);
    await mover.page.touchscreen.tap(x, y);
    const seenAt = Object.entries(watched).map(async ([name, arrives]) => [name, await arrives(end)] as const);
    await tap(mover.page, 'Move here');
    const all = await Promise.all(seenAt);
    const pressed = await mover.page.evaluate(() => (window as unknown as { pressed: number }).pressed);
    for (const [name, when] of all) times.get(name)?.push(when - pressed);
    await mover.page.getByRole('button', { name: 'Move', exact: true }).waitFor();
    await mover.page.waitForTimeout(150); // a phone may send 5 commands a second
  }
  for (const [name, list] of times) report(t, name, list);
  assert.deepEqual([table, dm, mover, watcher].flatMap((x) => x.problems), []);
});
