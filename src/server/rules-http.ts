/** The rules for the DM page: the index of an edition, and one entry. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Edition, RulesRef } from '../shared/protocol.ts';
import { answer, answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import type { Rules } from './rules.ts';

const PREFIX = '/api/rules/';
const RULES_PATH = /^\/api\/rules\/(2014|2024)(?:\/([a-z0-9][a-z0-9-]{0,79}))?$/;

function placeIn(path: string): { edition: Edition; id: string | null } | null {
  const [, edition, id = null] = RULES_PATH.exec(path) ?? [];
  return edition === '2014' || edition === '2024' ? { edition, id } : null;
}

export function createRulesRoutes({ rules }: { rules: Rules }): Routes {
  const failed = (req: IncomingMessage, res: ServerResponse): void => answerText(req, res, 503, 'The rules did not load');

  async function sendIndex(req: IncomingMessage, res: ServerResponse, edition: Edition): Promise<void> {
    const found = await rules.index(edition);
    if (!found) return failed(req, res);
    res.setHeader('ETag', found.etag);
    res.setHeader('Cache-Control', 'no-cache'); // always ask, so an update of the app is seen at once
    if (req.headers['if-none-match'] === found.etag) return void res.writeHead(304).end();
    answer(req, res, 200, 'application/json', JSON.stringify(found.index));
  }

  async function sendEntry(req: IncomingMessage, res: ServerResponse, ref: RulesRef): Promise<void> {
    const entry = await rules.entry(ref);
    if (entry) return answerJson(req, res, 200, entry);
    if (!(await rules.index(ref.edition))) return failed(req, res);
    answerText(req, res, 404, 'Not found');
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      if (!path.startsWith(PREFIX)) return false;
      if (req.method !== 'GET' && req.method !== 'HEAD') answerText(req, res, 405, 'Method not allowed');
      else {
        const at = isDm() ? placeIn(path) : null;
        if (!at) answerText(req, res, 404, 'Not found');
        else if (at.id === null) await sendIndex(req, res, at.edition);
        else await sendEntry(req, res, { edition: at.edition, id: at.id });
      }
      return true;
    },
  };
}
