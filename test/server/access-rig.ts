/** The app with its public door, callers that seem to come from anywhere, and a hash that takes no time. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { Socket } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { AppOptions } from '../../src/server/app.ts';
import type { Hasher } from '../../src/server/password.ts';
import type { SessionAnswer } from '../../src/shared/access.ts';
import { Client, http, startApp, tempDir } from './helpers.ts';
import type { Reply, TestApp } from './helpers.ts';

export const PUBLIC_URL = 'https://dnd.example.com';
export const PUBLIC_HOST = 'dnd.example.com';
export const PASSWORD = 'correct horse battery';
export const OTHER = 'another long password';
export const GUEST = '192.168.1.31';
export const STRANGER = '203.0.113.7';

/** Only for tests: scrypt takes a quarter of a second each time. */
export const quickHash: Hasher = async (text, salt) => createHash('sha256').update(salt).update(text).digest();

/** From now on, all connections in this process seem to come from this address. Null: as they are. */
export function pretend(t: TestContext): { from: string | null } {
  const state: { from: string | null } = { from: null };
  // What remoteAddress asks. The property itself cannot be replaced.
  const real: unknown = Reflect.get(Socket.prototype, '_getpeername');
  if (typeof real !== 'function') throw new Error('Node has changed: _getpeername is gone');
  Object.defineProperty(Socket.prototype, '_getpeername', {
    configurable: true, writable: true,
    value(this: Socket) {
      const { from } = state;
      return from === null ? real.call(this) : { address: from, family: 'IPv4', port: 50_000 };
    },
  });
  t.after(() => Object.defineProperty(Socket.prototype, '_getpeername', { configurable: true, writable: true, value: real }));
  return state;
}

export function start(t: TestContext, extra: Partial<AppOptions> = {}, dir?: string): Promise<TestApp> {
  return startApp(t, { hash: quickHash, ...extra }, dir);
}
export async function startPublic(
  t: TestContext, extra: Partial<AppOptions> = {}, dir?: string,
): Promise<TestApp & { publicPort: number }> {
  const app = await start(t, { publicDoor: { url: PUBLIC_URL, port: 0 }, ...extra }, dir);
  if (app.publicPort === null) throw new Error('no public port');
  return { ...app, publicPort: app.publicPort };
}

export type Ask = (method: string, path: string, o?: {
  cookie?: string; body?: unknown; headers?: Record<string, string>;
}) => Promise<Reply>;

const headersFor = (host: string, origin: string, method: string, cookie: string | undefined, more = {}): Record<string, string> => ({
  host, ...(method === 'POST' ? { origin, 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...more,
});

/** As a browser asks through the proxy. */
export function throughProxy(port: number, from: string | null = STRANGER): Ask {
  return (method, path, { cookie, body, headers } = {}) => http(port, method, path, {
    headers: headersFor(PUBLIC_HOST, PUBLIC_URL, method, cookie, { ...(from ? { 'x-forwarded-for': from } : {}), ...headers }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
export function atHome(port: number, name = '127.0.0.1'): Ask {
  const host = `${name}:${port}`;
  return (method, path, { cookie, body, headers } = {}) => http(port, method, path, {
    headers: headersFor(host, `http://${host}`, method, cookie, headers),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
export function overTls(port: number, ca: Buffer): Ask {
  const host = `127.0.0.1:${port}`;
  return async (method, path, { cookie, body, headers } = {}) => {
    const req = httpsRequest({
      host: '127.0.0.1', port, method, path, ca, checkServerIdentity: () => undefined, agent: false,
      headers: headersFor(host, `https://${host}`, method, cookie, headers),
    });
    req.end(body === undefined ? undefined : JSON.stringify(body));
    const [res] = await once(req, 'response');
    let text = '';
    for await (const chunk of res) text += chunk;
    return { status: res.statusCode, headers: res.headers, body: text };
  };
}

export async function makeCert(t: TestContext): Promise<{ cert: Buffer; key: Buffer; port: number }> {
  const dir = await tempDir(t);
  const [cert, key] = [join(dir, 'c.pem'), join(dir, 'k.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { cert: await readFile(cert), key: await readFile(key), port: 0 };
}

export async function sessionOf(ask: Ask, cookie?: string): Promise<SessionAnswer> {
  return JSON.parse((await ask('GET', '/api/session', { cookie })).body);
}
/** The key of a link such as https://name/#setup=key. */
export const keyIn = (url: string | null): string => url?.split('=')[1] ?? '';

export const publicClient = (port: number, role: 'dm' | 'table' | 'player', cookie = '', o: { origin?: string | null; host?: string } = {}): Client =>
  new Client(port, role, { host: PUBLIC_HOST, origin: PUBLIC_URL, cookie, ...o });
