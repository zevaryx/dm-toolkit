/**
 * The fight as rows, the rolls, and the turn that players see. What takes `sql` runs inside a
 * transaction the caller opened.
 */
import type { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/parse.ts';
import { INFO_LIMITS } from '../shared/protocol.ts';
import type { CommandOf, FightEntry, FightGroup, FightLine } from '../shared/protocol.ts';
import {
  inHiddenArea, isVisible, newId, RANKS, readCampaign, readFight, readMap, readState, Refused, tableMapOf,
} from './campaign.ts';
import type { CampaignState, FightToken } from './campaign.ts';
import { inOrder, insert } from './fight.ts';
import type { Entry, Fight } from './fight.ts';
import { int, oneOf } from './rows.ts';

// ---- Making a fight

/** Remembers the modifier, and rolls once for the monsters of a group without a number. */
function groupEntries(
  sql: DatabaseSync, mapId: string, { tokenIds, score, modifier }: FightGroup, roll: () => number,
): Entry[] {
  if (modifier !== null) {
    const remember = sql.prepare('UPDATE token SET modifier = ? WHERE id = ?');
    for (const id of tokenIds) remember.run(modifier, id);
  }
  const find = sql.prepare(`SELECT token.kind, token.modifier, token.rowid AS tab FROM token
    JOIN placement ON placement.token_id = token.id WHERE placement.map_id = ? AND token.id = ?`);
  let rolled: number | null = null;
  return tokenIds.map((tokenId) => {
    const row = find.get(mapId, tokenId);
    if (!row) throw new Refused('unknown-token');
    const kind = oneOf(['player', 'monster'] as const, row.kind, 'kind');
    let own = score;
    if (own === null && kind === 'monster') {
      rolled ??= roll();
      own = rolled + int(row, 'modifier');
    }
    return { id: newId(), tokenId, name: null, score: own, out: false, rank: RANKS[kind], tab: int(row, 'tab') };
  });
}

function lineEntry({ text, score }: FightLine): Entry {
  const name = cleanName(text, INFO_LIMITS.line);
  if (name === null) throw new Refused('bad-name');
  return { id: newId(), tokenId: null, name, score, out: false, rank: RANKS.line, tab: 0 };
}

function newEntries(
  sql: DatabaseSync, mapId: string, { groups, lines }: { groups: FightGroup[]; lines: FightLine[] },
  before: number, roll: () => number,
): Entry[] {
  const count = groups.reduce((sum, group) => sum + group.tokenIds.length, lines.length);
  if (count === 0) throw new Refused('not-allowed');
  if (before + count > INFO_LIMITS.entries) throw new Refused('limit');
  return [...groups.flatMap((group) => groupEntries(sql, mapId, group, roll)), ...lines.map(lineEntry)];
}

/** `roll` gives 1 to 20. */
export function makeFight(sql: DatabaseSync, cmd: CommandOf<'fight.make'>, roll: () => number): void {
  if (readFight(sql)) throw new Refused('stale');
  if (!readMap(sql, cmd.mapId)) throw new Refused('unknown-map');
  const entries = inOrder(newEntries(sql, cmd.mapId, cmd, 0, roll));
  const id = newId();
  sql.prepare('INSERT INTO fight (id, campaign_id, map_id) VALUES (?, ?, ?)')
    .run(id, readCampaign(sql).id, cmd.mapId);
  saveEntries(sql, entries);
}

export function addToFight(sql: DatabaseSync, cmd: CommandOf<'fight.add'>, roll: () => number): void {
  changeFight(sql, (fight) => {
    if (fight.id !== cmd.fightId) throw new Refused('stale');
    const inFight = new Set(fight.entries.map((entry) => entry.tokenId));
    if (cmd.groups.some(({ tokenIds }) => tokenIds.some((id) => inFight.has(id)))) throw new Refused('stale');
    return insert(fight, newEntries(sql, fight.mapId, cmd, fight.entries.length, roll));
  });
}

// ---- Changing it

/** Nothing may refer to the entries. */
function saveEntries(sql: DatabaseSync, entries: readonly Entry[]): void {
  sql.exec('DELETE FROM fight_entry');
  const add = sql.prepare('INSERT INTO fight_entry (id, token_id, name, score, out, place) VALUES (?, ?, ?, ?, ?, ?)');
  entries.forEach((e, place) => add.run(e.id, e.tokenId, e.name, e.score, Number(e.out), place));
}

/** `change` gives null to end the fight. Refuses with 'no-fight' if there is none. */
export function changeFight(sql: DatabaseSync, change: (fight: Fight) => Fight | null): void {
  const before = readFight(sql);
  if (!before) throw new Refused('no-fight');
  const after = change(before);
  if (after === before) return;
  if (!after) {
    sql.exec('DELETE FROM fight; DELETE FROM fight_entry');
    return;
  }
  if (after.entries !== before.entries) {
    sql.exec('UPDATE fight SET turn_id = NULL, shown_id = NULL');
    saveEntries(sql, after.entries);
  }
  sql.prepare('UPDATE fight SET round = ?, turn_id = ?, shown_id = ?').run(after.round, after.turnId, after.shownId);
}

/** No fight is fine, since that is what the sender wants. */
export function endFight(sql: DatabaseSync, fightId: string): void {
  if (!readFight(sql)) return;
  changeFight(sql, (fight) => {
    if (fight.id !== fightId) throw new Refused('stale');
    return null;
  });
}

/** For a map that is deleted. */
export function endFightOn(sql: DatabaseSync, mapId: string): void {
  if (readFight(sql)?.mapId === mapId) changeFight(sql, () => null);
}

// ---- What players see of it

export type Unseen = NonNullable<FightEntry['token']>['unseen'];

/** Why players do not see this token at the table now. Null: they do. */
export function whyUnseen(state: CampaignState, token: FightToken): Unseen {
  if (!token.shown) return 'not-shown';
  const map = tableMapOf(state);
  const here = state.tokens.get(map.id)?.find(({ id }) => id === token.id);
  if (here) return inHiddenArea(here, map) ? 'hidden-area' : null;
  return token.onFightMap ? 'other-map' : 'off-map';
}

/** What players may be told of this entry's turn. Null: nothing at all. Has the private id. */
function turnOf(state: CampaignState, entryId: string | null): { tokenId: string } | { name: string } | null {
  const tokenId = state.fight?.entries.find((entry) => entry.id === entryId)?.tokenId;
  const token = state.fightTokens.get(tokenId ?? '');
  if (!token) return null; // a line, or no entry
  if (whyUnseen(state, token) === null) return { tokenId: token.id };
  // Only a name they have seen: a player token may stand for someone who still waits in the dark.
  return token.kind === 'player' && token.shown && token.known ? { name: token.name } : null;
}

/** The turn that the table shows. */
export function tableTurn(state: CampaignState): { tokenId: string } | { name: string } | null {
  return turnOf(state, state.fight?.shownId ?? null);
}

/**
 * Runs after every change, in the same transaction, so that no change can forget it. The mark moves
 * only to a turn that can be shown and otherwise stays, so the table hears nothing of a hidden one.
 * Returns the state with what it saved. `atTable`: a table is connected, so what is visible is seen.
 */
export function keepTableTurn(sql: DatabaseSync, state: CampaignState, atTable: boolean): CampaignState {
  let now = state;
  const again = (): CampaignState => readState(sql, state.tokens.keys());
  if (atTable) {
    const map = tableMapOf(state);
    const seen = (state.tokens.get(map.id) ?? [])
      .filter((token) => token.kind === 'player' && !token.known && isVisible(token, map));
    const save = sql.prepare('UPDATE token SET known = 1 WHERE id = ?');
    for (const { id } of seen) save.run(id);
    if (seen.length > 0) now = again();
  }
  const { fight } = now;
  if (!fight || fight.turnId === fight.shownId || turnOf(now, fight.turnId) === null) return now;
  sql.prepare('UPDATE fight SET shown_id = turn_id').run();
  return again();
}
