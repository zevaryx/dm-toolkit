/** Table display: connection, sound unlock, the warped board and the fit overlay's controls. */
import {
  BOARD_PX_PER_IN, checkFit, DEFAULT_HEIGHT_IN, DEFAULT_WIDTH_IN, defaultCorners, homography, mapOrigin,
  project, sameScreen, toCss, withCorner,
} from '../../shared/fit.ts';
import type { Mat3 } from '../../shared/fit.ts';
import type {
  Command, CornerIndex, Corners, ErrorCode, FitDraft, Point, TableStatus, TableView,
} from '../../shared/protocol.ts';
import { connect } from '../common/connection.ts';
import type { ConnStatus } from '../common/connection.ts';
import { byId, el, setText } from './dom.ts';
import { drawFit } from './fit-overlay.ts';
import { createLoadTest } from './load-test.ts';

/** The server refuses a status with a screen side outside these (src/shared/parse.ts). */
const MIN_SCREEN_PX = 200;
const MAX_SCREEN_PX = 16384;
/** The most one fit.nudge may move a corner each way. */
const MAX_NUDGE_PX = 20;
const LOST_AFTER_MS = 3000;
const MAP_RETRY_MS = 3000;
const IDLE_MS = 3000;
const SOUND_CHECK_MS = 500;
const RESIZE_SETTLE_MS = 200;
const ERROR_MS = 4000;
/** How near a click must be to pick up a corner, in CSS px. */
const PICK_PX = 60;

const board = el('board');
const mapLayer = el('map-layer');
const testLayer = el('test-layer');
const fitLayer = byId('fit-layer', SVGSVGElement);
const image = byId('map-image', HTMLImageElement);
const tokens = new Map<string, HTMLElement>();

let view: TableView | null = null;
let status: ConnStatus['state'] = 'connecting';
let lost = false;
let lostTimer = 0;
let audio: AudioContext | null = null;
let audioReady = false;
let soundChecked = false;
let mapState: TableStatus['map'] = 'loading';
let mapUrl = '';
let mapRetry = 0;
let carry: { corner: CornerIndex; at: Point; grab: Point; dropped: boolean } | null = null;
let fitError = '';
let errorTimer = 0;
let testTime = '';
let testFps = '';
let sentStatus: TableStatus | null = null;
let resizeTimer = 0;
/** The screen size the resize timer is waiting to report. */
let settling = '';

const screenSize = (): { w: number; h: number; dpr: number } => {
  const dpr = window.devicePixelRatio;
  return { w: Math.round(window.innerWidth * dpr), h: Math.round(window.innerHeight * dpr), dpr };
};

const cornerIndex = (n: number): CornerIndex | null =>
  n === 0 || n === 1 || n === 2 || n === 3 ? n : null;

const draftOf = (v: TableView | null): FitDraft | null =>
  v?.activity.kind === 'fit' ? v.activity.draft : null;

/** What the board is warped by: the draft while fitting, else the saved fit, else the default. */
function geometry(): { corners: Corners; widthIn: number; heightIn: number; h: Mat3 } {
  const screen = screenSize();
  const draft = draftOf(view);
  const saved = view?.fit;
  let corners: Corners;
  let widthIn = DEFAULT_WIDTH_IN;
  let heightIn = DEFAULT_HEIGHT_IN;
  if (draft) {
    ({ widthIn, heightIn } = draft);
    corners = carry ? withCorner(draft.corners, carry.corner, carry.at) : draft.corners;
  } else if (saved && sameScreen(saved.screen, screen)) {
    ({ corners, widthIn, heightIn } = saved);
  } else {
    corners = defaultCorners(screen, widthIn, heightIn);
  }
  return { corners, widthIn, heightIn, h: homography(corners, widthIn, heightIn) };
}

function place(element: HTMLElement, x: number, y: number, width: number, height: number): void {
  element.style.left = `${x * BOARD_PX_PER_IN}px`;
  element.style.top = `${y * BOARD_PX_PER_IN}px`;
  element.style.width = `${width * BOARD_PX_PER_IN}px`;
  element.style.height = `${height * BOARD_PX_PER_IN}px`;
}

