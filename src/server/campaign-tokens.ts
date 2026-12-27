/** Changes to tokens, except moving one. Each runs inside a transaction the caller opened. */
import type { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/parse.ts';
import { CONDITIONS, LIMITS, TOKEN_SIZES } from '../shared/protocol.ts';
import type { Command, Condition, Grid, Square, TokenKind, TokenSize } from '../shared/protocol.ts';
import { footprint, sizeInSquares } from '../shared/squares.ts';
import { STARTER_TOKENS } from '../shared/starters.ts';
import { changeFight } from './campaign-fight.ts';
import { isRoomFor, knownMap, playOf, shiftOnto } from './campaign-maps.ts';
import { newId, readCampaign, readFight, readPlayers, readToken, readTokens, Refused } from './campaign.ts';
import type { TokenRow } from './campaign.ts';
import { removeToken } from './fight.ts';
import { int, oneOf, text } from './rows.ts';

type AddToken = Extract<Command, { name: 'token.add' }>;
type EditToken = Extract<Command, { name: 'token.edit' }>;

/** A DM's token commands act on the map that DM has open, so the token must be there. */
function knownToken(sql: DatabaseSync, mapId: string, tokenId: string): TokenRow {
  const token = readToken(sql, mapId, tokenId);
  if (!token) throw new Refused('unknown-token');
  return token;
}

function checkNames(kind: TokenKind, name: string, label: string): { name: string; label: string } {
  const cleanedName = cleanName(name, kind === 'player' ? LIMITS.name : LIMITS.privateName);
  const cleanedLabel = kind === 'player' ? cleanedName : cleanName(label, LIMITS.name, 0);
  if (cleanedName === null || cleanedLabel === null) throw new Refused('bad-name');
  return { name: cleanedName, label: cleanedLabel };
}

/** Hands out the free places nearest to one square. When none is free, tokens share. */
function placesNear(grid: Grid, near: Square, tokens: readonly TokenRow[]): (size: TokenSize) => Square {
  const key = ({ col, row }: Square): number => row * grid.cols + col;
  const taken = new Set(tokens.flatMap((t) => footprint(t.at, t.size)).map(key));
  return (size) => {
    const side = sizeInSquares(size);
    const wanted = shiftOnto(grid, near, size, 'off-map');
    let best: Square | null = null;
    let bestDistance = Infinity;
    for (let row = 0; row + side <= grid.rows; row += 1) {
      for (let col = 0; col + side <= grid.cols; col += 1) {
        const distance = (col - wanted.col) ** 2 + (row - wanted.row) ** 2;
        if (distance >= bestDistance) continue;
        if (footprint({ col, row }, size).some((square) => taken.has(key(square)))) continue;
        best = { col, row };
        bestDistance = distance;
      }
    }
    const at = best ?? wanted;
    for (const square of footprint(at, size)) taken.add(key(square));
    return at;
  };
}

function place(sql: DatabaseSync, tokenId: string, mapId: string, at: Square): void {
  sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, ?, ?)')
    .run(tokenId, mapId, at.col, at.row);
}

/** The ids of the new tokens. */
export function addTokens(sql: DatabaseSync, cmd: AddToken): string[] {
  const { mapId, kind, art, size, count } = cmd;
  const { grid } = playOf(knownMap(sql, mapId));
  if (!STARTER_TOKENS.some((t) => t.id === art)) throw new Refused('not-allowed');
  if (kind === 'player' && count !== 1) throw new Refused('limit');
  const tokens = readTokens(sql, mapId);
  if (tokens.length + count > LIMITS.tokensOnMap) throw new Refused('limit');
  // Players are on no map or many, so the limit of one map would not hold them.
  if (kind === 'player' && readPlayers(sql).length >= LIMITS.tokensOnMap) throw new Refused('limit');

  const campaignId = readCampaign(sql).id;
  const nextPlace = placesNear(grid, cmd.near, tokens);
  const insert = sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown, hp_max, hp_now)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return Array.from({ length: count }, (_, i) => {
    const number = count > 1 ? ` ${i + 1}` : '';
    const names = checkNames(kind, cmd.text.trim() + number,
      cmd.label.trim() === '' ? '' : cmd.label.trim() + number);
    const id = newId();
    insert.run(id, campaignId, kind, names.name, names.label, art, size, Number(kind === 'player'),
      cmd.hp, cmd.hp);
    place(sql, id, mapId, nextPlace(size));
    return id;
  });
}

