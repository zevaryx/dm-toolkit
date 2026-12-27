/** Several tokens: who is hit, and who takes half. Not built yet: what opens it is hidden. */
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';

/** `back` leaves it. `shown` is called each time it comes on screen. */
export function createSeveral(ctx: DmContext, back: () => void): { element: HTMLElement; shown(): void } {
  return { element: h('div'), shown() {} };
}
