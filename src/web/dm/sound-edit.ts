/** One sound: its name, group and tags, how it plays, and listening to it on this device only. */
import { cleanName } from '../../shared/parse.ts';
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { Command, SoundGroup, SoundInfo } from '../../shared/protocol.ts';
import { announce, ask, setText } from './dom.ts';
import { choice, errorLine, errorText, h, oneAtATime, pressButton, screenTitle, setIcon, tidy, toggle, uid } from './panel-ui.ts';
import type { SoundStore } from './sound-library.ts';
import { cannotPlay } from './sound-playing.ts';
import {
  allowVideo, canPress, clock, fileMissing, GROUPS, isTesting, NOT_IN_TEST, packName, rowsOf, setOff, tableBox, volumeControl,
} from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';
import { scenesWithSound } from './scene-words.ts';
import { nameField, readTags, tagsField } from './sound-add.ts';
import { effectTooLong, NO_NAME } from './upload.ts';

const LOWEST = 10;
const STOPS = 'It is playing now and will stop.';

export interface EditScreen {
  element: HTMLElement; heading: HTMLElement;
  open(sound: SoundInfo): void;
  /** Stops listening. */
  leave(): void;
  /** False when the sound is gone. */
  update(): boolean;
}

export function createEditScreen(
  parts: SoundParts, store: SoundStore, back: (id: string) => void, deleted: (name: string) => void,
): EditScreen {
  const { ctx } = parts;
  let sound: SoundInfo | null = null;

  const title = screenTitle('', 'Sound', () => {
    if (sound) back(sound.id);
  });
  const about = h('p', { class: 'pn-detail' });
  const missing = h('p', { class: 'pn-error' });
  const testing = h('p', { class: 'pn-warning' }, NOT_IN_TEST);

  // ---- On Save

  const name = nameField();
  const group = choice<SoundGroup>('Group', GROUPS, 'pn-segments', () => {
    setText(saveError, '');
    setText(saved, '');
    drawWillStop();
  });
  const effectChoice = group.inputs[2]?.closest('label');
  const willStop = h('p', { class: 'pn-hint' });
  const tags = tagsField();
  for (const field of [name, tags]) field.input.addEventListener('input', () => setText(saved, ''));
  const saveError = errorLine();
  const saved = h('p', { class: 'pn-hint snd-saved' });
  const save = pressButton('Save', { icon: 'save', look: 'primary', submit: true });
  const form = h('form', { novalidate: true }, name.box, h('div', {}, group.element, willStop), tags.box, saveError,
    h('div', { class: 'pn-actions' }, saved, save));
  const saveEdit = oneAtATime(async () => {
    if (!sound || !canPress(ctx)) return;
    const { id, durationMs } = sound;
    const text = cleanName(tidy(name.input.value), SOUND_LIMITS.name);
    const newTags = readTags(tags);
    setText(saveError, '');
    if (text === null) {
      name.fail(NO_NAME);
      name.input.focus();
      return;
    }
    if (!newTags) return;
    const change = { group: group.value(), tags: newTags };
    const result = await ctx.send({ name: 'sound.edit', soundId: id, text, ...change });
    if (sound?.id !== id) return;
    if (!result.ok) {
      setText(saveError, errorText(result.error, {
        'bad-name': NO_NAME, ...(durationMs === null ? {} : { 'too-long': effectTooLong(durationMs) }),
      }));
      return;
    }
    // Trimmed as the server did it, unless the DM typed on meanwhile.
    if (tidy(name.input.value) === text) name.input.value = text;
    const isSameGroup = sound.group === change.group;
    store.patch(id, { name: text, ...change, ...(isSameGroup ? {} : { quick: null }) });
    setText(saved, 'Saved.');
    announce('Saved.');
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveEdit();
  });

  const isPlaying = (): boolean => {
    const now = ctx.view()?.sound;
    return now !== undefined && sound !== null
      && (rowsOf(now).some((r) => r.soundId === sound?.id) || now.effects.includes(sound.id));
  };
  function drawWillStop(): void {
    setText(willStop, sound && group.value() !== sound.group && isPlaying() ? STOPS : '');
  }

  // ---- At once

  const changeError = errorLine();
  async function apply(cmd: Command, change: Partial<SoundInfo>): Promise<boolean> {
    if (!sound) return false;
    const { id } = sound;
    setText(changeError, '');
    const result = await ctx.send(cmd);
    if (result.ok) store.patch(id, change);
    else if (sound?.id === id) setText(changeError, errorText(result.error));
    return result.ok;
  }
  const own = volumeControl('Volume of this sound', LOWEST, 'Volume of this sound', async (volume) => {
    if (sound) await apply({ name: 'sound.own', soundId: sound.id, volume }, { volume });
  });
  const loop = toggle('Loop', async (on) => {
    if (sound) await apply({ name: 'sound.loop', soundId: sound.id, loop: on }, { loop: on });
  });
  const quick = toggle('Quick effect', async (on) => {
    if (!sound || !(await apply({ name: 'sound.quick', soundId: sound.id, on }, {}))) return;
    const place = ctx.view()?.sound.quick.find((q) => q.id === sound?.id)?.place ?? 0;
    store.patch(sound.id, { quick: on ? place : null });
  });

  const onTable = tableBox(async (on) => {
    if (!sound) return;
    const { id } = sound;
    if (!on) await allowVideo(parts); // it may be playing, and come here
    if (sound?.id === id) await apply({ name: 'sound.onTable', soundId: id, on }, { onTable: on });
  });

  // ---- Listening

  const audio = new Audio();
  audio.preload = 'none';
  let listening = false;
  const listen = pressButton('Listen on this device', { icon: 'play' }, () => {
    if (listening) stopListening();
    else void startListening();
  });
  const youtube = h('a', { class: 'pn-button', target: '_blank', rel: 'noreferrer' }, 'Open on YouTube');
  const listenError = errorLine();
  function drawListen(): void {
    setText(listen.lastElementChild ?? listen, listening ? 'Stop listening' : 'Listen on this device');
    const picture = listen.querySelector('svg');
    if (picture) setIcon(picture, listening ? 'stop' : 'play');
  }
  function stopListening(): void {
    if (!listening) return;
    listening = false;
    audio.pause();
    audio.removeAttribute('src');
    drawListen();
  }
  async function startListening(): Promise<void> {
    if (!sound) return;
    const { id } = sound;
    setText(listenError, '');
    listening = true;
    drawListen();
    audio.src = `/api/sounds/${encodeURIComponent(id)}/file`;
    // Loudness as heard, like the volumes of the output device.
    audio.volume = (sound.volume / 100) ** 2;
    try {
      await audio.play();
    } catch {
      // Stopping while it still loads ends up here too.
      if (listening && sound?.id === id) listenFailed();
    }
  }
  function listenFailed(): void {
    stopListening();
    if (sound) setText(listenError, cannotPlay(sound.name));
  }
  audio.addEventListener('ended', stopListening);
  audio.addEventListener('error', () => {
    if (listening) listenFailed();
  });

  const remove = pressButton('Delete', { icon: 'remove', look: 'danger' }, oneAtATime(async () => {
    if (!sound) return;
    const { id, name: gone, pack } = sound;
    const inScenes = scenesWithSound(ctx.view(), id);
    const undo = pack === null ? 'This cannot be undone.' : 'You can put it back from Sound packs. Your changes to it will be lost.';
    const question = `Delete "${gone}"? ${undo}${isPlaying() ? ` ${STOPS}` : ''}${inScenes && ` ${inScenes}`}`;
    if (!(await ask(question, 'Keep', 'Delete')) || sound?.id !== id) return;
    const result = await ctx.send({ name: 'sound.delete', soundId: id });
    if (sound?.id !== id) return;
    if (result.ok) {
      stopListening();
      sound = null;
      deleted(gone);
    } else {
      setText(removeError, errorText(result.error));
    }
  }));
  const removeError = errorLine();

  const loopHint = h('p', { class: 'pn-hint', id: uid() }, 'When off, it plays once and then stops.');
  loop.element.setAttribute('aria-describedby', loopHint.id);
  const loopBox = h('div', {}, loop.element, loopHint);
  const element = h('div', {}, title.element, about, missing, testing, form,
    h('div', { class: 'snd-more' },
      h('div', { class: 'snd-own' },
        h('div', { class: 'snd-line' }, h('span', { class: 'snd-label', 'aria-hidden': 'true' }, 'Volume of this sound'),
          own.element),
        h('p', { class: 'pn-hint' }, 'Turn this down if it is louder than your other sounds.')),
      onTable.element, loopBox, quick.element, changeError,
      h('div', { class: 'pn-actions' }, listen, youtube, remove), listenError, removeError));

  function fill(now: SoundInfo, before: SoundInfo | null): void {
    // What was typed stays; the rest follows changes made on another device.
    if (!before || name.input.value === before.name) name.input.value = now.name;
    if (!before || tags.input.value === before.tags.join(', ')) tags.input.value = now.tags.join(', ');
    if (!before || group.value() === before.group) group.set(now.group);
  }

  function update(): boolean {
    const now = sound && store.get(sound.id);
    if (!now) return false;
    fill(now, sound);
    sound = now;
    const off = !canPress(ctx);
    const isVideo = now.videoId !== null;
    setText(title.heading, now.name);
    setText(about, [now.durationMs === null ? 'YouTube' : clock(now.durationMs), now.pack === null ? '' : packName(now.pack)]
      .filter(Boolean).join(' · '));
    missing.hidden = !now.missing;
    setText(missing, fileMissing(now.pack));
    testing.hidden = !isTesting(ctx);
    if (effectChoice) effectChoice.hidden = isVideo;
    own.set(now.volume, off);
    onTable.set(now.onTable, off);
    onTable.element.hidden = !isVideo;
    loop.set(now.loop);
    loopBox.hidden = now.group !== 'music';
    quick.set(now.quick !== null);
    quick.element.hidden = now.group !== 'effect';
    listen.hidden = isVideo;
    youtube.hidden = !isVideo;
    if (isVideo) youtube.href = `https://www.youtube.com/watch?v=${now.videoId}`;
    for (const b of [save, loop.element, quick.element, remove]) setOff(b, off);
    setOff(listen, !listening && (off || now.missing));
    drawWillStop();
    return true;
  }

  return {
    element, heading: title.heading, leave: stopListening, update,
    open(next) {
      sound = next;
      fill(next, null);
      for (const field of [name, tags]) field.fail('');
      for (const line of [saved, saveError, changeError, listenError, removeError]) setText(line, '');
      drawListen();
      update();
    },
  };
}
