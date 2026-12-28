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

/** What the search compares: lower case, without accents and apostrophes. */
const plain = (text: string): string =>
  text.normalize('NFD').replace(/[\p{M}'\u2018\u2019]/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** 0: the name begins with it. 1: a word does. 2: it is inside. Null: it is not. */
function rank(name: string, typed: string): 0 | 1 | 2 | null {
  let at = name.indexOf(typed);
  if (at < 0) return null;
  if (at === 0) return 0;
  for (; at > 0; at = name.indexOf(typed, at + 1)) if (!/[\p{L}\p{N}]/u.test(name.charAt(at - 1))) return 1;
  return 2;
}

/**
 * Names that begin with the typed text first, then those with a word that does, then the rest, each by
 * name. Null as the kind means every kind.
 */
export function searchRules(
  rows: RulesIndex['rows'], typed: string, kind: RulesKind | null,
): RulesIndex['rows'] {
  const wanted = plain(typed);
  return rows
    .filter((row) => kind === null || row[2] === kind)
    .flatMap((row) => {
      const name = plain(row[1]);
      const place = rank(name, wanted);
      return place === null ? [] : [{ row, name, place }];
    })
    .sort((a, b) => a.place - b.place || a.name.localeCompare(b.name, 'en'))
    .map(({ row }) => row);
}

/** `Goblin` for `Goblin 2`. Monsters of one map that share it are the same monsters. */
export const nameWithoutNumber = (name: string): string => name.replace(/\s+\d+$/, '');

/** The credit that each document asks for, word for word. The README has the same. */
export const RULES_CREDITS: { edition: string; text: string; links: string[] }[] = [
  {
    edition: '5.2.1',
    text: 'This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the '
      + 'Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons '
      + 'Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.',
    links: ['https://www.dndbeyond.com/srd', 'https://creativecommons.org/licenses/by/4.0/legalcode'],
  },
  {
    edition: '5.1',
    text: 'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the '
      + 'Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is '
      + 'licensed under the Creative Commons Attribution 4.0 International License available at '
      + 'https://creativecommons.org/licenses/by/4.0/legalcode.',
    links: [
      'https://dnd.wizards.com/resources/systems-reference-document',
      'https://creativecommons.org/licenses/by/4.0/legalcode',
    ],
  },
];
