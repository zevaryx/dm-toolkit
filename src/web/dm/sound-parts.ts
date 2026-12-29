/** What the screens of the Sound tab share. */
import type { DmSound, OutputInfo, OutputState, PlayingRow, SoundGroup } from '../../shared/protocol.ts';
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import { SOUND_PACKS } from '../../shared/sound-packs.ts';
import type { Output } from '../common/output.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { createNote, errorText, h, isWide, NOT_SENT, oneAtATime, pressButton, uid } from './panel-ui.ts';
import type { Note } from './panel-ui.ts';

export const GROUPS: readonly { value: SoundGroup; text: string }[] = [
  { value: 'music', text: 'Music' }, { value: 'ambience', text: 'Ambience' }, { value: 'effect', text: 'Effects' },
];
export const NOT_IN_TEST = 'Not available during the load test.';
export const LIBRARY_FULL = `The library is full (${SOUND_LIMITS.sounds} sounds).`;
export const NO_ROOM = `No room. ${LIBRARY_FULL}`;
const TOAST_MS = 8000;
const VOLUME_STEP = 10;
const HOLD_MS = 400;
const REPEAT_MS = 250;
const SAY_MS = 600;

export interface SoundParts { ctx: DmContext; output: Output; toast: Note }

export const isTesting = (ctx: DmContext): boolean => ctx.view()?.activity.kind === 'test';
export const canPress = (ctx: DmContext): boolean => ctx.live() && !isTesting(ctx);
/** For all but YouTube. A video can always be pressed, and the answer says what is missing. */
export const canPlay = (ctx: DmContext): boolean =>
  canPress(ctx) && ctx.view()?.sound.outputs.sounds.state === 'ready';

export const countSounds = (count: number): string => `${count} ${count === 1 ? 'sound' : 'sounds'}`;
export const putBackWords = ({ added = 0, notAdded = 0 }: { added?: number; notAdded?: number }): string =>
  `${countSounds(added)} put back.${notAdded > 0 ? ` ${notAdded} did not fit. ${LIBRARY_FULL}` : ''}`;

/** False for the sounds of a pack that is off. The list has them too. */
export const isPackOn = (ctx: DmContext, { pack }: { pack: string | null }): boolean =>
  pack === null || (ctx.view()?.sound.packs.some(({ id, on }) => id === pack && on) ?? false);
export const packName = (packId: string): string => SOUND_PACKS.find(({ id }) => id === packId)?.name ?? '';
/** Why a sound has no file, and what helps. */
export const fileMissing = (pack: string | null): string =>
  (pack === null ? errorText('file-missing') : 'File missing. Update or reinstall the app.');

/** Everything that plays without ending by itself. */
export const rowsOf = ({ music, ambience, video }: DmSound): PlayingRow[] =>
  [music, ...ambience, video].filter((row) => row !== null);

