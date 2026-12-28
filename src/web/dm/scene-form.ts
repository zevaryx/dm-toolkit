/** Adding and editing a scene. */
import type { DmScene } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';

export interface SceneForm {
  element: HTMLElement;
  /** Null: a new scene, for the open map. */
  open(scene: DmScene | null): void;
}

// Stub: package S.

/** `onDone` gets what to say, or null after Cancel. */
export function createSceneForm(_ctx: DmContext, _onDone: (words: string | null) => void): SceneForm {
  return { element: h('div', { hidden: true }), open: () => undefined };
}
