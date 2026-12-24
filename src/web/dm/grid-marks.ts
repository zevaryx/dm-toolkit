/** What the grid steps draw over the map: grid lines, the 3 by 3 box and two marks that can be dragged. */
import { toPicture, toScreen } from '../../shared/camera.ts';
import type { Size } from '../../shared/camera.ts';
import { squareToPicture } from '../../shared/grid.ts';
import type { Grid, Point } from '../../shared/protocol.ts';
import type { Stage } from './context.ts';
import { svg } from './panel-ui.ts';

/** Screen pixels from a mark to its handle, so that a finger does not cover the mark. */
const HANDLE_AWAY = 62;
const HANDLE_RADIUS = 24;
const EDGE = 12;
const KEY_STEP = 1;
const KEY_BIG_STEP = 10;
/** Closer together than this on the screen, grid lines are drawn thinner. */
const CROWDED_PX = 6;
const MOVE_ICON = 'M0-10V10M-10 0H10M-3.5-6.5L0-10l3.5 3.5M-3.5 6.5L0 10l3.5-3.5M-6.5-3.5L-10 0l3.5 3.5M6.5-3.5L10 0l-3.5 3.5';

export type MarkIndex = 0 | 1;
export const MARK_NAMES = ['Top left mark', 'Bottom right mark'] as const;

export interface Drawing {
  picture: Size;
  /** Null when no marks are wanted. */
  marks: readonly [Point, Point] | null;
  selected: MarkIndex;
  box: boolean;
  lines: Grid | null;
}

export interface GridMarks {
  /** Null takes everything off the map. */
  draw(drawing: Drawing | null): void;
  /** Brings a mark, and its handle, into the view if it is not there. */
  reveal(mark: MarkIndex): void;
}

function lineOver(d: string, black: string, light: string): SVGPathElement[] {
  return [black, light].map((width, i) => svg('path', {
    d, fill: 'none', stroke: i === 0 ? '#000' : '#ffd23f', 'stroke-width': width, 'stroke-linecap': 'round',
  }));
}

