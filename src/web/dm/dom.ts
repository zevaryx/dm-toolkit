/** Small DOM helpers for the DM page. */
export function byId<T extends Element>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing #${id}`);
  return element;
}

export const el = (id: string): HTMLElement => byId(id, HTMLElement);
export const button = (id: string): HTMLButtonElement => byId(id, HTMLButtonElement);
export const input = (id: string): HTMLInputElement => byId(id, HTMLInputElement);

/** Sets text only when it changes, so screen readers do not repeat it. */
export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** The same words twice in a row differ by a space, or a screen reader would not read them again. */
export function announce(text: string): void {
  const live = el('live');
  live.textContent = live.textContent === text ? `${text}\u00a0` : text;
}

/** Where the focus goes after a press that must not be repeated by accident. Enter does nothing there. */
export function focusMap(): void {
  el('map-focus').focus({ preventScroll: true });
}

/** The same after another map was opened, which takes no focus until its picture is there. */
export function focusNewMap(): void {
  const map = el('map-focus');
  // A button that has just been hidden with its tab counts as focused until the next frame.
  const isLost = (): boolean => {
    const { activeElement } = document;
    return activeElement === null || activeElement === document.body || activeElement.getClientRects().length === 0;
  };
  focusMap();
  if (document.activeElement === map) return;
  const observer = new MutationObserver(() => {
    // Whatever the DM went to meanwhile keeps the focus.
    if (isLost()) focusMap();
    if (!isLost()) observer.disconnect();
  });
  observer.observe(el('viewport'), { attributes: true, attributeFilter: ['data-picture'] });
}

/** A held Enter presses a button again and again; this keeps the first press only. */
export function ignoreHeldEnter(b: HTMLButtonElement): void {
  b.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  });
}

const SETTLE_MS = 500;

/**
 * For a button that an answer turns into its opposite. The second press of a double tap arrives soon
 * after that answer, and must not reveal anything. `about` names what the button acts on, if that varies.
 */
export function createSettle(): { answered(about?: string): void; isSettling(about?: string): boolean } {
  let at = -Infinity;
  let last: string | undefined;
  return {
    answered(about) {
      at = performance.now();
      last = about;
    },
    isSettling: (about) => about === last && performance.now() - at < SETTLE_MS,
  };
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

export function setUpDialog(): void {
  const dialog = byId('confirm', HTMLDialogElement);
  button('confirm-safe').addEventListener('click', () => dialog.close(''));
  button('confirm-act').addEventListener('click', () => dialog.close('act'));
}
