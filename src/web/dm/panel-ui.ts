/** Building blocks shared by the panels. */
import { artUrl } from '../../shared/protocol.ts';
import type { Condition, ErrorCode, TokenKind, TokenSize } from '../../shared/protocol.ts';
import { announce, ignoreHeldEnter, setText } from './dom.ts';

const SVG = 'http://www.w3.org/2000/svg';
const NOTE_MS = 6000;
export const NOT_SENT = 'Not sent. Try again.';
export const LOCKED = 'Unlock the table view first.';
export const MAP_DELETED = 'This map was deleted.';
export const TOKEN_DELETED = 'This token was deleted.';
export const STORAGE_FAILED =
  'Changes cannot be saved. Free some disk space on the computer running the app, then try again.';
export const BUSY = 'The app is busy. Try again in a moment.';

type Errors = Partial<Record<ErrorCode | 'lost', string>>;
const ERRORS: Errors = {
  'table-locked': LOCKED,
  'at-table': 'Show another map at the table first.',
  'unknown-map': MAP_DELETED,
  'unknown-token': TOKEN_DELETED,
  'no-grid': 'Set the grid of this map first.',
  'save-failed': STORAGE_FAILED,
  busy: BUSY,
  'unknown-sound': 'This sound was deleted.',
  'no-output': 'The device that plays sound is not ready. Nothing can be heard.',
  late: NOT_SENT,
  'ambience-full': '6 ambience sounds are playing. Stop one first.',
  'quick-full': 'There are 9 quick effects. Turn one off first.',
  'too-long': 'An effect can be 1 minute at most. Choose Music or Ambience.',
  'file-missing': 'File missing. Delete this and upload it again.',
  'video-no-embed': 'YouTube does not allow this video in other apps. Choose another video.',
  'video-gone': 'This video is private or was removed.',
  'no-laptop': 'Open this app on your laptop to play YouTube, or tick Show on the table.',
  'laptop-blocked': 'YouTube needs a tap on your laptop. Open the app there and press Turn on sound.',
  'no-fight': 'There is no fight now.',
  'no-hp': 'No hit points yet. Set the maximum first.',
  'unknown-handout': 'This handout was deleted.',
  'bad-text': 'Enter a text.',
  'unknown-rules': 'This entry is not in the rules of this app.',
  'unknown-portrait': 'The portrait is not there any more. Choose it again.',
  'unknown-scene': 'This scene was deleted.',
  'two-videos': 'Only one YouTube video can play at a time.',
  'fight-running': 'A fight is running on the map at the table.',
  'unknown-import': 'The file is not there any more. Choose it again. Nothing was changed.',
  'no-space': 'Not enough free disk space on the computer running the app. Nothing was changed.',
  'backup-failed':
    'The backup could not be made, so nothing was imported. Free some disk space, then try again. Nothing was changed.',
  'import-failed': 'The import failed. Your campaign is as it was. Nothing was changed.',
};

export function errorText(error: ErrorCode | 'lost', special: Errors = {}): string {
  return special[error] ?? ERRORS[error] ?? NOT_SENT;
}

type Child = Node | string | null;
type Attributes = Record<string, string | number | boolean>;

