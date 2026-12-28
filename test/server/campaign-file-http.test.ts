/** The addresses of the campaign file, a whole move from one app to another, and a kill at every step. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, readdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAuth } from '../../src/server/auth.ts';
import { TooManyPlayers } from '../../src/server/campaign-export.ts';
import type { CampaignExport } from '../../src/server/campaign-export.ts';
import { createCampaignFileRoutes } from '../../src/server/campaign-file-http.ts';
import type { CampaignFileRoutesOptions } from '../../src/server/campaign-file-http.ts';
import { FileRefused } from '../../src/server/campaign-file.ts';
import { readMaps, readState, Refused } from '../../src/server/campaign.ts';
import { SaveFailed } from '../../src/server/db.ts';
import { createUploads } from '../../src/server/upload-http.ts';
import type { CampaignFileInfo, ErrorCode, ImportInfo } from '../../src/shared/protocol.ts';
import { busyCampaign, house, openHouse, packHeader } from './campaign-file-rig.ts';
import { join6, openDm, openPhone, openTable, startApp } from './helpers.ts';
import type { TestApp } from './helpers.ts';
import { CODE, readReply, send, startServer, tempDir, until } from './pictures-helpers.ts';
import type { Reply, TestServer } from './pictures-helpers.ts';

const HOME = '/api/campaign-file';
const INFO: CampaignFileInfo = { bytes: 5, sounds: 0, missingPictures: 0, mapsLeftOut: 0, freeBytes: 9, players: 1, needsPassword: false };
const IMPORT: ImportInfo = { importId: 'i'.repeat(22), madeAt: '2026-05-03T19:40:00Z', maps: 1, tokens: 2, handouts: 3, scenes: 4 };
const json = (reply: Reply): unknown => JSON.parse(reply.body.toString());

interface Rig extends TestServer { jobs: number; forgotten: string[]; signOut(): void; post(path: string, body?: Buffer | string): Promise<Reply> }
/** Only the routes, with an export and an import that do what the test says. */
async function routes(t: TestContext, o: Partial<CampaignFileRoutesOptions> & { file?: Partial<CampaignExport>; joinJob?: boolean } = {}): Promise<Rig> {
  const dataDir = await tempDir(t);
  const auth = createAuth(CODE, null);
  const forgotten: string[] = [];
  const beginJob = (): (() => void) => {
    rig.jobs += 1;
    return () => { rig.jobs -= 1; };
  };
  const server = await startServer(t, {
    auth, routes: [createCampaignFileRoutes({
      dataDir, uploads: createUploads({ dataDir, beginUpload: beginJob }),
      campaignExport: { info: async () => INFO, open: async () => ({ bytes: 5, body: Readable.from([Buffer.from('hello')]) }), ...o.file },
      imports: { take: async () => IMPORT, forget: async (id) => void forgotten.push(id) },
      beginJob, whyNoImport: () => null, auth, access: { needsConfirm: () => false }, ...o,
    })],
  });
  const rig: Rig = {
    ...server, jobs: 0, forgotten,
    signOut() {
      const device = auth.check(server.cookie, false);
      assert.ok('id' in device);
      auth.remove(device.id);
    },
    post: (path, body = '') => send(server.port, 'POST', path, { headers: { origin: server.origin, cookie: server.cookie }, body }),
  };
  return rig;
}

