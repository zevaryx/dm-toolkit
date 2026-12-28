/** The Maps tab: the list of maps, adding one, and the way into the grid steps. */
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { MapSummary } from '../../shared/protocol.ts';
import { STARTER_MAPS } from '../../shared/starters.ts';
import type { DmContext } from './context.ts';
import { announce, ask, setText } from './dom.ts';
import { createGridSteps } from './grid-steps.ts';
import { createHandouts } from './handouts.ts';
import {
  choice, createNote, errorLine, errorText, h, icon, isOnScreen, isWide, keyedList, LOCKED, oneAtATime,
  onWidth, pressButton, screenTitle, textField, tidy, uid,
} from './panel-ui.ts';
import type { IconName, Row } from './panel-ui.ts';
import { scenesOnMap } from './scene-words.ts';
import { createScenes } from './scenes.ts';
import { showAtTable } from './table-tool.ts';
import { checkFile, nameFromFile, NO_NAME, startUpload, TOO_MANY_MAPS } from './upload.ts';
import type { Upload } from './upload.ts';

const NO_GRID = 'Grid not set';
const AT_TABLE = 'Show another map at the table first.';
const PREPARING = 'Preparing the map…';
const STARTER_ICONS: Partial<Record<string, IconName>> = { 'forest-road': 'road', cave: 'cave', temple: 'temple' };

type What = 'scenes' | 'maps' | 'handouts';
const WHATS: readonly { value: What; text: string }[] = [
  { value: 'scenes', text: 'Scenes' }, { value: 'maps', text: 'Maps' }, { value: 'handouts', text: 'Handouts' },
];
const WHAT_KEY = 'dm.maps-tab';

/** Which of them this device showed last. Null if none is known. */
function remembered(): What | null {
  try {
    const kept = localStorage.getItem(WHAT_KEY);
    return WHATS.find(({ value }) => value === kept)?.value ?? null;
  } catch {
    return null;
  }
}
function remember(value: What): void {
  try {
    localStorage.setItem(WHAT_KEY, value);
  } catch {
    // Not kept, which only means that the choice starts anew next time.
  }
}

const squares = ({ cols, rows }: { cols: number; rows: number }): string => `${cols} x ${rows} squares`;

