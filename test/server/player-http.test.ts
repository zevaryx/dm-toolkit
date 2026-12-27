/** The second listener: what it serves, and that its script gets nowhere near the app. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { CODE, Client, http, join6, post, startApp, tempDir } from './helpers.ts';
import type { Reply } from './helpers.ts';

const cspOf = (reply: Reply): string => String(reply.headers['content-security-policy']);
const policy = (app: string): string =>
  "default-src 'none'; script-src 'self' https://www.youtube.com; style-src 'self'; frame-src https://www.youtube.com; " +
  `worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${app}`;

test('it serves three files on the next port, and every answer carries the whole policy', async (t) => {
  const { port } = await startApp(t);
  const app = `http://127.0.0.1:${port}`;
  for (const [path, body] of [['/player?x', 'player html'], ['/web/player.js', 'player js'], ['/web/player.css', 'player css']] as const) {
    const reply = await http(port + 1, 'GET', path);
    assert.deepEqual([reply.status, reply.body], [200, body]);
    assert.equal(cspOf(reply), policy(app));
    assert.equal(reply.headers['x-content-type-options'], 'nosniff');
    assert.equal(reply.headers['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.equal((await http(port, 'GET', path)).status, 404, `${path} is not on the main port`);
  }
  const cached = await http(port + 1, 'GET', '/player', {
    headers: { 'if-none-match': String((await http(port + 1, 'GET', '/player')).headers.etag) },
  });
  assert.deepEqual([cached.status, cspOf(cached)], [304, policy(app)]);

  const cookie = await join6(port);
  const refused: [number, string, string, Record<string, string>, string][] = [
    [404, 'GET', '/', { cookie }, app], [404, 'GET', '/table', { cookie }, app], [404, 'GET', '/api/sounds', { cookie }, app],
    [404, 'GET', '/api/session', { cookie }, app], [404, 'GET', '/web/dm.js', { cookie }, app],
    [405, 'POST', '/api/join', { cookie, origin: `http://127.0.0.1:${port + 1}` }, app], [405, 'POST', '/player', {}, app],
    [403, 'GET', '/player', { host: 'evil.test' }, "'none'"], [403, 'GET', '/player', { host: 'localhost:99999' }, "'none'"],
  ];
  for (const [status, method, path, headers, ancestors] of refused) {
    const reply = await http(port + 1, method, path, { headers });
    assert.deepEqual([reply.status, cspOf(reply), reply.headers['x-content-type-options']], [status, policy(ancestors), 'nosniff'], path);
    assert.equal(reply.headers['set-cookie'], undefined);
  }
  const named = await http(port + 1, 'GET', '/player', { headers: { host: `localhost:${port + 1}` } });
  assert.equal(cspOf(named), policy(`http://localhost:${port}`), 'the name that was used');
});

test('what is not HTTP gets no answer, since Node would send one without the policy', async (t) => {
  const { port } = await startApp(t);
  const socket = connect(port + 1, '127.0.0.1');
  let answer = '';
  socket.on('data', (data) => (answer += String(data)));
  socket.on('error', () => undefined);
  socket.write('no http\r\n\r\n');
  await once(socket, 'close');
  assert.equal(answer, '');
  assert.equal((await http(port + 1, 'GET', '/player')).status, 200);
});

test('from its origin nobody can post to the app or connect to it, even with the cookie of the DM', async (t) => {
  const { port } = await startApp(t);
  const cookie = await join6(port);
  const origin = `http://127.0.0.1:${port + 1}`;
  for (const path of ['/api/join', '/api/signout', '/api/maps?name=x', '/api/sounds?name=x&group=music']) {
    assert.equal((await post(port, path, { code: CODE, remember: true }, { cookie, origin })).status, 403, path);
  }
  for (const role of ['dm', 'table'] as const) assert.equal(await new Client(port, role, { cookie, origin }).refused(), 403, role);
  const own = new Client(port + 1, 'dm', { cookie });
  assert.equal(await own.closed(), 1006);
  assert.deepEqual([own.messages, own.refusedWith], [[], null], 'its own port closes every upgrade');
});

test('a taken second port stops the start, and port 0 finds a free pair', async (t) => {
  const { port } = await startApp(t);
  assert.equal((await http(port + 1, 'GET', '/player')).status, 200);
  const blocker = createServer().listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  t.after(() => blocker.close());
  const address = blocker.address();
  assert.ok(address !== null && typeof address === 'object');
  await assert.rejects(startApp(t, { port: address.port - 1 }), { code: 'EADDRINUSE', port: address.port });
  await assert.rejects(http(address.port - 1, 'GET', '/'), /ECONNREFUSED/, 'the first port is given back');
});

test('with HTTPS the player has a secure port of its own', async (t) => {
  const dir = await tempDir(t);
  const [certFile, keyFile] = [join(dir, 'cert.pem'), join(dir, 'key.pem')];
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
  } catch {
    return t.skip('openssl is not installed');
  }
  const cert = await readFile(certFile);
  const { port, tlsPort } = await startApp(t, { tls: { cert, key: await readFile(keyFile), port: 0 } });
  assert.ok(tlsPort !== null);
  const policyOf = async (at: number, path: string): Promise<string> => {
    const req = httpsRequest({ host: '127.0.0.1', port: at, path, ca: cert, checkServerIdentity: () => undefined, agent: false });
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    assert.equal(res.statusCode, 200);
    return res.headers['content-security-policy'];
  };
  assert.equal(await policyOf(tlsPort + 1, '/player'), policy(`https://127.0.0.1:${tlsPort}`));
  assert.ok((await policyOf(tlsPort, '/table')).includes(`frame-src https://127.0.0.1:${tlsPort + 1};`));
  assert.equal(cspOf(await http(port + 1, 'GET', '/player')), policy(`http://127.0.0.1:${port}`));
});
