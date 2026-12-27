/** The Sound tab: Stop all, quick effects, what is playing, and the way to its other screens. */
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { DmSound } from '../../shared/protocol.ts';
import type { Output } from '../common/output.ts';
import type { DmContext } from './context.ts';
import { announce, ignoreHeldEnter, setText } from './dom.ts';
import { errorText, h, icon, isOnScreen, oneAtATime, onWidth, pressButton } from './panel-ui.ts';
import { createAddScreen } from './sound-add.ts';
import { createEditScreen } from './sound-edit.ts';
import { createLibrary, createSoundStore } from './sound-library.ts';
import { createOutputScreen } from './sound-output.ts';
import {
  canPlay, canPress, chooseOutput, createToast, isTesting, NOT_IN_TEST, outputWords, playSound, rowsOf, setOff, stopOffPresses,
} from './sound-parts.ts';
import type { Part, SoundParts } from './sound-parts.ts';
import { createPlaying, stateWords } from './sound-playing.ts';

export interface SoundPanel {
  /** The tab was chosen. */
  shown(): void;
  /** Another tab was chosen, or the DM signed out. */
  left(): void;
}

type Screen = 'main' | 'edit' | 'add' | 'output';
interface Warning { text: string; act: 'output' | 'table' | null }

/** Why nothing, or no YouTube, can be heard. One cause at a time, the one for the sounds first. */
function warningFor(sound: DmSound, tableCount: number): Warning | null {
  const { sounds, youtube } = sound.outputs;
  const part: Part | null = sounds.state !== 'ready' ? 'sounds' : youtube.state !== 'ready' ? 'youtube' : null;
  if (part) {
    const { where, state } = sound.outputs[part];
    const isBoth = sounds.where === youtube.where;
    const [what, unheard] = part === 'youtube' ? ['YouTube', 'YouTube cannot be heard.']
      : ['sound', isBoth ? 'Nothing can be heard.' : 'Only YouTube can be heard.'];
    if (where === 'table') {
      return state === 'away' ? { text: `The table computer is not connected. ${unheard}`, act: 'output' }
        : { text: `${part === 'youtube' ? what : 'Sound'} is blocked at the table. Press Start session there.`, act: null };
    }
    if (where === 'other') {
      return state === 'away' ? { text: `The DM device that plays ${what} is not connected.`, act: 'table' }
        : { text: `The DM device that plays ${what} needs a tap. Open the app there and press Turn on sound.`, act: null };
    }
    // On this device the banner above all tabs says it.
  }
  const usesTable = sounds.where === 'table' || youtube.where === 'table';
  return usesTable && tableCount > 1 ? { text: 'Two table displays are open. Close one.', act: null } : null;
}