/** As in "2:05". */
export function clock(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Off, but it keeps the focus: a short loss of the connection must not send the keyboard elsewhere. */
export function setOff(button: HTMLElement, off: boolean): void {
  if (off) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}
export const isOff = (button: HTMLElement): boolean => button.getAttribute('aria-disabled') === 'true';
export function stopOffPresses(host: HTMLElement): void {
  host.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('[aria-disabled="true"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
}

/** A note over the bottom of the panel, which moves nothing and goes by itself. */
export function createToast(host: HTMLElement): Note {
  const note = createNote(host);
  let timer = 0;
  const clear = (): void => {
    window.clearTimeout(timer);
    note.clear();
  };
  return {
    element: note.element,
    say(text) {
      clear();
      note.say(text);
      timer = window.setTimeout(note.clear, TOAST_MS);
    },
    clear,
  };
}

/** Why the table is not heard. */
export const tableProblem = (state: OutputState, what: 'Sound' | 'YouTube', unheard: string): string =>
  (state === 'away' ? `The table computer is not connected. ${unheard}`
    : `${what} is blocked at the table. Press Start session there.`);
export const NO_YOUTUBE = 'YouTube cannot be heard.';

/** Why a video, or what it is part of, did not start. */
export function videoError(ctx: DmContext, error: Parameters<typeof errorText>[0]): string {
  const table = ctx.view()?.sound.outputs.table;
  return errorText(error, table && table !== 'ready' ? { 'no-output': tableProblem(table, 'YouTube', NO_YOUTUBE) } : {});
}

/** Call inside a tap that may start a video on this laptop: only then may its browser play it. */
export async function allowVideo({ output }: SoundParts): Promise<void> {
  if (isWide()) await output.unlock();
}

/** Sends the tap. A tap without an answer is given up after the time in which the server would drop it. */
export async function playSound(parts: SoundParts, soundId: string, video: { onTable: boolean } | null = null): Promise<void> {
  const { ctx, toast } = parts;
  if (video?.onTable === false) await allowVideo(parts);
  let gaveUp = false;
  const timer = window.setTimeout(() => {
    gaveUp = true;
    toast.say(NOT_SENT);
  }, SOUND_LIMITS.lateMs);
  const result = await ctx.send({ name: 'sound.play', soundId, at: ctx.serverNow() });
  window.clearTimeout(timer);
  if (!result.ok) {
    const text = video ? videoError(ctx, result.error) : errorText(result.error);
    if (!gaveUp || text !== NOT_SENT) toast.say(text);
  } else if (gaveUp) {
    toast.clear();
  }
}

export interface VolumeControl { element: HTMLElement; set(volume: number, off: boolean): void }

/** Minus, the level and plus. A held button repeats; the last level wins if the connection is slow. */
export function volumeControl(
  name: string, min: number, spoken: string, send: (volume: number) => Promise<void>,
): VolumeControl {
  const level = h('span', { class: 'snd-level' });
  let known = 100;
  let wanted: number | null = null;
  let sending = false;
  let usable = true;
  let sayTimer = 0;

  const words = (volume: number): string => (volume === 0 ? 'Off' : `${volume}%`);
  const now = (): number => wanted ?? known;
  function draw(): void {
    setText(level, words(now()));
    setOff(down, !usable || now() <= min);
    setOff(up, !usable || now() >= 100);
  }
  async function push(): Promise<void> {
    if (sending) return;
    sending = true;
    for (;;) {
      const sent = now();
      await send(sent);
      if (now() === sent) break;
    }
    sending = false;
    wanted = null;
    draw();
  }
  function step(by: number): void {
    wanted = Math.min(100, Math.max(min, now() + by));
    draw();
    window.clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => announce(`${spoken} ${words(now())}`), SAY_MS);
    void push();
  }

  function stepButton(by: number, icon: 'minus' | 'add', label: string): HTMLButtonElement {
    const b = pressButton('', { icon });
    b.setAttribute('aria-label', label);
    let timer = 0;
    let held = false;
    let lastKey = -Infinity;
    const stop = (): void => window.clearTimeout(timer);
    const again = (): void => {
      if (isOff(b)) return;
      held = true;
      step(by);
      timer = window.setTimeout(again, REPEAT_MS);
    };
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      stop();
      held = false;
      timer = window.setTimeout(again, HOLD_MS);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) b.addEventListener(type, stop);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.repeat) return;
      if (e.timeStamp - lastKey < REPEAT_MS) e.preventDefault();
      else lastKey = e.timeStamp;
    });
    // A step on the click, not on the touch: a finger that starts to scroll here changes nothing.
    b.addEventListener('click', () => {
      if (!held) step(by);
      held = false;
    });
    return b;
  }
  const down = stepButton(-VOLUME_STEP, 'minus', `${name} down`);
  const up = stepButton(VOLUME_STEP, 'add', `${name} up`);
  return {
    element: h('div', { class: 'snd-volume', role: 'group', 'aria-label': name }, down, level, up),
    set(volume, off) {
      known = volume;
      usable = !off;
      draw();
    },
  };
}

const WHERE: Record<OutputInfo['where'], string> = {
  table: 'Table computer', here: 'This device', other: 'Another DM device',
};
export const outputWords = ({ outputs: { sounds } }: DmSound): string => `Plays on: ${WHERE[sounds.where]}`;

/** Call inside the tap: only then may this device's browser start to play. */
export async function chooseOutput({ ctx, output, toast }: SoundParts, to: 'table' | 'here'): Promise<void> {
  if (to === 'here') await output.unlock();
  const result = await ctx.send({ name: 'sound.output', to });
  if (!result.ok) toast.say(errorText(result.error));
}

/** Makes this device the laptop. `pressed` follows when it is. */
export function laptopButton(parts: SoundParts, pressed: () => void): HTMLButtonElement {
  return pressButton('Play YouTube on this device', { icon: 'screen' }, oneAtATime(async () => {
    await allowVideo(parts);
    const result = await parts.ctx.send({ name: 'sound.laptop' });
    if (result.ok) pressed();
    else parts.toast.say(errorText(result.error));
  }));
}

export interface TableBox { element: HTMLElement; isOn(): boolean; set(on: boolean, off?: boolean): void }

/** The checkbox that shows a video on the table. With `change` it is applied at once. */
export function tableBox(change?: (on: boolean) => Promise<void>): TableBox {
  const hint = h('p', { class: 'pn-hint', id: uid() }, 'Players can then see the video and its title.');
  const input = h('input', { type: 'checkbox', 'aria-describedby': hint.id });
  let known = false;
  let sending = false;
  input.addEventListener('change', async () => {
    if (!change || sending) return;
    sending = true;
    let sent: boolean;
    do { // the last choice wins if the connection is slow
      sent = input.checked;
      await change(sent);
    } while (sent !== input.checked);
    sending = false;
    input.checked = known;
  });
  return {
    element: h('div', { class: 'snd-table-box' }, h('label', { class: 'pn-check' }, input, h('span', {}, 'Show on the table')), hint),
    isOn: () => input.checked,
    set(on, off = false) {
      known = on;
      if (!sending) input.checked = on;
      setOff(input, off);
    },
  };
}
