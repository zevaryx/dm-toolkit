/** Setting and changing the DM's password, the first one through the setup link, and closing the welcome. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessRefusal } from '../shared/access.ts';
import { ACCESS_STATUS } from './access.ts';
import type { Access, Asker, Outcome } from './access.ts';
import type { Auth } from './auth.ts';
import { acceptBody, answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import { callerFrom, publicHostOf } from './network.ts';

const MAX_BODY_BYTES = 2048;

export interface AccessRoutesOptions {
  access: Access;
  auth: Pick<Auth, 'check'>;
  closeDevice(id: string): void;
  endWelcome(): Promise<void>;
}

function parseObject(text: string): object | null {
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? body : null;
  } catch {
    return null; // answered with 400
  }
}

function parseChange(body: object | null): { current: string | null; next: string } | null {
  if (!body || !('current' in body) || !('next' in body)) return null;
  const { current, next } = body;
  if ((current !== null && typeof current !== 'string') || typeof next !== 'string') return null;
  return { current, next };
}

function parseSetup(body: object | null): { key: string; next: string } | null {
  if (!body || !('key' in body) || !('next' in body)) return null;
  const { key, next } = body;
  return typeof key === 'string' && typeof next === 'string' ? { key, next } : null;
}

export function createAccessRoutes(o: AccessRoutesOptions): Routes {
  function finish(req: IncomingMessage, res: ServerResponse, outcome: Outcome, wrongPassword = 401): void {
    if (!('cookie' in outcome)) {
      const status = outcome.error === 'wrong-password' ? wrongPassword : ACCESS_STATUS[outcome.error];
      return answerJson(req, res, status, outcome);
    }
    const { own, cookie } = outcome;
    // After the answer, so that this page has its new cookie when its socket closes.
    if (own !== null) res.once('close', () => o.closeDevice(own));
    res.setHeader('Set-Cookie', cookie);
    answerJson(req, res, 200, { ok: true });
  }

  return {
    async handle(req, res, isDm, secure) {
      const { path } = splitUrl(req);
      if (path !== '/api/password' && path !== '/api/setup' && path !== '/api/welcome') return false;
      // Read now: it is gone once the client disconnects.
      const caller = callerFrom(req);
      const isPublic = publicHostOf(req.socket) !== null;
      const refuse = (error: AccessRefusal['error']): boolean => {
        answerJson(req, res, ACCESS_STATUS[error], { error });
        return true;
      };
      const say = (status: number, text: string): boolean => {
        answerText(req, res, status, text);
        return true;
      };
      if (!caller) {
        res.destroy();
        return true;
      }
      if (path === '/api/setup' && !isPublic) return say(404, 'Not found');
      if (req.method !== 'POST') return say(405, 'Method not allowed');
      const asker: Asker = { ...caller, isPublic, secure };

      if (path === '/api/setup') {
        const text = await acceptBody(req, res, MAX_BODY_BYTES);
        if (text === null) return true;
        const wanted = parseSetup(parseObject(text));
        if (!wanted) return say(400, 'Bad request');
        finish(req, res, await o.access.setUp(asker, wanted.key, wanted.next));
        return true;
      }

      /** Null, too, where plain HTTP may not act as the DM. */
      const signedInAs = (): string | null => {
        const device = isDm() ? o.auth.check(req.headers.cookie, secure) : null;
        return device && 'id' in device ? device.id : null;
      };
      const refuseGuest = (): boolean =>
        refuse('id' in o.auth.check(req.headers.cookie, secure) && !isPublic ? 'use-https' : 'signed-out');
      if (signedInAs() === null) return refuseGuest();
      const text = await acceptBody(req, res, MAX_BODY_BYTES);
      if (text === null) return true;
      if (signedInAs() === null) return refuseGuest();
      const body = parseObject(text);
      if (path === '/api/welcome') {
        if (!body) return say(400, 'Bad request');
        await o.endWelcome();
        answerJson(req, res, 200, { ok: true });
        return true;
      }
      const wanted = parseChange(body);
      if (!wanted) return say(400, 'Bad request');
      finish(req, res, await o.access.change(asker, signedInAs, wanted.current, wanted.next), 403);
      return true;
    },
  };
}
