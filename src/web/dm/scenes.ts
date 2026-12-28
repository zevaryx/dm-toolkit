/** The scenes, in the Maps tab: the list of them, Start, and the way to add or edit one. */
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';

// Stub: package S, which also adds the choice to maps-panel.ts.

/** `onList` says whether the list is the screen that shows, rather than one that leads back to it. */
export function createScenes(_ctx: DmContext, _onList: (isList: boolean) => void): {
  element: HTMLElement; shown(): void;
} {
  return { element: h('div', { hidden: true }), shown: () => undefined };
}
