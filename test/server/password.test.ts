/** The DM's password: hashing, limits, saving it, and who stays signed in. */
import assert from 'node:assert/strict';
import fs, { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createHashQueue, isPassword, makePassword, readPassword, scryptHash, toCheck, toSet } from '../../src/server/password.ts';
import type { Hasher } from '../../src/server/password.ts';
import { OTHER, PASSWORD, PUBLIC_HOST, PUBLIC_URL, STRANGER, atHome, keyIn, publicClient, quickHash, sessionOf, start, startPublic, throughProxy } from './access-rig.ts';
import type { Ask } from './access-rig.ts';
import { CODE, Client, cookieOf, http, join6, openDm, tempDir, until } from './helpers.ts';
import type { Reply, TestApp } from './helpers.ts';

const errorOf = (reply: Reply): unknown[] => [reply.status, JSON.parse(reply.body).error];
const signIn = (ask: Ask, password = PASSWORD, remember = true): Promise<Reply> =>
  ask('POST', '/api/join', { body: { password, remember } });
const change = (ask: Ask, cookie: string, current: string | null, next: string): Promise<Reply> =>
  ask('POST', '/api/password', { cookie, body: { current, next } });
const setUp = (app: TestApp & { publicPort: number }, next = PASSWORD): Promise<Reply> =>
  throughProxy(app.publicPort)('POST', '/api/setup', { body: { key: keyIn(app.setupUrl()), next } });

/** With a password already, and the cookie of whoever set it. */
async function withPassword(t: TestContext, hash: Hasher = quickHash): Promise<{ app: TestApp; home: Ask; cookie: string }> {
  const app = await start(t, { hash });
  const home = atHome(app.port);
  const reply = await change(home, await join6(app.port), null, PASSWORD);
  assert.equal(reply.status, 200, reply.body);
  return { app, home, cookie: cookieOf(reply) };
}

/** Quick, but it waits while `gate` is closed. */
function slowHash(): { hash: Hasher; calls: string[]; close(): void; open(): void } {
  let gate = Promise.resolve();
  let open = (): void => undefined;
  const calls: string[] = [];
  return {
    calls,
    async hash(text, salt) {
      calls.push(text);
      await gate;
      return quickHash(text, salt);
    },
    close() {
      gate = new Promise((resolve) => { open = resolve; });
    },
    open: () => open(),
  };
}

/** Saving a file with this name fails until the returned function is called. */
function breakSaving(t: TestContext, name: string): () => void {
  const real = fs.rename;
  const mended = (): void => {
    fs.rename = real;
    syncBuiltinESMExports();
  };
  fs.rename = async (from, to) => {
    if (String(to).endsWith(name)) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return real(from, to);
  };
  syncBuiltinESMExports();
  t.after(mended);
  return mended;
}

test('hashing: real scrypt, a new salt each time, and the same text in any composition', async () => {
  const file = await makePassword('Caf\u00e9 at midnight', false, scryptHash);
  assert.match(file.hash, /^[0-9a-f]{64}$/);
  assert.match(file.salt, /^[0-9a-f]{32}$/);
  assert.ok(await isPassword(file, toCheck('Cafe\u0301 at midnight') ?? '', scryptHash));
  assert.ok(!(await isPassword(file, 'Cafe at midnight', scryptHash)));
  assert.notEqual((await makePassword(PASSWORD, false, quickHash)).salt, (await makePassword(PASSWORD, false, quickHash)).salt);
  assert.deepEqual(readPassword(JSON.parse(JSON.stringify(file))), file);
});

test('the length counts characters, after NFKC, and spaces are kept', () => {
  assert.equal(toSet('x'.repeat(11)), null);
  assert.equal(toSet('x'.repeat(12)), 'x'.repeat(12));
  assert.equal(toSet('\u{1F409}'.repeat(12)), '\u{1F409}'.repeat(12));
  assert.equal(toSet('\u{1F409}'.repeat(11)), null, 'not UTF-16 units');
  assert.equal(toSet('\u{1F409}'.repeat(128)), '\u{1F409}'.repeat(128));
  assert.equal(toSet('x'.repeat(129)), null);
  assert.equal(toSet('e\u0301'.repeat(11)), null);
  assert.equal(toSet('  ten chars '), '  ten chars ');
  assert.equal(toCheck('short'), 'short');
  assert.equal(toCheck('x'.repeat(129)), null);
  for (const v of [undefined, null, 5, ['x'], {}]) assert.equal(toCheck(v), null);
});

