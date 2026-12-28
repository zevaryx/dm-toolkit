/** Choosing where the phone's own token goes. No DOM, so that it is tested without a browser. */
import type { ErrorCode, GameView, PlayerToken, Square, TokenSize } from '../../shared/protocol.ts';
import { distanceFt, sizeInSquares } from '../../shared/squares.ts';

const FEET_PER_SQUARE = 5;

/** `from`: where the token was. `to`: null until a square is chosen. */
export type Moving = { state: 'off' } | { state: 'choosing' | 'sending'; key: string; from: Square; to: Square | null };

export const OFF: Moving = { state: 'off' };

export const isSameSquare = (a: Square, b: Square): boolean => a.col === b.col && a.row === b.row;

/** The phone's own token, while it is visible. */
export const ownToken = (view: GameView): PlayerToken | null =>
  view.tokens.find(({ id }) => id === view.me.tokenId) ?? null;

/** What a new view leaves of a move. `wasMoved`: someone else has moved the token meanwhile. */
export function followView(now: Moving, view: GameView): { next: Moving; wasMoved: boolean } {
  if (now.state === 'off') return { next: now, wasMoved: false };
  const own = ownToken(view);
  if (!own || view.map?.key !== now.key) return { next: OFF, wasMoved: false };
  // While it is sent the answer decides: this may be the view with the move itself.
  if (now.state === 'sending') return { next: now, wasMoved: false };
  if (isSameSquare(own, now.from)) {
    // It may have grown meanwhile.
    return { next: { ...now, to: now.to && placeFor(now.to, now.from, own.size, view.map) }, wasMoved: false };
  }
  return { next: OFF, wasMoved: true };
}

/** The nearest place at which a token of this size is wholly on the map. */
export function onMap(at: Square, size: TokenSize, { cols, rows }: { cols: number; rows: number }): Square {
  const side = sizeInSquares(size);
  const keep = (n: number, count: number): number => Math.max(0, Math.min(n, count - side));
  return { col: keep(at.col, cols), row: keep(at.row, rows) };
}

/** Where a chosen square puts the token. Null: where it is now. */
export function placeFor(at: Square, from: Square, size: TokenSize, map: { cols: number; rows: number }): Square | null {
  const to = onMap(at, size, map);
  return isSameSquare(to, from) ? null : to;
}

const squares = (from: Square, to: Square): { count: number; words: string } => {
  const count = distanceFt({ from, to }) / FEET_PER_SQUARE;
  return { count, words: `${count} ${count === 1 ? 'square' : 'squares'}` };
};

/** `4 squares, 20 ft.` */
export function distanceWords(from: Square, to: Square): string {
  const { count, words } = squares(from, to);
  return `${words}, ${count * FEET_PER_SQUARE} ft.`;
}

/** What is announced: `Column 14, row 7. 4 squares.` */
export const chosenWords = (from: Square, to: Square): string =>
  `Column ${to.col + 1}, row ${to.row + 1}. ${squares(from, to).words}.`;

export const LOCKED = 'The DM has turned off moves.';
export const wasMovedWords = (name: string): string => `${name} was moved. Press Move to choose again.`;

/** Why the server, or the connection, did not make the move. */
export function refusalWords(error: ErrorCode | 'lost', name: string): string {
  switch (error) {
    case 'cannot-move': return 'Cannot move there. Ask the DM.';
    case 'moves-off': return LOCKED;
    case 'stale': return wasMovedWords(name);
    default: return 'Move not made. Try again.';
  }
}
