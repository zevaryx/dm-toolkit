/** The handouts, in the Maps tab: the list of them, and the way to add one or open one. */
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { HandoutInfo } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { setText } from './dom.ts';
import { MISSING, showBlocked, showOrHide } from './handout-bar.ts';
import { createAddHandout, createHandoutPage, TOO_MANY_HANDOUTS } from './handout-edit.ts';
import { GIVE_UP_MS } from './notes.ts';
import {
  createNote, errorLine, h, icon, isOnScreen, keyedList, oneAtATime, pressButton, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

export interface HandoutStore {
  /** Null until the first answer. */
  all(): readonly HandoutInfo[] | null;
  get(id: string): HandoutInfo | undefined;
  failed(): boolean;
  /** The list is the one of the view, so what is not in it was deleted. */
  isCurrent(): boolean;
  /** Fetches the list if it has changed, or in any case with `again`. */
  load(again?: boolean): void;
}

/** Our own server answers, so only the envelope is checked, as for views. */
function readList(body: unknown): { list: string; handouts: HandoutInfo[] } | null {
  if (typeof body !== 'object' || body === null || !('list' in body) || !('handouts' in body)) return null;
  const { list, handouts } = body;
  return typeof list === 'string' && Array.isArray(handouts) ? { list, handouts } : null;
}

export function createHandoutStore(ctx: DmContext, onChange: () => void): HandoutStore {
  let handouts: HandoutInfo[] | null = null;
  /** The version that came. */
  let received: string | undefined;
  /** The view's version when the list was asked for. */
  let asked: string | undefined;
  let loading = false;
  let hasFailed = false;
  let wanted = false;

  async function fetchList(): Promise<void> {
    loading = true;
    hasFailed = false;
    wanted = false;
    asked = ctx.view()?.handouts.list;
    try {
      const response = await fetch('/api/handouts', { signal: AbortSignal.timeout(GIVE_UP_MS) });
      const answer = response.ok ? readList(await response.json()) : null;
      if (!answer) throw new Error('No list');
      handouts = answer.handouts;
      received = answer.list;
    } catch {
      // Shown with a button to try again. A new version is tried by itself.
      hasFailed = true;
      received = undefined;
    }
    loading = false;
    onChange();
  }
  return {
    all: () => handouts,
    get: (id) => handouts?.find((x) => x.id === id),
    failed: () => hasFailed,
    isCurrent: () => received !== undefined && received === ctx.view()?.handouts.list,
    load(again = false) {
      wanted ||= again;
      if (loading || !ctx.live() || document.visibilityState === 'hidden') return;
      const now = ctx.view()?.handouts.list;
      if (wanted || (now !== asked && now !== received)) void fetchList();
    },
  };
}

/** `onList` says whether the list is the screen that shows, rather than one that leads back to it. */
export function createHandouts(
  ctx: DmContext, onList?: (isList: boolean) => void,
): {
  element: HTMLElement; shown(): void;
  /** The DM has signed out: nothing that was typed stays here. */
  forget(): void;
  unsaved(): boolean;
} {
  const element = h('div', { class: 'ho' });
  const store = createHandoutStore(ctx, () => update());
  const note = createNote(element);
  let screen: 'list' | 'add' | 'page' = 'list';

  const heading = h('h2', { tabindex: -1 }, 'Handouts');
  const addButton = pressButton('Add handout', { icon: 'add', look: 'primary' }, () => {
    note.clear();
    setText(problem, '');
    show('add');
    add.open();
  });
  const problem = errorLine();
  const blocked = h('p', { class: 'pn-hint pn-locked', id: uid() });
  const loading = h('p', { class: 'pn-empty' }, 'Loading handouts…');
  const failed = h('div', { class: 'pn-empty' }, h('p', {}, 'The handouts did not load.'),
    pressButton('Try again', { icon: 'again' }, () => {
      store.load(true);
      update();
    }));
  const empty = h('p', { class: 'pn-empty' }, 'No handouts yet. Add a picture or a text to show at the table.');
  const list = h('ul', { class: 'pn-list pn-maps' });
  const listScreen = h('div', {}, h('div', { class: 'pn-title' }, heading), addButton,
    h('p', { class: 'pn-hint' }, 'Players do not see handout names.'), blocked, problem, failed, loading, empty, list);

  function toList(): void {
    show('list');
  }
  const add = createAddHandout(ctx, {
    isFull: () => (store.all()?.length ?? 0) >= INFO_LIMITS.handouts,
    back() {
      toList();
      addButton.focus();
    },
    added(id, name) {
      store.load(true);
      // Only if the DM is still here.
      if (screen === 'add' && isOnScreen(element)) {
        openPage(id);
        page.focus();
        note.say('Added. Players have not seen it.');
      } else {
        if (screen === 'add') toList();
        note.say(`"${name}" was added. Players have not seen it.`);
      }
    },
  });
  const page = createHandoutPage(ctx, store, {
    back(id) {
      toList();
      (rows.row(id)?.element.querySelector('button') ?? heading).focus();
    },
    deleted(name) {
      toList();
      heading.focus();
      note.say(`"${name}" deleted.`);
    },
  });

  function openPage(id: string): void {
    note.clear();
    setText(problem, '');
    show('page');
    page.open(id);
    store.load();
  }

  function handoutRow(first: HandoutInfo): Row<HandoutInfo> {
    const { id } = first;
    let handout = first;
    const image = h('img', { alt: '', width: 88, height: 60, loading: 'lazy', draggable: 'false' });
    const textIcon = icon('text');
    const name = h('span', { class: 'pn-name' });
    const missing = h('span', { class: 'pn-detail', id: uid(), 'data-warn': true }, MISSING);
    const atTable = h('span', { class: 'pn-badge pn-at-table', id: uid() }, icon('screen'), 'At the table');
    const openButton = pressButton('Open', {}, () => {
      openPage(id);
      page.focus();
    });
    const toggle = pressButton('Show at table', {}, oneAtATime(async () => {
      note.clear();
      setText(problem, '');
      setText(problem, await showOrHide(ctx, id, ctx.view()?.handouts.up?.id === id));
    }));
    const element = h('li', { class: 'pn-map' },
      h('div', { class: 'pn-map-head' }, h('span', { class: 'pn-thumb ho-thumb' }, image, textIcon),
        h('span', { class: 'pn-row-text' }, name, missing, h('span', { class: 'pn-badges' }, atTable))),
      h('div', { class: 'pn-actions' }, openButton, toggle));
    return {
      element,
      update(next) {
        handout = next;
        const view = ctx.view();
        if (!view) return;
        const up = view.handouts.up?.id === id;
        const isMissing = handout.picture?.missing === true;
        const address = handout.picture && !isMissing ? handout.picture.thumbUrl : null;
        if (address !== null && image.getAttribute('src') !== address) image.src = address;
        image.toggleAttribute('hidden', address === null);
        textIcon.toggleAttribute('hidden', address !== null);
        setText(name, handout.name);
        missing.hidden = !isMissing;
        atTable.hidden = !up;
        setText(toggle.lastElementChild ?? toggle, up ? 'Take down' : 'Show at table');
        const why = up ? '' : showBlocked(view);
        toggle.disabled = !ctx.live() || why !== '' || (!up && isMissing);
        const reason = why !== '' ? blocked : !up && isMissing ? missing : null;
        if (reason) toggle.setAttribute('aria-describedby', reason.id);
        else toggle.removeAttribute('aria-describedby');
        openButton.setAttribute('aria-label', `Open ${handout.name}`);
        toggle.setAttribute('aria-label', `${up ? 'Take down' : 'Show at table'}: ${handout.name}`);
      },
    };
  }
  const rows = keyedList<HandoutInfo>(list, handoutRow);

  function show(next: typeof screen): void {
    if (next !== screen) element.parentElement?.scrollTo(0, 0);
    screen = next;
    listScreen.hidden = next !== 'list';
    add.element.hidden = next !== 'add';
    page.element.hidden = next !== 'page';
    onList?.(next === 'list');
    update();
  }

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    if (isOnScreen(element)) store.load();
    const all = store.all();
    setText(blocked, showBlocked(view));
    addButton.disabled = !ctx.live();
    rows.update(all ?? []);
    list.hidden = (all?.length ?? 0) === 0;
    failed.hidden = !store.failed();
    loading.hidden = all !== null || store.failed();
    empty.hidden = all === null || all.length > 0;
    if ((all?.length ?? 0) < INFO_LIMITS.handouts && problem.textContent === TOO_MANY_HANDOUTS) setText(problem, '');
    add.update();
    page.update();
  }

  element.append(note.element, listScreen, add.element, page.element);
  add.element.hidden = true;
  page.element.hidden = true;
  // Also when another tab or a new width brings it into sight.
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) update();
  }).observe(element);
  ctx.onChange(update);
  return { element, shown: update, forget: page.forget, unsaved: () => add.unsaved() || page.unsaved() };
}