test('one check runs, four wait, and the next is turned away', async () => {
  const run = createHashQueue();
  let running = 0;
  const ends: (() => void)[] = [];
  const job = async (): Promise<number> => {
    running += 1;
    assert.equal(running, 1);
    await new Promise<void>((resolve) => ends.push(resolve));
    running -= 1;
    return 1;
  };
  const jobs = Array.from({ length: 5 }, () => run(job));
  assert.ok(jobs.every((one) => one !== null));
  assert.equal(run(job), null);
  for (let i = 0; i < 5; i += 1) (await until(() => ends.shift(), 'the next job'))();
  assert.deepEqual(await Promise.all(jobs), [1, 1, 1, 1, 1]);
  await assert.rejects(run(() => Promise.reject(new Error('no memory'))) ?? Promise.resolve(), /no memory/);
  assert.equal(await run(async () => 2), 2, 'a failure does not stop the queue');
});

// ---- Setting and changing

test('setting it: this device stays, all others get 4401, and the code is over', async (t) => {
  const app = await start(t);
  const home = atHome(app.port);
  const [mine, other, forgotten] = [await join6(app.port), await join6(app.port), await join6(app.port, false)];
  const [here, there, third] = [await openDm(app.port, mine), await openDm(app.port, other), await openDm(app.port, forgotten)];
  const table = new Client(app.port, 'table');
  await table.ready();
  assert.equal(here.dm.joinCode, CODE);

  const reply = await change(home, mine, null, PASSWORD);
  assert.equal(reply.status, 200);
  const cookie = cookieOf(reply);
  assert.match(reply.headers['set-cookie']?.[0] ?? '', /^dmtk=[\w-]{43}; .*Max-Age=/);
  assert.notEqual(cookie, mine);
  for (const dm of [there, third, here]) assert.equal(await dm.closed(), 4401);
  assert.equal(table.closeCode, null);
  for (const old of [mine, other, forgotten]) assert.equal((await sessionOf(home, old)).signedIn, false);
  const session = await sessionOf(home, cookie);
  assert.ok(session.signedIn && session.hasPassword);
  assert.equal((await openDm(app.port, cookie)).dm.joinCode, '', 'the code opens nothing now');

  assert.deepEqual(errorOf(await home('POST', '/api/join', { body: { code: CODE, remember: true } })), [409, 'other-way']);
  assert.deepEqual(errorOf(await signIn(home, OTHER)), [401, 'wrong-password']);
  assert.equal((await signIn(home)).status, 200);
  const file = JSON.parse(await readFile(join(app.dataDir, 'password.json'), 'utf8'));
  assert.deepEqual([file.version, file.public], [1, false]);
  assert.equal((await stat(join(app.dataDir, 'password.json'))).mode & 0o077, 0);
  assert.equal(app.hasPassword(), true);
});

test('changing it: every refusal, in order', async (t) => {
  const { app, home, cookie } = await withPassword(t);
  assert.deepEqual(errorOf(await change(home, '', PASSWORD, 'short')), [401, 'signed-out']);
  assert.deepEqual(errorOf(await change(home, cookie, null, 'short')), [422, 'bad-password']);
  assert.deepEqual(errorOf(await change(home, cookie, null, OTHER)), [409, 'stale']);
  assert.deepEqual(errorOf(await change(home, cookie, OTHER, OTHER)), [403, 'wrong-password']);
  for (const body of [{}, { current: PASSWORD }, { current: 5, next: OTHER }, { current: PASSWORD, next: null }, []]) {
    assert.equal((await home('POST', '/api/password', { cookie, body })).status, 400);
  }
  assert.equal((await change(home, cookie, PASSWORD, 'x'.repeat(2048))).status, 413);
  assert.equal((await home('GET', '/api/password', { cookie })).status, 405);
  assert.equal((await sessionOf(home, cookie)).signedIn, true, 'nothing changed');

  const changed = await change(home, cookie, PASSWORD, OTHER);
  assert.equal(changed.status, 200);
  assert.deepEqual(errorOf(await signIn(home)), [401, 'wrong-password']);
  assert.equal((await signIn(home, OTHER)).status, 200);
  assert.equal(app.lines.some((line) => line.includes(PASSWORD) || line.includes(OTHER)), false);

  const fresh = await start(t);
  assert.deepEqual(errorOf(await change(atHome(fresh.port), await join6(fresh.port), PASSWORD, OTHER)), [409, 'stale']);
});

