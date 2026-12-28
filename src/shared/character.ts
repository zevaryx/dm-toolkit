/** What is known of a player's character, whatever it was read from. For the DM only. */
import { LIMITS } from './protocol.ts';
import type { Hp } from './protocol.ts';

export const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
export type Ability = (typeof ABILITIES)[number];
export type Abilities = Record<Ability, number | null>;

export interface CharacterDetails {
  fullName: string | null; classLevel: string | null; ac: number | null; speed: string | null;
  passive: number | null; abilities: Abilities;
}
/** What a source could find. Null: not found. A later source fills the same type. */
export interface CharacterDraft extends CharacterDetails { maxHp: number | null; initiative: number | null }

/** The database has the same ones. The lengths of the texts are in LIMITS. */
export const CHARACTER_LIMITS = {
  minAc: 1, maxAc: 50, minPassive: 1, maxPassive: 50, minScore: 1, maxScore: 30,
} as const;

export const abilityModifier = (score: number): number => Math.floor((score - 10) / 2);

/** Hit points after a change of the maximum by an edit or an update. The damage taken stays. */
export function withMaxHp(hp: Hp | null, max: number | null): Hp | null {
  if (max === null) return null;
  if (!hp) return { now: max, max, temp: 0 };
  const now = hp.now === 0 ? 0 : max > hp.max ? hp.now + max - hp.max : Math.min(hp.now, max);
  return { now, max, temp: hp.temp };
}

/** The name for a token: the first whole words that fit, or as many characters if not even one does. */
export function shortName(fullName: string): string {
  if ([...fullName].length <= LIMITS.name) return fullName;
  const words = fullName.split(' ');
  let name = '';
  for (const word of words) {
    const longer = name === '' ? word : `${name} ${word}`;
    if ([...longer].length > LIMITS.name) break;
    name = longer;
  }
  return name || [...fullName].slice(0, LIMITS.name).join('').trim();
}

const NO_CLASS_ART = 'fighter';
/** By the English name of the class. */
const CLASS_ART: Readonly<Record<string, string>> = {
  artificer: 'wizard', barbarian: 'barbarian', bard: 'bard', cleric: 'cleric', druid: 'ranger', fighter: 'fighter',
  monk: 'fighter', paladin: 'paladin', ranger: 'ranger', rogue: 'rogue', sorcerer: 'wizard', warlock: 'wizard',
  wizard: 'wizard',
};

/** The starter picture for a text such as `Fighter 3, Wizard 2`: that of the class named first. */
export function artForClass(classLevel: string | null): string {
  const words = classLevel?.toLowerCase().match(/[a-z]+/g) ?? [];
  const known = words.find((word) => Object.hasOwn(CLASS_ART, word));
  return (known !== undefined && CLASS_ART[known]) || NO_CLASS_ART;
}
