/** Where map squares land on the table, and what the projector lights. */
import { homography, invert, project } from './fit.ts';
import type { Corners, Fit, Point, ScreenCorner } from './protocol.ts';

/** For rounding errors, in inches. */
const SLACK_IN = 1e-6;
/** The YouTube player at the table, in CSS pixels. */
export const VIDEO = { w: 356, h: 200, margin: 16 } as const;

/** Table point, in inches, of the map's square point (0, 0). */
export function viewOrigin(widthIn: number, heightIn: number, centre: Point, scale: number): Point {
  return { x: widthIn / 2 - scale * centre.x, y: heightIn / 2 - scale * centre.y };
}

export function squareToTable(origin: Point, scale: number, s: Point): Point {
  return { x: origin.x + scale * s.x, y: origin.y + scale * s.y };
}

export function tableToSquare(origin: Point, scale: number, p: Point): Point {
  return { x: (p.x - origin.x) / scale, y: (p.y - origin.y) / scale };
}

type Projection = Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'>;

/** A rectangle of the screen, in projector pixels, in inches from the table centre. */
function screenArea(f: Projection, left: number, top: number, w: number, h: number): Corners {
  const inverse = invert(homography(f.corners, f.widthIn, f.heightIn));
  const lit = (x: number, y: number): Point => {
    const p = project(inverse, { x, y });
    return { x: p.x - f.widthIn / 2, y: p.y - f.heightIn / 2 };
  };
  return [lit(left, top), lit(left + w, top), lit(left + w, top + h), lit(left, top + h)];
}

/** The screen's corners in inches from the table centre. */
export function litArea(f: Projection): Corners {
  return screenArea(f, 0, 0, f.screen.w, f.screen.h);
}

/** Where the video lies, flat to the screen, in inches from the table centre. */
export function videoArea(f: Projection, dpr: number, c: ScreenCorner): Corners {
  const w = VIDEO.w * dpr;
  const h = VIDEO.h * dpr;
  const margin = VIDEO.margin * dpr;
  const left = c.endsWith('left') ? margin : f.screen.w - margin - w;
  const top = c.startsWith('top') ? margin : f.screen.h - margin - h;
  return screenArea(f, left, top, w, h);
}

function snap(target: number, count: number): number {
  const most = Math.floor(count / 2);
  return count / 2 + Math.min(Math.max(Math.round(target - count / 2), -most), most);
}

/** The nearest centre that is a whole number of squares from the middle and stays on the map. */
export function snapCentre(target: Point, cols: number, rows: number): Point {
  return { x: snap(target.x, cols), y: snap(target.y, rows) };
}

/** True if the whole map is lit when centred with 1 inch squares. */
export function fitsTable(lit: Corners, cols: number, rows: number): boolean {
  const [a, b, c, d] = lit;
  const edges = [[a, b], [b, c], [c, d], [d, a]] as const;
  const corners = [-cols / 2, cols / 2].flatMap((x) => [-rows / 2, rows / 2].map((y) => ({ x, y })));
  // The lit area is convex and clockwise, so inside means right of every edge.
  return corners.every((p) => edges.every(([from, to]) => {
    const ex = to.x - from.x;
    const ey = to.y - from.y;
    return (ex * (p.y - from.y) - ey * (p.x - from.x)) / Math.hypot(ex, ey) >= -SLACK_IN;
  }));
}
