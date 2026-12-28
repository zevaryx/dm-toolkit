/** The routes for phones and tables, and what lasts over a restart, on the real app (docs/design/phase-5.md, sections 4, 6 and 8). */
import assert from 'node:assert/strict';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeSet, hasSquare } from '../../src/shared/squares.ts';
import { readQr } from '../unit/read-qr.ts';
import {
  Client, cookieOf, http, join6, openDm, openPhone, openTable, PHONE_KEY, play, post, scan, startApp, TABLE_COOKIE, until,
} from './helpers.ts';
import type { TestApp } from './helpers.ts';

const move = (client: Client, col: number): { name: string } =>
  Object.assign({ name: 'token.move' }, { tokenId: client.table.tokens[0]?.id ?? '', to: { col, row: 4 }, input: 'tap' });

async function addKira(port: number, dm: Client): Promise<string> {
  const { id: mapId } = dm.dm.open;
  const added = await dm.send({
    name: 'token.add', mapId, kind: 'player', art: 'fighter', text: 'Kira', label: '', size: 'medium', count: 1, near: { col: 4, row: 4 }, hp: null, rules: null, player: null,
  });
  assert.ok(added.ok, String(port));
  return added.id ?? '';
}

test('the page of the phone needs no sign-in', async (t) => {
  const { port } = await startApp(t);
  const page = await http(port, 'GET', '/play');
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-security-policy']), /default-src/);
  for (const path of ['/web/phone.js', '/web/phone.css']) assert.equal((await http(port, 'GET', path)).status, 200);
});

test('the code holds the plain address of the page, and the key', async (t) => {
  const { port } = await startApp(t);
  const dm = await openDm(port, await join6(port));
  const { qr } = dm.dm.phones.code ?? assert.fail('there is no code');
  const set = decodeSet(qr.modules, qr.size, qr.size) ?? assert.fail('the modules are no set');
  const side = (qr.size + 8) * 4;
  const pixels = new Uint8Array(side * side * 4).fill(255);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const at = { col: Math.floor(x / 4) - 4, row: Math.floor(y / 4) - 4 };
      const isInside = at.col >= 0 && at.row >= 0 && at.col < qr.size && at.row < qr.size;
      if (isInside && hasSquare(set, qr.size, at)) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    }
  }
  assert.equal(readQr(pixels, side, side), `http://127.0.0.1:${port}/play#${PHONE_KEY}`);
});

