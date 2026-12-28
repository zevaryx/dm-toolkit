/** A player's details in the small screen: reading, editing, and updating them from a PDF. */
import type { DmToken } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

// Stub: package P.

export function createCharacter(_ctx: DmContext): { open(tokenId: string): void } {
  return { open: () => undefined };
}

/** In a player's details. */
export function characterRow(_ctx: DmContext): Row<DmToken> {
  return { element: h('div', { hidden: true }), update: () => undefined };
}
