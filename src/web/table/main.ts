/** Table display: connection, sound unlock, messages, and the warped board the other parts draw on. */
import {
  BOARD_PX_PER_IN, DEFAULT_HEIGHT_IN, DEFAULT_WIDTH_IN, defaultCorners, homography, invert, project,
  sameScreen, toCss,
} from '../../shared/fit.ts';
import type { Mat3 } from '../../shared/fit.ts';
import type {
  Command, Corners, ErrorCode, FitDraft, Point, Screen, ScreenCorner, TableMap, TableStatus, TableToken,
  TableView,
} from '../../shared/protocol.ts';
import { litArea, squareToTable, tableToSquare, viewOrigin } from '../../shared/table-view.ts';
import { loadArt } from '../common/art.ts';
import { createBoard } from '../common/board.ts';
import type { Light, TableCamera } from '../common/board.ts';
import { connect } from '../common/connection.ts';
import type { ConnStatus } from '../common/connection.ts';
import { byId, el, setText } from '../common/dom.ts';
import { createOutput } from '../common/output.ts';
import { createTokenLayer } from '../common/tokens.ts';
import { drawTurnMark, turnWords } from '../common/turn.ts';
import { createCornerControl } from './corners.ts';
import { drawFit } from './fit-overlay.ts';
import { createHandoutLayer } from './handout.ts';
import { createHold } from './hold.ts';
import { createLoadTest } from './load-test.ts';
import { drawMeasure } from './measure.ts';

/** The server refuses a status with a screen side outside these (src/shared/parse.ts). */
const MIN_SCREEN_PX = 200;
const MAX_SCREEN_PX = 16384;
const LOST_AFTER_MS = 3000;
const IDLE_MS = 3000;
const RESIZE_SETTLE_MS = 200;
const FIT_ERROR_MS = 4000;
const MOVE_MESSAGE_MS = 3000;
/** A map that loads faster than this needs no message. */
const LOADING_AFTER_MS = 1000;
/** How far beside a token a press still counts, in CSS px. Tokens can be 10 px wide. */
const NEAR_PX = 12;
const TEST_MAP_COLS = 40;
/** The longest wait for the cookie before connecting without it. */
const PASS_MS = 3000;
const PASS_RETRY_MS = 5000;
/** What the last view said of the words, for the messages before the first one. */
const TEXT_KEY = 'dmtk-table-text';

const board = el('board');
const mapLayer = el('map-layer');
const pictureLayer = el('picture');
const testLayer = el('test-layer');
const fitLayer = byId('fit-layer', SVGSVGElement);
const measureLayer = byId('measure', SVGSVGElement);
const landing = el('landing');
const videoHost = el('youtube');
const turnMark = byId('turn-mark', SVGSVGElement);

let view: TableView | null = null;
let status: ConnStatus['state'] = 'connecting';
let lost = false;
let lostTimer = 0;
let videoCorner: ScreenCorner = 'bottom-right';
let soundChecked = false;
let slowKey = '';
let loadingKey = '';
let loadingTimer = 0;
let notice = '';
let noticeTimer = 0;
let drawnCamera = '';
let testTime = '';
let testFps = '';
let sentStatus: TableStatus | null = null;
let resizeTimer = 0;
/** This screen's number, and whether its mouse may move tokens. Null until the server says. */
let screenNumber: number | null = null;
let mayMove: boolean | null = null;
/** The screen size the resize timer is waiting to report. */
let settling = '';
let bothSides = savedBothSides();
/** The cookie came after the connection, which must be made again for it. */
let needsReconnect = false;

const screenSize = (): Screen => {
  const dpr = window.devicePixelRatio;
  return { w: Math.round(window.innerWidth * dpr), h: Math.round(window.innerHeight * dpr), dpr };
};

const draftOf = (v: TableView | null): FitDraft | null =>
  v?.activity.kind === 'fit' ? v.activity.draft : null;

function savedBothSides(): boolean {
  try {
    return window.localStorage.getItem(TEXT_KEY) !== 'once';
  } catch {
    return true; // storage is blocked
  }
}

