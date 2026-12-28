import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { banner, readFlags } from '../../src/server/main.ts';
import { firstCampaign } from './campaign-rig.ts';
import { cookieOf, fakePages, openDm, post, tempDir, until } from './helpers.ts';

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
  const child = spawn(process.execPath,
    ['--disable-warning=ExperimentalWarning', join(root, 'src', 'server', 'main.ts'), ...args]);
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
