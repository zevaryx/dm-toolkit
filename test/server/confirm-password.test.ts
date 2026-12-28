/** The password again before a campaign is exported or imported. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AppOptions } from '../../src/server/app.ts';
import { createAuth } from '../../src/server/auth.ts';
import { createAccess } from '../../src/server/access.ts';
import { createCampaignFileRoutes } from '../../src/server/campaign-file-http.ts';
import { makePassword } from '../../src/server/password.ts';
import { CONFIRM_MS } from '../../src/shared/access.ts';
import type { ImportInfo } from '../../src/shared/protocol.ts';
import { GUEST, OTHER, PASSWORD, PUBLIC_HOST, PUBLIC_URL, atHome, keyIn, pretend, quickHash, start, startPublic, throughProxy } from './access-rig.ts';
import type { Ask } from './access-rig.ts';
import { CODE, cookieOf, join6, openDm, until } from './helpers.ts';
import type { Reply, TestApp } from './helpers.ts';
import { createUploads } from '../../src/server/upload-http.ts';
import { readReply, send, startServer, tempDir } from './pictures-helpers.ts';

const HOME = '/api/campaign-file';
const NOT_CONFIRMED = [403, { error: 'confirm-password' }];
/** Taken by nobody, but only a confirmed device is told so. */
const NOT_OURS = [415, { error: 'not-ours' }];
const errorOf = (reply: Reply): unknown[] => [reply.status, JSON.parse(reply.body).error];
const confirm = (ask: Ask, cookie: string, password: unknown = PASSWORD): Promise<Reply> =>
  ask('POST', '/api/confirm', { cookie, body: { password } });
const signIn = async (ask: Ask, password = PASSWORD): Promise<string> =>
  cookieOf(await ask('POST', '/api/join', { body: { password, remember: true } }));
const setPassword = async (ask: Ask, cookie: string, current: string | null, next: string): Promise<string> => {
  const reply = await ask('POST', '/api/password', { cookie, body: { current, next } });
  assert.equal(reply.status, 200, reply.body);
  return cookieOf(reply);
};
const exportStatus = async (ask: Ask, cookie: string): Promise<number> =>
  (await ask('POST', `${HOME}/export`, { cookie })).status;
const upload = async (ask: Ask, cookie: string): Promise<unknown[]> => {
  const reply = await ask('POST', HOME, { cookie, body: 'not a campaign, and longer than its first bytes' });
  return [reply.status, JSON.parse(reply.body)];
};
/** An export and an upload are over a moment after their answer. */
const waitFor = async (status: number, ask: Ask, cookie: string): Promise<void> => {
  for (let tries = 0; (await upload(ask, cookie))[0] !== status; tries += 1) assert.ok(tries < 200, `an upload that gets ${status}`);
};
const exportsNow = async (ask: Ask, cookie: string): Promise<void> => {
  await waitFor(415, ask, cookie);
  assert.equal(await exportStatus(ask, cookie), 200);
};
const needsPassword = async (ask: Ask, cookie: string): Promise<unknown> =>
  JSON.parse((await ask('GET', `${HOME}/info`, { cookie })).body).needsPassword;

interface Rig { app: TestApp; home: Ask; cookie: string; clock: { now: number } }
/** With a password, the cookie of whoever set it, and a clock that stands still. */
async function withPassword(t: TestContext, extra: Partial<AppOptions> = {}): Promise<Rig> {
  const clock = { now: 1000 };
  const app = await start(t, { confirmClock: () => clock.now, ...extra });
  const home = atHome(app.port);
  return { app, home, cookie: await setPassword(home, await join6(app.port), null, PASSWORD), clock };
}

test('without a password nothing changes, and there is nothing to confirm', async (t) => {
  const app = await start(t);
  const home = atHome(app.port);
  const cookie = await join6(app.port);
  assert.equal(await needsPassword(home, cookie), false);
  assert.deepEqual(await upload(home, cookie), NOT_OURS);
  await exportsNow(home, cookie);
  assert.deepEqual(errorOf(await confirm(home, cookie)), [409, 'stale']);
});

