/** Request guard, headers, static files and the join API. */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { originAt } from '../shared/player-origin.ts';
import { ACCESS_STATUS, createAccess } from './access.ts';
import type { Access } from './access.ts';
import { clearedCookie } from './auth.ts';
import type { Auth } from './auth.ts';
import { createGuestLimit } from './guest-limit.ts';
import { callerFrom, isRightHost, publicHostOf } from './network.ts';
import type { Caller } from './network.ts';
import { HOME_ONLY_PAGE, publicAnswer } from './public-door.ts';
import { messageOf } from './store.ts';

/** For signing in and for setting a password, so that whatever can be set can also be used. */
export const MAX_ACCESS_BYTES = 2048;
/** For the whole body of any request. An accepted upload gets more, through giveBodyTime. */
export const BODY_TIME_MS = 10_000;
/** On the public door, for anyone who is not signed in. */
export const GUEST_BODY_TIME_MS = 3000;
/** How long a refused client may go on sending, so that it can read the answer. */
const LINGER_MS = 1000;

/**
 * For both servers. Node counts `requestTimeout` from the first byte of a request to the last byte
 * of its body and cannot change it for one request, so it has to allow the longest upload. The
 * shorter limit on all other bodies is kept here, by giveBodyTime.
 */
export const SERVER_TIMEOUTS = {
  headersTimeout: 10_000, requestTimeout: 11 * 60_000, connectionsCheckingInterval: 5000,
} as const;

export interface StaticFile { type: string; body: Buffer; etag: string }
/** A part of the app that answers some of the paths. */
export interface Routes {
  /** False if the path is not one of its own. */
  handle(req: IncomingMessage, res: ServerResponse, isDm: () => boolean, secure: boolean): Promise<boolean>;
}
export interface HttpOptions {
  /** By request path. Nothing outside this list is served. */
  files: ReadonlyMap<string, StaticFile>;
  auth: Auth;
  /** Asked first and in this order, right after the request guard. */
  routes: readonly Routes[];
  saveDevices(): Promise<void>;
  /** Closes the sockets signed in with this credential. */
  closeDevice(id: string): void;
  /** Null without HTTPS. */
  tlsPort(): number | null;
  /** Default: the join code only, and no public door. */
  access?: Access;
  log(line: string): void;
}