function drawTokens(v: TableView): void {
  for (const [id, element] of tokens) {
    if (!v.tokens.some((t) => t.id === id)) {
      element.remove();
      tokens.delete(id);
    }
  }
  for (const token of v.tokens) {
    let element = tokens.get(token.id);
    const added = element === undefined;
    element ??= document.createElement('div');
    element.className = 'token';
    element.dataset['col'] = String(token.col);
    element.dataset['row'] = String(token.row);
    element.style.transform = `translate(${token.col * BOARD_PX_PER_IN}px, ${token.row * BOARD_PX_PER_IN}px)`;
    if (added) {
      tokens.set(token.id, element);
      mapLayer.append(element);
    }
  }
}

function drawBoard(): void {
  board.hidden = view === null;
  if (!view) return;
  const { widthIn, heightIn, h } = geometry();
  const screen = screenSize();
  board.style.transform = toCss(h, screen.dpr);

  const { cols, rows } = view.map;
  const origin = mapOrigin(widthIn, heightIn, cols, rows);
  place(mapLayer, origin.x, origin.y, cols, rows);
  const testRows = (cols * 9) / 16;
  place(testLayer, origin.x, (heightIn - testRows) / 2, cols, testRows);
  drawTokens(view);

  const draft = draftOf(view);
  const marking = draft && draft.step > 1 ? draft : null;
  const testing = view.activity.kind === 'test' && view.activity.phase !== 'asking';
  mapLayer.hidden = mapState !== 'ready' || marking !== null || testing;
  fitLayer.toggleAttribute('hidden', marking === null);
  if (marking) {
    drawFit(fitLayer, marking, h, screen);
  } else {
    fitLayer.replaceChildren();
  }
  el('top-edge').hidden = draft?.step !== 2;
}

/** The same words at the top and, turned round, at the bottom. */
function drawMessages(): void {
  let first = '';
  let second = '';
  if (!view) {
    first = status === 'connected' ? 'Loading map…' : 'Waiting for the DM\'s computer…';
  } else if (testTime) {
    [first, second] = [testTime, testFps];
  } else if (fitError) {
    first = fitError;
  } else if (view.activity.kind === 'play') {
    first = mapState === 'loading' ? 'Loading map…'
      : mapState === 'failed' ? 'Map could not load. Check the DM screen.' : '';
  }
  for (const id of ['message-top', 'message-bottom']) {
    const box = el(id);
    box.hidden = first === '' && second === '';
    const [a, b] = box.children;
    if (a) setText(a, first);
    if (b) setText(b, second);
  }
}

/** "Reconnecting…" goes in the dark margin beside the map, or in small tabs if there is none. */
function drawLost(): void {
  el('lost').hidden = !lost;
  if (!lost || !view) return;
  const { widthIn, heightIn, h } = geometry();
  const { dpr } = screenSize();
  const { cols, rows } = view.map;
  const { x, y } = mapOrigin(widthIn, heightIn, cols, rows);
  const ys = [[x, y], [x + cols, y], [x + cols, y + rows], [x, y + rows]]
    .map(([px = 0, py = 0]) => project(h, { x: px, y: py }).y / dpr);
  const a = project(h, { x: widthIn / 2, y: heightIn / 2 });
  const b = project(h, { x: widthIn / 2 + 1, y: heightIn / 2 });
  const tabDepth = (0.75 * Math.hypot(b.x - a.x, b.y - a.y)) / dpr;
  const margins = { 'lost-top': Math.min(...ys), 'lost-bottom': window.innerHeight - Math.max(...ys) };
  for (const [id, margin] of Object.entries(margins)) {
    const text = el(id);
    const roomy = margin >= 80;
    text.style.fontSize = roomy ? '64px' : `${tabDepth * 0.7}px`;
    text.style.lineHeight = roomy ? '1.2' : `${tabDepth}px`;
  }
}

