/** Areas tool: choose squares, then reveal or hide them for the players. */
import type { DmToken, OpenMap, Square } from '../../shared/protocol.ts';
import { countSquares, emptySet, encodeSet, footprint, hasSquare, putSquare } from '../../shared/squares.ts';
import type { SquareSet } from '../../shared/squares.ts';
import { announce, ask, button, createSettle, el, focusMap, ignoreHeldEnter, setText } from './dom.ts';
import { createCursor, filled, outline, pair, squaresGroup, svg } from './marks.ts';
import { describe, isAtTable, NOT_AT_TABLE, NOT_SENT } from './tools.ts';
import type { MapParts, Tool } from './tools.ts';

const START = 'Drag over squares, then press Reveal or Hide.';
const CHANGED = 'Something else changed first. Check the button and try again.';
const MAX_NAMES = 6;

type Action = 'reveal' | 'hide';
type Play = NonNullable<OpenMap['play']>;

const squares = (n: number): string => `${n} ${n === 1 ? 'square' : 'squares'}`;

function names(tokens: DmToken[]): string {
  const list = tokens.slice(0, MAX_NAMES).map((t) => t.name).join(', ');
  return tokens.length > MAX_NAMES ? `${list} and ${tokens.length - MAX_NAMES} more` : list;
}

