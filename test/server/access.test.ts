/** The doors: what each lets through, and who may sign in there. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AppOptions } from '../../src/server/app.ts';
import { limitKey, isHomeAddress } from '../../src/server/network.ts';
import {
  GUEST, OTHER, PASSWORD, PUBLIC_HOST, PUBLIC_URL, STRANGER, atHome, keyIn, makeCert, overTls, pretend, publicClient,
  sessionOf, start, startPublic, throughProxy,
} from './access-rig.ts';
import type { Ask } from './access-rig.ts';
import { CODE, Client, PHONE_KEY, cookieOf, http, openDm, openPhone, openTable, scan } from './helpers.ts';
import type { TestApp } from './helpers.ts';

const errorOf = (body: string): unknown => JSON.parse(body).error;
const join6 = async (ask: Ask): Promise<string> => cookieOf(await ask('POST', '/api/join', { body: { code: CODE, remember: true } }));
const signIn = (ask: Ask, password = PASSWORD): ReturnType<Ask> =>
  ask('POST', '/api/join', { body: { password, remember: true } });
const setUp = (app: TestApp & { publicPort: number }, next = PASSWORD): ReturnType<Ask> =>
  throughProxy(app.publicPort)('POST', '/api/setup', { body: { key: keyIn(app.setupUrl()), next } });
const localKey = (app: TestApp): string => keyIn(app.ownUrl());

test('home addresses, and what limits count by', () => {
  for (const address of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.2', '100.64.0.1', '100.127.1.1', '169.254.1.1', '127.0.0.5']) {
    assert.ok(isHomeAddress(address), address);
  }
  for (const address of ['', '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.63.0.1', '100.128.0.1', '8.8.8.8', '11.0.0.1', '::1', '::ffff:10.0.0.1', 'fd00::1', '10.0.0', 'x']) {
    assert.ok(!isHomeAddress(address), address);
  }
  assert.equal(limitKey('203.0.113.7'), '203.0.113.7');
  assert.equal(limitKey('internet'), 'internet');
  for (const same of ['2001:db8:1:2::1', '2001:DB8:0001:2:ffff::', '2001:db8:1:2:3:4:5:6', '2001:db8:1:2::1%eth0']) {
    assert.equal(limitKey(same), '2001:db8:1:2::/64', same);
  }
  assert.equal(limitKey('::1'), '0:0:0:0::/64');
  assert.notEqual(limitKey('2001:db8:1:3::1'), limitKey('2001:db8:1:2::1'));
});

// ---- The home doors

test('a caller from the internet at a home door is cut off before anything is read, on both ports', async (t) => {
  const caller = pretend(t);
  const app = await start(t);
  caller.from = STRANGER;
  for (const port of [app.port, app.port + 1]) {
    for (let i = 0; i < 2; i += 1) {
      const socket = connect(port, '127.0.0.1');
      let got = '';
      socket.on('data', (data) => (got += String(data)));
      socket.on('error', () => undefined);
      await once(socket, 'close'); // without a byte from us
      assert.equal(got, '');
    }
  }
  assert.deepEqual(app.lines, [`Refused a connection from the internet (${STRANGER}). ` +
    `Your router may forward port ${app.port} to this computer. Turn that off.`], 'once an hour');
  caller.from = GUEST;
  assert.equal((await http(app.port, 'GET', '/')).status, 200);
});

test('a public number as Host, and what a proxy adds, are refused at home', async (t) => {
  const app = await startPublic(t);
  const cookie = await join6(atHome(app.port));
  for (const port of [app.port, app.port + 1]) {
    const path = port === app.port ? '/' : '/player';
    const status = async (headers: Record<string, string>): Promise<number> => (await http(port, 'GET', path, { headers })).status;
    assert.equal(await status({}), 200);
    assert.equal(await status({ host: `192.168.1.20:${port}` }), 200);
    assert.equal(await status({ host: STRANGER }), 403);
    assert.equal(await status({ host: PUBLIC_HOST }), 403, 'the public name is for the public door');
    for (const name of ['X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'Forwarded']) {
      assert.equal(await status({ [name]: '192.168.1.5' }), 403, name);
      assert.equal(await status({ [name]: '' }), 403, `an empty ${name}`);
    }
  }
  const ws = new Client(app.port, 'dm', { cookie, host: `${STRANGER}:${app.port}`, origin: `http://${STRANGER}:${app.port}` });
  assert.equal(await ws.refused(), 403);
});

// ---- The public door

test('the public door before its password: nobody is signed in, and only the setup key opens it', async (t) => {
  const tls = await makeCert(t);
  const app = await startPublic(t, { tls });
  assert.ok(app.tlsPort);
  const outside = throughProxy(app.publicPort);
  const secureHome = overTls(app.tlsPort, tls.cert);
  const homeCookie = await join6(secureHome);
  assert.equal((await sessionOf(secureHome, homeCookie)).signedIn, true);

  // The same name of the cookie, and a good one at home.
  const off = { signedIn: false, reason: 'none', way: 'setup', isPublic: true, publicUrl: null };
  assert.deepEqual(await sessionOf(outside, homeCookie), off);
  assert.equal((await outside('GET', '/api/maps', { cookie: homeCookie })).status, 401);
  assert.equal(await publicClient(app.publicPort, 'dm', homeCookie).closed(), 4401);
  for (const body of [{ code: CODE }, { password: PASSWORD }, { key: localKey(app) }]) {
    const reply = await outside('POST', '/api/join', { body: { ...body, remember: true } });
    assert.deepEqual([reply.status, errorOf(reply.body)], [409, 'other-way']);
  }

  const page = await outside('GET', '/');
  assert.deepEqual([page.status, page.body], [200, 'dm html']);
  assert.equal(page.headers['strict-transport-security'], 'max-age=2592000');
  assert.ok(String(page.headers['content-security-policy']).includes(`connect-src 'self' wss://${PUBLIC_HOST};`));
  assert.ok(String(page.headers['content-security-policy']).includes(`frame-src ${PUBLIC_URL}:444;`));

  // At home the first password cannot be set, since it could cross the Wi-Fi.
  const early = await secureHome('POST', '/api/password', { cookie: homeCookie, body: { current: null, next: PASSWORD } });
  assert.deepEqual([early.status, errorOf(early.body)], [409, 'stale']);
  assert.equal((await atHome(app.port)('POST', '/api/setup', { body: { key: keyIn(app.setupUrl()), next: PASSWORD } })).status, 404);

  const key = keyIn(app.setupUrl());
  assert.match(app.setupUrl() ?? '', /^https:\/\/dnd\.example\.com\/#setup=[\w-]{43}$/);
  const ask = async (body: unknown): Promise<unknown[]> => {
    const reply = await outside('POST', '/api/setup', { body });
    return [reply.status, reply.status < 500 && reply.body.startsWith('{') ? errorOf(reply.body) : null];
  };
  assert.deepEqual(await ask({ key: 'x'.repeat(43), next: PASSWORD }), [401, 'wrong-key']);
  assert.deepEqual(await ask({ key: '', next: 'short' }), [401, 'wrong-key']);
  assert.deepEqual(await ask({ key, next: 'eleven char' }), [422, 'bad-password']);
  assert.deepEqual(await ask({ key, next: 'x'.repeat(129) }), [422, 'bad-password']);
  assert.deepEqual(await ask({ key }), [400, null]);
  assert.deepEqual(await ask({ key, next: 'x'.repeat(2048) }), [413, null]);

  // Twice at once: the key works once.
  const both = await Promise.all([setUp(app), setUp(app, OTHER)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const done = both.find((r) => r.status === 200);
  assert.ok(done);
  assert.match(done.headers['set-cookie']?.[0] ?? '', /^__Host-dmtk=.*; Secure; Max-Age=/);
  assert.equal(app.setupUrl(), null);
  assert.deepEqual(await ask({ key, next: OTHER }), [409, 'other-way']);
  const session = await sessionOf(outside, cookieOf(done));
  assert.ok(session.signedIn && session.isPublic && session.hasPassword);
  assert.equal(session.publicUrl, PUBLIC_URL);
  assert.equal((await sessionOf(secureHome, homeCookie)).signedIn, false, 'sign-ins from before have ended');
});

test('the public door with its password: only the DM, only the DM page', async (t) => {
  const app = await startPublic(t);
  const outside = throughProxy(app.publicPort);
  const cookie = cookieOf(await setUp(app));

  for (const [method, path] of [
    ['GET', '/api/maps'], ['GET', '/api/sounds'], ['GET', '/web/table.js'], ['GET', '/tiles/x'], ['POST', '/api/play'], ['POST', '/api/table'],
    ['POST', '/api/maps'], ['POST', '/api/password'], ['POST', '/api/confirm'], ['POST', '/api/welcome'], ['GET', '/unknown'], ['GET', '/%74able'], ['PUT', '/'],
  ] as const) {
    const reply = await outside(method, path, method === 'POST' ? { body: {} } : {});
    assert.deepEqual([reply.status, reply.body], [401, '{"error":"signed-out"}'], `${method} ${path}`);
  }
  for (const path of ['/table', '/play', '/table?x=1']) {
    for (const who of [undefined, cookie]) {
      const reply = await outside('GET', path, { cookie: who });
      assert.equal(reply.status, 404);
      assert.match(reply.body, /<h1>This works only at home<\/h1>/);
      assert.doesNotMatch(reply.body, /<script/);
    }
  }
  for (const path of ['/web/table.js', '/web/table.css', '/web/phone.js', '/web/phone.css', '/tiles/x', '/handout/x', '/unknown', '/%74able', '/player']) {
    assert.equal((await outside('GET', path, { cookie })).status, 404, path);
  }
  for (const path of ['/api/play', '/api/table']) {
    const reply = await outside('POST', path, { cookie, body: { key: PHONE_KEY } });
    assert.equal(reply.status, 404, path);
    assert.equal(reply.headers['set-cookie'], undefined);
  }
  assert.equal((await outside('GET', '/api/sounds', { cookie })).status, 200);
  assert.equal((await outside('GET', '/api/handouts', { cookie })).status, 200);
  assert.equal((await outside('GET', '/art/fighter.svg', { cookie })).status, 200);

  // The guard comes first.
  const port = app.publicPort;
  for (const host of ['evil.test', `127.0.0.1:${port}`, `localhost:${port}`, `${PUBLIC_HOST}:3080`, `x.${PUBLIC_HOST}`, '192.168.1.20']) {
    assert.equal((await outside('GET', '/', { headers: { host } })).status, 403, host);
  }
  assert.equal((await outside('GET', '/', { headers: { host: 'DND.Example.com' } })).status, 200);
  for (const origin of ['http://dnd.example.com', 'https://evil.test', `${PUBLIC_URL}:444`, 'null']) {
    const reply = await outside('POST', '/api/join', { body: { password: PASSWORD, remember: true }, headers: { origin } });
    assert.equal(reply.status, 403, origin);
    assert.equal(await publicClient(port, 'dm', cookie, { origin }).refused(), 403, origin);
  }
  assert.equal(await publicClient(port, 'dm', cookie, { host: `127.0.0.1:${port}` }).refused(), 403);

  // Sockets.
  const phone = await scan(app.port);
  for (const role of ['table', 'player'] as const) {
    for (const who of [cookie, phone, `${cookie}; ${phone}`]) assert.equal(await publicClient(port, role, who).refused(), 403, role);
  }
  for (const who of ['', '__Host-dmtk=nonsense', cookie.replace('__Host-', '')]) assert.equal(await publicClient(port, 'dm', who).closed(), 4401);
  const dm = publicClient(port, 'dm', cookie);
  await dm.ready();
  assert.equal(dm.dm.tableUrl, `http://127.0.0.1:${app.port}/table`);

  // YouTube's page has a port of its own, and that name only.
  const player = (host: string): ReturnType<typeof http> => http(port + 1, 'GET', '/player', { headers: { host, 'x-forwarded-for': STRANGER } });
  const frame = await player(`${PUBLIC_HOST}:444`);
  assert.deepEqual([frame.status, frame.body, frame.headers['strict-transport-security']], [200, 'player html', 'max-age=2592000']);
  assert.ok(String(frame.headers['content-security-policy']).endsWith(`frame-ancestors ${PUBLIC_URL}`));
  assert.equal((await player(PUBLIC_HOST)).status, 403);
  assert.equal((await http(port + 1, 'GET', '/', { headers: { host: `${PUBLIC_HOST}:444`, cookie } })).status, 404);
});

test('a proxy on this computer is never the DM\'s own computer', async (t) => {
  const app = await startPublic(t);
  await setUp(app);
  // Straight from 127.0.0.1, with and without the header.
  for (const from of [null, STRANGER]) {
    const outside = throughProxy(app.publicPort, from);
    for (let i = 0; i < 5; i += 1) await signIn(outside, OTHER);
    assert.equal((await signIn(outside)).status, 429, 'the limit counts');
  }
  const key = await throughProxy(app.publicPort)('POST', '/api/join', { body: { key: localKey(app), remember: true } });
  assert.notEqual(key.status, 200);
});

test('each caller of the public door is counted by what the proxy added, not by what it sent', async (t) => {
  const app = await startPublic(t);
  await setUp(app);
  const outside = throughProxy(app.publicPort, null);
  const tryAs = async (forwarded: string, password = OTHER): Promise<number> =>
    (await outside('POST', '/api/join', { body: { password, remember: true }, headers: { 'x-forwarded-for': forwarded } })).status;
  // A new forged address each time does not help.
  for (let i = 0; i < 4; i += 1) assert.equal(await tryAs(`10.0.0.${i}, ${STRANGER}`), 401);
  assert.equal(await tryAs(`127.0.0.1, ${STRANGER}`), 429);
  assert.equal(await tryAs(`198.51.100.1,${STRANGER}`, PASSWORD), 429);
  // Nor does putting the victim first lock the victim out.
  assert.equal(await tryAs('198.51.100.1', PASSWORD), 200);
  // One /64 is one caller.
  for (let i = 1; i <= 4; i += 1) assert.equal(await tryAs(`2001:db8:1:2::${i}`), 401);
  assert.equal(await tryAs('2001:db8:1:2:ffff::9'), 429);
  assert.equal(await tryAs('2001:db8:1:3::1', PASSWORD), 200);
  // What is no address shares one count.
  for (const bad of ['', 'nonsense', 'x, y', '1.2.3.4:80']) assert.equal(await tryAs(bad), 401);
  assert.equal(await tryAs('unknown'), 429);
  assert.ok(app.lines.includes(`Wrong password from ${STRANGER}.`));
  assert.ok(app.lines.includes('Wrong password from internet.'));
});

// ---- The access table, row by row

test('signing in at each door', async (t) => {
  const caller = pretend(t);
  const tls = await makeCert(t);
  type Door = 'own' | 'guest' | 'https' | 'public';
  const states: Record<string, { extra: Partial<AppOptions>; password: boolean; code: Partial<Record<Door, number>>; pass: Partial<Record<Door, number>>; way: Partial<Record<Door, string>> }> = {
    'nothing set': {
      extra: {}, password: false,
      code: { own: 200, guest: 200 }, pass: { own: 409, guest: 409 }, way: { own: 'code', guest: 'code' },
    },
    'a certificate': {
      extra: { tls }, password: false,
      code: { own: 200, guest: 403, https: 200 }, pass: { own: 409, guest: 403, https: 409 }, way: { own: 'code', guest: 'https', https: 'code' },
    },
    'a password': {
      extra: {}, password: true,
      code: { own: 409, guest: 409 }, pass: { own: 200, guest: 200 }, way: { own: 'password', guest: 'password' },
    },
    'a password and a certificate': {
      extra: { tls }, password: true,
      code: { own: 409, guest: 403, https: 409 }, pass: { own: 200, guest: 403, https: 200 }, way: { own: 'password', guest: 'https', https: 'password' },
    },
    'a public address without a password': {
      extra: { publicDoor: { url: PUBLIC_URL, port: 0 } }, password: false,
      code: { own: 200, guest: 200, public: 409 }, pass: { own: 409, guest: 409, public: 409 }, way: { own: 'code', guest: 'code', public: 'setup' },
    },
    'a public address in use, and a certificate': {
      extra: { tls, publicDoor: { url: PUBLIC_URL, port: 0 } }, password: true,
      code: { own: 409, guest: 403, https: 409, public: 409 }, pass: { own: 200, guest: 403, https: 200, public: 200 },
      way: { own: 'password', guest: 'https', https: 'password', public: 'password' },
    },
  };
  for (const [name, { extra, password, code, pass, way }] of Object.entries(states)) {
    caller.from = null;
    const app = await start(t, extra);
    if (password && app.publicPort !== null) await setUp({ ...app, publicPort: app.publicPort });
    else if (password) {
      const home = atHome(app.port);
      assert.equal((await home('POST', '/api/password', { cookie: await join6(home), body: { current: null, next: PASSWORD } })).status, 200);
    }
    const doors: Record<Door, Ask | null> = {
      own: atHome(app.port), guest: atHome(app.port), https: app.tlsPort === null ? null : overTls(app.tlsPort, tls.cert),
      public: app.publicPort === null ? null : throughProxy(app.publicPort),
    };
    for (const door of ['own', 'guest', 'https', 'public'] as const) {
      const ask = doors[door];
      const what = `${name}, ${door}`;
      if (!ask) continue;
      caller.from = door === 'guest' || door === 'https' ? GUEST : null;
      assert.equal((await ask('POST', '/api/join', { body: { code: CODE, remember: true } })).status, code[door], `the code: ${what}`);
      const joined = await signIn(ask);
      assert.equal(joined.status, pass[door], `the password: ${what}`);
      const session = await sessionOf(ask);
      assert.ok(!session.signedIn);
      assert.equal(session.way, way[door], what);
      assert.equal(session.isPublic, door === 'public');
      assert.equal(session.publicUrl, session.way === 'https' && password && app.publicPort !== null ? PUBLIC_URL : null, what);
      if (joined.status === 200) assert.equal((await ask('GET', '/api/sounds', { cookie: cookieOf(joined) })).status, 200, what);
    }
    // The local key: once, on this computer, on plain HTTP, and only without a password.
    const useKey = async (ask: Ask, key: string): Promise<number> => (await ask('POST', '/api/join', { body: { key, remember: true } })).status;
    caller.from = null;
    if (password) {
      assert.doesNotMatch(app.ownUrl(), /#/, name);
      assert.equal(await useKey(atHome(app.port), 'x'.repeat(43)), 409);
    } else {
      const key = localKey(app);
      caller.from = GUEST;
      assert.equal(await useKey(atHome(app.port), key), extra.tls ? 403 : 401, name);
      if (doors.https) assert.equal(await useKey(doors.https, key), 401, name);
      caller.from = null;
      if (doors.https) assert.equal(await useKey(doors.https, key), 401, 'not over HTTPS, even here');
      assert.equal(await useKey(atHome(app.port), key), 200, name);
      assert.equal(await useKey(atHome(app.port), key), 401, 'only once');
      assert.notEqual(localKey(app), key);
      const { key: saved } = await savedKey(join(app.dataDir, 'running.json'), localKey(app));
      assert.equal(saved, localKey(app));
    }
    // Tables, phones and YouTube are as always.
    caller.from = GUEST;
    assert.equal((await http(app.port, 'GET', '/table')).status, 200, name);
    assert.equal((await http(app.port, 'GET', '/play')).status, 200, name);
    assert.equal((await http(app.port + 1, 'GET', '/player')).status, 200, name);
    await openTable(app.port);
    await openPhone(app.port);
  }
});

/** The file is written again a moment after the key was used. */
async function savedKey(path: string, key: string): Promise<{ key: string | null }> {
  for (let i = 0; ; i += 1) {
    const file = JSON.parse(await readFile(path, 'utf8'));
    if (file.key === key || i === 200) return file;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('the first password at home: signed in, on any door that may act as the DM', async (t) => {
  const caller = pretend(t);
  const tls = await makeCert(t);
  const first = { current: null, next: PASSWORD };
  for (const [door, withTls, status] of [['own', false, 200], ['guest', false, 200], ['own', true, 200], ['https', true, 200], ['guest', true, 403]] as const) {
    caller.from = null;
    const app = await start(t, withTls ? { tls } : {});
    // This sign-in was made on this computer, or before there was a certificate.
    let cookie = await join6(atHome(app.port));
    if (door === 'https') cookie = await join6(overTls(app.tlsPort ?? 0, tls.cert));
    const ask = door === 'https' ? overTls(app.tlsPort ?? 0, tls.cert) : atHome(app.port);
    caller.from = door === 'own' ? null : GUEST;
    assert.equal((await ask('POST', '/api/password', { body: first })).status, 401, 'signed out');
    assert.equal((await ask('POST', '/api/password', { cookie, body: first })).status, status, `${door}, ${withTls}`);
  }
});

test('plain HTTP at home closes to other devices the moment the public address opens', async (t) => {
  const caller = pretend(t);
  const app = await startPublic(t);
  const home = atHome(app.port);
  caller.from = GUEST;
  const cookie = await join6(home);
  const dm = await openDm(app.port, cookie);
  caller.from = null;
  const outside = cookieOf(await setUp(app));
  assert.equal(await dm.closed(), 4401);

  caller.from = GUEST;
  assert.equal((await home('GET', '/')).status, 200, 'the page, not a redirect to a port that is not there');
  assert.deepEqual(await sessionOf(home, cookie), { signedIn: false, reason: 'none', way: 'https', isPublic: false, publicUrl: PUBLIC_URL });
  const refused = await signIn(home);
  assert.deepEqual([refused.status, errorOf(refused.body)], [403, 'use-https']);

  // A good sign-in of this computer does not work from another one, for requests or sockets.
  caller.from = null;
  const own = cookieOf(await signIn(home));
  await openDm(app.port, own);
  assert.equal((await home('GET', '/api/sounds', { cookie: own })).status, 200);
  caller.from = GUEST;
  assert.equal((await home('GET', '/api/sounds', { cookie: own })).status, 404);
  assert.equal(await new Client(app.port, 'dm', { cookie: own }).closed(), 4401);
  const change = await home('POST', '/api/password', { cookie: own, body: { current: PASSWORD, next: OTHER } });
  assert.deepEqual([change.status, errorOf(change.body)], [403, 'use-https']);
  assert.equal((await throughProxy(app.publicPort)('GET', '/api/sounds', { cookie: outside })).status, 200);
});

test('in Docker, a signed-in DM teaches the app its home address', async (t) => {
  const app = await start(t, { learnsAddress: true });
  const cookie = await join6(atHome(app.port));
  const at = async (name: string, who?: string): Promise<string | undefined> => {
    await sessionOf(atHome(app.port, name), who);
    return app.addresses[0];
  };
  assert.equal(await at('192.168.1.77'), '127.0.0.1', 'not signed in');
  for (const name of ['localhost', '100.64.1.1', '169.254.1.1']) assert.equal(await at(name, cookie), '127.0.0.1', name);
  assert.equal(await at('192.168.1.77', cookie), '192.168.1.77');
  const session = await sessionOf(atHome(app.port), cookie);
  assert.ok(session.signedIn);
  assert.equal(session.home?.table, `http://192.168.1.77:${app.port}/table`);
  const dm = await openDm(app.port, cookie);
  assert.equal(dm.dm.tableUrl, `http://192.168.1.77:${app.port}/table`);

  const told = await start(t, { learnsAddress: true, homeAddress: '192.168.1.5' });
  await sessionOf(atHome(told.port, '192.168.1.77'), await join6(atHome(told.port)));
  assert.deepEqual(told.addresses, ['192.168.1.5']);
  const plain = await start(t);
  await sessionOf(atHome(plain.port, '192.168.1.77'), await join6(atHome(plain.port)));
  assert.deepEqual(plain.addresses, ['127.0.0.1']);
});
