/** Trades the key in the code for a phone's cookie, and gives a table page the cookie it is known by. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { deviceCookie } from './auth.ts';
import { acceptBody, answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import { callerOf } from './network.ts';
import type { AdmitResult, Phones } from './phones.ts';

const MAX_BODY_BYTES = 1024;
const STATUS: Record<Extract<AdmitResult, { ok: false }>['error'], number> = { 'wrong-key': 401, locked: 429, full: 503 };

function parseObject(text: string): object | null {
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? body : null;
  } catch {
    return null; // answered with 400
  }
}

export function createPlayRoutes(o: Pick<Phones, 'admit'>): Routes {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, _isDm, secure) {
      const { path } = splitUrl(req);
      if (path !== '/api/play' && path !== '/api/table') return false;
      // Read now: it is gone once the client disconnects.
      const caller = callerOf(req.socket);
      if (!caller) {
        res.destroy();
        return true;
      }
      if (req.method !== 'POST') {
        answerText(req, res, 405, 'Method not allowed');
        return true;
      }
      const text = await acceptBody(req, res, MAX_BODY_BYTES);
      if (text === null) return true;
      const body = parseObject(text);
      const { cookie: cookies, 'user-agent': userAgent } = req.headers;
      if (path === '/api/table') {
        if (!body) {
          answerText(req, res, 400, 'Bad request');
          return true;
        }
        const table = deviceCookie('table', secure);
        if (table.read(cookies).length === 0) res.setHeader('Set-Cookie', table.make().header);
        answerJson(req, res, 200, { ok: true });
        return true;
      }
      const key = body && 'key' in body ? body.key : undefined;
      if (key !== null && typeof key !== 'string') {
        answerText(req, res, 400, 'Bad request');
        return true;
      }
      const result = o.admit({ ...caller, cookies, secure, key, userAgent });
      if (result.ok) {
        if (result.cookie !== null) res.setHeader('Set-Cookie', result.cookie);
        answerJson(req, res, 200, { ok: true });
      } else {
        const { ok: _, ...problem } = result;
        answerJson(req, res, STATUS[result.error], problem);
      }
      return true;
    },
  };
}
