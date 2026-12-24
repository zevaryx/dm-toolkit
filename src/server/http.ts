/** Request guard, headers, static files and the join API. */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clearedCookie } from './auth.ts';
import type { Auth } from './auth.ts';
import { callerOf, isAllowedHost } from './network.ts';
import type { Caller } from './network.ts';
import { messageOf } from './store.ts';

const MAX_BODY_BYTES = 1024;

export interface StaticFile { type: string; body: Buffer; etag: string }
export interface HttpOptions {
  /** By request path. Nothing outside this list is served. */
  files: ReadonlyMap<string, StaticFile>;
  auth: Auth;
  saveDevices(): Promise<void>;
  /** Closes the sockets signed in with this credential. */
  closeDevice(id: string): void;
  /** Null without HTTPS. */
  tlsPort(): number | null;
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
  if (host === undefined || !isAllowedHost(host)) return false;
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

function setPageHeaders(res: ServerResponse, path: string, host: string, secure: boolean): void {
  const isTable = path === '/table';
  const youtube = 'https://www.youtube.com';
  const csp = [
    "default-src 'none'",
    `script-src 'self'${isTable ? ` ${youtube}` : ''}`,
    "style-src 'self'",
    "img-src 'self' blob:",
    // Older Safari does not count WebSockets as 'self'.
    `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host}`,
    `frame-src ${isTable ? youtube : "'none'"}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  res.setHeader('Content-Security-Policy', csp.join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // YouTube needs it
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function sendJson(res: ServerResponse, status: number, body: object, cookie?: string): void {
  if (cookie !== undefined) res.setHeader('Set-Cookie', cookie);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Null if it is larger than allowed. Rejects if the client goes away. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        req.pause();
        resolve(null);
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('close', () => reject(new Error('The request was cut short.')));
  });
}

function parseJoin(text: string): { code: unknown; remember: boolean } | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null; // answered with 400
  }
  if (typeof body !== 'object' || body === null || !('remember' in body)) return null;
  const { remember } = body;
  if (typeof remember !== 'boolean') return null;
  return { code: 'code' in body ? body.code : undefined, remember };
}

export function createHttp(o: HttpOptions): {
  handle(req: IncomingMessage, res: ServerResponse, secure: boolean): void;
} {
  /** The body, or null after answering the request because it cannot be used. */
  async function acceptBody(req: IncomingMessage, res: ServerResponse): Promise<string | null> {
    const text = await readBody(req);
    if (text === null) {
      res.setHeader('Connection', 'close'); // the rest of the body is not read
      sendText(res, 413, 'Too large');
      return null;
    }
    const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (text !== '' && type !== 'application/json') {
      sendText(res, 415, 'Send application/json');
      return null;
    }
    return text;
  }

  async function join(
    req: IncomingMessage, res: ServerResponse, secure: boolean, caller: Caller,
  ): Promise<void> {
    const text = await acceptBody(req, res);
    if (text === null) return;
    const body = parseJoin(text);
    if (!body) return sendText(res, 400, 'Bad request');
    const result = o.auth.join({ ...caller, ...body, secure });
    if (result.ok) {
      if (body.remember) await o.saveDevices();
      return sendJson(res, 200, { ok: true }, result.cookie);
    }
    if (result.error === 'wrong-code') {
      o.log(`Wrong join code from ${caller.address}.`);
      return sendJson(res, 401, { error: result.error });
    }
    sendJson(res, 429, { error: result.error, retryAfterSec: result.retryAfterSec });
  }

  async function signOut(req: IncomingMessage, res: ServerResponse, secure: boolean): Promise<void> {
    if ((await acceptBody(req, res)) === null) return;
    const device = o.auth.check(req.headers.cookie, secure);
    if ('id' in device) {
      o.auth.remove(device.id);
      o.closeDevice(device.id);
      await o.saveDevices();
    }
    sendJson(res, 200, { ok: true }, clearedCookie(secure));
  }

  function sendFile(req: IncomingMessage, res: ServerResponse, file: StaticFile): void {
    res.setHeader('ETag', file.etag);
    res.setHeader('Cache-Control', 'no-cache'); // always ask, so a new build is seen at once
    if (req.headers['if-none-match'] === file.etag) {
      res.writeHead(304).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  }

  async function route(req: IncomingMessage, res: ServerResponse, secure: boolean): Promise<void> {
    // Read now: it is gone once the client disconnects.
    const caller = callerOf(req.socket);
    if (!caller) {
      res.destroy();
      return;
    }
    if (!passesGuard(req, secure, false)) return sendText(res, 403, 'Forbidden');
    const { path } = splitUrl(req);
    const host = req.headers.host ?? '';
    setPageHeaders(res, path, host, secure);

    const tlsPort = o.tlsPort();
    const dmAllowed = mayActAsDm(caller, secure, tlsPort !== null);
    if (path === '/api/join' || path === '/api/signout') {
      if (req.method !== 'POST') return sendText(res, 405, 'Method not allowed');
      if (!dmAllowed) return sendText(res, 403, 'Use the https address');
      return path === '/api/join' ? join(req, res, secure, caller) : signOut(req, res, secure);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
    if (path === '/api/session') {
      const device = dmAllowed ? o.auth.check(req.headers.cookie, secure) : { reason: 'none' };
      return sendJson(res, 200, 'id' in device
        ? { signedIn: true }
        : { signedIn: false, reason: device.reason });
    }
    if (path === '/' && !dmAllowed) {
      const name = host.replace(/:\d+$/, '');
      res.writeHead(307, { Location: `https://${name}:${tlsPort}/`, 'Cache-Control': 'no-store' }).end();
      return;
    }
    const file = o.files.get(path);
    if (!file) return sendText(res, 404, 'Not found');
    sendFile(req, res, file);
  }

  return {
    handle(req, res, secure) {
      const ignore = (): void => undefined; // a broken connection needs no answer
      req.on('error', ignore);
      res.on('error', ignore);
      route(req, res, secure).catch((error: unknown) => {
        if (res.destroyed || req.socket.destroyed) return; // the client went away
        o.log(`A request failed: ${messageOf(error)}`);
        if (res.headersSent) res.destroy();
        else sendText(res, 500, 'Something went wrong');
      });
    },
  };
}
