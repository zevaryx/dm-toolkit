/** The form for new monsters, in Add token. */
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { RulesRef } from '../../shared/protocol.ts';
import type { RulesEntry } from '../../shared/rules.ts';
import type { DmContext } from './context.ts';
import { setText } from './dom.ts';
import { h, ignoreSecondPress, oneAtATime, pressButton, textField, tidy } from './panel-ui.ts';
import {
  addFooter, addToken, artField, failField, FIRST_ART, hpField, labelField, NO_NAME, privateField, readHp, sizeField,
} from './token-fields.ts';
import { openMonsterList } from './rules.ts';
import { knownEntry } from './rules-data.ts';
import { signed } from './rules-entry.ts';
import type { AddForm, Typed } from './token-fields.ts';

/** From the form for a player, or an entry of the rules. */
export type MonsterPrefill = { typed: Typed } | { rules: RulesRef };

export function createAddMonster(ctx: DmContext): AddForm<MonsterPrefill> {
  let onDone: (words: string | null) => void = () => undefined;
  let pickedArt = false;
  const art = artField(() => (pickedArt = true));
  const name = privateField();
  const label = labelField();
  const size = sizeField();
  const count = textField('How many', `1 to ${LIMITS.addAtOnce}. With more than 1, the names and labels get numbers.`,
    { inputmode: 'numeric', value: '1', maxlength: 3 });
  const step = (by: number): void => {
    const now = Number(count.input.value.trim());
    const from = Number.isInteger(now) ? now : 1;
    count.input.value = String(Math.min(LIMITS.addAtOnce, Math.max(1, from + by)));
    count.fail('');
  };
  const stepper = h('div', { class: 'pn-stepper' });
  const less = pressButton('−', {}, () => step(-1));
  const more = pressButton('+', {}, () => step(1));
  less.setAttribute('aria-label', 'One fewer');
  more.setAttribute('aria-label', 'One more');
  count.input.replaceWith(stepper);
  stepper.append(less, count.input, more);
  const hp = hpField();
  const hpHint = hp.box.querySelector('.pn-hint');
  const usualHint = hpHint?.textContent ?? '';
  const fromRules = pressButton('Choose from the rules', { icon: 'book' }, () => openMonsterList());
  fromRules.addEventListener('click', ignoreSecondPress);
  const source = h('p', { class: 'rules-source' });
  const initiative = h('p', { class: 'rules-source' });
  /** The stat block that the new monsters get. */
  let ref: RulesRef | null = null;
  const footer = addFooter(ctx, () => done(null));
  const form = h('form', { novalidate: true });
  /** From the rules, what is left to decide comes first. */
  function arrange(): void {
    form.replaceChildren(...(ref
      ? [source, count.box, hp.box, initiative, name.box, label.box, size.box, art.element]
      : [fromRules, art.element, name.box, label.box, size.box, count.box, hp.box]), footer.element);
  }

  function fill(typed: Typed): void {
    pickedArt = typed.art !== null;
    art.set(typed.art ?? FIRST_ART.monster);
    size.select.value = typed.size;
    hp.input.value = typed.hp;
    footer.fail('');
  }
  function fillFrom(entry: RulesEntry, from: RulesRef): void {
    const { monster } = entry;
    if (!monster) return;
    ref = from;
    fill({ art: monster.art, size: monster.size, hp: String(monster.hp) });
    name.input.value = entry.name;
    setText(source, `From the ${from.edition} rules: ${entry.name}.`);
    setText(initiative, `Initiative ${signed(monster.initiative)}. You can change it in New fight.`);
    if (hpHint) setText(hpHint, `The average. The dice are ${monster.dice}.`);
    arrange();
  }
  function clear(): void {
    ref = null;
    if (hpHint) setText(hpHint, usualHint);
    arrange();
    fill({ art: null, size: 'medium', hp: '' });
    for (const field of [name, label, count, hp]) {
      field.input.value = '';
      field.fail('');
    }
    count.input.value = '1';
  }
  function done(words: string | null): void {
    clear();
    onDone(words);
  }

  /** Null after pointing at the field that is wrong. */
  function read(): { text: string; label: string; count: number; hp: number | null } | null {
    const text = tidy(name.input.value);
    const shown = tidy(label.input.value);
    const typed = count.input.value.trim();
    const many = /^\d+$/.test(typed) ? Number(typed) : 0;
    if (cleanName(text, LIMITS.privateName) === null) return failField(name, NO_NAME);
    if (many < 1 || many > LIMITS.addAtOnce) {
      return failField(count, `Enter a whole number from 1 to ${LIMITS.addAtOnce}.`);
    }
    // The spec allows a label of 9, which leaves room for " 20" however many are added.
    const room = many > 1 ? 3 : 0;
    if (cleanName(text, LIMITS.privateName - room) === null) {
      return failField(name, `With numbers, the name can have at most ${LIMITS.privateName - room} characters.`);
    }
    if (cleanName(shown, LIMITS.name - room, 0) === null) {
      return failField(label, `With numbers, the label can have at most ${LIMITS.name - room} characters.`);
    }
    const points = readHp(hp);
    return points && { text, label: shown, count: many, ...points };
  }

  const add = oneAtATime(async () => {
    footer.fail('');
    const names = read();
    if (!names || !ctx.live()) return;
    const problem = await addToken(ctx, {
      kind: 'monster', art: art.value(), ...names, size: size.value(), rules: ref, player: null,
    });
    if (problem === null) done('Added, hidden from players.');
    else footer.fail(problem);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    add();
  });

  return {
    open(host, prefill, whenDone) {
      onDone = whenDone;
      if (prefill && 'typed' in prefill) {
        fill(prefill.typed);
      } else {
        clear();
        // Add to map is under an entry, so this page has it.
        const entry = prefill && knownEntry(prefill.rules);
        if (entry) fillFrom(entry, prefill.rules);
      }
      footer.update();
      host.replaceChildren(form);
    },
    typed: () => ({ art: pickedArt ? art.value() : null, size: size.value(), hp: hp.input.value }),
  };
}
