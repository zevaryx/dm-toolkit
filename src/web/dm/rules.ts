/** The rules in the small screen: finding, reading, and the stat block of a token. */
import type { DmToken, RulesRef } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { h } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

export interface RulesSheet {
  /** Null: the list. */
  open(ref: RulesRef | null): void;
  openStatBlock(tokenId: string): void;
}

// Stub: package R. It also shows #rules-open in the header and #token-stats in the Move tool.

export function createRules(_ctx: DmContext): RulesSheet {
  return { open: () => undefined, openStatBlock: () => undefined };
}

/** In a monster's details. */
export function statBlockRow(_ctx: DmContext): Row<DmToken> {
  return { element: h('div', { hidden: true }), update: () => undefined };
}
