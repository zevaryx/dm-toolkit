/** Choosing a portrait for a player and placing it under the round window. */
import type { DmToken } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

// Stub: package P.

/** In a player's details, beside the big picture. */
export function portraitRow(_ctx: DmContext): Row<DmToken> {
  return { element: h('div', { hidden: true }), update: () => undefined };
}