/** An attribute that is `true` is set empty; `false` leaves it out. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attributes: Attributes = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== false) element.setAttribute(name, value === true ? '' : String(value));
  }
  element.append(...children.filter((child) => child !== null));
  return element;
}

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K, attributes: Attributes = {}, ...children: Node[]
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  element.append(...children);
  return element;
}

const ICONS = {
  add: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  more: 'M6 9l6 6 6-6',
  hidden: 'M4 4l16 16M9.5 5.5A10 10 0 0 1 12 5c5 0 8.5 4 10 7a16 16 0 0 1-3 4M6 7.5A16 16 0 0 0 2 12c1.5 3 5 7 10 7a10 10 0 0 0 4.5-1M10 10a3 3 0 0 0 4 4',
  area: 'M4 4h16v16H4zM4 12l8-8M4 20L20 4M12 20l8-8',
  screen: 'M3 5h18v11H3zM8 20h8M12 16v4',
  here: 'M12 21s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 15v5h16v-5',
  download: 'M12 4v12M7 11l5 5 5-5M4 15v5h16v-5',
  picture: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  grid: 'M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  remove: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5',
  leave: 'M10 4H5v16h5M9 12h11M16 8l4 4-4 4',
  save: 'M5 12.5l4.5 4.5L19 7',
  warn: 'M12 4L2.5 20h19zM12 10v4.5M12 17.3v.2',
  backup: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5M12 8v4.5l3 2',
  cave: 'M3 20V13C3 7 7 4 12 4s9 3 9 9v7h-5v-4a4 4 0 0 0-8 0v4z',
  play: 'M7 4.5l12 7.5-12 7.5z',
  stop: 'M6 6h12v12H6z',
  minus: 'M5 12h14',
  speaker: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  again: 'M20 12a8 8 0 1 1-2.5-5.8M20 4v5h-5',
  corners: 'M3 5h18v14H3zM12.5 12.5H21V19h-8.5z',
  link: 'M14 4h6v6M20 4l-9 9M10 5H4v15h15v-6',
  road: 'M9 4L4 20M15 4l5 16M12 5v2M12 11v2.5M12 17.5V20',
  temple: 'M3 9l9-5 9 5zM5 9v9M10 9v9M14 9v9M19 9v9M3 20h18',
  note: 'M5 3h10l4 4v14H5zM15 3v4h4M8.5 12h7M8.5 16h5',
  book: 'M12 6c-2-1.5-5-2-9-2v14c4 0 7 .5 9 2 2-1.5 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14',
  damage: 'M20 4L9 15M20 4h-4L7 13M20 4v4l-9 9M5 12l7 7M8.5 15.5L4 20',
  heal: 'M12 20C6 15.5 3 12.5 3 8.8A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 9 1.8c0 3.7-3 6.7-9 11.2zM12 9.5v5M9.5 12h5',
  erase: 'M8 5h13v14H8l-6-7zM11.5 9l6 6M17.5 9l-6 6',
  undo: 'M8 5L4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11H8',
  now: 'M4 12h15M13 6l6 6-6 6',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  text: 'M5 7V4h14v3M12 4v16M9 20h6',
  phone: 'M7 3h10v18H7zM11 18h2',
  turn: 'M4 11h11v10H4zM8 5h7a5 5 0 0 1 5 5v3M17 10.5l3 3 3-3',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  return svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'pn-icon' }, svg('path', {
    d: ICONS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  }));
}

/** Changes the picture of an icon that is already in the page. */
export function setIcon(element: SVGSVGElement, name: IconName): void {
  element.firstElementChild?.setAttribute('d', ICONS[name]);
}

let lastId = 0;
export const uid = (): string => `pn-${(lastId += 1)}`;

export interface ButtonLook { icon?: IconName; look?: 'primary' | 'danger' | 'quiet'; submit?: boolean }

export function pressButton(text: string, look: ButtonLook, press?: () => void): HTMLButtonElement {
  const b = h('button', {
    type: look.submit ? 'submit' : 'button', class: `pn-button${look.look ? ` pn-${look.look}` : ''}`,
  }, look.icon ? icon(look.icon) : null, h('span', {}, text));
  if (press) b.addEventListener('click', press);
  return b;
}

/** Ignores presses while one is being dealt with, without taking the focus away. */
export function oneAtATime(run: () => Promise<void>): () => void {
  let busy = false;
  return () => {
    if (busy) return;
    busy = true;
    void run().finally(() => (busy = false));
  };
}

export interface Toggle { element: HTMLButtonElement; set(on: boolean): void }

export function toggle(text: string, press: (on: boolean) => Promise<void>): Toggle {
  const element = h('button', { type: 'button', class: 'pn-switch', 'aria-pressed': 'false' },
    h('span', {}, text), h('span', { class: 'pn-track', 'aria-hidden': 'true' }));
  ignoreHeldEnter(element);
  element.addEventListener('click', oneAtATime(() => press(element.getAttribute('aria-pressed') !== 'true')));
  return { element, set: (on) => element.setAttribute('aria-pressed', String(on)) };
}

export const errorLine = (): HTMLParagraphElement => h('p', { class: 'pn-error', role: 'alert', id: uid() });

export interface Field { box: HTMLElement; input: HTMLInputElement; fail(text: string): void }

