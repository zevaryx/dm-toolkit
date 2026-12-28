/** Reading a sheet and uploading portraits over HTTP, on a whole app with real pictures. */
import assert from 'node:assert/strict';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { atEnd, join6, openDm, openTable, scan, startApp } from './helpers.ts';
import type { Client, TestApp } from './helpers.ts';
import { filesIn, paint, send } from './pictures-helpers.ts';
import type { Colour, Reply, SendOptions } from './pictures-helpers.ts';
import { pdf, SHEET, sheetPdf, widget } from './sheet-pdf.ts';

const RED: Colour = [220, 30, 30];
const BLUE: Colour = [30, 30, 220];
const READ = '/api/characters/read';

interface Rig {
  app: TestApp; dm: Client; cookie: string;
  post(path: string, body: Buffer | string, headers?: Record<string, string>): Promise<Reply>;
  get(path: string, o?: SendOptions, method?: string): Promise<Reply>;
}
async function rig(t: TestContext): Promise<Rig> {
  const app = await startApp(t, { images: undefined, assetsDir: undefined });
  const cookie = await join6(app.port);
  const dm = await openDm(app.port, cookie);
  atEnd(t, () => dm.ws.terminate());
  return {
    app, dm, cookie,
    post: (path, body, headers = {}) =>
      send(app.port, 'POST', path, { body, headers: { origin: `http://127.0.0.1:${app.port}`, cookie, ...headers } }),
    get: (path, o = {}, method = 'GET') => send(app.port, method, path, o),
  };
}
const answerOf = ({ status, body }: Reply): unknown => [status, JSON.parse(body.toString())];
async function addPlayer(dm: Client, portraitId: string | null, name = 'Kira'): Promise<string> {
  const result = await dm.send({
    name: 'token.add', mapId: dm.dm.open.id, kind: 'player', art: 'bard', text: name, label: '', size: 'medium', count: 1,
    near: { col: 5, row: 5 }, hp: null, rules: null, player: { details: null, modifier: 0, portraitId },
  });
  assert.ok(result.ok, JSON.stringify(result));
  return result.id ?? '';
}

test('a sheet is read, and nothing of it is kept or logged', async (t) => {
  const { app, post } = await rig(t);
  const before = await filesIn(app.dataDir);
  assert.deepEqual(answerOf(await post(READ, sheetPdf())), [200, {
    draft: {
      fullName: SHEET['CharacterName'], classLevel: 'Bard 3, Fighter 2', ac: 15, speed: '30 ft.', passive: 13, maxHp: 38, initiative: 3,
      abilities: { str: 8, dex: 16, con: 14, int: 10, wis: 12, cha: 18 },
    },
  }]);
  for (const [body, status, error] of [
    [Buffer.from('PK\x03\x04 a zip'), 415, 'not-a-pdf'], [Buffer.from('%PDF-1.4 Mirabel'), 422, 'damaged'],
    [pdf([widget('Mirabel', '(1)')]), 422, 'not-a-character'], [Buffer.alloc(0), 415, 'not-a-pdf'],
  ] as const) assert.deepEqual(answerOf(await post(READ, body)), [status, { error }]);
  assert.deepEqual(await filesIn(app.dataDir), before);
  assert.ok(!app.lines.join('\n').includes('Mirabel'));
});

