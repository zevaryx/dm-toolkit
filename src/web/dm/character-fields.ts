/** The fields for a character's details, which a new player and Edit share, and the words for them. */
import { ABILITIES, abilityModifier, CHARACTER_LIMITS } from '../../shared/character.ts';
import type { Abilities, Ability, CharacterDetails, CharacterDraft } from '../../shared/character.ts';
import { cleanName } from '../../shared/parse.ts';
import { INFO_LIMITS, LIMITS } from '../../shared/protocol.ts';
import { setText } from './dom.ts';
import { h, textField, tidy, uid, wholeNumber } from './panel-ui.ts';
import type { Field } from './panel-ui.ts';

export const ABILITY_NAMES: Record<Ability, string> = {
  str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma',
};
export const NOT_FOUND = 'Not found in the PDF. Type it or leave it empty.';
const NO_ABILITIES: Abilities = { str: null, dex: null, con: null, int: null, wis: null, cha: null };
export const NO_DETAILS: CharacterDetails = {
  fullName: null, classLevel: null, ac: null, speed: null, passive: null, abilities: NO_ABILITIES,
};

export const signed = (n: number): string => (n < 0 ? `\u2212${-n}` : `+${n}`);
/** For a screen reader, which may skip the sign. */
export const spoken = (text: string): string => text.replaceAll('\u2212', 'minus ');

/** Shows a number with its sign, or nothing for null. */
export function setSigned(element: HTMLElement, n: number | null): void {
  const key = n === null ? '' : signed(n);
  if (element.dataset['value'] === key) return;
  element.dataset['value'] = key;
  element.replaceChildren(...(key === '' ? []
    : [h('span', { 'aria-hidden': 'true' }, key), h('span', { class: 'sr' }, spoken(key))]));
}

/** Changes what stands below a field. */
export function setHint(field: Field, text: string): void {
  const hint = field.box.querySelector('.pn-hint');
  if (hint) setText(hint, text);
}

export interface DetailValues { details: Omit<CharacterDetails, 'fullName'>; modifier: number; maxHp: number | null }
/** What stands in each field. */
export type Written = ReadonlyMap<HTMLInputElement, string>;
export const isTyped = ({ input }: Field, before?: Written): boolean => (before?.get(input) ?? input.value) !== input.value;
export interface DetailFields {
  /** Maximum hit points, which stay in view. */
  hp: Field;
  /** All others. */
  element: HTMLElement;
  /** With `isPdf`, an empty field says that the PDF did not have it. What was typed since `before` stays. */
  fill(from: CharacterDraft, isPdf: boolean, before?: Written): void;
  written(): Written;
  clear(): void;
  /** The saved values changed: only what the DM left as it was before follows them. */
  follow(before: CharacterDraft, now: CharacterDraft): void;
  /** Null after pointing at the first field that is wrong. `show` is called before, if it is in `element`. */
  read(show: () => void): DetailValues | null;
}

interface NumberField { field: Field; hint: string; min: number; max: number; pick(from: CharacterDraft): number | null; isSigned?: true }

