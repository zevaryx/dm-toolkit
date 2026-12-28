/** The order of a fight: the list during it, and the same list while it is being changed. */
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { DmFight, FightEntry } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { inFight, onTakenOut, tableHint, takeOut, whyUnseen } from './fight-parts.ts';
import { hpState, hpWords } from './hp-change.ts';
import {
  conditionName, errorLine, errorText, h, icon, ignoreSecondPress, isOnScreen, keyedList, nameList, oneAtATime,
  pressButton, tokenArt, uid, wholeNumber,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { noteText } from './notes.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

export const BAD_SCORE = `Enter a whole number from ${INFO_LIMITS.minScore} to ${INFO_LIMITS.maxScore}.`;
const NO_NUMBER = 'No number yet';

/** The kind of a monster is its name without the number at the end. */
export const kindName = (name: string): string => name.replace(/\s*\d+$/, '');

/**
 * A note as the current row shows it. The style cuts it after two lines and adds an ellipsis, which must
 * not follow a full stop: a line's last one goes, and no line can wrap right after one within it.
 * The third line is there so that the cut shows that there is more.
 */
const preview = (note: string): string => note.split('\n').map((line) => line.trim().replace(/[.…]+$/, ''))
  .filter(Boolean).slice(0, 3).map((line) => line.replace(/([.…]) +/g, '$1\u00a0')).join('\n');

/** One line for each number that more than one has, but not for the same monsters. */
function ties(fight: DmFight): string[] {
  const byScore = new Map<number, FightEntry[]>();
  for (const entry of inFight(fight)) {
    if (entry.score !== null) byScore.set(entry.score, [...byScore.get(entry.score) ?? [], entry]);
  }
  return [...byScore].flatMap(([score, same]) => {
    const kinds = new Set(same.map((e) => (e.token?.kind === 'monster' ? `monster ${kindName(e.name)}` : e.id)));
    const [first] = same;
    if (!first || kinds.size < 2) return [];
    return [`${nameList(same.map((e) => e.name))} ${same.length === 2 ? 'both' : 'all'} have ${score}. ${first.name} goes first.`];
  });
}

/** The words about one, as everybody can read them and as they are spoken. */
function describe(entry: FightEntry, isNow: boolean): { state: string; chips: string[]; why: string; name: string } {
  const { token, score, name } = entry;
  const state = hpState(token?.hp ?? null);
  const chips = [state, ...(token?.conditions ?? []).map(conditionName)].filter(Boolean);
  const why = whyUnseen(entry);
  const spoken = [
    name, isNow ? 'now' : '', score === null ? 'no number yet' : `initiative ${score}`,
    token?.hp ? `${hpWords(token.hp)} hit points` : '', ...chips,
    why && `${why.charAt(0).toLowerCase()}${why.slice(1)}`, token?.note ? 'has a note' : '',
  ].filter(Boolean).join(', ');
  return { state, chips, why, name: spoken };
}

export interface FightOrder {
  element: HTMLElement;
  update(fight: DmFight, isChanging: boolean): void;
  /** Brings the one whose turn it is to the middle of the list. */
  showTurn(): void;
  /** While changing: commits the marked fields again. Resolves to the first that stays marked, or null. */
  retryMarked(): Promise<HTMLInputElement | null>;
}

export function createFightOrder(ctx: DmContext): FightOrder {
  let fight: DmFight | null = null;
  let changing = false;
  const send = async (cmd: Parameters<DmContext['send']>[0], fail: (text: string) => void): Promise<boolean> => {
    const result = await ctx.send(cmd);
    if (!result.ok) fail(errorText(result.error));
    return result.ok;
  };
  const placeWords = (id: string): string => {
    const rows = fight ? inFight(fight) : [];
    const at = rows.findIndex((e) => e.id === id);
    return at < 0 ? '' : `${rows[at]?.name} is now ${at + 1} of ${rows.length}.`;
  };

  function face(isButton: boolean) {
    const score = h('span', { class: 'fight-score' });
    const art = tokenArt();
    const name = h('span', { class: 'pn-name' });
    const hp = h('span', { class: 'pn-detail' });
    const chips = h('span', { class: 'pn-chips' });
    const state = h('span', { class: 'pn-state' });
    const now = h('span', { class: 'fight-now' }, icon('now'), 'Now');
    const note = h('span', { class: 'fight-note-icon' }, icon('note'), isButton ? null : h('span', { class: 'sr' }, 'has a note'));
    const text = h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-row-line' }, now, name, hp), chips, state);
    const parts = [score, art.element, text, note];
    return {
      parts, text,
      update(entry: FightEntry, isNow: boolean) {
        const { token } = entry;
        const words = describe(entry, isNow);
        setText(score, entry.score === null ? '–' : String(entry.score));
        art.element.hidden = !token;
        if (token) art.set(token.art, token.kind, token.unseen !== null);
        setText(name, entry.name);
        setText(hp, token?.hp ? hpWords(token.hp) : '');
        if (chips.textContent !== words.chips.join('')) {
          chips.replaceChildren(...words.chips.map((c) => h('span', { class: 'pn-chip' }, c)));
        }
        const line = entry.score === null ? [NO_NUMBER, words.why].filter(Boolean).join('. ') : words.why;
        if (state.textContent !== line) state.replaceChildren(...(words.why ? [icon('hidden')] : []), line);
        now.hidden = !isNow;
        note.hidden = !token?.note;
        return words.name;
      },
    };
  }

  // ---- During the fight

  const tieLines = h('div', { class: 'fight-ties' });
  const list = h('ol', { class: 'pn-list fight-list' });
  const rows = keyedList<FightEntry>(list, (made): Row<FightEntry> => {
    const { token } = made;
    const look = face(token !== null);
    const noteLines = h('span', { class: 'fight-note', id: uid() });
    const hint = h('p', { class: 'pn-hint fight-table' });
    look.text.append(noteLines);
    const row = token ? h('button', { type: 'button', class: 'pn-row' }, ...look.parts) : h('div', { class: 'pn-row' }, ...look.parts);
    if (token && row instanceof HTMLButtonElement) {
      row.addEventListener('click', (e) => {
        ignoreSecondPress(e);
        ctx.openHitPoints([token.id]);
      });
    }
    let noteVersion: string | null = null;
    function showNote(version: string | null): void {
      if (version === noteVersion) return;
      noteVersion = version;
      if (version === null || !token) {
        setText(noteLines, '');
        return;
      }
      void noteText({ kind: 'token', id: token.id }, version).then((text) => {
        if (noteVersion !== version) return;
        setText(noteLines, preview(text ?? ''));
        // Asked for again with the next view.
        if (text === null) noteVersion = null;
      });
    }
    return {
      element: h('li', {}, row, hint),
      update(entry) {
        const isNow = fight?.turnId === entry.id;
        const words = look.update(entry, isNow);
        row.toggleAttribute('data-now', isNow);
        if (token) {
          row.setAttribute('aria-label', words);
          row.setAttribute('aria-describedby', noteLines.id);
        }
        showNote(isNow ? entry.token?.note ?? null : null);
        setText(hint, isNow && fight ? tableHint(fight) : '');
      },
    };
  });

  // ---- Changing the order

  const changeList = h('ol', { class: 'pn-list fight-list' });
  const commits = new WeakMap<HTMLInputElement, () => Promise<void>>();
  const marked = (): HTMLInputElement[] => [...changeList.querySelectorAll<HTMLInputElement>('input[aria-invalid="true"]')];
  const changeRows = keyedList<FightEntry>(changeList, (made): Row<FightEntry> => {
    const { id } = made;
    let entry = made;
    const error = errorLine();
    const fail = (text: string): void => {
      setText(error, text);
      if (text === '') field.removeAttribute('aria-invalid');
      else field.setAttribute('aria-invalid', 'true');
    };
    const field = h('input', {
      type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 4, class: 'fight-number', 'aria-describedby': error.id,
      enterkeyhint: 'done',
    });
    const name = h('span', { class: 'pn-name' });
    const now = h('span', { class: 'fight-now' }, icon('now'), 'Now');
    const words = (score: number | null): string => (score === null ? '' : String(score));
    field.value = words(made.score);
    // On Enter, on leaving the field, and on Done while the field is marked.
    async function commit(): Promise<void> {
      const typed = field.value.trim();
      if (typed === words(entry.score)) {
        fail('');
        return;
      }
      const score = wholeNumber(typed, INFO_LIMITS.minScore, INFO_LIMITS.maxScore);
      if (score === null) {
        fail(BAD_SCORE);
        return;
      }
      fail('');
      if (await send({ name: 'fight.score', entryId: id, score }, fail)) {
        if (field.value.trim() === typed) field.value = String(score);
        announce(placeWords(id));
        scrollTo(id);
      }
    }
    field.addEventListener('change', () => void commit());
    field.addEventListener('input', () => fail(''));
    // A field stays marked when sending failed, and Enter on its unedited value brings no `change`.
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.repeat && field.hasAttribute('aria-invalid')) void commit();
    });
    commits.set(field, commit);

    const go = (from: HTMLElement, other: () => HTMLElement, before: () => string | null | undefined) => oneAtATime(async () => {
      const beforeId = before();
      if (beforeId === undefined || !ctx.live()) return;
      if (!(await send({ name: 'fight.move', entryId: id, beforeId }, fail))) return;
      announce(placeWords(id));
      if (document.activeElement === document.body || document.activeElement === from) (atEnd(from) ? other() : from).focus({ preventScroll: true });
      scrollTo(id);
    });
    const atEnd = (b: HTMLElement): boolean => b.getAttribute('aria-disabled') === 'true' && ctx.live();
    const up: HTMLButtonElement = pressButton('', { icon: 'up' });
    const down: HTMLButtonElement = pressButton('', { icon: 'down' });
    up.title = 'Up';
    down.title = 'Down';
    up.addEventListener('click', go(up, () => down, () => {
      const shown = fight ? inFight(fight) : [];
      return shown[shown.findIndex((e) => e.id === id) - 1]?.id;
    }));
    // After the next one that is shown, with those that are out left where they are.
    down.addEventListener('click', go(down, () => up, () => {
      const all = fight?.entries ?? [];
      const next = all.findIndex((e, i) => !e.out && i > all.findIndex((x) => x.id === id));
      return next < 0 ? undefined : all[next + 1]?.id ?? null;
    }));
    const out = pressButton('Take out', {}, oneAtATime(async () => void await takeOut(ctx, entry)));
    out.addEventListener('click', ignoreSecondPress);
    return {
      element: h('li', { class: 'fight-change' }, field, h('span', { class: 'fight-who' }, now, name),
        h('span', { class: 'fight-moves' }, up, down, out), error),
      update(next) {
        const shown = fight ? inFight(fight) : [];
        // What is being typed stays.
        if (field.value.trim() === words(entry.score)) field.value = words(next.score);
        // The score arrived although its answer was lost. Other errors stay while the score does not change.
        if (next.score !== entry.score && field.value.trim() === words(next.score)) fail('');
        entry = next;
        setText(name, next.name);
        now.hidden = fight?.turnId !== id;
        field.setAttribute('aria-label', `Initiative for ${next.name}`);
        up.setAttribute('aria-label', `Move ${next.name} up`);
        down.setAttribute('aria-label', `Move ${next.name} down`);
        out.setAttribute('aria-label', `Take out ${next.name}`);
        const live = ctx.live();
        setOff(up, !live || shown[0]?.id === id);
        setOff(down, !live || shown.at(-1)?.id === id);
        setOff(out, !live);
      },
    };
  });

  // ---- Out of the fight

  const outList = h('ul', { class: 'pn-list' });
  const outRows = keyedList<FightEntry>(outList, (made): Row<FightEntry> => {
    const look = face(false);
    const error = errorLine();
    const back = pressButton('Bring back', {}, oneAtATime(async () => {
      if (!ctx.live()) return;
      if (!(await send({ name: 'fight.out', entryId: made.id, out: false }, (text) => setText(error, text)))) return;
      announce(`${made.name} is back in the fight.`);
      focusRow(made.id);
    }));
    return {
      element: h('li', {}, h('div', { class: 'pn-row' }, ...look.parts, back), error),
      update(entry) {
        look.update(entry, false);
        back.setAttribute('aria-label', `Bring back ${entry.name}`);
        setOff(back, !ctx.live());
      },
    };
  });
  const outGroup = h('section', { class: 'fight-out' }, h('h3', {}, 'Out of the fight'), outList);
  const nobody = h('p', { class: 'pn-empty' }, 'Everyone is out of the fight.');
  const element = h('div', { class: 'fight-order' }, tieLines, nobody, list, changeList, outGroup);
  stopOffPresses(element);

  const rowOf = (id: string): HTMLElement | undefined => (changing ? changeRows : rows).row(id)?.element;
  const scrollTo = (id: string, block: ScrollLogicalPosition = 'nearest'): void => rowOf(id)?.scrollIntoView({ block });
  /** A line without a token has nothing to press in the list, so the next thing gets the focus. */
  function focusRow(id: string | null): void {
    const row = id === null ? undefined : rowOf(id);
    const target = row?.querySelector<HTMLElement>(changing ? '.fight-moves > :last-child' : 'button')
      ?? row?.closest('#fight')?.querySelector<HTMLElement>('.fight-main') ?? null;
    target?.focus();
  }
  onTakenOut((_, next) => {
    if (!isOnScreen(element)) return;
    const active = document.activeElement;
    // Another place that the DM went to meanwhile keeps the focus.
    const isLost = active === null || active === document.body || active.closest('#tabs, #fight') !== null;
    if (isLost && next) focusRow(next.id);
    else if (isLost) element.closest('#fight')?.querySelector<HTMLElement>('h2')?.focus();
  });

  return {
    element,
    update(next, isChanging) {
      fight = next;
      changing = isChanging;
      const shown = inFight(next);
      const tieWords = next.round === 0 && !isChanging ? ties(next) : [];
      if (tieLines.childElementCount !== tieWords.length || tieWords.some((words, i) => tieLines.children[i]?.textContent !== words)) {
        tieLines.replaceChildren(...tieWords.map((words) => h('p', {}, words)));
      }
      tieLines.hidden = tieWords.length === 0;
      list.hidden = isChanging || shown.length === 0;
      changeList.hidden = !isChanging || shown.length === 0;
      nobody.hidden = shown.length > 0;
      rows.update(shown);
      changeRows.update(isChanging ? shown : []);
      const out = next.entries.filter((e) => e.out);
      outRows.update(out);
      outGroup.hidden = out.length === 0;
    },
    showTurn() {
      if (fight?.turnId) scrollTo(fight.turnId, 'center');
    },
    async retryMarked() {
      await Promise.all(marked().map((field) => commits.get(field)?.()));
      return marked()[0] ?? null;
    },
  };
}
