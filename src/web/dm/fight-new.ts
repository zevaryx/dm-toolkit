/** New fight and Add to fight: who is in it, with the numbers that players call out. */
import { cleanName } from '../../shared/parse.ts';
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { DmFight, DmToken, DmView, FightGroup, FightLine } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { setText } from './dom.ts';
import { BAD_SCORE, kindName } from './fight-order.ts';
import {
  errorLine, errorText, h, icon, keyedList, nameList, oneAtATime, pressButton, screenTitle, textField, tidy, tokenArt, wholeNumber,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

type Mode = 'new' | 'add';
/** One row: a player, or the monsters of one kind. */
interface Group { id: string; tokens: DmToken[] }
interface Entry { ticked: boolean; score: string; modifier: number | null; fail(text: string): void; field: HTMLInputElement | null }

export interface FightNew {
  element: HTMLElement;
  open(mode: Mode): void;
  /** Gone from the screen for good, so what was typed goes too. */
  clear(): void;
  update(): void;
}

/** `Goblin 1, 2, 3`, and `Goblin 1 to 20` for a long row of them. */
function groupName(tokens: readonly DmToken[]): string {
  const names = tokens.map((t) => t.name);
  const [first] = names;
  if (first === undefined || names.length === 1) return first ?? '';
  const numbers = names.map((name) => Number(/(\d+)$/.exec(name)?.[1] ?? NaN));
  if (numbers.some(Number.isNaN)) return names.join(', ');
  const isRun = numbers.length > 3 && numbers.every((n, i) => i === 0 || n === (numbers[i - 1] ?? 0) + 1);
  return isRun ? `${first} to ${numbers.at(-1)}` : [first, ...numbers.slice(1)].join(', ');
}
const why = (t: DmToken): string => (!t.shown ? 'Hidden from players' : t.inHiddenArea ? 'In a hidden area' : '');
const signed = (n: number): string => (n < 0 ? `−${-n}` : `+${n}`);

/** `Goblin 5 added. Its turn comes this round.` */
function addedWords(before: DmFight, now: DmFight): string {
  const known = new Set(before.entries.map((e) => e.id));
  const added = now.entries.filter((e) => !known.has(e.id));
  const text = `${nameList(added.map((e) => e.name))} added.`;
  const at = now.entries.findIndex((e) => e.id === now.turnId);
  if (now.round === 0 || at < 0 || added.length === 0) return text;
  const soon = added.filter((e) => now.entries.indexOf(e) >= at).map((e) => e.name);
  const later = added.filter((e) => now.entries.indexOf(e) < at).map((e) => e.name);
  if (soon.length > 0 && later.length > 0) return `${text} This round: ${nameList(soon)}. Next round: ${nameList(later)}.`;
  return `${text} ${added.length === 1 ? 'Its turn comes' : 'Their turns come'} ${soon.length > 0 ? 'this' : 'next'} round.`;
}

export function createFightNew(ctx: DmContext, on: { back(): void; made(): void; added(text: string): void }): FightNew {
  let mode: Mode = 'new';
  let mapId = '';
  /** Which row a token is in is settled when it is first seen, so that typed numbers never jump. */
  const groupOf = new Map<string, string>();
  const entries = new Map<string, Entry>();
  let isOpen = false;

  const title = screenTitle('New fight', 'Initiative', on.back);
  const elsewhere = h('p');
  const openMap = pressButton('Open map', {}, () => {
    const fight = ctx.view()?.fight;
    if (fight) ctx.openMap(fight.mapId);
  });
  const elsewhereBox = h('div', { class: 'pn-note fight-elsewhere' }, elsewhere, openMap);
  const everyone = h('p', { class: 'pn-empty' }, 'Everyone on this map is in the fight.');

  const tickBox = (input: HTMLInputElement): HTMLElement => h('label', { class: 'fight-tick' }, input);
  const numberField = (): HTMLInputElement => h('input', {
    type: 'text', inputmode: 'numeric', enterkeyhint: 'next', autocomplete: 'off', maxlength: 4, class: 'fight-number',
  });

  function groupRow(made: Group): Row<Group> {
    const entry = entries.get(made.id);
    if (!entry) throw new Error('No such row');
    const isPlayer = made.tokens[0]?.kind === 'player';
    const box = h('input', { type: 'checkbox' });
    const art = tokenArt();
    const error = errorLine();
    const field = numberField();
    field.id = `fight-${made.id}`;
    field.setAttribute('aria-describedby', error.id);
    entry.field = field;
    entry.fail = (text) => {
      setText(error, text);
      if (text === '') field.removeAttribute('aria-invalid');
      else field.setAttribute('aria-invalid', 'true');
    };
    const name = h('span', { class: 'pn-name' });
    const state = h('span', { class: 'pn-state' });
    box.addEventListener('change', () => {
      entry.ticked = box.checked;
      entry.fail('');
      setText(footError, '');
    });
    field.addEventListener('input', () => {
      entry.score = field.value;
      entry.fail('');
      setText(footError, '');
      if (field.value.trim() !== '') box.checked = entry.ticked = true;
    });
    const value = h('span', { class: 'fight-modifier-value' });
    const step = (by: number): void => {
      const now = (entry.modifier ?? tokens[0]?.modifier ?? 0) + by;
      entry.modifier = Math.min(INFO_LIMITS.maxModifier, Math.max(INFO_LIMITS.minModifier, now));
      showModifier();
    };
    const less = pressButton('−', {}, () => step(-1));
    const more = pressButton('+', {}, () => step(1));
    let { tokens } = made;
    function showModifier(): void {
      const now = entry?.modifier ?? tokens[0]?.modifier ?? 0;
      setText(value, signed(now));
      setOff(less, now <= INFO_LIMITS.minModifier);
      setOff(more, now >= INFO_LIMITS.maxModifier);
    }
    // The name leads to the number, as it is called out: tap it and type.
    const label = h('label', { for: field.id, class: 'fight-label' }, art.element, h('span', { class: 'pn-row-text' }, name, state));
    const modifier = isPlayer ? null : h('div', { class: 'fight-modifier', role: 'group' }, h('span', {}, 'Modifier'), less, value, more);
    value.setAttribute('role', 'status');
    return {
      element: h('li', { class: 'fight-pick' }, tickBox(box), label, field, error, modifier),
      update(group) {
        ({ tokens } = group);
        const [first] = tokens;
        const words = groupName(tokens);
        const reasons = [...new Set(tokens.map(why))];
        const reason = reasons.length > 1 ? 'Players do not see all of them' : reasons[0] ?? '';
        box.checked = entry.ticked;
        if (field.value !== entry.score) field.value = entry.score;
        if (first) art.set(first.art, first.kind, reason !== '');
        setText(name, words);
        if (state.textContent !== reason) state.replaceChildren(...(reason ? [icon('hidden'), reason] : []));
        box.setAttribute('aria-label', [words, reason].filter(Boolean).join(', '));
        field.setAttribute('aria-label', `Initiative for ${words}`);
        modifier?.setAttribute('aria-label', `Modifier for ${words}`);
        less.setAttribute('aria-label', `Lower modifier for ${words}`);
        more.setAttribute('aria-label', `Raise modifier for ${words}`);
        showModifier();
      },
    };
  }
  const playerList = h('ul', { class: 'pn-list' });
  const monsterList = h('ul', { class: 'pn-list' });
  const playerRows = keyedList<Group>(playerList, groupRow);
  const monsterRows = keyedList<Group>(monsterList, groupRow);
  const players = h('section', {}, h('h3', {}, 'Players'), h('p', { class: 'pn-hint' }, 'Type each player\'s total.'), playerList);
  const monsters = h('section', {}, h('h3', {}, 'Monsters'),
    h('p', { class: 'pn-hint' }, 'Leave the number empty and the app rolls. The same monsters share one roll.'), monsterList);

  // ---- Lines without a token

  interface Line { element: HTMLElement; read(): FightLine | null }
  let lines: Line[] = [];
  const lineList = h('div', { class: 'fight-lines' });
  const lineHint = h('p', { class: 'pn-hint' }, 'Only you see this line. The table never shows its turn.');
  const addLine = pressButton('Add a line', { icon: 'add' }, () => {
    const name = textField('Name', 'For example a lair action.', { enterkeyhint: 'next' }, INFO_LIMITS.line);
    const number = textField('Number', '', { inputmode: 'numeric', maxlength: 4, enterkeyhint: 'next', class: 'fight-number' });
    const remove = pressButton('', { icon: 'remove' }, () => {
      lines = lines.filter((each) => each !== line);
      line.element.remove();
      addLine.focus();
      showLines();
    });
    remove.setAttribute('aria-label', 'Remove line');
    const line: Line = {
      element: h('div', { class: 'fight-line', role: 'group', 'aria-label': 'Line without a token' }, name.box, number.box, remove),
      read() {
        const text = cleanName(tidy(name.input.value), INFO_LIMITS.line);
        const score = wholeNumber(number.input.value, INFO_LIMITS.minScore, INFO_LIMITS.maxScore);
        if (text === null) name.fail('Enter a name.');
        if (score === null) number.fail(BAD_SCORE);
        if (text === null || score === null) {
          (text === null ? name : number).input.focus();
          return null;
        }
        return { text, score };
      },
    };
    for (const { input } of [name, number]) input.addEventListener('input', () => setText(footError, ''));
    lines.push(line);
    lineList.append(line.element);
    showLines();
    name.input.focus();
  });
  function showLines(): void {
    lineHint.hidden = lines.length === 0;
  }

  // ---- Sending

  const footError = errorLine();
  const make = pressButton('Make the order', { look: 'primary' }, oneAtATime(async () => {
    const view = ctx.view();
    if (!view || !ctx.live()) return;
    setText(footError, '');
    const groups: FightGroup[] = [];
    let wrong: HTMLElement | null = null;
    for (const group of [...groupsOf(view, 'player'), ...groupsOf(view, 'monster')]) {
      const entry = entries.get(group.id);
      if (!entry?.ticked) continue;
      const typed = entry.score.trim();
      const score = typed === '' ? null : wholeNumber(typed, INFO_LIMITS.minScore, INFO_LIMITS.maxScore);
      if (typed !== '' && score === null) {
        entry.fail(BAD_SCORE);
        wrong ??= entry.field;
      }
      groups.push({ tokenIds: group.tokens.map((t) => t.id), score, modifier: entry.modifier });
    }
    if (wrong) {
      wrong.focus();
      return;
    }
    const read: FightLine[] = [];
    for (const line of lines) {
      const now = line.read();
      if (!now) return;
      read.push(now);
    }
    if (groups.length === 0 && read.length === 0) {
      setText(footError, mode === 'new' ? 'Tick who is in the fight.' : 'Tick who joins the fight.');
      return;
    }
    const { fight } = view;
    const result = mode === 'new' ? await ctx.send({ name: 'fight.make', mapId, groups, lines: read })
      : fight ? await ctx.send({ name: 'fight.add', fightId: fight.id, groups, lines: read }) : { ok: false, error: 'no-fight' } as const;
    if (!result.ok) {
      setText(footError, errorText(result.error, {
        limit: `A fight can have ${INFO_LIMITS.entries} at most.`, stale: 'Something changed meanwhile. Check the list and try again.',
      }));
      return;
    }
    const now = ctx.view()?.fight;
    if (mode === 'new') on.made();
    else on.added(fight && now ? addedWords(fight, now) : 'Added.');
  }));

  const element = h('div', { class: 'fight-new' }, title.element, elsewhereBox, everyone, players, monsters,
    h('section', { class: 'fight-extra' }, lineList, addLine, lineHint), h('div', { class: 'fight-foot' }, footError, make));
  stopOffPresses(element);
  // Never sends anything: the DM types one number after the other as they are called out.
  element.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement) || e.target.type !== 'text') return;
    e.preventDefault();
    if (e.repeat) return;
    const fields = [...element.querySelectorAll<HTMLInputElement>('input[type="text"]')].filter((f) => f.getClientRects().length > 0);
    fields[fields.indexOf(e.target) + 1]?.focus();
  });

  /** The rows, with a new one for each player and kind that was not there before. */
  function groupsOf(view: DmView, kind: 'player' | 'monster'): Group[] {
    const { fight, open } = view;
    if (mode === 'add' && fight?.mapId !== open.id) return [];
    const taken = new Set(mode === 'add' ? fight?.entries.map((e) => e.token?.id) : []);
    const groups = new Map<string, DmToken[]>();
    for (const token of open.tokens) {
      if (token.kind !== kind || taken.has(token.id)) continue;
      const wanted = kind === 'player' ? token.id : `${kindName(token.name)} ${why(token)}`;
      const id = groupOf.get(token.id) ?? wanted;
      groupOf.set(token.id, id);
      groups.set(id, [...groups.get(id) ?? [], token]);
      if (!entries.has(id)) {
        entries.set(id, { ticked: mode === 'new' && (kind === 'player' || why(token) === ''), score: '', modifier: null, fail: () => undefined, field: null });
      }
    }
    return [...groups].map(([id, tokens]) => ({ id, tokens }));
  }

  function clear(): void {
    isOpen = false;
    playerRows.update([]);
    monsterRows.update([]);
    groupOf.clear();
    entries.clear();
    for (const { element: line } of lines) line.remove();
    lines = [];
    showLines();
    setText(footError, '');
  }

  function update(): void {
    const view = ctx.view();
    if (!isOpen || !view) return;
    if (view.open.id !== mapId) {
      // Other tokens. The lines have nothing to do with the map.
      mapId = view.open.id;
      playerRows.update([]);
      monsterRows.update([]);
      groupOf.clear();
      entries.clear();
    }
    const { fight } = view;
    const isElsewhere = mode === 'add' && fight !== null && fight.mapId !== view.open.id;
    elsewhereBox.hidden = !isElsewhere;
    setText(elsewhere, isElsewhere ? `This fight is on "${view.maps.find((m) => m.id === fight.mapId)?.name ?? ''}". Open it to add its tokens.` : '');
    const kinds = { player: groupsOf(view, 'player'), monster: groupsOf(view, 'monster') };
    playerRows.update(kinds.player);
    monsterRows.update(kinds.monster);
    players.hidden = kinds.player.length === 0;
    monsters.hidden = kinds.monster.length === 0;
    everyone.hidden = isElsewhere || kinds.player.length + kinds.monster.length > 0;
    setText(everyone, mode === 'add' ? 'Everyone on this map is in the fight.' : 'No tokens on this map. Add them in Tokens first.');
    setOff(make, !ctx.live());
    setOff(openMap, !ctx.live());
  }

  return {
    element,
    open(next) {
      clear();
      mode = next;
      mapId = ctx.view()?.open.id ?? '';
      isOpen = true;
      setText(title.heading, next === 'new' ? 'New fight' : 'Add to fight');
      setText(make.lastElementChild ?? make, next === 'new' ? 'Make the order' : 'Add');
      update();
      title.heading.focus();
    },
    clear,
    update,
  };
}