test('an export is a download that nothing keeps, and only for a signed-in DM who asks from the page', async (t) => {
  const r = await routes(t);
  const reply = await r.post(`${HOME}/export`);
  assert.deepEqual([reply.status, reply.body.toString(), reply.headers['content-length']], [200, 'hello', '5']);
  assert.match(reply.headers['content-disposition'] ?? '', /^attachment; filename="campaign-\d{4}-\d\d-\d\d\.dmtoolkit"$/);
  assert.deepEqual([reply.headers['cache-control'], reply.headers['cross-origin-resource-policy'], reply.headers['x-content-type-options']],
    ['no-store', 'same-origin', 'nosniff']);
  assert.match(String(reply.headers['content-security-policy']), /form-action 'self'/);
  const { origin, cookie, port } = r;
  const status = async (method: string, path: string, headers: Record<string, string>): Promise<number> =>
    (await send(port, method, path, { headers })).status;
  const signedOut = await send(port, 'POST', `${HOME}/export`, { headers: { origin } });
  assert.deepEqual([signedOut.status, signedOut.body.toString()], [401, 'This device needs to sign in again. Go back and try again.']);
  assert.equal(await status('POST', `${HOME}/export`, { cookie }), 403);
  assert.equal(await status('POST', `${HOME}/export`, { cookie, origin: 'http://evil.example' }), 403);
  for (const method of ['GET', 'HEAD', 'PUT']) assert.equal(await status(method, `${HOME}/export`, { cookie }), 405);
  for (const path of [HOME, `${HOME}/info`, `${HOME}/export`, `${HOME}/x`]) assert.equal(await status('GET', path, {}), 404, path);
  assert.equal(await status('POST', HOME, { origin }), 401);
  assert.deepEqual(json(await send(port, 'GET', `${HOME}/info`, { headers: { cookie } })), INFO);
  await until(() => r.jobs === 0, 'the jobs to end');
});

test('one export at a time, none during a restore, and refusals are words that a person can read', async (t) => {
  let answer: () => Promise<{ bytes: number; body: Readable }> = () => new Promise(() => undefined);
  const r = await routes(t, { file: { open: () => answer() } });
  const first = request({ port: r.port, host: '127.0.0.1', method: 'POST', path: `${HOME}/export`, headers: { origin: r.origin, cookie: r.cookie } });
  first.on('error', () => undefined);
  first.end();
  await until(() => r.jobs === 1, 'the first');
  assert.equal((await r.post(`${HOME}/export`)).status, 409);
  first.destroy();

  const other = await routes(t, { file: { open: () => answer() } });
  for (const [error, status] of [[new Refused('limit'), 413], [new Refused('file-missing'), 409], [new SaveFailed('x'), 507], [new Error('x'), 500]] as const) {
    answer = () => Promise.reject(error);
    const reply = await other.post(`${HOME}/export`);
    assert.deepEqual([reply.status, reply.headers['content-type'], reply.headers['content-disposition']], [status, 'text/plain; charset=utf-8', undefined]);
  }
  answer = () => Promise.reject(new TooManyPlayers());
  assert.match((await other.post(`${HOME}/export`)).body.toString(), /^A file can hold 100 players\. Delete some first\./);
  await until(() => other.jobs === 0, 'no job is left');

  const restoring = await routes(t, { beginJob: () => null });
  assert.equal((await restoring.post(`${HOME}/export`)).status, 409);
  assert.equal((await send(restoring.port, 'GET', `${HOME}/info`, { headers: { cookie: restoring.cookie } })).status, 503);
});

test('an export whose device signs out while the campaign is read does not begin', async (t) => {
  let isClosed = false;
  const r = await routes(t, {
    signedInMs: 60_000, // the watch is too slow for this
    file: {
      async open() {
        r.signOut();
        const body = new Readable({ read: () => undefined });
        body.once('close', () => { isClosed = true; });
        return { bytes: 5, body };
      },
    },
  });
  const reply = await r.post(`${HOME}/export`);
  assert.deepEqual([reply.status, reply.headers['content-disposition'], reply.headers['content-type']], [401, undefined, 'text/plain; charset=utf-8']);
  await until(() => isClosed && r.jobs === 0, 'the file and the job to end');
});

/** Sends the first bytes and nothing more until `next` is called. */
function endless(): { body: Readable; ended: Promise<unknown> } {
  const body = new Readable({ read: () => undefined });
  body.push(Buffer.alloc(1000));
  return { body, ended: new Promise((resolve) => body.once('close', resolve)) };
}
test('an export ends with the sign-in of its device, when nothing moves, and when a file is gone', async (t) => {
  async function begin(o: Parameters<typeof routes>[1], body: Readable): Promise<{ r: Rig; res: IncomingMessage; cut: Promise<unknown> }> {
    const r = await routes(t, { ...o, file: { open: async () => ({ bytes: 1e6, body }) } });
    const req = request({ port: r.port, host: '127.0.0.1', method: 'POST', path: `${HOME}/export`, headers: { origin: r.origin, cookie: r.cookie } });
    req.on('error', () => undefined);
    req.end();
    const [res] = (await once(req, 'response')) as [IncomingMessage];
    const cut = new Promise((resolve) => res.once('close', resolve));
    res.on('error', () => undefined).resume();
    return { r, res, cut };
  }
  for (const what of ['signed out', 'silent', 'failed'] as const) {
    const { body, ended } = endless();
    body.on('error', () => undefined);
    const { r, res, cut } = await begin(what === 'silent' ? { silenceMs: 100 } : { signedInMs: 20 }, body);
    if (what === 'signed out') r.signOut();
    if (what === 'failed') body.destroy(new Error('A file of the campaign is gone.'));
    await Promise.all([cut, ended]);
    assert.equal(res.complete, false, what);
    await until(() => r.jobs === 0, `${what}: the job ends`);
  }
});

