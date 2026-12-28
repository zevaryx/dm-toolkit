/**
 * Phones in the DM page, against a stand-in for the server's part: it puts phones, table screens and
 * the code into the views of the real server, and answers their commands.
 *
 * SHOTS=/some/dir also takes pictures to look at by eye.
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator, Page, WebSocketRoute } from 'playwright';
import { CODE_ID } from '../../src/shared/protocol.ts';
import type {
  ClientMessage, Command, DmHandouts, DmPhones, DmView, ErrorCode, PlayingPhone, Result, ServerMessage, TableScreen,
  WaitingPhone,
} from '../../src/shared/protocol.ts';
import { encodeQr } from '../../src/shared/qr.ts';
import { checkLayout, focused, LAPTOP, NARROW, PHONE, press, tab } from './dm-info-fake.ts';
import { joinAsDm, openPage, sleep, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

const SIZES = [['laptop', LAPTOP], ['phone', PHONE]] as const;
const SHOT = { laptop: LAPTOP, phone: { ...PHONE, deviceScaleFactor: 2 } };
const code = (address = 0, addresses = 1) =>
  ({ qr: encodeQr(`http://192.168.1.2${address}:3000/play#K7QF2M9A`), address, addresses });

interface Fake {
  phones: DmPhones;
  tables: TableScreen[];
  up: DmHandouts['up'];
  readonly commands: Command[];
  patch: ((view: DmView) => void) | null;
  view(): DmView;
  push(): void;
  failNext(error: ErrorCode): void;
  /** The next phone command is applied, but its result waits for `release`. */
  holdNext(): void;
  release(): void;
  down(): void;
}

interface Rig {
  page: Page; fake: Fake; problems: string[];
  sheet: Locator; header: Locator; bar: Locator; dialog: Locator;
  ids: { kira: string; tom: string };
  ask(name: 'Kira' | 'Tom', number: number, more?: Partial<WaitingPhone>): WaitingPhone;
  playing(name: 'Kira' | 'Tom', number: number, connected?: boolean): PlayingPhone;
}