function buildMark(name: string): { element: SVGGElement; handle: SVGGElement } {
  const cross = 'M0-24V-6M0 24V6M-24 0H-6M24 0H6';
  const handle = svg('g', {},
    svg('path', { d: `M0 ${28 - HANDLE_AWAY}V${-HANDLE_RADIUS}`, stroke: '#000', 'stroke-width': 5 }),
    svg('path', { d: `M0 ${28 - HANDLE_AWAY}V${-HANDLE_RADIUS}`, stroke: '#ffd23f', 'stroke-width': 2 }),
    svg('circle', { r: HANDLE_RADIUS + 5, class: 'pn-mark-focus' }),
    svg('circle', { r: HANDLE_RADIUS, class: 'pn-mark-disc' }),
    svg('path', {
      d: MOVE_ICON, class: 'pn-mark-arrows', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));
  const element = svg('g', {
    class: 'pn-mark', role: 'button', tabindex: 0, 'aria-label': name, 'pointer-events': 'all',
  },
  svg('rect', { x: -24, y: -24, width: 48, height: 48, fill: 'transparent' }),
  ...lineOver(cross, '6', '2.5'), handle);
  return { element, handle };
}

export function createGridMarks(
  stage: Stage, onSelect: (mark: MarkIndex) => void, onMove: (mark: MarkIndex, to: Point) => void,
): GridMarks {
  let drawing: Drawing | null = null;
  let drag: { mark: MarkIndex; pointer: number; dx: number; dy: number; from: Point } | null = null;

  const lines = lineOver('', '3', '1.2');
  const box = lineOver('', '5', '2');
  const marks = MARK_NAMES.map(buildMark);
  const layer = svg('g', { class: 'pn-grid-layer' }, ...lines, ...box, ...marks.map((m) => m.element));

  const screenPoint = (p: Point): Point => toScreen(stage.camera(), stage.viewport(), p);

  function linesPath({ lines: grid, picture }: Drawing): string {
    if (!grid) return '';
    const parts: string[] = [];
    const first = screenPoint({ x: 0, y: 0 });
    const last = screenPoint({ x: picture.w, y: picture.h });
    const inside = (n: number, from: number, to: number): number => Math.min(Math.max(n, from), to);
    for (let col = 0; col <= grid.cols; col += 1) {
      const { x } = screenPoint(squareToPicture(grid, { x: col, y: 0 }));
      parts.push(`M${inside(x, first.x, last.x).toFixed(1)} ${first.y.toFixed(1)}V${last.y.toFixed(1)}`);
    }
    for (let row = 0; row <= grid.rows; row += 1) {
      const { y } = screenPoint(squareToPicture(grid, { x: 0, y: row }));
      parts.push(`M${first.x.toFixed(1)} ${inside(y, first.y, last.y).toFixed(1)}H${last.x.toFixed(1)}`);
    }
    return parts.join('');
  }

  function boxPath(a: Point, b: Point): string {
    const at = (from: number, to: number, i: number): string => (from + ((to - from) * i) / 3).toFixed(1);
    return [0, 1, 2, 3].map((i) =>
      `M${at(a.x, b.x, i)} ${a.y.toFixed(1)}V${b.y.toFixed(1)}M${a.x.toFixed(1)} ${at(a.y, b.y, i)}H${b.x.toFixed(1)}`).join('');
  }

  function render(): void {
    if (!drawing) return;
    const grid = linesPath(drawing);
    const crowded = drawing.lines !== null
      && Math.min(drawing.lines.cellW, drawing.lines.cellH) * stage.camera().zoom < CROWDED_PX;
    lines.forEach((path, i) => {
      path.setAttribute('d', grid);
      path.setAttribute('stroke-width', crowded ? (i === 0 ? '0' : '.5') : (i === 0 ? '3' : '1.2'));
      path.setAttribute('stroke-opacity', i === 0 ? '.45' : '.95');
    });
    const points = drawing.marks?.map(screenPoint);
    const [a, b] = points ?? [];
    for (const path of box) path.setAttribute('d', drawing.box && a && b ? boxPath(a, b) : '');
    marks.forEach(({ element, handle }, i) => {
      const at = points?.[i];
      element.style.display = at ? '' : 'none';
      if (!at) return;
      element.setAttribute('transform', `translate(${at.x} ${at.y})`);
      element.setAttribute('aria-pressed', String(i === drawing?.selected));
      if (drag) return; // turning the handle round now would pull it from under the finger
      const above = at.y + HANDLE_AWAY + HANDLE_RADIUS > stage.viewport().h && at.y > HANDLE_AWAY + HANDLE_RADIUS;
      handle.setAttribute('transform', above ? `translate(0 ${-HANDLE_AWAY}) rotate(180)` : `translate(0 ${HANDLE_AWAY})`);
    });
  }

  function stopDrag(): void {
    drag = null;
    render();
  }

  marks.forEach(({ element }, i) => {
    const mark: MarkIndex = i === 0 ? 0 : 1;
    const position = (): Point | undefined => drawing?.marks?.[mark];
    element.addEventListener('focus', () => onSelect(mark));
    element.addEventListener('pointerdown', (e) => {
      const at = position();
      if (!at || e.button !== 0) return;
      if (drag) {
        if (!e.isPrimary) return;
        stopDrag(); // its end was missed
      }
      // Otherwise the map would move along.
      e.stopPropagation();
      e.preventDefault();
      element.focus({ preventScroll: true });
      element.setPointerCapture(e.pointerId);
      const on = screenPoint(at);
      drag = { mark, pointer: e.pointerId, dx: on.x - e.clientX, dy: on.y - e.clientY, from: at };
    });
    element.addEventListener('pointermove', (e) => {
      if (drag?.pointer !== e.pointerId || drag.mark !== mark) return;
      e.stopPropagation();
      onMove(mark, toPicture(stage.camera(), stage.viewport(), { x: e.clientX + drag.dx, y: e.clientY + drag.dy }));
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      element.addEventListener(type, (e) => {
        if (drag?.pointer !== e.pointerId) return;
        e.stopPropagation();
        stopDrag();
      });
    }
    element.addEventListener('lostpointercapture', (e) => {
      if (e.target === element && drag?.pointer === e.pointerId) stopDrag();
    });
    element.addEventListener('keydown', (e) => {
      const at = position();
      if (!at || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' && drag) {
        const { from } = drag;
        e.stopPropagation();
        stopDrag();
        onMove(mark, from);
        return;
      }
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      const [dx = 0, dy = 0] = delta;
      const size = e.shiftKey ? KEY_BIG_STEP : KEY_STEP;
      onMove(mark, { x: at.x + dx * size, y: at.y + dy * size });
      reveal(mark);
    });
  });

  function reveal(mark: MarkIndex): void {
    const at = drawing?.marks?.[mark];
    if (!at) return;
    const { w, h } = stage.viewport();
    const p = screenPoint(at);
    if (p.x >= EDGE && p.x <= w - EDGE && p.y >= EDGE && p.y <= h - EDGE) return;
    // The whole box where it fits, and the mark where it does not.
    const other = drawing?.box ? drawing.marks?.[mark === 0 ? 1 : 0] : undefined;
    const { zoom } = stage.camera();
    const fits = other && Math.abs(other.x - at.x) * zoom < w - 2 * EDGE && Math.abs(other.y - at.y) * zoom < h - 2 * EDGE;
    stage.setCamera({ zoom, ...(fits ? { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 } : { x: at.x, y: at.y }) });
  }

  stage.onDraw(render);

  return {
    draw(next) {
      drawing = next;
      if (!next) {
        drag = null;
        layer.remove();
        return;
      }
      if (!layer.isConnected) stage.overlay.append(layer);
      render();
    },
    reveal,
  };
}
