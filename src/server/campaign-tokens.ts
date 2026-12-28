/** Changes to tokens, except moving one. Each runs inside a transaction the caller opened. */
import type { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/parse.ts';
import { CONDITIONS, LIMITS, TOKEN_SIZES } from '../shared/protocol.ts';
import type { Command, Condition, Grid, Square, TokenKind, TokenSize } from '../shared/protocol.ts';
import { footprint, hasSquare, sizeInSquares } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import { STARTER_TOKENS } from '../shared/starters.ts';
import { changeFight } from './campaign-fight.ts';
import { isRoomFor, knownMap, playOf, shiftOnto } from './campaign-maps.ts';
import {
  inHiddenArea, isVisible, newId, readCampaign, readFight, readPlayers, readToken, readTokens, Refused,
} from './campaign.ts';
import type { CampaignState, TokenRow } from './campaign.ts';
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

/**
 * Hands out the free places nearest to one square. When none is free, tokens share. With `revealed`, a
 * place where players see all of the token comes before any other.
 */
function placesNear(
  grid: Grid, near: Square, tokens: readonly TokenRow[], revealed: SquareSet | null = null,
): (size: TokenSize) => Square {
  const key = ({ col, row }: Square): number => row * grid.cols + col;
  const taken = new Set(tokens.flatMap((t) => footprint(t.at, t.size)).map(key));
  return (size) => {
    const side = sizeInSquares(size);
    const wanted = shiftOnto(grid, near, size, 'off-map');
    let best: Square | null = null;
    let bestDistance = Infinity;
    let bestInSight: Square | null = null;
    let sightDistance = Infinity;
    const inSight = (square: Square): boolean => revealed !== null && hasSquare(revealed, grid.cols, square);
    for (let row = 0; row + side <= grid.rows; row += 1) {
      for (let col = 0; col + side <= grid.cols; col += 1) {
        const distance = (col - wanted.col) ** 2 + (row - wanted.row) ** 2;
        const mayBeInSight = distance < sightDistance && inSight({ col, row });
        if (distance >= bestDistance && !mayBeInSight) continue;
        const squares = footprint({ col, row }, size);
        if (squares.some((square) => taken.has(key(square)))) continue;
        if (distance < bestDistance) {
          best = { col, row };
          bestDistance = distance;
        }
        if (!mayBeInSight || !squares.every(inSight)) continue;
        bestInSight = { col, row };
        sightDistance = distance;
      }
    }
    const at = bestInSight ?? best ?? wanted;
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
  // Players are on no map or many, so the limit of one map would not hold them. An older campaign may have more.
  if (kind === 'player' && readPlayers(sql).length >= LIMITS.players) throw new Refused('limit');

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

/** Ids of players who came along to a map, and of those who could not. `hidden` are among `placed`. */
export interface Brought { placed: string[]; hidden: string[]; tooBig: string[]; noRoom: string[] }

/** The players who go to this map when a scene starts there. `state`: before the start. */
export function whoComesAlong({ campaign, tokens, players }: CampaignState): string[] {
  const here = (tokens.get(campaign.tableMapId) ?? []).filter(({ kind }) => kind === 'player');
  return (here.length > 0 ? here : players).map(({ id }) => id);
}

/**
 * Places these players on the map, but for those who have a place there: as many as fit, those shown to
 * players first, then in the order of the Tokens tab. Beside a player who is there, else in the middle of
 * the map's table view.
 */
export function bringPlayers(
  sql: DatabaseSync, state: Pick<CampaignState, 'players'>, mapId: string, tokenIds: readonly string[],
): Brought {
  const map = knownMap(sql, mapId);
  const { grid, centre, revealed } = playOf(map);
  const there = readTokens(sql, mapId);
  const placedBefore = new Set(there.map(({ id }) => id));
  const coming = state.players.filter(({ id }) => tokenIds.includes(id) && !placedBefore.has(id));
  const result: Brought = { placed: [], hidden: [], tooBig: [], noRoom: [] };
  if (coming.length === 0) return result;
  const others = there.filter(({ kind }) => kind === 'player');
  const beside = others.find((token) => isVisible(token, map)) ?? others[0];
  const nextPlace = placesNear(grid, beside?.at ?? { col: Math.floor(centre.x), row: Math.floor(centre.y) }, there, revealed);
  const readSize = sql.prepare('SELECT size FROM token WHERE id = ?');
  let count = there.length;
  for (const { id } of [...coming.filter((p) => p.shown), ...coming.filter((p) => !p.shown)]) {
    const size = oneOf(TOKEN_SIZES, readSize.get(id)?.size, 'size');
    if (!isRoomFor(grid, size)) {
      result.tooBig.push(id);
    } else if (count >= LIMITS.tokensOnMap) {
      result.noRoom.push(id);
    } else {
      place(sql, id, mapId, nextPlace(size));
      result.placed.push(id);
      count += 1;
    }
  }
  const placed = new Set(result.placed);
  result.hidden = readTokens(sql, mapId).filter((token) => placed.has(token.id) && inHiddenArea(token, map)).map(({ id }) => id);
  return result;
}

/** Takes a player off the map again, unless they were moved since. */
export function takeBack(sql: DatabaseSync, mapId: string, tokenId: string, { col, row }: Square): void {
  sql.prepare('DELETE FROM placement WHERE token_id = ? AND map_id = ? AND col = ? AND row = ?').run(tokenId, mapId, col, row);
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
