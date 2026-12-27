/** The largest letters with which a text fits a box. Used by the table and by the DM's preview. */
import type { Box } from '../../shared/handout-box.ts';

const MIN_PX = 8;
const MAX_PX = 96;

/**
 * The largest whole size up to 96 at which `text` fits in `box` without breaking a word, measured in
 * `host`, and never below 8. `host` must not be `display: none`. The text is taken to be set in
 * system-ui at normal weight, with lines 1.2 high and `white-space: pre-wrap`.
 */
export function fitText(host: HTMLElement, text: string, box: Pick<Box, 'w' | 'h'>): number {
  const probe = document.createElement('div');
  const { style } = probe;
  style.position = 'absolute';
  style.visibility = 'hidden';
  style.left = style.top = style.margin = style.padding = '0';
  style.width = `${box.w}px`;
  style.whiteSpace = 'pre-wrap';
  style.overflowWrap = 'normal';
  style.letterSpacing = 'normal';
  probe.dir = 'auto';
  probe.textContent = text;
  host.append(probe);
  const fits = (size: number): boolean => {
    style.font = `400 ${size}px/1.2 system-ui, sans-serif`;
    return probe.scrollWidth <= Math.ceil(box.w) && probe.scrollHeight <= Math.ceil(box.h);
  };
  let low = MIN_PX;
  let high = MAX_PX;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  probe.remove();
  return low;
}
