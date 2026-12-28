/** The one table that may move tokens, and the numbers of those that are connected. */
import { randomInt } from 'node:crypto';
import type { TableScreen } from '../shared/protocol.ts';
import type { PhonesFile } from './store.ts';

export interface TablePass {
  /** `hash`: of the table's cookie. Null: it has none. */
  joined(connId: string, hash: string | null): { number: number };
  left(connId: string): void;
  mayMove(connId: string): boolean;
  /** Whether this is the hash of the allowed table. */
  isAllowed(hash: string | null): boolean;
  /** Undefined: it is not connected. */
  hashOf(connId: string): string | null | undefined;
  set(hash: string): void;
  screens(): TableScreen[];
  part(): Pick<PhonesFile, 'table'>;
}

export function createTablePass(saved: string | null): TablePass {
  let allowed = saved;
  const tables = new Map<string, { hash: string | null; number: number }>();
  const isAllowed = (hash: string | null): boolean => hash !== null && hash === allowed;

  return {
    joined(connId, hash) {
      const taken = new Set([...tables.values()].map((table) => table.number));
      let number = randomInt(10, 100);
      while (taken.has(number)) number = number === 99 ? 10 : number + 1; // far fewer tables than numbers
      tables.set(connId, { hash, number });
      return { number };
    },
    left: (connId) => void tables.delete(connId),
    mayMove: (connId) => isAllowed(tables.get(connId)?.hash ?? null),
    isAllowed,
    hashOf: (connId) => tables.get(connId)?.hash,
    set(hash) {
      allowed = hash;
    },
    screens: () => [...tables].map(([id, { hash, number }]) => ({ id, number, mayMove: isAllowed(hash) })),
    part: () => ({ table: allowed }),
  };
}