/** Whether words are there twice, for both long sides of the table, or once and upright. */
function drawSides(): void {
  document.body.dataset['text'] = bothSides ? 'both' : 'once';
}
function setSides(next: boolean): void {
  if (next === bothSides) return;
  bothSides = next;
  drawSides();
  try {
    window.localStorage.setItem(TEXT_KEY, next ? 'both' : 'once');
  } catch {
    // Storage is blocked: the next view after a reload says it again.
  }
}

interface Geometry { corners: Corners; widthIn: number; heightIn: number; h: Mat3 }

/** The saved fit if it is for this screen, else the default. */
function savedGeometry(): Geometry {
  const screen = screenSize();
  const saved = view?.fit;
  const { corners, widthIn, heightIn } = saved && sameScreen(saved.screen, screen) ? saved : {
    corners: defaultCorners(screen, DEFAULT_WIDTH_IN, DEFAULT_HEIGHT_IN),
    widthIn: DEFAULT_WIDTH_IN, heightIn: DEFAULT_HEIGHT_IN,
  };
  return { corners, widthIn, heightIn, h: homography(corners, widthIn, heightIn) };
}

/** What the board is warped by: the draft while fitting. */
function geometry(): Geometry {
  const draft = draftOf(view);
  if (!draft) return savedGeometry();
  const { widthIn, heightIn } = draft;
  const corners = cornerControl.corners(draft);
  return { corners, widthIn, heightIn, h: homography(corners, widthIn, heightIn) };
}

/** Projector pixels per inch, across and down, around a table point. */
function pxPerInAt(h: Mat3, p: Point): number {
  const from = project(h, p);
  const [right, down] = [project(h, { x: p.x + 1, y: p.y }), project(h, { x: p.x, y: p.y + 1 })];
  return Math.max(Math.hypot(right.x - from.x, right.y - from.y), Math.hypot(down.x - from.x, down.y - from.y));
}

/** The tiles follow the saved fit, so that a draft does not load the map again for every nudge. */
function light(): Light {
  const { corners, widthIn, heightIn, h } = savedGeometry();
  const lit = litArea({ screen: screenSize(), corners, widthIn, heightIn });
  const places = [{ x: 0, y: 0 }, ...lit].map(({ x, y }) => ({ x: x + widthIn / 2, y: y + heightIn / 2 }));
  return { lit, pxPerIn: Math.max(...places.map((p) => pxPerInAt(h, p))) };
}

/** The map as it is drawn now, which lags behind the view during a table view change. */
function drawnMap(): { map: TableMap; camera: TableCamera; origin: Point; h: Mat3; back: Mat3 } | null {
  const camera = picture.camera();
  if (!view || !camera) return null;
  const { widthIn, heightIn, h } = geometry();
  return {
    map: view.map, camera, h, back: invert(h),
    origin: viewOrigin(widthIn, heightIn, camera.centre, camera.scale),
  };
}

/** A point of the page, in CSS px, as a point of the map in squares. */
function toSquare(x: number, y: number): Point | null {
  const drawn = drawnMap();
  if (!drawn) return null;
  const { dpr } = screenSize();
  return tableToSquare(drawn.origin, drawn.camera.scale, project(drawn.back, { x: x * dpr, y: y * dpr }));
}

function place(element: HTMLElement, x: number, y: number, width: number, height: number): void {
  element.style.left = `${x * BOARD_PX_PER_IN}px`;
  element.style.top = `${y * BOARD_PX_PER_IN}px`;
  element.style.width = `${width * BOARD_PX_PER_IN}px`;
  element.style.height = `${height * BOARD_PX_PER_IN}px`;
}

