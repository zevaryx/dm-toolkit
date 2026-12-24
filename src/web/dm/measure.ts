/** Measure tool: the distance between two squares, private unless shown at the table. */
import type { Measure, Square } from '../../shared/protocol.ts';
import { distanceFt, hasSquare } from '../../shared/squares.ts';
import { announce, button, el, input, setText } from './dom.ts';
import { createCursor, pair, squareBox, squaresGroup } from './marks.ts';
import { placeLabel } from './stage.ts';
import { describe, isAtTable, NOT_AT_TABLE, NOT_SENT } from './tools.ts';
import type { MapParts, Tool } from './tools.ts';

const START = 'Drag from one square to another, or tap the first and then the last.';
const FEET_PER_SQUARE = 5;
const LABEL_X_PX = 44;
const LABEL_Y_PX = 30;

export interface MeasureTool extends Tool {
  /** The connection was lost, and the server has dropped the shown measurement. */
  lost(): void;
}

const same = (a: Measure, b: Measure): boolean =>
  a.from.col === b.from.col && a.from.row === b.from.row && a.to.col === b.to.col && a.to.row === b.to.row;

export function createMeasure({ ctx, stage }: MapParts, isOn: () => boolean): MeasureTool {
  const show = input('measure-show');
  let from: Square | null = null;
  let to: Square | null = null;
  let dragging = false;
  let failed = false;
  let sending = 0;
  let gridId = '';

  const group = squaresGroup(stage, 'marks');
  const line = pair(group, 'line', 'line-dark', 'line-light');
  const first = pair(group, 'rect', 'square-dark', 'square-light');
  const last = pair(group, 'rect', 'square-dark', 'square-light');
  const cursor = createCursor(ctx, stage, group);

  const measured = (): Measure | null => (from && to ? { from, to } : null);
  const feet = (m: Measure): string => `${distanceFt(m)} ft`;

  function isHidden(m: Measure): boolean {
    const revealed = stage.revealed();
    const cols = stage.grid()?.cols ?? 0;
    return !revealed || !hasSquare(revealed, cols, m.from) || !hasSquare(revealed, cols, m.to);
  }

  function draw(): void {
    const on = isOn();
    const m = on ? measured() : null;
    line(m && { x1: String(m.from.col + 0.5), y1: String(m.from.row + 0.5), x2: String(m.to.col + 0.5), y2: String(m.to.row + 0.5) });
    first(on && from ? squareBox(from) : null);
    last(m ? squareBox(m.to) : null);
    cursor.draw(on);
    const at = m && stage.toView({ x: (m.from.col + m.to.col) / 2 + 0.5, y: (m.from.row + m.to.row) / 2 + 0.5 });
    if (m && at) {
      // Beside the line: over it when it is flat, to its right when it is steep.
      const isSteep = Math.abs(m.to.row - m.from.row) > Math.abs(m.to.col - m.from.col);
      if (isSteep) at.x += LABEL_X_PX;
      else at.y -= LABEL_Y_PX;
    }
    placeLabel(el('measure-label'), m ? feet(m) : '', at);
  }
  stage.onDraw(draw);

  function render(): void {
    const id = ctx.view()?.open.play?.gridId ?? '';
    if (id !== gridId) {
      gridId = id;
      from = to = null;
    }
    const m = measured();
    const shown = ctx.view()?.measure ?? null;
    // Another device has cleared the line or shown its own.
    if (show.checked && m && !dragging && sending === 0 && isAtTable(ctx) && !isHidden(m)
      && !(shown && same(shown, m))) show.checked = false;
    draw();
    const count = m ? distanceFt(m) / FEET_PER_SQUARE : 0;
    setText(el('measure-text'), m ? `${feet(m)}, ${count} ${count === 1 ? 'square' : 'squares'}`
      : from ? 'Now tap the last square.' : START);
    el('measure-text').classList.toggle('big', m !== null);
    const why = failed ? NOT_SENT : !isAtTable(ctx) ? NOT_AT_TABLE
      : m && show.checked && isHidden(m) ? 'Not shown at the table: one end is in a hidden area.' : '';
    setText(el('measure-why'), why);
    el('measure-why').classList.toggle('error', failed);
    show.disabled = !ctx.live() || !isAtTable(ctx);
    button('measure-clear').disabled = from === null;
  }

  async function sendShown(): Promise<void> {
    const view = ctx.view();
    const m = measured();
    if (!view || !m || !show.checked) return;
    failed = false;
    sending += 1;
    const result = await ctx.send({ name: 'measure.show', mapId: view.open.id, ...m });
    sending -= 1;
    if (!result.ok) {
      failed = result.error !== 'lost';
      show.checked = false;
    }
    render();
    if (result.ok && isHidden(m)) announce(el('measure-why').textContent ?? '');
  }
  function clearShown(): void {
    if (show.checked) void ctx.send({ name: 'measure.clear' });
  }

  function finish(at: Square): void {
    to = at;
    dragging = false;
    // Counted first, so that render does not take the old line at the table for someone else's.
    void sendShown();
    render();
    announce(el('measure-text').textContent ?? '');
  }
  function start(at: Square): void {
    clearShown();
    from = at;
    to = null;
    failed = false;
    render();
  }
  function forget(): void {
    clearShown();
    from = to = null;
    dragging = false;
    failed = false;
  }
  const next = (at: Square): void => (from && !to ? finish(at) : start(at));

  show.addEventListener('change', () => {
    failed = false;
    if (show.checked) void sendShown();
    else void ctx.send({ name: 'measure.clear' });
    render();
  });
  button('measure-clear').addEventListener('click', () => {
    forget();
    render();
    announce(START);
    el('map-focus').focus({ preventScroll: true });
  });

  return {
    press(at) {
      const begin = stage.nearestSquare(at);
      let before: { from: Square | null; to: Square | null } | null = null;
      cursor.forget();
      return {
        drag: {
          move(point) {
            before ??= { from, to };
            dragging = true;
            from = begin;
            to = stage.nearestSquare(point);
            render();
          },
          drop: (point) => finish(stage.nearestSquare(point)),
          cancel() {
            ({ from, to } = before ?? { from, to });
            dragging = false;
            render();
          },
        },
        tap(point) {
          const square = stage.squareAt(point);
          if (square) next(square);
        },
      };
    },
    arrow(dx, dy) {
      const at = cursor.move(dx, dy);
      draw();
      announce(describe(at));
    },
    key(key) {
      if (key !== 'Enter') return false;
      next(cursor.at());
      return true;
    },
    clear() {
      if (!from) return false;
      forget();
      render();
      return true;
    },
    leave() {
      forget();
      cursor.forget();
      show.checked = false;
      draw();
    },
    render,
    lost() {
      show.checked = false;
      render();
    },
  };
}