test('a device that was not remembered stays that way', async (t) => {
  const app = await start(t);
  const reply = await change(atHome(app.port), await join6(app.port, false), null, PASSWORD);
  assert.doesNotMatch(reply.headers['set-cookie']?.[0] ?? '', /Max-Age/);
  assert.deepEqual(JSON.parse(await readFile(join(app.dataDir, 'devices.json'), 'utf8')).devices, []);
});

for (const name of ['devices.json', 'password.json']) {
  test(`a failed write of ${name} changes nothing`, async (t) => {
    const dir = await tempDir(t);
    const { app, home, cookie } = await (async () => {
      const app = await start(t, {}, dir);
      const home = atHome(app.port);
      return { app, home, cookie: cookieOf(await change(home, await join6(app.port), null, PASSWORD)) };
    })();
    const other = cookieOf(await signIn(home));
    const dm = await openDm(app.port, other);
    const before = await readFile(join(app.dataDir, 'password.json'), 'utf8');

    const mend = breakSaving(t, name);
    assert.deepEqual(errorOf(await change(home, cookie, PASSWORD, OTHER)), [507, 'save-failed']);
    mend();
    assert.equal(dm.closeCode, null);
    for (const one of [cookie, other]) assert.equal((await sessionOf(home, one)).signedIn, true);
    assert.deepEqual(errorOf(await signIn(home, OTHER)), [401, 'wrong-password']);
    assert.equal((await signIn(home)).status, 200);
    assert.equal(await readFile(join(app.dataDir, 'password.json'), 'utf8'), before);

    // The disk agrees, also after a restart.
    await app.close();
    const again = await start(t, {}, dir);
    for (const one of [cookie, other]) assert.equal((await sessionOf(atHome(again.port), one)).signedIn, true);
    assert.equal((await signIn(atHome(again.port))).status, 200);
  });
}

test('a failed write leaves the setup key good', async (t) => {
  const app = await startPublic(t);
  const mend = breakSaving(t, 'password.json');
  const url = app.setupUrl();
  assert.deepEqual(errorOf(await setUp(app)), [507, 'save-failed']);
  mend();
  assert.equal(app.setupUrl(), url);
  assert.equal((await setUp(app)).status, 200);
});

test('a sign-out or another change during a change stops it', async (t) => {
  const slow = slowHash();
  const { app, home, cookie } = await withPassword(t, slow.hash);
  const origin = `http://127.0.0.1:${app.port}`;
  slow.close();
  const pending = change(home, cookie, PASSWORD, OTHER);
  const count = slow.calls.length;
  await until(() => slow.calls.length > count, 'the check');
  assert.equal((await home('POST', '/api/signout', { cookie, headers: { origin } })).status, 200);
  slow.open();
  assert.deepEqual(errorOf(await pending), [401, 'signed-out']);
  const again = cookieOf(await signIn(home));
  assert.notEqual(again, '');

  // Two changes at once: the second finds its sign-in ended. A sign-in with the old one is wrong.
  const twin = cookieOf(await signIn(home));
  slow.close();
  const first = change(home, again, PASSWORD, OTHER);
  await until(() => slow.calls.length > count + 3, 'the check of the first');
  const second = change(home, twin, PASSWORD, 'a third long password');
  slow.open();
  const replies = await Promise.all([first, second]);
  assert.equal(replies[0]?.status, 200);
  assert.deepEqual(replies[1] && errorOf(replies[1]), [401, 'signed-out']);
  assert.equal((await signIn(home, OTHER)).status, 200);
});