async function setUp(t: TestContext, options: typeof LAPTOP | typeof PHONE): Promise<Rig> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await startDmClient(t, server.url);
  await dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await dm.addToken({ text: 'Tom', at: { col: 12, row: 10 }, art: 'wizard' });
  const ids = { kira: dm.tokenId('Kira'), tom: dm.tokenId('Tom') };

  let latest: Extract<ServerMessage, { t: 'view' }> | null = null;
  let toPage: ((message: ServerMessage) => void) | null = null;
  let shown: DmView | null = null;
  let failure: ErrorCode | null = null;
  let isHeld = false;
  let isDown = false;
  const held: (() => void)[] = [];
  const open: (() => void)[] = [];

  const fake: Fake = {
    phones: { waiting: [], playing: [], offered: ['Kira', 'Tom'], leftOut: false, code: code() },
    tables: [], up: null, commands: [], patch: null,
    view: () => shown ?? assert.fail('No view'),
    push() {
      if (!latest) return;
      const message = structuredClone(latest);
      if (message.view.role !== 'dm') return;
      message.view.phones = structuredClone(fake.phones);
      message.view.tables = structuredClone(fake.tables);
      message.view.handouts.up = fake.up;
      fake.patch?.(message.view);
      shown = message.view;
      toPage?.(message);
    },
    failNext: (error) => void (failure = error),
    holdNext: () => void (isHeld = true),
    release() {
      isHeld = false;
      for (const run of held.splice(0)) run();
    },
    down() {
      isDown = true;
      for (const cut of open.splice(0)) cut();
    },
  };

  function run(cmd: Command): Result | null {
    const { phones } = fake;
    switch (cmd.name) {
      case 'phone.approve': {
        const request = phones.waiting.find((w) => w.id === cmd.requestId);
        if (!request) return { ok: false, error: 'answered' };
        phones.waiting = phones.waiting.filter((w) => w.tokenId !== request.tokenId);
        phones.playing = [...phones.playing.filter((p) => p.tokenId !== request.tokenId), {
          id: `phone-${request.number}`, tokenId: request.tokenId, name: request.name, art: request.art,
          number: request.number, device: request.device, connected: true,
        }];
        return { ok: true };
      }
      case 'phone.refuse':
        phones.waiting = phones.waiting.filter((w) => w.id !== cmd.requestId);
        return { ok: true };
      case 'phone.remove':
        phones.playing = phones.playing.filter((p) => p.id !== cmd.phoneId);
        return { ok: true };
      case 'phone.address':
        phones.code = code(cmd.index, phones.code?.addresses);
        return { ok: true };
      case 'phone.newCode':
        phones.code = { ...code(5), address: 0, addresses: 1 };
        return { ok: true };
      case 'table.allow':
        fake.tables = fake.tables.map((s) => ({ ...s, mayMove: s.id === cmd.tableId }));
        return { ok: true };
      case 'handout.code':
        fake.up = { id: CODE_ID, name: '', state: 'shown' };
        return { ok: true };
      case 'handout.hide':
        fake.up = null;
        return { ok: true };
      default: return null;
    }
  }

  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    await p.routeWebSocket(/\/ws\?/, (socket: WebSocketRoute) => {
      if (isDown) return void socket.close();
      const toServer = socket.connectToServer();
      open.push(() => {
        void socket.close();
        void toServer.close();
      });
      toPage = (message) => socket.send(JSON.stringify(message));
      toServer.onMessage((data) => {
        const message = JSON.parse(String(data)) as ServerMessage;
        if (message.t !== 'view') return socket.send(data);
        latest = message;
        fake.push();
      });
      socket.onMessage((data) => {
        const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
        const error = /^(phone|table\.allow|handout\.(code|hide))/.test(cmd.name) ? failure : null;
        const result: Result | null = error ? { ok: false, error } : run(cmd);
        if (!result) return toServer.send(data);
        if (error) failure = null;
        fake.commands.push(cmd);
        if (result.ok) fake.push();
        const answer = (): void => toPage?.({ t: 'result', id, result });
        if (isHeld) held.push(answer);
        else answer();
      });
    });
  });
  await joinAsDm(page);

  let requests = 0;
  const art = (name: string): string => (name === 'Kira' ? 'fighter' : 'wizard');
  const tokenId = (name: 'Kira' | 'Tom'): string => (name === 'Kira' ? ids.kira : ids.tom);
  return {
    page, fake, problems, ids,
    sheet: page.locator('.sheet'), header: page.locator('header'), bar: page.locator('#handout-bar'),
    dialog: page.locator('#confirm'),
    ask(name, number, more) {
      const request: WaitingPhone = {
        id: `request-${(requests += 1)}`, tokenId: tokenId(name), name, art: art(name), number, device: 'iPhone',
        current: null, ...more,
      };
      fake.phones.waiting.push(request);
      fake.push();
      return request;
    },
    playing(name, number, connected = true) {
      const phone: PlayingPhone = {
        id: `phone-${number}`, tokenId: tokenId(name), name, art: art(name), number, device: 'Android', connected,
      };
      fake.phones.playing.push(phone);
      fake.push();
      return phone;
    },
  };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS'];
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

const seen = (inside: Locator, text: string | RegExp): Promise<void> =>
  inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
const liveText = (page: Page, text: string): Promise<number> => until(async () =>
  (await page.locator('#live, .ph [aria-live]').allTextContents()).some((t) => t.trim() === text), `said "${text}"`);
/** Past the time in which a press after an answer is ignored. */
const pastGuard = (): Promise<void> => sleep(650);
const group = (inside: Locator, name: string): Locator => inside.getByRole('group', { name, exact: true });
const openPhones = async (d: Rig): Promise<void> => {
  await tab(d.page, 'Setup');
  await press(d.page.locator('#setup'), 'Phones');
  await d.sheet.getByRole('heading', { name: 'Phones', exact: true }).waitFor();
};
const count = (d: Rig, name: Command['name']): number => d.fake.commands.filter((c) => c.name === name).length;

