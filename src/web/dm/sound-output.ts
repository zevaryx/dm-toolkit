/** The Plays on screen: which device plays the sounds, and which one YouTube. */
import { setText } from './dom.ts';
import { choice, h, isWide, screenTitle, uid } from './panel-ui.ts';
import { canPress, chooseOutput, isTesting, NOT_IN_TEST } from './sound-parts.ts';
import type { Part, SoundParts } from './sound-parts.ts';

export interface OutputScreen { element: HTMLElement; heading: HTMLElement; update(): void }

/** Safari on an iPad calls itself a Mac. */
const isIPad = (): boolean => /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;

export function createOutputScreen(parts: SoundParts, back: () => void): OutputScreen {
  const { ctx } = parts;
  const title = screenTitle('Plays on', 'Sound', back);
  const testing = h('p', { class: 'pn-warning' }, NOT_IN_TEST);

  function part(name: Part, legend: string) {
    let sending = 0;
    const pick = choice<'table' | 'here'>(legend,
      [{ value: 'table', text: 'Table computer' }, { value: 'here', text: 'This device' }], 'pn-segments', (to) => {
        sending += 1;
        void chooseOutput(parts, name, to).then(() => {
          sending -= 1;
          update();
        });
      }, 'click'); // choosing the table computer again gives the place of one that is away to another
    const other = h('p', { class: 'snd-other' }, 'Now: another DM device.');
    const hints = h('div', { id: uid() });
    pick.element.setAttribute('aria-describedby', hints.id);
    return {
      element: h('section', {}, pick.element, other, hints),
      update(texts: string[], canBeHere: boolean) {
        const where = ctx.view()?.sound.outputs[name].where ?? 'table';
        if (sending === 0) pick.set(where === 'other' ? null : where);
        other.hidden = where !== 'other';
        for (const input of pick.inputs) {
          input.disabled = !canPress(ctx) || (input.value === 'here' && where !== 'here' && !canBeHere);
        }
        while (hints.childElementCount < texts.length) hints.append(h('p', { class: 'pn-hint' }));
        [...hints.children].forEach((hint, i) => setText(hint, texts[i] ?? ''));
      },
    };
  }
  const sounds = part('sounds', 'Sounds');
  const youtube = part('youtube', 'YouTube');

  function update(): void {
    testing.hidden = !isTesting(ctx);
    sounds.update(isWide() ? [] : ['Sound on this phone stops when it locks. The table computer keeps playing.'], true);
    youtube.update([
      isWide() ? '' : 'Needs a wider screen, such as a laptop.',
      'If the video goes black or stutters at the table, open this page on your laptop and choose This device.',
      isIPad() ? 'Use the iPad\'s own buttons for YouTube volume.' : '',
    ].filter(Boolean), isWide());
  }
  return {
    element: h('div', {}, title.element, testing, sounds.element, youtube.element), heading: title.heading, update,
  };
}
