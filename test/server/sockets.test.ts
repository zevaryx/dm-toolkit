import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createAuth } from '../../src/server/auth.ts';
import { createSession } from '../../src/server/session.ts';
import { createSockets } from '../../src/server/sockets.ts';
import { TIMING } from '../../src/shared/protocol.ts';
import { CODE, Client, SCREEN, until } from './helpers.ts';

const PHONE = '192.168.1.31';
const OWN = '127.0.0.1';

interface Rig {
  port: number; cookie: string;
  /** Where the next connections seem to come from. */
  from: string;
  /** Moves the server's clock forward. */
  skip(ms: number): void;
}

async function rig(t: TestContext): Promise<Rig> {
  const auth = createAuth(CODE, null);
  const joined = auth.join({ address: 'x', own: true, code: CODE, remember: true, secure: false });
  assert.ok(joined.ok);
  const session = createSession({
    state: {
      rev: 0, map: { id: 'm', url: '', widthPx: 1, heightPx: 1, cols: 9, rows: 9 },
      tokens: [{ id: 'a', name: 'Token', col: 1, row: 1 }], fit: null, lastTest: null,
    },
    joinCode: CODE, tableUrl: () => '', saveSoon: () => undefined, saveNow: () => Promise.resolve(),
  });
  const sockets = createSockets({ session, auth, build: 'b', tlsOn: false, log: () => undefined });
  const server = createServer();
  let skipped = 0;
  const realNow = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => realNow() + skipped);
  const r: Rig = {
    port: 0, cookie: joined.cookie.split(';')[0] ?? '', from: PHONE,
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
  t.after(() => {
    sockets.close();
    session.close();
    server.close();
    server.closeAllConnections();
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
  await new Promise((resolve) => setTimeout(resolve, 100));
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
  await new Promise((resolve) => setTimeout(resolve, 100));
  const most = Math.ceil((Date.now() - started) / 50);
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
  const move = { name: 'token.move', tokenId: 'a', to: { col: 5, row: 5 }, input: 'drag' };
  assert.deepEqual(await dm.send(move), { ok: true });
  const resultAt = dm.messages.findIndex((m) => m.t === 'result');
  const view = dm.messages.slice(0, resultAt).findLast((m) => m.t === 'view');
  assert.ok(view?.t === 'view' && view.view.role === 'dm');
  assert.equal(view.view.tokens[0]?.col, 5);
  assert.equal(view.view.tableCount, 1);
  await until(() => table.table.tokens[0]?.col === 5, 'the table');
});