export function createSoundPanel(host: HTMLElement, ctx: DmContext, output: Output): SoundPanel {
  stopOffPresses(host);
  const toast = createToast(host);
  const parts: SoundParts = { ctx, output, toast };
  let screen: Screen = 'main';
  let before: DmSound | null = null;

  // ---- The first row and the quick effects

  const stopAll = pressButton('Stop all', { icon: 'stop' }, oneAtATime(async () => {
    const result = await ctx.send({ name: 'sound.stopAll' });
    if (!result.ok) toast.say(errorText(result.error));
  }));
  stopAll.classList.add('snd-stop-all');
  const warningText = h('span', {});
  const warningButton = pressButton('', {}, oneAtATime(async () => {
    if (warning?.act === 'output') show('output');
    if (warning?.act !== 'table') return;
    const outputs = ctx.view()?.sound.outputs;
    for (const part of ['sounds', 'youtube'] as const) {
      if (outputs?.[part].where === 'other' && outputs[part].state === 'away') await chooseOutput(parts, part, 'table');
    }
    if (warningButton.hidden || warningBox.hidden) stopAll.focus({ preventScroll: true });
  }));
  const warningBox = h('div', { class: 'pn-warning snd-warning' }, icon('warn'), warningText, warningButton);
  let warning: Warning | null = null;

  const noQuick = h('p', { class: 'snd-nothing' },
    'No quick effects. Open an effect in the library and turn on Quick effect.');
  const places = Array.from({ length: SOUND_LIMITS.quick }, () => {
    let id = '';
    const words = h('span', { class: 'snd-quick-name' });
    const press = h('button', { type: 'button', class: 'snd-quick' }, words, icon('speaker'));
    ignoreHeldEnter(press);
    press.addEventListener('click', () => void playSound(parts, id));
    const element = h('li', {}, press);
    return {
      element,
      update(effect: DmSound['quick'][number] | undefined, isPlaying: boolean) {
        press.hidden = effect === undefined;
        // An empty place keeps the others where they are.
        element.toggleAttribute('data-empty', effect === undefined);
        if (effect) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', 'true');
        if (!effect) return;
        id = effect.id;
        setText(words, effect.name);
        press.setAttribute('aria-label', `${effect.name}, effect${effect.missing ? ', file missing' : ''}`);
        press.toggleAttribute('data-on', isPlaying);
        setOff(press, effect.missing || !canPlay(ctx, 'sounds'));
      },
    };
  });
  const quickList = h('ul', { class: 'snd-quick-list' }, ...places.map((p) => p.element));

  function updateQuick({ quick, effects }: DmSound): void {
    const last = Math.max(-1, ...quick.map((q) => q.place));
    places.forEach((place, i) => {
      const effect = quick.find((q) => q.place === i);
      place.element.hidden = i > last;
      place.update(effect, effect !== undefined && effects.includes(effect.id));
    });
    noQuick.hidden = quick.length > 0;
    quickList.hidden = quick.length === 0;
  }

  // ---- The screens

  const playing = createPlaying(parts);
  const store = createSoundStore(ctx, () => update());
  const library = createLibrary(parts, store, {
    add() {
      add.open(library.group());
      show('add');
    },
    edit(id) {
      const sound = store.get(id);
      if (!sound) return;
      edit.open(sound);
      show('edit');
    },
  });
  const playsOnText = h('span', {});
  const playsOn = h('button', { type: 'button', class: 'pn-row snd-plays-on' }, icon('screen'),
    h('span', { class: 'pn-row-text' }, playsOnText), icon('next'));
  playsOn.addEventListener('click', () => show('output'));

  const outputs = createOutputScreen(parts, () => {
    show('main');
    playsOn.focus();
  });
  const edit = createEditScreen(parts, store, (id) => {
    show('main');
    library.focusEdit(id);
  }, (name) => {
    show('main');
    library.heading.focus();
    toast.say(`"${name}" deleted.`);
  });
  const add = createAddScreen(parts, store, () => {
    show('main');
    library.addButton.focus();
  }, (group, text) => {
    library.showGroup(group);
    if (screen === 'add') {
      const isHere = isOnScreen(add.element);
      show('main');
      if (isHere) library.heading.focus();
    }
    toast.say(text);
  });
  const main = h('div', {}, h('div', { class: 'snd-top' }, h('h2', { tabindex: -1 }, 'Sound'), stopAll), warningBox,
    h('section', { class: 'snd-effects' }, h('h3', {}, 'Quick effects'), quickList, noQuick),
    playing.element, playsOn, library.element);

  function show(next: Screen): void {
    if (screen === 'edit' && next !== 'edit') edit.leave();
    screen = next;
    host.scrollTop = 0;
    main.hidden = next !== 'main';
    edit.element.hidden = next !== 'edit';
    add.element.hidden = next !== 'add';
    outputs.element.hidden = next !== 'output';
    if (next === 'edit') edit.heading.focus();
    if (next === 'add') add.heading.focus();
    if (next === 'output') outputs.heading.focus();
    update();
  }

  // ---- What the server says

  /** Says what has changed since the last view, whichever device did it. Effects are left out: they would talk over the game. */
  function tell(was: DmSound, now: DmSound): void {
    if (was.outputs.sounds.where === 'here' && now.outputs.sounds.where === 'other') {
      toast.say('Sound now plays on another device.');
    } else if (was.outputs.youtube.where === 'here' && now.outputs.youtube.where === 'other') {
      toast.say('YouTube now plays on another device.');
    } else if (outputWords(was) !== outputWords(now)) {
      announce(outputWords(now));
    }
    if (now.stopped && !was.stopped) {
      announce('All sound stopped.');
      return;
    }
    const words: string[] = [];
    const isReplaced = was.video !== null && now.video !== null && was.video.soundId !== now.video.soundId;
    if (was.video && isReplaced) {
      const text = `"${was.video.name}" stopped. Only one YouTube video can play at a time.`;
      toast.say(text);
      words.push(text);
    }
    const old = rowsOf(was);
    const current = rowsOf(now);
    for (const row of current) {
      const { state } = old.find((r) => r.playId === row.playId) ?? {};
      if (row.state === state) continue;
      if (row.state === 'playing') words.push(`${row.name} is playing.`);
      else if (row.state === 'failed') words.push(`${row.name}: ${stateWords(row, row === now.video, now)}`);
    }
    const hasMusic = now.music !== null || now.video?.group === 'music';
    for (const row of old) {
      if (current.some((r) => r.playId === row.playId)) continue;
      if ((row === was.video && isReplaced) || (row === was.music && hasMusic)) continue;
      words.push(`${row.name} stopped.`);
    }
    if (words.length > 0) announce(words.join(' '));
  }

  function updateWarning(sound: DmSound, tableCount: number): void {
    warning = isTesting(ctx) ? { text: NOT_IN_TEST, act: null } : warningFor(sound, tableCount);
    warningBox.hidden = warning === null;
    setText(warningText, warning?.text ?? '');
    warningButton.hidden = !warning?.act;
    setText(warningButton.lastElementChild ?? warningButton,
      warning?.act === 'table' ? 'Play on the table computer' : 'Plays on');
    setOff(warningButton, !canPress(ctx));
  }

  function update(): void {
    const view = ctx.view();
    host.classList.toggle('pn-waiting', !view);
    if (!view) {
      before = null;
      return;
    }
    const { sound } = view;
    if (before && before !== sound) tell(before, sound);
    before = sound;
    setOff(stopAll, !canPress(ctx));
    updateWarning(sound, view.tableCount);
    updateQuick(sound);
    playing.update(sound);
    setText(playsOnText, outputWords(sound));
    library.update();
    outputs.update();
    add.update();
    if (screen === 'edit') {
      store.load();
      if (!edit.update()) {
        show('main');
        library.heading.focus();
        toast.say(errorText('unknown-sound'));
      }
    }
  }

  host.append(main, edit.element, add.element, outputs.element, toast.element);
  show('main');
  onWidth(update);
  ctx.onChange(update);

  return {
    shown() {
      host.scrollTop = 0;
      update();
    },
    left: edit.leave,
  };
}
