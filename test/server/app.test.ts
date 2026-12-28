import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createApp } from '../../src/server/app.ts';
import type { AppOptions } from '../../src/server/app.ts';
import { createAuth } from '../../src/server/auth.ts';
import { createHttp, staticFile } from '../../src/server/http.ts';
import type { HttpOptions } from '../../src/server/http.ts';
import { createPlayRoutes } from '../../src/server/play-http.ts';
import { createSockets } from '../../src/server/sockets.ts';
import type { Command } from '../../src/shared/protocol.ts';
import { campaignRig, ok } from './campaign-rig.ts';
import { fakeImages } from './fake-images.ts';
import {
  CODE, Client, PHONE_KEY, SCREEN, cookieOf, fakePages, http, join6, openDm, openPhone, openTable, post, startApp, tempDir, until,
} from './helpers.ts';
import type { TestApp } from './helpers.ts';

/** Phase 1 left one token, which becomes a player. */
const OLD_STATE = '{"version":1,"tokens":[{"id":"token-1","col":19,"row":10}],"fit":null,"lastTest":null}';

async function appWithToken(t: TestContext, state = OLD_STATE, extra: Partial<AppOptions> = {}): Promise<TestApp> {
  const dir = await tempDir(t);
  await mkdir(join(dir, 'data'));
  await writeFile(join(dir, 'data', 'state.json'), state);
  return startApp(t, extra, dir);
}
/** Moves the only token on the open map. */
const move = (dm: Client, col: number, row: number): Command => ({
  name: 'token.move', mapId: dm.dm.open.id, tokenId: dm.dm.open.tokens[0]?.id ?? 'none', to: { col, row }, input: 'drag',
});
const place = (view: { tokens: { label: string; col: number; row: number }[] }): unknown[] =>
  view.tokens.map((x) => [x.label, x.col, x.row]);

// ---- Pages and headers

