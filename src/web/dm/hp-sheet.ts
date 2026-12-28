/** The small screen Hit points, for one token or several: a number, then what to do with it. */
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { HpAction } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, ignoreHeldEnter, setText } from './dom.ts';
import { takeOut } from './fight-parts.ts';
import { changeHitPoints, changeWords, creature, entryOf, hpState, hpWords, undoHitPoints } from './hp-change.ts';
import type { Creature } from './hp-change.ts';
import {
  errorLine, errorText, h, ignoreSecondPress, oneAtATime, pressButton, TOKEN_DELETED, uid,
} from './panel-ui.ts';
import type { IconName } from './panel-ui.ts';
import { conditionButtons, conditionRef } from './rules.ts';
import { closeSheet, openSheet } from './sheet.ts';
import type { Sheet } from './sheet.ts';
import { isOff, setOff, stopOffPresses } from './sound-parts.ts';

const DIGITS = String(INFO_LIMITS.hp).length;
interface Open { ids: readonly string[]; half: ReadonlySet<string>; sheet: Sheet; mapId: string }

export function createHpSheet(ctx: DmContext): {
  open(tokenIds: readonly string[], halfIds: readonly string[]): void;
} {
  let current: Open | null = null;
  let sending = false;
  let undone = '';
  /** A change that the server would not undo. */
  let dead = '';

  const now = h('p', { class: 'hp-now' });
  const temporary = h('p', { class: 'hp-temp' });
  const state = h('p', { class: 'pn-chip hp-state' });
  const about = h('p', { class: 'hp-about' });
  const stats = pressButton('', {}, () => {
    const one = only();
    if (one?.kind === 'monster') ctx.openStatBlock(one.id);
    else if (one) ctx.openCharacter(one.id);
  });
  stats.classList.add('hp-stats');
  stats.addEventListener('click', ignoreSecondPress);
  const conditions = conditionButtons((condition) => ctx.openRules(conditionRef(ctx, condition)));
  const hint = h('p', { class: 'hp-hint', id: uid() }, 'Type a number first.');
  const error = errorLine();
  // The page's own live region is outside the dialog, and so not read while it is open.
  const spoken = h('p', { class: 'sr', 'aria-live': 'polite' });
  const say = (text: string): void => setText(spoken, spoken.textContent === text ? `${text}\u00a0` : text);
  // No keyboard of the phone's own: the pad is right below. Real keys still work.
  const number = h('input', {
    type: 'text', inputmode: 'none', autocomplete: 'off', class: 'hp-number', 'aria-label': 'Number',
    'aria-describedby': `${hint.id} ${error.id}`,
  });
  const clear = pressButton('Clear', {}, () => type(''));
  const pad = h('div', { class: 'hp-pad', role: 'group', 'aria-label': 'Number pad' },
    ...['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((digit) =>
      pressButton(digit, {}, () => type(number.value + digit))),
    pressButton('', { icon: 'erase' }, () => type(number.value.slice(0, -1))));
  pad.lastElementChild?.setAttribute('aria-label', 'Delete last digit');
  // The focus stays on the number, so that Enter still means Damage after a tap here.
  for (const part of [pad, clear]) part.addEventListener('mousedown', (e) => e.preventDefault());

  function act(what: HpAction, text: string, picture?: IconName): HTMLButtonElement {
    const b = pressButton(text, picture ? { icon: picture } : {}, () => void change(what));
    b.setAttribute('aria-describedby', hint.id);
    // First, so that only the press that counts guards what comes under the finger.
    b.addEventListener('click', ignoreSecondPress);
    ignoreHeldEnter(b);
    return b;
  }
  const damage = act('damage', 'Damage', 'damage');
  const heal = act('heal', 'Heal', 'heal');
  const temp = act('temp', 'Temporary');
  const max = act('max', 'Set maximum');
  const main = h('div', { class: 'hp-main' }, damage, heal);
  const last = h('p');
  const undo = pressButton('Undo', { icon: 'undo' }, oneAtATime(async () => {
    const mine = current;
    const one = only();
    if (!mine || !one?.lastHpChange || !ctx.live()) return;
    const { id } = one.lastHpChange;
    setText(error, '');
    const { kind, text } = await undoHitPoints(ctx, id, [one.id]);
    if (kind === 'dead') dead = id;
    if (kind === 'done' && current === mine) say(text);
    else if (kind === 'done') announce(text);
    else if (current !== mine) ctx.message(text);
    if (current !== mine) return;
    if (kind === 'done') undone = text;
    else setText(error, text);
    render();
    number.focus({ preventScroll: true });
  }));
  const lastRow = h('div', { class: 'hp-last' }, last, undo);
  const edit = pressButton('Edit token', { icon: 'edit' }, () => {
    const [id] = current?.ids ?? [];
    if (id !== undefined) ctx.editToken(id);
  });
  const out = pressButton('Take out', { icon: 'leave' }, oneAtATime(async () => {
    const mine = current;
    const entry = mine && entryOf(ctx.view(), mine.ids[0] ?? '');
    if (entry) await takeOut(ctx, entry, () => mine.sheet.close());
  }));
  out.addEventListener('click', ignoreSecondPress);
  out.setAttribute('aria-label', 'Take out of the fight');
  const more = h('div', { class: 'hp-more' }, edit, out);
  const content = h('div', { class: 'hp' },
    h('div', { class: 'hp-head' }, now, temporary, state, stats, about, conditions.element),
    h('div', { class: 'hp-entry' }, h('div', { class: 'hp-box' }, number, hint), clear),
    error, pad, main, h('div', { class: 'hp-other' }, temp, max), lastRow, more, spoken);
  stopOffPresses(content);

  const found = (): Creature[] =>
    (current?.ids ?? []).map((id) => creature(ctx.view(), id)).filter((one) => one !== null);
  const only = (): Creature | null => (current?.ids.length === 1 ? found()[0] ?? null : null);
  const typed = (): number | null => (number.value === '' ? null : Number(number.value));

  function type(text: string): void {
    const digits = text.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, DIGITS);
    if (number.value !== digits) number.value = digits;
    setText(error, '');
    render();
  }
  number.addEventListener('input', () => type(number.value));

  let heldEnter = false;
  number.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    if (e.repeat) return;
    // Held on, it would open again what gets the focus next.
    heldEnter = true;
    const b = max.classList.contains('pn-primary') ? max : damage;
    if (!isOff(b)) void change(b === max ? 'max' : 'damage');
    else if (number.value === '') say(hint.textContent ?? '');
  });
  document.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter' && heldEnter) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, { capture: true });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') heldEnter = false;
  }, { capture: true });
  for (const b of [damage, heal, temp, max]) {
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') heldEnter = true;
    });
  }

  async function change(what: HpAction): Promise<void> {
    const mine = current;
    const amount = typed();
    if (!mine || sending || amount === null || !ctx.live()) return;
    const targets = found().map(({ id }) => ({ id, half: mine.half.has(id) }));
    sending = true;
    setText(error, '');
    const failed = await changeHitPoints(ctx, what, amount, targets);
    sending = false;
    if (failed === null) mine.sheet.close();
    else if (current === mine) setText(error, errorText(failed));
    else ctx.message(errorText(failed));
  }

  function render(): void {
    if (!current) return;
    const all = found();
    if (all.length === 0) {
      const { sheet, mapId } = current;
      sheet.close();
      if (ctx.view()?.open.id === mapId) ctx.message(TOKEN_DELETED);
      return;
    }
    const { half } = current;
    const one = only();
    const hp = one?.hp ?? null;
    const isNew = all.every((each) => !each.hp);
    current.sheet.setTitle(one ? one.name : `${all.length} ${all.length === 1 ? 'token' : 'tokens'}`);
    setText(now, hp ? hpWords(hp) : '');
    // The stat block of a monster on another map can only be read.
    stats.hidden = !one || (one.kind === 'monster' && !one.rules && !ctx.view()?.open.tokens.some((t) => t.id === one.id));
    if (one) {
      const what = one.kind === 'monster' ? 'Stat block' : 'Character';
      setText(stats, what);
      stats.setAttribute('aria-label', `${what}: ${one.name}`);
    }
    conditions.update(one?.conditions ?? []);
    setText(temporary, hp && hp.temp > 0 ? `Temporary ${hp.temp}` : '');
    setText(state, hpState(hp));
    const halves = all.filter(({ id }) => half.has(id)).map(({ name }) => name);
    setText(about, isNew ? 'No hit points yet. Type the maximum.'
      : halves.length === 0 ? (one ? '' : all.map(({ name }) => name).join(', '))
        : one ? 'Takes half damage.' : `Half damage: ${halves.join(', ')}.`);
    const amount = typed();
    const live = ctx.live();
    hint.hidden = amount !== null;
    setText(hint, live ? 'Type a number first.' : 'Not connected.');
    for (const b of [damage, heal]) setOff(b, !live || isNew || !amount);
    setOff(temp, !live || isNew || amount === null);
    setOff(max, !live || !amount);
    max.classList.toggle('pn-primary', isNew);
    damage.classList.toggle('pn-primary', !isNew);
    // What went wrong while offline is said once; this stays as long as it lasts.
    if (!live && amount !== null) setText(error, 'Not connected. Trying again.');
    else if (live && error.textContent === 'Not connected. Trying again.') setText(error, '');

    const before = one?.lastHpChange && one.lastHpChange.id !== dead ? one.lastHpChange : null;
    lastRow.hidden = !before && undone === '';
    setText(last, before ? `Last change: ${changeWords(before)}.` : undone);
    undo.hidden = !before;
    setOff(undo, !live);
    const entry = one ? entryOf(ctx.view(), one.id) : undefined;
    edit.hidden = !one || !ctx.view()?.open.tokens.some((t) => t.id === one.id);
    out.hidden = !entry || entry.out;
    setOff(out, !live);
    more.hidden = edit.hidden && out.hidden;
  }
  ctx.onChange(render);

  /** `typedNow` and `focus`: as they were before another screen was opened from here. False if the tokens are gone. */
  function open(tokenIds: readonly string[], halfIds: readonly string[], typedNow = '', focus: HTMLElement = number): boolean {
    const view = ctx.view();
    if (!view || !tokenIds.some((id) => creature(view, id))) return false;
    let mine: Open | null = null;
    const sheet = openSheet({
      title: 'Hit points', content,
      onClose() {
        if (current === mine) current = null;
      },
      back() {
        const text = number.value;
        const active = document.activeElement;
        const pressed = active instanceof HTMLElement && content.contains(active) ? active : number;
        return {
          name: 'Hit points',
          open() {
            if (open(tokenIds, halfIds, text, pressed)) return;
            closeSheet();
            ctx.message(TOKEN_DELETED);
          },
        };
      },
    });
    current = mine = { ids: [...tokenIds], half: new Set(halfIds), sheet, mapId: view.open.id };
    undone = '';
    setText(spoken, '');
    number.value = typedNow;
    setText(error, '');
    render();
    (focus.isConnected ? focus : number).focus({ preventScroll: true });
    return true;
  }
  return { open: (tokenIds, halfIds) => void open(tokenIds, halfIds) };
}