/** Reports at once, except that a new screen size alone waits until it stops changing. */
function sendStatus(settled = false): void {
  if (status !== 'connected') return;
  const screen = screenSize();
  const size = JSON.stringify(screen);
  const urgent = sentStatus === null || sentStatus.audioReady !== audioReady || sentStatus.map !== mapState;
  // A window squashed this small (or an enormous wall of screens) cannot be described to the server.
  const sendable = [screen.w, screen.h].every((n) => n >= MIN_SCREEN_PX && n <= MAX_SCREEN_PX);
  const resized = sentStatus !== null && size !== JSON.stringify(sentStatus.screen);
  if (sendable && !urgent && resized && !settled) {
    if (size === settling) return;
    window.clearTimeout(resizeTimer);
    settling = size;
    resizeTimer = window.setTimeout(() => sendStatus(true), RESIZE_SETTLE_MS);
    return;
  }
  window.clearTimeout(resizeTimer);
  settling = '';
  if (!sendable || (!urgent && !resized)) return;
  sentStatus = { screen, audioReady, map: mapState };
  send({ name: 'table.status', status: sentStatus });
}

function render(): void {
  drawBoard();
  drawMessages();
  drawLost();
  // Fit and the load test need to be seen; otherwise the button stays until sound is allowed.
  const wasHidden = el('start').hidden;
  el('start').hidden = !soundChecked || audioReady || (view !== null && view.activity.kind !== 'play');
  if (wasHidden && !el('start').hidden) el('start-button').focus();
  sendStatus();
}

const connection = connect({
  role: 'table',
  onView(next) {
    view = next;
    window.clearTimeout(lostTimer);
    lostTimer = 0;
    lost = false;
    const draft = draftOf(next);
    if (draft?.step !== 2) carry = null;
    if (next.map.url !== mapUrl) {
      mapUrl = next.map.url;
      loadMap();
    }
    render();
    loadTest.update(next.activity);
  },
  onStatus(next) {
    status = next.state;
    if (next.state === 'connected') sentStatus = null;
    if (next.state === 'lost') {
      carry = null;
      window.clearTimeout(lostTimer);
      lostTimer = window.setTimeout(() => {
        lost = view !== null;
        drawLost();
      }, Math.max(0, next.since + LOST_AFTER_MS - Date.now()));
    }
    // A table needs no sign-in, so it just tries again.
    if (next.state === 'replaced' || next.state === 'signed-out') {
      window.setTimeout(() => connection.retryNow(), LOST_AFTER_MS);
    }
    // "connecting" is reported inside connect(), before `connection` and the rest exist.
    if (next.state !== 'connecting') render();
  },
});

function send(cmd: Command): void {
  void connection.request(cmd).then((result) => {
    if (!result.ok && result.error !== 'lost') showError(result.error);
  });
}

function showError(error: ErrorCode): void {
  const text = error === 'corners-cross' ? 'Corners cannot cross.'
    : error === 'out-of-reach' ? 'The projector cannot reach farther. Go back and use a smaller rectangle.' : '';
  if (!text || view?.activity.kind !== 'fit') return;
  fitError = text;
  window.clearTimeout(errorTimer);
  errorTimer = window.setTimeout(() => {
    fitError = '';
    drawMessages();
  }, ERROR_MS);
  drawMessages();
}

const loadTest = createLoadTest({
  send,
  audio: () => audio,
  show(time, fps) {
    if (time === testTime && fps === testFps) return;
    testTime = time;
    testFps = fps;
    drawMessages();
  },
});

function loadMap(): void {
  window.clearTimeout(mapRetry);
  image.removeAttribute('src');
  image.src = mapUrl;
}
image.addEventListener('load', () => {
  mapState = 'ready';
  render();
});
image.addEventListener('error', () => {
  mapState = 'failed';
  mapRetry = window.setTimeout(loadMap, MAP_RETRY_MS);
  render();
});

function soundChanged(): void {
  audioReady = audio?.state === 'running';
  render();
}

async function unlockSound(): Promise<void> {
  if (!audio) {
    audio = new AudioContext();
    audio.addEventListener('statechange', soundChanged);
  }
  // While sound is blocked, resume() stays pending until a press.
  await Promise.race([
    audio.resume(),
    new Promise((resolve) => window.setTimeout(resolve, SOUND_CHECK_MS)),
  ]).catch((error: unknown) => console.error(error));
  soundChecked = true;
  soundChanged();
}
el('start-button').addEventListener('click', () => void unlockSound());

let idleTimer = 0;
function wakeCursor(): void {
  document.body.classList.remove('idle');
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => document.body.classList.add('idle'), IDLE_MS);
}
document.addEventListener('pointermove', wakeCursor);
document.addEventListener('pointerdown', wakeCursor);
wakeCursor();

