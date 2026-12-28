/** Picking up a player token, one at a time, and putting it down by click, tap or drag. */
import type { MoveInput, Point, Square, TableToken, TableView } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';

const LEFT_ALONE_MS = 20_000;
const NO_ANSWER_MS = 5000;
/** A press that moves farther than this is a drag, in CSS px. */
const DRAG_PX = 8;

const REFUSED = 'Cannot move there. Ask the DM.';
const MOVES_OFF = 'The DM has turned off moves.';
const NOT_MADE = 'Move not made. Try again.';
const MOUSE_OFF = 'This screen cannot move tokens.';

export type MoveAnswer = { ok: true } | { ok: false; error: string };

export interface HoldDeps {
  /** Null unless the map is on show and can be clicked. */
  view(): TableView | null;
  isConnected(): boolean;
  /** Where on the map a pointer is, in squares. Null while no map is drawn. */
  toSquare(x: number, y: number): Point | null;
  tokenAt(x: number, y: number): TableToken | null;
  move(tokenId: string, to: Square, input: MoveInput): Promise<MoveAnswer>;
  say(text: string): void;
  /** Called for every token that is pressed. */
  onPress(token: TableToken): void;
  redraw(): void;
}

export interface Landing extends Square { side: number }

export interface Hold {
  heldId(): string | null;
  /** The squares the held token would land on. */
  landing(): Landing | null;
  /** The tokens with moves that are still on their way already made. */
  placed(tokens: readonly TableToken[]): TableToken[];
  /** Call with every new view, before drawing it. */
  update(next: TableView): void;
  /** Ends the hold with no message. */
  end(): void;
}

interface Held {
  token: TableToken;
  /** From the token's top left square to the square it was picked up by. */
  grab: Square;
  at: Square | null;
}

interface Press {
  pointerId: number; x: number; y: number; dragged: boolean;
  /** Picked up by this very press, or the held token pressed again. */
  pickedUp: boolean; onHeld: boolean;
}

const squareOf = (p: Point): Square => ({ col: Math.floor(p.x), row: Math.floor(p.y) });

const isSamePlace = (a: Square, b: Square): boolean => a.col === b.col && a.row === b.row;

