/** The rules of both editions: reading a file at its first use, one entry, and the stat blocks of tokens. */
import type { DatabaseSync } from 'node:sqlite';
import type { Edition, RulesRef } from '../shared/protocol.ts';
import type { RulesEntry, RulesIndex } from '../shared/rules.ts';
import { Refused } from './campaign.ts';
import type { AddPart } from './campaign.ts';

export interface Rules {
  /** Null if the file is missing or broken. `etag` changes with the file. */
  index(edition: Edition): Promise<{ index: RulesIndex; etag: string } | null>;
  /** Null if there is no such entry, or no file. */
  entry(ref: RulesRef): Promise<RulesEntry | null>;
}

// Stub: package R.

/** `dir` holds <edition>.json. A file is read at the first request for it and kept in memory. */
export function createRules(_o: { dir: string; log(line: string): void }): Rules {
  return { index: async () => null, entry: async () => null };
}

/** For new monsters: the reference, and the modifier of the entry. Throws Refused('unknown-rules'). */
export async function rulesPart(_rules: Rules, _ref: RulesRef): Promise<AddPart> {
  throw new Refused('not-allowed');
}

/** Sets the stat block of the same monsters on this map, and returns how many they are. Throws Refused. */
export function setRules(_sql: DatabaseSync, _mapId: string, _tokenId: string, _ref: RulesRef): number {
  throw new Refused('not-allowed');
}
