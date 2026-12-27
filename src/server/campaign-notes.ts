/** The DM's notes on tokens and maps. Runs inside `change`. */
import type { DatabaseSync } from 'node:sqlite';
import type { NotePlace } from '../shared/protocol.ts';
import { newId, Refused } from './campaign.ts';
import { text } from './rows.ts';

/** No note: null and ''. */
export interface NoteText { version: string | null; text: string }
export type SavedNote = { saved: true; version: string | null } | { saved: false; now: NoteText };

/** Names from this list, never from a client. */
const COLUMNS = { token: 'token_id', map: 'map_id' } as const;

/** Null: there is no such token or map. */
export function readNote(sql: DatabaseSync, { kind, id }: NotePlace): NoteText | null {
  if (!sql.prepare(`SELECT 1 FROM ${kind === 'token' ? 'token' : 'map'} WHERE id = ?`).get(id)) return null;
  const row = sql.prepare(`SELECT version, body FROM note WHERE ${COLUMNS[kind]} = ?`).get(id);
  return row ? { version: text(row, 'version'), text: text(row, 'body') } : { version: null, text: '' };
}

/**
 * Writes only if `base` is the saved version. The same text as saved counts as saved, so that a
 * text sent again after a lost answer is no conflict. An empty text deletes the note. `body` is as
 * cleanText gives it.
 */
export function saveNote(sql: DatabaseSync, at: NotePlace, body: string, base: string | null): SavedNote {
  const now = readNote(sql, at);
  if (!now) throw new Refused(at.kind === 'token' ? 'unknown-token' : 'unknown-map');
  if (body === now.text) return { saved: true, version: now.version };
  if (base !== now.version) return { saved: false, now };
  const column = COLUMNS[at.kind];
  sql.prepare(`DELETE FROM note WHERE ${column} = ?`).run(at.id);
  if (body === '') return { saved: true, version: null };
  const version = newId(); // never used before, so a version always means the same text
  sql.prepare(`INSERT INTO note (${column}, version, body) VALUES (?, ?, ?)`).run(at.id, version, body);
  return { saved: true, version };
}
