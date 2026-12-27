import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { ClientRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createAuth } from '../../src/server/auth.ts';
import { Refused } from '../../src/server/campaign.ts';
import { SaveFailed } from '../../src/server/db.ts';
import { createHttp } from '../../src/server/http.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import type { OpenSound, SoundFiles } from '../../src/server/sound-files.ts';
import type { NewSound, SoundSource } from '../../src/server/sound-library.ts';
import { createSoundRoutes, parseRange } from '../../src/server/sounds-http.ts';
import type { SoundRoutesOptions } from '../../src/server/sounds-http.ts';
import { createUploads } from '../../src/server/upload-http.ts';
import { SOUND_LIMITS } from '../../src/shared/protocol.ts';
import type { SoundInfo } from '../../src/shared/protocol.ts';
import { filesIn, readReply, send, startServer, tempDir, until } from './pictures-helpers.ts';
import type { Reply, TestServer } from './pictures-helpers.ts';
import { chunk, format, riff, wav } from './sound-samples.ts';

const ADDRESS = 'a'.repeat(22);
const SOUND = 's'.repeat(22);
const INFO: SoundInfo = {
  id: SOUND, name: 'Rain', group: 'ambience', tags: [], durationMs: 5, videoId: null, volume: 100, loop: true, quick: null, missing: false,
};

interface Rig extends TestServer {
  dataDir: string; files: SoundFiles; added: NewSound[];
  /** Files that were opened and not closed again. */
  open: Set<OpenSound>;
  upload(body: Buffer | string, query?: string, headers?: Record<string, string>): Promise<Reply>;
}

/** Serves one sound of `size` bytes under ADDRESS and SOUND. */
async function start(
  t: TestContext, o: Partial<SoundRoutesOptions> & { size?: number; beginUpload?: () => (() => void) | null; from?: string } = {},
): Promise<Rig> {
  const dataDir = join(await tempDir(t), 'data');
  await mkdir(join(dataDir, 'sounds'), { recursive: true });
  const fileId = 'f'.repeat(22);
  await writeFile(join(dataDir, 'sounds', fileId), Buffer.from(Array.from({ length: o.size ?? 1000 }, (_, i) => i % 251)));
  const files = createSoundFiles(dataDir, dataDir);
  const open = new Set<OpenSound>();
  const added: NewSound[] = [];
  const source: SoundSource = { kind: 'file', fileId, format: 'ogg', durationMs: 5 };
  const routes = createSoundRoutes({
    uploads: createUploads({ dataDir, beginUpload: o.beginUpload ?? (() => () => undefined) }),
    files: {
      ...files,
      async open(s) {
        const sound = await files.open(s);
        if (!sound) return null;
        open.add(sound);
        const { file } = sound;
        const close = file.close.bind(file);
        file.close = () => {
          open.delete(sound);
          return close();
        };
        return sound;
      },
    },
    sounds: {
      library: () => ({ library: 'v1', sounds: [INFO] }),
      byAddress: (address) => (address === ADDRESS ? source : null), byId: (id) => (id === SOUND ? source : null),
    },
    addSound(sound) {
      added.push(sound);
      return 'new-sound';
    },
    ...o,
  });
  const server = await startServer(t, { routes: [routes] });
  return {
    ...server, dataDir, files, open, added,
    upload: (body, query = 'name=Rain&group=music&tags=', headers = {}) =>
      send(server.port, 'POST', `/api/sounds?${query}`, {
        headers: { origin: server.origin, cookie: server.cookie, ...headers }, body,
      }),
  };
}
const json = (reply: Reply): unknown => JSON.parse(reply.body.toString());

/** Nothing but the sound that was there. */
async function assertNoFiles(r: Rig, what = ''): Promise<void> {
  await until(async () => (await filesIn(r.dataDir)).length === 1, `${what}: clean up`);
}

// ---- Uploads

