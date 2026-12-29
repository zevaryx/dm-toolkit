/** The list of all sounds: fetched when it changes, looked through by group, pack, tag and name. */
import type { SoundGroup, SoundInfo } from '../../shared/protocol.ts';
import { SOUND_PACKS } from '../../shared/sound-packs.ts';
import type { DmContext } from './context.ts';
import { ignoreHeldEnter, setText } from './dom.ts';
import { choice, errorText, h, icon, isOnScreen, keyedList, pressButton, setIcon, textField, uid } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { canPlay, canPress, clock, fileMissing, GROUPS, isPackOn, packName, playSound, rowsOf, setOff } from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';
import { lengthInWords } from './upload.ts';

/** With this many or fewer, looking is quicker than typing. */
const NO_SEARCH = 12;
/** The second press of a double tap would stop what the first one has started. */
const SECOND_TAP_MS = 600;
/** In the Pack menu: the sounds of no pack. No pack has this id. */
const OWN = '-own';
const OWN_NAME = 'Your sounds';
const PACK_KEY = 'dm.sound-pack';
const NOTHING: Record<SoundGroup, string> = { music: 'music', ambience: 'ambience', effect: 'effects' };

const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const sameWord = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The pack this device showed last. '' for all. */
function rememberedPack(): string {
  try {
    return localStorage.getItem(PACK_KEY) ?? '';
  } catch {
    return '';
  }
}
function rememberPack(value: string): void {
  try {
    localStorage.setItem(PACK_KEY, value);
  } catch {
    // Not kept, which only means that the next visit starts with all packs.
  }
}

interface Option { value: string; text: string }
/** Only what differs is drawn, so that an open menu stays open. */
function drawOptions(select: HTMLSelectElement, options: readonly Option[], value: string): void {
  if ([...select.options].map((o) => o.value).join('\n') !== options.map((o) => o.value).join('\n')) {
    select.replaceChildren(...options.map((o) => h('option', { value: o.value }, o.text)));
  }
  select.value = value;
}

export interface SoundStore {
  /** Null until the first answer. */
  all(): readonly SoundInfo[] | null;
  get(id: string): SoundInfo | undefined;
  /** What the server has just accepted, shown before the next list arrives. */
  patch(id: string, change: Partial<SoundInfo>): void;
  failed(): boolean;
  /** The list is the one of the view, so what is not in it was deleted. */
  isCurrent(): boolean;
  /** Fetches the list if it has changed. */
  load(again?: boolean): void;
}

/** Our own server answers, so only the envelope is checked, as for views. */
function readList(body: unknown): { library: string; sounds: SoundInfo[] } | null {
  if (typeof body !== 'object' || body === null || !('library' in body) || !('sounds' in body)) return null;
  const { library, sounds } = body;
  return typeof library === 'string' && Array.isArray(sounds) ? { library, sounds } : null;
}

export function createSoundStore(ctx: DmContext, onChange: () => void): SoundStore {
  let sounds: SoundInfo[] | null = null;
  /** The version that came. */
  let received: string | undefined;
  /** The view's version when the list was asked for. What came may be newer, until the view shows that too. */
  let asked: string | undefined;
  let loading = false;
  let hasFailed = false;

  async function fetchList(): Promise<void> {
    loading = true;
    hasFailed = false;
    asked = ctx.view()?.sound.library;
    try {
      const response = await fetch('/api/sounds');
      const list = response.ok ? readList(await response.json()) : null;
      if (!list) throw new Error('No list');
      sounds = list.sounds;
      received = list.library;
    } catch {
      // Shown with a button to try again. A new version is tried by itself.
      hasFailed = true;
      received = undefined;
    }
    loading = false;
    onChange();
  }
  // Also while the list is out of sight.
  ctx.onChange(() => {
    const now = ctx.view()?.sound.library;
    if (now !== undefined && now !== asked) asked = undefined;
  });
  return {
    all: () => sounds,
    get: (id) => sounds?.find((s) => s.id === id),
    patch(id, change) {
      sounds = sounds?.map((s) => (s.id === id ? { ...s, ...change } : s)) ?? null;
      onChange();
    },
    failed: () => hasFailed,
    isCurrent: () => received !== undefined && received === ctx.view()?.sound.library,
    load(again = false) {
      if (loading || !ctx.live() || document.visibilityState === 'hidden') return;
      const now = ctx.view()?.sound.library;
      if (again || (now !== asked && now !== received)) void fetchList();
    },
  };
}