function drawMap(): void {
  const drawn = drawnMap();
  mapLayer.hidden = drawn === null;
  if (!drawn || !view) return tokens.draw([], BOARD_PX_PER_IN, null, null);
  const { map, camera, origin, h } = drawn;
  const { scale } = camera;
  const unit = scale * BOARD_PX_PER_IN;
  place(mapLayer, origin.x, origin.y, map.cols * scale, map.rows * scale);
  const { left, top, right, bottom } = camera.area;
  place(pictureLayer, left * scale, top * scale, (right - left) * scale, (bottom - top) * scale);

  // Tokens glide when they move, but not when the whole table view jumps.
  const at = JSON.stringify([map.key, camera]);
  if (at !== drawnCamera) mapLayer.classList.add('still');
  const placed = hold.placed(view.tokens);
  const turnId = view.turn && 'tokenId' in view.turn ? view.turn.tokenId : null;
  tokens.draw(placed, unit, hold.heldId(), turnId);
  const marked = placed.find(({ id }) => id === turnId);
  drawTurnMark(turnMark, marked ?? null, unit);
  if (at !== drawnCamera) {
    drawnCamera = at;
    void mapLayer.offsetWidth; // applies the new places before gliding is allowed again
    mapLayer.classList.remove('still');
  }

  const screen = screenSize();
  drawMeasure(measureLayer, view.measure, unit, bothSides, (p) => {
    const { x, y } = project(h, squareToTable(origin, scale, p));
    return x > 0 && y > 0 && x < screen.w && y < screen.h;
  });
  const target = hold.landing();
  landing.hidden = target === null;
  if (target) place(landing, target.col * scale, target.row * scale, target.side * scale, target.side * scale);
}

function drawBoard(): void {
  board.hidden = view === null;
  // It goes on being drawn under a handout, so that a hide has blacked out its squares by the take down.
  board.style.visibility = handout.isUp() ? 'hidden' : '';
  if (!view) return;
  const { widthIn, heightIn, h } = geometry();
  const screen = screenSize();
  board.style.transform = toCss(h, screen.dpr);
  board.dataset['picture'] = picture.isComplete() ? 'ready' : 'loading';

  const testRows = (TEST_MAP_COLS * 9) / 16;
  place(testLayer, (widthIn - TEST_MAP_COLS) / 2, (heightIn - testRows) / 2, TEST_MAP_COLS, testRows);
  drawMap();

  const draft = draftOf(view);
  const marking = draft && draft.step > 1 ? draft : null;
  const testing = view.activity.kind === 'test' && view.activity.phase !== 'asking';
  if (marking || testing) mapLayer.hidden = true;
  fitLayer.toggleAttribute('hidden', marking === null);
  if (marking) {
    drawFit(fitLayer, marking, h, screen);
  } else {
    fitLayer.replaceChildren();
  }
  el('top-edge').hidden = draft?.step !== 2;
}

/** Says nothing for a map that loads quickly. */
function isLoadingSlowly(): boolean {
  if (!view || picture.state() !== 'loading') return false;
  const { key } = view.map;
  if (loadingKey !== key) {
    loadingKey = key;
    window.clearTimeout(loadingTimer);
    loadingTimer = window.setTimeout(() => {
      slowKey = key;
      drawMessages();
    }, LOADING_AFTER_MS);
  }
  return slowKey === key;
}

/** The same words at the top and, turned round, at the bottom, which the page's styles hide for a TV. */
function drawMessages(): void {
  let first = '';
  let second = '';
  if (!view) {
    first = status === 'connected' ? 'Loading map…' : 'Waiting for the DM\'s computer…';
  } else if (testTime) {
    [first, second] = [testTime, testFps];
  } else if (notice) {
    first = notice;
  } else if (view.activity.kind === 'play' && status === 'connected') {
    first = picture.state() === 'failed' ? 'Map could not load. Check the DM screen.'
      : isLoadingSlowly() ? 'Loading map…' : '';
  }
  for (const id of ['message-top', 'message-bottom']) {
    const box = el(id);
    box.hidden = first === '' && second === '';
    const [a, b] = box.children;
    if (a) setText(a, first);
    if (b) setText(b, second);
  }
  drawTurnWords(first !== '' || second !== '');
}

/** Anything else that is said takes their place. */
function drawTurnWords(hasMessage: boolean): void {
  const isClear = !hasMessage && !lost && !handout.isUp() && view?.activity.kind === 'play';
  const words = isClear && view?.turn ? turnWords(view.turn, view.tokens) : '';
  for (const id of ['turn-top', 'turn-bottom']) {
    const line = el(id);
    line.hidden = words === '';
    setText(line, words);
  }
}