test('with a password: refused, confirmed for 5 minutes, and refused again', async (t) => {
  const { app, home, cookie, clock } = await withPassword(t);
  const refused = async (): Promise<void> => {
    assert.equal(await needsPassword(home, cookie), true);
    assert.deepEqual(await upload(home, cookie), NOT_CONFIRMED);
    const reply = await home('POST', `${HOME}/export`, { cookie });
    assert.deepEqual([reply.status, reply.headers['content-type'], reply.headers['content-disposition'], reply.body],
      [403, 'text/plain; charset=utf-8', undefined, 'The app needs your password again before an export. Go back and try again.']);
  };
  await refused();
  const answer = await confirm(home, cookie);
  assert.deepEqual([answer.status, answer.body, answer.headers['set-cookie']], [200, '{"ok":true}', undefined]);
  clock.now += CONFIRM_MS - 1;
  assert.equal(await needsPassword(home, cookie), false);
  assert.deepEqual(await upload(home, cookie), NOT_OURS);
  await exportsNow(home, cookie);
  clock.now += 1;
  await refused();
  assert.equal(app.lines.some((line) => line.includes(PASSWORD)), false);
});

test('the refusal of an upload does not wait for its body', async (t) => {
  const { app, cookie } = await withPassword(t);
  const req = request({
    host: '127.0.0.1', port: app.port, method: 'POST', path: HOME, agent: false,
    headers: { origin: `http://127.0.0.1:${app.port}`, cookie, 'content-length': 1e9 },
  });
  req.on('error', () => undefined);
  req.write('DMTKCAMP');
  const reply = await readReply(req);
  assert.deepEqual([reply.status, JSON.parse(reply.body.toString())], NOT_CONFIRMED);
  req.destroy();
});

test('it counts for this sign-in only, and ends with it, with a new password and with a restart', async (t) => {
  const { app, home, cookie } = await withPassword(t);
  const other = await signIn(home);
  assert.equal((await confirm(home, cookie)).status, 200);
  assert.equal(await exportStatus(home, other), 403, 'the same address, another device');
  assert.equal((await home('POST', '/api/signout', { cookie })).status, 200);
  assert.equal(await exportStatus(home, cookie), 401);
  assert.deepEqual(errorOf(await confirm(home, cookie)), [401, 'signed-out']);
  assert.equal(await exportStatus(home, await signIn(home)), 403, 'a new sign-in starts anew');

  assert.equal((await confirm(home, other)).status, 200);
  const changed = await setPassword(home, other, PASSWORD, OTHER);
  assert.equal(await exportStatus(home, changed), 403);
  assert.deepEqual(errorOf(await confirm(home, changed)), [403, 'wrong-password'], 'the old one');
  assert.equal((await confirm(home, changed, OTHER)).status, 200);
  assert.equal(await exportStatus(home, changed), 200);

  await app.close();
  const again = await start(t, {}, app.dir);
  assert.equal(await exportStatus(atHome(again.port), changed), 403);
});

test('every refusal of /api/confirm, and a wrong password counts as a wrong sign-in', async (t) => {
  const { home, cookie } = await withPassword(t);
  assert.equal((await home('GET', '/api/confirm', { cookie })).status, 405);
  for (const body of [{}, [], { password: 5 }, { password: null }]) {
    assert.equal((await home('POST', '/api/confirm', { cookie, body })).status, 400);
  }
  assert.equal((await confirm(home, cookie, 'x'.repeat(2048))).status, 413);
  assert.equal((await home('POST', '/api/confirm', { cookie, body: {}, headers: { origin: 'http://evil.example' } })).status, 403);
  assert.deepEqual(errorOf(await confirm(home, '')), [401, 'signed-out']);
  for (let i = 0; i < 4; i += 1) assert.deepEqual(errorOf(await confirm(home, cookie, OTHER)), [403, 'wrong-password']);
  const locked = await confirm(home, cookie, OTHER);
  assert.deepEqual(errorOf(locked), [429, 'locked']);
  assert.ok(JSON.parse(locked.body).retryAfterSec > 50);
  assert.deepEqual(errorOf(await confirm(home, cookie)), [429, 'locked'], 'the right one waits too');
  assert.deepEqual(errorOf(await home('POST', '/api/join', { body: { password: PASSWORD, remember: true } })), [429, 'locked']);
  assert.equal(await exportStatus(home, cookie), 403);
});