/** Like maxlength, but counted in code points as cleanName does. What was put in last is cut. */
function limitCharacters(input: HTMLInputElement, max: number): void {
  const cut = (): void => {
    const over = [...input.value].length - max;
    if (over <= 0) return;
    const caret = input.selectionStart ?? input.value.length;
    const before = [...input.value.slice(0, caret)];
    const kept = before.slice(0, Math.max(0, before.length - over)).join('');
    input.value = [...kept + input.value.slice(caret)].slice(0, max).join('');
    input.setSelectionRange(kept.length, kept.length);
  };
  // Text that is still being composed must not be touched.
  input.addEventListener('input', (e) => {
    if (!(e instanceof InputEvent && e.isComposing)) cut();
  });
  input.addEventListener('compositionend', cut);
}

/** `fail('')` clears the error. `max` is the most characters it takes. */
export function textField(label: string, hint: string, attributes: Attributes = {}, max?: number): Field {
  const error = errorLine();
  const about = h('p', { class: 'pn-hint', id: uid() }, hint);
  const input = h('input', {
    id: uid(), type: 'text', autocomplete: 'off', 'aria-describedby': `${about.id} ${error.id}`, ...attributes,
  });
  const box = h('div', { class: 'pn-field' }, h('label', { for: input.id }, label), input, about, error);
  const fail = (text: string): void => {
    setText(error, text);
    if (text === '') input.removeAttribute('aria-invalid');
    else input.setAttribute('aria-invalid', 'true');
  };
  if (max !== undefined) limitCharacters(input, max);
  input.addEventListener('input', () => fail(''));
  return { box, input, fail };
}

/** What a pasted name may bring along that the server refuses. */
export const tidy = (text: string): string => text.replace(/[\p{Cc}\p{Cs}]/gu, ' ').trim();

export interface Choice<T extends string> {
  element: HTMLFieldSetElement; inputs: HTMLInputElement[]; value(): T;
  /** Null marks none. `value` then stays what it was. */
  set(value: T | null): void;
}

/**
 * Radio buttons drawn as one control. `draw` adds a picture above the words. With `on` as 'click',
 * a tap on the option that is already chosen is a pick too.
 */
export function choice<T extends string>(
  legend: string, options: readonly { value: T; text: string; picture?: Node }[], look: string,
  onPick: (value: T) => void, on: 'change' | 'click' = 'change',
): Choice<T> {
  const name = uid();
  const [first] = options;
  if (!first) throw new Error('No options');
  let current = first.value;
  const inputs = options.map(({ value }) => h('input', { type: 'radio', name, value }));
  const set = (value: T | null): void => {
    current = value ?? current;
    inputs.forEach((input, i) => (input.checked = options[i]?.value === value));
  };
  const labels = options.map(({ value, text, picture }, i) => {
    const input = inputs[i] ?? null;
    input?.addEventListener(on, () => {
      current = value;
      onPick(value);
    });
    if (on === 'click') {
      // Browsers send no click for the space bar on an option that is already chosen.
      input?.addEventListener('keydown', (e) => {
        if (e.key !== ' ' || e.repeat || !input.checked) return;
        e.preventDefault();
        input.click();
      });
    }
    return h('label', {}, input, picture ?? null, h('span', {}, text));
  });
  set(first.value);
  const element = h('fieldset', { class: 'pn-choice' }, h('legend', {}, legend),
    h('div', { class: look }, ...labels));
  return { element, inputs, value: () => current, set };
}

export interface Note { element: HTMLParagraphElement; say(text: string): void; clear(): void }

let floating: HTMLParagraphElement | null = null;
let floatingTimer = 0;

const land = (): void => floating?.remove();

/**
 * On a phone the panel may give way to the map, so the words then float above it, until
 * the next touch or for a while.
 */
function float(text: string): void {
  floating ??= h('p', { id: 'panels-note', 'aria-hidden': 'true' });
  floating.textContent = text;
  document.body.append(floating);
  window.clearTimeout(floatingTimer);
  floatingTimer = window.setTimeout(land, NOTE_MS);
  document.addEventListener('pointerdown', land, { once: true });
}

export const isOnScreen = (element: Element): boolean => element.getClientRects().length > 0;

/** The result of the last action, shown in the panel and announced. */
export function createNote(host: HTMLElement): Note {
  const element = h('p', { class: 'pn-note' });
  return {
    element,
    say(text) {
      setText(element, text);
      announce(text);
      if (!isOnScreen(host)) float(text);
    },
    clear: () => setText(element, ''),
  };
}