export function createHold(deps: HoldDeps): Hold {
  let held: Held | null = null;
  let press: Press | null = null;
  let timer = 0;
  let seen: TableView | null = null;
  const moves = new Map<string, Square>();

  function end(): void {
    window.clearTimeout(timer);
    const wasHeld = held !== null;
    held = press = null;
    if (wasHeld) deps.redraw();
  }

  function restartTimer(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(end, LEFT_ALONE_MS);
  }

  /** The top left square for the pointer, or null outside the map. */
  function placeUnder({ grab }: Held, x: number, y: number): Square | null {
    const map = deps.view()?.map;
    const p = deps.toSquare(x, y);
    if (!map || !p || p.x < 0 || p.y < 0 || p.x >= map.cols || p.y >= map.rows) return null;
    const { col, row } = squareOf(p);
    return { col: col - grab.col, row: row - grab.row };
  }

  async function move(token: TableToken, to: Square, input: MoveInput): Promise<void> {
    moves.set(token.id, to);
    deps.redraw(); // shown at once
    let noAnswer = 0;
    const answer = await Promise.race([
      deps.move(token.id, to, input),
      new Promise<MoveAnswer>((resolve) => {
        noAnswer = window.setTimeout(() => resolve({ ok: false, error: 'lost' }), NO_ANSWER_MS);
      }),
    ]);
    window.clearTimeout(noAnswer);
    // The view with an accepted move comes before the answer.
    if (moves.get(token.id) === to) moves.delete(token.id);
    if (!answer.ok) {
      if (held?.token.id === token.id) end();
      const words: Partial<Record<string, string>> = { 'cannot-move': REFUSED, 'moves-off': MOVES_OFF, 'mouse-off': MOUSE_OFF };
      deps.say(words[answer.error] ?? NOT_MADE);
    }
    deps.redraw();
  }

  function putDown(input: MoveInput): void {
    const last = held;
    end();
    if (last?.at && !isSamePlace(last.at, last.token)) void move(last.token, last.at, input);
  }

  function pickUp(token: TableToken, e: PointerEvent): boolean {
    const p = deps.toSquare(e.clientX, e.clientY);
    if (!token.movable || !deps.isConnected() || !p) return false;
    if (!deps.view()?.playersMayMove) {
      deps.say(MOVES_OFF);
      return false;
    }
    const side = sizeInSquares(token.size);
    const within = (n: number): number => Math.min(Math.max(n, 0), side - 1);
    const { col, row } = squareOf(p);
    held = { token, grab: { col: within(col - token.col), row: within(row - token.row) }, at: null };
    return true;
  }

  document.addEventListener('pointerdown', (e) => {
    if (press || e.button !== 0 || !deps.view()) return;
    const found = deps.tokenAt(e.clientX, e.clientY);
    const base = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, dragged: false };
    if (held) {
      const p = deps.toSquare(e.clientX, e.clientY);
      const side = sizeInSquares(held.token.size);
      const onHeld = p !== null && p.x >= held.token.col && p.y >= held.token.row
        && p.x < held.token.col + side && p.y < held.token.row + side;
      press = { ...base, pickedUp: false, onHeld };
      if (!onHeld) held.at = placeUnder(held, e.clientX, e.clientY);
      restartTimer();
      deps.redraw();
      return;
    }
    if (!found) return;
    deps.onPress(found);
    if (!pickUp(found, e)) return;
    press = { ...base, pickedUp: true, onHeld: true };
    restartTimer();
    deps.redraw();
  });

  document.addEventListener('pointermove', (e) => {
    if (!held || (press && press.pointerId !== e.pointerId)) return;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_PX) press.dragged = true;
    restartTimer();
    if (press?.onHeld && !press.dragged) return;
    const at = placeUnder(held, e.clientX, e.clientY);
    if (at && held.at ? isSamePlace(at, held.at) : at === held.at) return;
    held.at = at;
    deps.redraw();
  });

  document.addEventListener('pointerup', (e) => {
    if (!held || press?.pointerId !== e.pointerId) {
      if (press?.pointerId === e.pointerId) press = null;
      return;
    }
    const { dragged, pickedUp, onHeld } = press;
    press = null;
    if (onHeld && !dragged) {
      if (!pickedUp) end(); // a second click on the token itself
      return;
    }
    held.at = placeUnder(held, e.clientX, e.clientY);
    putDown(dragged ? 'drag' : 'tap');
  });

  document.addEventListener('pointercancel', (e) => {
    if (press?.pointerId !== e.pointerId) return;
    if (press.pickedUp || press.dragged) return end();
    press = null;
    if (held) held.at = null;
    deps.redraw();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') end();
  });

  /** True if the held token, or what it stands on, is not as it was when it was picked up. */
  function isStale({ token }: Held, before: TableView, next: TableView): boolean {
    const now = next.tokens.find(({ id }) => id === token.id);
    return now === undefined || !now.movable || now.size !== token.size
      || !isSamePlace(moves.get(token.id) ?? now, token)
      || !next.playersMayMove || next.activity.kind !== 'play'
      || next.map.key !== before.map.key || next.map.scale !== before.map.scale
      || next.map.centre.x !== before.map.centre.x || next.map.centre.y !== before.map.centre.y;
  }

  return {
    heldId: () => held?.token.id ?? null,
    landing: () => (held?.at ? { ...held.at, side: sizeInSquares(held.token.size) } : null),
    placed: (tokens) => tokens.map((token) => ({ ...token, ...moves.get(token.id) })),
    update(next) {
      if (seen?.map.key !== next.map.key) moves.clear();
      if (held && seen && isStale(held, seen, next)) end();
      seen = next;
    },
    end,
  };
}
