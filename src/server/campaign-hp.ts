/** Hit points as rows, and the newest change to each token, which is kept in memory for Undo. */
import type { DatabaseSync } from 'node:sqlite';
import { changeHp } from '../shared/hit-points.ts';
import type { CommandOf, Hp, HpChange } from '../shared/protocol.ts';
import { newId, readTokenInfo, Refused } from './campaign.ts';

export interface HpStep { tokenId: string; before: Hp | null; change: Omit<HpChange, 'id'> }

/** One change per token. */
export interface HpHistory {
  /** Call after the commit. Returns the id of the change. */
  add(steps: readonly HpStep[]): string;
  last(tokenId: string): HpChange | null;
  /** The tokens for which this is still the newest change, with what they had. */
  toUndo(changeId: string): { tokenId: string; before: Hp | null }[];
  drop(tokenIds: readonly string[]): void;
  clear(): void;
}

/** False if the token is gone. */
function saveHp(sql: DatabaseSync, tokenId: string, hp: Hp | null): boolean {
  return sql.prepare('UPDATE token SET hp_max = ?, hp_now = ?, hp_temp = ? WHERE id = ?')
    .run(hp?.max ?? null, hp?.now ?? null, hp?.temp ?? 0, tokenId).changes > 0;
}

/** Leaves out tokens without hit points. If one is not known, nothing changes. */
export function changeTokens(sql: DatabaseSync, { what, amount, targets }: CommandOf<'hp.change'>): HpStep[] {
  const steps: HpStep[] = [];
  for (const { id, half } of targets) {
    const token = readTokenInfo(sql, id);
    if (!token) throw new Refused('unknown-token');
    const after = changeHp(token.hp, what, amount, half);
    if (!after) continue;
    saveHp(sql, id, after.hp);
    steps.push({ tokenId: id, before: token.hp, change: { what, amount, half, fromTemp: after.fromTemp } });
  }
  if (steps.length === 0) throw new Refused('no-hp');
  return steps;
}

/** How many of them are still there and got their hit points back. */
export function putBack(sql: DatabaseSync, tokens: readonly { tokenId: string; before: Hp | null }[]): number {
  const count = tokens.filter(({ tokenId, before }) => saveHp(sql, tokenId, before)).length;
  if (count === 0) throw new Refused('stale');
  return count;
}

export function createHpHistory(): HpHistory {
  const newest = new Map<string, { id: string; step: HpStep }>();
  return {
    add(steps) {
      const id = newId();
      for (const step of steps) newest.set(step.tokenId, { id, step });
      return id;
    },
    last(tokenId) {
      const found = newest.get(tokenId);
      return found ? { id: found.id, ...found.step.change } : null;
    },
    toUndo: (changeId) => [...newest.values()].filter(({ id }) => id === changeId)
      .map(({ step: { tokenId, before } }) => ({ tokenId, before })),
    drop(tokenIds) {
      for (const id of tokenIds) newest.delete(id);
    },
    clear: () => newest.clear(),
  };
}
