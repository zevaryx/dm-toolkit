/** Lines over the map, drawn in squares and moved with the camera. */
import type { Square } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { el } from './dom.ts';
import { hasSquare } from '../../shared/squares.ts';
import type { SquareSet } from '../../shared/squares.ts';
import type { MapStage } from './stage.ts';

const SVG = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attributes: Record<string, string>): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

/** A group inside `host` whose units are squares. */
export function squaresGroup(stage: MapStage, host: string): SVGElement {
  const group = svg('g', {});
  document.getElementById(host)?.append(group);
  stage.onDraw(() => {
    const from = stage.toView({ x: 0, y: 0 });
    const next = stage.toView({ x: 1, y: 1 });
    group.setAttribute('transform', `matrix(${next.x - from.x} 0 0 ${next.y - from.y} ${from.x} ${from.y})`);
  });
  return group;
}

/** A dark line under a light one, so that it shows on any picture. */
export function pair(group: SVGElement, tag: string, dark: string, light: string): (attributes: Record<string, string> | null) => void {
  const lines = [svg(tag, { class: dark }), svg(tag, { class: light })];
  group.append(...lines);
  for (const line of lines) line.style.display = 'none';
  return (attributes) => {
    for (const line of lines) {
      line.style.display = attributes ? '' : 'none';
      for (const [name, value] of Object.entries(attributes ?? {})) line.setAttribute(name, value);
    }
  };
}

export const squareBox = ({ col, row }: Square): Record<string, string> =>
  ({ x: String(col), y: String(row), width: '1', height: '1' });

/** Path data around every group of squares in the set, with straight runs as one line. */
export function outline(set: SquareSet, cols: number, rows: number): string {
  const has = (col: number, row: number): boolean => col < cols && row < rows && hasSquare(set, cols, { col, row });
  const parts: string[] = [];
  for (let row = 0; row <= rows; row++) {
    let start = -1;
    for (let col = 0; col <= cols; col++) {
      const edge = col < cols && has(col, row) !== has(col, row - 1);
      if (edge && start < 0) start = col;
      if (!edge && start >= 0) {
        parts.push(`M${start} ${row}H${col}`);
        start = -1;
      }
    }
  }
  for (let col = 0; col <= cols; col++) {
    let start = -1;
    for (let row = 0; row <= rows; row++) {
      const edge = row < rows && has(col, row) !== has(col - 1, row);
      if (edge && start < 0) start = row;
      if (!edge && start >= 0) {
        parts.push(`M${col} ${start}V${row}`);
        start = -1;
      }
    }
  }
  return parts.join('');
}

/** Path data that covers the squares, one box for each run in a row. */
export function filled(set: SquareSet, cols: number, rows: number): string {
  const parts: string[] = [];
  for (let row = 0; row < rows; row++) {
    let start = -1;
    for (let col = 0; col <= cols; col++) {
      const on = col < cols && hasSquare(set, cols, { col, row });
      if (on && start < 0) start = col;
      if (!on && start >= 0) {
        parts.push(`M${start} ${row}H${col}V${row + 1}H${start}Z`);
        start = -1;
      }
    }
  }
  return parts.join('');
}

/** The square that the keyboard is on. Shown only while the map has focus. */
export interface Cursor {
  at(): Square;
  /** Stops at the edges of the map. */
  move(dx: number, dy: number): Square;
  forget(): void;
  draw(isOn: boolean): void;
}

export function createCursor(ctx: DmContext, stage: MapStage, group: SVGElement): Cursor {
  const box = pair(group, 'rect', 'square-dark', 'square-light');
  const map = el('map-focus');
  let square: Square | null = null;
  const at = (): Square => (square ??= ctx.middleSquare());
  function draw(isOn: boolean): void {
    const hasFocus = isOn && document.activeElement === map && stage.grid() !== null;
    // Focus that came by keyboard shows at once where the arrows will start.
    if (hasFocus && map.matches(':focus-visible')) at();
    box(hasFocus && square ? squareBox(square) : null);
  }
  return {
    at,
    move(dx, dy) {
      const from = at();
      const { cols, rows } = stage.grid() ?? { cols: 1, rows: 1 };
      square = {
        col: Math.min(Math.max(from.col + dx, 0), cols - 1), row: Math.min(Math.max(from.row + dy, 0), rows - 1),
      };
      stage.bringIntoView(square);
      return square;
    },
    forget() {
      square = null;
    },
    draw,
  };
}
