/**
 * The small screens Hit points and Note. On a phone a dialog from the bottom, over any tab; on a
 * laptop they take the place of the panel's content, so the map stays usable. One at a time.
 */
import { byId, el, setText } from './dom.ts';
import { h, ignoreSecondPress, isOnScreen, isWide, onWidth, pressButton } from './panel-ui.ts';

export interface SheetOptions {
  title: string; content: HTMLElement;
  /**
   * Called once, however it is closed. The content is out of the page by then. `isLeft`: Close, Esc or its own
   * button did it, and nothing else has been opened instead.
   */
  onClose(isLeft: boolean): void;
  /** Close leads to another sheet, whose own Close must not get the second press of a double tap. */
  leadsBack?: boolean;
  /** For a sheet that is opened from this one and has a way back. Remembers what is typed now. */
  back?(): WayBack;
}
/** `name`: for the button. `open` shows the first sheet again, as it was. */
export interface WayBack { name: string; open(): void }
export interface Sheet { close(): void; setTitle(text: string): void }

interface Open { options: SheetOptions; opener: HTMLElement | null }

const section = el('sheet');
const dialog = byId('sheet-dialog', HTMLDialogElement);
const heading = h('h2', { id: 'sheet-title', tabindex: -1 });
const body = h('div', { class: 'sheet-body' });
const closeButton = pressButton('Close', {});
closeButton.addEventListener('click', (e) => {
  if (current?.options.leadsBack) ignoreSecondPress(e);
  close(true);
});
const frame = h('div', { class: 'sheet' }, h('div', { class: 'sheet-head' }, heading, closeButton), body);
let current: Open | null = null;

/** Puts the frame where this width wants it. In the dialog, the browser keeps the focus inside. */
function place(): void {
  if (isWide()) {
    section.append(frame);
    section.hidden = false;
    if (dialog.open) dialog.close();
  } else {
    dialog.append(frame);
    section.hidden = true;
    if (!dialog.open) dialog.showModal();
  }
}

function close(returnFocus: boolean): void {
  if (!current) return;
  const { options, opener } = current;
  const active = document.activeElement;
  // Beside a sheet on a laptop the DM may be busy with the map, which keeps the focus then.
  const hadFocus = active === null || active === document.body || dialog.open || section.contains(active);
  current = null;
  section.hidden = true;
  if (dialog.open) dialog.close();
  body.replaceChildren();
  options.onClose(returnFocus);
  if (!returnFocus || !hadFocus || !opener || current) return;
  // What opened it may be gone, as the row of a token that was deleted meanwhile.
  const target = isOnScreen(opener) ? opener : document.querySelector<HTMLElement>('#tabs [aria-current]');
  target?.focus({ preventScroll: true });
}

/** Closes the one that is open, if any. The focus is for the caller, who shows something else. */
export function closeSheet(): void {
  close(false);
}

/** To the sheet that is open now, if it can be shown again. Ask before opening the next one. */
export const wayBack = (): WayBack | null => current?.options.back?.() ?? null;

/** Opens with the focus on the heading. The content may take it afterwards. */
export function openSheet(options: SheetOptions): Sheet {
  const active = document.activeElement;
  const isInside = frame.contains(active);
  const opener = isInside ? current?.opener ?? null
    : active instanceof HTMLElement && active !== document.body ? active : null;
  close(false);
  const mine: Open = { options, opener };
  current = mine;
  setText(heading, options.title);
  body.replaceChildren(options.content);
  place();
  body.scrollTop = 0;
  heading.focus({ preventScroll: true });
  return {
    close() {
      if (current === mine) close(true);
    },
    setTitle(text) {
      if (current === mine) setText(heading, text);
    },
  };
}

/** A new width may hide the panel, which takes the focus out of it before `onWidth` hears of it. */
let lastFocus: EventTarget | null = null;
document.addEventListener('focusin', (e) => (lastFocus = e.target));

/** Moving the frame to its other place loses the focus and how far it was scrolled. */
onWidth(() => {
  if (!current) return;
  const focused = lastFocus instanceof HTMLElement && frame.contains(lastFocus) ? lastFocus : null;
  const { scrollTop } = body;
  place();
  body.scrollTop = scrollTop;
  if (focused) focused.focus({ preventScroll: true });
  else if (dialog.open) heading.focus({ preventScroll: true });
});

section.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  e.preventDefault();
  close(true);
});
// Esc, or the way back on a phone.
dialog.addEventListener('cancel', (e) => {
  if (e.target !== dialog) return;
  e.preventDefault();
  close(true);
});
// A browser may close it without asking.
dialog.addEventListener('close', () => {
  if (!dialog.open && dialog.contains(frame)) close(true);
});

/** A press outside is on the dialog itself, but not within its edges. */
function isOutside(e: MouseEvent): boolean {
  const { left, top, right, bottom } = dialog.getBoundingClientRect();
  return e.target === dialog && (e.clientX < left || e.clientX >= right || e.clientY < top || e.clientY >= bottom);
}
/** Text that is selected in the sheet may be let go outside. */
let beganOutside = false;
dialog.addEventListener('pointerdown', (e) => (beganOutside = isOutside(e)));
dialog.addEventListener('click', (e) => {
  if (beganOutside && isOutside(e)) close(true);
});
