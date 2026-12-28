/** Notes and handouts over HTTP, on a whole app with real pictures. */
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { createImages } from '../../src/server/images.ts';
import type { HandoutInfo } from '../../src/shared/protocol.ts';
import { atEnd, http, join6, openDm, openTable, post, startApp, tempDir } from './helpers.ts';
import type { Client, Reply, TestApp } from './helpers.ts';
import { filesIn, openUpload, paint, readReply, send, writeIn } from './pictures-helpers.ts';
import type { Reply as BinaryReply } from './pictures-helpers.ts';

interface Rig { app: TestApp; port: number; cookie: string; dm: Client; table: Client }

async function rig(t: TestContext): Promise<Rig> {
  const app = await startApp(t, { images: undefined, assetsDir: undefined });
  const cookie = await join6(app.port);
  const dm = await openDm(app.port, cookie);
  atEnd(t, () => dm.ws.terminate());
  const table = await openTable(app.port);
  atEnd(t, () => table.ws.terminate());
  return { app, port: app.port, cookie, dm, table };
}
const json = (reply: { body: string | Buffer }): Record<string, unknown> => JSON.parse(reply.body.toString());

// ---- Notes

test('a note is saved on the version it started from, and a conflict writes nothing', async (t) => {
  const { port, cookie, dm } = await rig(t);
  const map = dm.dm.maps[0]?.id ?? '';
  const added = await dm.send({
    name: 'token.add', mapId: map, kind: 'monster', art: 'orc', text: 'boss', label: '', size: 'medium', count: 1,
    near: { col: 1, row: 1 }, hp: null, rules: null, player: null,
  });
  const token = (added.ok && added.id) || '';
  for (const [kind, id] of [['map', map], ['token', token]] as const) {
    const path = `/api/notes/${kind}/${id}`;
    const read = async (): Promise<Record<string, unknown>> => json(await http(port, 'GET', path, { headers: { cookie } }));
    const save = (text: unknown, base: unknown): Promise<Reply> => post(port, path, { text, base }, { cookie });
    const inView = (): string | null | undefined =>
      (kind === 'map' ? dm.dm.maps[0] : dm.dm.open.tokens[0])?.note;
    assert.deepEqual(await read(), { version: null, text: '' });
    const first = await save('a\r\nb\tc\u0000  ', null);
    assert.equal(first.status, 200);
    assert.equal(first.headers['cache-control'], 'no-store');
    const { version } = json(first);
    assert.deepEqual(await read(), { version, text: 'a\nb\tc' });
    assert.ok((await dm.send({ name: 'measure.clear' })).ok);
    assert.equal(inView(), version);

    const conflict = await save('mine', null);
    assert.deepEqual([conflict.status, json(conflict)], [409, { error: 'changed', version, text: 'a\nb\tc' }]);
    assert.deepEqual(await read(), { version, text: 'a\nb\tc' });
    assert.deepEqual(json(await save('a\nb\tc', null)), { version }, 'the same text sent again');
    const second = json(await save('mine', version)).version;
    assert.notEqual(second, version);

    const longest = '😀'.repeat(5000);
    const full = await save(longest, second);
    assert.equal(full.status, 200);
    assert.equal((await read()).text, longest);
    const tooLong = await save(`${longest}x`, json(full).version);
    assert.deepEqual([tooLong.status, json(tooLong)], [400, { error: 'bad-text' }]);
    assert.deepEqual(json(await save(' \n', json(full).version)), { version: null });
    assert.deepEqual(await read(), { version: null, text: '' });
    assert.ok((await dm.send({ name: 'measure.clear' })).ok);
    assert.equal(inView(), null);
  }
});

