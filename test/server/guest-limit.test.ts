/** Strangers who open requests on the public door and never finish them. */
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { PASSWORD, PUBLIC_HOST, PUBLIC_URL, STRANGER, keyIn, publicClient, sessionOf, startPublic, throughProxy } from './access-rig.ts';
import { cookieOf, http, until } from './helpers.ts';
import type { TestApp } from './helpers.ts';

interface Stalled { socket: Socket; got(): string }

/** Sends the headers and never the body they promise. */
function stall(t: TestContext, port: number, from: string, o: { line?: string; origin?: string; host?: string } = {}): Stalled {
  const { line = 'POST /api/join', origin = PUBLIC_URL, host = PUBLIC_HOST } = o;
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  let got = '';
  socket.on('data', (data) => (got += String(data)));
  socket.on('error', () => undefined);
  socket.write(`${line} HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nX-Forwarded-For: ${from}\r\n` +
    'Content-Type: application/json\r\nContent-Length: 500\r\n\r\n');
  return { socket, got: () => got };
}
const many = (count: number, make: (i: number) => Stalled): Stalled[] => Array.from({ length: count }, (_, i) => make(i));
const openOnes = (all: Stalled[]): Stalled[] => all.filter(({ socket }) => !socket.closed);

async function ready(t: TestContext): Promise<TestApp & { publicPort: number; cookie: string }> {
  const app = await startPublic(t);
  const reply = await throughProxy(app.publicPort, '198.51.100.200')('POST', '/api/setup', {
    body: { key: keyIn(app.setupUrl()), next: PASSWORD },
  });
  assert.equal(reply.status, 200);
  return { ...app, cookie: cookieOf(reply) };
}

test('200 stalled sign-ins of one stranger: ten are kept, for 3 s, and the DM gets in', async (t) => {
  const app = await ready(t);
  const started = performance.now();
  const all = many(200, () => stall(t, app.publicPort, STRANGER));
  await until(() => openOnes(all).length === 10, 'the others to be closed');
  assert.ok(performance.now() - started < 2000);
  assert.ok(all.filter((one) => one.socket.closed).every((one) => /^HTTP\/1\.1 503 [^]*"busy"/.test(one.got())));

  const dm = throughProxy(app.publicPort, '198.51.100.200');
  assert.equal((await sessionOf(dm, app.cookie)).signedIn, true);
  assert.equal((await dm('GET', '/api/sounds', { cookie: app.cookie })).status, 200);
  await publicClient(app.publicPort, 'dm', app.cookie).ready();
  // Someone else can still sign in. The stranger cannot even see the page.
  assert.equal((await throughProxy(app.publicPort, '198.51.100.7')('POST', '/api/join', { body: { password: PASSWORD, remember: true } })).status, 200);
  const busy = await throughProxy(app.publicPort)('POST', '/api/join', { body: { password: PASSWORD, remember: true } });
  assert.deepEqual([busy.status, busy.body, busy.headers['retry-after']], [503, '{"error":"busy"}', '1']);

  await until(() => openOnes(all).length === 0, 'the last ten to be cut off');
  const took = performance.now() - started;
  assert.ok(took > 2500 && took < 5000, String(took));
  assert.equal((await throughProxy(app.publicPort)('GET', '/')).status, 200, 'the places are free again');
});

test('many strangers take at most half of the connections', async (t) => {
  const app = await ready(t);
  const all = many(190, (i) => stall(t, app.publicPort, `203.0.113.${Math.floor(i / 10)}`));
  await until(() => openOnes(all).length === 100, 'the others to be closed');
  assert.equal((await throughProxy(app.publicPort, '198.51.100.7')('GET', '/')).status, 503, 'what remains: nobody new can sign in');
  const dm = throughProxy(app.publicPort, '203.0.113.1');
  assert.equal((await dm('GET', '/', { cookie: app.cookie })).status, 200, 'even from the same address');
  await publicClient(app.publicPort, 'dm', app.cookie).ready();
});

test('refused and finished requests with a missing body hold no connection either', async (t) => {
  const app = await ready(t);
  for (const o of [{ origin: 'https://evil.test' }, { line: 'POST /api/maps' }, { line: 'POST /table' }, { line: 'GET /' }, { host: 'evil.test' }]) {
    const all = many(60, () => stall(t, app.publicPort, STRANGER, o));
    await until(() => openOnes(all).length === 0, `all to be closed: ${JSON.stringify(o)}`);
    assert.equal((await throughProxy(app.publicPort)('GET', '/')).status, 200);
  }
  const player = app.publicPort + 1;
  const all = many(200, () => stall(t, player, STRANGER, { line: 'GET /player', host: `${PUBLIC_HOST}:444` }));
  await until(() => openOnes(all).length === 0, 'the port of the player');
  const reply = await http(player, 'GET', '/player', { headers: { host: `${PUBLIC_HOST}:444`, 'x-forwarded-for': STRANGER } });
  assert.equal(reply.status, 200);
});

test('ordinary requests are never counted twice, on one connection or many', async (t) => {
  const app = await ready(t);
  const outside = throughProxy(app.publicPort);
  for (let i = 0; i < 30; i += 1) assert.equal((await outside('GET', '/web/dm.js')).status, 200);
  const socket = connect(app.publicPort, '127.0.0.1');
  t.after(() => socket.destroy());
  let got = '';
  socket.on('data', (data) => (got += String(data)));
  for (let i = 1; i <= 30; i += 1) {
    socket.write(`GET /web/dm.css HTTP/1.1\r\nHost: ${PUBLIC_HOST}\r\nX-Forwarded-For: ${STRANGER}\r\n\r\n`);
    await until(() => got.split('dm css').length === i + 1, `answer ${i}`);
  }
  assert.doesNotMatch(got, / 503 /);
});
