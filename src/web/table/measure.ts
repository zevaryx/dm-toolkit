/** The DM's measurement: a line, both end squares and the distance, for one or both long sides. */
import type { Measure, Point } from '../../shared/protocol.ts';
import { distanceFt } from '../../shared/squares.ts';
import { shape } from '../common/dom.ts';

const FONT_PX = 30;

/** `isLit` tells whether a square point is in the light, so that the text is put where it can be read. */
export function drawMeasure(
  svg: SVGSVGElement, measure: Measure | null, unit: number, bothSides: boolean, isLit: (p: Point) => boolean,
): void {
  svg.toggleAttribute('hidden', measure === null);
  if (!measure) return svg.replaceChildren();
  const thin = Math.min(1, unit / 30);
  const middle = ({ col, row }: Measure['from']): Point => ({ x: col + 0.5, y: row + 0.5 });
  const a = middle(measure.from);
  const b = middle(measure.to);
  const line = (stroke: string, width: number): SVGElement => shape('line', {
    x1: a.x * unit, y1: a.y * unit, x2: b.x * unit, y2: b.y * unit,
    stroke, 'stroke-width': width, 'stroke-linecap': 'round',
  });
  const squares = (stroke: string, width: number): SVGElement[] => [measure.from, measure.to].map(({ col, row }) =>
    shape('rect', {
      x: col * unit, y: row * unit, width: unit, height: unit, fill: 'none', stroke, 'stroke-width': width,
    }));

  const along = (t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const steps = Array.from({ length: 41 }, (_, i) => 0.5 + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) / 40);
  const at = along(steps.find((t) => isLit(along(t))) ?? 0.5);

  const text = `${distanceFt(measure)} ft`;
  const width = FONT_PX * (0.58 * text.length + 0.5);
  const height = FONT_PX * 1.2;
  // Beside the line, the upright text on the side nearer to its readers.
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const unitX = length > 0 ? (b.x - a.x) / length : 1;
  const unitY = length > 0 ? (b.y - a.y) / length : 0;
  const side = unitX > 0 || (unitX === 0 && unitY < 0) ? 1 : -1;
  const normal = { x: -unitY * side, y: unitX * side };
  const gap = (length > 0 ? 9 : unit / 2 + 4)
    + (Math.abs(normal.x) * width) / 2 + (Math.abs(normal.y) * height) / 2;
  const words = (sign: 1 | -1): SVGElement => {
    const x = at.x * unit + normal.x * gap * sign;
    const y = at.y * unit + normal.y * gap * sign;
    return shape('g', { transform: `translate(${x} ${y}) rotate(${sign === 1 ? 0 : 180})` }, [
      shape('rect', { x: -width / 2, y: -height / 2, width, height, rx: 5, fill: '#000' }),
      shape('text', { y: FONT_PX * 0.36, fill: '#fff', 'font-size': FONT_PX, 'text-anchor': 'middle' }, text),
    ]);
  };
  svg.replaceChildren(
    ...squares('#000', 8 * thin), line('#000', 13 * thin), ...squares('#fff', 4 * thin), line('#fff', 7 * thin), words(1),
    ...(bothSides ? [words(-1)] : []));
}
