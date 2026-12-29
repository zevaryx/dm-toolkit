/** Adding and editing a scene. */
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { DmScene, DmView, MapSummary, SceneSound } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { createHandoutStore } from './handouts.ts';
import {
  choice, errorLine, errorText, h, isOnScreen, isWide, keyedList, nameList, oneAtATime, pressButton, screenTitle, textField, tidy, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { createSoundStore } from './sound-library.ts';
import { isOff, isPackOn, rowsOf, setOff, volumeControl } from './sound-parts.ts';

export const TOO_MANY_SCENES = `There are ${LIMITS.scenes} scenes. Delete one first.`;
const TWO_VIDEOS = 'Only one YouTube video can play at a time.';
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export interface SceneForm {
  element: HTMLElement;
  /** Null: a new scene, for the open map. */
  open(scene: DmScene | null): void;
  /** The names of the scene's sounds whose files are gone. */
  missingNames(scene: DmScene): string[];
  /** For the names, also while the form is closed. */
  loadSounds(): void;
  update(): void;
  /** Something was typed or chosen and is not saved. */
  unsaved(): boolean;
}

interface Option { value: string; text: string }
/** Only what differs is drawn, so that an open menu stays open. */
function fill(select: HTMLSelectElement, options: readonly Option[], value: string): void {
  const isSame = select.options.length === options.length &&
    options.every((option, i) => select.options[i]?.value === option.value && select.options[i]?.text === option.text);
  if (!isSame) select.replaceChildren(...options.map((o) => h('option', { value: o.value }, o.text)));
  if (select.value !== value) select.value = value;
}

/** What Start will show of this map, line by line. */
function mapLines({ size, revealedCount, players, monsters, monstersShown }: MapSummary): string[] {
  if (!size) return ['Grid not set. Set it in Maps before you start this scene.'];
  const who = [...players, ...(monsters > 0 ? [`${monsters} ${monsters === 1 ? 'monster' : 'monsters'}`] : [])];
  const shown = monstersShown === 0 ? 'No monster is shown to players.'
    : `${monstersShown} ${monstersShown === 1 ? 'monster is' : 'monsters are'} shown to players.`;
  return [
    revealedCount === 0 ? 'Nothing is revealed yet, so the table will be black.'
      : `${revealedCount} of ${size.cols * size.rows} squares are revealed.`,
    who.length === 0 ? 'Nobody is on the map.' : `On the map: ${nameList(who)}.${monsters > 0 ? ` ${shown}` : ''}`,
    'Players who are not on this map come along at Start.',
  ];
}

const quiet = ({ volumes }: DmView['sound']): SceneSound =>
  ({ musicId: null, ambienceIds: [], musicVolume: volumes.music, ambienceVolume: volumes.ambience });

/** The mix that is heard. While a video has not begun, the music before it is. */
function playingNow(sound: DmView['sound']): SceneSound {
  const { music, ambience, video } = sound;
  const film = video?.group === 'music' ? video : null;
  const tune = film?.state === 'playing' ? film : music ?? film;
  return {
    ...quiet(sound), musicId: tune?.soundId ?? null,
    ambienceIds: [...ambience, ...(video?.group === 'ambience' ? [video] : [])].map((row) => row.soundId).slice(0, LIMITS.sceneAmbience),
  };
}

/** `onDone` gets what to say, or null after Cancel. */
export function createSceneForm(ctx: DmContext, onDone: (words: string | null) => void): SceneForm {
  const sounds = createSoundStore(ctx, () => update());
  const handouts = createHandoutStore(ctx, () => update());
  let scene: DmScene | null = null;
  let isOpen = false;
  /** As the form was when nothing had been changed in it. */
  let untouched = '';
  let isSending = false;
  let mapId = '';
  let handoutId = '';
  let mix: SceneSound = { musicId: null, ambienceIds: [], musicVolume: 50, ambienceVolume: 40 };
  /** The name that came from the map, as long as nobody typed another. */
  let fromMap = '';

  const title = screenTitle('', 'Scenes', () => cancel());
  const name = textField('Name', 'Only you see this.', {}, LIMITS.sceneName);

  // ---- The map

  const mapSelect = h('select', { id: uid() });
  const mapAbout = h('div', { class: 'sc-about', id: uid() });
  const mapError = errorLine();
  mapSelect.setAttribute('aria-describedby', `${mapAbout.id} ${mapError.id}`);
  const openMap = pressButton('Open map', { icon: 'here' }, () => {
    if (mapId === '') return;
    ctx.openMap(mapId);
    if (!isWide()) ctx.showTab('map');
  });
  const mapOf = (id: string): MapSummary | undefined => ctx.view()?.maps.find((map) => map.id === id);
  function chooseMap(id: string): void {
    mapId = id;
    setText(mapError, '');
    if (name.input.value.trim() !== fromMap.trim()) return;
    fromMap = [...(mapOf(id)?.name ?? '')].slice(0, LIMITS.sceneName).join('');
    name.input.value = fromMap;
    if (fromMap !== '') name.fail('');
  }
  mapSelect.addEventListener('change', () => {
    chooseMap(mapSelect.value);
    update();
  });
  const mapBox = h('div', { class: 'pn-field' }, h('label', { for: mapSelect.id }, 'Map'), mapSelect, mapError, mapAbout, openMap);

  // ---- The sound

  const change = choice<'leave' | 'change'>('Sound',
    [{ value: 'leave', text: 'Leave as it is' }, { value: 'change', text: 'Change it' }], 'pn-segments', () => {
      setText(soundError, '');
      update();
    });
  const useNow = pressButton('Use what is playing now', { icon: 'speaker' }, () => {
    const now = ctx.view()?.sound;
    if (!now || rowsOf(now).length === 0) return;
    setMix(playingNow(now));
    announce('Filled in.');
  });
  const nothingPlays = h('p', { class: 'pn-hint', id: uid() }, 'Nothing is playing now.');
  const musicSelect = h('select', { id: uid() });
  musicSelect.addEventListener('change', () => setMix({ ...mix, musicId: musicSelect.value || null }));
  const addSelect = h('select', { id: uid() });
  /** Chosen in the menu, and not added yet. The arrow keys go through a closed menu one by one, so choosing is not adding. */
  let toAdd = '';
  addSelect.addEventListener('change', () => {
    toAdd = addSelect.value;
    setText(soundError, hasTwoVideos() ? TWO_VIDEOS : '');
    update();
  });
  // It keeps the focus, also when there is nothing more to add.
  const addButton = pressButton('Add', { icon: 'add' }, () => {
    const added = soundOf(toAdd);
    if (!added || isOff(addButton)) return;
    toAdd = '';
    setMix({ ...mix, ambienceIds: [...mix.ambienceIds, added.id] });
    announce(`${added.name} added.`);
  });
  addButton.setAttribute('aria-label', 'Add this ambience');
  const ambienceList = h('ul', { class: 'pn-list' });
  const ambienceRows = keyedList<{ id: string; name: string }>(ambienceList, ({ id }): Row<{ id: string; name: string }> => {
    const words = h('span', { class: 'pn-name' });
    const remove = pressButton('Remove', {}, () => {
      const at = mix.ambienceIds.indexOf(id);
      setMix({ ...mix, ambienceIds: mix.ambienceIds.filter((other) => other !== id) });
      const next = mix.ambienceIds[at] ?? mix.ambienceIds.at(-1);
      (ambienceRows.row(next ?? '')?.element.querySelector('button') ?? addSelect).focus();
    });
    return {
      element: h('li', { class: 'sc-ambience' }, words, remove),
      update(item) {
        setText(words, item.name);
        remove.setAttribute('aria-label', `Remove ${item.name} from this scene`);
      },
    };
  });
  const addHint = h('p', { class: 'pn-hint', id: uid() });
  for (const control of [addSelect, addButton]) control.setAttribute('aria-describedby', addHint.id);
  const musicVolume = volumeControl('Music volume', 0, 'Music', async (volume) => setMix({ ...mix, musicVolume: volume }));
  const ambienceVolume = volumeControl('Ambience volume', 0, 'Ambience', async (volume) => setMix({ ...mix, ambienceVolume: volume }));
  const makesQuiet = h('p', { class: 'pn-hint' }, 'No music and no ambience: Start makes it quiet.');
  const gone = h('p', { class: 'pn-hint' });
  const notLoaded = h('div', { class: 'pn-warning' }, h('span', {}, 'The sounds did not load.'),
    pressButton('Try again', { icon: 'again' }, () => sounds.load(true)));
  const soundError = errorLine();
  const volumeLine = (text: string, control: HTMLElement): HTMLElement =>
    h('div', { class: 'sc-volume' }, h('span', { 'aria-hidden': 'true' }, text), control);
  const mixBox = h('div', { class: 'sc-mix' }, h('div', {}, useNow, nothingPlays), notLoaded, gone,
    h('div', { class: 'pn-field' }, h('label', { for: musicSelect.id }, 'Music'), musicSelect),
    h('div', { class: 'pn-field' }, h('label', { for: addSelect.id }, 'Ambience'),
      h('div', { class: 'sc-add' }, addSelect, addButton), addHint, ambienceList),
    volumeLine('Music volume', musicVolume.element), volumeLine('Ambience volume', ambienceVolume.element), makesQuiet);

  const soundOf = (id: string | null) => (id === null ? undefined : sounds.get(id));
  const hasTwoVideos = (): boolean =>
    [mix.musicId, ...mix.ambienceIds].filter((id) => typeof soundOf(id)?.videoId === 'string').length > 1;
  function setMix(next: SceneSound): void {
    mix = next;
    setText(soundError, hasTwoVideos() ? TWO_VIDEOS : '');
    update();
  }

  // ---- The handout

  const handoutSelect = h('select', { id: uid() });
  handoutSelect.addEventListener('change', () => (handoutId = handoutSelect.value));
  const handoutHint = h('p', { class: 'pn-hint', id: uid() }, 'It covers the map until you take it down.');
  handoutSelect.setAttribute('aria-describedby', handoutHint.id);
  const handoutsFailed = h('div', { class: 'pn-warning' }, h('span', {}, 'The handouts did not load.'),
    pressButton('Try again', { icon: 'again' }, () => handouts.load(true)));
  const handoutBox = h('div', { class: 'pn-field' }, h('label', { for: handoutSelect.id }, 'Handout'), handoutSelect, handoutHint, handoutsFailed);

  // ---- Saving

  const values = (): string => JSON.stringify([
    name.input.value, mapId, handoutId, change.value() === 'change' && [mix.musicId, mix.ambienceIds, mix.musicVolume, mix.ambienceVolume, toAdd]]);
  const isTouched = (): boolean => isOpen && values() !== untouched;
  /** Said once, when the scene was changed or deleted on another device. */
  const elsewhere = h('p', { class: 'pn-warning', role: 'status' });
  const saveError = errorLine();
  const save = pressButton('Save', { icon: 'save', look: 'primary', submit: true });
  const form = h('form', { novalidate: true, class: 'sc-form' }, name.box, mapBox,
    h('div', {}, change.element, mixBox, soundError), handoutBox,
    h('div', { class: 'sc-footer' }, elsewhere, saveError, h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => cancel()), save)));
  const element = h('div', { hidden: true }, title.element, form);

  function cancel(): void {
    forget();
    onDone(null);
  }
  function forget(): void {
    isOpen = false;
    scene = null;
  }

  const send = oneAtATime(async () => {
    if (!ctx.live()) return;
    const text = cleanName(tidy(name.input.value), LIMITS.sceneName);
    setText(saveError, '');
    if (text === null) name.fail('Enter a name.');
    setText(mapError, mapId === '' ? 'Choose a map.' : '');
    const isChange = change.value() === 'change';
    const isWrongMix = isChange && hasTwoVideos();
    setText(soundError, isWrongMix ? TWO_VIDEOS : '');
    if (text === null || mapId === '' || isWrongMix) {
      (text === null ? name.input : mapId === '' ? mapSelect : musicSelect).focus();
      return;
    }
    const waiting = isChange ? soundOf(toAdd) : undefined;
    if (waiting) {
      setText(soundError, `"${waiting.name}" is chosen and not added. Press Add, or choose nothing there.`);
      addButton.focus();
      return;
    }
    const editing = scene;
    const fields = { text, mapId, handoutId: handoutId || null, sound: isChange ? mix : null };
    isSending = true;
    const result = await ctx.send(editing ? { name: 'scene.edit', sceneId: editing.id, ...fields } : { name: 'scene.add', ...fields });
    isSending = false;
    // The DM may have left the form, and opened another, before the answer.
    if (!isOpen || scene?.id !== editing?.id) return;
    if (!result.ok) {
      setText(saveError, errorText(result.error, { limit: TOO_MANY_SCENES, 'bad-name': 'Enter a name.' }));
      update();
      return;
    }
    forget();
    onDone(editing ? `"${text}" saved.` : `"${text}" added.`);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });

  // ---- What the server says

  /** Fills the form with what is saved, or for a new scene with the open map. */
  function show(next: DmScene | null, view: DmView): void {
    scene = next;
    setText(title.heading, next ? 'Edit scene' : 'Add scene');
    for (const line of [mapError, soundError, saveError, elsewhere]) setText(line, '');
    name.fail('');
    name.input.value = next?.name ?? '';
    // The name of a scene that is there stays, also with another map.
    fromMap = next ? '\n' : '';
    mapId = '';
    if (next) mapId = next.mapId ?? '';
    else chooseMap(view.open.id);
    if (next && next.mapId === null) setText(mapError, 'Its map was deleted. Choose another.');
    handoutId = next?.handoutId ?? '';
    change.set(next?.sound ? 'change' : 'leave');
    mix = next?.sound ? { ...next.sound, ambienceIds: [...next.sound.ambienceIds] } : quiet(view.sound);
    toAdd = '';
    untouched = values();
  }

  /** Also if only something in it was deleted, which the form shows by itself. */
  function isLike(before: DmScene, now: DmScene): boolean {
    return now.name === before.name && (now.mapId ?? before.mapId) === before.mapId
      && (now.handoutId ?? before.handoutId) === before.handoutId
      && (now.missingSounds > before.missingSounds || JSON.stringify(now.sound) === JSON.stringify(before.sound));
  }

  /** Another device, or a restore, may change or delete the scene that is open here. */
  function followScene(view: DmView): void {
    if (!scene || isSending) return; // what comes now may be this form's own change
    const now = view.scenes.list.find(({ id }) => id === scene?.id);
    if (!now) {
      scene = null;
      untouched = ''; // nothing else has it now
      setText(title.heading, 'Add scene');
      setText(elsewhere, 'This scene was deleted. Save adds it again.');
      return;
    }
    const isSame = isLike(scene, now);
    const wasTouched = isTouched();
    scene = now;
    if (isSame) return;
    if (wasTouched) setText(elsewhere, 'This scene was changed on another device. Save replaces that.');
    else show(now, view);
  }

  /** What was deleted meanwhile leaves the form. A list that is missing or older than the view says nothing about that. */
  function dropDeleted(view: DmView): void {
    if (mapId !== '' && !view.maps.some((map) => map.id === mapId)) {
      mapId = '';
      setText(mapError, 'This map was deleted. Choose another.');
    }
    if (sounds.isCurrent()) {
      const isIn = (id: string, group: 'music' | 'ambience'): boolean => soundOf(id)?.group === group;
      const musicId = mix.musicId !== null && isIn(mix.musicId, 'music') ? mix.musicId : null;
      mix = { ...mix, musicId, ambienceIds: mix.ambienceIds.filter((id) => isIn(id, 'ambience')) };
    }
    if (handouts.isCurrent() && !handouts.get(handoutId)) handoutId = '';
  }

  function updateSound(view: DmView): void {
    // A sound of the scene that is not in the list: a newer list is on its way.
    const isOld = [mix.musicId, ...mix.ambienceIds].some((id) => id !== null && !soundOf(id));
    const all = isOld ? null : sounds.all();
    const isPlaying = rowsOf(view.sound).length > 0;
    setOff(useNow, !isPlaying);
    if (isPlaying) useNow.removeAttribute('aria-describedby');
    else useNow.setAttribute('aria-describedby', nothingPlays.id);
    nothingPlays.hidden = isPlaying;
    // Sounds of packs that are off are left out, but for those that this scene has or had when it was opened.
    const used = new Set([mix.musicId, ...mix.ambienceIds, scene?.sound?.musicId, ...(scene?.sound?.ambienceIds ?? [])]);
    const options = (group: 'music' | 'ambience'): Option[] => (all ?? [])
      .filter((sound) => sound.group === group && (isPackOn(ctx, sound) || used.has(sound.id)))
      .sort((a, b) => byName.compare(a.name, b.name)).map((sound) => ({
        value: sound.id,
        text: `${sound.name}${sound.videoId === null ? '' : ' (YouTube)'}${sound.missing ? ' (file missing)' : ''}`,
      }));
    const loading = all === null;
    const isFull = mix.ambienceIds.length >= LIMITS.sceneAmbience;
    fill(musicSelect, loading ? [{ value: '', text: 'Loading sounds…' }] : [{ value: '', text: 'No music' }, ...options('music')],
      loading ? '' : mix.musicId ?? '');
    const free = options('ambience').filter(({ value }) => !mix.ambienceIds.includes(value));
    if (!loading && (isFull || !free.some(({ value }) => value === toAdd))) toAdd = '';
    fill(addSelect, [
      { value: '', text: loading ? 'Loading sounds…' : mix.ambienceIds.length === 0 ? 'No ambience. Choose to add' : 'Choose to add' },
      ...free,
    ], toAdd);
    musicSelect.disabled = loading;
    addSelect.disabled = loading || isFull;
    setOff(addButton, addSelect.disabled || toAdd === '');
    setText(addHint, isFull ? `${LIMITS.sceneAmbience} is the most.` : '');
    ambienceRows.update(loading ? [] : mix.ambienceIds.map((id) => ({ id, name: soundOf(id)?.name ?? '' })));
    ambienceList.hidden = mix.ambienceIds.length === 0;
    musicVolume.set(mix.musicVolume, false);
    ambienceVolume.set(mix.ambienceVolume, false);
    makesQuiet.hidden = mix.musicId !== null || mix.ambienceIds.length > 0;
    notLoaded.hidden = !sounds.failed();
    const missing = scene?.missingSounds ?? 0;
    setText(gone, missing === 0 ? ''
      : missing === 1 ? '1 sound of this scene is gone.' : `${missing} sounds of this scene are gone.`);
  }

  function update(): void {
    const view = ctx.view();
    if (!view || !isOpen) return;
    followScene(view);
    if (isOnScreen(element)) {
      sounds.load();
      handouts.load();
    }
    const wasTouched = isTouched();
    dropDeleted(view);
    if (!wasTouched) untouched = values();
    fill(mapSelect, [...(mapId === '' ? [{ value: '', text: 'Choose a map' }] : []), ...view.maps.map((map) => ({ value: map.id, text: map.name }))], mapId);
    const map = mapOf(mapId);
    const lines = map ? mapLines(map) : [];
    while (mapAbout.childElementCount > lines.length) mapAbout.lastElementChild?.remove();
    lines.forEach((line, i) => {
      const p = mapAbout.children[i] ?? mapAbout.appendChild(h('p', { class: 'pn-hint' }));
      setText(p, line);
    });
    openMap.hidden = !map;
    mixBox.hidden = change.value() !== 'change';
    updateSound(view);
    const all = handoutId !== '' && !handouts.get(handoutId) ? null : handouts.all(); // as for the sounds
    fill(handoutSelect, all ? [{ value: '', text: 'No handout' }, ...all.map((x) => ({ value: x.id, text: x.name }))]
      : [{ value: '', text: 'Loading handouts…' }], all ? handoutId : '');
    handoutSelect.disabled = all === null;
    handoutsFailed.hidden = !handouts.failed();
    setOff(save, !ctx.live());
  }

  // Also when another tab brings it into sight: the lists are fetched only then.
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) update();
  }).observe(element);

  return {
    element, update,
    loadSounds: () => sounds.load(),
    unsaved: isTouched,
    open(next) {
      const view = ctx.view();
      if (!view) return;
      isOpen = true;
      show(next, view);
      update();
      title.heading.focus();
    },
    missingNames(of) {
      const ids = of.sound ? [...(of.sound.musicId === null ? [] : [of.sound.musicId]), ...of.sound.ambienceIds] : [];
      return ids.flatMap((id) => {
        const sound = sounds.get(id);
        return sound?.missing ? [sound.name] : [];
      });
    },
  };
}
