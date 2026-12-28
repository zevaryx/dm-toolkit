/** The rules on this page: the index of an edition and every entry are asked for once, and then kept. */
import type { Edition, RulesRef } from '../../shared/protocol.ts';
import type { RulesEntry, RulesIndex } from '../../shared/rules.ts';

/** `offline`: no answer. `failed`: the server could not read them. `unknown`: there is no such entry. */
export type Loaded<T> = { ok: true; value: T } | { ok: false; why: 'offline' | 'failed' | 'unknown' };

const GIVE_UP_MS = 10_000;
const LAST_KEY = 'dm.rules-last';
const MOST_LAST = 8;

const indexes = new Map<Edition, RulesIndex>();
const entries = new Map<string, RulesEntry>();
const asked = new Map<string, Promise<Loaded<unknown>>>();

const isIndex = (v: unknown): v is RulesIndex =>
  typeof v === 'object' && v !== null && 'rows' in v && Array.isArray(v.rows);
const isEntry = (v: unknown): v is RulesEntry =>
  typeof v === 'object' && v !== null && 'body' in v && Array.isArray(v.body) && 'facts' in v && Array.isArray(v.facts);

async function request(path: string): Promise<Loaded<unknown>> {
  try {
    const response = await fetch(`/api/rules/${path}`, { signal: AbortSignal.timeout(GIVE_UP_MS) });
    if (response.ok) return { ok: true, value: await response.json() };
    return { ok: false, why: response.status === 404 ? 'unknown' : 'failed' };
  } catch {
    return { ok: false, why: 'offline' };
  }
}

async function load<T>(path: string, is: (v: unknown) => v is T, keep: (value: T) => void): Promise<Loaded<T>> {
  const running = asked.get(path) ?? request(path).finally(() => asked.delete(path));
  asked.set(path, running);
  const answer = await running;
  if (!answer.ok) return answer;
  if (!is(answer.value)) return { ok: false, why: 'failed' };
  keep(answer.value);
  return { ok: true, value: answer.value };
}

const keyOf = (ref: RulesRef): string => `${ref.edition}/${ref.id}`;
export const knownIndex = (edition: Edition): RulesIndex | null => indexes.get(edition) ?? null;
export const knownEntry = (ref: RulesRef): RulesEntry | null => entries.get(keyOf(ref)) ?? null;

export async function loadIndex(edition: Edition): Promise<Loaded<RulesIndex>> {
  const known = knownIndex(edition);
  return known ? { ok: true, value: known } : load(edition, isIndex, (index) => indexes.set(edition, index));
}

export async function loadEntry(ref: RulesRef): Promise<Loaded<RulesEntry>> {
  const known = knownEntry(ref);
  return known ? { ok: true, value: known } : load(keyOf(ref), isEntry, (entry) => entries.set(keyOf(ref), entry));
}

// ---- Last opened

/** As `2024/m-goblin-warrior`, the newest first. */
function readLast(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((one) => typeof one === 'string') : [];
  } catch {
    return []; // storage is off, or something else wrote there
  }
}

export function lastOpened(edition: Edition): string[] {
  const first = `${edition}/`;
  return readLast().filter((one) => one.startsWith(first)).map((one) => one.slice(first.length));
}

export function rememberOpened(ref: RulesRef): void {
  const mine = [ref.id, ...lastOpened(ref.edition).filter((id) => id !== ref.id)].slice(0, MOST_LAST);
  const others = readLast().filter((one) => !one.startsWith(`${ref.edition}/`));
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify([...mine.map((id) => `${ref.edition}/${id}`), ...others]));
  } catch {
    // Storage is off or full: then the list stays as it was.
  }
}
