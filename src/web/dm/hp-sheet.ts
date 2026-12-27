/** The small screen Hit points, for one token or several. Not built yet: what opens it is hidden. */
import type { DmContext } from './context.ts';

export function createHpSheet(ctx: DmContext): {
  open(tokenIds: readonly string[], halfIds: readonly string[]): void;
} {
  return { open() {} };
}