for (const [size, options] of SIZES) {
  test(`${size}: requests are announced and answered, and the focus moves on`, async (t) => {
    const d = await setUp(t, SHOT[size]);
    const asking = d.page.locator('#phones-asking');
    assert.equal(await asking.isVisible(), false);
    const height = async (): Promise<number | undefined> => (await d.header.boundingBox())?.height;
    const before = await height();
    d.ask('Kira', 47);
    await asking.getByRole('button', { name: '1 asking: phones waiting to join' }).waitFor();
    assert.equal((await asking.textContent())?.trim(), '1 asking');
    assert.equal(await height(), before, 'the map stays where it is');
    await liveText(d.page, 'Phone 47 asks to play Kira.');
    assert.equal(await d.page.locator('.sheet').isVisible(), false, 'nothing opens by itself');
    d.ask('Kira', 31, { device: null });
    d.ask('Tom', 22, { device: 'Computer' });
    await seen(asking, '3 asking');
    await shot(d.page, `${size}-header`);

    await asking.getByRole('button').click();
    assert.equal(await focused(d.sheet.getByRole('heading', { name: 'Phones', exact: true })), true);
    const rows = d.sheet.locator('.ph-section').first().getByRole('listitem');
    assert.deepEqual(await rows.locator('.pn-name').allTextContents(), ['Kira', 'Kira', 'Tom']);
    await seen(rows.nth(0), 'Phone 47, iPhone');
    await seen(rows.nth(1), 'Phone 31');
    await seen(rows.nth(0), 'Phone 31 also asks for Kira.');
    await seen(rows.nth(1), 'Phone 47 also asks for Kira.');
    await seen(d.sheet, 'No phones yet. Show the code and ask the players to scan it.');
    await seen(d.sheet, 'Phones can pick: Kira, Tom.');
    assert.ok((await d.sheet.getByRole('button', { name: 'Approve Phone 47 as Kira' }).boundingBox())!.height >= 56);
    await checkLayout(d.page, d.sheet);
    await shot(d.page, `${size}-waiting`);

    // The press is answered by a view before its result; a press at once after must answer no other row.
    await pastGuard();
    await d.sheet.getByRole('button', { name: 'Refuse Phone 47' }).click();
    await seen(d.sheet, 'Phone 47 refused.');
    await until(() => focused(group(d.sheet, 'Kira Phone 31')), 'the focus on the next row');
    await d.sheet.getByRole('button', { name: 'Approve Phone 31 as Kira' }).click({ force: true });
    assert.equal(count(d, 'phone.approve'), 0);
    await pastGuard();
    await d.sheet.getByRole('button', { name: 'Approve Phone 31 as Kira' }).click();
    await seen(d.sheet, 'Phone 31 now plays Kira.');
    await until(() => focused(group(d.sheet, 'Tom Phone 22, Computer')), 'the focus on Tom');
    await seen(d.sheet, 'Kira · Phone 31');
    await seen(d.sheet, 'Connected');
    await shot(d.page, `${size}-answered`);
    await pastGuard();
    await d.sheet.getByRole('button', { name: 'Refuse Phone 22' }).click();
    await until(() => focused(d.sheet.getByRole('heading', { name: 'Phones', exact: true })), 'the focus on the heading');
    assert.equal(await asking.isVisible(), false);
    assert.equal(await d.sheet.getByRole('heading', { name: 'Waiting' }).isVisible(), false);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: a character on a phone is moved, and a phone is removed`, async (t) => {
    const d = await setUp(t, options);
    d.playing('Kira', 12, false);
    const request = d.ask('Kira', 47, { current: { id: 'phone-12', number: 12 } });
    await openPhones(d);
    await seen(d.sheet, 'Kira is on Phone 12 now.');
    await seen(d.sheet, 'Asleep or away');
    await shot(d.page, `${size}-move-here`);
    await pastGuard();
    await d.sheet.getByRole('button', { name: 'Move here: Approve Phone 47 as Kira' }).click();
    await seen(d.sheet, 'Phone 47 now plays Kira.');
    assert.deepEqual(d.fake.commands.at(-1), { name: 'phone.approve', requestId: request.id, replaces: 'phone-12' });

    await pastGuard();
    await press(d.sheet, 'Remove Phone 47 from Kira');
    await seen(d.dialog, 'Remove Phone 47 from Kira? It cannot move Kira until you approve it again.');
    assert.equal(await focused(d.dialog.getByRole('button', { name: 'Keep' })), true);
    await press(d.dialog, 'Keep');
    assert.equal(count(d, 'phone.remove'), 0);
    await press(d.sheet, 'Remove Phone 47 from Kira');
    await press(d.dialog, 'Remove');
    await seen(d.sheet, 'Phone 47 removed.');
    await seen(d.sheet, 'No phones yet. Show the code and ask the players to scan it.');
    assert.equal(await focused(d.sheet.getByRole('heading', { name: 'Phones', exact: true })), true);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: the code is shown and taken down, and the bar says so`, async (t) => {
    const d = await setUp(t, SHOT[size]);
    d.fake.phones.code = code(0, 2);
    d.playing('Tom', 63);
    await openPhones(d);
    const picture = d.sheet.getByRole('img', { name: 'Code for phones to join' });
    const box = (await picture.boundingBox())!;
    assert.ok(box.width >= 220 && box.width === box.height, `${box.width}`);
    await seen(d.sheet, 'Scan with the phone\'s camera. The phone must be on the same Wi-Fi.');
    await seen(d.sheet, 'Address 1 of 2.');
    await checkLayout(d.page, d.sheet);
    await press(d.sheet, 'Show at table');
    await seen(d.bar, 'At the table: the code for phones. It covers the map.');
    await d.sheet.getByRole('button', { name: 'Take down', exact: true }).waitFor();
    await checkLayout(d.page, d.bar);
    await picture.scrollIntoViewIfNeeded();
    await shot(d.page, `${size}-code-up`);
    d.fake.up = { id: CODE_ID, name: '', state: 'waiting' };
    d.fake.push();
    await seen(d.bar, 'The code will show when the table connects.');
    await sleep(600);
    // On a phone the screen covers the bar.
    if (size === 'phone') await press(d.sheet, 'Close');
    await press(d.bar, 'Take down: the code for phones');
    await d.bar.waitFor({ state: 'hidden' });
    if (size === 'phone') await openPhones(d);
    await d.sheet.getByRole('button', { name: 'Show at table' }).waitFor();

    const before = await picture.locator('path').getAttribute('d');
    await press(d.sheet, 'Try another address');
    await seen(d.sheet, 'Address 2 of 2.');
    assert.deepEqual(d.fake.commands.at(-1), { name: 'phone.address', index: 1 });
    assert.notEqual(await picture.locator('path').getAttribute('d'), before);
    await press(d.sheet, 'New code');
    await seen(d.dialog, 'Make a new code? The old one stops working. Phones you approved keep playing.');
    assert.equal(await focused(d.dialog.getByRole('button', { name: 'Keep' })), true);
    await press(d.dialog, 'Keep');
    assert.equal(count(d, 'phone.newCode'), 0);
    await press(d.sheet, 'New code');
    await press(d.dialog, 'New code');
    await until(() => count(d, 'phone.newCode') === 1, 'a new code');
    await d.sheet.getByText('Address 2 of 2.').waitFor({ state: 'hidden' });
    await d.sheet.getByRole('button', { name: 'New code' }).scrollIntoViewIfNeeded();
    await shot(d.page, `${size}-code`);

    const show = d.sheet.getByRole('button', { name: 'Show at table' });
    d.fake.patch = (view) => void (view.activity = { kind: 'test', phase: 'running', endsInMs: 60_000, withVideo: false, fps: null });
    d.fake.push();
    // The load test takes the page to Setup when it starts.
    await press(d.page.locator('#setup'), 'Phones');
    await seen(d.sheet, 'Not available during the load test.');
    assert.equal(await show.getAttribute('aria-disabled'), 'true');
    d.fake.patch = null;
    d.fake.phones.code = null;
    d.fake.push();
    await seen(d.sheet, 'No Wi-Fi or network found. Phones cannot join. Connect to Wi-Fi, then start the app again.');
    assert.equal(await picture.isVisible(), false);
    await shot(d.page, `${size}-no-network`);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: the table whose mouse may move is allowed from the banner or Setup`, async (t) => {
    const d = await setUp(t, SHOT[size]);
    d.fake.tables = [{ id: 'a', number: 47, mayMove: false }, { id: 'b', number: 12, mayMove: false }, { id: 'c', number: 88, mayMove: false }];
    d.fake.push();
    const banners = d.page.locator('#notice-mouse');
    await seen(banners, 'Screen 47 is new. Its mouse cannot move tokens yet.');
    await seen(banners, 'Screen 12 is new. Its mouse cannot move tokens yet.');
    assert.equal(await banners.getByRole('button').count(), 2, 'the first two only');
    await checkLayout(d.page, banners);
    await shot(d.page, `${size}-banner`);
    await press(banners, 'Allow the mouse of screen 47');
    await seen(d.dialog, 'Allow screen 47? Check that the screen at your table shows 47.');
    assert.equal(await focused(d.dialog.getByRole('button', { name: 'Not now' })), true);
    await press(d.dialog, 'Not now');
    assert.equal(count(d, 'table.allow'), 0);
    await press(banners, 'Allow the mouse of screen 47');
    await press(d.dialog, 'Allow');
    await banners.waitFor({ state: 'hidden' });
    assert.deepEqual(d.fake.commands.at(-1), { name: 'table.allow', tableId: 'a' });
    await until(() => focused(d.page.locator('#map-focus')), 'the focus on the map');

    await tab(d.page, 'Setup');
    const setup = d.page.locator('#setup');
    await seen(setup, 'Screen 47: mouse can move tokens');
    await seen(setup, 'Screen 12: mouse is off');
    await seen(setup, 'Screen 88: mouse is off');
    await seen(setup, '0 playing');
    await shot(d.page, `${size}-setup`);
    await press(setup, 'Allow the mouse of screen 12');
    await press(d.dialog, 'Allow');
    await seen(setup, 'Screen 12: mouse can move tokens');
    await seen(setup, 'Screen 47: mouse is off');
    d.fake.failNext('stale');
    await press(setup, 'Allow the mouse of screen 88');
    await press(d.dialog, 'Allow');
    await seen(d.page.locator('#message'), 'Screen 88 is gone.');
    d.fake.failNext('not-allowed');
    await press(setup, 'Allow the mouse of screen 88');
    await press(d.dialog, 'Allow');
    await seen(d.page.locator('#message'), 'Screen 88 has no cookie. Reload that page, and allow cookies there.');
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: the Tokens tab shows who is on a phone`, async (t) => {
    const d = await setUp(t, SHOT[size]);
    d.playing('Kira', 47);
    await tab(d.page, 'Tokens');
    const tokens = d.page.locator('#tokens');
    await tokens.getByRole('button', { name: /^Kira,.*on a phone/ }).waitFor();
    assert.equal(await tokens.getByRole('button', { name: /^Tom,.*on a phone/ }).count(), 0);
    assert.equal(await tokens.getByRole('img', { name: 'on a phone' }).count(), 1);
    await shot(d.page, `${size}-tokens`);
    await tokens.getByRole('button', { name: /^Kira,/ }).click();
    await seen(tokens, 'When off, phones cannot pick this character.');
    const row = tokens.getByRole('button', { name: /^Phone / });
    assert.equal((await row.textContent())?.trim(), 'Phone Phone 47, connected');
    d.fake.phones.playing[0]!.connected = false;
    d.fake.push();
    await seen(row, 'Phone 47, asleep or away');
    await shot(d.page, `${size}-details`);
    await press(tokens, 'Delete');
    await seen(d.dialog, 'Delete Kira from every map? Its phone stops playing.');
    await press(d.dialog, 'Keep');
    await sleep(400);
    await row.click();
    await d.sheet.getByRole('heading', { name: 'Phones', exact: true }).waitFor();
    await press(d.sheet, 'Close');
    await tokens.getByRole('button', { name: 'Tokens' }).click();
    await tokens.getByRole('button', { name: /^Tom,/ }).click();
    await seen(row, 'None');
    await press(tokens, 'Delete');
    await seen(d.dialog, 'Delete Tom from every map?');
    await press(d.dialog, 'Keep');
    assert.deepEqual(d.problems, []);
  });
}

test('what comes of an answer that did not count', async (t) => {
  const d = await setUp(t, PHONE);
  d.ask('Kira', 47);
  await openPhones(d);
  const approve = d.sheet.getByRole('button', { name: 'Approve Phone 47 as Kira' });
  for (const [error, words] of [
    ['answered', 'This was already answered.'], ['cancelled', 'Phone 47 stopped asking.'],
    ['stale', 'Kira changed meanwhile. Look again.'], ['limit', '24 phones are approved. Remove one first.'],
    ['save-failed', 'Changes cannot be saved. Free some disk space on the computer running the app, then try again.'],
    ['late', 'Not sent. Try again.'],
  ] as const) {
    await pastGuard();
    d.fake.failNext(error);
    await approve.click();
    await seen(d.sheet, words);
  }
  // While one answer is on its way, no other is sent.
  d.ask('Tom', 22);
  await d.sheet.getByRole('button', { name: 'Refuse Phone 22' }).waitFor();
  await pastGuard();
  d.fake.holdNext();
  await d.sheet.getByRole('button', { name: 'Refuse Phone 22' }).click();
  await approve.click({ force: true });
  assert.equal(count(d, 'phone.approve'), 6);
  // Closed meanwhile: the words go to the top of the page.
  await press(d.sheet, 'Close');
  d.fake.release();
  await seen(d.page.locator('#message'), 'Phone 22 refused.');
  assert.deepEqual(d.problems, []);
});

for (const [size, options] of SIZES) {
  test(`${size}: a phone that keeps changing its choice cannot hold up the answers to others`, async (t) => {
    const d = await setUp(t, options);
    d.playing('Tom', 63);
    d.ask('Tom', 22);
    d.ask('Kira', 47);
    await openPhones(d);
    await pastGuard();
    // Again at the end of the list, with another request each time.
    const pest = setInterval(() => {
      d.fake.phones.waiting = d.fake.phones.waiting.filter((w) => w.number !== 47);
      d.ask(Math.random() < 0.5 ? 'Kira' : 'Tom', 47);
    }, 200);
    t.after(() => clearInterval(pest));
    await sleep(1000);
    await d.sheet.getByRole('button', { name: 'Refuse Phone 22' }).click({ force: true });
    await seen(d.sheet, 'Phone 22 refused.');
    assert.equal(count(d, 'phone.refuse'), 1);
    await d.sheet.getByRole('button', { name: 'Remove Phone 63 from Tom' }).click({ force: true });
    await press(d.dialog, 'Remove');
    await seen(d.sheet, 'Phone 63 removed.');
    assert.equal(count(d, 'phone.remove'), 1);
    // The row that is new again and again takes no press that was meant for another.
    await d.sheet.getByRole('button', { name: /^Refuse Phone 47/ }).click({ force: true });
    assert.equal(count(d, 'phone.refuse'), 1);
    assert.deepEqual(d.problems, []);
  });
}

test('a removal that cannot be sent after the question says so', async (t) => {
  const d = await setUp(t, PHONE);
  d.playing('Tom', 63);
  d.ask('Kira', 47);
  await openPhones(d);
  await pastGuard();
  d.fake.holdNext();
  await d.sheet.getByRole('button', { name: 'Refuse Phone 47' }).click();
  await press(d.sheet, 'Remove Phone 63 from Tom');
  await press(d.dialog, 'Remove');
  await seen(d.sheet, 'Not sent. Try again.');
  assert.equal(count(d, 'phone.remove'), 0);
  d.fake.release();
  assert.deepEqual(d.problems, []);
});

test('a request that is answered elsewhere leaves the focus on the next row', async (t) => {
  const d = await setUp(t, LAPTOP);
  d.ask('Kira', 47);
  d.ask('Tom', 22);
  await openPhones(d);
  await d.sheet.getByRole('button', { name: 'Refuse Phone 47' }).focus();
  d.fake.phones.waiting.shift();
  d.fake.push();
  await until(() => focused(group(d.sheet, 'Tom Phone 22, iPhone')), 'the focus on Tom');
  // Enter on a row answers nothing.
  await d.page.keyboard.press('Enter');
  assert.deepEqual(d.fake.commands, []);
  d.fake.phones.waiting = [];
  d.fake.push();
  await until(() => focused(d.sheet.getByRole('heading', { name: 'Phones', exact: true })), 'the focus on the heading');
  assert.deepEqual(d.problems, []);
});

test('some players are not offered yet, and the switch locks moves', async (t) => {
  const d = await setUp(t, LAPTOP);
  d.fake.phones.offered = ['Kira'];
  await openPhones(d);
  await seen(d.sheet, 'Phones can pick: Kira.');
  const leftOut = d.sheet.getByText('A new character is offered once players can see it on the map.');
  assert.equal(await leftOut.isVisible(), false);
  d.fake.phones.leftOut = true;
  d.fake.push();
  await leftOut.waitFor();
  d.fake.phones.offered = [];
  d.fake.push();
  await seen(d.sheet, 'No character can be picked yet. Open the table page and reveal a character once.');
  assert.equal(await leftOut.isVisible(), false);
  const moves = d.sheet.getByRole('button', { name: 'Players can move their tokens' });
  assert.equal(await moves.getAttribute('aria-pressed'), 'true');
  await moves.click();
  await until(async () => await moves.getAttribute('aria-pressed') === 'false', 'moves off');
  assert.deepEqual(d.problems, []);
});

test('offline, every button of the screen is off and nothing is queued', async (t) => {
  const d = await setUp(t, SHOT.phone);
  d.ask('Kira', 47);
  d.playing('Tom', 22);
  await openPhones(d);
  d.fake.down();
  await seen(d.sheet, 'Not connected. Trying again.');
  const off = await d.sheet.locator('.ph button').evaluateAll((all) => all
    .filter((b) => b.getClientRects().length > 0 && !(b as HTMLButtonElement).disabled
      && b.getAttribute('aria-disabled') !== 'true').map((b) => b.textContent));
  assert.deepEqual(off, []);
  await d.sheet.getByRole('button', { name: 'Approve Phone 47 as Kira' }).click({ force: true });
  assert.deepEqual(d.fake.commands, []);
  await shot(d.page, 'phone-offline');
  assert.deepEqual(d.problems, []);
});

test('320 px: the header button and the screen fit, and the button gives way to the grid steps', async (t) => {
  const d = await setUp(t, NARROW);
  d.ask('Kira', 47, { current: { id: 'phone-12', number: 12 } });
  d.playing('Kira', 12);
  d.fake.tables = [{ id: 'a', number: 47, mayMove: false }];
  d.fake.push();
  const asking = d.page.locator('#phones-asking');
  await asking.waitFor();
  assert.equal(await d.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(d.page, 'narrow-map');
  await asking.getByRole('button').click();
  await d.sheet.getByRole('button', { name: 'New code' }).waitFor();
  await checkLayout(d.page, d.sheet);
  assert.equal(await d.sheet.locator('.sheet-body').evaluate((e) => e.scrollWidth <= e.clientWidth), true);
  await shot(d.page, 'narrow-phones');
  await d.sheet.getByRole('button', { name: 'New code' }).scrollIntoViewIfNeeded();
  await shot(d.page, 'narrow-code');
  await press(d.sheet, 'Close');

  await d.page.evaluate(() => document.getElementById('app')?.setAttribute('data-grid', ''));
  assert.equal(await asking.isVisible(), false);
  await d.page.evaluate(() => document.getElementById('app')?.removeAttribute('data-grid'));
  d.fake.patch = (view) => void (view.activity = { kind: 'fit' } as DmView['activity']);
  d.fake.push();
  await asking.waitFor({ state: 'hidden' });

  d.fake.patch = null;
  d.fake.push();
  await d.page.setViewportSize({ width: 667, height: 375 });
  await asking.waitFor();
  const box = (await asking.boundingBox())!;
  const tools = (await d.page.locator('#tools').boundingBox())!;
  assert.ok(box.x + box.width <= tools.x, `${box.x + box.width} over ${tools.x}`);
  await shot(d.page, 'landscape');
});