test('a sign-in whose password was changed while it was checked is wrong', async (t) => {
  const waiting: (() => void)[] = [];
  let isHeld = false;
  // Only the internet's queue is held, so that the home can change the password meanwhile.
  const app = await startPublic(t, {
    async hash(text, salt) {
      if (isHeld && text === PASSWORD) {
        isHeld = false;
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      return quickHash(text, salt);
    },
  });
  const outside = throughProxy(app.publicPort);
  await setUp(app);
  const home = atHome(app.port);
  const cookie = cookieOf(await signIn(home));
  isHeld = true;
  const late = signIn(outside);
  const go = await until(() => waiting[0], 'the check');
  assert.equal((await change(home, cookie, PASSWORD, OTHER)).status, 200);
  go();
  assert.deepEqual(errorOf(await late), [401, 'wrong-password']);
});

test('the longest password that can be set can sign in', async (t) => {
  const app = await startPublic(t);
  // Four bytes each, and twelve in JSON when a client escapes them.
  const longest = '\u{1F409}'.repeat(128);
  assert.equal((await setUp(app, longest)).status, 200);
  const outside = throughProxy(app.publicPort);
  assert.equal((await signIn(outside, longest)).status, 200);
  const escaped = longest.replace(/[^]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  const reply = await http(app.publicPort, 'POST', '/api/join', {
    headers: { host: PUBLIC_HOST, origin: PUBLIC_URL, 'content-type': 'application/json', 'x-forwarded-for': STRANGER },
    body: `{"password":"${escaped}","remember":true}`,
  });
  assert.equal(reply.status, 200, reply.body);
});

// ---- Limits

test('12 tries at once from one address: at most 5 are checked, and the right one waits too', async (t) => {
  const slow = slowHash();
  const { home } = await withPassword(t, slow.hash);
  const before = slow.calls.length;
  slow.close();
  const all = Array.from({ length: 12 }, (_, i) => signIn(home, `wrong password ${i}`));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(errorOf(await signIn(home)), [429, 'locked']);
  slow.open();
  const replies = await Promise.all(all);
  assert.equal(slow.calls.length - before, 5);
  assert.ok(replies.every((r) => r.status === 429 || r.status === 401));
  const locked = JSON.parse((await signIn(home)).body);
  assert.ok(locked.retryAfterSec > 50 && locked.retryAfterSec <= 60);
});

test('one after the other: the fifth wrong try locks, also as `current` and when too long', async (t) => {
  const slow = slowHash();
  const { home, cookie } = await withPassword(t, slow.hash);
  assert.deepEqual(errorOf(await signIn(home, OTHER)), [401, 'wrong-password']);
  const before = slow.calls.length;
  assert.deepEqual(errorOf(await signIn(home, 'x'.repeat(200))), [401, 'wrong-password']);
  assert.equal(slow.calls.length, before, 'not worth a hash');
  for (let i = 0; i < 2; i += 1) assert.deepEqual(errorOf(await change(home, cookie, OTHER, OTHER)), [403, 'wrong-password']);
  assert.deepEqual(errorOf(await change(home, cookie, OTHER, OTHER)), [429, 'locked']);
  assert.deepEqual(errorOf(await signIn(home)), [429, 'locked']);
  assert.deepEqual(errorOf(await change(home, cookie, PASSWORD, OTHER)), [429, 'locked']);
});

test('a try that was turned away for being busy does not count', async (t) => {
  const slow = slowHash();
  const app = await startPublic(t, { hash: slow.hash });
  await setUp(app);
  const before = slow.calls.length;
  slow.close();
  const from = (n: number): Ask => throughProxy(app.publicPort, `198.51.100.${n}`);
  const waiting = Array.from({ length: 5 }, (_, i) => signIn(from(i + 1), OTHER));
  await until(() => slow.calls.length > before, 'the first check');
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (let i = 0; i < 6; i += 1) assert.deepEqual(errorOf(await signIn(from(99))), [503, 'busy']);
  // The home has a queue of its own.
  const home = signIn(atHome(app.port));
  await until(() => slow.calls.length > before + 1, 'the check at home');
  slow.open();
  assert.equal((await home).status, 200);
  for (const reply of await Promise.all(waiting)) assert.deepEqual(errorOf(reply), [401, 'wrong-password']);
  assert.equal((await signIn(from(99))).status, 200);
});

test('strangers cannot lock out the home, or the DM who is away', async (t) => {
  const app = await startPublic(t);
  await setUp(app);
  for (let i = 1; i <= 12; i += 1) {
    const stranger = throughProxy(app.publicPort, `198.51.100.${i}`);
    for (let n = 0; n < 5; n += 1) await signIn(stranger, OTHER);
    assert.deepEqual(errorOf(await signIn(stranger)), [429, 'locked']);
  }
  assert.equal((await signIn(throughProxy(app.publicPort))).status, 200, 'no lock on everyone there');
  assert.equal((await signIn(atHome(app.port))).status, 200);
  assert.ok(app.lines.filter((line) => line.startsWith('Wrong password')).length <= 30, 'the terminal is not flooded');
});

// ---- Restarts

test('a restart keeps the password and the sign-ins, and with a password there is no local key', async (t) => {
  const dir = await tempDir(t);
  const app = await start(t, {}, dir);
  const running = async (dataDir: string): Promise<{ key: unknown; port: number }> =>
    JSON.parse(await readFile(join(dataDir, 'running.json'), 'utf8'));
  assert.match(String((await running(app.dataDir)).key), /^[\w-]{43}$/);
  assert.equal((await stat(join(app.dataDir, 'running.json'))).mode & 0o077, 0);
  const cookie = cookieOf(await change(atHome(app.port), await join6(app.port), null, PASSWORD));
  for (let i = 0; i < 200 && (await running(app.dataDir)).key !== null; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await running(app.dataDir)).key, null);
  assert.equal(app.ownUrl(), `http://localhost:${app.port}/`);
  await app.close();
  await assert.rejects(readFile(join(app.dataDir, 'running.json')), { code: 'ENOENT' });

  const again = await start(t, {}, dir);
  assert.equal((await running(again.dataDir)).key, null);
  assert.equal((await sessionOf(atHome(again.port), cookie)).signedIn, true);
  assert.deepEqual(errorOf(await signIn(atHome(again.port), OTHER)), [401, 'wrong-password']);
  assert.equal((await signIn(atHome(again.port))).status, 200);
});

test('a password from home never opens the public address, not even as the new one', async (t) => {
  const dir = await tempDir(t);
  const home = await start(t, {}, dir);
  await change(atHome(home.port), await join6(home.port), null, PASSWORD);
  await home.close();

  const app = await startPublic(t, {}, dir);
  const outside = throughProxy(app.publicPort);
  assert.equal(app.hasPassword(), false);
  assert.deepEqual(errorOf(await signIn(outside)), [409, 'other-way']);
  assert.deepEqual(errorOf(await setUp(app)), [422, 'bad-password']);
  assert.equal((await setUp(app, OTHER)).status, 200);
  assert.equal((await signIn(outside, OTHER)).status, 200);
  const cookie = cookieOf(await signIn(outside, OTHER));
  await app.close();

  // The public one goes on after a restart, until the app starts once without the address.
  const second = await startPublic(t, {}, dir);
  assert.equal(second.setupUrl(), null);
  assert.equal((await sessionOf(throughProxy(second.publicPort), cookie)).signedIn, true);
  await second.close();
  const plain = await start(t, {}, dir);
  assert.equal(JSON.parse(await readFile(join(plain.dataDir, 'password.json'), 'utf8')).public, false);
  assert.equal((await signIn(atHome(plain.port), OTHER)).status, 200);
  await plain.close();
  const third = await startPublic(t, {}, dir);
  assert.notEqual(third.setupUrl(), null);
  assert.deepEqual(await sessionOf(throughProxy(third.publicPort), cookie),
    { signedIn: false, reason: 'none', way: 'setup', isPublic: true, publicUrl: null });
  assert.equal(await publicClient(third.publicPort, 'dm', cookie).closed(), 4401);
});

test('if the mark cannot be written, the start without the address stops', async (t) => {
  const dir = await tempDir(t);
  const app = await startPublic(t, {}, dir);
  await setUp(app);
  await app.close();
  breakSaving(t, 'password.json');
  await assert.rejects(start(t, {}, dir), /no space left/);
});

test('a damaged file stops the start and is left as it is', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'data', 'password.json');
  await mkdir(join(dir, 'data'));
  const good = await makePassword(PASSWORD, true, quickHash);
  for (const bad of ['', '{', 'null', '{}', JSON.stringify({ ...good, version: 2 }), JSON.stringify({ ...good, hash: 'ab' }),
    JSON.stringify({ ...good, salt: good.salt.replace(/^./, 'x') }), JSON.stringify({ ...good, public: 'yes' })]) {
    await writeFile(path, bad);
    await assert.rejects(startPublic(t, {}, dir), { message: 'The saved password could not be read, so the app did not start. ' +
      'Run it once with --reset-password, then start again.' }, bad);
    assert.equal(await readFile(path, 'utf8'), bad);
  }
  if (process.getuid?.() !== 0 && process.platform !== 'win32') {
    await writeFile(path, JSON.stringify(good));
    await chmod(path, 0);
    await assert.rejects(startPublic(t, {}, dir), /could not be read/);
  }
  await rm(path);
  await mkdir(path);
  await assert.rejects(start(t, {}, dir), /could not be read/);
});

test('no view and no line in the terminal holds a password or a key', async (t) => {
  const app = await startPublic(t);
  const key = keyIn(app.setupUrl());
  const cookie = cookieOf(await setUp(app));
  await signIn(throughProxy(app.publicPort), OTHER);
  const dm = publicClient(app.publicPort, 'dm', cookie);
  await dm.ready();
  const session = await throughProxy(app.publicPort)('GET', '/api/session', { cookie });
  const file = JSON.parse(await readFile(join(app.dataDir, 'password.json'), 'utf8'));
  for (const secret of [PASSWORD, OTHER, key, file.hash, file.salt]) {
    assert.ok(![...app.lines, ...dm.raw, session.body].some((text) => text.includes(secret)));
  }
});
