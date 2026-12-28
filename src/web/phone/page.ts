/** What every part of the player page uses: buttons, announcements, and the question. */
import type { Result } from '../../shared/protocol.ts';
import { byId, el, setText } from '../common/dom.ts';

/** Words that are said together, such as a move and a new turn, are read together. */
const JOIN_MS = 60;

/** `lost` and `offline` are what is shown: a short loss shows nothing. */
export type Link = 'live' | 'lost' | 'offline';
export type Answer = Result | { ok: false; error: 'lost' };

export const LOST_WORDS: Readonly<Record<Link, string>> = {
  live: '',
  lost: 'Reconnecting…',
  offline: 'Not connected. Check the Wi-Fi. If it still fails, scan the code again.',
};

export const button = (id: string): HTMLButtonElement => byId(id, HTMLButtonElement);

let waiting: { text: string; about: string }[] = [];
let timer = 0;

/** Read politely by a screen reader. `about`: takes the place of what was waiting with the same one. */
export function announce(text: string, about = text): void {
  waiting = [...waiting.filter((w) => w.about !== about), { text, about }];
  timer ||= window.setTimeout(() => {
    timer = 0;
    const live = el('live');
    const next = waiting.map((w) => w.text).join(' ');
    waiting = [];
    // The same words twice in a row differ by a space, or they would not be read again.
    live.textContent = live.textContent === next ? `${next}\u00a0` : next;
  }, JOIN_MS);
}

/** Shows the text, or hides the element without one. */
export function say(element: HTMLElement, text: string): void {
  element.hidden = text === '';
  setText(element, text);
}

export function setUpDialog(): void {
  const dialog = byId('confirm', HTMLDialogElement);
  button('confirm-safe').addEventListener('click', () => dialog.close(''));
  button('confirm-act').addEventListener('click', () => dialog.close('act'));
}

/** A question with a safe default. Resolves true only for the other answer; Esc is safe. */
export function ask(question: string, safe: string, act: string): Promise<boolean> {
  const dialog = byId('confirm', HTMLDialogElement);
  setText(el('confirm-text'), question);
  setText(button('confirm-safe'), safe);
  setText(button('confirm-act'), act);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'act'), { once: true });
  });
}

/** What was asked about is gone. */
export function closeQuestion(): void {
  const dialog = byId('confirm', HTMLDialogElement);
  if (dialog.open) dialog.close('');
}