test('POST /api/play: the checks in their order', async (t) => {
  const { port, lines } = await startApp(t);
  const origin = `http://127.0.0.1:${port}`;
  assert.equal((await post(port, '/api/play', { key: PHONE_KEY }, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await http(port, 'POST', '/api/play', { headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await http(port, 'GET', '/api/play')).status, 405);
  assert.equal((await post(port, '/api/play', `{"key":"${'x'.repeat(1024)}"}`)).status, 413);
  for (const body of ['', '{', 'null', '[]', '{}', '{"key":5}', '"x"']) assert.equal((await post(port, '/api/play', body)).status, 400, body);
  assert.deepEqual([await post(port, '/api/play', { key: null })].map((r) => [r.status, JSON.parse(r.body)]), [[401, { error: 'wrong-key' }]]);
  const good = await post(port, '/api/play', { key: PHONE_KEY });
  assert.deepEqual([good.status, JSON.parse(good.body)], [200, { ok: true }]);
  const [header = ''] = good.headers['set-cookie'] ?? [];
  assert.match(header, /^dmtk-player=[\w-]{43}; /);
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${400 * 86_400}`]) assert.ok(header.includes(part), part);
  assert.ok(!header.includes('Secure'));

  for (let i = 0; i < 4; i += 1) assert.equal((await post(port, '/api/play', { key: 'WRNGKEY2' })).status, 401);
  const locked = await post(port, '/api/play', { key: 'WRNGKEY2' });
  assert.deepEqual([locked.status, JSON.parse(locked.body)], [429, { error: 'locked', retryAfterSec: 60 }]);
  assert.equal((await post(port, '/api/play', { key: PHONE_KEY })).status, 429);
  // A known cookie is let in, and its key is not looked at. Join codes are counted apart.
  const again = await post(port, '/api/play', { key: 'WRNGKEY2' }, { cookie: cookieOf(good) });
  assert.deepEqual([again.status, again.headers['set-cookie']], [200, undefined]);
  await join6(port);
  assert.ok(lines.every((line) => !line.includes(PHONE_KEY) && !line.includes('WRNGKEY2')), 'keys are not logged');
  assert.equal((await http(port, 'GET', '/play', { headers: { origin } })).status, 200);
});

test('POST /api/table gives a cookie once, and keeps one that came', async (t) => {
  const { port } = await startApp(t);
  const first = await post(port, '/api/table', {});
  assert.equal(first.status, 200);
  assert.match(first.headers['set-cookie']?.[0] ?? '', /^dmtk-table=[\w-]{43}; .*HttpOnly/);
  for (const cookie of [cookieOf(first), TABLE_COOKIE]) {
    const reply = await post(port, '/api/table', {}, { cookie });
    assert.deepEqual([reply.status, reply.headers['set-cookie']], [200, undefined]);
  }
  assert.ok((await post(port, '/api/table', {}, { cookie: 'dmtk-table=short' })).headers['set-cookie']);
  assert.equal((await post(port, '/api/table', {}, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await http(port, 'GET', '/api/table')).status, 405);
  assert.equal((await post(port, '/api/table', '[]')).status, 400);
  assert.equal((await post(port, '/api/table', 'x'.repeat(1025))).status, 413);
});

test('no table may move before Allow, and then only that one, also after a restart', async (t) => {
  let app: TestApp = await startApp(t, {}, undefined, { newTable: true });
  const { dir: root } = app;
  const mine = cookieOf(await post(app.port, '/api/table', {}));
  const other = cookieOf(await post(app.port, '/api/table', {}));
  let dm = await openDm(app.port, await join6(app.port));
  await addKira(app.port, dm);
  for (const restart of [false, true]) {
    if (restart) {
      await app.close();
      app = await startApp(t, {}, root, { newTable: true });
      dm = await openDm(app.port, await join6(app.port));
    }
    for (const cookie of ['', mine, other]) {
      const table = await openTable(app.port, { cookie });
      assert.deepEqual(await table.send(move(table, 5)), { ok: false, error: 'mouse-off' });
      table.ws.close();
      await table.closed();
    }
  }
  const table = await openTable(app.port, { cookie: mine });
  const row = await until(() => dm.dm.tables.length === 1 && dm.dm.tables[0], 'the table');
  assert.deepEqual(await dm.send({ name: 'table.allow', tableId: row.id }), { ok: true });
  assert.deepEqual(await table.send(move(table, 5)), { ok: true });
  await app.close();
  app = await startApp(t, {}, root, { newTable: true });
  const [back, stranger] = [await openTable(app.port, { cookie: mine }), await openTable(app.port, { cookie: other })];
  assert.deepEqual(await back.send(move(back, 6)), { ok: true });
  assert.deepEqual(await stranger.send(move(stranger, 7)), { ok: false, error: 'mouse-off' });
});

test('an approved phone comes back after a restart by its cookie; the old code and other phones do not', async (t) => {
  let app = await startApp(t);
  const { dir, dataDir } = app;
  const dm = await openDm(app.port, await join6(app.port));
  await addKira(app.port, dm);
  const kira = await openPhone(app.port);
  await play(dm, kira, 'Kira');
  await until(() => kira.raw.some((text) => text.includes('"playing"')), 'the map');
  const guest = await openPhone(app.port);
  const path = join(dataDir, 'phones.json');
  const text = await readFile(path, 'utf8');
  for (const cookie of [kira.cookie, guest.cookie]) assert.ok(!text.includes(cookie.split('=')[1] ?? ''), 'only hashes are saved');
  assert.ok(!text.includes(PHONE_KEY));
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  await app.close();

  app = await startApp(t, { phoneKey: 'NEWKEY22' }, dir);
  const back = await openPhone(app.port, { cookie: kira.cookie });
  assert.equal(back.game.me.name, 'Kira');
  assert.ok(back.game.me.tokenId);
  assert.equal(await new Client(app.port, 'player', { cookie: guest.cookie }).closed(), 4401);
  assert.equal((await post(app.port, '/api/play', { key: PHONE_KEY }, { cookie: guest.cookie })).status, 401);
  assert.equal((await post(app.port, '/api/play', { key: PHONE_KEY }, { cookie: kira.cookie })).status, 200);
  assert.ok(await scan(app.port, undefined, app.phoneKey));

  // Without the file every phone and the table are forgotten.
  await app.close();
  await rm(path);
  app = await startApp(t, {}, dir, { newTable: true });
  assert.equal(await new Client(app.port, 'player', { cookie: kira.cookie }).closed(), 4401);
});

test('a phones.json that cannot be read is put aside', async (t) => {
  const { dir, dataDir, close } = await startApp(t);
  await close();
  const path = join(dataDir, 'phones.json');
  const phone = { id: 'a', tokenHash: 'b', secure: false, number: 47, device: 'iPhone', tokenId: 'c', expiresAt: '2030-01-01T00:00:00.000Z' };
  for (const bad of [
    '{', '{"version":2,"table":null,"phones":[]}', '{"version":1,"phones":[]}', '{"version":1,"table":null,"seen":1,"phones":[]}',
    ...[{ number: 9 }, { number: 47.5 }, { device: 'Toaster' }, { expiresAt: 'soon' }, { secure: 1 }]
      .map((change) => JSON.stringify({ version: 1, table: null, phones: [{ ...phone, ...change }] })),
  ]) {
    await writeFile(path, bad);
    const app = await startApp(t, {}, dir, { newTable: true });
    assert.equal(await readFile(`${path}.bad`, 'utf8'), bad);
    assert.ok(app.lines.some((line) => line.includes('phones.json')), bad);
    await app.close();
  }
});

test('move messages with more in them, or less, are read strictly', async (t) => {
  const { port } = await startApp(t);
  const dm = await openDm(port, await join6(port));
  const kiraId = await addKira(port, dm);
  const phone = await openPhone(port);
  await play(dm, phone, 'Kira');
  await until(() => phone.raw.some((text) => text.includes('"playing"')), 'the map');
  const good = { name: 'player.move', key: phone.game.map?.key ?? '', from: { col: 4, row: 4 }, to: { col: 5, row: 4 }, input: 'tap' };
  assert.deepEqual(await phone.send({ ...good, tokenId: 'x'.repeat(22), mapId: 'y'.repeat(22) } as { name: string }), { ok: true });
  assert.equal(dm.dm.open.tokens.find((x) => x.id === kiraId)?.col, 5);
  for (const cmd of [{ ...good, from: null }, { ...good, to: { col: 1.5, row: 1 } }, { ...good, key: 5 }]) {
    const other = new Client(port, 'player', { cookie: phone.cookie });
    await other.ready();
    other.ws.send(JSON.stringify({ t: 'cmd', id: 1, cmd }));
    assert.equal(await other.closed(), 4400);
  }
});