test('an upload becomes a sound', async (t) => {
  const r = await start(t);
  const reply = await r.upload(wav(1500), 'name=%20Tavern%20<b>%20&group=ambience&tags=calm,%20Inn%20,,inn', { 'content-type': 'text/html' });
  assert.deepEqual([reply.status, json(reply)], [200, { soundId: 'new-sound' }]);
  const [sound] = r.added;
  assert.ok(sound?.source.kind === 'file');
  assert.deepEqual([sound.name, sound.group, sound.tags, sound.source.format, sound.source.durationMs],
    ['Tavern <b>', 'ambience', ['calm', 'Inn'], 'wav', 1500]);
  assert.ok((await readdir(join(r.dataDir, 'sounds'))).includes(sound.source.fileId));
  assert.deepEqual(await readdir(join(r.dataDir, 'tmp')), []);
});

test('every refused upload gets its answer and leaves no files', async (t) => {
  const r = await start(t);
  const refused = async (reply: Promise<Reply>, status: number, body: object): Promise<void> => {
    const got = await reply;
    assert.deepEqual([got.status, json(got)], [status, body]);
    assert.equal(got.headers.connection, 'close');
  };
  const good = wav(100);
  assert.equal((await r.upload(good, undefined, { origin: 'http://evil.test' })).status, 403);
  await refused(r.upload(good, undefined, { cookie: '' }), 401, { error: 'signed-out' });
  for (const name of ['', 'x'.repeat(41), 'a%0Ab']) {
    await refused(r.upload(good, `name=${name}&group=music`), 400, { error: 'bad-name' });
  }
  for (const rest of ['', '&group=noise', '&group=music&tags=a%0Ab', `&group=music&tags=${'x'.repeat(21)}`,
    `&group=music&tags=${Array.from({ length: 11 }, (_, i) => i).join()}`]) {
    await refused(r.upload(good, `name=Rain${rest}`), 400, { error: 'bad-request' });
  }
  for (const body of ['', 'abc', 'only text here', '\x89PNG\r\n\x1a\n and more']) {
    await refused(r.upload(body), 415, { error: 'not-a-sound' });
  }
  await refused(r.upload(good.subarray(0, 400)), 422, { error: 'damaged' });
  await refused(r.upload(riff(format(), chunk('data', Buffer.alloc(60_501 * 8))), 'name=x&group=effect'),
    422, { error: 'too-long', durationMs: 60_501 });
  await refused(r.upload(good, undefined, { 'content-length': String(SOUND_LIMITS.bytes + 1) }), 413, { error: 'too-large' });
  assert.deepEqual(r.added, []);
  await assertNoFiles(r);
  assert.equal((await r.upload(wav(60_500), 'name=x&group=effect')).status, 200);
  assert.deepEqual(r.lines, []);
});

test('a full library, a restore and a failed save', async (t) => {
  const full = await start(t, {
    sounds: { library: () => ({ library: '', sounds: Array<SoundInfo>(500).fill(INFO) }), byAddress: () => null, byId: () => null },
  });
  assert.deepEqual(json(await full.upload(wav(100))), { error: 'limit' });
  for (const [code, status] of [['limit', 409], ['busy', 503]] as const) {
    const r = await start(t, { addSound: () => { throw new Refused(code); } });
    const reply = await r.upload(wav(100));
    assert.deepEqual([reply.status, json(reply)], [status, { error: code }]);
    await assertNoFiles(r, code);
  }
  const restoring = await start(t, { beginUpload: () => null });
  assert.equal((await restoring.upload(wav(100))).status, 503);
  const unsaved = await start(t, { addSound: () => { throw new SaveFailed('disk'); } });
  const reply = await unsaved.upload(wav(100));
  assert.deepEqual([reply.status, json(reply)], [507, { error: 'save-failed' }]);
  assert.equal((await filesIn(unsaved.dataDir)).length, 2, 'left for the sweep');
});

