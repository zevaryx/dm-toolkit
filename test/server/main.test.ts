import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmod, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { banner, readFlags } from '../../src/server/main.ts';
import { firstCampaign } from './campaign-rig.ts';
import { cookieOf, fakePages, http, openDm, post, tempDir, until } from './helpers.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** A copy of the app with fake pages, so that the real data folder is not touched. */
async function copyApp(t: TestContext, withPages = true): Promise<string> {
  const root = await tempDir(t);
  await cp(join(REPO, 'src'), join(root, 'src'), { recursive: true });
  await cp(join(REPO, 'package.json'), join(root, 'package.json'));
  await symlink(join(REPO, 'node_modules'), join(root, 'node_modules'), 'junction');
  if (withPages) {
    await fakePages(root);
    // The fake starter map is no picture, so the first start is made here.
    const db = await firstCampaign(join(root, 'data'), { col: 1, row: 1 });
    await db.backup('made-by-you');
    db.close();
  }
  return root;
}

interface Run { child: ChildProcess; out(): string; err(): string; exit: Promise<number | null> }

function run(t: TestContext, root: string, ...args: string[]): Run {
  return runWith(t, {}, root, ...args);
}
/** Started from the folder above the app, so that a relative path is not by chance the program's. */
function runWith(t: TestContext, env: Record<string, string>, root: string, ...args: string[]): Run {
  const child = spawn(process.execPath,
    ['--disable-warning=ExperimentalWarning', join(root, 'src', 'server', 'main.ts'), ...args],
    { cwd: join(root, '..'), env: { ...process.env, ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  t.after(() => child.kill('SIGKILL'));
  return { child, out: () => out, err: () => err, exit: once(child, 'close').then(([code]) => code) };
}

/** Free, and so is the next one. */
async function freePort(): Promise<number> {
  for (;;) {
    const server = createServer().listen(0);
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const next = createServer().listen(address.port + 1);
    const isFree = await once(next, 'listening').then(() => true, () => false);
    for (const open of [server, next].filter((s) => s.listening)) {
      open.close();
      await once(open, 'close');
    }
    if (isFree) return address.port;
  }
}

test('the terminal text matches the design', () => {
  const base = { port: 3000, tlsPort: null, joinCode: '482913', platform: 'linux' as const };
  assert.equal(banner({ ...base, addresses: ['192.168.1.20'] }), `D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

Join code: 482 913

Keep this window open. Press Ctrl+C to stop.
`);
  const several = banner({ ...base, addresses: ['192.168.1.20', '10.0.0.5'], platform: 'win32' });
  assert.match(several, /If phones cannot connect, try: http:\/\/10\.0\.0\.5:3000\n/);
  assert.match(several, /If Windows asks, allow access on private networks\./);
  const offline = banner({ ...base, addresses: [] });
  assert.match(offline, /No Wi-Fi or network found\. Only this computer can connect\./);
  assert.doesNotMatch(offline, /phone|Raspberry/);
  const secure = banner({ ...base, tlsPort: 3443, addresses: ['192.168.1.20'] });
  assert.match(secure, /phone, same Wi-Fi\): {6}https:\/\/192\.168\.1\.20:3443\n/);
  assert.match(secure, /http:\/\/192\.168\.1\.20:3000\/table/);
});

test('flags', () => {
  assert.deepEqual(readFlags([]), { show: null, port: 3000, tls: null });
  assert.deepEqual(readFlags(['-p', '3001', '--cert', 'c', '--key', 'k']),
    { show: null, port: 3001, tls: { cert: 'c', key: 'k' } });
  assert.deepEqual(readFlags(['--port', '65534']), { show: null, port: 65534, tls: null });
  assert.deepEqual(readFlags(['--port', '65091', '--cert', 'c', '--key', 'k']),
    { show: null, port: 65091, tls: { cert: 'c', key: 'k' } });
  assert.deepEqual(readFlags(['-h']), { show: 'help' });
  for (const args of [['--port', '0'], ['--port', '65535'], ['--port', '65092', '--cert', 'c', '--key', 'k'], ['--port', 'x'], ['--port', '1e3'], ['--port', '']]) {
    assert.throws(() => readFlags(args), /The port must be a number/, args.join(' '));
  }
  assert.deepEqual(readFlags(['--restore', 'latest']), { show: 'restore', which: 'latest' });
  for (const args of [['--restore'], ['--cert', 'c'], ['--key', 'k'], ['--nope'], ['extra'], ['--port']]) {
    assert.throws(() => readFlags(args), Error, args.join(' '));
  }
});

test('start, busy port, Ctrl+C, and going back to a backup', { skip: process.platform === 'win32' }, async (t) => {
  const root = await copyApp(t);
  const port = await freePort();
  const app = run(t, root, '--port', String(port));
  await until(() => app.out().includes('Press Ctrl+C'), `the banner; stderr: ${app.err()}`);
  const code = /Join code: (\d{3}) (\d{3})/.exec(app.out());
  assert.ok(code);

  const second = run(t, await copyApp(t), '--port', String(port));
  assert.equal(await second.exit, 1);
  const advice = (base: number, used: number): string =>
    `The app needs ports ${base} and ${base + 1}. Port ${used} is already in use. ` +
    `The app may already be open in another window. Close it, or start with --port ${base + 10}.\n`;
  assert.equal(second.err(), advice(port, port));
  const between = run(t, await copyApp(t), '--port', String(port - 1)); // its second port is the first one's
  assert.equal(await between.exit, 1);
  assert.equal(between.err(), advice(port - 1, port));

  const cookie = cookieOf(await post(port, '/api/join', { code: `${code[1]}${code[2]}`, remember: true }));
  const dm = await openDm(port, cookie);
  await until(() => app.out().includes('\nDM screen connected.\n'), 'the event line');
  const { id: mapId, tokens } = dm.dm.open;
  const moved = { name: 'token.move', mapId, tokenId: tokens[0]?.id, to: { col: 2, row: 3 }, input: 'keys' };
  assert.deepEqual(await dm.send(moved), { ok: true });

  const tooEarly = run(t, root, '--restore', 'latest');
  assert.equal(await tooEarly.exit, 1);
  assert.equal(tooEarly.err(), 'The app is running. Stop it first, then try again. Nothing was changed.\n');
  app.child.kill('SIGINT');
  app.child.kill('SIGINT');
  assert.equal(await app.exit, 0);
  assert.equal(app.err(), '');

  const colOf = async (): Promise<unknown> => {
    const db = await firstCampaign(join(root, 'data'));
    const col = db.sql.prepare('SELECT col FROM placement').get()?.col;
    db.close();
    return col;
  };
  assert.equal(await colOf(), 2);
  const phonesPath = join(root, 'data', 'phones.json');
  const phones = { version: 1, table: 'hash of a table', seen: true, phones: [] };
  await writeFile(phonesPath, JSON.stringify(phones));
  const restore = run(t, root, '--restore', 'latest');
  assert.equal(await restore.exit, 0, restore.err());
  assert.equal(restore.out(), 'Backup restored. Start the app with: npm start\n');
  assert.deepEqual(JSON.parse(await readFile(phonesPath, 'utf8')), { ...phones, seen: false });
  assert.equal(await colOf(), 1);
});

test('start errors go to stderr with a non-zero exit', async (t) => {
  const root = await copyApp(t, false);
  const cases: [string[], RegExp][] = [
    [[], /^Cannot read .*dm\.html\. The pages are not built\. Start the app with npm start/],
    [['--cert', 'missing.pem', '--key', 'missing.pem'], /^Cannot read the --cert file: /],
    [['--cert', 'c.pem'], /^Use --cert and --key together\.\n$/],
  ];
  for (const [args, message] of cases) {
    const failed = run(t, root, ...args);
    assert.equal(await failed.exit, 1);
    assert.match(failed.err(), message);
    assert.equal(failed.out(), '');
  }
  const version = run(t, root, '--version');
  assert.equal(await version.exit, 0);
  assert.equal(version.out(), '0.1.0\n');
});

// ---- Sharing: data folder, public address, shortcuts, password

const BASE = { port: 3000, tlsPort: null, joinCode: '482913', platform: 'linux' as const, addresses: ['192.168.1.20'] };
const PUBLIC_URL = 'https://dnd.example.com';
const IN_USE = 'The app is running. Stop it, then run this again.\n';

test('the terminal text with a password, a public address, and in Docker', () => {
  assert.equal(banner({ ...BASE, hasPassword: true }), `D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

DM devices sign in with your password.

Keep this window open. Press Ctrl+C to stop.
`);
  assert.equal(banner({ ...BASE, addresses: ['192.168.1.20', '10.0.0.5'], hasPassword: true, publicUrl: PUBLIC_URL }), `D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
Table display (projector):          http://192.168.1.20:3000/table
DM screen (away from home):         https://dnd.example.com

DM devices sign in with your password.

Keep this window open. Press Ctrl+C to stop.
`);
  assert.equal(banner({ ...BASE, publicUrl: PUBLIC_URL, setupUrl: `${PUBLIC_URL}/#setup=abc` }), `D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

The public address is off until you set a password. Open this link once:
https://dnd.example.com/#setup=abc

Join code: 482 913

Keep this window open. Press Ctrl+C to stop.
`);
  assert.equal(banner({ ...BASE, addresses: [], isDocker: true }), `D&D DM Toolkit is running.

DM screen (phone, same Wi-Fi):      http://SERVER-ADDRESS:3000
Table display (projector):          http://SERVER-ADDRESS:3000/table
SERVER-ADDRESS is the home address of the computer running Docker. To show it here, set DMTK_HOME_ADDRESS.

Join code: 482 913

To stop: docker compose down
`);
  assert.match(banner({ ...BASE, tlsPort: 3443, hasPassword: true, publicUrl: PUBLIC_URL }), /phone, same Wi-Fi\): {6}https:/, 'HTTPS at home still takes the password');
});

test('flags for sharing: a flag wins over its variable, and an empty variable is none', () => {
  const plain = { show: null, port: 3000, tls: null };
  const env = { DMTK_DATA: '/from/env', DMTK_PUBLIC_URL: 'https://env.example.com', DMTK_HOME_ADDRESS: '192.168.1.5', DMTK_DOCKER: '1' };
  assert.deepEqual(readFlags([], env),
    { ...plain, dataDir: '/from/env', publicUrl: 'https://env.example.com', homeAddress: '192.168.1.5', isDocker: true });
  assert.deepEqual(readFlags(['--data', 'here', '--public-url', 'https://flag.example.com', '--open'], { ...env, DMTK_HOME_ADDRESS: '', DMTK_DOCKER: '' }),
    { ...plain, dataDir: 'here', publicUrl: 'https://flag.example.com', open: true });
  assert.deepEqual(readFlags([], { DMTK_DATA: '', DMTK_PUBLIC_URL: '', DMTK_HOME_ADDRESS: '', DMTK_DOCKER: '0' }), plain);
  assert.deepEqual(readFlags(['--reset-password'], { DMTK_PUBLIC_URL: 'nonsense' }), { show: 'reset-password' });
  assert.deepEqual(readFlags(['--restore', 'latest'], env), { show: 'restore', which: 'latest', dataDir: '/from/env' });
  assert.throws(() => readFlags(['--data', '']), /--data/);
  assert.throws(() => readFlags(['--port', '65455'], env), /from 1 to 65454\./);
  assert.deepEqual(readFlags(['--port', '65454', '--public-url', PUBLIC_URL]), { ...plain, port: 65454, publicUrl: PUBLIC_URL });

  for (const [given, url] of [['HTTPS://DND.Example.com/', PUBLIC_URL], ['https://dnd.example.com:443', PUBLIC_URL], ['https://dnd.example.com:65534', `${PUBLIC_URL}:65534`]] as const) {
    assert.deepEqual(readFlags(['--public-url', given]), { ...plain, publicUrl: url }, given);
  }
  for (const value of ['', 'dnd.example.com', 'http://dnd.example.com', 'ftp://x']) {
    assert.throws(() => readFlags(['--public-url', value]),
      { message: `The public address must start with https://, for example https://dnd.example.com. You gave: ${value}` });
  }
  for (const rest of ['', 'a/b', 'a?x', 'a?', 'a#x', 'a#', 'me@a', 'me:pw@a', '203.0.113.7', '1', '0x7f.1', '[::1]', 'a:65535', 'a:0', 'a:x', 'a b', 'a\\b', 'a//']) {
    const value = `https://${rest}`;
    assert.throws(() => readFlags(['--public-url', value]),
      { message: `The public address must be only a name, for example https://dnd.example.com. You gave: ${value}` });
  }
  for (const value of ['home', '192.168.1', '::1', '203.0.113.7', '192.168.1.5:3000']) {
    assert.throws(() => readFlags([], { DMTK_HOME_ADDRESS: value }),
      { message: `DMTK_HOME_ADDRESS must be a number such as 192.168.1.20. You gave: ${value}` });
  }
});

/** A command that a start finds instead of the browser. It keeps the address it was given. */
async function fakeBrowser(t: TestContext, works = true): Promise<{ env: Record<string, string>; opened(): Promise<string[]> }> {
  const dir = await tempDir(t);
  const list = join(dir, 'opened');
  await writeFile(list, '');
  for (const name of ['xdg-open', 'open']) {
    await writeFile(join(dir, name), `#!/bin/sh\necho "$1" >> '${list}'\nexit ${works ? 0 : 3}\n`);
    await chmod(join(dir, name), 0o755);
  }
  return {
    env: { PATH: `${dir}:${process.env.PATH}` },
    opened: async () => (await readFile(list, 'utf8')).split('\n').filter((line) => line !== ''),
  };
}
const stopped = async (app: Run): Promise<void> => {
  app.child.kill('SIGINT');
  assert.equal(await app.exit, 0, app.err());
};
const started = (app: Run): Promise<unknown> => until(() => app.out().includes('Press Ctrl+C'), 'the banner');

test('a shortcut: the browser opens signed in, a second start opens the same app, and the password can be reset', { skip: process.platform === 'win32' }, async (t) => {
  const root = await copyApp(t);
  const dataDir = join(root, 'my games');
  await cp(join(root, 'data'), dataDir, { recursive: true });
  const port = await freePort();
  const browser = await fakeBrowser(t);
  // Relative to where it was started, and the flag wins.
  const relative = join(root, 'my games').slice(join(root, '..').length + 1);
  const args = ['--data', relative, '--port', String(port), '--open'];
  const env = { ...browser.env, DMTK_DATA: join(root, 'not here') };

  const before = await readdir(join(root, 'data'));
  const app = runWith(t, env, root, ...args);
  await until(() => app.out().endsWith('Opening the DM page in your browser…\n'), `the last line; stderr: ${app.err()}`);
  const key = async (nth: number): Promise<string> => {
    let found: string[] = [];
    for (let i = 0; i < 1000 && found.length <= nth; i += 1) {
      found = await browser.opened();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(found.length, nth + 1);
    return found[nth] ?? '';
  };
  const signIn = (url: string): ReturnType<typeof post> => {
    const [page, secret] = url.split('/#key=');
    assert.equal(page, `http://localhost:${port}`);
    return post(port, '/api/join', { key: secret, remember: true });
  };
  const joined = await signIn(await key(0));
  assert.equal(joined.status, 200);

  const second = runWith(t, env, root, ...args);
  assert.equal(await second.exit, 0, second.err());
  assert.equal(second.out(), 'D&D DM Toolkit is already running in another window.\n');
  const again = await key(1);
  assert.equal((await signIn(again)).status, 200, 'with a key of its own');
  assert.equal((await signIn(again)).status, 401);

  const third = runWith(t, env, root, '--data', relative, '--port', String(port + 200));
  assert.equal(await third.exit, 1, 'without --open it is an error, as before');
  assert.match(third.err(), /^The saved campaign is in use\./);

  const cookie = cookieOf(joined);
  const set = await post(port, '/api/password', { current: null, next: 'correct horse battery' }, { cookie });
  assert.equal(set.status, 200, set.body);
  const files = [join(dataDir, 'password.json'), join(dataDir, 'devices.json')];
  const kept = await Promise.all(files.map((file) => readFile(file, 'utf8')));
  const tooEarly = runWith(t, env, root, '--data', relative, '--reset-password');
  assert.equal(await tooEarly.exit, 1);
  assert.equal(tooEarly.err(), IN_USE);
  assert.deepEqual(await Promise.all(files.map((file) => readFile(file, 'utf8'))), kept);
  const fourth = runWith(t, env, root, ...args);
  assert.equal(await fourth.exit, 0);
  assert.equal(await key(2), `http://localhost:${port}/`, 'no key while there is a password');
  await stopped(app);

  const reset = (): Run => runWith(t, env, root, '--data', relative, '--reset-password');
  const done = reset();
  assert.equal(await done.exit, 0, done.err());
  assert.equal(done.out(), 'The DM password was removed. All DM devices are signed out. Your maps and sounds are kept. Start the app again.\n');
  const nothing = reset();
  assert.equal(await nothing.exit, 0);
  assert.equal(nothing.out(), 'No DM password is set. Nothing changed.\n');

  const last = runWith(t, env, root, '--data', relative, '--port', String(port));
  await started(last);
  assert.match(last.out(), /\nJoin code: \d{3} \d{3}\n/);
  const session = await http(port, 'GET', '/api/session', { headers: { cookie: cookieOf(set) } });
  assert.equal(JSON.parse(session.body).signedIn, false);
  await stopped(last);
  assert.deepEqual(await readdir(join(root, 'data')), before, 'the default folder was not touched');
  assert.ok(!(await readdir(root)).includes('not here'));
});

test('without a browser the address is printed, but never the key', { skip: process.platform === 'win32' }, async (t) => {
  const root = await copyApp(t);
  const port = await freePort();
  const browser = await fakeBrowser(t, false);
  const app = runWith(t, browser.env, root, '--port', String(port), '--open');
  await until(() => app.out().includes('yourself.\n'), 'the advice');
  assert.ok(app.out().endsWith(`Could not open the browser. Open http://localhost:${port} yourself.\n`));
  assert.doesNotMatch(app.out(), /key=/);
  // A file from a crash names a port where another program answers: the start is a normal one.
  await stopped(app);
  await writeFile(join(root, 'data', 'running.json'), JSON.stringify({ version: 1, pid: 1, port: port + 1, key: null }));
  const next = runWith(t, browser.env, root, '--port', String(port), '--open');
  await started(next);
  await stopped(next);
});

test('damaged and half-written password files can be reset, and nothing else is removed', async (t) => {
  const root = await copyApp(t);
  const data = join(root, 'data');
  await writeFile(join(data, 'password.json'), '{');
  await writeFile(join(data, 'password.json.tmp'), 'half');
  await writeFile(join(data, 'devices.json'), 'broken');
  const port = String(await freePort());
  const failed = run(t, root, '--port', port);
  assert.equal(await failed.exit, 1);
  assert.equal(failed.err(), 'The saved password could not be read, so the app did not start. Run it once with --reset-password, then start again.\n');
  const before = await readdir(data);
  const reset = run(t, root, '--reset-password');
  assert.equal(await reset.exit, 0, reset.err());
  const gone = ['password.json', 'password.json.tmp', 'devices.json'];
  assert.deepEqual((await readdir(data)).filter((name) => name !== 'campaign.db-wal'),
    before.filter((name) => !gone.includes(name) && name !== 'campaign.db-wal'));

  await rm(data, { recursive: true });
  const empty = run(t, root, '--reset-password');
  assert.equal(await empty.exit, 0);
  assert.equal(empty.out(), 'No DM password is set. Nothing changed.\n');
  assert.ok(!(await readdir(root)).includes('data'), 'no folder is made');
});

test('messages name the command of an installed app, and bad settings stop the start', async (t) => {
  const root = await copyApp(t);
  const env = { DMTK_COMMAND: 'dm-toolkit', DMTK_DATA: join(root, 'data') };
  const help = runWith(t, env, root, '--help');
  assert.equal(await help.exit, 0);
  assert.match(help.out(), /\nUsage: dm-toolkit \[options\]\n/);
  assert.match((await (async () => { const h = run(t, root, '-h'); await h.exit; return h.out(); })()), /\nUsage: npm start -- \[options\]\n/);
  const restore = runWith(t, env, root, '--restore', 'latest');
  assert.equal(await restore.exit, 0, restore.err());
  assert.equal(restore.out(), 'Backup restored. Start the app with: dm-toolkit\n');
  await writeFile(join(root, 'data', 'campaign.db'), 'x'.repeat(5000));
  const damaged = runWith(t, env, root);
  assert.equal(await damaged.exit, 1);
  assert.match(damaged.err(), /To use the last backup, run: dm-toolkit --restore latest\n$/);
  const wrong: Record<string, string>[] = [{ DMTK_PUBLIC_URL: 'http://x' }, { DMTK_HOME_ADDRESS: 'x' }];
  for (const bad of wrong) {
    const refused = runWith(t, bad, root);
    assert.equal(await refused.exit, 1);
    assert.match(refused.err(), /You gave: /);
    assert.equal(refused.out(), '');
  }
});

test('with a public address, a taken port names all that are needed', async (t) => {
  const root = await copyApp(t);
  const port = await freePort();
  const taken = createServer().listen(port + 80, '127.0.0.1');
  await once(taken, 'listening');
  t.after(() => taken.close());
  const app = runWith(t, { DMTK_PUBLIC_URL: PUBLIC_URL }, root, '--port', String(port));
  assert.equal(await app.exit, 1);
  assert.match(app.err(), new RegExp(`^The app needs ports ${port}, ${port + 1}, ${port + 80} and ${port + 81}\\. Port ${port + 80} is already in use\\.`));
  await assert.rejects(readFile(join(root, 'data', 'running.json')), { code: 'ENOENT' });
});
