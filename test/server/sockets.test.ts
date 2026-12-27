import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { createAuth } from '../../src/server/auth.ts';
import type { Db } from '../../src/server/db.ts';
import { createSession } from '../../src/server/session.ts';
import type { Session } from '../../src/server/session.ts';
import { createSetup } from '../../src/server/setup.ts';
import { createSockets, serverNow } from '../../src/server/sockets.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import type { Sockets } from '../../src/server/sockets.ts';
import { TIMING } from '../../src/shared/protocol.ts';
import { createTiles } from '../../src/server/tiles.ts';
import { firstCampaign } from './campaign-rig.ts';
import { fakeImages } from './fake-images.ts';
import { CODE, Client, SCREEN, tempDir, until } from './helpers.ts';

const PHONE = '192.168.1.31';
const OWN = '127.0.0.1';

interface Rig {
  port: number; cookie: string; session: Session; db: Db; sockets: Sockets;
  /** Where the next connections seem to come from. */
  from: string;
  /** Moves the server's clock forward. */
  skip(ms: number): void;
}

async function rig(t: TestContext): Promise<Rig> {
  const auth = createAuth(CODE, null);
  const joined = auth.join({ address: 'x', own: true, code: CODE, remember: true, secure: false });
  assert.ok(joined.ok);
  const dataDir = join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir, { col: 1, row: 1 });
  const images = fakeImages(dataDir);
  const session = createSession({
    db, images, soundFiles: createSoundFiles(dataDir, dataDir), checkVideo: async () => 'ok', now: serverNow,
    tiles: createTiles(images), joinCode: CODE, tableUrl: () => '', starterFile: (id) => id,
    log: () => undefined, onStorageLost: () => undefined,
    setup: createSetup({
      state: { fit: null, lastTest: null }, saveSoon: () => undefined, saveNow: () => Promise.resolve(),
    }),
  });
  const sockets = createSockets({ session, auth, build: 'b', tlsOn: false, log: () => undefined });
  const server = createServer();
  let skipped = 0;
  const realNow = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => realNow() + skipped);
  const r: Rig = {
    session, db, sockets, port: 0, cookie: joined.cookie.split(';')[0] ?? '', from: PHONE,
    skip: (ms) => { skipped += ms; },
  };
  server.on('upgrade', (req, socket, head) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: r.from });
    sockets.upgrade(req, socket, head, false);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  r.port = address.port;
  t.after(async () => {
    sockets.close();
    await session.close();
    server.close();
    server.closeAllConnections();
    db.close();
  });
  return r;
}

/** Without a cookie a DM socket is accepted and then closed, so it takes no place. */
const accepted = async (r: Rig): Promise<void> =>
  assert.equal(await new Client(r.port, 'dm').closed(), 4401);

test('an address may open 20 WebSockets in 10 s, then gets 429 for a while', async (t) => {
  const r = await rig(t);
  for (let i = 0; i < 30; i += 1) {
    // Another website open on the phone does not use up its allowance.
    assert.equal(await new Client(r.port, 'dm', { origin: 'http://evil.test' }).refused(), 403);
  }
  for (let i = 0; i < 20; i += 1) await accepted(r);
  assert.equal(await new Client(r.port, 'dm').refused(), 429);
  assert.equal(await new Client(r.port, 'table').refused(), 429);
  r.from = '192.168.1.32';
  await accepted(r);
  r.from = OWN;
  for (let i = 0; i < 30; i += 1) await accepted(r);

  r.from = PHONE;
  r.skip(5_000);
  assert.equal(await new Client(r.port, 'dm').refused(), 429);
  r.skip(5_000); // refused tries did not extend the wait
  await accepted(r);
});

test('two screens behind one address can keep reconnecting at full speed', async (t) => {
  const r = await rig(t);
  const waits: number[] = [...TIMING.retryMs];
  const last = waits.at(-1) ?? 0;
  for (let i = 0; i < 25; i += 1) {
    await accepted(r);
    await accepted(r);
    r.skip((waits[i] ?? last) * 0.8); // the shortest wait the page can choose
  }
});

