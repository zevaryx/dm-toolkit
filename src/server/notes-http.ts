/** Reading and saving the DM's notes. A note can be larger than a WebSocket message may be. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cleanText } from '../shared/parse.ts';
import { INFO_LIMITS } from '../shared/protocol.ts';
import type { NotePlace } from '../shared/protocol.ts';
import type { NoteText, SavedNote } from './campaign-notes.ts';
import { Refused } from './campaign.ts';
import { SaveFailed } from './db.ts';
import { acceptBody, answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';

export interface NoteRoutesOptions {
  /** Null: there is no such token or map. Throws Refused('busy') during a restore. */
  note(at: NotePlace): NoteText | null;
  /** Throws SaveFailed or Refused. */
  saveNote(at: NotePlace, text: string, base: string | null): SavedNote;
}

/** The longest note, each character of 4 bytes, and what is around it. */
const MAX_BODY_BYTES = 24 * 1024;
const PREFIX = '/api/notes/';
const NOTE_PATH = /^\/api\/notes\/(token|map)\/([A-Za-z0-9_-]{22})$/;
const VERSION = /^[A-Za-z0-9_-]{22}$/;

function placeIn(path: string): NotePlace | null {
  const [, kind, id = ''] = NOTE_PATH.exec(path) ?? [];
  return kind === 'token' || kind === 'map' ? { kind, id } : null;
}

type Refusal = 'bad-text' | 'bad-request';

function parseSave(json: string): { text: string; base: string | null } | Refusal {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return 'bad-request';
  }
  if (typeof body !== 'object' || body === null || !('text' in body) || !('base' in body)) return 'bad-request';
  const { base } = body;
  if (base !== null && (typeof base !== 'string' || !VERSION.test(base))) return 'bad-request';
  const text = cleanText(body.text, INFO_LIMITS.note);
  return text === null ? 'bad-text' : { text, base };
}

export function createNoteRoutes(o: NoteRoutesOptions): Routes {
  async function save(
    req: IncomingMessage, res: ServerResponse, at: NotePlace | null, isDm: () => boolean,
  ): Promise<void> {
    const signedOut = (): void => answerJson(req, res, 401, { error: 'signed-out' });
    if (!isDm()) return signedOut();
    const json = await acceptBody(req, res, MAX_BODY_BYTES);
    if (json === null) return;
    // No `await` from here on.
    if (!isDm()) return signedOut();
    const wanted = parseSave(json);
    if (typeof wanted === 'string') return answerJson(req, res, 400, { error: wanted });
    if (!at) return answerJson(req, res, 404, { error: 'gone' });
    const saved = o.saveNote(at, wanted.text, wanted.base);
    if (saved.saved) return answerJson(req, res, 200, { version: saved.version });
    answerJson(req, res, 409, { error: 'changed', version: saved.now.version, text: saved.now.text });
  }

  function read(req: IncomingMessage, res: ServerResponse, at: NotePlace | null, isDm: () => boolean): void {
    const note = at && isDm() ? o.note(at) : null;
    if (!note) return answerText(req, res, 404, 'Not found');
    answerJson(req, res, 200, { version: note.version, text: note.text });
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      if (!path.startsWith(PREFIX)) return false;
      const at = placeIn(path);
      try {
        if (req.method === 'POST') await save(req, res, at, isDm);
        else if (req.method === 'GET' || req.method === 'HEAD') read(req, res, at, isDm);
        else answerText(req, res, 405, 'Method not allowed');
      } catch (error) {
        if (error instanceof SaveFailed) answerJson(req, res, 507, { error: 'save-failed' });
        else if (!(error instanceof Refused)) throw error;
        else if (error.code === 'busy') answerJson(req, res, 503, { error: 'busy' });
        else answerJson(req, res, 404, { error: 'gone' });
      }
      return true;
    },
  };
}