export function createAreas({ ctx, stage }: MapParts, isOn: () => boolean): Tool {
  let chosen: SquareSet | null = null;
  /** The box being dragged, not yet part of the selection. */
  let box: { from: Square; to: Square } | null = null;
  let gridId = '';
  /** Where Shift+arrows began, and what was selected then. */
  let anchor: { at: Square; before: SquareSet } | null = null;
  let sending: 'reveal' | 'hide' | 'undo' | null = null;
  let message = '';
  let isError = false;
  /** Undo means something else after every answer. */
  const undoSettle = createSettle();

  const group = squaresGroup(stage, 'marks');
  const tint = svg('path', { class: 'chosen' });
  group.append(tint);
  const edge = pair(group, 'path', 'mark-dark', 'mark-light');
  const cursor = createCursor(ctx, stage, group);

  const play = (): Play | null => ctx.view()?.open.play ?? null;

  function withBox(base: SquareSet, { from, to }: { from: Square; to: Square }, cols: number): SquareSet {
    const next = base.slice();
    for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row++) {
      for (let col = Math.min(from.col, to.col); col <= Math.max(from.col, to.col); col++) {
        putSquare(next, cols, { col, row }, true);
      }
    }
    return next;
  }

  const current = ({ grid: { cols, rows } }: Play): SquareSet => chosen ?? emptySet(cols, rows);

  function select(next: SquareSet): void {
    chosen = next;
    message = '';
    render();
    const count = countSquares(next);
    announce(count === 0 ? START : `${squares(count)} selected.`);
  }

  function toggle(at: Square): void {
    const p = play();
    if (!p || sending) return;
    const { cols } = p.grid;
    const next = current(p).slice();
    putSquare(next, cols, at, !hasSquare(next, cols, at));
    select(next);
  }

  /** What Reveal or Hide would do to the tokens that are marked as shown. */
  function effects(p: Play, set: SquareSet): string {
    const { cols } = p.grid;
    const revealed = stage.revealed();
    const shown = ctx.view()?.open.tokens.filter((t) => t.shown) ?? [];
    if (!revealed) return '';
    const appear = shown.filter((t) => t.inHiddenArea && footprint(t, t.size)
      .every((s) => hasSquare(revealed, cols, s) || hasSquare(set, cols, s)));
    const vanish = shown.filter((t) => !t.inHiddenArea && footprint(t, t.size).some((s) => hasSquare(set, cols, s)));
    return [
      appear.length > 0 ? `Reveal also shows: ${names(appear)}.` : '',
      vanish.length > 0 ? `Hide also removes from the table: ${names(vanish)}.` : '',
    ].filter(Boolean).join(' ');
  }

  function draw(): void {
    const p = isOn() ? play() : null;
    const set = p && (box ? withBox(current(p), box, p.grid.cols) : chosen);
    if (!p || !set || countSquares(set) === 0) {
      tint.setAttribute('d', '');
      edge(null);
    } else {
      const { cols, rows } = p.grid;
      tint.setAttribute('d', filled(set, cols, rows));
      edge({ d: outline(set, cols, rows) });
    }
    cursor.draw(p !== null);
  }

  function render(): void {
    const p = play();
    // The squares mean something else once the grid has changed.
    if (p && p.gridId !== gridId) {
      gridId = p.gridId;
      chosen = box = anchor = null;
      cursor.forget();
      message = '';
    }
    draw();
    const revealed = stage.revealed();
    const count = chosen ? countSquares(chosen) : 0;
    let toReveal = 0;
    if (chosen && revealed) for (let i = 0; i < chosen.length; i++) {
      toReveal += countSquares(Uint8Array.of((chosen[i] ?? 0) & ~(revealed[i] ?? 0)));
    }
    const toHide = count - toReveal;
    const live = ctx.live() && !sending && p !== null;

    const line = sending === 'reveal' ? 'Revealing…' : sending === 'hide' ? 'Hiding…'
      : message || (count > 0 ? `${squares(count)} selected.` : START);
    setText(el('areas-line'), line);
    el('areas-line').classList.toggle('error', isError && message !== '');
    const already = count === 0 ? '' : toReveal === 0 ? 'Already revealed.' : toHide === 0 ? 'Already hidden.' : '';
    const more = !p || sending || count === 0 ? ''
      : [already, isAtTable(ctx) ? effects(p, chosen ?? new Uint8Array()) : NOT_AT_TABLE].filter(Boolean).join(' ');
    setText(el('areas-more'), more);

    button('reveal').disabled = !live || toReveal === 0;
    button('hide').disabled = !live || toHide === 0;
    const all = button('select-all');
    setText(all, count > 0 ? 'Clear' : 'Select all');
    all.disabled = p === null || sending !== null;
    const last = ctx.view()?.open.lastAreaChange ?? null;
    setText(button('undo'), last ? `Undo ${last.action}` : 'Undo');
    button('undo').disabled = !live || last === null;
  }

  function say(text: string, error = false): void {
    message = text;
    isError = error;
    announce(text);
  }

  async function apply(action: Action): Promise<void> {
    const p = play();
    if (!p || !chosen || sending) return;
    const sent = chosen;
    const count = countSquares(sent);
    if (action === 'reveal' && count === p.grid.cols * p.grid.rows
      && !await ask('Reveal the whole map to players?', 'Not yet', 'Reveal')) return;
    // Never on to Undo, where a second press would reveal what was just hidden.
    focusMap();
    sending = action;
    render();
    const result = await ctx.send({ name: 'areas.set', gridId: p.gridId, action, squares: encodeSet(sent) });
    sending = null;
    undoSettle.answered();
    if (result.ok) {
      say(`${squares(count)} ${action === 'reveal' ? 'revealed' : 'hidden'}.`);
      if (chosen === sent) chosen = null;
      anchor = null;
    } else {
      say(NOT_SENT, true);
    }
    render();
  }
  ignoreHeldEnter(button('reveal'));
  ignoreHeldEnter(button('undo'));
  button('reveal').addEventListener('click', () => void apply('reveal'));
  button('hide').addEventListener('click', () => void apply('hide'));

  button('select-all').addEventListener('click', () => {
    const p = play();
    if (!p) return;
    const { cols, rows } = p.grid;
    const none = emptySet(cols, rows);
    const isEmpty = !chosen || countSquares(chosen) === 0;
    select(isEmpty ? withBox(none, { from: { col: 0, row: 0 }, to: { col: cols - 1, row: rows - 1 } }, cols) : none);
  });

  button('undo').addEventListener('click', async () => {
    const view = ctx.view();
    const change = view?.open.lastAreaChange;
    if (!view?.open.play || !change || sending) return;
    if (change.action === 'hide' && undoSettle.isSettling()) return;
    focusMap();
    sending = 'undo';
    render();
    const result = await ctx.send({ name: 'areas.undo', gridId: view.open.play.gridId, changeId: change.id });
    sending = null;
    undoSettle.answered();
    if (result.ok) say(change.action === 'reveal' ? 'Reveal undone.' : 'Hide undone.');
    else say(result.error === 'stale' ? CHANGED : NOT_SENT, true);
    render();
  });

  return {
    press(from) {
      const start = stage.nearestSquare(from);
      cursor.forget();
      return {
        drag: {
          move(at) {
            if (sending) return;
            const to = stage.nearestSquare(at);
            if (box && box.to.col === to.col && box.to.row === to.row) return;
            box = { from: start, to };
            draw();
          },
          drop() {
            const p = play();
            const done = box;
            box = null;
            if (p && done) select(withBox(current(p), done, p.grid.cols));
          },
          cancel() {
            box = null;
            draw();
          },
        },
        tap(at) {
          const square = stage.squareAt(at);
          anchor = null;
          if (square) toggle(square);
        },
      };
    },
    arrow(dx, dy, shift) {
      const p = play();
      if (!p || sending) return;
      const from = cursor.at();
      const to = cursor.move(dx, dy);
      if (shift) {
        anchor ??= { at: from, before: current(p) };
        select(withBox(anchor.before, { from: anchor.at, to }, p.grid.cols));
      } else {
        anchor = null;
        draw();
        const revealed = stage.revealed();
        announce(`${describe(to)}, ${revealed && hasSquare(revealed, p.grid.cols, to) ? 'revealed' : 'hidden'}`);
      }
    },
    key(key) {
      if (key !== ' ') return false;
      anchor = null;
      toggle(cursor.at());
      return true;
    },
    clear() {
      if (!chosen || countSquares(chosen) === 0) return false;
      chosen = anchor = null;
      message = '';
      render();
      return true;
    },
    leave() {
      chosen = box = anchor = null;
      cursor.forget();
      message = '';
    },
    render,
  };
}
