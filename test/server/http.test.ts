import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createAuth } from '../../src/server/auth.ts';
import { SERVER_TIMEOUTS, answerText, createHttp, giveBodyTime, staticFile } from '../../src/server/http.ts';
import { CODE, send, startServer } from './pictures-helpers.ts';

/** Sends raw text and keeps what comes back. */
function raw(t: TestContext, port: number, text: string): { socket: Socket; got(): string; closed: Promise<number> } {
  const started = Date.now();
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  let got = '';
  socket.on('data', (chunk) => (got += chunk.toString()));
  socket.on('error', () => undefined);
  socket.write(text);
  // Not events.once, which fails on 'error': being cut off can also arrive as a reset.
  const closed = new Promise<number>((resolve) => {
    socket.once('close', () => resolve(Date.now() - started));
  });
  return { socket, got: () => got, closed };
}

/** Sends a little of the body every 100 ms. */
function trickle(t: TestContext, socket: Socket): void {
  const timer = setInterval(() => socket.writable && socket.write('x'), 100);
  t.after(() => clearInterval(timer));
}

const head = (method: string, path: string, extra: string[] = []): string =>
  [`${method} ${path} HTTP/1.1`, 'Host: 127.0.0.1', ...extra, '', ''].join('\r\n');

test('the guard runs before the routes of other parts, and they run before everything else', async (t) => {
  const seen: string[] = [];
  const { port, origin } = await startServer(t, {
    files: new Map([['/', staticFile('text/plain', Buffer.from('page'))]]),
    routes: [{
      async handle(req, res) {
        seen.push(req.url ?? '');
        if (req.url !== '/mine') return false;
        answerText(req, res, 200, 'picture');
        return true;
      },
    }],
  });
  assert.equal((await send(port, 'GET', '/mine', { headers: { host: 'evil.test' } })).status, 403);
  assert.equal((await send(port, 'POST', '/mine')).status, 403);
  assert.deepEqual(seen, []);
  const mine = await send(port, 'POST', '/mine', { headers: { origin } });
  assert.equal(mine.body.toString(), 'picture');
  assert.equal(mine.headers['x-content-type-options'], 'nosniff');
  assert.equal((await send(port, 'GET', '/')).body.toString(), 'page');
  assert.equal((await send(port, 'GET', '/maps/sample.png')).status, 404);
});

