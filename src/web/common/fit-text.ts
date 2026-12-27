/** The largest letters with which a text fits a box. */
import { minLetterPx } from '../../shared/handout-box.ts';
import type { Box } from '../../shared/handout-box.ts';

/**
 * Not built yet: for one of the two boxes of `textBoxes` it gives `minLetterPx` of their screen, so
 * every text counts as readable. It will give the largest whole size up to 96 at which `text` fits in
 * `box`, measured in `host`, and never below 8.
 */
export function fitText(host: HTMLElement, text: string, box: Pick<Box, 'w' | 'h'>): number {
  // Two boxes, 40 px between them and 40 px at both edges.
  return minLetterPx({ w: box.w, h: box.h * 2 + 120 });
}
