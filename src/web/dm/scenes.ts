/** The scenes, in the Maps tab: the list of them, Start, and the way to add or edit one. */
import { LIMITS } from '../../shared/protocol.ts';
import type { DmScene, DmView } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, ask, focusNewMap, ignoreHeldEnter, setText } from './dom.ts';
import { showBlocked } from './handout-bar.ts';
import {
  createNote, errorLine, errorText, h, icon, ignoreSecondPress, isOnScreen, isWide, keyedList, LOCKED, oneAtATime, pressButton, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { createSceneForm, TOO_MANY_SCENES } from './scene-form.ts';
import { startWarnings, startWords, undoWords } from './scene-words.ts';
import { isOff, setOff, stopOffPresses } from './sound-parts.ts';

const NO_GRID = 'Grid not set';
const NO_MAP = 'Its map was deleted. Edit the scene to choose another.';
const TOO_LATE = 'This can no longer be undone.';
/** After a press, and after its answer, another one is taken for a double tap. */
const SECOND_PRESS_MS = 600;

const timeOf = (at: string): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** As in `Cave · 3 sounds · Handout`. */
function describe(scene: DmScene, mapName: string | undefined): string {
  const count = scene.sound ? scene.sound.ambienceIds.length + (scene.sound.musicId === null ? 0 : 1) : 0;
  const sounds = !scene.sound ? '' : count === 0 ? 'Quiet' : count === 1 ? '1 sound' : `${count} sounds`;
  return [mapName ?? '', sounds, scene.handoutId === null ? '' : 'Handout'].filter(Boolean).join(' · ');
}

/** `onList` says whether the list is the screen that shows, rather than one that leads back to it. */
export function createScenes(ctx: DmContext, onList: (isList: boolean) => void): {
  element: HTMLElement; shown(): void;
  /** The form has something in it that is not saved. */
  unsaved(): boolean;
} {
  const element = h('div', { class: 'sc', hidden: true });
  const note = createNote(element);
  const problem = errorLine();
  const quiet = (): void => {
    note.clear();
    setText(problem, '');
  };
  const scenesNow = (): readonly DmScene[] => ctx.view()?.scenes.list ?? [];

  /** The scene in the form. Null for a new one. */
  let editingId: string | null = null;

  // ---- Start and Undo, one at a time and never by a double tap

  let isBusy = false;
  let ignoreUntil = -Infinity;
  const isSettling = (): boolean => isBusy || performance.now() < ignoreUntil;
  async function guarded(run: () => Promise<void>): Promise<void> {
    if (isSettling() || !ctx.live()) return;
    isBusy = true;
    ignoreUntil = performance.now() + SECOND_PRESS_MS;
    try {
      await run();
    } finally {
      isBusy = false;
      ignoreUntil = performance.now() + SECOND_PRESS_MS;
    }
  }
  /** Table fit and the load test are named; the server only says that it is busy. */
  function failure(error: Parameters<typeof errorText>[0], special: Parameters<typeof errorText>[1] = {}): string {
    const view = ctx.view();
    const blocked = view ? showBlocked(view) : '';
    return errorText(error, { ...special, ...(blocked ? { busy: blocked } : {}) });
  }

  const start = (scene: DmScene, fail: (text: string) => void): Promise<void> => guarded(async () => {
    quiet();
    fail('');
    let result = await ctx.send({ name: 'scene.start', sceneId: scene.id, leaveFight: null });
    if (!result.ok && result.error === 'fight-running' && result.id !== undefined) {
      const view = ctx.view();
      const atTable = view?.maps.find(({ id }) => id === view.tableView.mapId)?.name ?? '';
      const question = `A fight is running on "${atTable}". Start "${scene.name}" anyway? The fight stays as it is.`;
      if (!(await ask(question, 'Not yet', 'Start'))) return;
      result = await ctx.send({ name: 'scene.start', sceneId: scene.id, leaveFight: result.id });
    }
    if (!result.ok) {
      fail(failure(result.error, { 'unknown-map': NO_MAP }));
      return;
    }
    const view = ctx.view();
    const { id: startId, start: report } = result;
    if (!view || !report || startId === undefined) return;
    if (!isWide()) {
      ctx.showTab('map');
      focusNewMap();
    }
    const missing = form.missingNames(scene);
    warnings = { startId, words: startWarnings(view, report, missing) };
    update();
    const say = (): void => ctx.message(startWords(view, scene.name, report, missing), [{
      text: 'Undo', label: `Undo the start of ${scene.name}`, icon: 'undo',
      // The message is gone after any press on it, so one that does not count brings it back.
      run: () => (isSettling() ? say() : void undo(startId, scene.name)),
      whyOff: () => (ctx.view()?.scenes.started?.id === startId ? undoBlocked() : ''),
    }]);
    say();
  });

  /** Why the last start cannot be undone just now, though it could be later. */
  function undoBlocked(): string {
    const view = ctx.view();
    if (!view) return '';
    return showBlocked(view) || (view.tableView.locked && view.scenes.started?.undoMovesTable ? LOCKED : '');
  }
  const undo = (startId: string, name: string): Promise<void> => guarded(async () => {
    quiet();
    const result = await ctx.send({ name: 'scene.undo', startId });
    if (isOnScreen(heading)) heading.focus();
    const view = ctx.view();
    ctx.message(result.ok ? view && result.undo ? undoWords(view, name, result.undo) : `The start of "${name}" was undone.` : failure(result.error, { stale: TOO_LATE }));
  });

  // ---- The list

  const heading = h('h2', { tabindex: -1 }, 'Scenes');
  const addButton = pressButton('Add scene', { icon: 'add', look: 'primary' }, () => {
    quiet();
    if (scenesNow().length >= LIMITS.scenes) {
      setText(problem, TOO_MANY_SCENES);
      return;
    }
    editingId = null;
    show('form');
    form.open(null);
  });
  const startedWords = h('p', { id: uid() });
  /** What was wrong with the last start from this device. The message with it goes after a while. */
  let warnings = { startId: '', words: '' };
  const startedWarnings = h('p', { class: 'pn-hint sc-warnings' });
  const undoButton = pressButton('Undo', { icon: 'undo' }, () => {
    const started = ctx.view()?.scenes.started;
    if (started) void undo(started.id, started.name);
  });
  ignoreHeldEnter(undoButton);
  const startedBox = h('div', { class: 'sc-started' }, startedWords, undoButton, startedWarnings);
  const unlockError = errorLine();
  const unlock = pressButton('Unlock table view', {}, oneAtATime(async () => {
    setText(unlockError, '');
    const result = await ctx.send({ name: 'table.lock', locked: false });
    if (!result.ok) {
      setText(unlockError, failure(result.error));
      return;
    }
    // The pressed button is gone.
    if (isOnScreen(heading)) heading.focus();
    announce('Table view unlocked.');
  }));
  const lockedWords = h('p', { id: uid() }, '');
  const lockedBox = h('div', { class: 'sc-locked' }, lockedWords, unlock, unlockError);
  const blocked = h('p', { class: 'pn-hint pn-locked', id: uid() });
  const empty = h('p', { class: 'pn-empty' }, 'No scenes yet. A scene is a map and its sound, ready to start with one tap.');
  const list = h('ul', { class: 'pn-list pn-maps' });
  const listScreen = h('div', {}, h('div', { class: 'pn-title' }, heading), addButton,
    h('p', { class: 'pn-hint' }, 'Players do not see scene names.'), problem, startedBox, lockedBox, blocked, empty, list);

  const placeWords = (id: string): string => {
    const all = scenesNow();
    const at = all.findIndex((scene) => scene.id === id);
    return at < 0 ? '' : `${all[at]?.name} is now ${at + 1} of ${all.length}.`;
  };

  function sceneRow(first: DmScene): Row<DmScene> {
    const { id } = first;
    let scene = first;
    const error = errorLine();
    const fail = (text: string): void => setText(error, text);
    const image = h('img', { alt: '', width: 88, height: 60, loading: 'lazy', draggable: 'false' });
    const thumb = h('span', { class: 'pn-thumb' }, image);
    const name = h('span', { class: 'pn-name' });
    const about = h('span', { class: 'pn-detail' });
    const why = h('span', { class: 'pn-detail', id: uid(), 'data-warn': true });
    const nowBadge = h('span', { class: 'pn-badge pn-at-table', id: uid() }, icon('now'), 'Now');

    const startButton = pressButton('Start', { icon: 'play', look: 'primary' }, () => void start(scene, fail));
    startButton.classList.add('sc-start');
    startButton.addEventListener('click', ignoreSecondPress);
    ignoreHeldEnter(startButton);
    const more = pressButton('More', { icon: 'more', look: 'quiet' }, () => {
      extra.hidden = !extra.hidden;
      more.setAttribute('aria-expanded', String(!extra.hidden));
    });

    const edit = pressButton('Edit', { icon: 'edit' }, () => {
      quiet();
      editingId = id;
      show('form');
      form.open(scene);
    });
    const openMap = pressButton('Open map', { icon: 'here' }, () => {
      if (scene.mapId === null) return;
      quiet();
      ctx.openMap(scene.mapId);
      if (!isWide()) ctx.showTab('map');
    });
    /** `before` is undefined when it is at the end already. */
    const go = (from: () => HTMLElement, other: () => HTMLElement, before: (at: number) => string | null | undefined) => oneAtATime(async () => {
      const beforeId = before(scenesNow().findIndex((x) => x.id === id));
      if (beforeId === undefined || !ctx.live()) return;
      fail('');
      const result = await ctx.send({ name: 'scene.move', sceneId: id, beforeId });
      if (!result.ok) {
        fail(failure(result.error));
        return;
      }
      announce(placeWords(id));
      if (document.activeElement === document.body || document.activeElement === from()) {
        (isOff(from()) && ctx.live() ? other() : from()).focus({ preventScroll: true });
      }
      element.querySelector(`#${extra.id}`)?.scrollIntoView({ block: 'nearest' });
    });
    const up: HTMLButtonElement = pressButton('Up', { icon: 'up' }, go(() => up, () => down, (at) => scenesNow()[at - 1]?.id));
    const down: HTMLButtonElement = pressButton('Down', { icon: 'down' }, go(() => down, () => up,
      (at) => (at + 1 < scenesNow().length ? scenesNow()[at + 2]?.id ?? null : undefined)));
    const remove = pressButton('Delete', { icon: 'remove', look: 'danger' }, oneAtATime(async () => {
      quiet();
      fail('');
      const gone = scene.name;
      if (!(await ask(`Delete the scene "${gone}"? Its map, tokens and sounds stay.`, 'Keep', 'Delete'))) return;
      const result = await ctx.send({ name: 'scene.delete', sceneId: id });
      if (!result.ok) {
        fail(failure(result.error));
        return;
      }
      heading.focus();
      note.say(`"${gone}" deleted.`);
    }));
    const extra = h('div', { class: 'pn-extra', id: uid(), hidden: true }, h('div', { class: 'pn-actions' }, edit, openMap, up, down, remove));
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', extra.id);

    return {
      element: h('li', { class: 'pn-map' },
        h('div', { class: 'pn-map-head' }, thumb,
          h('span', { class: 'pn-row-text' }, name, about, why, h('span', { class: 'pn-badges' }, nowBadge))),
        h('div', { class: 'pn-actions' }, startButton, more), error, extra),
      update(next) {
        scene = next;
        const view = ctx.view();
        if (!view) return;
        const live = ctx.live();
        const map = view.maps.find((m) => m.id === next.mapId);
        const isStarted = view.scenes.started?.sceneId === id;
        if (map && image.getAttribute('src') !== map.thumbUrl) image.src = map.thumbUrl;
        thumb.hidden = !map;
        setText(name, next.name);
        setText(about, describe(next, map?.name));
        const ownReason = !map ? NO_MAP : map.size === null ? NO_GRID : '';
        setText(why, ownReason);
        why.hidden = ownReason === '';
        nowBadge.hidden = !isStarted;
        const isLocked = view.tableView.locked && map?.id !== view.tableView.mapId;
        const reason = ownReason !== '' ? why : showBlocked(view) !== '' ? blocked : isLocked ? lockedWords : null;
        setOff(startButton, !live || reason !== null);
        const described = reason ?? (isStarted ? nowBadge : null);
        if (described) startButton.setAttribute('aria-describedby', described.id);
        else startButton.removeAttribute('aria-describedby');
        setOff(edit, !live);
        setOff(openMap, !live || !map);
        setOff(remove, !live);
        const all = view.scenes.list;
        setOff(up, !live || all[0]?.id === id);
        setOff(down, !live || all.at(-1)?.id === id);
        for (const [button, words] of [
          [startButton, 'Start'], [more, 'More'], [edit, 'Edit'], [openMap, 'Open map'], [remove, 'Delete'],
        ] as const) button.setAttribute('aria-label', `${words}: ${next.name}`);
        up.setAttribute('aria-label', `Move ${next.name} up`);
        down.setAttribute('aria-label', `Move ${next.name} down`);
      },
    };
  }
  const rows = keyedList<DmScene>(list, sceneRow);

  // ---- The form

  const form = createSceneForm(ctx, (words) => {
    const isHere = isOnScreen(element);
    show('list');
    const row = editingId === null ? null : rows.row(editingId)?.element.querySelector<HTMLElement>('[aria-expanded]');
    if (isHere) (row ?? (words === null ? addButton : heading)).focus();
    if (words !== null) note.say(words);
  });

  let screen: 'list' | 'form' = 'list';
  function show(next: typeof screen): void {
    if (next !== screen) element.parentElement?.scrollTo(0, 0);
    screen = next;
    listScreen.hidden = next !== 'list';
    form.element.hidden = next !== 'form';
    onList(next === 'list');
    update();
  }

  function updateNotices(view: DmView): void {
    const { started } = view.scenes;
    const isUndoFocused = document.activeElement === undoButton;
    startedBox.hidden = !started;
    if (started) setText(startedWords, `Started "${started.name}" at ${timeOf(started.at)}.`);
    setText(startedWarnings, started?.id === warnings.startId ? warnings.words : '');
    undoButton.hidden = started?.canUndo !== true;
    const isMoveLocked = view.tableView.locked && started?.undoMovesTable === true;
    setOff(undoButton, !ctx.live() || undoBlocked() !== '');
    undoButton.setAttribute('aria-describedby', [startedWords, ...(showBlocked(view) ? [blocked] : isMoveLocked ? [lockedWords] : [])].map(({ id }) => id).join(' '));
    setText(lockedWords, `Start is off for scenes on other maps${isMoveLocked && started.canUndo ? ', and so is Undo' : ''}. ${LOCKED}`);
    if (isUndoFocused && (startedBox.hidden || undoButton.hidden) && isOnScreen(heading)) heading.focus();
    setText(blocked, showBlocked(view));
    lockedBox.hidden = !view.tableView.locked || view.scenes.list.length === 0;
    setOff(unlock, !ctx.live());
    if (!view.tableView.locked) setText(unlockError, '');
  }

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    const all = view.scenes.list;
    updateNotices(view);
    setOff(addButton, !ctx.live());
    if (all.length < LIMITS.scenes && problem.textContent === TOO_MANY_SCENES) setText(problem, '');
    empty.hidden = all.length > 0;
    list.hidden = all.length === 0;
    rows.update(all);
    if (all.length > 0 && isOnScreen(element)) form.loadSounds();
    form.update();
  }

  element.append(note.element, listScreen, form.element);
  stopOffPresses(element);
  ctx.onChange(update);
  return { element, shown: update, unsaved: form.unsaved };
}
