/** Draws a QR code. */
import type { QrCode } from '../../shared/protocol.ts';
import { decodeSet, hasSquare } from '../../shared/squares.ts';
import { shape } from './dom.ts';

/** The white edge that a scanner needs, in modules. */
const QUIET = 4;

/** White, with a quiet zone of 4 modules. The caller sets its size, best from qrSide. */
export function qrPicture({ size, modules }: QrCode, label: string): SVGSVGElement {
  const set = decodeSet(modules, size, size);
  if (!set) throw new Error('Not a QR code.');
  let dark = '';
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) if (hasSquare(set, size, { col, row })) dark += `M${col} ${row}h1v1h-1z`;
  }
  const side = size + 2 * QUIET;
  return shape('svg', {
    viewBox: `${-QUIET} ${-QUIET} ${side} ${side}`, role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges',
  }, [
    shape('rect', { x: -QUIET, y: -QUIET, width: side, height: side, fill: '#fff' }),
    shape('path', { d: dark, fill: '#000' }),
  ]);
}

/**
 * The largest side in CSS px, at most `max`, at which a module is a whole number of screen pixels. With
 * less than one pixel for a module there is none, and it is `max`.
 */
export function qrSide({ size }: QrCode, max: number, dpr: number): number {
  const modules = size + 2 * QUIET;
  // Rounding errors must not cost a pixel.
  const px = Math.floor((max * dpr) / modules + 1e-6);
  return px === 0 ? max : Math.min((px * modules) / dpr, max);
}