export interface Row<T> { element: HTMLElement; update(item: T): void }
export interface KeyedList<T> { update(items: readonly T[]): void; row(id: string): Row<T> | undefined }

/** Keeps each row's element, so a new view does not take the focus or close anything in it. */
export function keyedList<T extends { id: string }>(
  list: HTMLElement, make: (item: T) => Row<T>,
): KeyedList<T> {
  const rows = new Map<string, Row<T>>();
  return {
    row: (id) => rows.get(id),
    update(items) {
      const active = document.activeElement;
      const wanted = new Set(items.map((item) => item.id));
      for (const [id, row] of rows) {
        if (wanted.has(id)) continue;
        row.element.remove();
        rows.delete(id);
      }
      let at = list.firstElementChild;
      for (const item of items) {
        let row = rows.get(item.id);
        if (!row) {
          row = make(item);
          rows.set(item.id, row);
        }
        row.update(item);
        if (row.element === at) at = at.nextElementSibling;
        else list.insertBefore(row.element, at);
      }
      // A row that was moved in the page has lost the focus.
      if (active instanceof HTMLElement && active !== document.activeElement && list.contains(active)) {
        active.focus({ preventScroll: true });
      }
    },
  };
}

export function screenTitle(text: string, backTo: string, back: () => void): {
  element: HTMLElement; heading: HTMLHeadingElement; back: HTMLButtonElement;
} {
  const heading = h('h2', { tabindex: -1 }, text);
  const button = pressButton(backTo, { icon: 'back', look: 'quiet' }, back);
  return { element: h('div', { class: 'pn-title' }, button, heading), heading, back: button };
}

export const sizeName = (size: TokenSize): string => `${size.charAt(0).toUpperCase()}${size.slice(1)}`;

export const conditionName = (c: Condition): string => `${c.charAt(0).toUpperCase()}${c.slice(1)}`;

/** `Kira`, `Kira and Tom`, `Kira, Tom and Ash`. */
export const nameList = (names: readonly string[]): string =>
  (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Null unless it is a whole number within the limits. */
export function wholeNumber(text: string, min: number, max: number): number | null {
  const typed = text.trim().replace('\u2212', '-');
  const n = /^[+-]?\d{1,6}$/.test(typed) ? Number(typed) : NaN;
  return n >= min && n <= max ? n + 0 : null;
}

export interface Art { element: HTMLElement; set(art: string, kind: TokenKind, faded: boolean): void }

/** As on the table: players are round, monsters have cut corners. */
export function tokenArt(): Art {
  const image = h('img', { alt: '', width: 44, height: 44, draggable: 'false' });
  const element = h('span', { class: 'pn-art' }, image);
  return {
    element,
    set(art, kind, faded) {
      const address = artUrl(art);
      if (image.getAttribute('src') !== address) image.src = address;
      element.dataset['kind'] = kind;
      element.toggleAttribute('data-faded', faded);
    },
  };
}

/** The panel and the map are side by side, and there is room for the YouTube player. */
export const WIDE = window.matchMedia('(min-width: 900px)');
export const isWide = (): boolean => WIDE.matches;
export const onWidth = (run: () => void): void => WIDE.addEventListener('change', run);

const SECOND_PRESS_MS = 300;
const SAME_PLACE_PX = 24;
let pressed = { until: 0, x: 0, y: 0 };
function dropSecondPress(e: Event): void {
  if (!(e instanceof MouseEvent) || performance.now() > pressed.until) return;
  if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > SAME_PLACE_PX) return;
  // The rest of this press belongs to it.
  if (e.type === 'pointerdown') pressed.until = performance.now() + SECOND_PRESS_MS;
  e.preventDefault();
  e.stopImmediatePropagation();
}
for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
  window.addEventListener(type, dropSecondPress, { capture: true });
}

/**
 * For a press that puts another screen under the finger. The second press of a double tap must not
 * work whatever is there now, such as a digit, a row or a square of the map.
 */
export function ignoreSecondPress(e: MouseEvent): void {
  if (e.detail > 0) pressed = { until: performance.now() + SECOND_PRESS_MS, x: e.clientX, y: e.clientY };
}
