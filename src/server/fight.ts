/** The rules of a fight: order, turns and rounds. Pure, no SQL. The same object comes back when nothing changes. */
import type { Turn } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';

export interface Entry {
  id: string; tokenId: string | null;
  /** Null for a token, which has its own. */
  name: string | null;
  /** Null: no number yet. */
  score: number | null;
  out: boolean;
  /** Player, monster, line. Read from the token, not saved. */
  rank: 0 | 1 | 2;
  /** The token's place in the Tokens tab, for ties. 0 for a line. Not saved either. */
  tab: number;
}
export interface Fight {
  id: string; mapId: string;
  /** 0: the order is made, but nobody has started. */
  round: number;
  turnId: string | null;
  /** The last turn that players could see. */
  shownId: string | null;
  entries: readonly Entry[];
}

/** Negative if `a` comes first: by score, then players, monsters and lines, then the Tokens tab. */
function compare(a: Entry, b: Entry): number {
  if (a.score !== b.score) {
    if (a.score === null) return 1;
    return b.score === null ? -1 : b.score - a.score;
  }
  return a.rank - b.rank || a.tab - b.tab;
}

/** For a new fight. Stable. */
export function inOrder(entries: readonly Entry[]): Entry[] {
  return [...entries].sort(compare);
}

/** Before the first one that comes after it. All others stay where they are. */
function putIn(entries: readonly Entry[], entry: Entry): Entry[] {
  const at = entries.findIndex((other) => compare(entry, other) < 0);
  return entries.toSpliced(at < 0 ? entries.length : at, 0, entry);
}

function indexOf(fight: Fight, entryId: string): number {
  const at = fight.entries.findIndex((entry) => entry.id === entryId);
  if (at < 0) throw new Refused('stale');
  return at;
}

/** The turn of the next one after place `at`, in a new round if there is none in this one. */
function turnAfter({ entries, round }: Fight, at: number): Pick<Fight, 'round' | 'turnId'> {
  const isIn = (entry: Entry): boolean => !entry.out;
  const later = entries.slice(at + 1).find(isIn);
  if (later) return { round, turnId: later.id };
  const first = entries.find(isIn);
  return first ? { round: round + 1, turnId: first.id } : { round, turnId: null };
}

/** Whoever comes back to a running fight that nobody was left in has the turn. */
function giveTurn(fight: Fight, entryId: string | undefined): Fight {
  return fight.round > 0 && fight.turnId === null && entryId !== undefined ? { ...fight, turnId: entryId } : fight;
}

export function insert(fight: Fight, added: readonly Entry[]): Fight {
  if (added.length === 0) return fight;
  const sorted = inOrder(added);
  return giveTurn({ ...fight, entries: sorted.reduce(putIn, [...fight.entries]) }, sorted.find((e) => !e.out)?.id);
}

export function start(fight: Fight): Fight {
  if (fight.round > 0) return fight;
  const first = fight.entries.find((entry) => !entry.out);
  if (!first) throw new Refused('not-allowed');
  return { ...fight, round: 1, turnId: first.id };
}

/** The place of the current one, if that is the turn the sender saw. */
function placeOfTurn(fight: Fight, seen: Turn): number {
  if (fight.turnId === null || fight.turnId !== seen.entryId || fight.round !== seen.round) throw new Refused('stale');
  return indexOf(fight, fight.turnId);
}

export function next(fight: Fight, seen: Turn): Fight {
  return { ...fight, ...turnAfter(fight, placeOfTurn(fight, seen)) };
}

export function previous(fight: Fight, seen: Turn): Fight {
  const at = placeOfTurn(fight, seen);
  const earlier = fight.entries.slice(0, at).findLast((entry) => !entry.out);
  if (earlier) return { ...fight, turnId: earlier.id };
  if (fight.round === 1) throw new Refused('not-allowed');
  const last = fight.entries.findLast((entry) => !entry.out);
  return { ...fight, round: fight.round - 1, turnId: last?.id ?? null };
}

/** Moves only this entry. */
export function setScore(fight: Fight, entryId: string, score: number): Fight {
  const at = indexOf(fight, entryId);
  const entry = fight.entries[at];
  if (!entry || entry.score === score) return fight;
  return { ...fight, entries: putIn(fight.entries.toSpliced(at, 1), { ...entry, score }) };
}

/** `beforeId` null: to the end. */
export function moveBefore(fight: Fight, entryId: string, beforeId: string | null): Fight {
  const from = indexOf(fight, entryId);
  const entry = fight.entries[from];
  const to = beforeId === null ? fight.entries.length : indexOf(fight, beforeId);
  if (!entry || to === from || to === from + 1) return fight;
  const others = fight.entries.toSpliced(from, 1);
  return { ...fight, entries: others.toSpliced(to > from ? to - 1 : to, 0, entry) };
}

/** Passes on the turn of the entry at this place, which leaves, and takes its mark away. */
function letGo(fight: Fight, at: number): Fight {
  const entries = fight.entries.map((entry, i) => (i === at ? { ...entry, out: true } : entry));
  const id = entries[at]?.id;
  const without = { ...fight, entries, shownId: fight.shownId === id ? null : fight.shownId };
  return fight.turnId === id ? { ...without, ...turnAfter(without, at) } : without;
}

/** One that is out keeps its place and is passed over. */
export function setOut(fight: Fight, entryId: string, out: boolean): Fight {
  const at = indexOf(fight, entryId);
  const entry = fight.entries[at];
  if (!entry || entry.out === out) return fight;
  if (out) return letGo(fight, at);
  return giveTurn({ ...fight, entries: fight.entries.with(at, { ...entry, out }) }, entryId);
}

/** The token is deleted. */
export function removeToken(fight: Fight, tokenId: string): Fight {
  const at = fight.entries.findIndex((entry) => entry.tokenId === tokenId);
  if (at < 0) return fight;
  const left = letGo(fight, at);
  return { ...left, entries: left.entries.toSpliced(at, 1) };
}
