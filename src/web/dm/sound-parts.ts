/** What the screens of the Sound tab share. */
import type { DmSound, OutputInfo, PlayingRow, SoundGroup } from '../../shared/protocol.ts';
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { Output } from '../common/output.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { createNote, errorText, h, NOT_SENT, pressButton } from './panel-ui.ts';
import type { Note } from './panel-ui.ts';

export type Part = 'sounds' | 'youtube';
export const GROUPS: readonly { value: SoundGroup; text: string }[] = [
  { value: 'music', text: 'Music' }, { value: 'ambience', text: 'Ambience' }, { value: 'effect', text: 'Effects' },
];
export const NOT_IN_TEST = 'Not available during the load test.';
const TOAST_MS = 8000;
const VOLUME_STEP = 10;
const HOLD_MS = 400;
const REPEAT_MS = 250;
const SAY_MS = 600;

export interface SoundParts { ctx: DmContext; output: Output; toast: Note }

export const isTesting = (ctx: DmContext): boolean => ctx.view()?.activity.kind === 'test';
export const canPress = (ctx: DmContext): boolean => ctx.live() && !isTesting(ctx);
export const canPlay = (ctx: DmContext, part: Part): boolean =>
  canPress(ctx) && ctx.view()?.sound.outputs[part].state === 'ready';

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

/** Sends the tap. A tap without an answer is given up after the time in which the server would drop it. */
export async function playSound({ ctx, toast }: SoundParts, soundId: string): Promise<void> {
  let gaveUp = false;
  const timer = window.setTimeout(() => {
    gaveUp = true;
    toast.say(NOT_SENT);
  }, SOUND_LIMITS.lateMs);
  const result = await ctx.send({ name: 'sound.play', soundId, at: ctx.serverNow() });
  window.clearTimeout(timer);
  if (!result.ok) {
    const text = errorText(result.error);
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
export function outputWords({ outputs: { sounds, youtube } }: DmSound): string {
  return sounds.where === youtube.where ? `Plays on: ${WHERE[sounds.where]}`
    : `Sounds: ${WHERE[sounds.where]}. YouTube: ${WHERE[youtube.where]}.`;
}

/** Call inside the tap: only then may this device's browser start to play. */
export async function chooseOutput({ ctx, output, toast }: SoundParts, part: Part, to: 'table' | 'here'): Promise<boolean> {
  if (to === 'here') await output.unlock();
  const result = await ctx.send({ name: 'sound.output', part, to });
  if (!result.ok) toast.say(errorText(result.error));
  return result.ok;
}