/**
 * With a new name nobody at the table knows a player yet, unless they are in sight now.
 * A larger size moves the token inwards at the edge of every map it stands on.
 */
export function editToken(sql: DatabaseSync, mapId: string, cmd: EditToken): void {
  const token = knownToken(sql, mapId, cmd.tokenId);
  const names = checkNames(token.kind, cmd.text, cmd.label);
  sql.prepare('UPDATE token SET name = ?, label = ?, size = ?, known = ? WHERE id = ?')
    .run(names.name, names.label, cmd.size, Number(token.known && names.name === token.name), token.id);
  if (cmd.size === token.size) return;
  const move = sql.prepare('UPDATE placement SET col = ?, row = ? WHERE token_id = ? AND map_id = ?');
  for (const row of sql.prepare('SELECT * FROM placement WHERE token_id = ?').all(token.id)) {
    const on = text(row, 'map_id');
    const at = { col: int(row, 'col'), row: int(row, 'row') };
    const { grid } = playOf(knownMap(sql, on));
    const inside = shiftOnto(grid, at, cmd.size, 'off-map');
    move.run(inside.col, inside.row, token.id, on);
  }
}

export function showToken(sql: DatabaseSync, mapId: string, tokenId: string, shown: boolean): void {
  knownToken(sql, mapId, tokenId);
  sql.prepare('UPDATE token SET shown = ? WHERE id = ?').run(Number(shown), tokenId);
}

/** Changes one condition, so that two devices ticking different ones at once both count. */
export function setCondition(
  sql: DatabaseSync, mapId: string, tokenId: string, condition: Condition, on: boolean,
): void {
  const { conditions } = knownToken(sql, mapId, tokenId);
  if (conditions.includes(condition) === on) return;
  const next = CONDITIONS.filter((c) => (c === condition ? on : conditions.includes(c)));
  sql.prepare('UPDATE token SET conditions = ? WHERE id = ?').run(JSON.stringify(next), tokenId);
}

/** Puts every player who is not on this map near one square, except those too big for the map. */
export function placePlayers(sql: DatabaseSync, mapId: string, near: Square): void {
  const { grid } = playOf(knownMap(sql, mapId));
  const tokens = readTokens(sql, mapId);
  const missing = sql.prepare(`SELECT id, size FROM token WHERE kind = 'player'
    AND id NOT IN (SELECT token_id FROM placement WHERE map_id = ?) ORDER BY rowid`).all(mapId)
    .map((row) => ({ id: text(row, 'id'), size: oneOf(TOKEN_SIZES, row.size, 'size') }));
  const fitting = missing.filter(({ size }) => isRoomFor(grid, size));
  if (missing.length > 0 && fitting.length === 0) throw new Refused('off-map');
  if (tokens.length + fitting.length > LIMITS.tokensOnMap) throw new Refused('limit');
  const nextPlace = placesNear(grid, near, tokens);
  for (const { id, size } of fitting) place(sql, id, mapId, nextPlace(size));
}

export function takeOff(sql: DatabaseSync, mapId: string, tokenId: string): void {
  if (knownToken(sql, mapId, tokenId).kind !== 'player') throw new Refused('not-allowed');
  sql.prepare('DELETE FROM placement WHERE token_id = ? AND map_id = ?').run(tokenId, mapId);
}

export function deleteToken(sql: DatabaseSync, mapId: string, tokenId: string): void {
  knownToken(sql, mapId, tokenId);
  if (readFight(sql)) changeFight(sql, (fight) => removeToken(fight, tokenId));
  sql.prepare('DELETE FROM token WHERE id = ?').run(tokenId);
}