test('the server answers others while it reads a hostile file', async (t) => {
  const { post, get } = await rig(t);
  const reading = post(READ, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 '.repeat(4_700_000))]));
  let isOver = false;
  void reading.finally(() => (isOver = true)).catch(() => undefined);
  let slowest = 0;
  while (!isOver) {
    const from = performance.now();
    assert.equal((await get('/nothing')).status, 404);
    slowest = Math.max(slowest, performance.now() - from);
  }
  assert.deepEqual(answerOf(await reading), [422, { error: 'damaged' }]);
  assert.ok(slowest < 1500, `${Math.round(slowest)} ms`);
});

test('who may read sheets and upload portraits, and what is refused', async (t) => {
  const { app, post, get, cookie } = await rig(t);
  const phone = await scan(app.port);
  const jpeg = await paint(40, 40, () => RED).jpeg().toBuffer();
  const place = '/api/portraits?x=0&y=0&side=1';
  for (const [path, body] of [[READ, sheetPdf()], [place, jpeg]] as const) {
    for (const other of ['', phone]) assert.deepEqual(answerOf(await post(path, body, { cookie: other })), [401, { error: 'signed-out' }], path);
    assert.equal((await post(path, body, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await get(path, { headers: { cookie } })).status, 405);
  }
  assert.deepEqual(answerOf(await post(place, 'GIF89a and more')), [415, { error: 'not-a-picture' }]);
  assert.deepEqual(answerOf(await post(place, jpeg.subarray(0, 200))), [422, { error: 'damaged' }]);
  for (const query of [
    '', 'x=0&y=0', 'x=0&y=0&side=0', 'x=0&y=0&side=1.1', 'x=-0.1&y=0&side=0.5', 'x=0.6&y=0.6&side=0.5', 'x=NaN&y=0&side=1',
    'x=0&y=0&side=1e-3', 'x=0&y=0&side=Infinity', 'x=2&y=0&side=1', 'x=&y=0&side=1',
  ]) assert.deepEqual(answerOf(await post(`/api/portraits?${query}`, jpeg)), [400, { error: 'bad-size' }], query);
  assert.deepEqual((await readdir(join(app.dataDir, 'pictures'))).length, 1, 'only the first map');
});

test('a portrait is the chosen part, 384 px, upright, and without its camera data', async (t) => {
  const { app, dm, post, get, cookie } = await rig(t);
  // Stored lying down with red on the left. Orientation 6 turns it upright, 200 x 400, with red at the top.
  const photo = await paint(400, 200, (x) => (x < 200 ? RED : BLUE)).jpeg({ quality: 95 })
    .withExif({ IFD0: { Copyright: 'MARKER-WORD' }, IFD3: { GPSLatitudeRef: 'N' } }).withMetadata({ orientation: 6 }).toBuffer();
  assert.ok(photo.includes('MARKER-WORD'));
  const upload = async (query: string, body = photo): Promise<string> => {
    const reply = await post(`/api/portraits?${query}`, body);
    assert.equal(reply.status, 200, reply.body.toString());
    const { portraitId } = JSON.parse(reply.body.toString());
    assert.match(portraitId, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(await readdir(join(app.dataDir, 'pictures', portraitId)), ['picture.jpg']);
    return portraitId;
  };
  const colours = async (portraitId: string): Promise<string> => {
    const jpeg = await readFile(join(app.dataDir, 'pictures', portraitId, 'picture.jpg'));
    assert.ok(!jpeg.includes('MARKER-WORD'));
    const { width, height, exif, icc, xmp, iptc, orientation } = await sharp(jpeg).metadata();
    assert.deepEqual([width, height, exif, icc, xmp, iptc, orientation], [384, 384, undefined, undefined, undefined, undefined, undefined]);
    const { data } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
    return [5, 378].map((y) => ((data[(y * 384 + 192) * 3] ?? 0) > 125 ? 'red' : 'blue')).join(' ');
  };
  assert.equal(await colours(await upload('x=0&y=0&side=1')), 'red red');
  assert.equal(await colours(await upload('x=0&y=0.5&side=1')), 'blue blue');
  assert.equal(await colours(await upload('x=0&y=0.25&side=1')), 'red blue');
  assert.equal(await colours(await upload('x=0.25&y=0.375&side=0.5')), 'red blue');
  assert.equal(await colours(await upload('x=0&y=1&side=1')), 'blue blue', 'moved inside');
  const clear = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const portraitId = await upload('x=0&y=0&side=1', clear);
  assert.equal((await sharp(await readFile(join(app.dataDir, 'pictures', portraitId, 'picture.jpg'))).stats()).channels[0]?.mean, 0x55);

  // ---- The address that players get
  const table = await openTable(app.port);
  atEnd(t, () => table.ws.terminate());
  const tokenId = await addPlayer(dm, portraitId);
  assert.ok((await dm.send({ name: 'token.shown', tokenId, shown: true })).ok);
  assert.equal(dm.dm.open.tokens[0]?.art, `pictures/${portraitId}/picture.jpg`);
  const own = await get(`/pictures/${portraitId}/picture.jpg`, { headers: { cookie } });
  const art = table.table.tokens[0]?.art ?? '';
  assert.match(art, /^portrait\/[A-Za-z0-9_-]{22}$/);
  const shown = await get(`/${art}`);
  assert.equal(shown.status, 200);
  assert.deepEqual(shown.body, own.body);
  assert.deepEqual(['content-type', 'cache-control', 'cross-origin-resource-policy', 'x-content-type-options'].map((name) => shown.headers[name]),
    ['image/jpeg', 'no-store', 'same-origin', 'nosniff']);
  const head = await get(`/${art}`, {}, 'HEAD');
  assert.deepEqual([head.status, head.body.length, head.headers['content-length']], [200, 0, String(own.body.length)]);
  assert.equal((await post(`/${art}`, '')).status, 405);

  const unknown = await get('/nothing');
  const phone = await scan(app.port);
  assert.ok((await dm.send({ name: 'token.portrait', tokenId, portraitId: null, art: 'bard' })).ok);
  for (const path of [`/${art}`, `/portrait/${portraitId}`, '/portrait/', '/portrait/..%2f..%2fsecret', `/pictures/${portraitId}/picture.jpg`]) {
    const reply = await get(path, { headers: { cookie: phone } });
    assert.deepEqual([reply.status, reply.body], [404, unknown.body], path);
  }
});

test('a portrait whose file is lost shows as missing after a restart, and one that nobody took is removed', async (t) => {
  const { app, dm, post } = await rig(t);
  const jpeg = await paint(40, 40, () => RED).jpeg().toBuffer();
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push(JSON.parse((await post('/api/portraits?x=0&y=0&side=1', jpeg)).body.toString()).portraitId);
  const [lost = '', kept = '', unused = ''] = ids;
  await addPlayer(dm, lost, 'Lost');
  await addPlayer(dm, kept, 'Kept');
  await app.close();
  await rm(join(app.dataDir, 'pictures', lost), { recursive: true });
  const again = await startApp(t, { images: undefined, assetsDir: undefined }, app.dir);
  const back = await openDm(again.port, await join6(again.port));
  atEnd(t, () => back.ws.terminate());
  assert.deepEqual(back.dm.open.tokens.map(({ name, art, portrait }) => [name, art, portrait]),
    [['Lost', 'bard', 'missing'], ['Kept', `pictures/${kept}/picture.jpg`, 'ok']]);
  const there = await readdir(join(again.dataDir, 'pictures'));
  assert.deepEqual([there.includes(kept), there.includes(unused)], [true, false]);
});