test('who may read and save notes, and what is refused', async (t) => {
  const { port, cookie, dm } = await rig(t);
  const map = dm.dm.maps[0]?.id ?? '';
  const path = `/api/notes/map/${map}`;
  const origin = `http://127.0.0.1:${port}`;
  const body = { text: 'secret', base: null };
  const unknown = await http(port, 'GET', '/nothing', { headers: { cookie } });
  assert.equal(unknown.status, 404);
  for (const [where, headers] of [
    [path, {}], [`/api/notes/map/${'A'.repeat(22)}`, { cookie }], ['/api/notes/map/', { cookie }], [`/api/notes/campaign/${map}`, { cookie }],
    [`/api/notes/token/${map}`, { cookie }], ['/api/handouts', {}],
  ] as const) {
    const { status, body: text } = await http(port, 'GET', where, { headers });
    assert.deepEqual([status, text], [404, unknown.body], where);
  }
  for (const headers of [{ cookie, origin: 'http://evil.test' }, { cookie, origin: 'null' }]) {
    assert.equal((await post(port, path, body, headers)).status, 403);
  }
  assert.equal((await http(port, 'POST', path, { headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403);
  for (const where of [path, `/api/notes/map/${'A'.repeat(22)}`]) {
    const reply = await post(port, where, body);
    assert.deepEqual([reply.status, json(reply)], [401, { error: 'signed-out' }], 'before anything is looked up');
  }
  const gone = await post(port, `/api/notes/map/${'A'.repeat(22)}`, body, { cookie });
  assert.deepEqual([gone.status, json(gone)], [404, { error: 'gone' }]);
  assert.equal((await post(port, path, { text: 'x'.repeat(25_000), base: null }, { cookie })).status, 413);
  assert.equal((await post(port, path, body, { cookie, 'content-type': 'text/plain' })).status, 415);
  for (const bad of ['', '{', '[]', '"x"', { text: 'x' }, { text: 'x', base: 5 }, { text: 'x', base: 'short' }, { text: 5, base: null }]) {
    assert.equal((await post(port, path, bad, { cookie })).status, 400, JSON.stringify(bad));
  }
  for (const method of ['PUT', 'DELETE']) {
    assert.equal((await http(port, method, path, { headers: { cookie, origin } })).status, 405);
  }
  assert.equal(dm.dm.maps[0]?.note, null);
});

test('a sign-out while the note is on its way stops it', async (t) => {
  const { port, cookie, dm } = await rig(t);
  const path = `/api/notes/map/${dm.dm.maps[0]?.id}`;
  const text = JSON.stringify({ text: 'late', base: null });
  const req = request({
    host: '127.0.0.1', port, method: 'POST', path, agent: false,
    headers: { cookie, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': text.length },
  });
  req.write(text.slice(0, 5));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await post(port, '/api/signout', '', { cookie })).status, 200);
  req.end(text.slice(5));
  assert.equal((await readReply(req)).status, 401);
  const again = await join6(port);
  assert.deepEqual(json(await http(port, 'GET', path, { headers: { cookie: again } })), { version: null, text: '' });
});

test('a note and its old version after a restore', async (t) => {
  const { port, cookie, dm } = await rig(t);
  const path = `/api/notes/map/${dm.dm.maps[0]?.id}`;
  const save = async (text: string, base: unknown): Promise<Record<string, unknown>> =>
    json(await post(port, path, { text, base }, { cookie }));
  const { version: old } = await save('old', null);
  const made = await dm.send({ name: 'backup.make' });
  const { version: newer } = await save('newer', old);
  assert.ok((await dm.send({ name: 'backup.restore', backupId: (made.ok && made.id) || '' })).ok);
  assert.deepEqual(await save('mine', newer), { error: 'changed', version: old, text: 'old' });
  const { version } = await save('mine', old);
  assert.ok(typeof version === 'string' && ![old, newer].includes(version));
});

// ---- Handouts

const photo = await paint(300, 200, (x) => (x < 150 ? [250, 0, 0] : [0, 0, 250]))
  .withExif({ IFD0: { ImageDescription: 'secret-word' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
/** Nothing but clear pixels, wider than the table. */
const clear = await sharp(Buffer.alloc(2400 * 60 * 4), { raw: { width: 2400, height: 60, channels: 4 } }).png().toBuffer();
const gif = await paint(9, 9, () => [1, 2, 3]).gif().toBuffer();
const wide = await paint(12001, 1, () => [1, 2, 3]).png().toBuffer();
const large = await paint(3000, 1500, (x, y) => [x % 256, y % 256, 9]).png().toBuffer();

function upload(r: Pick<Rig, 'port' | 'cookie'>, body: Buffer | string, name = 'Letter', headers: Record<string, string> = {}): Promise<BinaryReply> {
  return send(r.port, 'POST', `/api/handouts?name=${encodeURIComponent(name)}`, {
    headers: { cookie: r.cookie, origin: `http://127.0.0.1:${r.port}`, ...headers }, body,
  });
}
async function listOf(r: Pick<Rig, 'port' | 'cookie'>): Promise<{ list: string; handouts: HandoutInfo[] }> {
  const reply = await http(r.port, 'GET', '/api/handouts', { headers: { cookie: r.cookie } });
  assert.deepEqual([reply.status, reply.headers['cache-control']], [200, 'no-store']);
  return JSON.parse(reply.body);
}

test('a photo is uploaded, listed, shown and taken down', async (t) => {
  const r = await rig(t);
  assert.ok(photo.includes('secret-word'));
  const reply = await upload(r, photo, '  Old letter ');
  assert.equal(reply.status, 200);
  const { handoutId } = json(reply);
  const { list, handouts: [row] } = await listOf(r);
  assert.deepEqual([row?.id, row?.name, row?.turn, row?.text], [handoutId, 'Old letter', 0, null]);
  assert.deepEqual([row?.picture?.widthPx, row?.picture?.heightPx, row?.picture?.missing], [200, 300, false], 'upright');
  assert.equal(r.dm.dm.handouts.list, list);
  for (const url of [row?.picture?.pictureUrl ?? '', row?.picture?.thumbUrl ?? '']) {
    assert.equal((await http(r.port, 'GET', url, { headers: { cookie: r.cookie } })).status, 200);
    assert.equal((await http(r.port, 'GET', url)).status, 404);
  }

  assert.ok((await r.dm.send({ name: 'handout.show', handoutId: String(handoutId) })).ok);
  await r.table.send({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } });
  const { handout } = r.table.table;
  assert.ok(handout?.kind === 'picture');
  assert.deepEqual([handout.w, handout.h, handout.turn], [200, 300, 0]);
  const path = `/handout/${handout.id}`;
  const shown = await send(r.port, 'GET', path);
  assert.equal(shown.status, 200);
  const { 'content-type': type, etag, 'cache-control': cache, 'x-content-type-options': sniff, 'cross-origin-resource-policy': corp } = shown.headers;
  assert.deepEqual([type, etag, cache, sniff, corp], ['image/jpeg', undefined, 'no-store', 'nosniff', 'same-origin']);
  assert.ok(!shown.body.includes('secret-word') && !shown.body.includes('Exif'));
  assert.equal((await send(r.port, 'POST', path, { headers: { origin: `http://127.0.0.1:${r.port}` } })).status, 405);

  const dead = await send(r.port, 'GET', `/tiles/${'A'.repeat(22)}`);
  assert.ok((await r.dm.send({ name: 'handout.hide', handoutId: String(handoutId) })).ok);
  for (const wrong of [path, `/handout/${handoutId}`, '/handout/', `/handout/${'A'.repeat(22)}`, `${path}/x`]) {
    const answer = await send(r.port, 'GET', wrong);
    assert.deepEqual([answer.status, answer.body, { ...answer.headers, date: '' }], [404, dead.body, { ...dead.headers, date: '' }], wrong);
  }

  await rm(join(r.app.dataDir, 'pictures', row?.picture?.pictureUrl.split('/')[2] ?? ''), { recursive: true });
  assert.equal((await listOf(r)).handouts[0]?.picture?.missing, true);
});

test('every refused upload of a handout gets its answer and leaves no files', async (t) => {
  const r = await rig(t);
  const files = async (): Promise<string[]> => filesIn(join(r.app.dataDir, 'pictures'));
  const before = await files();
  const refused = async (reply: Promise<BinaryReply>, status: number, error: string): Promise<void> => {
    const { status: got, body } = await reply;
    assert.deepEqual([got, json({ body }).error], [status, error]);
  };
  await refused(upload(r, photo, 'x', { cookie: '' }), 401, 'signed-out');
  assert.equal((await upload(r, photo, 'x', { origin: 'http://evil.test' })).status, 403);
  for (const name of ['', 'x'.repeat(61), 'a\nb']) await refused(upload(r, photo, name), 400, 'bad-name');
  await refused(upload(r, gif), 415, 'not-a-picture');
  await refused(upload(r, 'only text here'), 415, 'not-a-picture');
  await refused(upload(r, photo.subarray(0, photo.length >> 1)), 422, 'damaged');
  await refused(upload(r, wide), 422, 'too-many-pixels');
  await refused(upload(r, Buffer.alloc(30 * 1024 * 1024 + 1)), 413, 'too-large');
  // The client leaves halfway.
  const req = openUpload({ port: r.port, cookie: r.cookie, origin: `http://127.0.0.1:${r.port}`, lines: [] }, { 'content-length': 100_000 });
  req.write(photo);
  await new Promise((resolve) => setTimeout(resolve, 50));
  req.destroy();
  for (let i = 0; i < 100 && (await readdir(join(r.app.dataDir, 'tmp'))).length > 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(await readdir(join(r.app.dataDir, 'tmp')), []);
  assert.deepEqual(await files(), before);
  assert.deepEqual((await listOf(r)).handouts, []);
});

test('pictures for handouts: 1920 px, white where they are clear, and maps as before', async (t) => {
  const dir = await tempDir(t);
  const images = createImages(dir);
  atEnd(t, () => images.close());
  const pixel = async (id: string): Promise<number[]> => {
    const data = await images.read(id, 'picture.jpg');
    assert.ok(data);
    assert.ok(!data.includes('Exif'));
    const { data: raw } = await sharp(data).raw().toBuffer({ resolveWithObject: true });
    return [...raw.subarray(0, 3)];
  };
  const file = await writeIn(dir, 'clear', clear);
  const handout = await images.prepare(file, undefined, 'handout');
  assert.deepEqual([handout.widthPx, handout.heightPx], [1920, 48]);
  assert.deepEqual(await pixel(handout.pictureId), [255, 255, 255]);
  const map = await images.prepare(file);
  assert.deepEqual([map.widthPx, map.heightPx], [2400, 60]);
  assert.deepEqual(await pixel(map.pictureId), [0, 0, 0]);
  const big = await images.prepare(await writeIn(dir, 'large', large), undefined, 'handout');
  assert.deepEqual([big.widthPx, big.heightPx], [1920, 960]);
  assert.equal(await images.has(big.pictureId), true);
  await images.remove(big.pictureId);
  for (const id of [big.pictureId, '../x', 'A'.repeat(22)]) assert.equal(await images.has(id), false);
});
