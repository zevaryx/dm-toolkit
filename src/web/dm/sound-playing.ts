/** What is playing now, its volumes, and what can be done when something does not play. */
import { originAt } from '../../shared/player-origin.ts';
import type { DmSound, PlayingRow, ScreenCorner, SoundGroup } from '../../shared/protocol.ts';
import { announce, setText } from './dom.ts';
import { errorText, h, isWide, keyedList, oneAtATime, pressButton } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import {
  allowVideo, canPress, laptopButton, playSound, setOff, tableBox, videoError, volumeControl,
} from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';

type Video = NonNullable<DmSound['video']>;
interface Item { id: string; row: PlayingRow; video: Video | null }

const CORNERS: readonly ScreenCorner[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
const cornerWords = (corner: ScreenCorner): string => `Video: ${corner.replace('-', ' ')}`;

const playerPort = (): string => new URL(originAt(location.protocol, location.host, 1)).port;

/** What a playing row says besides its name. Empty while all is well. */
export function stateWords({ state, why, name }: PlayingRow, video: Video | null, { outputs }: DmSound): string {
  const isVideo = video !== null;
  const isAtTable = video ? video.onTable : outputs.sounds.where === 'table';
  switch (state) {
    case 'playing': return '';
    case 'starting': return isVideo ? 'Starting YouTube…' : 'Starting…';
    case 'paused': return isVideo ? 'Paused at the player.' : 'Paused.';
    case 'waiting':
      return isAtTable ? 'Waiting for the table computer' : isVideo ? 'Waiting for your laptop' : 'Waiting for the DM device';
    case 'blocked':
      if (video && !isAtTable && !outputs.laptop.ready) return errorText('laptop-blocked');
      return isVideo ? 'Press play on the video, on the screen where it plays.' : 'Sound is blocked there.';
    case 'failed': break;
  }
  switch (why) {
    case 'missing': return errorText('file-missing');
    case 'no-embed': return errorText('video-no-embed');
    case 'gone': return errorText('video-gone');
    case 'no-internet':
      return 'Cannot reach YouTube. Check the internet on the device that plays it. Your other sounds still work.';
    case 'no-player':
      return `The video player could not load. Allow port ${playerPort()} in the firewall of the computer running the app.`;
    case 'stuck': return 'The video has stopped to load.';
    case 'not-started': case 'player-error': return 'The video did not start.';
    case 'cannot-play': return cannotPlay(name);
    default: return isVideo ? 'The video did not start.' : `"${name}" could not be loaded. Try again.`;
  }
}
export const cannotPlay = (name: string): string =>
  `This device cannot play "${name}". Save it as MP3 and upload it again.`;

const canTryAgain = ({ state, why }: PlayingRow, isVideo: boolean): boolean =>
  state === 'failed' && (isVideo ? why !== 'gone' && why !== 'no-embed' : why === null);

export interface Playing { element: HTMLElement; update(sound: DmSound): void }

export function createPlaying(parts: SoundParts): Playing {
  const { ctx, toast } = parts;
  /** The hint about ads is shown with this video only. */
  let firstVideo: string | null = null;

  function playingRow(first: Item, heading: HTMLElement): Row<Item> {
    const { id: playId } = first;
    let item = first;
    const name = h('span', { class: 'pn-name' });
    const state = h('span', { class: 'pn-detail' });
    const stop = pressButton('Stop', { icon: 'stop' }, oneAtATime(async () => {
      const result = await ctx.send({ name: 'sound.stop', playId });
      if (result.ok) heading.focus({ preventScroll: true });
      else toast.say(errorText(result.error));
    }));
    const again = pressButton('', { icon: 'again' }, oneAtATime(async () => {
      if (item.video) {
        if (!item.video.onTable) await allowVideo(parts);
        const result = await ctx.send({ name: 'sound.again' });
        if (!result.ok) toast.say(videoError(ctx, result.error));
      } else {
        await playSound(parts, item.row.soundId);
      }
      // A new play has a new row.
      if (!element.isConnected) heading.focus({ preventScroll: true });
      else if (again.hidden) stop.focus({ preventScroll: true });
    }));
    const here = laptopButton(parts, () => {
      if (here.hidden) stop.focus({ preventScroll: true });
    });
    const orLaptop = h('p', { class: 'pn-hint' }, 'Or untick Show on the table to play it on your laptop.');
    const onTable = tableBox(async (on) => {
      if (!on) await allowVideo(parts); // it may come here
      const result = await ctx.send({ name: 'sound.onTable', soundId: item.row.soundId, on });
      if (!result.ok) toast.say(errorText(result.error));
    });
    const place = h('span', { class: 'pn-detail' });
    const move = pressButton('Move video', { icon: 'corners' }, oneAtATime(async () => {
      if (!item.video) return;
      const corner = CORNERS[(CORNERS.indexOf(item.video.corner) + 1) % CORNERS.length] ?? 'bottom-right';
      const result = await ctx.send({ name: 'sound.corner', corner });
      if (result.ok) announce(cornerWords(corner));
      else toast.say(errorText(result.error));
    }));
    const placeLine = h('div', { class: 'snd-place' }, place, move);
    const ads = h('p', { class: 'pn-hint' }, 'YouTube may show an ad. Skip it on the video itself.');
    const actions = h('div', { class: 'pn-actions' }, again, here);
    const element = h('li', { class: 'snd-playing' },
      h('div', { class: 'snd-playing-main' }, h('span', { class: 'pn-row-text' }, name, state), stop),
      actions, orLaptop, onTable.element, placeLine, ads);
    return {
      element,
      update(now) {
        item = now;
        const { row, video } = now;
        const sound = ctx.view()?.sound;
        if (!sound) return;
        const off = !canPress(ctx);
        const atTable = video?.onTable === true;
        const hasFailed = row.state === 'failed';
        setText(name, row.name);
        const words = stateWords(row, video, sound);
        setText(state, words);
        state.hidden = words === '';
        state.toggleAttribute('data-warn', hasFailed || row.state === 'blocked');
        stop.setAttribute('aria-label', `Stop ${row.name}`);
        const isPaused = video !== null && row.state === 'paused';
        setText(again.lastElementChild ?? again, isPaused ? 'Continue' : 'Try again');
        again.hidden = !isPaused && !canTryAgain(row, video !== null);
        here.hidden = !(video && !atTable && isWide() && sound.outputs.laptop.where !== 'here'
          && (hasFailed || row.state === 'waiting' || row.state === 'blocked'));
        orLaptop.hidden = !(atTable && hasFailed);
        onTable.element.hidden = video === null;
        onTable.set(atTable, off);
        actions.hidden = again.hidden && here.hidden;
        placeLine.hidden = !atTable;
        if (video) setText(place, cornerWords(video.corner));
        ads.hidden = video === null || playId !== firstVideo;
        for (const b of [stop, again, here, move]) setOff(b, off);
      },
    };
  }

  function block(group: SoundGroup, title: string, nothing: string) {
    const heading = h('h4', { tabindex: -1 }, title);
    const volume = volumeControl(`${title} volume`, 0, title, async (to) => {
      const result = await ctx.send({ name: 'sound.volume', group, volume: to });
      if (!result.ok) toast.say(errorText(result.error));
    });
    const list = h('ul', { class: 'pn-list' });
    const rows = keyedList<Item>(list, (item) => playingRow(item, heading));
    const empty = h('p', { class: 'snd-nothing' }, nothing);
    return {
      heading,
      element: h('div', { class: 'snd-block' }, h('div', { class: 'snd-block-head' }, heading, volume.element),
        nothing === '' ? null : list, nothing === '' ? null : empty),
      update(sound: DmSound, items: Item[]) {
        volume.set(sound.volumes[group], !canPress(ctx));
        rows.update(items);
        list.hidden = items.length === 0;
        empty.hidden = items.length > 0;
      },
    };
  }
  const music = block('music', 'Music', 'No music.');
  const ambience = block('ambience', 'Ambience', 'No ambience.');
  const effects = block('effect', 'Effects', '');

  const stopEffects = pressButton('Stop effects', { icon: 'stop' }, oneAtATime(async () => {
    const result = await ctx.send({ name: 'sound.stopEffects' });
    if (result.ok) effects.heading.focus({ preventScroll: true });
    else toast.say(errorText(result.error));
  }));
  const title = h('h3', { tabindex: -1 }, 'Playing');
  const bringBack = pressButton('Bring back', { icon: 'again' }, oneAtATime(async () => {
    await allowVideo(parts); // a video may be among them
    const result = await ctx.send({ name: 'sound.back' });
    if (result.ok) title.focus({ preventScroll: true });
    else toast.say(errorText(result.error));
  }));
  const stopped = h('div', { class: 'snd-stopped' }, h('span', {}, 'All sound stopped.'), bringBack);
  effects.element.append(stopEffects);

  return {
    element: h('section', { class: 'snd-now' }, title, stopped, music.element, ambience.element, effects.element),
    update(sound) {
      const { video } = sound;
      firstVideo ??= video?.playId ?? null;
      const item = (row: PlayingRow): Item => ({ id: row.playId, row, video: null });
      const videoFor = (group: SoundGroup): Item[] =>
        (video?.group === group ? [{ id: video.playId, row: video, video }] : []);
      music.update(sound, [...(sound.music ? [item(sound.music)] : []), ...videoFor('music')]);
      ambience.update(sound, [...sound.ambience.map(item), ...videoFor('ambience')]);
      effects.update(sound, []);
      // Its room is always kept, so that nothing moves when an effect starts.
      stopEffects.classList.toggle('snd-idle', sound.effects.length === 0);
      setOff(stopEffects, !canPress(ctx));
      stopped.hidden = !sound.stopped;
      bringBack.hidden = !sound.canBringBack;
      setOff(bringBack, !canPress(ctx));
    },
  };
}
