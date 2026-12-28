import assert from 'node:assert/strict';
import fs, { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { TestContext } from 'node:test';
import { Refused } from '../../src/server/campaign.ts';
import { SaveFailed } from '../../src/server/db.ts';
import { createImages, newPictureId } from '../../src/server/images.ts';
import type { Images, PreparedPicture } from '../../src/server/images.ts';
import { createPictureRoutes, loadArt } from '../../src/server/pictures-http.ts';
import type { PictureRoutesOptions } from '../../src/server/pictures-http.ts';
import type { Tiles } from '../../src/server/tiles.ts';
import { createUploads } from '../../src/server/upload-http.ts';
import { LIMITS } from '../../src/shared/protocol.ts';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';
import {
  filesIn, openUpload, paint, readReply, send, startServer, tempDir, until, upload, writeIn,
} from './pictures-helpers.ts';
import type { Reply, TestServer } from './pictures-helpers.ts';

const JPEG = Buffer.from('a tile');

interface TestRoutes extends TestServer {
  dataDir: string; images: Images; added: { picture: PreparedPicture; name: string }[];
}

const deadTiles: Tiles = { show: () => ({ key: '', tiles: [] }), get: async () => null };

async function start(
  t: TestContext,
  o: Partial<PictureRoutesOptions> & { tlsPort?: () => number | null; beginUpload?: () => (() => void) | null } = {},
): Promise<TestRoutes> {
  const dataDir = join(await tempDir(t), 'data');
  const images = createImages(dataDir);
  t.after(() => images.close());
  const added: TestRoutes['added'] = [];
  const pictures = createPictureRoutes({
    images, tiles: deadTiles, art: new Map(),
    uploads: createUploads({ dataDir, beginUpload: o.beginUpload ?? (() => () => undefined) }),
    addMap: (picture, name) => {
      added.push({ picture, name });
      return { mapId: 'new-map' };
    },
    canAddMap: () => true,
    isLivePicture: (id) => added.some(({ picture }) => picture.pictureId === id),
    ...o,
  });
  const server = await startServer(t, { routes: [pictures], ...(o.tlsPort ? { tlsPort: o.tlsPort } : {}) });
  return { ...server, dataDir, images, added };
}

const png = await paint(300, 200, (x, y) => [x % 256, y, (x * y) % 256]).png().toBuffer();
const json = (reply: Reply): unknown => JSON.parse(reply.body.toString());

function assertRefused(reply: Reply, status: number, body: object, what = ''): void {
  assert.deepEqual([reply.status, json(reply)], [status, body], what);
  assert.equal(reply.headers.connection, 'close', what);
  assert.equal(reply.headers['cache-control'], 'no-store', what);
}

async function assertNoFiles(server: TestRoutes, what = ''): Promise<void> {
  await until(async () => (await readdir(join(server.dataDir, 'tmp'))).length === 0, `${what}: clean up`);
  assert.deepEqual(await readdir(join(server.dataDir, 'pictures')), [], what);
}

// ---- Uploads

test('an upload becomes a map, whatever name and type the client gives', async (t) => {
  const server = await start(t);
  const reply = await upload(server, png, { 'content-type': 'text/html' }, '  Cave of <b>Ünfug</b>? ');
  assert.deepEqual([reply.status, json(reply)], [200, { mapId: 'new-map' }]);
  assert.equal(server.added[0]?.name, 'Cave of <b>Ünfug</b>?');
  assert.equal(server.added[0]?.picture.widthPx, 300);
  assert.deepEqual(await readdir(join(server.dataDir, 'tmp')), []);
  assert.deepEqual(server.lines, []);
});

test('every refused upload gets its answer, closes the connection and leaves no files', async (t) => {
  const server = await start(t);
  const { port, cookie, origin } = server;
  const path = '/api/maps?name=Cave';
  const gif = await paint(9, 9, () => [1, 2, 3]).gif().toBuffer();
  const wide = await paint(12001, 1, () => [1, 2, 3]).png().toBuffer();

  assert.equal((await send(port, 'POST', path, { headers: { cookie }, body: png })).status, 403);
  assert.equal((await send(port, 'POST', path, { headers: { cookie, origin: 'http://evil.test' }, body: png })).status, 403);
  assertRefused(await send(port, 'POST', path, { headers: { origin }, body: png }), 401, { error: 'signed-out' });
  for (const name of ['', '   ', 'x'.repeat(LIMITS.mapName + 1), 'a\nb']) {
    assertRefused(await upload(server, png, {}, name), 400, { error: 'bad-name' }, JSON.stringify(name));
  }
  assertRefused(await send(port, 'POST', '/api/maps', { headers: { origin, cookie }, body: png }), 400, { error: 'bad-name' });
  for (const [what, body] of [
    ['svg', '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'], ['gif', gif],
    ['text', 'only text here'], ['short', 'abc'], ['empty', ''],
  ] as const) {
    assertRefused(await upload(server, body, { 'content-type': 'image/png' }, 'map.png'), 415, { error: 'not-a-picture' }, what);
  }
  assertRefused(await upload(server, png.subarray(0, png.length >> 1)), 422, { error: 'damaged' });
  assertRefused(await upload(server, wide), 422, { error: 'too-many-pixels', widthPx: 12001, heightPx: 1 });
  assert.equal((await send(port, 'GET', '/api/maps', { headers: { cookie } })).status, 405);
  assert.deepEqual(server.added, []);
  await assertNoFiles(server);
  assert.deepEqual(server.lines, []);
});

test('too large is refused from Content-Length, and while counting', async (t) => {
  const server = await start(t);
  const declared = openUpload(server, { 'content-length': LIMITS.uploadBytes + 1 });
  declared.flushHeaders();
  assertRefused(await readReply(declared), 413, { error: 'too-large' });

  const chunked = openUpload(server);
  chunked.write(png);
  const reply = readReply(chunked);
  chunked.write(Buffer.alloc(LIMITS.uploadBytes)); // never ended
  assertRefused(await reply, 413, { error: 'too-large' });
  await assertNoFiles(server);
});

test('the map limit, a full disk and a failed save are refused', async (t) => {
  const full = await start(t, { canAddMap: () => false });
  assertRefused(await upload(full, png), 409, { error: 'limit' });
  for (const [error, status, code] of [
    [new Refused('limit'), 409, 'limit'], [new Refused('busy'), 503, 'busy'],
  ] as const) {
    const server = await start(t, { addMap: () => { throw error; } });
    assertRefused(await upload(server, png), status, { error: code });
    await assertNoFiles(server, code);
  }
  const unsaved = await start(t, { addMap: () => { throw new SaveFailed('disk'); } });
  assertRefused(await upload(unsaved, png), 507, { error: 'save-failed' });
  assert.equal((await readdir(join(unsaved.dataDir, 'pictures'))).length, 1, 'left for the sweep');
  assert.deepEqual(await readdir(join(unsaved.dataDir, 'tmp')), []);

  const server = await start(t);
  const real = await fs.statfs(server.dataDir);
  const mocked = mock.method(fs, 'statfs', async () => ({ ...real, bavail: 1, bsize: 4096 }));
  syncBuiltinESMExports();
  try {
    assertRefused(await upload(server, png), 507, { error: 'save-failed' });
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  await assertNoFiles(server);
});

test('a restore refuses uploads, and hears of the end of each one it let in', async (t) => {
  let restoring = true;
  let running = 0;
  const server = await start(t, {
    beginUpload() {
      if (restoring) return null;
      running += 1;
      return () => { running -= 1; };
    },
  });
  const large = openUpload(server, { 'content-length': LIMITS.uploadBytes });
  large.write(Buffer.alloc(1_000_000)); // never ended
  assertRefused(await readReply(large), 503, { error: 'busy' });
  await assertNoFiles(server);
  restoring = false;
  assert.equal((await upload(server, png)).status, 200);
  assertRefused(await upload(server, 'only text here'), 415, { error: 'not-a-picture' });
  await until(() => running === 0, 'both to end');
});

test('an unexpected error while adding the map keeps its files and tells nothing', async (t) => {
  const server = await start(t, { addMap: () => { throw new Error('SECRET detail'); } });
  const reply = await upload(server, png);
  assert.deepEqual([reply.status, reply.body.toString()], [500, 'Something went wrong']);
  assert.deepEqual(server.lines, ['A request failed: SECRET detail']);
  assert.equal((await readdir(join(server.dataDir, 'pictures'))).length, 1);
});

test('signing out during the upload stops it', async (t) => {
  let signedIn = true;
  const dataDir = join(await tempDir(t), 'data');
  const images = createImages(dataDir);
  t.after(() => images.close());
  const added: TestRoutes['added'] = [];
  const pictures = createPictureRoutes({
    tiles: deadTiles, art: new Map(), canAddMap: () => true, isLivePicture: () => false,
    uploads: createUploads({ dataDir, beginUpload: () => () => undefined }),
    addMap: () => { throw new Error('must not be called'); },
    images: {
      ...images,
      async prepare(file, signal) {
        const picture = await images.prepare(file, signal);
        signedIn = false;
        return picture;
      },
    },
  });
  const server = await startServer(t, {
    routes: [{ handle: (req, res, isDm, secure) => pictures.handle(req, res, () => signedIn && isDm(), secure) }],
  });
  assertRefused(await upload(server, png), 401, { error: 'signed-out' });
  await assertNoFiles({ ...server, dataDir, images, added });
});

test('an abort leaves no files, during the upload and during the job', async (t) => {
  let started = 0;
  const server = await start(t);
  const halfway = openUpload(server, { 'content-length': png.length });
  halfway.write(png.subarray(0, png.length >> 1));
  await until(async () => (await readdir(join(server.dataDir, 'tmp'))).length === 1, 'the upload');
  halfway.destroy();
  await assertNoFiles(server, 'halfway');

  const slow = await start(t);
  const prepare = slow.images.prepare.bind(slow.images);
  slow.images.prepare = (file, signal) => {
    started += 1;
    return prepare(file, signal);
  };
  const during = openUpload(slow);
  during.end(png);
  await until(() => started === 1, 'the job');
  during.destroy();
  await assertNoFiles(slow, 'during the job');
  assert.deepEqual([server.added, slow.added, server.lines, slow.lines], [[], [], [], []]);
  assert.equal((await upload(slow, png)).status, 200, 'the next upload works');
});

test('two uploads at once; a third is told to wait', async (t) => {
  const server = await start(t);
  const open = [openUpload(server), openUpload(server)];
  for (const req of open) req.write(png.subarray(0, 100));
  await until(async () => (await readdir(join(server.dataDir, 'tmp'))).length === 2, 'two uploads');
  assertRefused(await upload(server, png), 503, { error: 'busy' });
  const [first, second] = open;
  first?.destroy();
  await until(async () => (await readdir(join(server.dataDir, 'tmp'))).length === 1, 'one upload');
  assert.equal((await upload(server, png)).status, 200);
  second?.end(png.subarray(100));
  assert.equal(second && (await readReply(second)).status, 200);
});

test('an upload that goes silent is dropped after 30 s', async (t) => {
  const server = await start(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const req = openUpload(server);
  req.write(png.subarray(0, 100));
  const closed = new Promise((resolve) => req.on('close', resolve));
  while ((await filesIn(server.dataDir)).length === 0) await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(29_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(req.destroyed, false);
  t.mock.timers.tick(1_001);
  await closed;
  t.mock.timers.reset();
  await assertNoFiles(server);
});

// ---- Tiles

test('unknown, dead and malformed tile addresses give the same 404', async (t) => {
  const alive = newPictureId();
  const server = await start(t, { tiles: { ...deadTiles, get: async (id) => (id === alive ? JPEG : null) } });
  const good = await send(server.port, 'GET', `/tiles/${alive}`);
  assert.deepEqual([good.status, good.body], [200, JPEG]);
  const { date, connection, 'keep-alive': _keepAlive, 'content-security-policy': _csp, ...headers } = good.headers;
  assert.ok(date && connection);
  assert.deepEqual(headers, {
    'content-type': 'image/jpeg', 'content-length': String(JPEG.length), 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'strict-origin-when-cross-origin',
  });
  const head = await send(server.port, 'HEAD', `/tiles/${alive}`);
  assert.deepEqual([head.status, head.body.length], [200, 0]);

  const strip = ({ status, headers: h, body }: Reply): unknown => ({ status, headers: { ...h, date: '' }, body: body.toString() });
  const plain = strip(await send(server.port, 'GET', '/nothing-here'));
  for (const id of [newPictureId(), '', 'x', '../tiles', `${alive}/`, `${alive}x`, '%00', '..%2f..%2fcampaign.db', `${alive}%0a`]) {
    assert.deepEqual(strip(await send(server.port, 'GET', `/tiles/${id}`)), plain, id);
  }
});

test('8 tile requests of one client wait, more get 503, and clients take turns', async (t) => {
  const asked: string[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const server = await start(t, {
    tiles: { ...deadTiles, async get(id) {
      asked.push(id);
      await gate;
      return JPEG;
    } },
  });
  const get = (id: string, from: string): Promise<Reply> => send(server.port, 'GET', `/tiles/${id.padEnd(22, '_')}`, { from });
  const greedy: Promise<Reply>[] = [];
  for (let i = 0; i < 12; i += 1) greedy.push(get(`a${i}`, '127.0.0.1'));
  const [firstDone] = await Promise.all([
    until(() => asked.length === 4, 'four running'), new Promise((resolve) => setTimeout(resolve, 100)),
  ]);
  assert.equal(firstDone, undefined);
  const refused = await get('unknown', '127.0.0.1');
  assert.deepEqual([refused.status, refused.headers['retry-after']], [503, '1']);
  assert.ok(!asked.some((id) => id.startsWith('unknown')), 'decided before the id is looked up');
  const other = [get('b0', '127.0.0.2'), get('b1', '127.0.0.2')];
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  const replies = await Promise.all([...greedy, ...other]);
  assert.ok(replies.every((r) => r.status === 200));
  const places = asked.flatMap((id, i) => (id.startsWith('b') ? [i] : []));
  assert.deepEqual(places, [5, 7], asked.join(' '));
});

test('a client that leaves gives up its place in the queue', async (t) => {
  const asked: string[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const server = await start(t, {
    tiles: { ...deadTiles, async get(id) {
      asked.push(id);
      await gate;
      return JPEG;
    } },
  });
  const requests = Array.from({ length: 12 }, () => {
    const req = request({ host: '127.0.0.1', port: server.port, path: `/tiles/${newPictureId()}`, agent: false });
    req.on('error', () => undefined);
    req.end();
    return req;
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(asked.length, 4);
  for (const req of requests) req.destroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const next = send(server.port, 'GET', `/tiles/${newPictureId()}`);
  release();
  assert.equal((await next).status, 200);
  assert.equal(asked.length, 5);
});

// ---- The DM's pictures and token pictures

test('pictures need a sign-in and a live map, and anything else is the same 404', async (t) => {
  let live = true;
  const server = await start(t, { isLivePicture: () => live });
  assert.equal((await upload(server, png)).status, 200);
  const id = server.added[0]?.picture.pictureId ?? '';
  const { port, cookie } = server;
  const url = `/pictures/${id}/picture.jpg`;
  const get = (path: string, headers: Record<string, string> = { cookie }): Promise<Reply> => send(port, 'GET', path, { headers });
  const good = await get(url);
  assert.equal(good.status, 200);
  assert.deepEqual(good.body, await readFile(join(server.dataDir, 'pictures', id, 'picture.jpg')));
  assert.equal(good.headers['cache-control'], 'private, no-cache');
  assert.equal(good.headers['content-type'], 'image/jpeg');
  assert.equal(good.headers['cross-origin-resource-policy'], 'same-origin');
  const etag = String(good.headers.etag);
  assert.equal((await get(url, { cookie, 'if-none-match': etag })).status, 304);
  const thumb = await get(`/pictures/${id}/thumb.jpg`);
  assert.equal(thumb.status, 200);
  assert.notEqual(thumb.headers.etag, etag);

  const strip = ({ status, headers, body }: Reply): unknown => ({ status, headers: { ...headers, date: '' }, body: body.toString() });
  const plain = strip(await get('/nothing-here'));
  const refused: [string, Record<string, string>][] = [
    [url, {}], [url, { 'if-none-match': etag }], [url, { cookie: 'dmtk=wrong', 'if-none-match': etag }],
    [`/pictures/${newPictureId()}/picture.jpg`, { cookie }],
    ...['original', 'x.tiles', '../original', 'picture.jpg/', 'thumb.jpg%00'].map((f): [string, Record<string, string>] => [`/pictures/${id}/${f}`, { cookie }]),
    ...['..', '%2e%2e', '../pictures', 'x', `${id}%2f`].map((f): [string, Record<string, string>] => [`/pictures/${f}/picture.jpg`, { cookie }]),
  ];
  for (const [path, headers] of refused) assert.deepEqual(strip(await get(path, headers)), plain, path);
  live = false;
  assert.deepEqual(strip(await get(url, { cookie, 'if-none-match': etag })), plain, 'the map was deleted');
  live = true;
  await rm(join(server.dataDir, 'pictures', id), { recursive: true });
  assert.deepEqual(strip(await get(url)), plain, 'the file is gone');
  assert.equal((await send(port, 'POST', url, { headers: { cookie, origin: server.origin } })).status, 405);
});

test('token pictures come from the fixed list only', async (t) => {
  const dir = join(await tempDir(t), 'tokens');
  await mkdir(dir);
  for (const { id } of STARTER_TOKENS) await writeIn(dir, `${id}.svg`, `<svg>${id}</svg>`);
  await writeIn(dir, 'extra.svg', '<svg/>');
  const art = await loadArt(dir);
  assert.equal(art.size, STARTER_TOKENS.length);
  const { port } = await start(t, { art });
  const wolf = await send(port, 'GET', '/art/wolf.svg');
  assert.deepEqual([wolf.status, wolf.body.toString(), wolf.headers['content-type']], [200, '<svg>wolf</svg>', 'image/svg+xml']);
  assert.equal(wolf.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(wolf.headers['x-content-type-options'], 'nosniff');
  assert.equal((await send(port, 'GET', '/art/wolf.svg', { headers: { 'if-none-match': String(wolf.headers.etag) } })).status, 304);
  for (const id of ['extra', '../tokens/wolf', 'wolf%2e', '__proto__']) {
    assert.equal((await send(port, 'GET', `/art/${id}.svg`)).status, 404, id);
  }
  await rm(join(dir, 'wolf.svg'));
  await assert.rejects(loadArt(dir), /Cannot read .*wolf\.svg\. A token picture is missing/);
});