/** "Reconnecting…" goes in the dark margin beside the map, or in small tabs if there is none. */
function drawLost(): void {
  el('lost').hidden = !lost;
  if (!lost || !view) return;
  const { widthIn, heightIn, h } = geometry();
  const { dpr } = screenSize();
  const drawn = drawnMap();
  const { cols, rows } = view.map;
  const corners = [[0, 0], [cols, 0], [cols, rows], [0, rows]] as const;
  const ys = drawn ? corners.map(([x, y]) =>
    project(h, squareToTable(drawn.origin, drawn.camera.scale, { x, y })).y / dpr) : [0, window.innerHeight];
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
  const shownHandout = handout.status();
  const urgent = sentStatus === null || sentStatus.audioReady !== output.ready() || sentStatus.map !== picture.state()
    || JSON.stringify(sentStatus.handout) !== JSON.stringify(shownHandout);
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
  sentStatus = { screen, audioReady: output.ready(), map: picture.state(), handout: shownHandout };
  send({ name: 'table.status', status: sentStatus });
}

/** Everything else keeps clear of the corner with the video. */
function drawVideo(): void {
  // A video that is fading out stays where it was.
  videoCorner = view?.sound.video?.corner ?? videoCorner;
  if (videoHost.hidden) delete document.body.dataset['video'];
  else document.body.dataset['video'] = videoCorner;
}

function isOverVideo(x: number, y: number): boolean {
  const { left, top, right, bottom } = videoHost.getBoundingClientRect();
  return x >= left && x < right && y >= top && y < bottom;
}

function render(): void {
  drawVideo();
  // A video that is fading out still counts.
  handout.update(view?.handout ?? null, videoHost.hidden ? null : videoCorner, view?.activity.kind === 'play', bothSides);
  if (handout.isUp()) hold.end();
  drawBoard();
  drawMessages();
  drawLost();
  // Fit and the load test need to be seen; otherwise the button stays until sound is allowed.
  const wasHidden = el('start').hidden;
  el('start').hidden = !soundChecked || output.ready() || (view !== null && view.activity.kind !== 'play');
  if (wasHidden && !el('start').hidden) el('start-button').focus();
  sendStatus();
}

const art = loadArt(() => render());
const handout = createHandoutLayer(el('handout'), () => render());
const picture = createBoard(pictureLayer, () => render());
const tokens = createTokenLayer<TableToken>(el('tokens'), art, null, () => bothSides);
const cornerControl = createCornerControl({
  draft() {
    const draft = draftOf(view);
    return draft?.step === 2 ? draft : null;
  },
  screen: screenSize,
  request: (cmd) => connection.request(cmd),
  send, showError,
  redraw: () => render(),
});
const hold = createHold({
  view: () => (view?.activity.kind === 'play' && !mapLayer.hidden && !handout.isUp() && el('start').hidden
    ? view : null),
  isConnected: () => status === 'connected',
  // A token that is dragged over the video cannot be put down under it.
  toSquare: (x, y) => (isOverVideo(x, y) ? null : toSquare(x, y)),
  tokenAt(x, y) {
    const p = toSquare(x, y);
    const beside = toSquare(x + 1, y);
    if (!p || !beside) return null;
    return tokens.at(p, NEAR_PX * Math.hypot(beside.x - p.x, beside.y - p.y));
  },
  move: (tokenId, to, input) => connection.request({ name: 'token.move', tokenId, to, input }),
  say: (text) => say(text, MOVE_MESSAGE_MS),
  onPress: ({ id }) => tokens.bringToFront(id),
  redraw: () => drawBoard(),
});

const output = createOutput({
  videoHost,
  send: (sound) => send({ name: 'sound.status', status: sound }),
  onChange: () => render(),
});

/** The cookie by which the DM's Allow knows this screen again. Without it the page still shows the map. */
async function askForPass(): Promise<boolean> {
  try {
    const answer = await fetch('/api/table', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(PASS_MS),
    });
    return answer.ok;
  } catch (error) {
    console.warn('No table cookie:', error);
    return false;
  }
}

