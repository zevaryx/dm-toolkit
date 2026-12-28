/** Choosing a portrait for a player and placing it under the round window. */
import { artForClass } from '../../shared/character.ts';
import type { Camera, Size } from '../../shared/camera.ts';
import { panBy, zoomAt } from '../../shared/camera.ts';
import type { DmToken } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';
import { createGestures } from '../common/gestures.ts';
import { buildPad } from '../common/pad.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { creature } from './hp-change.ts';
import {
  errorLine, errorText, h, icon, ignoreSecondPress, oneAtATime, pressButton, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { openSheet } from './sheet.ts';
import type { Sheet } from './sheet.ts';
import { artField } from './token-fields.ts';
import { checkFile, startPortraitUpload } from './upload.ts';
import type { PortraitUpload } from './upload.ts';

const PREPARING = 'Preparing the picture…';
const DAMAGED = 'This picture could not be opened. Try saving it again as PNG or JPEG.';
/** The smallest square, as a part of the largest. Smaller ones are only blurred. */
const MIN_SIDE = 1 / 8;
const ZOOM_STEP = 1.25;
/** Of the round window, for one press of an arrow. */
const MOVE_STEP = 0.04;
/** From the top of the room there is above the window at first. A face is seldom at the very edge. */
const FACE_AT = 0.1;
const PREVIEW_PX = 144;

export const PORTRAIT_HINT = 'PNG, JPEG or WebP, up to 30 MB. Players see this picture.';

/** What the small screen that is open does with each new view. */
let refresh: (() => void) | null = null;
let isFollowing = false;
function follow(ctx: DmContext, run: () => void): void {
  refresh = run;
  if (!isFollowing) ctx.onChange(() => refresh?.());
  isFollowing = true;
}

/** The button that opens the file dialog, with its hint and its error. `onFile` gets a file that may be a picture. */
export function createPortraitPicker(onFile: (file: File) => void): {
  element: HTMLElement; button: HTMLButtonElement; setLabel(text: string): void; clear(): void;
} {
  const picker = h('input', {
    type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true', accept: 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp',
  });
  const button = pressButton('Choose a portrait', { icon: 'picture' }, () => picker.click());
  const hint = h('p', { class: 'pn-hint', id: uid() }, PORTRAIT_HINT);
  button.setAttribute('aria-describedby', hint.id);
  const problem = errorLine();
  picker.addEventListener('change', async () => {
    const [file] = picker.files ?? [];
    picker.value = ''; // so that the same file can be chosen again
    if (!file) return;
    setText(problem, '');
    const wrong = await checkFile(file);
    if (wrong === null) return onFile(file);
    setText(problem, wrong);
    button.focus();
  });
  return {
    element: h('div', { class: 'ch-pick' }, button, hint, problem, picker), button,
    setLabel: (text) => setText(button.lastElementChild ?? button, text),
    clear: () => setText(problem, ''),
  };
}

export interface Placed {
  portraitId: string;
  /** The part that was chosen, as an address in this page. Null if the browser could not draw it. The caller lets go of it. */
  preview: string | null;
}

/**
 * Opens the small screen where the picture is moved under the round window. `use` gets the uploaded portrait and
 * returns what went wrong, or null: then the screen closes. `back`: after Cancel or Close.
 */
export function placePortrait(
  ctx: DmContext, file: File, use: (placed: Placed) => Promise<string | null>, back?: () => void,
): void {
  const address = URL.createObjectURL(file);
  const image = h('img', { alt: '', draggable: 'false' });
  const hole = h('div', { class: 'ch-hole', 'aria-hidden': 'true' });
  const box = h('div', {
    class: 'ch-window', tabindex: 0, role: 'application', 'aria-label': 'Portrait, drag or use the arrows',
  }, image, hole);
  const zoomIn = pressButton('Zoom in', { icon: 'add' }, () => zoomBy(ZOOM_STEP));
  const zoomOut = pressButton('Zoom out', { icon: 'minus' }, () => zoomBy(1 / ZOOM_STEP));
  const pad = h('div', { class: 'pn-pad', role: 'group', 'aria-label': 'Move the picture' });
  const padButtons = buildPad(pad, (dx, dy) => moveBy(dx, dy), { repeat: true });
  const controls = h('div', { class: 'ch-place-controls' }, h('div', { class: 'ch-zoom' }, zoomIn, zoomOut), pad);
  const stage = h('p', { class: 'pn-progress-text' });
  const bar = h('progress', { max: 100, 'aria-label': 'Upload' });
  const progress = h('div', { class: 'pn-progress', hidden: true }, stage, bar);
  const problem = errorLine();
  const cancel = pressButton('Cancel', {}, () => {
    if (sending) sending.cancel();
    else sheet.close();
  });
  cancel.addEventListener('click', ignoreSecondPress);
  const save = pressButton('Use this', { look: 'primary' }, oneAtATime(async () => {
    await upload();
  }));
  const content = h('div', { class: 'ch-place' }, box, progress, controls,
    h('div', { class: 'ch-foot' }, problem, h('div', { class: 'pn-actions' }, cancel, save)));

  let picture: Size | null = null;
  let camera: Camera = { x: 0, y: 0, zoom: 1 };
  let sending: PortraitUpload | null = null;
  let isBusy = false;
  let isClosed = false;
  let isUsed = false;

  const size = (): Size => ({ w: box.clientWidth, h: box.clientHeight });
  /** The sides of the window on the screen, and of the largest square in the picture. */
  const windowPx = (): number => Math.max(1, hole.clientWidth);
  const largest = ({ w, h: height }: Size): number => Math.min(w, height);

  /** The window never shows anything beside the picture. */
  function inside(next: Camera, all: Size): Camera {
    const least = windowPx() / largest(all);
    const zoom = Math.min(Math.max(next.zoom, least), least / MIN_SIDE);
    const half = windowPx() / zoom / 2;
    const keep = (at: number, length: number): number => Math.max(half, Math.min(at, length - half));
    return { x: keep(next.x, all.w), y: keep(next.y, all.h), zoom };
  }
  function setCamera(next: Camera): void {
    if (!picture || isBusy) return;
    camera = inside(next, picture);
    draw();
  }
  function draw(): void {
    if (!picture) return;
    const { w, h: height } = size();
    image.style.transform =
      `translate(${w / 2 - camera.x * camera.zoom}px, ${height / 2 - camera.y * camera.zoom}px) scale(${camera.zoom})`;
    const least = windowPx() / largest(picture);
    // Without `disabled`, which would take the focus away from a button that is pressed again and again.
    const mark = (b: HTMLButtonElement, off: boolean): void => {
      if (off) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    };
    mark(zoomOut, isBusy || camera.zoom <= least * 1.001);
    mark(zoomIn, isBusy || camera.zoom >= (least / MIN_SIDE) * 0.999);
    for (const b of padButtons) b.disabled = isBusy;
  }
  function zoomBy(factor: number): void {
    const { w, h: height } = size();
    if (picture) setCamera(zoomAt(camera, { w, h: height }, picture, { x: w / 2, y: height / 2 }, factor));
  }
  /** As a drag does: the picture goes the way of the arrow. */
  function moveBy(dx: number, dy: number): void {
    const step = windowPx() * MOVE_STEP;
    if (picture) setCamera(panBy(camera, dx * step, dy * step, picture));
  }

  createGestures({
    host: box, ignore: '.none', isReady: () => picture !== null && !isBusy,
    choose: () => ({ tap: () => undefined }),
    size, picture: () => picture ?? { w: 1, h: 1 }, camera: () => camera, setCamera,
    zoomFromMiddle: () => false, onPanEnd: () => undefined,
  });
  const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  box.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    if (arrow) moveBy(...arrow);
    else if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP);
    else if (e.key === '-') zoomBy(1 / ZOOM_STEP);
    else return;
    e.preventDefault();
  });

  image.addEventListener('load', () => {
    // As the picture stands upright, whatever the camera wrote into it.
    picture = { w: image.naturalWidth, h: image.naturalHeight };
    const side = largest(picture);
    camera = inside({ x: picture.w / 2, y: side / 2 + (picture.h - side) * FACE_AT, zoom: 0 }, picture);
    draw();
    update();
  });
  image.addEventListener('error', () => {
    if (!isClosed) setText(problem, DAMAGED);
  });
  /** A new width keeps the same part of the picture under the window. */
  let shownPx = 0;
  const resized = new ResizeObserver(() => {
    const now = windowPx();
    if (picture && shownPx > 0) camera = inside({ ...camera, zoom: camera.zoom * (now / shownPx) }, picture);
    shownPx = now;
    draw();
  });

  /** The part under the window: its corner in fractions of the picture, and its side in one of the shorter side. */
  function square({ w, h: height }: Size): { x: number; y: number; side: number } {
    const side = windowPx() / camera.zoom;
    const part = (n: number): number => Math.min(1, Math.max(0, n));
    return { x: part((camera.x - side / 2) / w), y: part((camera.y - side / 2) / height), side: part(side / largest({ w, h: height })) };
  }
  function crop(): Promise<string | null> {
    const canvas = h('canvas', { width: PREVIEW_PX, height: PREVIEW_PX });
    const side = windowPx() / camera.zoom;
    canvas.getContext('2d')?.drawImage(image, camera.x - side / 2, camera.y - side / 2, side, side, 0, 0, PREVIEW_PX, PREVIEW_PX);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob && URL.createObjectURL(blob))));
  }

  function update(): void {
    save.disabled = !picture || !ctx.live() || isBusy;
    progress.hidden = !sending;
    controls.hidden = sending !== null;
    draw();
  }

  async function upload(): Promise<void> {
    if (!picture || !ctx.live()) return;
    setText(problem, '');
    isBusy = true;
    const percent = (done: number): void => {
      bar.value = done;
      setText(stage, `Uploading… ${done}%`);
    };
    percent(0);
    sending = startPortraitUpload(file, square(picture), percent, () => {
      bar.removeAttribute('value');
      setText(stage, PREPARING);
      announce(PREPARING);
    });
    announce('Uploading…');
    update();
    cancel.focus();
    const end = await sending.end;
    if (isClosed) return;
    let wrong = end.kind === 'failed' ? end.text : null;
    if (end.kind === 'done') {
      wrong = await use({ portraitId: end.id, preview: await crop() });
      isUsed = wrong === null;
      if (isUsed) return sheet.close();
    } else if (end.kind === 'cancelled') announce('Upload cancelled.');
    sending = null;
    isBusy = false;
    update();
    setText(problem, wrong ?? '');
    save.focus();
  }

  const sheet = openSheet({
    title: 'Place the portrait', content, leadsBack: back !== undefined,
    onClose(isLeft) {
      isClosed = true;
      refresh = null;
      sending?.cancel();
      resized.disconnect();
      URL.revokeObjectURL(address);
      if (isLeft && !isUsed) back?.();
    },
  });
  follow(ctx, update);
  resized.observe(box);
  update();
  image.src = address;
}

