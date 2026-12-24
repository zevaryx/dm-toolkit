import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../src/server/app.ts';
import { createAuth } from '../../src/server/auth.ts';
import { createHttp, staticFile } from '../../src/server/http.ts';
import { createSession } from '../../src/server/session.ts';
import { createSockets } from '../../src/server/sockets.ts';
import type { Command } from '../../src/shared/protocol.ts';
import {
  CODE, Client, SCREEN, cookieOf, fakePages, http, join6, openDm, openTable, post, startApp, tempDir, until,
} from './helpers.ts';

const move = (col: number, row: number): Command =>
  ({ name: 'token.move', tokenId: 'token-1', to: { col, row }, input: 'drag' });

// ---- Pages and headers

test('serves only the fixed list, with safe headers', async (t) => {
  const { port } = await startApp(t);
  const page = await http(port, 'GET', '/');
  assert.equal(page.body, 'dm html');
  const csp = String(page.headers['content-security-policy']);
  assert.match(csp, /default-src 'none'; script-src 'self';/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /youtube/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(page.headers['access-control-allow-origin'], undefined);

  const table = await http(port, 'GET', '/table?x=1');
  assert.equal(table.body, 'table html');
  assert.match(String(table.headers['content-security-policy']),
    /script-src 'self' https:\/\/www\.youtube\.com;.*frame-src https:\/\/www\.youtube\.com/);
  const map = await http(port, 'GET', '/maps/sample.png');
  assert.equal(map.headers['content-type'], 'image/png');
  const again = await http(port, 'GET', '/maps/sample.png', { headers: { 'if-none-match': String(map.headers.etag) } });
  assert.equal(again.status, 304);
  assert.equal((await http(port, 'HEAD', '/web/dm.js')).body, '');

  for (const path of ['/web/', '/web/../../package.json', '/web/%2e%2e/build.txt', '/data/devices.json', '//', '/web/build.txt']) {
    assert.equal((await http(port, 'GET', path)).status, 404, path);
  }
  assert.equal((await http(port, 'DELETE', '/')).status, 405);
  assert.equal((await http(port, 'GET', '/api/join')).status, 405);
});

test('missing pages or map stop the start with a clear message', async (t) => {
  const root = await tempDir(t);
  const pages = await fakePages(root);
  const options = { port: 0, host: '127.0.0.1', dataDir: join(root, 'data'), ...pages, log: () => undefined };
  await rm(pages.mapFile);
  await assert.rejects(createApp(options), /The sample map is missing/);
  await rm(join(pages.webDir, 'table.js'));
  await assert.rejects(createApp(options), /The pages are not built\. Start the app with npm start/);
});

// ---- Guard

test('wrong Host and wrong or missing Origin get 403, for requests and upgrades', async (t) => {
  const { port } = await startApp(t);
  assert.equal((await http(port, 'GET', '/', { headers: { host: 'evil.test' } })).status, 403);
  assert.equal((await http(port, 'GET', '/', { headers: { host: `localhost:${port}` } })).status, 200);
  const cookie = await join6(port);
  const here = `127.0.0.1:${port}`;
  const bad = ['http://evil.test', `http://127.0.0.1:${port + 1}`, 'http://127.0.0.1', `https://${here}`, 'null', `http://localhost:${port}`];
  for (const origin of bad) {
    assert.equal((await post(port, '/api/join', { code: CODE, remember: true }, { origin })).status, 403, origin);
    assert.equal(await new Client(port, 'dm', { cookie, origin }).refused(), 403, origin);
  }
  const body = JSON.stringify({ code: CODE, remember: true });
  assert.equal((await http(port, 'POST', '/api/join', { headers: { 'content-type': 'application/json' }, body })).status, 403);
  assert.equal(await new Client(port, 'table', { origin: null }).refused(), 403);
  assert.equal(await new Client(port, 'table', { host: 'evil.test', origin: 'http://evil.test' }).refused(), 403);
});

test('bad WebSocket addresses are refused', async (t) => {
  const { port } = await startApp(t);
  for (const [path, status] of [
    ['/other', 404], ['/ws', 400], ['/ws?role=admin&client=a', 400], ['/ws?role=table', 400],
    ['/ws?role=table&client=a%20b', 400], [`/ws?role=table&client=${'x'.repeat(65)}`, 400],
  ] as const) {
    assert.equal(await new Client(port, 'table', { path }).refused(), status, path);
  }
});

// ---- Joining

test('join, session and sign-out', async (t) => {
  const { port, lines } = await startApp(t);
  const session = async (cookie = ''): Promise<unknown> =>
    JSON.parse((await http(port, 'GET', '/api/session', { headers: cookie ? { cookie } : {} })).body);
  assert.deepEqual(await session(), { signedIn: false, reason: 'none' });
  assert.deepEqual(await session('dmtk=old'), { signedIn: false, reason: 'expired' });

  const wrong = await post(port, '/api/join', { code: '12345', remember: true });
  assert.equal(wrong.status, 401);
  assert.deepEqual(JSON.parse(wrong.body), { error: 'wrong-code' });
  assert.deepEqual(lines, ['Wrong join code from 127.0.0.1.']);

  const joined = await post(port, '/api/join', { code: CODE, remember: true });
  assert.equal(joined.status, 200);
  assert.deepEqual(JSON.parse(joined.body), { ok: true });
  const cookie = cookieOf(joined);
  assert.deepEqual(await session(cookie), { signedIn: true });

  const dm = await openDm(port, cookie);
  const otherDevice = await openDm(port, await join6(port));
  const table = await openTable(port, { cookie });
  const out = await http(port, 'POST', '/api/signout', { headers: { cookie, origin: `http://127.0.0.1:${port}` } });
  assert.equal(out.status, 200);
  assert.match(out.headers['set-cookie']?.[0] ?? '', /^dmtk=; .*Max-Age=0/);
  assert.equal(await dm.closed(), 4401);
  assert.deepEqual(await session(cookie), { signedIn: false, reason: 'expired' });
  assert.deepEqual(await otherDevice.send(move(1, 1)), { ok: true });
  assert.equal(table.closeCode, null);
});

test('the join limit answers 429 with the time to wait', async (t) => {
  const { port } = await startApp(t);
  const statuses: number[] = [];
  // All at once: the check and the count must not interleave.
  const replies = await Promise.all(Array.from({ length: 12 }, () => post(port, '/api/join', { code: '000000', remember: true })));
  for (const reply of replies) statuses.push(reply.status);
  assert.equal(statuses.filter((s) => s === 401).length, 4);
  assert.equal(statuses.filter((s) => s === 429).length, 8);
  const locked = await post(port, '/api/join', { code: CODE, remember: true });
  assert.equal(locked.status, 429);
  const { error, retryAfterSec } = JSON.parse(locked.body);
  assert.equal(error, 'locked');
  assert.ok(retryAfterSec > 55 && retryAfterSec <= 60);
});

test('malformed and oversized bodies are refused', async (t) => {
  const { port } = await startApp(t);
  for (const body of ['', '{', '[]', 'null', '5', '{"code":"918273"}', '{"code":"918273","remember":1}']) {
    assert.equal((await post(port, '/api/join', body)).status, 400, body);
  }
  assert.equal((await post(port, '/api/join', { code: CODE, remember: true, x: 'x'.repeat(1024) })).status, 413);
  assert.equal((await post(port, '/api/join', '{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post(port, '/api/join', { code: CODE, remember: false })).status, 200);
});

// ---- Sockets

test('a DM without a valid cookie is closed with 4401 before any data', async (t) => {
  const { port } = await startApp(t);
  for (const cookie of [undefined, 'dmtk=nonsense', `dmtk=${'A'.repeat(43)}`]) {
    const dm = new Client(port, 'dm', { cookie });
    assert.equal(await dm.closed(), 4401);
    assert.deepEqual(dm.raw, []);
  }
});

test('a move reaches both screens, and the view comes before the result', async (t) => {
  const { port, dataDir, lines } = await startApp(t);
  const table = await openTable(port);
  const dm = await openDm(port, await join6(port));
  assert.deepEqual(lines, ['Table display connected.', 'DM screen connected.']);
  assert.deepEqual(dm.messages[0], { t: 'welcome', role: 'dm', build: 'build-1' });
  assert.equal(dm.messages[1]?.t, 'view');
  assert.equal(dm.dm.joinCode, CODE);
  assert.equal(dm.dm.tableUrl, `http://127.0.0.1:${port}/table`);
  assert.deepEqual(dm.dm.table, SCREEN);

  const { rev } = dm.dm;
  assert.deepEqual(await dm.send(move(3, 4)), { ok: true });
  const resultAt = dm.messages.findIndex((m) => m.t === 'result');
  const viewAt = dm.messages.findIndex((m) => m.t === 'view' && m.view.tokens[0]?.col === 3);
  assert.ok(viewAt !== -1 && viewAt < resultAt);
  assert.equal(dm.dm.rev, rev + 1);
  await until(() => table.table.tokens[0]?.col === 3 && table.table.tokens[0].row === 4, 'the table');
  assert.deepEqual(await dm.send(move(40, 0)), { ok: false, error: 'off-map' });

  await until(() => readFile(join(dataDir, 'state.json')).then(() => true, () => false), 'the save');
});

test('the table is refused DM commands and never sees DM facts', async (t) => {
  const { port } = await startApp(t);
  const table = await openTable(port);
  const dm = await openDm(port, await join6(port));
  await dm.send(move(5, 5));
  for (const cmd of [move(1, 1), { name: 'fit.open' }, { name: 'fit.save' }, { name: 'test.stop' }]) {
    assert.deepEqual(await table.send(cmd), { ok: false, error: 'not-allowed' }, cmd.name);
  }
  await dm.send({ name: 'fit.open' });
  await dm.send({ name: 'fit.cancel' });
  await until(() => table.table.rev === dm.dm.rev, 'the same rev');
  const all = table.raw.join('\n');
  assert.ok(!/918273|joinCode|tableUrl|lastTest|otherDmCount|tableCount/.test(all), all);
});

test('malformed, oversized, binary and unknown messages close only that connection', async (t) => {
  const { port, lines } = await startApp(t);
  const dm = await openDm(port, await join6(port));
  const cmd = (body: string): string => `{"t":"cmd","id":1,"cmd":${body}}`;
  for (const [data, code] of [
    ['', 4400], ['{', 4400], ['null', 4400], [cmd('{"name":"constructor"}'), 4400],
    [cmd('{"name":"__proto__"}'), 4400], [cmd('{"name":"test.running","x":1}').slice(1), 4400],
    [Buffer.from(cmd('{"name":"test.running"}')), 4400], ['x'.repeat(4097), 1009],
    ['['.repeat(4000), 4400],
  ] as const) {
    const guest = new Client(port, 'table');
    await guest.ready();
    guest.ws.send(data);
    assert.equal(await guest.closed(), code, String(data).slice(0, 60));
  }
  assert.deepEqual(await dm.send(move(2, 2)), { ok: true });
  assert.ok(lines.every((line) => !line.includes('could not')), lines.join('\n'));
});

test('more than 60 messages or pings a second close the connection', async (t) => {
  const { port } = await startApp(t);
  const chatty = await openTable(port);
  for (let i = 0; i < 70; i += 1) chatty.ws.send('{"t":"cmd","id":1,"cmd":{"name":"test.running"}}');
  assert.equal(await chatty.closed(), 4400);
  const pinging = await openTable(port);
  for (let i = 0; i < 70; i += 1) pinging.ws.ping();
  assert.equal(await pinging.closed(), 4400);
});

test('broken frames and half-finished connections do not stop the server', async (t) => {
  const { port } = await startApp(t);
  const upgrade = `GET /ws?role=table&client=raw HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
    `Origin: http://127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
    'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';
  const garbage = [
    upgrade.replace('raw', 'raw1') + '\xff\xff\xff\xff\xff\xff',
    upgrade.replace(/Sec-WebSocket-Key.*\r\n\r\n/, '\r\n'),
    upgrade.replace('websocket', 'h2c'),
    upgrade.slice(0, 60),
    'POST /api/join HTTP/1.1\r\nHost: localhost\r\nContent-Length: 50\r\n\r\n{',
    `POST /api/join HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Length: 50\r\n\r\n{`,
    'GET http://[ HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'CONNECT x:1 HTTP/1.1\r\nHost: localhost\r\n\r\n',
    '\x00\x01\x02',
  ];
  for (const bytes of garbage) {
    for (const reset of [true, false]) {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => undefined);
      await once(socket, 'connect');
      socket.write(Buffer.from(bytes, 'latin1'));
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (reset) socket.resetAndDestroy();
      else socket.destroy();
    }
  }
  assert.equal((await http(port, 'GET', '/')).status, 200);
});

test('connection limits: 4 tables per address, 16 tables, 16 DMs, counted apart', async (t) => {
  const { port } = await startApp(t);
  const cookie = await join6(port);
  const tables: Client[] = [];
  for (let a = 1; a <= 4; a += 1) {
    for (let i = 0; i < 4; i += 1) {
      const table = new Client(port, 'table', { from: `127.0.0.${a}` });
      await table.ready();
      tables.push(table);
    }
    assert.equal(await new Client(port, 'table', { from: `127.0.0.${a}` }).refused(), 503);
  }
  assert.equal(await new Client(port, 'table', { from: '127.0.0.9' }).refused(), 503);
  // Unsigned DM sockets use no slot.
  for (let i = 0; i < 20; i += 1) assert.equal(await new Client(port, 'dm').closed(), 4401);
  const dms: Client[] = [];
  for (let i = 0; i < 16; i += 1) dms.push(await openDm(port, cookie));
  assert.equal(await new Client(port, 'dm', { cookie }).refused(), 503);
  assert.equal(dms[15]?.dm.tableCount, 16);
  assert.equal(dms[15]?.dm.otherDmCount, 15);
  tables[0]?.ws.close();
  await until(() => dms[0]?.dm.tableCount === 15, 'a free slot');
  await new Client(port, 'table', { from: '127.0.0.1' }).ready();
});

test('a reconnect with the same id replaces the old socket at once', async (t) => {
  const { port, lines } = await startApp(t);
  const cookie = await join6(port);
  const dm = await openDm(port, cookie, { client: 'laptop' });
  const table = await openTable(port, { client: 'pi' });
  const back = await openTable(port, { client: 'pi' });
  assert.equal(await table.closed(), 4409);
  await until(() => dm.dm.tableCount === 1, 'one table');
  assert.equal(lines.filter((line) => line.startsWith('Table')).length, 1);

  // Another device that learns a DM's id cannot push it out.
  const other = await openDm(port, await join6(port), { client: 'laptop' });
  assert.equal(dm.closeCode, null);
  await openDm(port, cookie, { client: 'laptop' });
  assert.equal(await dm.closed(), 4409);
  assert.equal(other.closeCode, null);
  assert.equal(back.closeCode, null);
});

test('a video test is refused while the table browser is signed in as DM', async (t) => {
  const { port } = await startApp(t);
  const cookie = await join6(port);
  const dm = await openDm(port, cookie);
  const table = await openTable(port, { cookie });
  const start = { name: 'test.start', url: 'https://youtu.be/M7lc1UVf-VE' };
  assert.deepEqual(await dm.send(start), { ok: false, error: 'table-signed-in' });
  table.ws.close();
  await until(() => dm.dm.tableCount === 0, 'no table');
  const clean = await openTable(port);
  assert.deepEqual(await dm.send(start), { ok: true });
  assert.deepEqual(await clean.send({ name: 'test.running' }), { ok: true });
  clean.ws.terminate();
  await until(() => dm.dm.lastTest?.reasons[0] === 'table-disconnected', 'the end of the test');
});

test('beats arrive, and a client that stops answering is dropped', { timeout: 20_000 }, async (t) => {
  const { port } = await startApp(t);
  const dm = await openDm(port, await join6(port));
  const table = await openTable(port);
  await until(() => dm.messages.some((m) => m.t === 'beat'), 'a beat');
  table.ws.pause(); // no pongs any more
  const started = Date.now();
  while (dm.dm.tableCount === 1 && Date.now() - started < 12_000) await new Promise((r) => setTimeout(r, 50));
  assert.equal(dm.dm.tableCount, 0);
  assert.ok(Date.now() - started > 4000);
  assert.equal(dm.closeCode, null);
  table.ws.terminate();
});

// ---- Storage and restart

test('position, fit and remembered devices survive a restart; the code changes', async (t) => {
  const first = await startApp(t);
  const cookie = await join6(first.port);
  const forgetful = await join6(first.port, false);
  const dm = await openDm(first.port, cookie);
  await openTable(first.port);
  for (const cmd of [
    { name: 'fit.open' }, { name: 'fit.size', widthIn: 40, heightIn: 20 },
    { name: 'fit.step', step: 3 }, { name: 'fit.save' }, move(7, 8), // the move is still waiting to be saved
  ]) assert.deepEqual(await dm.send(cmd), { ok: true }, cmd.name);
  await first.close();
  assert.equal(await dm.closed(), 1001);

  const second = await startApp(t, { port: first.port, joinCode: undefined }, first.dir);
  assert.match(second.joinCode, /^[0-9]{6}$/);
  const back = await openDm(second.port, cookie);
  assert.deepEqual(back.dm.tokens, [{ id: 'token-1', name: 'Token', col: 7, row: 8 }]);
  assert.equal(back.dm.fitState, 'done');
  const table = await openTable(second.port);
  assert.equal(table.table.fit?.widthIn, 40);
  assert.equal(await new Client(second.port, 'dm', { cookie: forgetful }).closed(), 4401);
});

test('a saved position outside the map falls back to the start', async (t) => {
  const { dir, close, dataDir } = await startApp(t);
  await close();
  await writeFile(join(dataDir, 'state.json'),
    '{"version":1,"tokens":[{"id":"token-1","col":400,"row":1},{"id":"x","col":1,"row":1}],"fit":null,"lastTest":null}');
  const { port } = await startApp(t, {}, dir);
  const table = await openTable(port);
  assert.deepEqual(table.table.tokens, [{ id: 'token-1', name: 'Token', col: 19, row: 10 }]);
});

test('when the disk fails, the draft stays, moves still work, and saving can be tried again', async (t) => {
  const { port, dataDir, lines, close } = await startApp(t);
  const dm = await openDm(port, await join6(port));
  await openTable(port);
  await dm.send({ name: 'fit.open' });
  await dm.send({ name: 'fit.size', widthIn: 44, heightIn: 24 });
  await dm.send({ name: 'fit.step', step: 3 });
  await rename(dataDir, `${dataDir}-away`);
  assert.deepEqual(await dm.send({ name: 'fit.save' }), { ok: false, error: 'save-failed' });
  assert.ok(dm.dm.activity.kind === 'fit' && dm.dm.activity.draft.step === 3);
  assert.deepEqual(await dm.send(move(9, 9)), { ok: true });
  assert.ok(lines.some((line) => line.startsWith('Could not save ')));
  await rename(`${dataDir}-away`, dataDir);
  assert.deepEqual(await dm.send({ name: 'fit.save' }), { ok: true });
  await close();
  const saved = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
  assert.equal(saved.fit.widthIn, 44);
  assert.deepEqual(saved.tokens, [{ id: 'token-1', col: 9, row: 9 }]);
});

// ---- HTTPS

test('with HTTPS, each listener keeps its own cookie and credential', async (t) => {
  const dir = await tempDir(t);
  const [cert, key] = [join(dir, 'c.pem'), join(dir, 'k.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const tls = { cert: await readFile(cert), key: await readFile(key), port: 0 };
  await assert.rejects(startApp(t, { tls: { ...tls, key: Buffer.from('nonsense') } }), /certificate and key cannot be used/);

  const { port, tlsPort, dataDir } = await startApp(t, { tls }, dir);
  assert.ok(tlsPort);
  const https = async (method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; cookie: string; body: string }> => {
    const req = httpsRequest({ host: '127.0.0.1', port: tlsPort, method, path, headers, ca: tls.cert, servername: 'localhost', agent: false });
    req.end(body);
    const [res] = await once(req, 'response');
    let text = '';
    for await (const chunk of res) text += chunk;
    return { status: res.statusCode, cookie: res.headers['set-cookie']?.[0] ?? '', body: text };
  };
  const json = { 'content-type': 'application/json' };
  const body = JSON.stringify({ code: CODE, remember: true });
  assert.equal((await https('POST', '/api/join', { ...json, origin: `http://127.0.0.1:${tlsPort}` }, body)).status, 403);
  const joined = await https('POST', '/api/join', { ...json, origin: `https://127.0.0.1:${tlsPort}` }, body);
  assert.equal(joined.status, 200);
  assert.match(joined.cookie, /^__Host-dmtk=.*; Secure/);
  const cookie = joined.cookie.split(';')[0] ?? '';
  assert.deepEqual(JSON.parse((await https('GET', '/api/session', { cookie })).body), { signedIn: true });

  // The same secret does not work on plain HTTP, under either name.
  for (const reused of [cookie, cookie.replace('__Host-', '')]) {
    assert.equal(await new Client(port, 'dm', { cookie: reused }).closed(), 4401);
  }
  // The DM's own computer may still use plain HTTP.
  await openDm(port, await join6(port));
  const { devices } = JSON.parse(await readFile(join(dataDir, 'devices.json'), 'utf8'));
  assert.deepEqual(devices.map((d: { secure: boolean }) => d.secure).sort(), [false, true]);
});

test('with HTTPS, plain HTTP serves no DM functions to other computers', async (t) => {
  // Every connection here is made to look as if it came from a phone.
  const auth = createAuth(CODE, null);
  const joined = auth.join({ address: 'x', own: true, code: CODE, remember: true, secure: false });
  assert.ok(joined.ok);
  const cookie = joined.cookie.split(';')[0] ?? '';
  const log = (): void => undefined;
  const session = createSession({
    state: { rev: 0, map: { id: 'm', url: '', widthPx: 1, heightPx: 1, cols: 1, rows: 1 }, tokens: [], fit: null, lastTest: null },
    joinCode: CODE, tableUrl: () => '', saveSoon: log, saveNow: () => Promise.resolve(),
  });
  const sockets = createSockets({ session, auth, build: 'b', tlsOn: true, log });
  const handler = createHttp({
    files: new Map([['/', staticFile('text/html', Buffer.from('dm'))], ['/table', staticFile('text/html', Buffer.from('table'))]]),
    auth, saveDevices: () => Promise.resolve(), closeDevice: log, tlsPort: () => 3443, log,
  });
  const fromPhone = (req: IncomingMessage): IncomingMessage => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: '192.168.1.31' });
    return req;
  };
  const server = createServer((req, res) => handler.handle(fromPhone(req), res, false));
  server.on('upgrade', (req, socket, head) => sockets.upgrade(fromPhone(req), socket, head, false));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const { port } = address;
  t.after(() => {
    sockets.close();
    server.close();
    server.closeAllConnections();
  });

  const page = await http(port, 'GET', '/');
  assert.equal(page.status, 307);
  assert.equal(page.headers.location, 'https://127.0.0.1:3443/');
  assert.equal((await http(port, 'GET', '/table')).body, 'table');
  assert.equal((await post(port, '/api/join', { code: CODE, remember: true })).status, 403);
  assert.deepEqual(JSON.parse((await http(port, 'GET', '/api/session', { headers: { cookie } })).body),
    { signedIn: false, reason: 'none' });
  const dm = new Client(port, 'dm', { cookie });
  assert.equal(await dm.closed(), 4401);
  assert.deepEqual(dm.raw, []);
  const table = new Client(port, 'table');
  await table.ready();
  table.ws.close();
  await table.closed();
});