test('each refusal of an upload has its status, and nothing is read or kept', async (t) => {
  let why: ErrorCode | null = null;
  let free = 1e12;
  let refusal: FileRefused | null = null;
  let r = await routes(t, {
    whyNoImport: () => why, free: async () => free,
    imports: { take: () => (refusal ? Promise.reject(refusal) : Promise.resolve(IMPORT)), forget: async () => undefined },
  });
  const good = packHeader(Buffer.from('{}'));
  const reply = async (body: Buffer | string = good): Promise<unknown[]> => {
    const got = await r.post(HOME, body);
    return [got.status, json(got)];
  };
  assert.deepEqual(await reply(), [200, IMPORT]);
  assert.deepEqual(await reply(Buffer.from('PK\x03\x04 and more than sixteen bytes')), [415, { error: 'not-ours' }]);
  assert.deepEqual(await reply(''), [415, { error: 'not-ours' }]);
  for (const [code, status] of [['not-ours', 415], ['damaged', 422], ['newer', 422]] as const) {
    refusal = new FileRefused(code);
    assert.deepEqual(await reply(), [status, { error: code }]);
  }
  refusal = null;
  for (const code of ['table-locked', 'busy'] as const) {
    why = code;
    assert.deepEqual(await reply(), [409, { error: code }]);
  }
  why = null;
  free = 2 * good.length - 1;
  assert.deepEqual(await reply(), [507, { error: 'no-space', needBytes: 2 * good.length, freeBytes: free }]);
  free = 1e12;
  const tooLarge = request({
    port: r.port, host: '127.0.0.1', method: 'POST', path: HOME, agent: false,
    headers: { origin: r.origin, cookie: r.cookie, 'content-length': 2 * 1024 ** 3 + 1 },
  });
  tooLarge.on('error', () => undefined);
  tooLarge.write('DMTKCAMP');
  assert.equal((await readReply(tooLarge)).status, 413);
  tooLarge.destroy();
  // The device signs out while its file is checked: the file does not wait for anybody.
  r = await routes(t, {
    imports: {
      async take() {
        r.signOut();
        return IMPORT;
      },
      forget: async (id) => void forgotten.push(id),
    },
  });
  const forgotten: string[] = [];
  assert.deepEqual(await reply(), [401, { error: 'signed-out' }]);
  assert.deepEqual(forgotten, [IMPORT.importId]);
});

const ASSETS = fileURLToPath(new URL('../../assets', import.meta.url));
const realApp = (t: TestContext): Promise<TestApp> => startApp(t, { images: undefined, assetsDir: ASSETS });

