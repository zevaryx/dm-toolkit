/** The rules as the server hands them to the DM page: an index per edition, and entries made of blocks. */
import type { Edition, TokenSize } from './protocol.ts';

export type RulesKind = 'monster' | 'spell' | 'condition' | 'item';
/** `to`: the id of an entry of the same edition. */
export type Inline = string | { b: Inline[] } | { i: Inline[] } | { to: string; text: string };
export type Block =
  /** A heading inside the entry. */
  | { h: string }
  | { p: Inline[] }
  | { list: Inline[][] }
  | { table: { name: string; head: Inline[][]; rows: Inline[][][] } };
export interface RulesEntry {
  id: string; kind: RulesKind; name: string;
  /** As in 'Monster · Challenge 1/4'. */
  line: string;
  /** Of a spell: casting time, range and so on. Of a monster: skills, senses and so on. */
  facts: [label: string, value: Inline[]][];
  body: Block[];
  monster?: {
    /** As in 'Small Fey, Chaotic Neutral'. */
    kind: string;
    ac: string; hp: number; dice: string; speed: string;
    initiative: number; abilities: [number, number, number, number, number, number];
    /** For the form: the largest size, and a starter picture. */
    size: TokenSize; art: string;
  };
}
export interface RulesIndex {
  edition: Edition; rows: [id: string, name: string, kind: RulesKind, line: string][];
}

// Package R fills these.

/** Names that begin with the typed text first, then those with a word that does, then the rest. */
export function searchRules(
  _rows: RulesIndex['rows'], _typed: string, _kind: RulesKind | null,
): RulesIndex['rows'] {
  return [];
}

/** The credit that each document asks for, word for word. The README has the same. */
export const RULES_CREDITS: { edition: string; text: string; links: string[] }[] = [];
