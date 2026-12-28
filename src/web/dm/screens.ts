/** Which table screen's mouse may move tokens: the banner over the map, and the rows in Setup. */
import type { TableScreen } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, ask, el, setText } from './dom.ts';
import { errorText, h, keyedList, oneAtATime } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

/** The banner offers this many, so that strangers' screens cannot push the map away. */
const IN_BANNER = 2;

export function createScreens(ctx: DmContext): void {
  const banners = h('div', { id: 'notice-mouse' });
  el('notice-table').after(banners);
  const list = h('ul', { id: 'mouse-screens' });
  el('screens').after(list);

  async function allow({ id, number }: TableScreen): Promise<void> {
    if (!ctx.live()) return;
    const question = `Allow screen ${number}? Check that the screen at your table shows ${number}.`;
    if (!(await ask(question, 'Not now', 'Allow'))) return;
    const result = await ctx.send({ name: 'table.allow', tableId: id });
    if (!result.ok) ctx.message(errorText(result.error, {
      stale: `Screen ${number} is gone.`,
      'not-allowed': `Screen ${number} has no cookie. Reload that page, and allow cookies there.`,
    }));
  }

  function allowButton(table: () => TableScreen): HTMLButtonElement {
    const b = h('button', { type: 'button' }, 'Allow');
    b.addEventListener('click', oneAtATime(() => allow(table())));
    return b;
  }

  function banner(first: TableScreen): Row<TableScreen> {
    let table = first;
    const words = h('span');
    const b = allowButton(() => table);
    return {
      element: h('div', { class: 'notice warn mouse-row' }, words, b),
      update(next) {
        table = next;
        const text = `Screen ${next.number} is new. Its mouse cannot move tokens yet.`;
        if (words.textContent !== text) announce(text);
        setText(words, text);
        b.setAttribute('aria-label', `Allow the mouse of screen ${next.number}`);
        b.disabled = !ctx.live();
      },
    };
  }

  function setupRow(first: TableScreen): Row<TableScreen> {
    let table = first;
    const words = h('span');
    const b = allowButton(() => table);
    const element = h('li', { class: 'mouse-row', tabindex: -1 }, words, b);
    return {
      element,
      update(next) {
        table = next;
        setText(words, `Screen ${next.number}: ${next.mayMove ? 'mouse can move tokens' : 'mouse is off'}`);
        b.setAttribute('aria-label', `Allow the mouse of screen ${next.number}`);
        b.disabled = !ctx.live();
        if (next.mayMove && document.activeElement === b) element.focus();
        b.hidden = next.mayMove;
      },
    };
  }

  const bannerRows = keyedList<TableScreen>(banners, banner);
  const setupRows = keyedList<TableScreen>(list, setupRow);
  ctx.onChange(() => {
    const tables = ctx.view()?.tables ?? [];
    const hadFocus = banners.contains(document.activeElement);
    bannerRows.update(tables.some((t) => t.mayMove) ? [] : tables.slice(0, IN_BANNER));
    setupRows.update(tables);
    // The pressed button is gone with its banner.
    if (hadFocus && !banners.contains(document.activeElement)) el('map-focus').focus({ preventScroll: true });
  });
}
