/**
 * The map picture: one canvas over the lit squares, drawn from tiles. Hidden squares go black as soon
 * as a view says so. A new table view is drawn on a second canvas, which replaces the first in one step.
 */
import { TILE_SQUARES } from '../../shared/protocol.ts';
import type { Corners, Point, Scale, TableMap } from '../../shared/protocol.ts';
import { decodeSet, emptySet, hasSquare } from '../../shared/squares.ts';
import type { SquareSet } from '../../shared/squares.ts';

const MAX_SIDE_PX = 4096;
/** Canvas pixels per projector pixel. More would only cost memory. */
export const DETAIL = 1.25;
const HOLD_MS = 2000;
/** The server lets one address have 8 waiting. A browser's sixth connection stays free for a handout. */
const MAX_JOBS = 5;
const BUSY_RETRY_MS = 500;
const FAILED_RETRY_MS = 3000;
const SLACK = 1e-6;

/** The lit area in squares, on the map. */
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface TableCamera { centre: Point; scale: Scale; area: Rect }

export interface Light {
  /** From litArea. */
  lit: Corners;
  /** The most projector pixels one table inch gets anywhere in the light. */
  pxPerIn: number;
}

export interface Board {
  update(map: TableMap, light: Light): void;
  /** What is on the canvas now. It lags behind the last update during a table view change. */
  camera(): TableCamera | null;
  /** Of the whole map, until its first picture is complete. Later changes do not go back to loading. */
  state(): 'loading' | 'ready' | 'failed';
  /** True if every needed tile is drawn. */
  isComplete(): boolean;
  /** Drops the map and its pictures, and stops loading. */
  clear(): void;
}

/** The lit part of the map, in squares, and how it is drawn. */
interface Layout extends TableCamera { k: number; gridLines: boolean; needed: number[] }

interface Picture {
  layout: Layout; canvas: HTMLCanvasElement; g: CanvasRenderingContext2D;
  /** The tile address drawn at each index. */
  drawn: Map<number, string>;
}

interface Job { id: string; stop: AbortController; failed: boolean }

const clamp = (n: number, min: number, max: number): number => Math.min(Math.max(n, min), max);

const overlap = (a: Rect, b: Rect): Rect => ({
  left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
});

const contains = (outer: Rect, r: Rect): boolean =>
  r.left >= outer.left && r.top >= outer.top && r.right <= outer.right && r.bottom <= outer.bottom;

function tileRect(map: TableMap, index: number): Rect {
  const across = Math.ceil(map.cols / TILE_SQUARES);
  const left = (index % across) * TILE_SQUARES;
  const top = Math.floor(index / across) * TILE_SQUARES;
  return {
    left, top,
    right: Math.min(left + TILE_SQUARES, map.cols), bottom: Math.min(top + TILE_SQUARES, map.rows),
  };
}

/** `shape` is convex and clockwise, so a rectangle left of one whole edge is outside. */
function touches(r: Rect, shape: Corners): boolean {
  const [a, b, c, d] = shape;
  const corners = [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]] as const;
  return [[a, b], [b, c], [c, d], [d, a]].every(([from, to]) => from && to && corners.some(([x, y]) =>
    (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x) > SLACK));
}

function layoutOf(map: TableMap, { lit, pxPerIn }: Light): Layout {
  const { centre, scale, cols, rows, gridLines } = map;
  const toSquare = (p: Point): Point => ({ x: centre.x + p.x / scale, y: centre.y + p.y / scale });
  const [a, b, c, d] = lit;
  const shape: Corners = [toSquare(a), toSquare(b), toSquare(c), toSquare(d)];
  const xs = shape.map((p) => p.x);
  const ys = shape.map((p) => p.y);
  const area = {
    left: clamp(Math.floor(Math.min(...xs) + SLACK), 0, cols),
    top: clamp(Math.floor(Math.min(...ys) + SLACK), 0, rows),
    right: clamp(Math.ceil(Math.max(...xs) - SLACK), 0, cols),
    bottom: clamp(Math.ceil(Math.max(...ys) - SLACK), 0, rows),
  };
  const squares = Math.max(area.right - area.left, area.bottom - area.top, 1);
  const k = Math.max(1, Math.min(
    map.tilePx, Math.floor(MAX_SIDE_PX / squares), Math.ceil(pxPerIn * scale * DETAIL),
  ));
  const needed = map.tiles.map((_, index) => index)
    .filter((index) => touches(tileRect(map, index), shape));
  return { centre, scale, area, k, gridLines, needed };
}

function isSameLayout(a: Layout, b: Layout): boolean {
  return a.centre.x === b.centre.x && a.centre.y === b.centre.y && a.scale === b.scale &&
    a.k === b.k && a.gridLines === b.gridLines && contains(a.area, b.area) && contains(b.area, a.area) &&
    a.needed.length === b.needed.length && a.needed.every((index, i) => index === b.needed[i]);
}

