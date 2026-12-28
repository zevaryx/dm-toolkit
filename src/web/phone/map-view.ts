/** The map with the phone's own pan and zoom: the picture, the tokens, the turn mark and the outline of a move. */
import { panBy, toPicture, toScreen, wholeMap, zoomAt } from '../../shared/camera.ts';
import type { Camera, Size } from '../../shared/camera.ts';
import type { GameView, PlayerMap, PlayerToken, Point, Square, TokenSize } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';
import type { Art } from '../common/art.ts';
import { createBoard, DETAIL } from '../common/board.ts';
import type { Rect } from '../common/board.ts';
import { byId, el } from '../common/dom.ts';
import { createGestures } from '../common/gestures.ts';
import type { Gesture } from '../common/gestures.ts';
import { createTokenLayer } from '../common/tokens.ts';
import type { PhoneTokens } from '../common/tokens.ts';
import { drawTurnMark, PHONE_MIN_HEAD_PX } from '../common/turn.ts';
import { ownToken } from './move.ts';

/** The camera's picture units in a square, so that its greatest zoom, 8, is 96 px a square. */
const UNITS = 12;
const START_PX = 44;
const ZOOM_STEP = 1.5;
/** The picture is loaded again at another detail once the zoom has changed by this factor. */
const REDRAW_FACTOR = 1.4;
/** The loaded area is rounded out to this many squares, so that small pans do not change it. */
const ROUND_TO = 4;
/** What Safari on a phone can hold twice. */
const MAX_PIXELS = 6_000_000;
const SETTLE_MS = 100;
/** The least size of what a finger can take hold of. */
const TARGET_PX = 44;
const SLACK = 1e-6;

export interface MapView {
  /**
   * `tokens`: as they are drawn, which is ahead of the view while a move is on its way. `follow`: the
   * own token was moved by someone else. Null: no map, and nothing of the last one is kept.
   */
  update(view: GameView | null, tokens: readonly PlayerToken[], follow: boolean): void;
  setOutline(at: Square | null, size: TokenSize): void;
  isOnOutline(at: Point): boolean;
  /** `none`: there is no map to show. */
  state(): 'none' | 'loading' | 'ready' | 'failed';
  /** Fractional squares, also outside the map. */
  toSquares(at: Point): Point;
  /** Null outside the map. */
  squareAt(at: Point): Square | null;
  tokenAt(at: Point): PlayerToken | null;
  centreOnOwn(): void;
  zoom(direction: 'in' | 'out' | 'whole'): void;
  pan(dx: number, dy: number): void;
  bringIntoView(at: Square, size: TokenSize): void;
  /** Another token picture has loaded. */
  redrawTokens(): void;
  /** Ends a press that would act on what is gone. */
  dropPress(): void;
  cancelDrag(): boolean;
}

