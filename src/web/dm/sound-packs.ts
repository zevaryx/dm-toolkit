/** Switching packs of built-in sounds on and off, each at once. */
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { PackState } from '../../shared/protocol.ts';
import { PACK_GROUPS } from '../../shared/sound-packs.ts';
import type { SoundPack } from '../../shared/sound-packs.ts';
import { announce, setText } from './dom.ts';
import { errorLine, errorText, h, pressButton, screenTitle, toggle, uid } from './panel-ui.ts';
import { canPress, countSounds, isTesting, LIBRARY_FULL, NO_ROOM, NOT_IN_TEST, putBackWords, setOff } from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';

const NOT_ADDED = `Not added. ${LIBRARY_FULL} Delete some first. Sounds in packs that are off count too.`;
const LOST = 'The connection was lost. Check this pack before you try again.';

/** How many of its sounds were deleted. */
const absent = ({ on, total, inLibrary }: PackState): number => (on ? total - inLibrary : 0);

/** The sentences under a pack. The first has no full stop if it is alone. */
function hintFor(pack: PackState): string {
  const { on, total, inLibrary, filesMissing, quickCount } = pack;
  const more = [
    filesMissing === 0 ? ''
      : `${filesMissing} ${filesMissing === 1 ? 'file is' : 'files are'} missing. Update or reinstall the app.`,
    on || quickCount === 0 ? ''
      : `${countSounds(quickCount)} ${quickCount === 1 ? 'stays' : 'stay'} in Quick effects. To remove ${quickCount === 1 ? 'it' : 'one'}, switch this pack on and edit it.`,
  ].filter(Boolean).join(' ');
  if (absent(pack) > 0) return `${inLibrary} of ${countSounds(total)} in your library.${more && ` ${more}`}`;
  return more ? `${countSounds(total)}. ${more}` : countSounds(total);
}

export interface PacksScreen { element: HTMLElement; heading: HTMLElement; open(): void; update(): void }

export function createPacksScreen({ ctx }: SoundParts, back: () => void): PacksScreen {
  const title = screenTitle('Sound packs', 'Sound', back);
  const testing = h('p', { class: 'pn-warning' }, NOT_IN_TEST);
  const used = h('p', { class: 'pn-detail' });

  function packRow({ id, name }: SoundPack): { element: HTMLElement; clear(): void; update(): void } {
    let working: 'adding' | 'other' | null = null;
    /** What came of the last press. It goes when the pack is changed again, also on another device. */
    let done = '';
    let doneFor = '';
    const hint = h('p', { class: 'pn-hint', id: uid() });
    const error = errorLine();
    const stateOf = (): PackState | undefined => ctx.view()?.sound.packs.find((pack) => pack.id === id);
    const mark = (): string => JSON.stringify([stateOf()?.on, stateOf()?.inLibrary]);

    function clear(): void {
      done = '';
      setText(error, '');
    }
    function show(text: string, isError: boolean): void {
      doneFor = mark();
      if (isError) setText(error, text);
      else done = text;
      update();
      if (!isError) announce(text);
    }
    /** One thing at a time for each pack. */
    async function work(what: 'adding' | 'other', run: () => Promise<void>): Promise<void> {
      if (working) return;
      clear();
      working = what;
      update();
      await run();
      working = null;
      update();
    }

    const control = toggle(name, (on) => work(on && stateOf()?.filled === false ? 'adding' : 'other', async () => {
      const result = await ctx.send({ name: 'sound.pack', packId: id, on });
      if (!result.ok) {
        show(errorText(result.error, { limit: NOT_ADDED, lost: LOST }), true);
        return;
      }
      const { added = 0, notAdded = 0 } = result;
      const state = stateOf();
      if (notAdded > 0) {
        show(`Added ${added} of ${countSounds(added + notAdded)}. ${LIBRARY_FULL} Delete some, then put back the rest.`, true);
      } else announce(on && state ? `${name} on. ${hintFor(state).replace(/\.?$/, '.')}` : `${name} ${on ? 'on' : 'off'}.`);
    }));
    control.element.setAttribute('aria-describedby', `${hint.id} ${error.id}`);
    const putBack = pressButton('Put back', { icon: 'again' }, () => void work('other', async () => {
      const result = await ctx.send({ name: 'sound.putBack', packId: id });
      if (!result.ok) show(errorText(result.error, { limit: NO_ROOM, lost: LOST }), true);
      else if (result.added) show(putBackWords(result), false);
    }));

    function update(): void {
      const state = stateOf();
      if (!state) return;
      if (doneFor !== mark() && !working) clear();
      control.set(state.on);
      const count = absent(state);
      if (count === 0 && document.activeElement === putBack) control.element.focus();
      putBack.hidden = count === 0;
      if (count > 0) {
        setText(putBack.lastElementChild ?? putBack, `Put back ${countSounds(count)}`);
        putBack.setAttribute('aria-label', `Put back ${countSounds(count)} in ${name}`);
      }
      setText(hint, working === 'adding' ? 'Adding sounds…' : error.textContent ? '' : done || hintFor(state));
      for (const button of [control.element, putBack]) setOff(button, !canPress(ctx));
    }
    return { element: h('li', { class: 'snd-pack' }, control.element, hint, error, putBack), clear, update };
  }

  const rows: ReturnType<typeof packRow>[] = [];
  const sections = PACK_GROUPS.map(({ heading, packs }) => {
    const own = packs.map(packRow);
    rows.push(...own);
    return h('section', {}, h('h3', {}, heading), h('ul', { class: 'snd-packs' }, ...own.map(({ element }) => element)));
  });

  function update(): void {
    testing.hidden = !isTesting(ctx);
    setText(used, `${ctx.view()?.sound.librarySize ?? 0} of ${SOUND_LIMITS.sounds} sounds used. Packs that are off still count.`);
    for (const row of rows) row.update();
  }

  return {
    element: h('div', {}, title.element, used, testing, ...sections),
    heading: title.heading, update,
    open() {
      for (const row of rows) row.clear();
      update();
    },
  };
}