test('isDm needs a sign-in, and with HTTPS on it needs HTTPS or the own computer', async () => {
  const auth = createAuth(CODE, null);
  const answers: boolean[] = [];
  let tlsPort: number | null = null;
  const http = createHttp({
    files: new Map(), auth, saveDevices: async () => undefined, closeDevice: () => undefined,
    tlsPort: () => tlsPort, log: () => undefined,
    routes: [{
      async handle(req, res, isDm) {
        answers.push(isDm());
        answerText(req, res, 200, '');
        return true;
      },
    }],
  });
  const cookieFor = (secure: boolean): string => {
    const joined = auth.join({ address: 'x', own: true, code: CODE, remember: false, secure });
    return joined.ok ? joined.cookie.split(';')[0] ?? '' : '';
  };
  const cookies = { plain: cookieFor(false), secure: cookieFor(true) };
  const ask = async (remoteAddress: string, secure: boolean, cookie: string): Promise<boolean | undefined> => {
    const server = createServer((req, res) => {
      Object.defineProperty(req.socket, 'remoteAddress', { value: remoteAddress });
      http.handle(req, res, secure);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await send((server.address() as AddressInfo).port, 'GET', '/x', { headers: { cookie } });
    server.close();
    return answers.pop();
  };
  const [guest, own] = ['192.168.1.20', '127.0.0.1'];
  assert.equal(await ask(guest, false, ''), false);
  assert.equal(await ask(guest, false, cookies.plain), true);
  tlsPort = 8443;
  assert.equal(await ask(guest, false, cookies.plain), false);
  assert.equal(await ask(own, false, cookies.plain), true);
  assert.equal(await ask(guest, true, cookies.secure), true);
  assert.equal(await ask(guest, true, cookies.plain), false);
});

test('Node cuts off an upload at requestTimeout even while data flows, so it must allow the longest', async (t) => {
  let reached = 0;
  const server = createServer(
    { headersTimeout: 300, requestTimeout: 300, connectionsCheckingInterval: 50 },
    (req, res) => {
      reached += 1;
      req.resume();
      req.on('error', () => undefined);
      req.on('end', () => setTimeout(() => res.end('late'), 600));
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const upload = raw(t, port, head('POST', '/', ['Content-Length: 1000']));
  trickle(t, upload.socket);
  assert.ok(await upload.closed < 1000);
  assert.match(upload.got(), /^HTTP\/1\.1 408 /);
  // Time after the end of the body does not count, so preparing a map may take longer.
  assert.equal((await send(port, 'GET', '/')).body.toString(), 'late');
  assert.equal(reached, 2);
  assert.ok(SERVER_TIMEOUTS.requestTimeout > 10 * 60_000 + SERVER_TIMEOUTS.headersTimeout);
});

test('a body that never ends is cut off after 10 s, except for an accepted upload', { timeout: 30_000 }, async (t) => {
  const { port, origin } = await startServer(t, {
    files: new Map([['/', staticFile('text/plain', Buffer.from('page'))]]),
    routes: [{
      async handle(req, res) {
        if (req.url !== '/accepted') return false;
        giveBodyTime(req, 13_000);
        for await (const _chunk of req);
        answerText(req, res, 200, 'done');
        return true;
      },
    }],
  });
  const length = 'Content-Length: 1000';
  const from = `Origin: ${origin}`;
  const host = (text: string): string => text.replace('127.0.0.1\r\n', `127.0.0.1:${port}\r\n`);
  const answered = raw(t, port, host(head('GET', '/', [length])));
  const chunked = raw(t, port, host(head('POST', '/api/join', [from, 'Transfer-Encoding: chunked'])));
  const join = raw(t, port, host(head('POST', '/api/join', [from, length])));
  const refused = raw(t, port, host(head('POST', '/nothing', [from, length])));
  const accepted = raw(t, port, host(head('POST', '/accepted', [from, length])));
  const noHeaders = raw(t, port, 'GET / HTTP/1.1\r\nHost: 127');
  for (const { socket } of [answered, join, refused, accepted]) trickle(t, socket);

  assert.ok(await refused.closed < 3000, 'a refusal closes shortly after');
  assert.match(refused.got(), /^HTTP\/1\.1 405 [\s\S]*Connection: close[\s\S]*Method not allowed$/);
  for (const [what, { closed }] of Object.entries({ answered, chunked, join })) {
    const ms = await closed;
    assert.ok(ms > 9_500 && ms < 12_000, `${what}: ${ms}`);
  }
  assert.match(answered.got(), /^HTTP\/1\.1 200 [\s\S]*page$/);
  assert.equal(join.got(), '');
  assert.equal(accepted.socket.destroyed, false);
  const [acceptedMs, headersMs] = await Promise.all([accepted.closed, noHeaders.closed]);
  assert.ok(acceptedMs > 12_500 && acceptedMs < 15_000, `accepted: ${acceptedMs}`);
  assert.ok(headersMs > 9_500 && headersMs < 16_000, `headers: ${headersMs}`);
});

test('a refusal is readable while the client is still sending, and normal requests keep the connection', async (t) => {
  const { port, origin } = await startServer(t, { routes: [] });
  const body = Buffer.alloc(3 * 1024 * 1024);
  const big = await send(port, 'POST', '/api/join', { headers: { origin }, body });
  assert.deepEqual([big.status, big.headers.connection], [413, 'close']);
  const wrong = await send(port, 'POST', '/api/join', { headers: { origin: 'http://evil.test' }, body });
  assert.deepEqual([wrong.status, wrong.headers.connection], [403, 'close']);

  const two = raw(t, port, head('GET', '/a'));
  await once(two.socket, 'data');
  two.socket.write(head('GET', '/b'));
  await once(two.socket, 'data');
  assert.equal(two.got().match(/HTTP\/1\.1 404/g)?.length, 2);
  assert.equal(two.socket.destroyed, false);
});
