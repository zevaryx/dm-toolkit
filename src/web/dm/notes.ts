/** Notes travel over HTTP, not in views. */
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { NotePlace } from '../../shared/protocol.ts';

/** A request without an answer is given up, so that the next try is not held back by it. */
export const GIVE_UP_MS = 10_000;

export interface NoteRead { version: string | null; text: string }
export type NoteSaved =
  | { kind: 'saved'; version: string | null }
  | { kind: 'changed'; version: string | null; text: string }
  /** `full`: too long to be saved, however often it is sent. */
  | { kind: 'gone' | 'failed' | 'full' | 'signed-out' };

/** A version always means the same text. */
const texts = new Map<string, string>();
const asked = new Map<string, Promise<NoteRead | 'gone' | null>>();

const address = (at: NotePlace): string => `/api/notes/${at.kind}/${encodeURIComponent(at.id)}`;
const isVersion = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** The text of a version that this page has already had. */
export const knownText = (version: string | null): string | undefined =>
  (version === null ? '' : texts.get(version));

/** After signing out, when nothing of the notes may stay on this device. */
export function forgetTexts(): void {
  texts.clear();
  asked.clear();
}

function remember(version: string | null, text: string): void {
  if (version !== null) texts.set(version, text);
}

async function body(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  return typeof value === 'object' && value !== null ? { ...value } : {};
}

async function fetchNote(at: NotePlace): Promise<NoteRead | 'gone' | null> {
  try {
    const response = await fetch(address(at), { signal: AbortSignal.timeout(GIVE_UP_MS) });
    if (response.status === 404) return 'gone';
    if (!response.ok) return null;
    const { version, text } = await body(response);
    if (!isVersion(version) || typeof text !== 'string') return null;
    remember(version, text);
    return { version, text };
  } catch {
    return null;
  }
}

/** The note as it is now. Null if it could not be read. */
export function readNote(at: NotePlace): Promise<NoteRead | 'gone' | null> {
  const key = address(at);
  let running = asked.get(key);
  if (!running) {
    running = fetchNote(at).finally(() => asked.delete(key));
    asked.set(key, running);
  }
  return running;
}

/** Kept in memory by version, which always means the same text. Null if it could not be read. */
export async function noteText(at: NotePlace, version: string): Promise<string | null> {
  const known = texts.get(version);
  if (known !== undefined) return known;
  const read = await readNote(at);
  return read === null || read === 'gone' ? null : read.text;
}

interface SaveOptions {
  /** Gives the request up. It does so by itself after `giveUpMs`. */
  control?: AbortController;
  giveUpMs?: number;
  /**
   * The page is being left, and the request must outlive it. Only then: a browser holds on to the
   * connection of such a request after it was given up, and has six for all requests together.
   */
  leaving?: boolean;
}

/** `base` is the version that was edited. */
export async function saveNote(
  at: NotePlace, text: string, base: string | null,
  { control = new AbortController(), giveUpMs = GIVE_UP_MS, leaving = false }: SaveOptions = {},
): Promise<NoteSaved> {
  const giveUp = window.setTimeout(() => control.abort(), giveUpMs);
  try {
    const response = await fetch(address(at), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, base }),
      // A full note is within what a browser allows for that.
      keepalive: leaving, signal: control.signal,
    });
    if (response.status === 404) return { kind: 'gone' };
    if (response.status === 401) return { kind: 'signed-out' };
    const answer = await body(response);
    if (response.status === 400 && answer['error'] === 'bad-text') return { kind: 'full' };
    const { version } = answer;
    if (!isVersion(version)) return { kind: 'failed' };
    if (response.status === 409 && typeof answer['text'] === 'string') {
      remember(version, answer['text']);
      return { kind: 'changed', version, text: answer['text'] };
    }
    if (!response.ok) return { kind: 'failed' };
    remember(version, text);
    return { kind: 'saved', version };
  } catch {
    return { kind: 'failed' };
  } finally {
    window.clearTimeout(giveUp);
  }
}

/** Like maxlength, but counted in code points as the server does. What was put in last is cut. */
export function limitText(area: HTMLTextAreaElement, max: number = INFO_LIMITS.note, onFull?: (cut: boolean) => void): void {
  const cut = (): void => {
    const over = [...area.value].length - max;
    if (over > 0) {
      const caret = area.selectionStart;
      const before = [...area.value.slice(0, caret)];
      const kept = before.slice(0, Math.max(0, before.length - over)).join('');
      area.value = [...kept + area.value.slice(caret)].slice(0, max).join('');
      area.setSelectionRange(kept.length, kept.length);
    }
    onFull?.(over > 0);
  };
  // Text that is still being composed must not be touched.
  area.addEventListener('input', (e) => {
    if (!(e instanceof InputEvent && e.isComposing)) cut();
  });
  area.addEventListener('compositionend', () => {
    const before = area.value;
    cut();
    // No input event comes after this one, so whoever keeps the text would keep what was cut.
    if (area.value !== before) area.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}