test('joins, leaves and table status are grouped; a new screen gets its view at once', async (t) => {
  const r = await rig(t);
  r.from = OWN;
  const dm = new Client(r.port, 'dm', { cookie: r.cookie });
  await dm.ready();
  const views = (): number => dm.messages.filter((m) => m.t === 'view').length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const before = views();
  const started = Date.now();
  for (let i = 0; i < 40; i += 1) {
    const table = new Client(r.port, 'table');
    await table.ready();
    assert.deepEqual(table.messages.slice(0, 2).map((m) => m.t), ['welcome', 'view']);
    await table.send({ name: 'table.status', status: SCREEN });
    table.ws.close();
    await table.closed();
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  const most = Math.ceil((Date.now() - started) / 250);
  assert.ok(views() - before >= 1 && views() - before <= most, `${views() - before} views, at most ${most}`);
  assert.ok(most < 80, 'the changes came faster than the views');
  assert.equal(dm.dm.tableCount, 0);
});

test('a command is answered with a view that contains the changes still waiting', async (t) => {
  const r = await rig(t);
  r.from = OWN;
  const dm = new Client(r.port, 'dm', { cookie: r.cookie });
  await dm.ready();
  const table = new Client(r.port, 'table');
  await table.ready();
  const { id: tokenId } = dm.dm.open.tokens[0] ?? { id: '' };
  const move = { name: 'token.move', mapId: dm.dm.open.id, tokenId, to: { col: 5, row: 5 }, input: 'drag' };
  assert.deepEqual(await dm.send(move), { ok: true });
  const resultAt = dm.messages.findIndex((m) => m.t === 'result');
  const view = dm.messages.slice(0, resultAt).findLast((m) => m.t === 'view');
  assert.ok(view?.t === 'view' && view.view.role === 'dm');
  assert.equal(view.view.open.tokens[0]?.col, 5);
  assert.equal(view.view.tableCount, 1);
  await until(() => table.table.tokens[0]?.col === 5, 'the table');
});

/** A DM and a table on this computer, past the first grouped views. */
async function bothScreens(r: Rig): Promise<{ dm: Client; table: Client; move(col: number): { name: string } }> {
  r.from = OWN;
  const dm = new Client(r.port, 'dm', { cookie: r.cookie });
  await dm.ready();
  const table = new Client(r.port, 'table');
  await table.ready();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { id: tokenId } = dm.dm.open.tokens[0] ?? { id: '' };
  const { id: mapId } = dm.dm.open;
  return {
    dm, table,
    move: (col) => ({ name: 'token.move', mapId, tokenId, to: { col, row: 5 }, input: 'drag' }),
  };
}

test('a table gets no message for what it cannot see, nor for grouped changes', async (t) => {
  const r = await rig(t);
  const { dm, table, move } = await bothScreens(r);
  const { id: tokenId } = dm.dm.open.tokens[0] ?? { id: '' };
  assert.deepEqual(await dm.send({ name: 'token.shown', tokenId, shown: false }), { ok: true });
  await until(() => table.table.tokens.length === 0, 'the token to go');
  const views = (): number => table.messages.filter((m) => m.t === 'view').length;
  const before = views();
  const { rev } = table.table;
  for (let i = 0; i < 5; i += 1) assert.deepEqual(await dm.send(move(i)), { ok: true });
  assert.deepEqual(await dm.send({ name: 'map.rename', mapId: dm.dm.open.id, text: 'Private' }), { ok: true });
  const other = new Client(r.port, 'dm', { cookie: r.cookie });
  await other.ready();
  const secondTable = new Client(r.port, 'table');
  await secondTable.ready();
  await secondTable.send({ name: 'table.status', status: SCREEN });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(views(), before);
  assert.equal(secondTable.table.rev, rev, 'the number tells nothing about hidden changes');
});

test('table moves are limited to 5 a second per address and 10 in total', async (t) => {
  const r = await rig(t);
  const { dm } = await bothScreens(r);
  const phones: Client[] = [];
  for (const address of ['192.168.1.41', '192.168.1.42', '192.168.1.43']) {
    r.from = address;
    const phone = new Client(r.port, 'table');
    await phone.ready();
    phones.push(phone);
  }
  const burst = async (phone: Client | undefined): Promise<number> => {
    assert.ok(phone);
    const { id: tokenId } = phone.table.tokens[0] ?? { id: '' };
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      phone.send({ name: 'token.move', tokenId, to: { col: 10 + i, row: 3 }, input: 'drag' })));
    const refused = results.filter((result) => !result.ok);
    assert.ok(refused.every((result) => !result.ok && result.error === 'busy'));
    return results.length - refused.length;
  };
  assert.equal(await burst(phones[0]), 5);
  assert.equal(await burst(phones[1]), 5);
  assert.equal(await burst(phones[2]), 0);
  assert.equal(dm.dm.open.tokens[0]?.col, 14);
  r.skip(1000);
  assert.equal(await burst(phones[2]), 5);
});

