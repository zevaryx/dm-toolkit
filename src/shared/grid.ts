/** Picture pixels to squares, and finding the grid of a picture. */
import type { Size } from './camera.ts';
import { LIMITS } from './protocol.ts';
import type { Grid, Point } from './protocol.ts';

const MIN_CELL_PX = 4;
/** A part square of at least this share counts; a thinner strip is cut off. */
const MIN_PART = 0.1;
const MAX_UNEVEN = 1.03;
/** For rounding errors. */
const SLACK = 1e-6;
const SIZE_IN_NAME = /(?<!\d)(\d{1,3})\s*[x×]\s*(\d{1,3})(?!\d)/gi;

export function pictureToSquare(g: Grid, p: Point): Point {
  return { x: (p.x - g.x0) / g.cellW, y: (p.y - g.y0) / g.cellH };
}

export function squareToPicture(g: Grid, s: Point): Point {
  return { x: g.x0 + s.x * g.cellW, y: g.y0 + s.y * g.cellH };
}

/** One direction of isGoodGrid. */
function isGoodSide(length: number, start: number, cell: number, count: number): boolean {
  if (!Number.isFinite(start) || !Number.isFinite(cell) || cell < MIN_CELL_PX) return false;
  if (!Number.isInteger(count) || count < 1 || count > LIMITS.squares) return false;
  const spare = MIN_PART * cell + SLACK;
  const covered = start <= spare && length - (start + count * cell) <= spare;
  const noneEmpty = start + cell > SLACK && start + (count - 1) * cell < length - SLACK;
  return covered && noneEmpty;
}

/** The server's check. */
export function isGoodGrid(picture: Size, g: Grid): boolean {
  return isGoodSide(picture.w, g.x0, g.cellW, g.cols) && isGoodSide(picture.h, g.y0, g.cellH, g.rows);
}

function matchSide(length: number, a: number, b: number, between: number):
  { start: number; cell: number; count: number } | null {
  if (!Number.isInteger(between) || between < 1 || !(b > a)) return null;
  const cell = (b - a) / between;
  const before = Math.floor(a / cell + 1 - MIN_PART);
  const after = Math.floor((length - a) / cell + 1 - MIN_PART);
  return { start: a - before * cell, cell, count: before + after };
}

/** `a` and `b` are line crossings with this many squares between them. Null if not usable. */
export function matchGrid(picture: Size, a: Point, b: Point, across: number, down: number): Grid | null {
  const x = matchSide(picture.w, a.x, b.x, across);
  const y = matchSide(picture.h, a.y, b.y, down);
  if (!x || !y) return null;
  const grid = {
    x0: x.start, y0: y.start, cellW: x.cell, cellH: y.cell, cols: x.count, rows: y.count,
  };
  return isGoodGrid(picture, grid) ? grid : null;
}

export function countBetween(a: Point, b: Point, rough: Grid): { across: number; down: number } {
  return {
    across: Math.max(1, Math.round((b.x - a.x) / rough.cellW)),
    down: Math.max(1, Math.round((b.y - a.y) / rough.cellH)),
  };
}

/** The crossing nearest the bottom right, for step 2. At least one square from `a` each way. */
export function farCrossing(picture: Size, a: Point, rough: Grid): Point {
  const steps = (room: number, cell: number): number => Math.max(1, Math.floor(room / cell + SLACK));
  return {
    x: a.x + steps(picture.w - a.x, rough.cellW) * rough.cellW,
    y: a.y + steps(picture.h - a.y, rough.cellH) * rough.cellH,
  };
}

export function numberGrid(picture: Size, across: number): Grid | null {
  const cellW = picture.w / across;
  const exact = picture.h / cellW;
  const near = Math.round(exact);
  const whole = near >= 1 && Math.abs(exact - near) <= MIN_PART + SLACK;
  const rows = whole ? near : Math.ceil(exact);
  const cellH = whole ? picture.h / rows : cellW;
  const grid = { x0: 0, y0: 0, cellW, cellH, cols: across, rows };
  return isGoodGrid(picture, grid) ? grid : null;
}

/** True if the sides of a square differ by more than 3%. */
export function isUneven(g: Grid): boolean {
  return Math.max(g.cellW, g.cellH) > Math.min(g.cellW, g.cellH) * MAX_UNEVEN;
}

/** A size such as "40x22" in a file name, if numberGrid agrees with it and the squares are even. */
export function sizeFromName(name: string, picture: Size): { cols: number; rows: number } | null {
  for (const [, across, down] of name.matchAll(SIZE_IN_NAME)) {
    const cols = Number(across);
    const rows = Number(down);
    const grid = numberGrid(picture, cols);
    if (grid && grid.rows === rows && !isUneven(grid)) return { cols, rows };
  }
  return null;
}
