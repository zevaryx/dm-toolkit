/** Stand-in until the real panel is merged. */
import type { DmContext } from './context.ts';

export function createTokensPanel(_host: HTMLElement, _ctx: DmContext): { open(tokenId: string): void } {
  return { open: () => undefined };
}