function drawScreenNote(): void {
  const isOff = mayMove === false && screenNumber !== null;
  el('screen-note').hidden = !isOff;
  if (isOff) document.body.dataset['mouse'] = 'off';
  else delete document.body.dataset['mouse'];
  if (isOff) setText(el('screen-note'), `Screen ${screenNumber}: the mouse is off until the DM allows it.`);
}

drawSides();
// Said before the wait, which is long if the computer cannot be reached.
drawMessages();
const hasPass = await askForPass();

const connection = connect({
  role: 'table',
  onScreen(number) {
    screenNumber = number;
    drawScreenNote();
  },
  onMouse(allowed) {
    mayMove = allowed;
    drawScreenNote();
  },
  onView(next, lateMs) {
    hold.update(next);
    view = next;
    setSides(next.textBothSides);
    window.clearTimeout(lostTimer);
    lostTimer = 0;
    lost = false;
    const draft = draftOf(next);
    if (draft?.step !== 2) cornerControl.letGo();
    picture.update(next.map, light());
    art.keepOnly(next.tokens.map((token) => token.art));
    output.update(next.sound, lateMs);
    render();
    loadTest.update(next.activity);
    reconnectForPass();
  },
  onStatus(next) {
    status = next.state;
    if (next.state === 'connected') {
      sentStatus = null;
      needsReconnect = false; // this connection was made with the cookie
    }
    if (next.state === 'lost') {
      output.lost(Date.now() - next.since);
      cornerControl.letGo();
      hold.end();
      window.clearTimeout(lostTimer);
      lostTimer = window.setTimeout(() => {
        lost = view !== null;
        drawMessages();
        drawLost();
      }, Math.max(0, next.since + LOST_AFTER_MS - Date.now()));
    }
    // A table needs no sign-in, so it just tries again.
    if (next.state === 'replaced' || next.state === 'signed-out') {
      output.lost(0);
      window.setTimeout(() => connection.retryNow(), LOST_AFTER_MS);
    }
    // "connecting" is reported inside connect(), before `connection` and the rest exist.
    if (next.state !== 'connecting') render();
  },
});

/** Without the cookie the DM could never allow this screen. */
async function askAgain(): Promise<void> {
  if (!await askForPass()) return void window.setTimeout(() => void askAgain(), PASS_RETRY_MS);
  needsReconnect = true;
  reconnectForPass();
}
/** Not while a load test measures, which would end with the connection. */
function reconnectForPass(): void {
  const isMeasuring = status === 'connected' && view?.activity.kind === 'test' && view.activity.phase !== 'asking';
  if (!needsReconnect || isMeasuring) return;
  needsReconnect = false;
  // One that is allowed had its cookie all along.
  if (mayMove !== true) connection.reconnect();
}
if (!hasPass) window.setTimeout(() => void askAgain(), PASS_RETRY_MS);

function send(cmd: Command): void {
  void connection.request(cmd).then((result) => {
    if (!result.ok && result.error !== 'lost') showError(result.error);
  });
}

function showError(error: ErrorCode): void {
  const text = error === 'corners-cross' ? 'Corners cannot cross.'
    : error === 'out-of-reach' ? 'The projector cannot reach farther. Go back and use a smaller rectangle.' : '';
  if (text && view?.activity.kind === 'fit') say(text, FIT_ERROR_MS);
}

function say(text: string, ms: number): void {
  notice = text;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice = '';
    drawMessages();
  }, ms);
  drawMessages();
}

const loadTest = createLoadTest({
  send,
  audio: () => output.audio(),
  show(time, fps) {
    if (time === testTime && fps === testFps) return;
    testTime = time;
    testFps = fps;
    drawMessages();
  },
});

async function unlockSound(): Promise<void> {
  await output.unlock();
  soundChecked = true;
  render();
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
  cornerControl.letGo();
  hold.end();
  if (view) picture.update(view.map, light());
  render();
});

/* The browser's own gestures would move the picture away from the marks on the table. */
const block = (e: Event): void => e.preventDefault();
for (const type of ['contextmenu', 'wheel', 'touchmove', 'gesturestart', 'gesturechange', 'dragstart']) {
  document.addEventListener(type, block, { passive: false });
}
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && ['+', '-', '=', '_', '0'].includes(e.key)) e.preventDefault();
});

render();
void unlockSound();