test('a DM may send the squares of the largest map; a table stays at 4 KB', async (t) => {
  const r = await rig(t);
  const { dm, table } = await bothScreens(r);
  const gridId = dm.dm.open.play?.gridId ?? '';
  const squares = 'A'.repeat(6668);
  assert.deepEqual(await dm.send({ name: 'areas.set', gridId, action: 'hide', squares }), { ok: false, error: 'stale' });
  table.ws.send(JSON.stringify({ t: 'cmd', id: 1, cmd: { name: 'areas.set', gridId, action: 'hide', squares } }));
  assert.equal(await table.closed(), 1009);
  dm.ws.send('x'.repeat(16 * 1024 + 1));
  assert.equal(await dm.closed(), 1009);
});

test('a slow DM gets the newest view once, and each result after the view with its change', async (t) => {
  const r = await rig(t);
  const { dm, move } = await bothScreens(r);
  const first = dm.messages.length;
  // Holds back everything the server sends, as a slow network would.
  const held: (() => void)[] = [];
  const real = WebSocket.prototype.send;
  let slow = true;
  t.mock.method(WebSocket.prototype, 'send', function (this: WebSocket, data: string, sent?: () => void) {
    if (slow && !data.startsWith('{"t":"cmd"')) held.push(() => Reflect.apply(real, this, [data, sent]));
    else Reflect.apply(real, this, [data, sent]);
  });
  const results = Promise.all(Array.from({ length: 20 }, (_, i) => dm.send(move(i))));
  await new Promise((resolve) => setTimeout(resolve, 100));
  slow = false;
  for (const sendNow of held.splice(0)) sendNow();
  assert.ok((await results).every((result) => result.ok));
  const got = dm.messages.slice(first).filter((m) => m.t !== 'beat');
  const views = got.filter((m) => m.t === 'view').length;
  assert.equal(views, 2, 'the first, and the newest of the other 19');
  let col = -1;
  let answered = 0;
  for (const m of got) {
    if (m.t === 'view' && m.view.role === 'dm') col = m.view.open.tokens[0]?.col ?? -1;
    if (m.t === 'result') assert.ok(col >= answered++, `result ${answered} came too early`);
  }
  assert.equal(dm.dm.open.tokens[0]?.col, 19);
});

test('a client that sends but never reads is dropped once 120 results wait', { timeout: 60_000 }, async (t) => {
  const r = await rig(t);
  const { dm, move } = await bothScreens(r);
  // Long lists, so that a few views fill what the network holds.
  const picture = { pictureId: 'A'.repeat(22), widthPx: 100, heightPx: 100 };
  for (let i = 1; i < 100; i += 1) r.session.addMap(picture, `${i} `.padEnd(60, 'x'));
  let left = false;
  const { dmLeft } = r.session;
  r.session.dmLeft = (id) => {
    left = true;
    dmLeft(id);
  };
  let answered = 0;
  const { handle } = r.session;
  r.session.handle = (actor, cmd) => {
    answered += 1;
    return handle(actor, cmd);
  };
  dm.ws.pause(); // stops reading from the TCP socket
  // One by one, so that each has a view of its own.
  for (let i = 0; i < 2000 && !left; i += 1) {
    if (i % 50 === 0) r.skip(1000); // more than a second's messages
    dm.ws.send(JSON.stringify({ t: 'cmd', id: i, cmd: move(i % 40) }));
    await until(() => answered > i || left, 'the command');
  }
  assert.ok(left && answered > 120, `${answered} commands, and the connection is still kept`);
});

test('no new WebSocket is accepted once the app is closing', async (t) => {
  const r = await rig(t);
  r.from = OWN;
  r.sockets.close();
  assert.equal(await new Client(r.port, 'table').refused(), 503);
  assert.equal(await new Client(r.port, 'dm', { cookie: r.cookie }).refused(), 503);
});
