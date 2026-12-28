/** The map picture with its own pan and zoom, and what is drawn on it. */
import { panBy, toPicture, toScreen, wholeMap, zoomAt } from '../../shared/camera.ts';
import type { Camera, Size } from '../../shared/camera.ts';
import { pictureToSquare, squareToPicture } from '../../shared/grid.ts';
import type { DmView, Grid, MapSummary, OpenMap, Point, Square } from '../../shared/protocol.ts';
import { decodeSet } from '../../shared/squares.ts';
import type { SquareSet } from '../../shared/squares.ts';
import { createGestures } from '../common/gestures.ts';
import type { Gesture } from '../common/gestures.ts';
import type { Stage } from './context.ts';
import { button, byId, el, setText } from './dom.ts';

const ZOOM_STEP = 1.5;
/** Sharper than this costs time and shows nothing. */
const MAX_DPR = 2;
const STRIPE_PX = 10;
/** Grid lines closer than this would cover the picture. */
const MIN_LINE_GAP_PX = 7;

export interface MapStage extends Stage {
  /** Shows the open map. The camera goes back to the whole map when the picture is another one. */
  update(view: DmView): void;
  setDimmed(on: boolean): void;
  /** The picture is on screen. */
  ready(): boolean;
  grid(): Grid | null;
  revealed(): SquareSet | null;
  /** Fractional squares, also outside the map. */
  toSquares(at: Point): Point;
  toView(squares: Point): Point;
  /** Null outside the map. */
  squareAt(at: Point): Square | null;
  /** The nearest square on the map. */
  nearestSquare(at: Point): Square;
  centreInSquares(): Point;
  /** Pans so that this square is in sight. Not a pan by the user. */
  bringIntoView(square: Square): void;
  /** A pan with buttons or keys, in CSS px. */
  pan(dx: number, dy: number): void;
  zoom(direction: 'in' | 'out' | 'whole'): void;
  onPress(choose: (at: Point) => Gesture): void;
  /** A finger or the mouse button is down on the map. */
  isPressed(): boolean;
  /** After a pan by the user, except in the grid steps. `mayGoOn`: with a key or button, so another may follow at once. */
  onPanEnd(run: (mayGoOn: boolean) => void): void;
  onReady(run: () => void): void;
  /** While true, zoom works around the middle of the screen. */
  setZoomFromMiddle(on: boolean): void;
  /** The grid steps take over the map. */
  onGridMode(run: () => void): void;
  /** True if there was one. */
  cancelDrag(): boolean;
}

const clamp = (n: number, min: number, max: number): number => Math.min(Math.max(n, min), max);

