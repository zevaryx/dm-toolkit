/** The list of handouts, in the Maps tab. Not built yet: the choice that leads to it is hidden. */
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';

/** `shown` is called each time it comes on screen. */
export function createHandouts(ctx: DmContext): { element: HTMLElement; shown(): void } {
  return { element: h('div'), shown() {} };
}