export function createDetailFields(): DetailFields {
  function number(label: string, hint: string, min: number, max: number, pick: NumberField['pick'], isSigned?: true): NumberField {
    const field = textField(label, hint, { inputmode: isSigned ? 'text' : 'numeric', maxlength: 4 });
    return { field, hint, min, max, pick, ...(isSigned && { isSigned }) };
  }
  const { minAc, maxAc, minPassive, maxPassive, minScore, maxScore } = CHARACTER_LIMITS;
  const maxHp = number('Maximum hit points', 'Leave empty if you do not track them.', 1, INFO_LIMITS.hp, (d) => d.maxHp);
  const ac = number('Armor class', '', minAc, maxAc, (d) => d.ac);
  const initiative = number('Initiative', '', INFO_LIMITS.minModifier, INFO_LIMITS.maxModifier, (d) => d.initiative, true);
  const passive = number('Passive Perception', '', minPassive, maxPassive, (d) => d.passive);
  const speed = textField('Speed', '', {}, LIMITS.speed);
  const classLevel = textField('Class and level', 'For example Fighter 3, Wizard 2.', {}, LIMITS.classLevel);

  const scores = ABILITIES.map((ability) => {
    const score = number(ABILITY_NAMES[ability], '', minScore, maxScore, (d) => d.abilities[ability]);
    const { input } = score.field;
    const modifier = h('span', { class: 'ch-modifier', id: uid() });
    input.setAttribute('aria-describedby', `${modifier.id} ${input.getAttribute('aria-describedby') ?? ''}`);
    const holder = h('div', { class: 'ch-score' });
    input.replaceWith(holder);
    holder.append(input, modifier);
    const show = (): void => {
      const n = wholeNumber(input.value, minScore, maxScore);
      setSigned(modifier, n === null ? null : abilityModifier(n));
    };
    input.addEventListener('input', show);
    return { ability, score, show };
  });

  const numbers = [maxHp, ac, initiative, passive, ...scores.map(({ score }) => score)];
  const element = h('div', { class: 'ch-fields' },
    h('div', { class: 'ch-two' }, ac.field.box, speed.box, initiative.field.box, passive.field.box),
    classLevel.box,
    h('fieldset', {}, h('legend', {}, 'Abilities'),
      h('div', { class: 'ch-two' }, ...scores.map(({ score }) => score.field.box))));

  const numberText = (n: number | null, isSigned = false): string => (n === null ? '' : isSigned ? signed(n) : String(n));
  function fill(from: CharacterDraft, isPdf: boolean, before?: Written): void {
    const put = (field: Field, value: string, hint: string): void => {
      const isKept = isTyped(field, before);
      if (!isKept) {
        field.input.value = value;
        field.fail('');
      }
      setHint(field, isPdf && value === '' && !isKept ? NOT_FOUND : hint);
    };
    for (const { field, hint, pick, isSigned } of numbers) {
      put(field, numberText(pick(from), isSigned), hint);
    }
    put(speed, from.speed ?? '', '');
    put(classLevel, from.classLevel ?? '', 'For example Fighter 3, Wizard 2.');
    for (const { show } of scores) show();
  }
  function follow(before: CharacterDraft, now: CharacterDraft): void {
    const change = ({ input }: Field, old: string, next: string): void => {
      if (input.value === old && old !== next) input.value = next;
    };
    for (const { field, pick, isSigned } of numbers) change(field, numberText(pick(before), isSigned), numberText(pick(now), isSigned));
    change(speed, before.speed ?? '', now.speed ?? '');
    change(classLevel, before.classLevel ?? '', now.classLevel ?? '');
    for (const { show } of scores) show();
  }

  /** Undefined after pointing at the field, because it is wrong. */
  function readNumber({ field, min, max }: NumberField, show: () => void): number | null | undefined {
    const text = field.input.value.trim();
    if (text === '') return null;
    const n = wholeNumber(text, min, max);
    if (n !== null) return n;
    if (element.contains(field.input)) show();
    field.fail(`Enter a whole number from ${String(min).replace('-', '\u2212')} to ${max}.`);
    field.input.focus();
    return undefined;
  }

  return {
    hp: maxHp.field, element, fill, follow,
    written: () => new Map([...numbers.map(({ field }) => field), speed, classLevel].map(({ input }) => [input, input.value])),
    clear: () => fill({ ...NO_DETAILS, maxHp: null, initiative: null }, false),
    read(show) {
      const hp = readNumber(maxHp, show);
      if (hp === undefined) return null;
      const armor = readNumber(ac, show);
      if (armor === undefined) return null;
      const modifier = readNumber(initiative, show);
      if (modifier === undefined) return null;
      const perception = readNumber(passive, show);
      if (perception === undefined) return null;
      const abilities = { ...NO_ABILITIES };
      for (const { ability, score } of scores) {
        const n = readNumber(score, show);
        if (n === undefined) return null;
        abilities[ability] = n;
      }
      const words = (field: Field, max: number): string | null => cleanName(tidy(field.input.value), max);
      return {
        maxHp: hp, modifier: modifier ?? 0,
        details: {
          classLevel: words(classLevel, LIMITS.classLevel), speed: words(speed, LIMITS.speed),
          ac: armor, passive: perception, abilities,
        },
      };
    },
  };
}

/** False if there is nothing in them. */
export const hasDetails = ({ classLevel, ac, speed, passive, fullName, abilities }: CharacterDetails): boolean =>
  [classLevel, ac, speed, passive, fullName, ...Object.values(abilities)].some((value) => value !== null);