export function createMapView(o: {
  art: Art; tokens: PhoneTokens;
  press(at: Point): Gesture;
  /** The answer of `state` may have changed. */
  onState(): void;
}): MapView {
  const host = el('viewport');
  const pictureLayer = el('picture');
  const tokenLayer = el('token-map');
  const layers = [el('map'), tokenLayer];
  const turnMark = byId('turn-mark', SVGSVGElement);
  const outline = el('outline');

  let size: Size = { w: 0, h: 0 };
  let picture: Size = { w: 1, h: 1 };
  let camera: Camera = { x: 0, y: 0, zoom: 1 };
  /** Until the first pan or zoom the view is where it began, also when the size changes. */
  let isUntouched = true;
  let isWhole = false;
  let view: GameView | null = null;
  let map: PlayerMap | null = null;
  let key = '';
  let drawn: readonly PlayerToken[] = [];
  /** The side of a square for which the layers are drawn. They are scaled to the zoom of the moment. */
  let unit = START_PX;
  /** What the board was asked for. */
  let asked: { area: Rect; unit: number } | null = null;
  let chosen: { at: Square; side: number } | null = null;
  let frame = 0;
  let settling = 0;

  const board = createBoard(pictureLayer, () => {
    placePicture();
    o.onState();
  });
  const tokens = createTokenLayer<PlayerToken>(el('tokens'), o.art, o.tokens);

  const unitNow = (): number => camera.zoom * UNITS;
  const hasMap = (): boolean => map !== null && size.w > 0;
  const middle = (): Point => ({ x: size.w / 2, y: size.h / 2 });
  const screenOf = (square: Point): Point => toScreen(camera, size, { x: square.x * UNITS, y: square.y * UNITS });
  function toSquares(at: Point): Point {
    const { x, y } = toPicture(camera, size, at);
    return { x: x / UNITS, y: y / UNITS };
  }

  // ---- Drawing

  function placePicture(): void {
    const area = board.camera()?.area;
    if (!area) return;
    pictureLayer.style.left = `${area.left * unit}px`;
    pictureLayer.style.top = `${area.top * unit}px`;
    pictureLayer.style.width = `${(area.right - area.left) * unit}px`;
    pictureLayer.style.height = `${(area.bottom - area.top) * unit}px`;
    host.dataset['picture'] = board.isComplete() ? 'ready' : 'loading';
  }

  function drawTokens(still: boolean): void {
    const turnId = view?.turn && 'tokenId' in view.turn ? view.turn.tokenId : null;
    // Tokens glide when they move, but not when all of them get another size.
    if (still) tokenLayer.classList.add('still');
    tokens.draw(drawn, unit, null, turnId);
    drawTurnMark(turnMark, drawn.find(({ id }) => id === turnId) ?? null, unit, PHONE_MIN_HEAD_PX);
    if (!still) return;
    void tokenLayer.offsetWidth; // applies the new places before gliding is allowed again
    tokenLayer.classList.remove('still');
  }

  /** The visible part of the map, in squares. */
  function visible({ cols, rows }: PlayerMap): Rect {
    const from = toSquares({ x: 0, y: 0 });
    const to = toSquares({ x: size.w, y: size.h });
    return { left: Math.max(from.x, 0), top: Math.max(from.y, 0), right: Math.min(to.x, cols), bottom: Math.min(to.y, rows) };
  }

  /** The view and half a view more on each side. */
  function around({ left, top, right, bottom }: Rect, { cols, rows }: PlayerMap): Rect {
    const [across, down] = [(right - left) / 2, (bottom - top) / 2];
    const low = (n: number): number => Math.max(0, Math.floor(n / ROUND_TO) * ROUND_TO);
    const high = (n: number, most: number): number => Math.min(most, Math.ceil(n / ROUND_TO) * ROUND_TO);
    return { left: low(left - across), top: low(top - down), right: high(right + across, cols), bottom: high(bottom + down, rows) };
  }

  function isLoadedFor(rect: Rect): boolean {
    if (!asked) return false;
    const { area } = asked;
    const factor = unitNow() / asked.unit;
    return rect.left >= area.left - SLACK && rect.top >= area.top - SLACK && rect.right <= area.right + SLACK
      && rect.bottom <= area.bottom + SLACK && factor < REDRAW_FACTOR && factor > 1 / REDRAW_FACTOR;
  }

  /** `isNew`: the map has changed, or what is revealed. */
  function loadPicture(isNew: boolean): void {
    if (!map || !hasMap()) return;
    const rect = visible(map);
    const isLoaded = isLoadedFor(rect);
    if (isLoaded && !isNew) return;
    if (!isLoaded) asked = { area: around(rect, map), unit: unitNow() };
    if (!asked) return;
    const { left, top, right, bottom } = asked.area;
    const centre = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const [w, h] = [(right - left) / 2, (bottom - top) / 2];
    // A little less than the limit, because the board rounds up.
    const most = Math.max(1, Math.floor(Math.sqrt(MAX_PIXELS / (4 * w * h)))) - 0.01;
    board.update({ ...map, centre, scale: 1 }, {
      lit: [{ x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h }],
      pxPerIn: Math.min(asked.unit * window.devicePixelRatio, most / DETAIL),
    });
  }

  function draw(): void {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    if (!hasMap()) return;
    const at = screenOf({ x: 0, y: 0 });
    for (const { style } of layers) style.transform = `translate(${at.x}px, ${at.y}px) scale(${unitNow() / unit})`;
    outline.hidden = chosen === null;
    if (chosen) {
      const from = screenOf({ x: chosen.at.col, y: chosen.at.row });
      outline.style.transform = `translate(${from.x}px, ${from.y}px)`;
      outline.style.width = outline.style.height = `${chosen.side * unitNow()}px`;
    }
    loadPicture(false);
  }

  /** Draws the layers at the size at which they are seen. */
  function settle(): void {
    window.clearTimeout(settling);
    settling = 0;
    if (!hasMap()) return;
    unit = unitNow();
    drawTokens(true);
    placePicture();
    draw();
  }

  function setCamera(next: Camera): void {
    const isZoomed = next.zoom !== camera.zoom;
    camera = next;
    frame ||= window.requestAnimationFrame(draw);
    if (!isZoomed) return;
    window.clearTimeout(settling);
    settling = window.setTimeout(settle, SETTLE_MS);
  }
  function touched(): void {
    isUntouched = isWhole = false;
  }

  // ---- Where the view is

  function around44(token: PlayerToken): Camera {
    const side = sizeInSquares(token.size);
    return {
      x: (token.col + side / 2) * UNITS, y: (token.row + side / 2) * UNITS,
      zoom: Math.max(START_PX / UNITS, wholeMap(size, picture).zoom),
    };
  }
  const own = (): PlayerToken | null => drawn.find(({ id }) => id === view?.me.tokenId) ?? null;

  /** On the own token, or the whole map without one. */
  function start(): void {
    const token = own();
    isUntouched = true;
    isWhole = token === null;
    camera = token ? around44(token) : wholeMap(size, picture);
  }

  function follow(token: PlayerToken): void {
    const { x, y } = around44(token);
    const at = toScreen(camera, size, { x, y });
    if (at.x < 0 || at.y < 0 || at.x > size.w || at.y > size.h) setCamera({ x, y, zoom: camera.zoom });
  }

  function resize(): void {
    // Zero while the page shows something else.
    if (host.clientWidth === 0 || host.clientHeight === 0) return;
    size = { w: host.clientWidth, h: host.clientHeight };
    if (!map) return;
    if (isUntouched) start();
    else camera = isWhole ? wholeMap(size, picture) : zoomAt(camera, size, picture, middle(), 1);
    settle();
  }
  new ResizeObserver(resize).observe(host);

  const gestures = createGestures({
    host,
    ignore: '#zoom, #lost button',
    isReady: hasMap,
    choose: o.press,
    size: () => size, picture: () => picture, camera: () => camera,
    setCamera(next) {
      touched();
      setCamera(next);
    },
    zoomFromMiddle: () => false,
    onPanEnd: () => undefined,
  });
  // Safari would zoom the page as well.
  host.addEventListener('gesturestart', (e) => e.preventDefault());

  return {
    update(next, shown, isMoved) {
      const before = view;
      view = next;
      map = next?.map ?? null;
      drawn = map ? shown : [];
      for (const layer of layers) layer.hidden = map === null;
      if (!map) {
        // Behind a cover the place in the map is kept, and no token is.
        drawTokens(true);
        gestures.dropPress();
        if (next) return;
        board.clear();
        key = '';
        asked = null;
        delete host.dataset['picture'];
        return;
      }
      const token = own();
      if (map.key !== key) {
        key = map.key;
        asked = null;
        picture = { w: map.cols * UNITS, h: map.rows * UNITS };
        start();
        gestures.newPicture();
        settle();
      } else if (token && isUntouched && isWhole) {
        start(); // it was not visible before
        settle();
      } else {
        if (before?.map === null) {
          // The view may have been zoomed or resized just before the cover, or behind it.
          if (isWhole) camera = wholeMap(size, picture);
          settle();
        } else {
          // While a zoom is under way the tokens keep the size of the last drawing.
          drawTokens(false);
        }
        if (token && isMoved) follow(token);
      }
      loadPicture(true);
      draw();
    },
    setOutline(at, tokenSize) {
      chosen = at && { at, side: sizeInSquares(tokenSize) };
      if (hasMap()) draw();
      else outline.hidden = true;
    },
    isOnOutline(at) {
      if (!chosen) return false;
      const from = screenOf({ x: chosen.at.col, y: chosen.at.row });
      const side = chosen.side * unitNow();
      const more = Math.max(0, (TARGET_PX - side) / 2);
      return at.x >= from.x - more && at.y >= from.y - more && at.x <= from.x + side + more && at.y <= from.y + side + more;
    },
    state: () => (map ? board.state() : 'none'),
    toSquares,
    squareAt(at) {
      const { x, y } = toSquares(at);
      return map && x >= 0 && y >= 0 && x < map.cols && y < map.rows ? { col: Math.floor(x), row: Math.floor(y) } : null;
    },
    tokenAt: (at) => (map ? tokens.at(toSquares(at), Math.max(0, TARGET_PX - unitNow()) / 2 / unitNow()) : null),
    centreOnOwn() {
      const token = view && ownToken(view) ? own() : null;
      if (!token || !hasMap()) return;
      touched();
      setCamera(around44(token));
    },
    zoom(direction) {
      if (!hasMap()) return;
      touched();
      isWhole = direction === 'whole';
      setCamera(isWhole ? wholeMap(size, picture)
        : zoomAt(camera, size, picture, middle(), direction === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP));
    },
    pan(dx, dy) {
      if (!hasMap()) return;
      touched();
      setCamera(panBy(camera, dx, dy, picture));
    },
    bringIntoView({ col, row }, tokenSize) {
      const side = sizeInSquares(tokenSize);
      const a = screenOf({ x: col, y: row });
      const b = screenOf({ x: col + side, y: row + side });
      const short = (from: number, to: number, room: number): number => (from < 0 ? -from : to > room ? room - to : 0);
      const [dx, dy] = [short(a.x, b.x, size.w), short(a.y, b.y, size.h)];
      if (dx === 0 && dy === 0) return;
      touched();
      setCamera(panBy(camera, dx, dy, picture));
    },
    redrawTokens() {
      if (hasMap()) drawTokens(false);
    },
    dropPress: gestures.dropPress,
    cancelDrag: gestures.cancelDrag,
  };
}
