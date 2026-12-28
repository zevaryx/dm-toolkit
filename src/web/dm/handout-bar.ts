/** Under the header while a handout is up, and showing and taking down from wherever it is asked. */
import { CODE_ID } from '../../shared/protocol.ts';
import type { Command, DmView } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, button, createSettle, setText } from './dom.ts';
import { errorText, h, isWide, NOT_SENT, oneAtATime, pressButton } from './panel-ui.ts';
import { NO_NETWORK } from './phones.ts';

export const MISSING = 'Picture missing. Delete this and add it again.';

/** Why nothing can be shown just now. Empty if it can. */
export function showBlocked(view: DmView): string {
  if (view.activity.kind === 'fit') return 'Finish table fit first.';
  return view.activity.kind === 'test' ? 'Not available during the load test.' : '';
}

/** A button that has just turned into its opposite ignores the second press of a double tap. */
const settle = createSettle();

/** Puts it up, or takes it down if it is up. Resolves to what went wrong, or an empty string. */
export async function showOrHide(ctx: DmContext, handoutId: string, up: boolean): Promise<string> {
  if (!ctx.live() || settle.isSettling(handoutId)) return '';
  const show: Command = handoutId === CODE_ID ? { name: 'handout.code' } : { name: 'handout.show', handoutId };
  const result = await ctx.send(up ? { name: 'handout.hide', handoutId } : show);
  if (result.ok) {
    settle.answered(handoutId);
    return '';
  }
  // Another one is up by now, and the screen says which.
  if (up && result.error === 'stale') return '';
  const view = ctx.view();
  const blocked = view ? showBlocked(view) : '';
  return errorText(result.error, {
    stale: NOT_SENT, 'file-missing': MISSING, 'no-network': NO_NETWORK, ...(blocked ? { busy: blocked } : {}),
  });
}

export function createHandoutBar(host: HTMLElement, ctx: DmContext): void {
  const words = h('p', { class: 'ho-bar-text' });
  const problem = h('p', { class: 'ho-bar-error', role: 'alert' });
  const upNow = () => ctx.view()?.handouts.up ?? null;
  const again = pressButton('Try again', {}, oneAtATime(async () => {
    const up = upNow();
    if (up) setText(problem, await showOrHide(ctx, up.id, false));
  }));
  const takeDown = pressButton('Take down', {}, oneAtATime(async () => {
    const up = upNow();
    if (up) setText(problem, await showOrHide(ctx, up.id, true));
  }));
  host.append(words, h('div', { class: 'ho-bar-actions' }, again, takeDown), problem);

  /** What was said last, so that each change is announced once. Undefined before the first view. */
  let said: { id: string; gone: string; text: string } | null | undefined;
  ctx.onChange(() => {
    const view = ctx.view();
    if (!view) {
      said = undefined;
      return;
    }
    const { up } = view.handouts;
    const hadFocus = host.contains(document.activeElement);
    host.hidden = up === null || view.activity.kind === 'fit';
    if (!up) {
      if (said) announce(said.gone);
      said = null;
      setText(problem, '');
    } else {
      const failed = up.state === 'failed';
      // The code for phones has no name of its own.
      const isCode = up.id === CODE_ID;
      const name = isCode ? 'the code for phones' : `"${up.name}"`;
      const text = up.state === 'waiting' ? (isCode ? 'The code' : name) + ' will show when the table connects.'
        : failed ? `${name} did not load at the table.`
          : `At the table: ${name}. It covers the map.`;
      if (said !== undefined && said?.text !== text) announce(text);
      if (said?.id !== up.id) setText(problem, '');
      said = { id: up.id, gone: isCode ? 'The code was taken down.' : `${name} was taken down.`, text };
      setText(words, text);
      host.toggleAttribute('data-failed', failed);
      if (hadFocus && !failed && document.activeElement === again) takeDown.focus();
      again.hidden = !failed;
      again.disabled = !ctx.live() || showBlocked(view) !== '';
      takeDown.disabled = !ctx.live();
      takeDown.setAttribute('aria-label', `Take down: ${isCode ? 'the code for phones' : up.name}`);
    }
    if (hadFocus && host.hidden) {
      // The pressed button is gone with the bar.
      const tab = document.querySelector<HTMLElement>('#tabs [aria-current]');
      (tab ?? button(isWide() ? 'tab-tokens' : 'tab-map')).focus();
    }
  });
}