test('an abort halfway leaves no row and no file', async (t) => {
  let running = 0;
  const r = await start(t, {
    beginUpload() {
      running += 1;
      return () => { running -= 1; };
    },
  });
  const req = request({
    host: '127.0.0.1', port: r.port, method: 'POST', path: '/api/sounds?name=x&group=music', agent: false,
    headers: { origin: r.origin, cookie: r.cookie },
  });
  req.on('error', () => undefined);
  req.write(wav(5000).subarray(0, 20_000));
  await until(async () => (await readdir(join(r.dataDir, 'tmp')).catch(() => [])).length === 1, 'the start');
  req.destroy();
  await until(() => running === 0, 'the end');
  await assertNoFiles(r);
  assert.deepEqual([r.added, r.lines], [[], []]);
});

// ---- Audio

test('ranges', () => {
  const whole = (header?: string): void => assert.equal(parseRange(header, 1000), null, header);
  assert.deepEqual(parseRange('bytes=0-', 1000), { from: 0, to: 999 });
  assert.deepEqual(parseRange('bytes=900-2000', 1000), { from: 900, to: 999 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { from: 900, to: 999 });
  assert.deepEqual(parseRange('bytes=-5000', 1000), { from: 0, to: 999 });
  assert.deepEqual(parseRange('bytes=7-7', 1000), { from: 7, to: 7 });
  for (const header of ['bytes=1000-', 'bytes=-0', `bytes=${'9'.repeat(400)}-`]) assert.equal(parseRange(header, 1000), 'none', header);
  for (const header of [undefined, '', 'bytes=5-2', 'bytes=0-1,5-6', 'items=0-5', 'bytes=-', 'bytes=a-b', 'bytes=1-2x']) whole(header);
});

test('audio answers: whole, in parts, and none', async (t) => {
  const r = await start(t);
  const path = `/sound/${ADDRESS}`;
  const get = (range?: string, method = 'GET', extra = {}): Promise<Reply> =>
    send(r.port, method, path, { headers: { ...(range ? { range } : {}), ...extra } });
  const all = await get();
  assert.deepEqual([all.status, all.body.length], [200, 1000]);
  const { date: _date, connection: _connection, 'content-security-policy': _csp, ...headers } = all.headers;
  assert.deepEqual(headers, {
    'content-type': 'audio/ogg', 'content-length': '1000', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin', 'cache-control': 'private, max-age=86400, immutable',
    'referrer-policy': 'strict-origin-when-cross-origin',
  });
  const part = await get('bytes=900-2000');
  assert.deepEqual([part.status, part.headers['content-range'], part.headers['content-length']], [206, 'bytes 900-999/1000', '100']);
  assert.deepEqual(part.body, all.body.subarray(900));
  const none = await get('bytes=1000-');
  assert.deepEqual([none.status, none.headers['content-range']], [416, 'bytes */1000']);
  assert.equal((await get('bytes=0-1,5-6')).status, 200);
  assert.equal((await get('bytes=0-1', 'GET', { 'if-range': '"x"' })).status, 200);
  const head = await get('bytes=0-1', 'HEAD');
  assert.deepEqual([head.status, head.headers['content-length'], head.body.length], [200, '1000', 0]);
  assert.equal(r.open.size, 0, 'every file is closed');
  const wrong = await send(r.port, 'POST', path, { headers: { origin: r.origin } });
  assert.equal(wrong.status, 405);
});

test('strangers get the same 404 for everything that is not theirs', async (t) => {
  const r = await start(t);
  const { origin: _origin, cookie } = r;
  const answers = await Promise.all([
    '/sound/' + 'b'.repeat(22), '/sound/x', '/sound/', `/sound/${ADDRESS}/`, '/api/sounds', `/api/sounds/${SOUND}/file`,
    `/api/sounds/${'b'.repeat(22)}/file`, '/api/sounds/', '/api/sounds/x', '/tiles/no', '/sounds',
  ].map((path) => send(r.port, 'GET', path)));
  for (const { status, body, headers } of answers) {
    assert.deepEqual([status, body.toString(), { ...headers, date: '' }], [404, 'Not found', { ...answers[0]?.headers, date: '' }]);
  }
  const library = await send(r.port, 'GET', '/api/sounds', { headers: { cookie } });
  assert.deepEqual([library.status, json(library), library.headers['cache-control']], [200, { library: 'v1', sounds: [INFO] }, 'no-store']);
  const listen = await send(r.port, 'GET', `/api/sounds/${SOUND}/file`, { headers: { cookie, range: 'bytes=0-9' } });
  assert.deepEqual([listen.status, listen.body.length, listen.headers['cache-control']], [206, 10, 'private, no-cache']);
});

/** A client that asks and then reads nothing. */
async function stuck(port: number, path: string): Promise<ClientRequest> {
  const req = request({ host: '127.0.0.1', port, path, agent: false });
  req.on('error', () => undefined);
  req.end();
  await once(req, 'response');
  return req;
}

test('an answer that is broken off or moves no bytes for a while closes its file', async (t) => {
  const r = await start(t, { size: 30_000_000, silenceMs: 300 });
  const gone = await stuck(r.port, `/sound/${ADDRESS}`);
  assert.equal(r.open.size, 1);
  gone.destroy();
  await until(() => r.open.size === 0, 'the file to close after an abort');
  const slow = await stuck(r.port, `/sound/${ADDRESS}`);
  const started = Date.now();
  await until(() => r.open.size === 0, 'the file to close after a silence');
  assert.ok(Date.now() - started >= 250);
  slow.destroy();
  assert.deepEqual(r.lines, []);
});

test('16 answers at once for each address, decided before the address is looked up; none for the own computer', async (t) => {
  const dataDir = join(await tempDir(t), 'data');
  await mkdir(join(dataDir, 'sounds'), { recursive: true });
  const fileId = 'f'.repeat(22);
  await writeFile(join(dataDir, 'sounds', fileId), Buffer.alloc(30_000_000));
  const source: SoundSource = { kind: 'file', fileId, format: 'mp3', durationMs: 5 };
  const routes = createSoundRoutes({
    uploads: createUploads({ dataDir, beginUpload: () => null }), files: createSoundFiles(dataDir, dataDir),
    sounds: { library: () => ({ library: '', sounds: [] }), byAddress: (a) => (a === ADDRESS ? source : null), byId: () => null },
    addSound: () => '',
  });
  const handler = createHttp({
    files: new Map(), auth: createAuth('918273', null), routes: [routes], saveDevices: async () => undefined,
    closeDevice: () => undefined, tlsPort: () => null, log: () => undefined,
  });
  let from = '192.168.1.31';
  const server = createServer((req, res) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: from });
    handler.handle(req, res, false);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  const status = async (address: string): Promise<number> => (await send(port, 'HEAD', `/sound/${address}`)).status;

  const waiting: ClientRequest[] = [];
  for (let i = 0; i < 16; i += 1) waiting.push(await stuck(port, `/sound/${ADDRESS}`));
  assert.deepEqual([await status(ADDRESS), await status('b'.repeat(22))], [503, 503]);
  from = '192.168.1.32';
  assert.deepEqual([await status(ADDRESS), await status('b'.repeat(22))], [200, 404]);
  for (let i = 16; i < 128; i += 1) {
    from = `192.168.1.${100 + Math.floor(i / 16)}`;
    waiting.push(await stuck(port, `/sound/${ADDRESS}`));
  }
  from = '192.168.1.33';
  assert.equal(await status(ADDRESS), 503, '128 in total');
  from = '127.0.0.1';
  assert.equal(await status(ADDRESS), 200);
  for (const req of waiting) req.destroy();
  from = '192.168.1.31';
  await until(async () => (await status(ADDRESS)) === 200, 'the places to be free again');
});

test('an unfinished request leaves no upload behind', async (t) => {
  const r = await start(t);
  const req = request({
    host: '127.0.0.1', port: r.port, method: 'POST', path: '/api/sounds?name=x&group=music', agent: false,
    headers: { origin: r.origin, cookie: r.cookie },
  });
  req.on('error', () => undefined);
  req.write('not a sound at all'); // never ended
  assert.equal((await readReply(req)).status, 415);
  await assertNoFiles(r);
});