// ---- A player's details

/**
 * The starter set and a portrait, for a player who is there already. The old picture stays until Use this.
 * `opener` gets the focus at the end.
 */
function openPictures(ctx: DmContext, token: DmToken, opener: HTMLElement): void {
  const { id: tokenId, name } = token;
  /** What shows while the portrait is missing. */
  const fallback = (): string => {
    const now = ctx.view()?.open.tokens.find((t) => t.id === tokenId);
    if (now && now.portrait !== 'ok') return now.art;
    return artForClass(ctx.view()?.characters.find((c) => c.tokenId === tokenId)?.classLevel ?? null);
  };
  const send = async (portraitId: string | null, art: string): Promise<string | null> => {
    const result = await ctx.send({ name: 'token.portrait', tokenId, portraitId, art });
    if (result.ok) ctx.message(`${creature(ctx.view(), tokenId)?.name ?? name} has a new picture.`);
    return result.ok ? null : errorText(result.error);
  };

  let picked: string | null = null;
  const art = artField(() => {
    picked = art.value();
    update();
  });
  const starter = STARTER_TOKENS.some(({ id }) => id === token.art) ? token.art : null;
  art.set(token.portrait === 'none' ? starter : null);
  const picker = createPortraitPicker((file) => {
    placePortrait(ctx, file, async ({ portraitId, preview }) => {
      if (preview !== null) URL.revokeObjectURL(preview);
      return send(portraitId, picked ?? fallback());
    }, () => {
      opener.focus({ preventScroll: true }); // where the next Close leads
      open();
      picker.button.focus({ preventScroll: true });
    });
  });
  const problem = errorLine();
  const save = pressButton('Use this', { look: 'primary' }, oneAtATime(async () => {
    if (picked === null || !ctx.live()) return;
    const wrong = await send(null, picked);
    if (wrong === null) sheet.close();
    else setText(problem, wrong);
  }));
  function update(): void {
    save.disabled = picked === null || !ctx.live();
  }
  const content = h('div', { class: 'ch-pictures' }, picker.element, art.element,
    h('div', { class: 'ch-foot' }, problem,
      h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => sheet.close()), save)));
  let sheet: Sheet;
  function open(): void {
    sheet = openSheet({ title: `Picture: ${name}`, content, onClose: () => (refresh = null) });
    follow(ctx, update);
    update();
  }
  open();
}

/** In a player's details, beside the big picture. */
export function portraitRow(ctx: DmContext): Row<DmToken> {
  let token: DmToken | null = null;
  const button = pressButton('Change picture', {}, () => {
    if (token) openPictures(ctx, token, button);
  });
  const missing = h('p', { class: 'pn-warning', id: uid() }, icon('warn'), 'Portrait missing. Choose it again.');
  const element = h('div', { class: 'ch-picture' }, button, missing);
  return {
    element,
    update(next) {
      token = next;
      element.hidden = next.kind !== 'player';
      button.disabled = !ctx.live();
      missing.hidden = next.portrait !== 'missing';
      if (missing.hidden) button.removeAttribute('aria-describedby');
      else button.setAttribute('aria-describedby', missing.id);
    },
  };
}
