/** The rules in the small screen: finding, reading, and the stat block of a token. */
import type { Condition, DmToken, DmView, Edition, RulesRef } from '../../shared/protocol.ts';
import { LIMITS } from '../../shared/protocol.ts';
import { nameWithoutNumber, RULES_CREDITS, searchRules } from '../../shared/rules.ts';
import type { RulesEntry, RulesIndex, RulesKind } from '../../shared/rules.ts';
import type { DmContext } from './context.ts';
import { el, setText } from './dom.ts';
import { creature, hpWords } from './hp-change.ts';
import {
  conditionName, errorLine, errorText, h, icon, ignoreSecondPress, isWide, nameList, oneAtATime, pressButton, TOKEN_DELETED, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { knownIndex, lastOpened, loadEntry, loadIndex, rememberOpened } from './rules-data.ts';
import type { Loaded } from './rules-data.ts';
import { drawEntry } from './rules-entry.ts';
import { openSheet, wayBack } from './sheet.ts';
import type { Sheet, WayBack } from './sheet.ts';
import { FULL_MAP, infoRow } from './token-fields.ts';

export interface RulesSheet {
  /** Null: the list. */
  open(ref: RulesRef | null): void;
  openStatBlock(tokenId: string): void;
}

const PAGE_ROWS = 50;
/** After the last key, before a screen reader hears how many were found. */
const PAUSE_MS = 700;
const RETRY_MS = 2000;
/** After a new screen, before its result is said. */
const SAY_AFTER_MS = 100;
const OFFLINE = 'Not connected. Trying again.';
const KINDS: readonly { kind: RulesKind | null; text: string }[] = [
  { kind: null, text: 'Everything' }, { kind: 'monster', text: 'Monsters' }, { kind: 'spell', text: 'Spells' },
  { kind: 'condition', text: 'Conditions' }, { kind: 'item', text: 'Items' },
];

/** What was opened, from the first screen to the one that is shown. Each keeps its element, and so what was typed. */
interface Screen {
  /** The heading, and the back button of the next screen. */
  name: string;
  element: HTMLElement;
  /** After each new view, and when the screen comes back. */
  update(): void;
  scroll: number;
  /** What had the focus when the next screen came. */
  focus: HTMLElement | null;
}
const isHere = (view: DmView | null, id: string): boolean => view?.open.tokens.some((t) => t.id === id) ?? false;
const editionNow = (ctx: DmContext): Edition => ctx.view()?.campaign.edition ?? '2024';
/** In the campaign's edition, whatever the edition of a monster is. */
export const conditionRef = (ctx: DmContext, condition: Condition): RulesRef => ({ edition: editionNow(ctx), id: `c-${condition}` });

/** `Goblin 1, 2 and 3`. */
function sameNames(view: DmView | null, tokenId: string): string {
  const monsters = view?.open.tokens.filter((t) => t.kind === 'monster') ?? [];
  const name = nameWithoutNumber(monsters.find((t) => t.id === tokenId)?.name ?? '');
  const names = monsters.map((t) => t.name).filter((one) => nameWithoutNumber(one) === name);
  return nameList(names.map((one, i) => (i === 0 ? one : one.slice(name.length).trim() || one)));
}

/** A button for each condition, which opens its text. Shared by all screens that show a creature. */
export function conditionButtons(
  open: (condition: Condition) => void,
): { element: HTMLElement; update(conditions: readonly Condition[]): void } {
  const element = h('div', { class: 'rules-conditions' });
  let shown = '';
  return {
    element,
    update(conditions) {
      element.hidden = conditions.length === 0;
      if (shown === conditions.join()) return;
      shown = conditions.join();
      element.replaceChildren(...conditions.map((condition) => {
        const b = pressButton(conditionName(condition), {}, () => open(condition));
        b.setAttribute('aria-label', `Read about ${conditionName(condition)}`);
        b.addEventListener('click', ignoreSecondPress);
        return b;
      }));
    },
  };
}

/** For the form that adds a monster: the list, with only monsters in it. */
export let openMonsterList = (): void => undefined;

export function createRules(ctx: DmContext): RulesSheet {
  const content = h('div', { class: 'rules' });
  let sheet: Sheet | null = null;
  let stack: Screen[] = [];
  /** The screen that led here, such as Hit points. */
  let from: WayBack | null = null;
  let mapId = '';
  /** What Add to map left behind, for Cancel in the form. */
  let left: { ref: RulesRef; stack: Screen[] } | null = null;

  const top = (): Screen | undefined => stack.at(-1);
  const isOpen = (screen: Screen): boolean => sheet !== null && stack.includes(screen);
  const scroller = (): HTMLElement | null => content.parentElement;

  function draw(screen: Screen): void {
    sheet?.setTitle(screen.name);
    content.replaceChildren(screen.element);
    screen.update();
  }
  function leaveTop(): void {
    const now = top();
    const active = document.activeElement;
    if (!now) return;
    now.scroll = scroller()?.scrollTop ?? 0;
    now.focus = active instanceof HTMLElement && content.contains(active) ? active : null;
  }
  function push(screen: Screen): void {
    leaveTop();
    stack.push(screen);
    draw(screen);
    scroller()?.scrollTo(0, 0);
    el('sheet-title').focus({ preventScroll: true });
  }
  function showTop(): void {
    const now = top();
    if (!now) return;
    draw(now);
    scroller()?.scrollTo(0, now.scroll);
    const focus = now.focus?.isConnected ? now.focus : el('sheet-title');
    focus.focus({ preventScroll: true });
  }
  function back(): void {
    stack.pop();
    if (stack.length > 0) showTop();
    else if (from) from.open();
    else sheet?.close();
  }
  function begin(screens: Screen[], comesFrom: WayBack | null): void {
    const [first] = screens;
    if (!first) return;
    const mine: Sheet = openSheet({
      title: first.name, content,
      onClose() {
        if (sheet !== mine) return;
        sheet = null;
        stack = [];
      },
    });
    sheet = mine;
    from = comesFrom;
    mapId = ctx.view()?.open.id ?? '';
    stack = screens;
    showTop();
  }
  const rename = (screen: Screen, name: string): void => {
    screen.name = name;
    if (top() === screen) sheet?.setTitle(name);
  };

  /** Named after what is below in the stack, or after the screen that led here. */
  function backButton(before: string | undefined): HTMLElement | null {
    const b = before === undefined ? null : pressButton(before, { icon: 'back', look: 'quiet' }, back);
    b?.addEventListener('click', ignoreSecondPress);
    return b && h('div', { class: 'rules-back' }, b);
  }

  /** Loads, tries again by itself while there is no connection, and says what is wrong. */
  function loadInto<T>(
    place: HTMLElement, ask: () => Promise<Loaded<T>>, isWanted: () => boolean, show: (value: T) => void,
  ): void {
    const wait = h('p', { class: 'pn-hint', role: 'status' }, '');
    const run = async (): Promise<void> => {
      if (!isWanted()) return;
      const answer = await ask();
      if (!isWanted()) return;
      if (answer.ok) return show(answer.value);
      if (answer.why === 'offline') {
        setText(wait, OFFLINE);
        if (!wait.isConnected) place.replaceChildren(wait);
        window.setTimeout(() => void run(), RETRY_MS);
        return;
      }
      const again = pressButton('Try again', {}, () => loadInto(place, ask, isWanted, show));
      place.replaceChildren(h('p', { class: 'pn-error', role: 'alert' },
        answer.why === 'unknown' ? errorText('unknown-rules') : 'The rules did not load.'),
      ...(answer.why === 'unknown' ? [] : [again]));
    };
    setText(wait, 'Loading rules…');
    place.replaceChildren(wait);
    void run();
  }

  // ---- The list

  /** `forToken`: a stat block is chosen for it. */
  function listScreen(kind: RulesKind | null, forToken: string | null, before?: string): Screen {
    let edition = editionNow(ctx);
    let index: RulesIndex | null = null;
    let most = PAGE_ROWS;
    let pause = 0;
    const field = h('input', { id: uid(), type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
    const clear = pressButton('Clear', {}, () => {
      field.value = '';
      typed();
      field.focus();
    });
    const show = h('select', { id: uid() }, ...KINDS.map(({ text }) => h('option', {}, text)));
    show.selectedIndex = KINDS.findIndex((one) => one.kind === kind);
    const found = h('p', { class: 'sr', role: 'status' });
    const list = h('div', { class: 'rules-list' });
    const foot = h('p', { class: 'pn-hint' });
    const about = pressButton('About these rules', { look: 'quiet' }, () => push(aboutScreen(screen.name)));
    const chosen = (): RulesKind | null => KINDS[show.selectedIndex]?.kind ?? null;

    function row([id, name, , line]: RulesIndex['rows'][number]): HTMLElement {
      const b = h('button', { type: 'button', class: 'pn-row', 'aria-label': `${name}, ${line.toLowerCase().replaceAll(' · ', ', ')}` },
        h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-name' }, name), h('span', { class: 'pn-detail' }, line)), icon('next'));
      b.addEventListener('click', ignoreSecondPress);
      b.addEventListener('click', () => push(entryScreen({ edition, id }, name, forToken, screen.name)));
      return h('li', {}, b);
    }
    const rowList = (rows: RulesIndex['rows']): HTMLElement => h('ul', { class: 'pn-list' }, ...rows.map(row));

    /** Returns what a screen reader hears. */
    function render(): string {
      if (!index) return '';
      const words = field.value.trim();
      const only = chosen();
      if (words === '' && only === null) {
        const { rows: all } = index;
        const rows = lastOpened(edition).map((id) => all.find((one) => one[0] === id)).filter((one) => one !== undefined);
        list.replaceChildren(...(rows.length > 0 ? [h('h3', {}, 'Last opened'), rowList(rows)]
          : [h('p', { class: 'pn-empty' }, 'Type a name, or choose what to show.')]));
        return '';
      }
      const rows = searchRules(index.rows, words, only);
      if (rows.length === 0) {
        const none = `Nothing called "${words}" in the ${edition} rules. The app has only the free rules, not everything from the books.`;
        const everything = pressButton('Search everything', {}, () => {
          show.selectedIndex = 0;
          typed();
          field.focus();
        });
        list.replaceChildren(h('p', { class: 'pn-empty' }, none), ...(only === null ? [] : [everything]));
        return none;
      }
      const more = pressButton(`Show ${PAGE_ROWS} more`, {}, () => {
        const next = most;
        most += PAGE_ROWS;
        render();
        list.querySelectorAll('button')[next]?.focus();
      });
      list.replaceChildren(rowList(rows.slice(0, most)), ...(rows.length > most ? [more] : []));
      return `${rows.length} found.`;
    }
    function typed(): void {
      most = PAGE_ROWS;
      const words = render();
      window.clearTimeout(pause);
      pause = window.setTimeout(() => setText(found, words), PAUSE_MS);
    }
    field.addEventListener('input', typed);
    // The list is there already. On a phone this closes the keyboard, which covers it.
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !isWide()) field.blur();
    });
    show.addEventListener('change', typed);

    function start(): void {
      index = null;
      setText(foot, `${edition} rules. Change this in Setup.`);
      const wanted = edition;
      loadInto(list, () => loadIndex(wanted), () => isOpen(screen) && edition === wanted, (value) => {
        index = value;
        render();
      });
    }
    let isStarted = false;
    const screen: Screen = {
      name: 'Rules', scroll: 0, focus: null,
      element: h('div', { class: 'rules-find' }, backButton(before),
        h('div', { class: 'pn-field' }, h('label', { for: field.id }, 'Find by name'), h('div', { class: 'rules-search' }, field, clear)),
        h('div', { class: 'pn-field' }, h('label', { for: show.id }, 'Show'), show),
        found, list, foot, about),
      update() {
        if (forToken !== null) {
          const one = creature(ctx.view(), forToken);
          if (!one) return gone();
          rename(screen, `Stat block for ${one.name}`);
        }
        if (isStarted && edition === editionNow(ctx)) {
          // Last opened may have grown meanwhile. While a row is being used, nothing moves.
          if (index && field.value.trim() === '' && chosen() === null && !list.contains(document.activeElement)) render();
          return;
        }
        isStarted = true;
        edition = editionNow(ctx);
        start();
      },
    };
    // From the book. When something is to be chosen, the heading says so first.
    if (kind === null) screen.focus = field;
    return screen;
  }

  // ---- An entry

  /** Under a monster: a button that stays in view, with what it does or why it is off. */
  function addBar(ref: RulesRef): { element: HTMLElement; update(): void } {
    const hint = h('p', { class: 'pn-hint', id: uid() });
    const add = pressButton('Add to map', { icon: 'add', look: 'primary' }, () => {
      leaveTop();
      const kept = stack;
      ctx.addMonster(ref);
      left = { ref, stack: kept };
    });
    add.addEventListener('click', ignoreSecondPress); // the tabs are under the finger then
    add.setAttribute('aria-describedby', hint.id);
    return {
      element: h('div', { class: 'rules-bar' }, hint, add),
      update() {
        const view = ctx.view();
        const map = view?.maps.find((m) => m.id === view.open.id);
        const why = !view?.open.play ? errorText('no-grid') : view.open.tokens.length >= LIMITS.tokensOnMap ? FULL_MAP : '';
        add.disabled = !ctx.live() || why !== '';
        setText(hint, why || (map ? `Goes on "${map.name}".` : ''));
      },
    };
  }

  function useBar(ref: RulesRef, tokenId: string): { element: HTMLElement; update(): void } {
    const error = errorLine();
    const use = pressButton('Use this', { icon: 'save', look: 'primary' }, oneAtATime(async () => {
      setText(error, '');
      const mine = sheet;
      const result = await ctx.send({ name: 'token.rules', tokenId, rules: ref });
      if (!result.ok) return setText(error, errorText(result.error));
      const names = sameNames(ctx.view(), tokenId);
      const words = `${names} ${(result.count ?? 1) > 1 ? 'have' : 'has'} this stat block now. Hit points did not change.`;
      if (sheet !== mine || mine === null) return ctx.message(words);
      stack = [];
      push(tokenScreen(tokenId, words));
    }));
    return {
      element: h('div', { class: 'rules-bar' }, error, use),
      update() {
        use.disabled = !ctx.live();
      },
    };
  }

  /** `forToken`: the token a stat block is chosen for. */
  function entryScreen(ref: RulesRef, name: string, forToken: string | null, before?: string): Screen {
    const place = h('div', { class: 'rules-text' });
    let bar: { element: HTMLElement; update(): void } | null = null;
    let isStarted = false;
    const element = h('div', { class: 'rules-entry' }, backButton(before),
      ref.edition === editionNow(ctx) ? null : h('p', { class: 'pn-hint' }, `${ref.edition} rules.`), place);
    const show = (entry: RulesEntry): void => {
      rememberOpened(ref);
      rename(screen, entry.name);
      place.replaceChildren(...drawEntry(entry, (id) => openLink({ ...ref, id }, forToken)));
      if (!entry.monster) return;
      bar = forToken === null ? addBar(ref) : useBar(ref, forToken);
      element.append(bar.element);
      bar.update();
    };
    const screen: Screen = {
      name, element, scroll: 0, focus: null,
      update() {
        bar?.update();
        if (isStarted) return;
        isStarted = true;
        loadInto(place, () => loadEntry(ref), () => isOpen(screen), show);
      },
    };
    return screen;
  }
  const nameOf = (ref: RulesRef): string => knownIndex(ref.edition)?.rows.find((row) => row[0] === ref.id)?.[1] ?? 'Rules';
  const openLink = (ref: RulesRef, forToken: string | null): void =>
    push(entryScreen(ref, nameOf(ref), forToken, top()?.name));

  // ---- The stat block of a token

  function gone(): void {
    sheet?.close();
    if (ctx.view()?.open.id === mapId) ctx.message(TOKEN_DELETED);
  }

  /** `result`: what was just done. */
  function tokenScreen(tokenId: string, result: string): Screen {
    const place = h('div', { class: 'rules-text' });
    const points = h('p');
    const conditions = conditionButtons((condition) => openLink(conditionRef(ctx, condition), null));
    const note = infoRow('Note', () => ctx.openNote({ kind: 'token', id: tokenId }));
    const other = h('p', { class: 'pn-hint' });
    const change = pressButton('Change stat block', { icon: 'edit' }, () => push(listScreen('monster', tokenId, screen.name)));
    let drawn = '';
    // Screen readers read what comes into it, not what is in it from the start.
    const said = h('div', { role: 'status' });
    if (result !== '') window.setTimeout(() => said.replaceChildren(h('p', { class: 'pn-note' }, result)), SAY_AFTER_MS);
    const screen: Screen = {
      name: 'Stat block', scroll: 0, focus: null,
      element: h('div', { class: 'rules-entry' }, backButton(from?.name),
        said,
        // From Hit points the way back does this, and keeps the number typed there.
        h('div', { class: 'rules-token' }, points,
          from ? null : pressButton('Hit points', {}, () => ctx.openHitPoints([tokenId]))),
        conditions.element, h('div', { class: 'rules-note' }, note.element), other, place, change),
      update() {
        const view = ctx.view();
        const one = creature(view, tokenId);
        if (!one) return gone();
        setText(points, one.hp ? `${one.name} has ${hpWords(one.hp)} hit points.` : `${one.name} has no hit points yet.`);
        conditions.update(one.conditions);
        setText(note.value, one.note === null ? 'No note' : 'Has a note');
        const { rules } = one;
        setText(other, rules && rules.edition !== editionNow(ctx)
          ? `${rules.edition} rules. This monster was added with them.` : '');
        // The server changes monsters of the open map only.
        change.hidden = !isHere(view, tokenId);
        change.disabled = !ctx.live();
        const key = rules ? `${rules.edition}/${rules.id}` : '';
        if (!rules || key === drawn) return;
        drawn = key;
        loadInto(place, () => loadEntry(rules), () => isOpen(screen) && drawn === key, (entry) => {
          rename(screen, entry.name);
          place.replaceChildren(...drawEntry(entry, (id) => openLink({ ...rules, id }, null)));
        });
      },
    };
    return screen;
  }

  // ---- About these rules

  function creditText({ text, links }: (typeof RULES_CREDITS)[number]): HTMLElement {
    const parts: (Node | string)[] = [];
    let rest = text;
    for (const link of links) {
      const at = rest.indexOf(link);
      if (at < 0) continue;
      parts.push(rest.slice(0, at), h('a', { href: link, target: '_blank', rel: 'noreferrer' }, link));
      rest = rest.slice(at + link.length);
    }
    return h('p', {}, ...parts, rest);
  }
  const aboutScreen = (before: string): Screen => ({
    name: 'About these rules', scroll: 0, focus: null, update: () => undefined,
    element: h('div', { class: 'rules-entry rules-text' }, backButton(before), ...RULES_CREDITS.map(creditText),
      h('p', {}, 'The app shows the text in its own layout.')),
  });

  ctx.onChange(() => top()?.update());
  openMonsterList = () => begin([listScreen('monster', null)], null);

  return {
    open(ref) {
      const kept = left;
      left = null;
      if (!ref) begin([listScreen(null, null)], null);
      else if (kept && kept.ref.edition === ref.edition && kept.ref.id === ref.id) begin(kept.stack, from);
      else {
        const comesFrom = wayBack();
        begin([entryScreen(ref, nameOf(ref), null, comesFrom?.name)], comesFrom);
      }
    },
    openStatBlock(tokenId) {
      const view = ctx.view();
      const one = creature(view, tokenId);
      if (one?.kind !== 'monster' || (!one.rules && !isHere(view, tokenId))) return;
      const comesFrom = wayBack();
      from = comesFrom;
      begin([one.rules ? tokenScreen(tokenId, '') : listScreen('monster', tokenId, comesFrom?.name)], comesFrom);
    },
  };
}

/** In a monster's details. */
export function statBlockRow(ctx: DmContext): Row<DmToken> {
  let token: DmToken | null = null;
  const { element, value } = infoRow('Stat block', () => {
    if (token) ctx.openStatBlock(token.id);
  });
  const show = (): void => {
    const rules = token?.rules ?? null;
    const name = rules && knownIndex(rules.edition)?.rows.find((row) => row[0] === rules.id)?.[1];
    setText(value, rules ? name ?? `From the ${rules.edition} rules` : 'None');
  };
  return {
    element,
    update(now) {
      token = now;
      element.hidden = now.kind !== 'monster';
      show();
      if (now.rules && !knownIndex(now.rules.edition)) void loadIndex(now.rules.edition).then(show);
    },
  };
}
