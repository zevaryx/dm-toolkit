/** The rules of both editions: reading a file at its first use, one entry, and the stat blocks of tokens. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { INFO_LIMITS, RULES_ID, TOKEN_SIZES } from '../shared/protocol.ts';
import type { Edition, RulesRef } from '../shared/protocol.ts';
import { nameWithoutNumber } from '../shared/rules.ts';
import type { Block, Inline, RulesEntry, RulesIndex, RulesKind } from '../shared/rules.ts';
import { Refused } from './campaign.ts';
import type { AddPart } from './campaign.ts';
import { text } from './rows.ts';
import { messageOf } from './store.ts';

export interface Rules {
  /** Null if the file is missing or broken. `etag` changes with the file. */
  index(edition: Edition): Promise<{ index: RulesIndex; etag: string } | null>;
  /** Null if there is no such entry, or no file. */
  entry(ref: RulesRef): Promise<RulesEntry | null>;
}

// ---- The file

const KINDS: readonly RulesKind[] = ['monster', 'spell', 'condition', 'item'];
type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isWhole = (v: unknown, min: number, max: number): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isListOf = <T>(v: unknown, check: (one: unknown) => one is T): v is T[] => Array.isArray(v) && v.every(check);

const isInline = (v: unknown): v is Inline => isText(v)
  || (isObject(v) && ('b' in v ? isLine(v.b) : 'i' in v ? isLine(v.i) : isText(v.to) && isText(v.text)));
const isLine = (v: unknown): v is Inline[] => isListOf(v, isInline);
const isRow = (v: unknown): v is Inline[][] => isListOf(v, isLine);

function isBlock(v: unknown): v is Block {
  if (!isObject(v)) return false;
  if ('h' in v) return isText(v.h);
  if ('p' in v) return isLine(v.p);
  if ('list' in v) return isRow(v.list);
  const { table } = v;
  return isObject(table) && isText(table.name) && isRow(table.head) && isListOf(table.rows, isRow);
}

const isFact = (v: unknown): v is RulesEntry['facts'][number] =>
  Array.isArray(v) && v.length === 2 && isText(v[0]) && isLine(v[1]);

/** The numbers may end up in a token, so they keep to its limits. */
const isMonster = (v: unknown): v is NonNullable<RulesEntry['monster']> => isObject(v)
  && [v.kind, v.ac, v.dice, v.speed, v.art].every(isText)
  && isWhole(v.hp, 1, INFO_LIMITS.hp) && isWhole(v.initiative, INFO_LIMITS.minModifier, INFO_LIMITS.maxModifier)
  && Array.isArray(v.abilities) && v.abilities.length === 6 && v.abilities.every((score) => isWhole(score, 1, 30))
  && TOKEN_SIZES.some((size) => size === v.size);

const isEntry = (v: unknown): v is RulesEntry => isObject(v)
  && isText(v.id) && RULES_ID.test(v.id) && KINDS.some((kind) => kind === v.kind) && isText(v.name) && isText(v.line)
  && isListOf(v.facts, isFact) && isListOf(v.body, isBlock)
  && (v.kind === 'monster' ? isMonster(v.monster) : v.monster === undefined);

interface Book { index: RulesIndex; etag: string; entries: ReadonlyMap<string, RulesEntry> }

function toBook(edition: Edition, bytes: Buffer): Book {
  const file: unknown = JSON.parse(bytes.toString('utf8'));
  if (!isObject(file) || file.version !== 1 || file.edition !== edition || !isListOf(file.entries, isEntry)) {
    throw new Error('the file does not have the right form');
  }
  return {
    index: { edition, rows: file.entries.map(({ id, name, kind, line }) => [id, name, kind, line]) },
    etag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`,
    entries: new Map(file.entries.map((entry) => [entry.id, entry])),
  };
}

/** `dir` holds <edition>.json. A file is read at the first request for it and kept in memory. */
export function createRules(o: { dir: string; log(line: string): void }): Rules {
  const books = new Map<Edition, Promise<Book | null>>();

  async function load(edition: Edition): Promise<Book | null> {
    try {
      return toBook(edition, await readFile(join(o.dir, `${edition}.json`)));
    } catch (error) {
      o.log(`Could not read the ${edition} rules: ${messageOf(error)}`);
      books.delete(edition); // the next request tries again
      return null;
    }
  }
  function book(edition: Edition): Promise<Book | null> {
    const known = books.get(edition);
    if (known) return known;
    const loading = load(edition);
    books.set(edition, loading);
    return loading;
  }

  return {
    async index(edition) {
      const found = await book(edition);
      return found && { index: found.index, etag: found.etag };
    },
    entry: async (ref) => (await book(ref.edition))?.entries.get(ref.id) ?? null,
  };
}

// ---- Tokens

/** For new monsters: the reference, and the modifier of the entry. Throws Refused('unknown-rules'). */
export async function rulesPart(rules: Rules, ref: RulesRef): Promise<AddPart> {
  const monster = (await rules.entry(ref))?.monster;
  if (!monster) throw new Refused('unknown-rules');
  return {
    write(sql, tokenIds) {
      const set = sql.prepare('UPDATE token SET rules_edition = ?, rules_id = ?, modifier = ? WHERE id = ?');
      for (const id of tokenIds) set.run(ref.edition, ref.id, monster.initiative, id);
    },
    saved: () => undefined,
  };
}

/** Sets the stat block of the same monsters on this map, and returns how many they are. Throws Refused. */
export function setRules(sql: DatabaseSync, mapId: string, tokenId: string, ref: RulesRef): number {
  const here = sql.prepare(`SELECT token.id, token.kind, token.name FROM token
    JOIN placement ON placement.token_id = token.id WHERE placement.map_id = ?`).all(mapId);
  const token = here.find((row) => row.id === tokenId);
  if (!token) throw new Refused('unknown-token');
  // The session has made sure that there is such an entry.
  if (!ref.id.startsWith('m-')) throw new Refused('unknown-rules');
  if (token.kind !== 'monster') throw new Refused('not-allowed');
  const name = nameWithoutNumber(text(token, 'name'));
  const same = here.filter((row) => row.kind === 'monster' && nameWithoutNumber(text(row, 'name')) === name);
  const set = sql.prepare('UPDATE token SET rules_edition = ?, rules_id = ? WHERE id = ?');
  for (const row of same) set.run(ref.edition, ref.id, text(row, 'id'));
  return same.length;
}
