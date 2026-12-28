/** What is known of a player's character, whatever it was read from. For the DM only. */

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
