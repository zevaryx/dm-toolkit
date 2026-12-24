/** Undo for hidden areas, in memory: the last changes of each map since the app started. */
import { LIMITS } from '../shared/protocol.ts';
import type { SquareSet } from '../shared/squares.ts';
import type { AreaAction } from './campaign-maps.ts';
import { newId } from './campaign.ts';

/** `flips` are the squares that really changed. */
export interface AreaChange { id: string; action: AreaAction; flips: SquareSet }

export interface AreaHistory {
  add(mapId: string, action: AreaAction, flips: SquareSet): void;
  last(mapId: string): AreaChange | null;
  removeLast(mapId: string): void;
  forget(mapId: string): void;
  clear(): void;
}

export function createAreaHistory(): AreaHistory {
  const byMap = new Map<string, AreaChange[]>();
  return {
    add(mapId, action, flips) {
      const list = byMap.get(mapId) ?? [];
      byMap.set(mapId, [...list, { id: newId(), action, flips }].slice(-LIMITS.undo));
    },
    last: (mapId) => byMap.get(mapId)?.at(-1) ?? null,
    removeLast(mapId) {
      byMap.get(mapId)?.pop();
    },
    forget(mapId) {
      byMap.delete(mapId);
    },
    clear: () => byMap.clear(),
  };
}