export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = (): void => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = window.setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });
}

export function createBoard(host: HTMLElement, onChange: () => void): Board {
  let map: TableMap | null = null;
  let revealed: SquareSet = emptySet(1, 1);
  let shown: Picture | null = null;
  /** The next table view, drawn while the old one stays up. */
  let coming: Picture | null = null;
  let deadline = 0;
  let wasReady = false;
  const jobs = new Map<number, Job>();
  /** Addresses that gave a 404. They wait for the next view. */
  const dead = new Set<string>();

  function newPicture(layout: Layout): Picture {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, (layout.area.right - layout.area.left) * layout.k);
    canvas.height = Math.max(1, (layout.area.bottom - layout.area.top) * layout.k);
    const g = canvas.getContext('2d', { alpha: false }); // starts black
    if (!g) throw new Error('No 2D canvas');
    g.imageSmoothingQuality = 'high';
    return { layout, canvas, g, drawn: new Map() };
  }

  /** Frees the memory at once instead of at the next garbage collection. */
  function discard(picture: Picture | null): void {
    if (picture) picture.canvas.width = picture.canvas.height = 0;
  }

  function* squaresOf(area: Rect): Generator<{ col: number; row: number }> {
    for (let row = area.top; row < area.bottom; row += 1) {
      for (let col = area.left; col < area.right; col += 1) yield { col, row };
    }
  }

  function blackOut({ layout: { area, k }, g }: Picture, within: Rect, cols: number): void {
    g.fillStyle = '#000';
    for (const at of squaresOf(overlap(area, within))) {
      if (!hasSquare(revealed, cols, at)) g.fillRect((at.col - area.left) * k, (at.row - area.top) * k, k, k);
    }
  }

  /** A dark and a light line side by side show on any picture. Only on revealed squares. */
  function drawGridLines({ layout: { area, k }, g }: Picture, within: Rect): void {
    const thick = Math.max(1, Math.round(k / 40));
    for (const { col, row } of squaresOf(within)) {
      const x = (col - area.left) * k;
      const y = (row - area.top) * k;
      g.fillStyle = 'rgb(255 255 255 / .28)';
      g.fillRect(x, y, k, thick);
      g.fillRect(x, y + thick, thick, k - thick);
      g.fillStyle = 'rgb(0 0 0 / .5)';
      g.fillRect(x, y + k - thick, k, thick);
      g.fillRect(x + k - thick, y, thick, k - thick);
    }
  }

  function drawTile(on: Picture, from: TableMap, index: number, id: string, tile: ImageBitmap): void {
    const { area, k, gridLines } = on.layout;
    const whole = tileRect(from, index);
    const part = overlap(whole, area);
    const px = from.tilePx;
    const width = part.right - part.left;
    const height = part.bottom - part.top;
    if (width > 0 && height > 0) {
      on.g.drawImage(tile,
        (part.left - whole.left) * px, (part.top - whole.top) * px, width * px, height * px,
        (part.left - area.left) * k, (part.top - area.top) * k, width * k, height * k);
      if (gridLines) drawGridLines(on, part);
      blackOut(on, part, from.cols);
    }
    on.drawn.set(index, id);
  }

  /** The old picture scaled, with its black squares, until the tiles have come at the new detail. */
  function drawStandIn(from: Picture, to: Picture, now: TableMap): void {
    const { area: old, k } = from.layout;
    const { area, k: next } = to.layout;
    const part = overlap(old, area);
    const width = part.right - part.left;
    const height = part.bottom - part.top;
    if (width <= 0 || height <= 0) return;
    to.g.drawImage(from.canvas, (part.left - old.left) * k, (part.top - old.top) * k, width * k, height * k,
      (part.left - area.left) * next, (part.top - area.top) * next, width * next, height * next);
    // Scaling blurs the edges of the hidden squares.
    blackOut(to, part, now.cols);
  }

  const isSameDetail = (a: Layout, b: Layout): boolean => a.k === b.k && a.gridLines === b.gridLines;

  /** After a pan most tiles are already on the old canvas. */
  function copyTiles(from: Picture, to: Picture, now: TableMap): void {
    const { area: old, k } = from.layout;
    const { area } = to.layout;
    if (!isSameDetail(from.layout, to.layout)) return;
    for (const index of to.layout.needed) {
      const id = now.tiles[index];
      const part = overlap(tileRect(now, index), area);
      if (!id || from.drawn.get(index) !== id || !contains(old, part)) continue;
      const w = (part.right - part.left) * k;
      const h = (part.bottom - part.top) * k;
      if (w <= 0 || h <= 0) continue;
      to.g.drawImage(from.canvas, (part.left - old.left) * k, (part.top - old.top) * k, w, h,
        (part.left - area.left) * k, (part.top - area.top) * k, w, h);
      to.drawn.set(index, id);
    }
  }

  function isDrawn(picture: Picture | null): boolean {
    if (!map || !picture) return false;
    const { tiles } = map;
    return picture.layout.needed.every((index) => !tiles[index] || picture.drawn.get(index) === tiles[index]);
  }

  function switchOver(): void {
    window.clearTimeout(deadline);
    deadline = 0;
    if (!coming) return;
    const old = shown;
    shown = coming;
    coming = null;
    host.replaceChildren(shown.canvas);
    discard(old);
    onChange();
  }

  function settle(): void {
    if (coming && isDrawn(coming)) switchOver();
    if (!coming && !wasReady && isDrawn(shown)) wasReady = true;
    onChange();
  }

  /** Null if the job was stopped or the address is dead. */
  async function fetchTile(job: Job): Promise<ImageBitmap | null> {
    const { signal } = job.stop;
    while (!signal.aborted) {
      let retryMs = FAILED_RETRY_MS;
      try {
        const response = await fetch(`/tiles/${job.id}`, { signal, cache: 'no-store' });
        if (response.ok) return await createImageBitmap(await response.blob());
        if (response.status === 404) {
          dead.add(job.id);
          return null;
        }
        if (response.status === 503) retryMs = BUSY_RETRY_MS;
      } catch {
        if (signal.aborted) return null;
      }
      if (retryMs === FAILED_RETRY_MS && !job.failed) {
        job.failed = true;
        onChange();
      }
      await wait(retryMs, signal);
    }
    return null;
  }

  async function run(index: number, job: Job): Promise<void> {
    const tile = await fetchTile(job);
    const isWanted = jobs.get(index) === job;
    const target = coming ?? shown;
    if (tile && isWanted && map && target) drawTile(target, map, index, job.id, tile);
    tile?.close();
    if (!isWanted) return;
    jobs.delete(index);
    startJobs();
    settle();
  }

  function startJobs(): void {
    const target = coming ?? shown;
    if (!map || !target) return;
    const { needed, centre } = target.layout;
    for (const [index, job] of jobs) {
      if (map.tiles[index] === job.id && needed.includes(index)) continue;
      jobs.delete(index);
      job.stop.abort();
    }
    const now = map;
    const missing = needed.flatMap((index) => {
      const id = now.tiles[index];
      if (!id || dead.has(id) || jobs.has(index) || target.drawn.get(index) === id) return [];
      const r = tileRect(now, index);
      return [{ index, id, far: Math.hypot((r.left + r.right) / 2 - centre.x, (r.top + r.bottom) / 2 - centre.y) }];
    }).sort((a, b) => a.far - b.far);
    for (const { index, id } of missing.slice(0, MAX_JOBS - jobs.size)) {
      const job: Job = { id, stop: new AbortController(), failed: false };
      jobs.set(index, job);
      run(index, job).catch((error: unknown) => console.error(error));
    }
  }

  function clear(): void {
    window.clearTimeout(deadline);
    deadline = 0;
    host.replaceChildren();
    discard(shown);
    discard(coming);
    shown = coming = null;
    wasReady = false;
  }

  return {
    update(next, light) {
      const before = map;
      if (before?.key !== next.key) clear();
      map = next;
      if (before !== next) {
        dead.clear();
        // An unreadable set shows nothing rather than too much.
        revealed = decodeSet(next.revealed, next.cols, next.rows) ?? emptySet(next.cols, next.rows);
        if (before?.revealed !== next.revealed) {
          for (const picture of [shown, coming]) if (picture) blackOut(picture, picture.layout.area, next.cols);
        }
      }
      const layout = layoutOf(next, light);
      if (shown && isSameLayout(shown.layout, layout)) {
        window.clearTimeout(deadline);
        deadline = 0;
        discard(coming);
        coming = null;
      } else if (!coming || !isSameLayout(coming.layout, layout)) {
        const unfinished = coming;
        coming = newPicture(layout);
        // Not the unfinished one: it is black where its tiles are missing.
        if (shown && !isSameDetail(shown.layout, layout)) drawStandIn(shown, coming, next);
        for (const from of [shown, unfinished]) if (from) copyTiles(from, coming, next);
        discard(unfinished);
        // Not started again, so a row of changes cannot hold the picture for ever.
        deadline ||= window.setTimeout(switchOver, HOLD_MS);
      }
      startJobs();
      settle();
    },
    camera: () => shown?.layout ?? null,
    state() {
      if ([...jobs.values()].some((job) => job.failed)) return 'failed';
      return wasReady ? 'ready' : 'loading';
    },
    isComplete: () => coming === null && isDrawn(shown),
    clear() {
      map = null;
      clear();
      for (const job of jobs.values()) job.stop.abort();
      jobs.clear();
    },
  };
}