test('a sign-out during the check, and more checks than can wait', async (t) => {
  let gate = Promise.resolve();
  let open = (): void => undefined;
  let checks = 0;
  const auth = createAuth('123456', null);
  const access = createAccess({
    auth, saved: await makePassword(PASSWORD, false, quickHash), log: () => undefined,
    async hash(text, salt) {
      checks += 1;
      await gate;
      return quickHash(text, salt);
    },
  });
  const signedIn = (): string => {
    const cookie = auth.signIn(true, false).split(';')[0];
    const device = auth.check(cookie, false);
    assert.ok('id' in device);
    return device.id;
  };
  const ids = Array.from({ length: 6 }, signedIn);
  const ask = (id: string, i: number): ReturnType<typeof access.confirm> => access.confirm(
    { address: `192.168.1.${i + 1}`, own: false, isPublic: false, secure: false }, () => (auth.isActive(id) ? id : null), PASSWORD);
  gate = new Promise((resolve) => { open = resolve; });
  const answers = ids.slice(0, 5).map(ask);
  await until(() => checks === 1, 'the first check');
  assert.deepEqual(await ask(ids[5] ?? '', 5), { error: 'busy' });
  auth.remove(ids[0] ?? '');
  open();
  assert.deepEqual(await Promise.all(answers), [{ error: 'signed-out' }, null, null, null, null]);
  assert.deepEqual(ids.map(access.needsConfirm), [true, false, false, false, false, true]);
});