export interface Library {
  element: HTMLElement; heading: HTMLElement; packsButton: HTMLButtonElement; addButton: HTMLButtonElement;
  group(): SoundGroup;
  /** For a sound that the DM has just added: it must be in sight. */
  showOwn(group: SoundGroup): void;
  focusEdit(id: string): void;
  update(): void;
}

export function createLibrary(
  parts: SoundParts, store: SoundStore, open: { add(): void; packs(): void; edit(id: string): void },
): Library {
  const { ctx, toast } = parts;
  let group: SoundGroup = 'music';
  let pack = rememberedPack();
  let tag = '';
  const pressedAt = new Map<string, number>();

  const heading = h('h3', { tabindex: -1 }, 'Library');
  const packsButton = pressButton('Sound packs', {}, open.packs);
  const addButton = pressButton('Add sound', { icon: 'add' }, open.add);
  const groups = choice<SoundGroup>('Group', GROUPS, 'pn-segments', (value) => showGroup(value));
  groups.element.classList.add('snd-groups');
  const packSelect = h('select', { id: uid() });
  packSelect.addEventListener('change', () => showPack(packSelect.value));
  const packBox = h('div', { class: 'pn-field' }, h('label', { for: packSelect.id }, 'Pack'), packSelect);
  const tagSelect = h('select', { id: uid() });
  tagSelect.addEventListener('change', () => {
    tag = tagSelect.value;
    update();
  });
  const tagBox = h('div', { class: 'pn-field' }, h('label', { for: tagSelect.id }, 'Tag'), tagSelect);
  const filters = h('div', { class: 'snd-filters' }, packBox, tagBox);
  const search = textField('Find by name or tag', '', { type: 'search' });
  search.input.addEventListener('input', () => update());

  const loading = h('p', { class: 'pn-empty' }, 'Loading sounds…');
  const failed = h('div', { class: 'pn-empty' }, h('p', {}, 'The sounds did not load.'),
    pressButton('Try again', { icon: 'again' }, () => {
      store.load(true);
      update();
    }));
  const emptyText = h('p', {});
  const showAll = pressButton('Show all packs', {}, () => {
    showPack('');
    (packBox.hidden ? heading : packSelect).focus();
  });
  const empty = h('div', { class: 'pn-empty' }, emptyText, showAll);
  const noMatch = h('div', { class: 'pn-empty' }, h('p', {}, 'No sounds match.'),
    pressButton('Clear search', {}, () => {
      search.input.value = '';
      tag = '';
      update();
      (search.box.hidden ? heading : search.input).focus();
    }));
  const list = h('ul', { class: 'pn-list' });

  function showGroup(value: SoundGroup): void {
    group = value;
    groups.set(value);
    tag = '';
    search.input.value = '';
    update();
  }
  function showPack(value: string): void {
    pack = value;
    rememberPack(value);
    tag = '';
    search.input.value = '';
    update();
  }

  function soundRow(first: SoundInfo): Row<SoundInfo> {
    const { id } = first;
    let sound = first;
    let playId: string | null = null;
    const picture = icon('play');
    const name = h('span', { class: 'pn-name' });
    const playing = h('span', { class: 'snd-on' }, 'Playing');
    const detail = h('span', { class: 'pn-detail' });
    const press = h('button', { type: 'button', class: 'snd-press' }, picture,
      h('span', { class: 'pn-row-text' }, name, h('span', { class: 'pn-row-line' }, playing, detail)));
    ignoreHeldEnter(press);
    press.addEventListener('click', async () => {
      if (sound.group === 'effect') {
        await playSound(parts, id);
        return;
      }
      const at = performance.now();
      if (at - (pressedAt.get(id) ?? -Infinity) < SECOND_TAP_MS) return;
      pressedAt.set(id, at);
      if (playId === null) {
        await playSound(parts, id, sound.videoId === null ? null : sound);
        return;
      }
      const result = await ctx.send({ name: 'sound.stop', playId });
      if (!result.ok) toast.say(errorText(result.error));
    });
    const edit = pressButton('Edit', { look: 'quiet' }, () => open.edit(id));
    const element = h('li', { class: 'snd-row' }, press, edit);
    return {
      element,
      update(next) {
        sound = next;
        const now = ctx.view()?.sound;
        if (!now) return;
        // One that failed is played again.
        const row = rowsOf(now).find((r) => r.soundId === id && r.state !== 'failed');
        playId = row?.playId ?? null;
        const isVideo = next.videoId !== null;
        setIcon(picture, row ? 'stop' : 'play');
        element.toggleAttribute('data-on', row !== undefined);
        playing.hidden = !row;
        setText(name, next.name);
        setText(detail, next.missing ? fileMissing(next.pack) : [
          next.durationMs === null ? '' : clock(next.durationMs), next.tags.join(', '),
          isVideo ? 'YouTube' : '', next.onTable ? 'shown on the table' : '',
        ].filter(Boolean).join(' · '));
        detail.toggleAttribute('data-warn', next.missing);
        const length = next.durationMs === null ? '' : lengthInWords(next.durationMs);
        press.setAttribute('aria-label', row ? `Stop ${next.name}`
          : [
            `Play ${next.name}`, next.group, length, isVideo ? 'YouTube' : '', next.onTable ? 'shown on the table' : '',
            next.missing ? 'file missing' : '',
          ].filter(Boolean).join(', '));
        setOff(press, row || isVideo ? !canPress(ctx) : next.missing || !canPlay(ctx));
        edit.setAttribute('aria-label', `Edit ${next.name}`);
      },
    };
  }
  const rows = keyedList<SoundInfo>(list, soundRow);

  function drawTags(tags: string[]): void {
    if (!tags.includes(tag)) tag = '';
    drawOptions(tagSelect, ['', ...tags].map((value) => ({ value, text: value || 'All tags' })), tag);
    tagBox.hidden = tags.length === 0;
  }

  /** All packs, those that are on, and the DM's own sounds. */
  function drawPacks(): void {
    const states = ctx.view()?.sound.packs;
    if (!states) return;
    const on = SOUND_PACKS.filter(({ id }) => states.some((state) => state.id === id && state.on));
    // It may have been switched off, also on another device.
    if (pack !== '' && pack !== OWN && !on.some(({ id }) => id === pack)) {
      pack = '';
      rememberPack(pack);
    }
    drawOptions(packSelect, [
      { value: '', text: 'All packs' }, ...on.map(({ id, name }) => ({ value: id, text: name })), { value: OWN, text: OWN_NAME },
    ], pack);
    packBox.hidden = on.length === 0;
    if (packBox.hidden) pack = packSelect.value = '';
  }

  function update(): void {
    if (isOnScreen(list.parentElement ?? list)) store.load();
    for (const b of [packsButton, addButton]) setOff(b, !canPress(ctx));
    drawPacks();
    const all = store.all();
    const inGroup = (all ?? []).filter((s) => s.group === group && isPackOn(ctx, s) &&
      (pack === '' || (s.pack ?? OWN) === pack));
    const tags = new Map(inGroup.flatMap((s) => s.tags).map((t) => [t.toLowerCase(), t]));
    drawTags([...tags.values()].sort(byName.compare));
    filters.hidden = packBox.hidden && tagBox.hidden;
    search.box.hidden = inGroup.length <= NO_SEARCH;
    if (search.box.hidden) search.input.value = '';
    const query = search.input.value.trim().toLowerCase();
    const found = inGroup
      .filter((s) => tag === '' || s.tags.some((t) => sameWord(t, tag)))
      .filter((s) => [s.name, ...s.tags].some((text) => text.toLowerCase().includes(query)))
      .sort((a, b) => byName.compare(a.name, b.name));
    const active = document.activeElement;
    const hadFocus = list.contains(active);
    rows.update(found);
    // Another device has deleted this sound, or switched its pack off.
    if (hadFocus && !list.contains(active)) heading.focus();
    list.hidden = found.length === 0;
    failed.hidden = !store.failed();
    loading.hidden = all !== null || store.failed();
    empty.hidden = all === null || inGroup.length > 0;
    showAll.hidden = pack === '';
    setText(emptyText, pack === '' ? `No ${NOTHING[group]} yet. Press Add sound or Sound packs.`
      : `No ${NOTHING[group]} in ${pack === OWN ? OWN_NAME : packName(pack)}.`);
    noMatch.hidden = inGroup.length === 0 || found.length > 0;
  }

  return {
    element: h('section', { class: 'snd-library' }, h('div', { class: 'snd-line' }, heading,
      h('div', { class: 'snd-line-buttons' }, packsButton, addButton)),
      groups.element, filters, search.box, failed, loading, empty, noMatch, list),
    heading, packsButton, addButton, update,
    showOwn(value) {
      if (pack !== OWN) showPack('');
      showGroup(value);
    },
    group: () => group,
    focusEdit: (id) => (rows.row(id)?.element.querySelector<HTMLElement>('.pn-button') ?? heading).focus(),
  };
}
