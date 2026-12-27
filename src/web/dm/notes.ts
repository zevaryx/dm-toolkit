/** Notes travel over HTTP, not in views. Not built yet: nothing is read or saved. */
import type { NotePlace } from '../../shared/protocol.ts';

/** Kept in memory by version, which always means the same text. Null if it could not be read. */
export function noteText(at: NotePlace, version: string): Promise<string | null> {
  return Promise.resolve(null);
}

/** `base` is the version that was edited. */
export function saveNote(at: NotePlace, text: string, base: string | null): Promise<
  | { kind: 'saved'; version: string | null }
  | { kind: 'changed'; version: string | null; text: string }
  | { kind: 'gone' | 'failed' }
> {
  return Promise.resolve({ kind: 'failed' });
}