test('a campaign moves to another app, without a word to its table and phones before that', { timeout: 60_000 }, async (t) => {
  const from = await realApp(t);
  const cookie = await join6(from.port);
  const dm = await openDm(from.port, cookie);
  const add = await dm.send({
    name: 'token.add', mapId: dm.dm.open.id, kind: 'player', art: 'fighter', text: 'Kira', label: '', size: 'medium', count: 1,
    near: { col: 3, row: 3 }, hp: 20, rules: null, player: null,
  });
  assert.ok(add.ok);
  const headers = { cookie, origin: `http://127.0.0.1:${from.port}` };
  const file = await send(from.port, 'POST', `${HOME}/export`, { headers });
  assert.equal(file.status, 200);

  const to = await realApp(t);
  const ownCookie = await join6(to.port);
  const own = { cookie: ownCookie, origin: `http://127.0.0.1:${to.port}` };
  const other = await openDm(to.port, ownCookie);
  const table = await openTable(to.port);
  const phone = await openPhone(to.port);
  const heard = (): number => table.messages.length + phone.messages.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const before = heard();
  const upload = (): Promise<Reply> => send(to.port, 'POST', HOME, { headers: own, body: file.body });
  const first = json(await upload()) as ImportInfo;
  assert.deepEqual([first.maps, first.tokens], [1, 1]);
  assert.ok((await other.send({ name: 'campaign.import-forget', importId: first.importId })).ok);
  assert.deepEqual(await other.send({ name: 'campaign.import', importId: first.importId }), { ok: false, error: 'unknown-import' });
  assert.equal((await send(to.port, 'POST', `${HOME}/export`, { headers: own })).status, 200);
  assert.ok((await other.send({ name: 'table.lock', locked: true })).ok);
  assert.deepEqual([await upload().then((reply) => [reply.status, json(reply)])], [[409, { error: 'table-locked' }]]);
  assert.ok((await other.send({ name: 'table.lock', locked: false })).ok);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(heard(), before, 'table and phone hear nothing');
  for (const path of [`${HOME}/info`, HOME, '/api/nothing']) {
    const reply = await send(to.port, 'GET', path, { headers: { cookie: phone.cookie } });
    assert.deepEqual([reply.status, reply.body.toString()], [404, 'Not found'], path);
  }

  const { importId } = json(await upload()) as ImportInfo;
  assert.deepEqual(await other.send({ name: 'campaign.import', importId }), { ok: true, count: 0 });
  assert.deepEqual(other.dm.open.tokens.map(({ name }) => name), ['Kira']);
  assert.ok(other.messages.some((m) => m.t === 'view' && m.view.role === 'dm' && m.view.importing));
  assert.equal(other.dm.backups[0]?.reason, 'before-import');
  await until(() => table.table.tokens[0]?.label === 'Kira', 'the table to have it');
  const tile = table.table.map.tiles.find((id) => id !== null) ?? '';
  assert.equal((await send(to.port, 'GET', `/tiles/${tile}`)).status, 200);
  assert.ok(!to.lines.join('\n').includes('Kira'), to.lines.join('\n'));
  assert.ok((await other.send({ name: 'backup.restore', backupId: other.dm.backups[0].id })).ok);
  assert.deepEqual(other.dm.open.tokens, []);
});

test('a kill at any step of an import leaves the old or the new campaign, whole, with its pictures', { timeout: 120_000 }, async (t) => {
  const file = join(await tempDir(t), 'x.dmtoolkit');
  await writeFile(file, await (await house(t, busyCampaign)).export());
  const old = await house(t);
  old.db.close();
  const steps = ['waiting', '30', '80', 'copied', 'checked', 'backed-up', 'closed', 'replaced'];
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let step = steps[next++]; step; step = steps[next++]) {
      const dataDir = join(await tempDir(t), 'data');
      await cp(old.dataDir, dataDir, { recursive: true });
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
        fileURLToPath(new URL('./campaign-file-child.ts', import.meta.url)), dataDir, file, step], { stdio: 'inherit' });
      const [, signal] = await once(child, 'exit');
      assert.equal(signal, 'SIGKILL', step);
      // As at the start of the app.
      const now = await openHouse(t, dataDir, () => assert.fail('a new campaign'));
      const inUse = now.db.filesInUse();
      assert.ok(inUse);
      await now.images.sweep(inUse);
      await now.soundFiles.sweep(inUse.soundIds);
      const names = readMaps(now.db.sql).map(({ name }) => name);
      assert.deepEqual(names, step === 'replaced' ? ['The inn', 'Cave'] : ['Own map'], step);
      for (const { picture, play } of readState(now.db.sql, []).maps) {
        assert.ok(await now.images.has(picture.pictureId), step);
        if (play) assert.ok((await now.images.cleanTile(picture.pictureId, play.gridId, 0)).length > 0, step);
      }
      const pictures = (await readdir(join(dataDir, 'pictures'))).length;
      assert.equal(pictures, step === 'replaced' ? 5 : 1, `${step}: no other pictures`);
      assert.deepEqual(await readdir(join(dataDir, 'tmp')), [], step);
      assert.ok(!(await readdir(dataDir)).includes('campaign.db.new'), step);
    }
  }));
});