test('through the public door only for a signed-in device, and not over plain HTTP at home', async (t) => {
  const caller = pretend(t);
  const app = await startPublic(t);
  const outside = throughProxy(app.publicPort);
  const home = atHome(app.port);
  const atHomeBefore = await join6(app.port);
  assert.deepEqual(errorOf(await confirm(outside, '')), [401, 'signed-out'], 'before the password');
  const cookie = cookieOf(await outside('POST', '/api/setup', { body: { key: keyIn(app.setupUrl()), next: PASSWORD } }));
  assert.deepEqual(errorOf(await confirm(outside, '')), [401, 'signed-out']);
  assert.deepEqual(errorOf(await confirm(outside, atHomeBefore)), [401, 'signed-out']);
  assert.equal(await exportStatus(outside, cookie), 403);
  const reply = await send(app.publicPort, 'POST', '/api/confirm', {
    headers: { host: PUBLIC_HOST, origin: PUBLIC_URL, cookie, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(reply.status, 200);
  assert.equal(await exportStatus(outside, cookie), 200);

  const own = await signIn(home);
  caller.from = GUEST;
  assert.deepEqual(errorOf(await confirm(home, own)), [403, 'use-https']);
});

test('a running download is not cut when the 5 minutes end', async (t) => {
  const clock = { now: 0 };
  const dataDir = await tempDir(t);
  const auth = createAuth(CODE, null);
  const access = createAccess({
    auth, saved: await makePassword(PASSWORD, false, quickHash), hash: quickHash, now: () => clock.now, log: () => undefined,
  });
  const body = new Readable({ read: () => undefined });
  const beginJob = () => () => undefined;
  const { port, origin, cookie } = await startServer(t, {
    auth, routes: [createCampaignFileRoutes({
      auth, access, dataDir, uploads: createUploads({ dataDir, beginUpload: beginJob }), beginJob, whyNoImport: () => null, signedInMs: 20,
      campaignExport: { info: () => assert.fail('not asked'), open: async () => ({ bytes: 2000, body }) },
      imports: { take: () => assert.fail('no import'), forget: async () => undefined },
    })],
  });
  const device = auth.check(cookie, false);
  assert.ok('id' in device);
  const { id } = device;
  assert.equal(await access.confirm({ address: '127.0.0.1', own: true, isPublic: false, secure: false }, () => id, PASSWORD), null);

  const req = request({ host: '127.0.0.1', port, method: 'POST', path: `${HOME}/export`, agent: false, headers: { origin, cookie } });
  req.end();
  body.push(Buffer.alloc(1000));
  const [res] = (await once(req, 'response')) as [IncomingMessage];
  assert.equal(res.statusCode, 200);
  clock.now += CONFIRM_MS + 1;
  assert.equal(access.needsConfirm(id), true);
  await new Promise((resolve) => setTimeout(resolve, 200)); // the watch looks several times
  body.push(Buffer.alloc(1000));
  body.push(null);
  let size = 0;
  for await (const chunk of res) size += chunk.length;
  assert.deepEqual([size, res.complete], [2000, true]);
});

test('an import: only by the device that sent the file, and an upload goes on when the 5 minutes end', { timeout: 60_000 }, async (t) => {
  const { app, home, cookie, clock } = await withPassword(t, {
    images: undefined, assetsDir: fileURLToPath(new URL('../../assets', import.meta.url)),
  });
  const headers = (who: string): Record<string, string> => ({ origin: `http://127.0.0.1:${app.port}`, cookie: who });
  assert.equal((await confirm(home, cookie)).status, 200);
  const file = (await send(app.port, 'POST', `${HOME}/export`, { headers: headers(cookie) })).body;

  await waitFor(415, home, cookie);

  const req = request({
    host: '127.0.0.1', port: app.port, method: 'POST', path: HOME, agent: false,
    headers: { ...headers(cookie), 'content-length': file.length },
  });
  req.write(file.subarray(0, 100));
  await waitFor(409, home, cookie); // one at a time, so it has begun
  clock.now += CONFIRM_MS;
  req.end(file.subarray(100));
  const reply = await readReply(req);
  assert.equal(reply.status, 200);
  const { importId } = JSON.parse(reply.body.toString()) as ImportInfo;
  assert.match(importId, /^[\w-]{22}$/);

  const other = await signIn(home);
  const [here, there] = [await openDm(app.port, cookie), await openDm(app.port, other)];
  assert.ok((await there.send({ name: 'campaign.edition', edition: '2014' })).ok); // so that both get a new view
  assert.equal([...here.raw, ...there.raw].some((text) => text.includes(importId)), false, 'nobody is told');
  const start = { name: 'campaign.import', importId };
  assert.deepEqual(await there.send(start), { ok: false, error: 'unknown-import' });
  assert.deepEqual(await here.send(start), { ok: true, count: 0 });
});

test('a file from before the password waits for nobody', { timeout: 60_000 }, async (t) => {
  const app = await start(t, { images: undefined, assetsDir: fileURLToPath(new URL('../../assets', import.meta.url)) });
  const home = atHome(app.port);
  const before = await join6(app.port);
  const headers = { origin: `http://127.0.0.1:${app.port}`, cookie: before };
  const file = (await send(app.port, 'POST', `${HOME}/export`, { headers })).body;
  await waitFor(415, home, before);
  const { importId } = JSON.parse((await send(app.port, 'POST', HOME, { headers, body: file })).body.toString()) as ImportInfo;
  const dm = await openDm(app.port, await setPassword(home, before, null, PASSWORD));
  assert.deepEqual(await dm.send({ name: 'campaign.import', importId }), { ok: false, error: 'unknown-import' });
  assert.ok((await dm.send({ name: 'campaign.import-forget', importId })).ok, 'to cancel stays free');
});
