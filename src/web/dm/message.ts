/** The message at the top with the result of a change, over any tab. It goes by itself. */
import type { DmContext } from './context.ts';
import { announce, el, setText } from './dom.ts';
import { h, isOnScreen, pressButton } from './panel-ui.ts';

const SHOWN_MS = 10_000;

export function createMessage(host: HTMLElement): { show: DmContext['message']; hide(): void } {
  const words = h('p');
  const buttons = h('div', { class: 'message-actions' });
  let timer = 0;
  host.append(words, buttons);

  function hide(): void {
    window.clearTimeout(timer);
    const hadFocus = host.contains(document.activeElement);
    host.hidden = true;
    if (!hadFocus) return;
    const tab = document.querySelector<HTMLElement>('#tabs [aria-current]');
    if (tab && isOnScreen(tab)) tab.focus({ preventScroll: true });
    else el('map-focus').focus({ preventScroll: true });
  }
  /** Not from under the finger, the mouse or the keyboard. */
  function expire(): void {
    if (host.contains(document.activeElement) || host.matches(':hover')) timer = window.setTimeout(expire, 1000);
    else hide();
  }

  // It may lie over a button. A tap on the words puts it away, and Undo stays where the change was made.
  words.addEventListener('click', () => hide());

  return {
    hide,
    show(text, actions = []) {
      if (host.contains(document.activeElement)) hide();
      window.clearTimeout(timer);
      setText(words, text);
      buttons.replaceChildren(...actions.map((action) => {
        const b = pressButton(action.text, { icon: action.icon }, () => {
          hide();
          action.run();
        });
        if (action.label !== undefined) b.setAttribute('aria-label', action.label);
        return b;
      }));
      buttons.hidden = actions.length === 0;
      host.hidden = false;
      timer = window.setTimeout(expire, SHOWN_MS);
      announce(text);
    },
  };
}