test('serves only the fixed list, with safe headers', async (t) => {
  const { port } = await startApp(t);
  const page = await http(port, 'GET', '/');
  assert.equal(page.body, 'dm html');
  const csp = String(page.headers['content-security-policy']);
  assert.match(csp, /default-src 'none'; script-src 'self';/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /media-src 'self' blob:;/);
  assert.ok(csp.includes(`frame-src http://127.0.0.1:${port + 1};`), csp);
  assert.doesNotMatch(csp, /youtube/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(page.headers['access-control-allow-origin'], undefined);

  const table = await http(port, 'GET', '/table?x=1');
  assert.equal(table.body, 'table html');
  assert.equal(table.headers['content-security-policy'], csp, 'YouTube runs in neither page');
  const phone = await http(port, 'GET', '/play');
  assert.deepEqual([phone.body, phone.headers['content-security-policy']], ['phone html', csp]);
  for (const type of ['js', 'css']) assert.equal((await http(port, 'GET', `/web/phone.${type}`)).body, `phone ${type}`);
  const script = await http(port, 'GET', '/web/dm.js');
  const again = await http(port, 'GET', '/web/dm.js', { headers: { 'if-none-match': String(script.headers.etag) } });
  assert.equal(again.status, 304);
  assert.equal((await http(port, 'HEAD', '/web/dm.js')).body, '');

  for (const path of ['/maps/sample.png', '/web/', '/web/../../package.json', '/web/%2e%2e/build.txt', '/data/devices.json', '//', '/web/build.txt']) {
    assert.equal((await http(port, 'GET', path)).status, 404, path);
  }
  assert.equal((await http(port, 'DELETE', '/')).status, 405);
  assert.equal((await http(port, 'GET', '/api/join')).status, 405);
});

test('missing pages or starter files stop the start with a clear message', async (t) => {
  const root = await tempDir(t);
  const pages = await fakePages(root);
  const options = { port: 0, host: '127.0.0.1', dataDir: join(root, 'data'), ...pages, log: () => undefined };
  await rm(join(pages.assetsDir, 'maps', 'sample.png'));
  await assert.rejects(createApp({ ...options, images: fakeImages(options.dataDir) }), /The sample map is missing/);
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

test('a phone is told to join before any data', async (t) => {
  const { port } = await startApp(t);
  const phone = new Client(port, 'player', { cookie: await join6(port) });
  assert.equal(await phone.closed(), 4401);
  assert.deepEqual(phone.messages, []);
});

// ---- Joining

test('join, session and sign-out', async (t) => {
  const { port, lines } = await appWithToken(t);
  const session = async (cookie = ''): Promise<unknown> =>
    JSON.parse((await http(port, 'GET', '/api/session', { headers: cookie ? { cookie } : {} })).body);
  const out = { signedIn: false, way: 'code', isPublic: false, publicUrl: null };
  const home = { dm: `http://127.0.0.1:${port}`, table: `http://127.0.0.1:${port}/table` };
  const signedIn = {
    signedIn: true, welcome: false, hasPassword: false, publicUrl: null, isPublic: false, version: 'unknown', install: 'source', home,
  };
  assert.deepEqual(await session(), { ...out, reason: 'none' });
  assert.deepEqual(await session('dmtk=old'), { ...out, reason: 'expired' });

  const wrong = await post(port, '/api/join', { code: '12345', remember: true });
  assert.equal(wrong.status, 401);
  assert.deepEqual(JSON.parse(wrong.body), { error: 'wrong-code' });
  assert.deepEqual(lines, ['Wrong join code from 127.0.0.1.']);

  const joined = await post(port, '/api/join', { code: CODE, remember: true });
  assert.equal(joined.status, 200);
  assert.deepEqual(JSON.parse(joined.body), { ok: true });
  const cookie = cookieOf(joined);
  assert.deepEqual(await session(cookie), signedIn);

  const dm = await openDm(port, cookie);
  const otherDevice = await openDm(port, await join6(port));
  const table = await openTable(port, { cookie });
  const bye = await http(port, 'POST', '/api/signout', { headers: { cookie, origin: `http://127.0.0.1:${port}` } });
  assert.equal(bye.status, 200);
  assert.match(bye.headers['set-cookie']?.[0] ?? '', /^dmtk=; .*Max-Age=0/);
  assert.equal(await dm.closed(), 4401);
  assert.deepEqual(await session(cookie), { ...out, reason: 'expired' });
  assert.deepEqual(await otherDevice.send(move(otherDevice, 1, 1)), { ok: true });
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
  const { port, lines } = await appWithToken(t);
  const table = await openTable(port);
  const dm = await openDm(port, await join6(port));
  assert.deepEqual(lines, ['Table display connected.', 'DM screen connected.']);
  assert.deepEqual(dm.messages[0], { t: 'welcome', role: 'dm', build: 'build-1', screen: null });
  assert.equal(dm.messages[1]?.t, 'view');
  assert.equal(dm.dm.joinCode, CODE);
  assert.equal(dm.dm.tableUrl, `http://127.0.0.1:${port}/table`);
  assert.deepEqual(dm.dm.table, SCREEN);

  await until(() => dm.dm.table?.screen, 'the table status');
  const { rev } = dm.dm;
  assert.deepEqual(await dm.send(move(dm, 3, 4)), { ok: true });
  const resultAt = dm.messages.findIndex((m) => m.t === 'result');
  const viewAt = dm.messages.findIndex((m) => m.t === 'view' && m.view.role === 'dm' && m.view.open.tokens[0]?.col === 3);
  assert.ok(viewAt !== -1 && viewAt < resultAt);
  assert.equal(dm.dm.rev, rev + 1);
  await until(() => table.table.tokens[0]?.col === 3 && table.table.tokens[0].row === 4, 'the table');
  assert.deepEqual(await dm.send(move(dm, 40, 0)), { ok: false, error: 'off-map' });
});

test('the table is refused DM commands and never sees DM facts', async (t) => {
  const { port } = await appWithToken(t);
  const table = await openTable(port);
  const dm = await openDm(port, await join6(port));
  await dm.send(move(dm, 5, 5));
  assert.deepEqual(await table.send(move(dm, 1, 1)), { ok: false, error: 'cannot-move' });
  const [token] = table.table.tokens;
  const own = { name: 'token.move', tokenId: token?.id, to: { col: 6, row: 5 }, input: 'drag' };
  assert.deepEqual(await table.send(own), { ok: true });
  await until(() => dm.dm.open.tokens[0]?.col === 6, 'the DM page');
  for (const cmd of [{ name: 'map.starter', starterId: 'cave' }, { name: 'fit.open' }, { name: 'fit.save' }, { name: 'test.stop' }]) {
    assert.deepEqual(await table.send(cmd), { ok: false, error: 'not-allowed' }, cmd.name);
  }
  await dm.send({ name: 'fit.open' });
  await dm.send({ name: 'fit.cancel' });
  await until(() => table.table.activity.kind === 'play' && table.messages.some((m) => m.t === 'view' && m.view.role === 'table' && m.view.activity.kind === 'fit'), 'the end of fit');
  const all = table.raw.join('\n');
  assert.ok(!/918273|joinCode|tableUrl|lastTest|otherDmCount|tableCount/.test(all), all);
});

test('malformed, oversized, binary and unknown messages close only that connection', async (t) => {
  const { port, lines } = await appWithToken(t);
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
  assert.deepEqual(await dm.send(move(dm, 2, 2)), { ok: true });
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
  await until(() => dms[15]?.dm.tableCount === 16 && dms[15].dm.otherDmCount === 15, 'the counts');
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

test('a video test may run while the table browser is signed in as DM, because YouTube has its own origin', async (t) => {
  const { port } = await startApp(t);
  const cookie = await join6(port);
  const dm = await openDm(port, cookie);
  const table = await openTable(port, { cookie });
  const start = { name: 'test.start', url: 'https://youtu.be/M7lc1UVf-VE' };
  assert.deepEqual(await dm.send(start), { ok: true });
  assert.deepEqual(await table.send({ name: 'test.running' }), { ok: true });
  table.ws.terminate();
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
  const first = await appWithToken(t);
  const cookie = await join6(first.port);
  const forgetful = await join6(first.port, false);
  const dm = await openDm(first.port, cookie);
  await openTable(first.port);
  for (const cmd of [
    { name: 'fit.open' }, { name: 'fit.size', widthIn: 40, heightIn: 20 },
    { name: 'fit.step', step: 3 }, { name: 'fit.save' }, move(dm, 7, 8),
  ]) assert.deepEqual(await dm.send(cmd), { ok: true }, cmd.name);
  await first.close();
  assert.equal(await dm.closed(), 1001);

  const second = await startApp(t, { port: first.port, joinCode: undefined }, first.dir);
  assert.match(second.joinCode, /^[0-9]{6}$/);
  const back = await openDm(second.port, cookie);
  assert.deepEqual(place(back.dm.open), [['Token', 7, 8]]);
  const { tokens } = JSON.parse(await readFile(join(first.dataDir, 'state.json'), 'utf8'));
  assert.deepEqual(tokens, [{ id: 'token-1', col: 19, row: 10 }], 'what phase 1 saved is kept as it was');
  assert.equal(back.dm.fitState, 'done');
  const table = await openTable(second.port);
  assert.equal(table.table.fit?.widthIn, 40);
  assert.equal(await new Client(second.port, 'dm', { cookie: forgetful }).closed(), 4401);
});

test('phase 1 data is imported once: the token becomes a player, and the fit stays', async (t) => {
  const fit = {
    screen: { w: 1920, h: 1080 }, widthIn: 44, heightIn: 24, savedAt: '2026-01-02T03:04:05.000Z',
    corners: [{ x: 80, y: 60 }, { x: 1840, y: 60 }, { x: 1840, y: 1020 }, { x: 80, y: 1020 }],
  };
  const saved = (col: number): string =>
    JSON.stringify({ version: 1, tokens: [{ id: 'token-1', col, row: 1 }], fit, lastTest: null });
  const { port, dir, close, dataDir } = await appWithToken(t, saved(3));
  const dm = await openDm(port, await join6(port));
  assert.deepEqual(place(dm.dm.open), [['Token', 3, 1]]);
  assert.equal(dm.dm.open.tokens[0]?.kind, 'player');
  assert.equal(dm.dm.maps[0]?.revealedCount, 880);
  assert.equal(dm.dm.fitState, 'done');
  await dm.send({ name: 'token.delete', tokenId: dm.dm.open.tokens[0]?.id ?? '' });
  await close();
  await writeFile(join(dataDir, 'state.json'), saved(5));
  const table = await openTable((await startApp(t, {}, dir)).port);
  assert.deepEqual(table.table.tokens, [], 'not a second time');

  const outside = await appWithToken(t, saved(400));
  assert.deepEqual(place((await openTable(outside.port)).table), [['Token', 19, 10]]);
  assert.deepEqual((await openTable((await startApp(t)).port)).table.tokens, [], 'a new install has no tokens');
});

test('the campaign survives a restart, and unused pictures are removed', async (t) => {
  const first = await startApp(t);
  const cookie = await join6(first.port);
  const dm = await openDm(first.port, cookie);
  const result = await dm.send({ name: 'map.starter', starterId: 'cave' });
  assert.ok(result.ok && result.id);
  await dm.send({ name: 'campaign.edition', edition: '2014' });
  await assert.rejects(startApp(t, {}, first.dir), /The saved campaign is in use/);
  await dm.send({ name: 'backup.make' });
  await dm.send({ name: 'map.delete', mapId: result.id });
  await first.close();
  const pictures = join(first.dataDir, 'pictures');
  const second = await startApp(t, {}, first.dir);
  assert.equal((await openDm(second.port, cookie)).dm.campaign.edition, '2014');
  assert.equal((await readdir(pictures)).length, 2, 'the backup still names the deleted map');

  // Restoring works although the map was deleted and the app restarted.
  const again = await openDm(second.port, cookie);
  assert.deepEqual(await again.send({ name: 'backup.restore', backupId: again.dm.backups[0]?.id ?? '' }), { ok: true });
  assert.equal(again.dm.maps.length, 2);
  await again.send({ name: 'map.delete', mapId: result.id });
  await second.close();
  await rm(join(first.dataDir, 'backups'), { recursive: true });
  await startApp(t, {}, first.dir);
  assert.equal((await readdir(pictures)).length, 1);
});

test('which way the words of the table face: both at first, kept with the fit, untouched by a restore', async (t) => {
  const first = await startApp(t);
  const cookie = await join6(first.port);
  const dm = await openDm(first.port, cookie);
  const table = await openTable(first.port);
  assert.deepEqual([dm.dm.textBothSides, table.table.textBothSides], [true, true]);
  assert.deepEqual(await dm.send({ name: 'backup.make' }), { ok: true, id: dm.dm.backups[0]?.id });
  assert.deepEqual(await table.send({ name: 'table.text', bothSides: false }), { ok: false, error: 'not-allowed' });
  // Also while the table view is locked, and with something up.
  assert.ok((await dm.send({ name: 'handout.code' })).ok);
  assert.ok((await dm.send({ name: 'table.lock', locked: true })).ok);
  assert.deepEqual(await dm.send({ name: 'table.text', bothSides: false }), { ok: true });
  assert.equal(dm.dm.textBothSides, false);
  await until(() => !table.table.textBothSides, 'the table');
  assert.equal(table.table.handout?.kind, 'code');
  const onDisk = async (): Promise<unknown> => JSON.parse(await readFile(join(first.dataDir, 'state.json'), 'utf8')).textBothSides;
  assert.equal(await onDisk(), false, 'saved before the answer');
  await dm.send({ name: 'table.lock', locked: false });
  await first.close();

  const second = await startApp(t, {}, first.dir);
  const back = await openDm(second.port, cookie);
  const other = await openTable(second.port);
  assert.deepEqual([back.dm.textBothSides, other.table.textBothSides], [false, false]);
  assert.deepEqual(await back.send({ name: 'backup.restore', backupId: back.dm.backups[0]?.id ?? '' }), { ok: true });
  assert.deepEqual([back.dm.textBothSides, other.table.textBothSides, await onDisk()], [false, false, false]);
  // The last of two quick presses counts.
  await Promise.all([true, false, true].map((bothSides) => back.send({ name: 'table.text', bothSides })));
  assert.deepEqual([back.dm.textBothSides, await onDisk()], [true, true]);

  const phone = await openPhone(second.port);
  await mkdir(join(first.dataDir, 'state.json.tmp', 'in-the-way'), { recursive: true });
  assert.deepEqual(await back.send({ name: 'table.text', bothSides: false }), { ok: false, error: 'save-failed' });
  assert.equal(back.dm.textBothSides, true);
  await rm(join(first.dataDir, 'state.json.tmp'), { recursive: true });
  assert.ok(!phone.raw.join().includes('textBothSides'));
});

test('when the fit cannot be saved, the draft stays and saving can be tried again', async (t) => {
  const { port, dataDir, lines, close } = await appWithToken(t);
  const dm = await openDm(port, await join6(port));
  await openTable(port);
  await dm.send({ name: 'fit.open' });
  await dm.send({ name: 'fit.size', widthIn: 44, heightIn: 24 });
  await dm.send({ name: 'fit.step', step: 3 });
  await mkdir(join(dataDir, 'state.json.tmp', 'in-the-way'), { recursive: true });
  assert.deepEqual(await dm.send({ name: 'fit.save' }), { ok: false, error: 'save-failed' });
  assert.ok(dm.dm.activity.kind === 'fit' && dm.dm.activity.draft.step === 3);
  assert.deepEqual(await dm.send(move(dm, 9, 9)), { ok: true });
  assert.ok(lines.some((line) => line.startsWith('Could not save ')));
  await rm(join(dataDir, 'state.json.tmp'), { recursive: true });
  assert.deepEqual(await dm.send({ name: 'fit.save' }), { ok: true });
  await close();
  const saved = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
  assert.equal(saved.fit.widthIn, 44);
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
  const { signedIn, home } = JSON.parse((await https('GET', '/api/session', { cookie })).body);
  assert.equal(signedIn, true);
  assert.deepEqual(home, { dm: `https://127.0.0.1:${tlsPort}`, table: `http://127.0.0.1:${port}/table` });

  // A phone and a table get cookies for HTTPS only there.
  for (const [path, sent, name] of [['/api/play', { key: PHONE_KEY }, 'player'], ['/api/table', {}, 'table']] as const) {
    const reply = await https('POST', path, { ...json, origin: `https://127.0.0.1:${tlsPort}` }, JSON.stringify(sent));
    assert.equal(reply.status, 200);
    assert.match(reply.cookie, new RegExp(`^__Host-dmtk-${name}=.*; Secure`));
    const [secret = ''] = reply.cookie.split(';');
    if (name === 'player') assert.equal(await new Client(port, 'player', { cookie: secret.replace('__Host-', '') }).closed(), 4401);
  }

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
  const rig = await campaignRig(t);
  const { session } = rig;
  const sockets = createSockets({ session, auth, build: 'b', tlsOn: true, log });
  const options: HttpOptions = {
    routes: [createPlayRoutes(session.phones)],
    files: new Map([['/', staticFile('text/html', Buffer.from('dm'))], ['/table', staticFile('text/html', Buffer.from('table'))]]),
    auth, saveDevices: () => Promise.resolve(), closeDevice: log, tlsPort: () => 3443, log,
  };
  const handler = createHttp(options);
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
    { signedIn: false, reason: 'none', way: 'https', isPublic: false, publicUrl: null });
  const dm = new Client(port, 'dm', { cookie });
  assert.equal(await dm.closed(), 4401);
  assert.deepEqual(dm.raw, []);
  const table = new Client(port, 'table');
  await table.ready();
  table.ws.close();
  await table.closed();

  // A phone joins and moves there.
  const kira = await rig.add({ name: 'Kira', near: { col: 4, row: 4 } });
  const phone = await openPhone(port);
  assert.match(phone.cookie, /^dmtk-player=/);
  assert.deepEqual(await phone.send({ name: 'player.ask', characterId: phone.guest.characters[0]?.id ?? '' }), { ok: true });
  await ok(rig.dm({ name: 'phone.approve', requestId: rig.view().phones.waiting[0]?.id ?? '', replaces: null }));
  await until(() => phone.raw.some((text) => text.includes('"playing"')), 'the map');
  const move = { name: 'player.move', key: phone.game.map?.key ?? '', from: { col: 4, row: 4 }, to: { col: 5, row: 4 }, input: 'tap' };
  assert.deepEqual(await phone.send(move), { ok: true });
  assert.equal(rig.token(kira.id).col, 5);
  // Its cookie is no key to the DM page.
  assert.equal(await new Client(port, 'dm', { cookie: phone.cookie }).closed(), 4401);
});

test('signing out and joining neither wait for a restore nor stop one', async (t) => {
  const app = await startApp(t);
  const { port } = app;
  const cookie = await join6(port);
  const dm = await openDm(port, cookie);
  const made = await dm.send({ name: 'backup.make' });
  assert.ok(made.ok);
  const restore = { name: 'backup.restore', backupId: made.id ?? '' } as const;
  const origin = `http://127.0.0.1:${port}`;

  const slow = connect(port, '127.0.0.1');
  t.after(() => slow.destroy());
  slow.write(`POST /api/signout HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nCookie: ${await join6(port)}\r\nContent-Length: 2\r\n\r\n`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(await dm.send(restore), { ok: true });

  const real = fs.copyFile;
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const copy = t.mock.method(fs, 'copyFile', async (...args: Parameters<typeof fs.copyFile>) => {
    await gate;
    return real(...args);
  });
  syncBuiltinESMExports();
  try {
    const restoring = dm.send(restore);
    await until(() => copy.mock.callCount() > 0, 'the restore');
    assert.deepEqual(JSON.parse((await post(port, '/api/maps?name=Cave', 'x', { cookie })).body), { error: 'busy' });
    const other = await join6(port);
    assert.equal((await post(port, '/api/join', { code: CODE, remember: true }, { cookie })).status, 200);
    assert.equal((await post(port, '/api/signout', '', { cookie: other })).status, 200);
    release();
    assert.deepEqual(await restoring, { ok: true });
  } finally {
    release();
    copy.mock.restore();
    syncBuiltinESMExports();
  }
});