export function createMapsPanel(host: HTMLElement, gridHost: HTMLElement, ctx: DmContext): {
  /** The DM has signed out: nothing that was typed for a handout stays here. */
  forget(): void;
  /** A handout, or what was typed for one, is not saved. */
  unsaved(): boolean;
  /** The form for a scene has something in it that is not saved. */
  unsavedScene(): boolean;
} {
  const note = createNote(host);
  const problem = errorLine();
  const say = (text: string): void => {
    setText(problem, '');
    note.say(text);
  };
  const fail = (text: string): void => {
    note.clear();
    setText(problem, text);
  };
  const quiet = (): void => {
    note.clear();
    setText(problem, '');
  };

  const grid = createGridSteps(gridHost, ctx, (text) => {
    ctx.showTab('maps');
    showWhat('maps');
    show('list');
    title.focus();
    if (text) say(text);
  });

  async function toTable(mapId: string): Promise<void> {
    quiet();
    const answer = await showAtTable(ctx, mapId);
    if (!answer) return;
    if (!answer.ok) {
      fail(answer.text);
      return;
    }
    // The pressed button is now off or gone.
    title.focus();
    say(answer.text);
  }

  function openHere(mapId: string): void {
    quiet();
    ctx.openMap(mapId);
    if (!isWide()) ctx.showTab('map');
  }

  // ---- The list

  const title = h('h2', { tabindex: -1 }, 'Maps');
  const addButton = pressButton('Add map', { icon: 'add', look: 'primary' }, () => {
    quiet();
    show('add');
    addTitle.heading.focus();
  });
  const locked = h('p', { class: 'pn-hint pn-locked', id: uid() }, `Show at table is off. ${LOCKED}`);
  const list = h('ul', { class: 'pn-list pn-maps' });
  const listScreen = h('div', {}, h('div', { class: 'pn-title' }, title), addButton,
    h('p', { class: 'pn-hint' }, 'Players do not see map names.'), locked, list);

  function describe(button: HTMLButtonElement, off: boolean, reason: HTMLElement | null): void {
    button.disabled = off;
    if (reason) button.setAttribute('aria-describedby', reason.id);
    else button.removeAttribute('aria-describedby');
  }

  function mapRow(first: MapSummary): Row<MapSummary> {
    const { id } = first;
    let map = first;
    const image = h('img', { alt: '', width: 88, height: 60, loading: 'lazy', draggable: 'false' });
    const name = h('span', { class: 'pn-name' });
    const size = h('span', { class: 'pn-detail', id: uid() });
    const atTable = h('span', { class: 'pn-badge pn-at-table', id: uid() }, icon('screen'), 'At the table');
    const noted = h('span', { class: 'pn-noted' }, icon('note'), h('span', { class: 'sr' }, 'has a note'));
    const here = h('span', { class: 'pn-badge', id: uid() }, icon('here'), 'Open here');

    const open = pressButton('Open', {}, () => openHere(id));
    const showButton = pressButton('Show at table', {}, oneAtATime(() => toTable(id)));
    const more = pressButton('More', { icon: 'more', look: 'quiet' }, () => {
      extra.hidden = !extra.hidden;
      more.setAttribute('aria-expanded', String(!extra.hidden));
      if (extra.hidden) closeRename();
    });

    const field = textField('Map name', 'Only you see this.', {}, LIMITS.mapName);
    const rename = pressButton('Rename', { icon: 'edit' }, () => {
      quiet();
      field.input.value = map.name;
      field.fail('');
      form.hidden = false;
      actions.hidden = true;
      field.input.focus();
      field.input.select();
    });
    function closeRename(): void {
      form.hidden = true;
      actions.hidden = false;
    }
    const saveName = pressButton('Save', { look: 'primary', submit: true });
    const form = h('form', { novalidate: true, hidden: true }, field.box, h('div', { class: 'pn-actions' },
      pressButton('Cancel', {}, () => {
        closeRename();
        rename.focus();
      }), saveName));
    const save = oneAtATime(async () => {
      const text = cleanName(tidy(field.input.value), LIMITS.mapName);
      if (text === null) {
        field.fail(NO_NAME);
        field.input.focus();
        return;
      }
      if (!ctx.live()) return;
      const result = await ctx.send({ name: 'map.rename', mapId: id, text });
      if (!result.ok) {
        field.fail(errorText(result.error, { 'bad-name': NO_NAME }));
        return;
      }
      closeRename();
      rename.focus();
      announce('Map renamed.');
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      save();
    });

    const setGrid = pressButton('Grid', { icon: 'grid' }, () => {
      quiet();
      grid.start({ mapId: id, fileName: null });
    });
    const remove = pressButton('Delete', { icon: 'remove', look: 'danger' }, oneAtATime(async () => {
      quiet();
      const question = [
        `Delete "${map.name}"? Its monsters and hidden areas are deleted too.`,
        ctx.view()?.fight?.mapId === id ? 'The fight on it ends.' : '',
        map.note === null ? '' : 'Its note is deleted too.',
        scenesOnMap(ctx.view(), id),
        'This cannot be undone.',
      ].filter(Boolean).join(' ');
      if (!(await ask(question, 'Keep', 'Delete'))) return;
      const result = await ctx.send({ name: 'map.delete', mapId: id });
      if (!result.ok) {
        fail(errorText(result.error));
        return;
      }
      title.focus();
      say(`"${map.name}" deleted.`);
    }));
    const mapNote = pressButton('Note', { icon: 'note' }, () => ctx.openNote({ kind: 'map', id }));
    const deleteWhy = h('p', { class: 'pn-hint', id: uid() }, AT_TABLE);
    const gridWhy = h('p', { class: 'pn-hint', id: uid() }, `Grid is off. ${LOCKED}`);
    const actions = h('div', { class: 'pn-actions' }, rename, setGrid, mapNote, remove);
    const extra = h('div', { class: 'pn-extra', id: uid(), hidden: true }, actions, form, gridWhy, deleteWhy);
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', extra.id);

    const element = h('li', { class: 'pn-map' },
      h('div', { class: 'pn-map-head' }, h('span', { class: 'pn-thumb' }, image),
        h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-name-line' }, name, noted), size,
          h('span', { class: 'pn-badges' }, atTable, here))),
      h('div', { class: 'pn-actions' }, open, showButton, more), extra);
    return {
      element,
      update(now) {
        map = now;
        const view = ctx.view();
        if (!view) return;
        const live = ctx.live();
        const isOpen = view.open.id === id;
        const isAtTable = view.tableView.mapId === id;
        const isLocked = view.tableView.locked;
        if (image.getAttribute('src') !== now.thumbUrl) image.src = now.thumbUrl;
        setText(name, now.name);
        setText(size, now.size ? squares(now.size) : NO_GRID);
        size.toggleAttribute('data-warn', !now.size);
        atTable.hidden = !isAtTable;
        here.hidden = !isOpen;
        noted.hidden = now.note === null;
        element.toggleAttribute('data-here', isOpen);
        // On a phone, Open still leads from the list to the map.
        describe(open, !live || (isOpen && isWide()), isOpen ? here : null);
        describe(showButton, !live || isAtTable || !now.size || isLocked,
          isAtTable ? atTable : !now.size ? size : isLocked ? locked : null);
        describe(remove, !live || isAtTable, isAtTable ? deleteWhy : null);
        const gridLocked = isAtTable && isLocked;
        describe(setGrid, !live || gridLocked, gridLocked ? gridWhy : null);
        rename.disabled = !live;
        saveName.disabled = !live;
        deleteWhy.hidden = !isAtTable;
        gridWhy.hidden = !gridLocked;
        for (const [button, words] of [
          [open, 'Open'], [showButton, 'Show at table'], [more, 'More'], [rename, 'Rename'], [setGrid, 'Grid'],
          [mapNote, 'Note'], [remove, 'Delete'],
        ] as const) button.setAttribute('aria-label', `${words}: ${now.name}`);
      },
    };
  }
  const rows = keyedList<MapSummary>(list, mapRow);

  // ---- Adding

  const addTitle = screenTitle('Add map', 'Maps', () => {
    show('list');
    addButton.focus();
  });
  const picker = h('input', {
    type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true',
    accept: 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp',
  });
  const pick = pressButton('Upload a picture', { icon: 'upload', look: 'primary' }, () => picker.click());
  const pickError = errorLine();
  const pickHint = h('p', { class: 'pn-hint', id: uid() }, 'PNG, JPEG or WebP, up to 30 MB.');
  pick.setAttribute('aria-describedby', pickHint.id);
  const pickBox = h('div', {}, pick, pickHint);

  const fileName = h('span', { class: 'pn-name' });
  const fileSize = h('span', { class: 'pn-detail' });
  const mapName = textField('Map name', 'Only you see this.', {}, LIMITS.mapName);
  const send = pressButton('Upload', { icon: 'upload', look: 'primary', submit: true });
  const cancelFile = pressButton('Cancel', {}, () => {
    file = null;
    setText(pickError, '');
    updateAdd();
    pick.focus();
  });
  const fileActions = h('div', { class: 'pn-actions' }, cancelFile, send);
  const stage = h('p', { class: 'pn-progress-text' });
  const bar = h('progress', { max: 100, 'aria-label': 'Upload' });
  const cancelUpload = pressButton('Cancel', {}, () => upload?.cancel());
  const progress = h('div', { class: 'pn-progress' }, stage, bar, h('div', { class: 'pn-actions' }, cancelUpload));
  const fileForm = h('form', { novalidate: true, class: 'pn-card' }, h('div', { class: 'pn-file-line' }, icon('picture'),
    h('span', { class: 'pn-row-text' }, fileName, fileSize)), mapName.box, fileActions, progress);

  const starterError = errorLine();
  const starterButtons: { button: HTMLButtonElement; words: Element; name: string }[] = [];
  let addingStarter = '';
  const starterList = h('ul', { class: 'pn-list' }, ...STARTER_MAPS.map((starter) => {
    const words = h('span', {}, 'Add');
    const button = h('button', { type: 'button', class: 'pn-button' }, words);
    button.addEventListener('click', () => void addStarter(starter));
    starterButtons.push({ button, words, name: starter.name });
    return h('li', { class: 'pn-starter' },
      h('span', { class: 'pn-glyph' }, icon(STARTER_ICONS[starter.id] ?? 'grid')),
      h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-name' }, starter.name),
        h('span', { class: 'pn-detail' }, squares(starter))), button);
  }));
  const addScreen = h('div', {}, addTitle.element,
    h('section', {}, h('h3', {}, 'Your own picture'), pickBox, fileForm, pickError),
    h('section', {}, h('h3', {}, 'Starter maps'), h('p', { class: 'pn-hint' }, 'These already have a grid.'),
      starterError, starterList), picker);

  let file: File | null = null;
  let upload: Upload | null = null;
  /** An uploaded map that the view may not list yet. */
  let arriving: { mapId: string; fileName: string } | null = null;

  picker.addEventListener('change', async () => {
    const [chosen] = picker.files ?? [];
    picker.value = ''; // so that the same file can be chosen again
    if (!chosen) return;
    file = null;
    setText(pickError, '');
    const wrong = isFull() ? TOO_MANY_MAPS : await checkFile(chosen);
    if (wrong) {
      setText(pickError, wrong);
      updateAdd();
      pick.focus();
      return;
    }
    file = chosen;
    mapName.input.value = nameFromFile(chosen.name);
    mapName.fail('');
    setText(fileName, chosen.name);
    setText(fileSize, `${Math.max(0.1, chosen.size / (1024 * 1024)).toFixed(1)} MB`);
    updateAdd();
    mapName.input.focus();
  });

  fileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!file || upload) return;
    const name = cleanName(tidy(mapName.input.value), LIMITS.mapName);
    if (name === null) {
      mapName.fail(NO_NAME);
      mapName.input.focus();
      return;
    }
    const sent = file;
    setText(pickError, '');
    const percent = (done: number): void => {
      bar.value = done;
      setText(stage, `Uploading… ${done}%`);
    };
    percent(0);
    upload = startUpload(sent, name, percent, () => {
      bar.removeAttribute('value');
      setText(stage, PREPARING);
      announce(PREPARING);
    });
    announce('Uploading…');
    updateAdd();
    cancelUpload.focus();
    const end = await upload.end;
    const hadFocus = document.activeElement === cancelUpload;
    upload = null;
    if (end.kind === 'done') {
      file = null;
      updateAdd();
      arriving = { mapId: end.mapId, fileName: sent.name };
      arrive();
      return;
    }
    if (end.kind === 'failed') setText(pickError, end.text);
    else announce('Upload cancelled.');
    updateAdd();
    if (hadFocus) send.focus();
  });

  /** Goes on to the grid steps once the uploaded map is in the list, unless the DM went elsewhere. */
  function arrive(): void {
    const map = ctx.view()?.maps.find((m) => m.id === arriving?.mapId);
    if (!arriving || !map) return;
    const { mapId, fileName: from } = arriving;
    arriving = null;
    if (isOnScreen(mapScreens)) {
      grid.start({ mapId, fileName: from });
      return;
    }
    show('list');
    say(`"${map.name}" was added. Set its grid in Maps.`);
  }

  async function addStarter(starter: { id: string; name: string }): Promise<void> {
    if (addingStarter) return;
    setText(starterError, '');
    if (isFull()) {
      setText(starterError, TOO_MANY_MAPS);
      return;
    }
    addingStarter = starter.name;
    updateAdd();
    announce(PREPARING);
    const result = await ctx.send({ name: 'map.starter', starterId: starter.id });
    addingStarter = '';
    updateAdd();
    if (!result.ok) {
      setText(starterError, errorText(result.error, { limit: TOO_MANY_MAPS }));
      return;
    }
    const wasHere = screen === 'add' && isOnScreen(host);
    if (screen === 'add' && !file && !upload) show('list');
    if (wasHere) title.focus();
    say(`"${starter.name}" was added. The table has not changed.`);
    if (result.id !== undefined && wasHere) rows.row(result.id)?.element.scrollIntoView({ block: 'nearest' });
  }

  const isFull = (): boolean => (ctx.view()?.maps.length ?? 0) >= LIMITS.maps;

  function updateAdd(): void {
    pickBox.hidden = file !== null;
    fileForm.hidden = file === null;
    mapName.input.readOnly = upload !== null;
    fileActions.hidden = upload !== null;
    progress.hidden = upload === null;
    for (const { button, words, name } of starterButtons) {
      const busy = addingStarter === name;
      button.disabled = !ctx.live();
      button.toggleAttribute('data-off', addingStarter !== '' && !busy);
      setText(words, busy ? 'Preparing…' : 'Add');
      button.setAttribute('aria-label', `${busy ? 'Preparing…' : 'Add'} ${name}`);
    }
  }

  // ---- Scenes and handouts

  const handouts = createHandouts(ctx, (isList) => (what.element.hidden = !isList));
  const scenes = createScenes(ctx, (isList) => (what.element.hidden = !isList));
  /** Until the first view when nothing is remembered: scenes come first only for a DM who has some. */
  let isUndecided = false;
  const what = choice<What>('Scenes, maps or handouts', WHATS, 'pn-segments', (value) => {
      quiet();
      remember(value);
      showWhat(value);
      host.scrollTop = 0;
    });
  what.element.classList.add('ho-what');
  const mapScreens = h('div', {}, note.element, problem, listScreen, addScreen);

  function showWhat(value: What): void {
    isUndecided = false;
    what.set(value);
    what.element.hidden = value === 'maps' && screen !== 'list';
    mapScreens.hidden = value !== 'maps';
    scenes.element.hidden = value !== 'scenes';
    handouts.element.hidden = value !== 'handouts';
    if (value === 'scenes') scenes.shown();
    if (value === 'handouts') handouts.shown();
  }

  // ---- What the server says

  let screen: 'list' | 'add' = 'list';
  function show(next: 'list' | 'add'): void {
    if (next !== screen) host.scrollTop = 0;
    screen = next;
    // The choice stands over a list only, like the list's own title.
    if (what.value() === 'maps') what.element.hidden = next !== 'list';
    listScreen.hidden = next !== 'list';
    addScreen.hidden = next !== 'add';
    update();
  }

  function update(): void {
    const view = ctx.view();
    host.classList.toggle('pn-waiting', !view);
    if (!view) return;
    if (isUndecided) showWhat(view.scenes.list.length > 0 ? 'scenes' : 'maps');
    const { tableView, maps } = view;
    locked.hidden = !tableView.locked;
    addButton.disabled = !ctx.live();
    rows.update(maps);
    updateAdd();
    arrive();
  }

  host.append(what.element, mapScreens, scenes.element, handouts.element);
  updateAdd();
  show('list');
  const kept = remembered();
  showWhat(kept ?? 'maps');
  isUndecided = kept === null;
  onWidth(update);
  ctx.onChange(update);
  return { forget: handouts.forget, unsaved: handouts.unsaved, unsavedScene: scenes.unsaved };
}
