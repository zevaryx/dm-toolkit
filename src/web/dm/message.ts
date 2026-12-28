/** The message at the top with the result of a change, over any tab. It goes by itself. */
import type { DmContext } from './context.ts';
import { announce, el, setText } from './dom.ts';
import { h, ignoreSecondPress, isOnScreen, pressButton, uid } from './panel-ui.ts';
import { isOff, setOff } from './sound-parts.ts';

const SHOWN_MS = 10_000;

export function createMessage(host: HTMLElement): {
  show: DmContext['message']; hide(): void;
  /** Call with each new view. */
  update(): void;
} {
  const words = h('p', { id: uid() });
  const buttons = h('div', { class: 'message-actions' });
  let timer = 0;
  let update = (): void => undefined;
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
  words.addEventListener('click', ignoreSecondPress);
  words.addEventListener('click', () => hide());

  return {
    hide,
    update: () => update(),
    show(text, actions = []) {
      if (host.contains(document.activeElement)) hide();
      window.clearTimeout(timer);
      const made = actions.map((action) => {
        const b = pressButton(action.text, { icon: action.icon }, () => {
          if (isOff(b)) return;
          hide();
          action.run();
        });
        // What it lay over is under the finger then, such as the book.
        b.addEventListener('click', ignoreSecondPress);
        if (action.label !== undefined) b.setAttribute('aria-label', action.label);
        return { b, whyOff: () => action.whyOff?.() ?? '' };
      });
      buttons.replaceChildren(...made.map(({ b }) => b));
      update = () => {
        const why = made.map(({ b, whyOff }) => {
          const reason = whyOff();
          setOff(b, reason !== '');
          if (reason === '') b.removeAttribute('aria-describedby');
          else b.setAttribute('aria-describedby', words.id);
          return reason;
        });
        setText(words, [text, ...why].filter(Boolean).join(' '));
      };
      update();
      buttons.hidden = actions.length === 0;
      host.hidden = false;
      timer = window.setTimeout(expire, SHOWN_MS);
      announce(text);
    },
  };
}
