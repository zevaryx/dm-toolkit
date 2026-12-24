/** Table fit maths. The coordinate spaces are described in docs/design/phase-1.md. */
import type { CornerIndex, Corners, Fit, Point } from './protocol.ts';

/** Local CSS pixels of the board element per table inch. */
export const BOARD_PX_PER_IN = 40;
/** The size of the marked rectangle until someone says otherwise. */
export const DEFAULT_WIDTH_IN = 44;
export const DEFAULT_HEIGHT_IN = 24;
/** A screen this close to another, in projector pixels, is the same screen. */
const SCREEN_SLACK_PX = 1;

const MIN_SIZE_IN = 10;
const MAX_SIZE_IN = 100;
const MIN_EDGE_PX = 40;
const MIN_CORNER_CROSS = 0.1;

/** 3x3 matrix, row by row. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Maps table inches to projector pixels. Degenerate corners give non-finite entries. */
export function homography(corners: Corners, widthIn: number, heightIn: number): Mat3 {
  const [p0, p1, p2, p3] = corners;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [
    (p1.x - p0.x + g * p1.x) / widthIn, (p3.x - p0.x + h * p3.x) / heightIn, p0.x,
    (p1.y - p0.y + g * p1.y) / widthIn, (p3.y - p0.y + h * p3.y) / heightIn, p0.y,
    g / widthIn, h / heightIn, 1,
  ];
}

/** The exact inverse. Its last entry is not necessarily 1. */
export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, (c * h - b * i) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
}

function lastComponent(m: Mat3, p: Point): number {
  return m[6] * p.x + m[7] * p.y + m[8];
}

export function project(m: Mat3, p: Point): Point {
  const w = lastComponent(m, p);
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / w, y: (m[3] * p.x + m[4] * p.y + m[5]) / w };
}

/** CSS transform for the board element. Needs `transform-origin: 0 0`. */
export function toCss(h: Mat3, dpr: number): string {
  // M = scale(1/dpr) * H * scale(1/BOARD_PX_PER_IN), then normalised by its last entry.
  const k = BOARD_PX_PER_IN;
  const last = h[8];
  const a = h[0] / (dpr * k * last);
  const b = h[1] / (dpr * k * last);
  const c = h[2] / (dpr * last);
  const d = h[3] / (dpr * k * last);
  const e = h[4] / (dpr * k * last);
  const f = h[5] / (dpr * last);
  const g = h[6] / (k * last);
  const i = h[7] / (k * last);
  return `matrix3d(${[a, d, 0, g, b, e, 0, i, 0, 0, 1, 0, c, f, 0, 1].join(',')})`;
}

export function defaultCorners(
  screen: { w: number; h: number },
  widthIn: number,
  heightIn: number,
): Corners {
  const { w, h } = screen;
  const scale = Math.min(w / 48, h / 27, (0.92 * w) / widthIn, (0.92 * h) / heightIn);
  const left = (w - widthIn * scale) / 2;
  const top = (h - heightIn * scale) / 2;
  const right = left + widthIn * scale;
  const bottom = top + heightIn * scale;
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
}

export function sameScreen(a: { w: number; h: number }, b: { w: number; h: number }): boolean {
  return Math.abs(a.w - b.w) <= SCREEN_SLACK_PX && Math.abs(a.h - b.h) <= SCREEN_SLACK_PX;
}

/** A copy of `corners` with one of them moved. */
export function withCorner([a, b, c, d]: Corners, corner: CornerIndex, p: Point): Corners {
  switch (corner) {
    case 0: return [p, b, c, d];
    case 1: return [a, p, c, d];
    case 2: return [a, b, p, d];
    case 3: return [a, b, c, p];
  }
}

function screenCorners({ w, h }: { w: number; h: number }): Corners {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function isOnScreen(p: Point, screen: { w: number; h: number }, slack = 0): boolean {
  return p.x >= -slack && p.x <= screen.w + slack && p.y >= -slack && p.y <= screen.h + slack;
}

/** True if the turn from edge a-b to edge b-c is clockwise enough and both edges are long enough. */
function isGoodCorner(a: Point, b: Point, c: Point): boolean {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const u = Math.hypot(ux, uy);
  const v = Math.hypot(vx, vy);
  return u >= MIN_EDGE_PX && v >= MIN_EDGE_PX && (ux * vy - uy * vx) / (u * v) >= MIN_CORNER_CROSS;
}

export function checkFit(
  f: Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'>,
): 'ok' | 'bad-size' | 'corners-cross' | 'out-of-reach' {
  const { screen, corners, widthIn, heightIn } = f;
  const sizeOk = (n: number): boolean => n >= MIN_SIZE_IN && n <= MAX_SIZE_IN;
  if (!sizeOk(widthIn) || !sizeOk(heightIn)) return 'bad-size';
  if (!corners.every((p) => isOnScreen(p, screen))) return 'out-of-reach';

  const [p0, p1, p2, p3] = corners;
  const shapeOk =
    isGoodCorner(p3, p0, p1) && isGoodCorner(p0, p1, p2) &&
    isGoodCorner(p1, p2, p3) && isGoodCorner(p2, p3, p0);
  if (!shapeOk) return 'corners-cross';

  // Every screen corner must be on the same side of the horizon as the rectangle.
  const h = homography(corners, widthIn, heightIn);
  const inverse = invert(h);
  const centre = project(h, { x: widthIn / 2, y: heightIn / 2 });
  const side = Math.sign(lastComponent(inverse, centre));
  const sameSide = screenCorners(screen).every((p) => Math.sign(lastComponent(inverse, p)) === side);
  return sameSide ? 'ok' : 'corners-cross';
}

/** New true size from the measured length of 10 squares each way; null if a measure is not 8 to 12. */
export function rescale(
  widthIn: number,
  heightIn: number,
  acrossIn: number,
  downIn: number,
): { widthIn: number; heightIn: number } | null {
  const measureOk = (n: number): boolean => n >= 8 && n <= 12;
  if (!measureOk(acrossIn) || !measureOk(downIn)) return null;
  return { widthIn: (widthIn * acrossIn) / 10, heightIn: (heightIn * downIn) / 10 };
}

/** Table point, in inches, of the top left of a map centred on the rectangle. */
export function mapOrigin(widthIn: number, heightIn: number, cols: number, rows: number): Point {
  return { x: widthIn / 2 - cols / 2, y: heightIn / 2 - rows / 2 };
}

/** True if part of the map falls outside the projector's picture. */
export function mapOverflows(f: Fit, cols: number, rows: number): boolean {
  const h = homography(f.corners, f.widthIn, f.heightIn);
  const { x, y } = mapOrigin(f.widthIn, f.heightIn, cols, rows);
  const mapCorners = [
    { x, y }, { x: x + cols, y }, { x: x + cols, y: y + rows }, { x, y: y + rows },
  ];
  // Half a pixel of slack, so a map that exactly fills the screen does not count.
  return mapCorners.some(
    (p) => lastComponent(h, p) <= 0 || !isOnScreen(project(h, p), f.screen, 0.5),
  );
}