window.addEventListener('resize', () => {
  carry = null;
  render();
});

/* Corner control by mouse and keys, while the DM has step 2 of the fit open. */

const cornerStep = (): FitDraft | null => {
  const draft = draftOf(view);
  return draft?.step === 2 ? draft : null;
};

/** Selections and nudges not yet sent, in order. A step of 0, 0 only selects. */
let queued: { corner: CornerIndex; dx: number; dy: number }[] = [];
let nudging = false;

/** One nudge at a time, so a held key never outruns the connection. */
async function sendQueued(): Promise<void> {
  if (nudging) return;
  nudging = true;
  for (let head = queued[0]; head && cornerStep(); head = queued[0]) {
    const { corner } = head;
    const clamp = (n: number): number => Math.min(Math.max(n, -MAX_NUDGE_PX), MAX_NUDGE_PX);
    const dx = clamp(head.dx);
    const dy = clamp(head.dy);
    head.dx -= dx;
    head.dy -= dy;
    if (head.dx === 0 && head.dy === 0) queued.shift();
    if (dx === 0 && dy === 0) {
      send({ name: 'fit.select', corner });
      continue;
    }
    const result = await connection.request({ name: 'fit.nudge', corner, dx, dy });
    if (result.ok) continue;
    if (result.error === 'lost') break;
    showError(result.error);
  }
  queued = [];
  nudging = false;
}

/** Moves made while one is on its way are added together. */
function queueCorner(corner: CornerIndex, dx = 0, dy = 0): void {
  const last = queued.at(-1);
  if (last?.corner === corner) {
    last.dx += dx;
    last.dy += dy;
  } else {
    queued.push({ corner, dx, dy });
  }
  void sendQueued();
}

document.addEventListener('click', (e) => {
  const draft = cornerStep();
  if (!draft || e.detail === 0) return;
  if (carry) {
    if (carry.dropped) return;
    const dropped = carry;
    dropped.dropped = true;
    void connection.request({ name: 'fit.corner', corner: dropped.corner, to: dropped.at }).then((result) => {
      if (carry === dropped) carry = null;
      render();
      if (!result.ok && result.error !== 'lost') showError(result.error);
    });
    return;
  }
  const { dpr } = screenSize();
  const near = draft.corners
    .map((p, i) => ({ i, p, distance: Math.hypot(p.x / dpr - e.clientX, p.y / dpr - e.clientY) }))
    .sort((a, b) => a.distance - b.distance)[0];
  if (!near || near.distance > PICK_PX) return;
  const corner = cornerIndex(near.i);
  if (corner === null) return;
  carry = {
    corner, at: near.p, dropped: false,
    grab: { x: near.p.x - e.clientX * dpr, y: near.p.y - e.clientY * dpr },
  };
  queueCorner(corner);
});

document.addEventListener('pointermove', (e) => {
  const draft = cornerStep();
  if (!draft || !carry || carry.dropped) return;
  const screen = screenSize();
  const clamp = (n: number, max: number): number => Math.min(Math.max(n, 0), max);
  const at = {
    x: clamp(e.clientX * screen.dpr + carry.grab.x, screen.w),
    y: clamp(e.clientY * screen.dpr + carry.grab.y, screen.h),
  };
  const corners = withCorner(draft.corners, carry.corner, at);
  // An impossible shape is not drawn: the corner stays at the last good place.
  if (checkFit({ screen, corners, widthIn: draft.widthIn, heightIn: draft.heightIn }) !== 'ok') return;
  carry.at = at;
  drawBoard();
});

document.addEventListener('keydown', (e) => {
  const draft = cornerStep();
  if (!draft || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    carry = null;
    drawBoard();
    return;
  }
  const corner = cornerIndex(Number(e.key) - 1);
  if (corner !== null) {
    // Remembered at once, so an arrow pressed before the next view moves this corner.
    draft.selected = corner;
    queueCorner(corner);
    return;
  }
  const delta = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  }[e.key];
  if (!delta) return;
  e.preventDefault();
  const step = e.shiftKey ? 20 : 1;
  const [dx = 0, dy = 0] = delta;
  // A selection still waiting to be sent is newer than the view.
  queueCorner(queued.at(-1)?.corner ?? draft.selected, dx * step, dy * step);
});

render();
void unlockSound();
