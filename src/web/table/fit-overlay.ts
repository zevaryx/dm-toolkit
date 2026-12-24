/** The fit outline and test grid, drawn in board pixels so the board's warp applies to them. */
import { BOARD_PX_PER_IN as K, invert, project } from '../../shared/fit.ts';
import type { Mat3 } from '../../shared/fit.ts';
import type { FitDraft, Point } from '../../shared/protocol.ts';

const SVG = 'http://www.w3.org/2000/svg';
const RULER_IN = 10;
/** Keeps a strongly skewed fit from asking for an enormous drawing, in inches. */
const MIN_EXTENT = -60;
const MAX_EXTENT = 160;

function shape(tag: string, attributes: Record<string, string | number>, text?: string): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width: number): SVGElement =>
  shape('line', { x1: x1 * K, y1: y1 * K, x2: x2 * K, y2: y2 * K, stroke, 'stroke-width': width });

const words = (x: number, y: number, text: string, size: number, fill = '#fff'): SVGElement =>
  shape('text', {
    x: x * K, y: y * K, fill, 'font-size': size, 'font-family': 'system-ui, sans-serif', 'font-weight': 700,
    'text-anchor': 'middle', 'dominant-baseline': 'central',
    stroke: '#000', 'stroke-width': size / 6, 'paint-order': 'stroke',
  }, text);

function outline(draft: FitDraft): SVGElement[] {
  const { widthIn: w, heightIn: h, selected } = draft;
  // The edges stop short of the corners, so no light falls through a crosshair onto its pen mark.
  const gap = 0.5;
  const parts: SVGElement[] = [
    line(gap, 0, w - gap, 0, '#fff', 4), line(w, gap, w, h - gap, '#fff', 4),
    line(w - gap, h, gap, h, '#fff', 4), line(0, h - gap, 0, gap, '#fff', 4),
  ];
  const corners = [[0, 0, 1, 1], [w, 0, -1, 1], [w, h, -1, -1], [0, h, 1, -1]] as const;
  corners.forEach(([x, y, inX, inY], i) => {
    const chosen = i === selected;
    const colour = chosen ? '#ffd23f' : '#fff';
    const width = chosen ? 8 : 4;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      parts.push(line(x + dx * 0.25, y + dy * 0.25, x + dx * 1.5, y + dy * 1.5, colour, width));
    }
    parts.push(shape('circle', {
      cx: x * K, cy: y * K, r: 0.5 * K, fill: 'none', stroke: colour, 'stroke-width': width * 0.75,
    }));
    parts.push(words(x + inX * 2.4, y + inY * 1.4, String(i + 1), 64, colour));
    if (chosen) {
      parts.push(shape('rect', {
        x: (x - 1.8) * K, y: (y - 1.8) * K, width: 3.6 * K, height: 3.6 * K,
        fill: 'none', stroke: colour, 'stroke-width': width, class: 'selected-box',
      }));
      parts.push(words(x + inX * 4.5, y + inY * 3, `Corner ${i + 1}`, 64, colour));
    }
  });
  return parts;
}

/** A 10 inch ruler with quarter inch ticks, from (x, y) across or down. */
function ruler(x: number, y: number, down: boolean): SVGElement[] {
  const colour = '#ffd23f';
  const at = (along: number, side: number): [number, number] =>
    down ? [x + side, y + along] : [x + along, y + side];
  const parts = [line(...at(0, 0), ...at(RULER_IN, 0), colour, 5)];
  for (let quarter = 0; quarter <= RULER_IN * 4; quarter++) {
    const whole = quarter % 4 === 0;
    const length = whole ? 0.45 : quarter % 2 === 0 ? 0.3 : 0.18;
    parts.push(line(...at(quarter / 4, -length), ...at(quarter / 4, length), colour, whole ? 3 : 2));
  }
  parts.push(words(...at(RULER_IN + 0.8, 0), String(RULER_IN), 32, colour));
  return parts;
}

/** The part of the table, in inches, that the projector lights. */
function lit(h: Mat3, screen: { w: number; h: number }): { from: Point; to: Point } {
  const back = invert(h);
  const points = [[0, 0], [screen.w, 0], [screen.w, screen.h], [0, screen.h]]
    .map(([x = 0, y = 0]) => project(back, { x, y }));
  const low = (n: number[]): number => Math.max(MIN_EXTENT, Math.floor(Math.min(...n)));
  const high = (n: number[]): number => Math.min(MAX_EXTENT, Math.ceil(Math.max(...n)));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { from: { x: low(xs), y: low(ys) }, to: { x: high(xs), y: high(ys) } };
}

function grid(draft: FitDraft, from: Point, to: Point): SVGElement[] {
  const w = Math.floor(draft.widthIn);
  const h = Math.floor(draft.heightIn);
  const parts: SVGElement[] = [];
  for (let x = from.x; x <= to.x; x++) parts.push(line(x, from.y, x, to.y, '#8a8a8a', 2));
  for (let y = from.y; y <= to.y; y++) parts.push(line(from.x, y, to.x, y, '#8a8a8a', 2));
  for (let x = 0; x < w; x++) parts.push(words(x + 0.5, 0.5, String(x + 1), 20));
  for (let y = 1; y < h; y++) parts.push(words(0.5, y + 0.5, String(y + 1), 20));

  const half = RULER_IN / 2;
  const cx = Math.round(draft.widthIn / 2);
  const cy = Math.round(draft.heightIn / 2);
  parts.push(...ruler(cx - half, cy, false), ...ruler(cx, cy - half, true));
  const far = RULER_IN + 1;
  parts.push(
    ...ruler(1, 2, false), ...ruler(2, 1, true),
    ...ruler(w - far, 2, false), ...ruler(w - 2, 1, true),
    ...ruler(w - far, h - 2, false), ...ruler(w - 2, h - far, true),
    ...ruler(1, h - 2, false), ...ruler(2, h - far, true),
  );
  return parts;
}

/** Fills the SVG for step 2 or 3. */
export function drawFit(svg: SVGSVGElement, draft: FitDraft, h: Mat3, screen: { w: number; h: number }): void {
  const { from, to } = lit(h, screen);
  const width = (to.x - from.x) * K;
  const height = (to.y - from.y) * K;
  svg.setAttribute('viewBox', `${from.x * K} ${from.y * K} ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.style.left = `${from.x * K}px`;
  svg.style.top = `${from.y * K}px`;
  svg.replaceChildren(...(draft.step === 2 ? outline(draft) : grid(draft, from, to)));
}