export function staticFile(type: string, body: Buffer): StaticFile {
  return { type, body, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"` };
}

/**
 * Runs before anything else for `request` and `upgrade`. The Host check stops DNS rebinding, and
 * the Origin check stops other websites from using the DM's cookie.
 */
export function passesGuard(req: IncomingMessage, secure: boolean, isUpgrade: boolean): boolean {
  const { host, origin } = req.headers;
  if (host === undefined || !isRightHost(req)) return false;
  if (req.method !== 'POST' && !isUpgrade) return true;
  return origin?.toLowerCase() === `${secure ? 'https' : 'http'}://${host.toLowerCase()}`;
}

/** With HTTPS on, plain HTTP serves DM functions only to the DM's own computer. */
export function mayActAsDm(caller: Caller, secure: boolean, tlsOn: boolean): boolean {
  return secure || !tlsOn || caller.own;
}

export function splitUrl(req: IncomingMessage): { path: string; query: string } {
  const [path = '', query = ''] = (req.url ?? '').split('?', 2);
  return { path, query };
}

function setPageHeaders(res: ServerResponse, host: string, secure: boolean): void {
  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' blob:",
    // Older Safari does not count WebSockets as 'self'.
    `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host}`,
    "media-src 'self' blob:",
    // Only the page around YouTube's player, which has an origin of its own.
    `frame-src ${originAt(secure ? 'https:' : 'http:', host, 1)}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  res.setHeader('Content-Security-Policy', csp.join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

const bodyTimers = new WeakMap<IncomingMessage, NodeJS.Timeout>();

/** Closes the connection if the body is not complete by then, whatever was answered. */
export function giveBodyTime(req: IncomingMessage, ms: number): void {
  clearTimeout(bodyTimers.get(req));
  if (req.complete) return;
  const timer = setTimeout(() => {
    if (!req.complete) req.socket.destroy();
  }, ms).unref();
  bodyTimers.set(req, timer);
  req.once('end', () => clearTimeout(timer));
}

function hasMoreToCome(req: IncomingMessage): boolean {
  const { 'content-length': length = '0', 'transfer-encoding': encoding } = req.headers;
  return !req.complete && (encoding !== undefined || Number(length) > 0);
}

/**
 * Sends a whole answer. With `close`, and for every refusal that comes before the end of the body,
 * the connection ends too. That waits a moment: closing with unread data resets the connection,
 * and the client could lose the answer.
 */
export function answer(
  req: IncomingMessage, res: ServerResponse, status: number, type: string, body: Buffer | string,
  { close = status >= 400 && hasMoreToCome(req) } = {},
): void {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  if (!close) {
    res.writeHead(status).end(body);
    return;
  }
  res.setHeader('Connection', 'close');
  res.writeHead(status).write(body);
  if (!hasMoreToCome(req)) return void res.end();
  const timer = setTimeout(() => res.end(), LINGER_MS);
  req.once('end', () => res.end());
  res.once('close', () => clearTimeout(timer));
  req.resume(); // reads the rest and drops it
}

export function answerText(req: IncomingMessage, res: ServerResponse, status: number, text: string): void {
  res.setHeader('Cache-Control', 'no-store');
  answer(req, res, status, 'text/plain; charset=utf-8', text);
}

export function answerJson(
  req: IncomingMessage, res: ServerResponse, status: number, body: object, options?: { close: boolean },
): void {
  res.setHeader('Cache-Control', 'no-store');
  answer(req, res, status, 'application/json', JSON.stringify(body), options);
}

export function sendFile(req: IncomingMessage, res: ServerResponse, file: StaticFile): void {
  res.setHeader('ETag', file.etag);
  res.setHeader('Cache-Control', 'no-cache'); // always ask, so a new build is seen at once
  if (req.headers['if-none-match'] === file.etag) {
    res.writeHead(304).end();
    return;
  }
  answer(req, res, 200, file.type, file.body);
}

/** Null if it is larger than allowed. Rejects if the client goes away. */
function readBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const add = (chunk: Buffer): void => {
      size += chunk.length;
      if (size <= maxBytes) return void chunks.push(chunk);
      req.off('data', add);
      resolve(null);
    };
    req.on('data', add);
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('close', () => reject(new Error('The request was cut short.')));
  });
}

/** The JSON text of a body, or null after answering the request because it cannot be used. */
export async function acceptBody(
  req: IncomingMessage, res: ServerResponse, maxBytes: number,
): Promise<string | null> {
  const text = await readBody(req, maxBytes);
  if (text === null) {
    answerText(req, res, 413, 'Too large');
    return null;
  }
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (text !== '' && type !== 'application/json') {
    answerText(req, res, 415, 'Send application/json');
    return null;
  }
  return text;
}

/** `body` still holds whatever else was sent. */
function parseJoin(text: string): { body: object; remember: boolean } | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null; // answered with 400
  }
  if (typeof body !== 'object' || body === null || !('remember' in body)) return null;
  const { remember } = body;
  if (typeof remember !== 'boolean') return null;
  return { body, remember };
}

export function createHttp(o: HttpOptions): {
  handle(req: IncomingMessage, res: ServerResponse, secure: boolean): void;
} {
  const access = o.access ?? createAccess({ auth: o.auth, log: o.log });
  const admitGuest = createGuestLimit();

  async function join(
    req: IncomingMessage, res: ServerResponse, secure: boolean, caller: Caller, isPublic: boolean,
  ): Promise<void> {
    const text = await acceptBody(req, res, MAX_ACCESS_BYTES);
    if (text === null) return;
    const wanted = parseJoin(text);
    if (!wanted) return answerText(req, res, 400, 'Bad request');
    // Again, because plain HTTP may have closed to other devices while the body came.
    if (!mayBeDm(caller, secure)) return answerJson(req, res, 403, { error: 'use-https' });
    const result = await access.join({ ...caller, isPublic, secure }, wanted.body, wanted.remember);
    if (!('cookie' in result)) return answerJson(req, res, ACCESS_STATUS[result.error], result);
    if (wanted.remember) await o.saveDevices();
    res.setHeader('Set-Cookie', result.cookie);
    answerJson(req, res, 200, { ok: true });
  }

  /** Asked each time, since a password for the public address can be set while the app runs. */
  const mayBeDm = (caller: Caller, secure: boolean): boolean =>
    mayActAsDm(caller, secure, o.tlsPort() !== null || access.publicOn());

  async function signOut(req: IncomingMessage, res: ServerResponse, secure: boolean): Promise<void> {
    if ((await acceptBody(req, res, MAX_ACCESS_BYTES)) === null) return;
    const device = o.auth.check(req.headers.cookie, secure);
    if ('id' in device) {
      o.auth.remove(device.id);
      o.closeDevice(device.id);
      await o.saveDevices();
    }
    res.setHeader('Set-Cookie', clearedCookie(secure));
    answerJson(req, res, 200, { ok: true });
  }

  async function route(req: IncomingMessage, res: ServerResponse, secure: boolean): Promise<void> {
    // Read now: it is gone once the client disconnects.
    const caller = callerFrom(req);
    if (!caller) {
      res.destroy();
      return;
    }
    const isPublic = publicHostOf(req.socket) !== null;
    const device = (): ReturnType<Auth['check']> => {
      // Nobody is signed in on the public door before it has its password, whatever the cookie.
      const canBe = mayBeDm(caller, secure) && (!isPublic || access.publicOn());
      return canBe ? o.auth.check(req.headers.cookie, secure) : { reason: 'none' };
    };
    const isDm = (): boolean => 'id' in device();
    // Before the guard, since a request that it refuses can hold a connection just as well.
    if (isPublic && !isDm()) {
      giveBodyTime(req, GUEST_BODY_TIME_MS);
      if (!admitGuest(req, res, caller.address)) return;
    }
    if (!passesGuard(req, secure, false)) return answerText(req, res, 403, 'Forbidden');
    const { path } = splitUrl(req);
    const host = req.headers.host ?? '';
    setPageHeaders(res, host, secure);

    const tlsPort = o.tlsPort();
    const dmAllowed = mayBeDm(caller, secure);
    if (isPublic) {
      switch (publicAnswer({ method: req.method ?? '', path, signedIn: isDm() })) {
        case 'pass': break;
        case 'home-only':
          res.setHeader('Cache-Control', 'no-store');
          return answer(req, res, 404, 'text/html; charset=utf-8', HOME_ONLY_PAGE);
        case 'signed-out': return answerJson(req, res, 401, { error: 'signed-out' });
        case 'not-found': return answerText(req, res, 404, 'Not found');
      }
    }
    for (const routes of o.routes) if (await routes.handle(req, res, isDm, secure)) return;
    if (path === '/api/join' || path === '/api/signout') {
      if (req.method !== 'POST') return answerText(req, res, 405, 'Method not allowed');
      if (!dmAllowed) return answerJson(req, res, 403, { error: 'use-https' });
      return path === '/api/join' ? join(req, res, secure, caller, isPublic) : signOut(req, res, secure);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return answerText(req, res, 405, 'Method not allowed');
    if (path === '/api/session') {
      return answerJson(req, res, 200, access.session({ device: device(), isPublic, dmAllowed, host }));
    }
    // Without a certificate there is no such port. The page then names the public address.
    if (path === '/' && !dmAllowed && tlsPort !== null) {
      const name = host.replace(/:\d+$/, '');
      res.writeHead(307, { Location: `https://${name}:${tlsPort}/`, 'Cache-Control': 'no-store' }).end();
      return;
    }
    const file = o.files.get(path);
    if (!file) return answerText(req, res, 404, 'Not found');
    sendFile(req, res, file);
  }

  return {
    handle(req, res, secure) {
      const ignore = (): void => undefined; // a broken connection needs no answer
      req.on('error', ignore);
      res.on('error', ignore);
      giveBodyTime(req, BODY_TIME_MS);
      route(req, res, secure).catch((error: unknown) => {
        if (res.destroyed || req.socket.destroyed) return; // the client went away
        o.log(`A request failed: ${messageOf(error)}`);
        if (res.headersSent) res.destroy();
        else answerText(req, res, 500, 'Something went wrong');
      });
    },
  };
}
