/** Whose turn it is: four arrowheads around the token on the map, and the words at both long edges. */
import type { PlayerToken, TableTurn } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';
import { shape } from './dom.ts';

/** The length and the width of an arrowhead, in board pixels. */
const MIN_HEAD_PX = 20;
/** A phone is nearer to the eye, and shows the whole map with small squares. */
export const PHONE_MIN_HEAD_PX = 12;
const MAX_HEAD_PX = 36;
const HEAD_SHARE = 0.35;
/** Between a tip and the corner it points at. */
const GAP_PX = 2;
/** Half of it shows around the white. */
const EDGE_PX = 5;

export function turnWords(turn: TableTurn, tokens: readonly PlayerToken[]): string {
  const name = 'name' in turn ? turn.name : tokens.find(({ id }) => id === turn.tokenId)?.label;
  // A turn for a token that is not in the view says nothing.
  if (name === undefined) return '';
  return name === '' ? 'A monster\'s turn' : `${name}'s turn`;
}

const headPx = (side: number, min: number): number => Math.min(Math.max(side * HEAD_SHARE, min), MAX_HEAD_PX);

/** How far above and below the token's squares the arrowheads reach, with their edge. */
export function markReach(side: number, min = MIN_HEAD_PX): number {
  return Math.ceil((GAP_PX + headPx(side, min) * 1.5) * Math.SQRT1_2 + EDGE_PX / 2);
}

/** One arrowhead outside each corner of a square of this side, pointing at the corner. */
export function arrowheads(side: number, min = MIN_HEAD_PX): string {
  const head = headPx(side, min);
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([right = 0, down = 0]) => {
    // Away from the middle, along the diagonal.
    const x = (right ? 1 : -1) * Math.SQRT1_2;
    const y = (down ? 1 : -1) * Math.SQRT1_2;
    const tip = { x: right * side + x * GAP_PX, y: down * side + y * GAP_PX };
    const base = { x: tip.x + x * head, y: tip.y + y * head };
    const point = (px: number, py: number): string => `${Math.round(px * 10) / 10} ${Math.round(py * 10) / 10}`;
    return `M${point(tip.x, tip.y)}L${point(base.x - (y * head) / 2, base.y + (x * head) / 2)}`
      + `L${point(base.x + (y * head) / 2, base.y - (x * head) / 2)}Z`;
  }).join('');
}

/** `token`: the one with the turn, where it is drawn. `unit` is the side of one square, `min` the least length of an arrowhead. */
export function drawTurnMark(svg: SVGSVGElement, token: PlayerToken | null, unit: number, min = MIN_HEAD_PX): void {
  svg.toggleAttribute('hidden', token === null);
  if (!token) return;
  const side = sizeInSquares(token.size) * unit;
  svg.style.transform = `translate(${token.col * unit}px, ${token.row * unit}px)`;
  if (svg.dataset['side'] === String(side)) return;
  svg.dataset['side'] = String(side);
  svg.style.width = svg.style.height = `${side}px`;
  svg.replaceChildren(shape('path', {
    d: arrowheads(side, min), fill: '#fff', stroke: '#000', 'stroke-width': EDGE_PX,
    'stroke-linejoin': 'round', 'paint-order': 'stroke',
  }));
}
