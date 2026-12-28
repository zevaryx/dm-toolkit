/**
 * The page around YouTube's player, on ports of its own. YouTube's script runs there, so this
 * serves three files, never reads a cookie and answers nothing else.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { originAt } from '../shared/player-origin.ts';
import { createGuestLimit } from './guest-limit.ts';
import { answerText, BODY_TIME_MS, giveBodyTime, GUEST_BODY_TIME_MS, sendFile, splitUrl } from './http.ts';
import type { StaticFile } from './http.ts';
import { callerFrom, isRightHost, publicHostOf } from './network.ts';
import { messageOf } from './store.ts';

/** `app` is the origin of the pages that may frame this one. */
function setHeaders(res: ServerResponse, app: string): void {
  const youtube = 'https://www.youtube.com';
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'", `script-src 'self' ${youtube}`, "style-src 'self'", `frame-src ${youtube}`,
    "worker-src 'none'", "base-uri 'none'", "form-action 'none'", `frame-ancestors ${app}`,
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // YouTube needs it
}

export interface PlayerHttp {
  handle(req: IncomingMessage, res: ServerResponse, secure: boolean): void;
  upgrade(req: IncomingMessage, socket: Duplex): void;
}

/** `files` by request path: /player, /web/player.js and /web/player.css. */
export function createPlayerHttp(o: {
  files: ReadonlyMap<string, StaticFile>; log(line: string): void;
}): PlayerHttp {
  const admitGuest = createGuestLimit();

  function route(req: IncomingMessage, res: ServerResponse, secure: boolean): void {
    // No cookie is read here, so on the public door everyone counts as a guest.
    if (publicHostOf(req.socket) !== null) {
      const caller = callerFrom(req);
      if (!caller) return void res.destroy();
      giveBodyTime(req, GUEST_BODY_TIME_MS);
      if (!admitGuest(req, res, caller.address)) return;
    }
    const { host } = req.headers;
    const isAllowed = host !== undefined && isRightHost(req);
    setHeaders(res, isAllowed ? originAt(secure ? 'https:' : 'http:', host, -1) : "'none'");
    if (!isAllowed) return answerText(req, res, 403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return answerText(req, res, 405, 'Method not allowed');
    const file = o.files.get(splitUrl(req).path);
    if (file) sendFile(req, res, file);
    else answerText(req, res, 404, 'Not found');
  }

  return {
    handle(req, res, secure) {
      const ignore = (): void => undefined; // a broken connection needs no answer
      req.on('error', ignore);
      res.on('error', ignore);
      giveBodyTime(req, BODY_TIME_MS);
      try {
        route(req, res, secure);
      } catch (error) {
        o.log(`A request failed: ${messageOf(error)}`);
        res.destroy();
      }
    },
    upgrade(_req, socket) {
      socket.on('error', () => undefined);
      socket.destroy();
    },
  };
}