export function createStage(): MapStage {
  const viewport = el('viewport');
  const image = byId('map-image', HTMLImageElement);
  const canvas = byId('areas', HTMLCanvasElement);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  const ctx = context;
  const mask = document.createElement('canvas');
  const drawListeners: (() => void)[] = [];
  const panListeners: ((mayGoOn: boolean) => void)[] = [];
  const readyListeners: (() => void)[] = [];
  const gridListeners: (() => void)[] = [];

  let size: Size = { w: 1, h: 1 };
  let picture: Size = { w: 1, h: 1 };
  let camera: Camera = { x: 0, y: 0, zoom: 1 };
  /** Until the first pan or zoom, the whole map stays in sight when the size changes. */
  let isWhole = true;
  let open: OpenMap | null = null;
  let revealed: SquareSet | null = null;
  let gridId: string | null = null;
  let maskKey = '';
  let url = '';
  let isReady = false;
  let gridMode = false;
  let zoomFromMiddle = false;
  let choose: (at: Point) => Gesture = () => ({ tap: () => undefined });
  let frame = 0;

  const middle = (): Point => ({ x: size.w / 2, y: size.h / 2 });
  const grid = (): Grid | null => open?.play?.grid ?? null;

  // ---- Drawing

  function stripes(): CanvasPattern | null {
    const dpr = canvas.width / size.w;
    const side = Math.round(STRIPE_PX * dpr);
    const tile = document.createElement('canvas');
    tile.width = tile.height = side;
    const t = tile.getContext('2d');
    if (!t) return null;
    t.fillStyle = 'rgb(8 9 16 / .5)';
    t.fillRect(0, 0, side, side);
    t.lineWidth = side * 0.3;
    t.strokeStyle = 'rgb(0 0 0 / .5)';
    for (const shift of [-side, 0, side]) {
      t.beginPath();
      t.moveTo(shift - 2, side + 2);
      t.lineTo(shift + side + 2, -2);
      t.stroke();
    }
    return ctx.createPattern(tile, 'repeat');
  }
  let pattern: CanvasPattern | null = null;

  /** One pixel a square, so that a large map is drawn in one step. */
  function drawMask({ cols, rows }: Grid, set: SquareSet): void {
    mask.width = cols;
    mask.height = rows;
    const m = mask.getContext('2d');
    if (!m) return;
    const pixels = m.createImageData(cols, rows);
    for (let i = 0; i < cols * rows; i++) {
      if (((set[i >> 3] ?? 0) & (1 << (i & 7))) === 0) pixels.data[i * 4 + 3] = 255;
    }
    m.putImageData(pixels, 0, 0);
  }

  function drawAreas(): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const g = grid();
    if (!g || !revealed || gridMode || !isReady) return;
    const dpr = canvas.width / size.w;
    const from = toScreen(camera, size, { x: g.x0, y: g.y0 });
    const cellW = g.cellW * camera.zoom;
    const cellH = g.cellH * camera.zoom;
    ctx.save();
    // The grid can reach past the picture.
    const corner = toScreen(camera, size, { x: 0, y: 0 });
    ctx.beginPath();
    ctx.rect(corner.x * dpr, corner.y * dpr, picture.w * camera.zoom * dpr, picture.h * camera.zoom * dpr);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mask, from.x * dpr, from.y * dpr, cellW * g.cols * dpr, cellH * g.rows * dpr);
    if (pattern) {
      // The stripes move with the map.
      pattern.setTransform(new DOMMatrix([1, 0, 0, 1, Math.round(from.x * dpr), Math.round(from.y * dpr)]));
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (open?.play?.drawLines && Math.min(cellW, cellH) >= MIN_LINE_GAP_PX) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 1;
      for (const [shift, colour] of [[0, 'rgb(0 0 0 / .6)'], [1, 'rgb(255 255 255 / .3)']] as const) {
        ctx.strokeStyle = colour;
        ctx.beginPath();
        for (let col = 0; col <= g.cols; col++) {
          const x = Math.round(from.x + col * cellW) + 0.5 + shift;
          if (x < 0 || x > size.w) continue;
          ctx.moveTo(x, from.y);
          ctx.lineTo(x, from.y + cellH * g.rows);
        }
        for (let row = 0; row <= g.rows; row++) {
          const y = Math.round(from.y + row * cellH) + 0.5 + shift;
          if (y < 0 || y > size.h) continue;
          ctx.moveTo(from.x, y);
          ctx.lineTo(from.x + cellW * g.cols, y);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function draw(): void {
    frame = 0;
    const at = toScreen(camera, size, { x: 0, y: 0 });
    image.style.transform = `translate(${at.x}px, ${at.y}px) scale(${camera.zoom})`;
    drawAreas();
    for (const run of drawListeners) run();
  }
  /** Once a frame, however many events ask for it. */
  function redraw(): void {
    frame ||= window.requestAnimationFrame(draw);
  }

  function setCamera(next: Camera): void {
    camera = next;
    redraw();
  }

  function resize(): void {
    // Zero while another tab is shown on a phone.
    if (viewport.clientWidth === 0 || viewport.clientHeight === 0) return;
    size = { w: viewport.clientWidth, h: viewport.clientHeight };
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    pattern = stripes();
    camera = isWhole ? wholeMap(size, picture) : zoomAt(camera, size, picture, middle(), 1);
    if (frame) window.cancelAnimationFrame(frame);
    // At once: a resized canvas is empty.
    draw();
  }
  new ResizeObserver(resize).observe(viewport);

  // ---- The picture

  function load(): void {
    isReady = false;
    delete viewport.dataset['picture'];
    el('map-loading').hidden = false;
    el('map-failed').hidden = true;
    image.removeAttribute('src');
    image.src = url;
    for (const run of readyListeners) run();
  }
  image.addEventListener('load', () => {
    isReady = true;
    el('map-loading').hidden = true;
    viewport.dataset['picture'] = 'ready';
    redraw();
    for (const run of readyListeners) run();
  });
  image.addEventListener('error', () => {
    if (!image.hasAttribute('src')) return;
    el('map-loading').hidden = true;
    el('map-failed').hidden = false;
  });
  button('map-retry').addEventListener('click', load);

  function showMap(map: MapSummary): void {
    picture = { w: map.widthPx, h: map.heightPx };
    image.style.width = `${map.widthPx}px`;
    image.style.height = `${map.heightPx}px`;
    isWhole = true;
    camera = wholeMap(size, picture);
    gestures.newPicture();
    url = map.pictureUrl;
    load();
  }

  // ---- Pan and zoom

  function zoom(direction: 'in' | 'out' | 'whole'): void {
    if (direction === 'whole') {
      isWhole = true;
      setCamera(wholeMap(size, picture));
    } else {
      isWhole = false;
      setCamera(zoomAt(camera, size, picture, middle(), direction === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP));
    }
  }
  function panned(mayGoOn = false): void {
    if (gridMode) return;
    for (const run of panListeners) run(mayGoOn);
  }
  button('zoom-in').addEventListener('click', () => zoom('in'));
  button('zoom-out').addEventListener('click', () => zoom('out'));
  button('zoom-whole').addEventListener('click', () => zoom('whole'));

  const gestures = createGestures({
    host: viewport,
    ignore: '#zoom, #map-note, #overlay *, #map-failed',
    isReady: () => isReady,
    choose: (at) => (gridMode ? { tap: () => undefined } : choose(at)),
    size: () => size, picture: () => picture, camera: () => camera,
    setCamera(next) {
      // A pan that is cancelled on a new map gives back the camera it has: still the whole map.
      if (next !== camera) isWhole = false;
      setCamera(next);
    },
    zoomFromMiddle: () => zoomFromMiddle,
    onPanEnd: () => panned(),
  });

  // ---- Squares

  function toSquares(at: Point): Point {
    const g = grid();
    return g ? pictureToSquare(g, toPicture(camera, size, at)) : { x: 0, y: 0 };
  }
  function toView(squares: Point): Point {
    const g = grid();
    return g ? toScreen(camera, size, squareToPicture(g, squares)) : { x: 0, y: 0 };
  }
  function nearestSquare(at: Point): Square {
    const g = grid();
    const s = toSquares(at);
    return {
      col: clamp(Math.floor(s.x), 0, (g?.cols ?? 1) - 1), row: clamp(Math.floor(s.y), 0, (g?.rows ?? 1) - 1),
    };
  }

  return {
    viewport: () => size,
    camera: () => camera,
    setCamera(next) {
      isWhole = false;
      setCamera(next);
    },
    onDraw: (run) => void drawListeners.push(run),
    overlay: byId('overlay', SVGSVGElement),
    setGridMode(on) {
      gridMode = on;
      if (on) {
        for (const run of gridListeners) run();
      } else {
        // A press from the grid steps must not count as a pan once they are gone.
        gestures.spend();
      }
      el('app').toggleAttribute('data-grid', on);
      el('grid-steps').hidden = !on;
      redraw();
    },
    update(view) {
      open = view.open;
      const map = view.maps.find((m) => m.id === view.open.id);
      const play = open.play;
      const key = play ? `${play.gridId} ${play.revealed}` : '';
      if (key !== maskKey) {
        maskKey = key;
        revealed = play && decodeSet(play.revealed, play.grid.cols, play.grid.rows);
        if (play && revealed) drawMask(play.grid, revealed);
      }
      if (map && map.pictureUrl !== url) showMap(map);
      if ((play?.gridId ?? null) !== gridId) {
        gridId = play?.gridId ?? null;
        gestures.dropPress(); // its squares are gone
      }
      redraw();
    },
    setDimmed(on) {
      el('dim').hidden = !on;
    },
    ready: () => isReady,
    grid,
    revealed: () => revealed,
    toSquares,
    toView,
    squareAt(at) {
      const g = grid();
      const s = toSquares(at);
      const inside = g && s.x >= 0 && s.y >= 0 && s.x < g.cols && s.y < g.rows;
      return inside ? { col: Math.floor(s.x), row: Math.floor(s.y) } : null;
    },
    nearestSquare,
    centreInSquares: () => toSquares(middle()),
    bringIntoView({ col, row }) {
      const a = toView({ x: col, y: row });
      const b = toView({ x: col + 1, y: row + 1 });
      const short = (from: number, to: number, room: number): number =>
        (from < 0 ? -from : to > room ? room - to : 0);
      const dx = short(a.x, b.x, size.w);
      const dy = short(a.y, b.y, size.h);
      if (dx === 0 && dy === 0) return;
      isWhole = false;
      setCamera(panBy(camera, dx, dy, picture));
    },
    pan(dx, dy) {
      if (!isReady) return;
      isWhole = false;
      setCamera(panBy(camera, dx, dy, picture));
      panned(true);
    },
    zoom,
    onPress(next) {
      choose = next;
    },
    isPressed: gestures.isPressed,
    onPanEnd: (run) => void panListeners.push(run),
    onReady: (run) => void readyListeners.push(run),
    setZoomFromMiddle(on) {
      zoomFromMiddle = on;
    },
    onGridMode: (run) => void gridListeners.push(run),
    cancelDrag: gestures.cancelDrag,
  };
}

/** Puts a label at a point of the viewport. */
export function placeLabel(label: HTMLElement, text: string, at: Point | null): void {
  label.hidden = at === null;
  if (!at) return;
  setText(label, text);
  label.style.left = `${at.x}px`;
  label.style.top = `${at.y}px`;
}
