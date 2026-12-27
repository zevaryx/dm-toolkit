/** The Plays on screen: which device plays the sounds, and where videos play. */
import { setText } from './dom.ts';
import { choice, h, isWide, screenTitle, uid } from './panel-ui.ts';
import { canPress, chooseOutput, isTesting, laptopButton, NOT_IN_TEST, setOff } from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';

export interface OutputScreen { element: HTMLElement; heading: HTMLElement; update(): void }

const LAPTOP = { here: 'Now: this device.', other: 'Now: another DM device.', none: 'Now: no laptop is open.' };

/** Safari on an iPad calls itself a Mac. */
const isIPad = (): boolean => /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;

export function createOutputScreen(parts: SoundParts, back: () => void): OutputScreen {
  const { ctx } = parts;
  const title = screenTitle('Plays on', 'Sound', back);
  const testing = h('p', { class: 'pn-warning' }, NOT_IN_TEST);

  let sending = 0;
  const pick = choice<'table' | 'here'>('Sounds',
    [{ value: 'table', text: 'Table computer' }, { value: 'here', text: 'This device' }], 'pn-segments', (to) => {
      sending += 1;
      void chooseOutput(parts, to).then(() => {
        sending -= 1;
        update();
      });
    }, 'click'); // choosing the table computer again gives the place of one that is away to another
  const other = h('p', { class: 'snd-other' }, 'Now: another DM device.');
  const locks = h('p', { class: 'pn-hint', id: uid() }, 'Sound on this phone stops when it locks. The table computer keeps playing.');
  pick.element.setAttribute('aria-describedby', locks.id);

  const youtube = h('h3', { tabindex: -1 }, 'YouTube');
  const laptop = h('p', { class: 'snd-other' });
  const here = laptopButton(parts, () => youtube.focus({ preventScroll: true }));
  const volume = h('p', { class: 'pn-hint' }, 'Use the iPad\'s own buttons for YouTube volume.');
  volume.hidden = !isIPad();

  function update(): void {
    const outputs = ctx.view()?.sound.outputs;
    if (!outputs) return;
    testing.hidden = !isTesting(ctx);
    const { sounds: { where }, laptop: { where: videosOn } } = outputs;
    if (sending === 0) pick.set(where === 'other' ? null : where);
    other.hidden = where !== 'other';
    for (const input of pick.inputs) input.disabled = !canPress(ctx);
    locks.hidden = isWide();
    setText(laptop, LAPTOP[videosOn]);
    here.hidden = !isWide() || videosOn === 'here';
    setOff(here, !canPress(ctx));
  }
  return {
    element: h('div', {}, title.element, testing, h('section', {}, pick.element, other, locks),
      h('section', {}, youtube,
        h('p', {}, 'Videos play on your laptop. Tick Show on the table for a video to play it there instead.'),
        laptop, here, volume)),
    heading: title.heading, update,
  };
}
