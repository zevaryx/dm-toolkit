/** The campaign as rows, who may see and move a token, and the only code that moves one. */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CONDITIONS, SCALES, TOKEN_SIZES } from '../shared/protocol.ts';
import type {
  Condition, Edition, ErrorCode, Grid, MoveInput, Point, Result, Role, Scale, Square, TokenKind, TokenSize,
} from '../shared/protocol.ts';
import { emptySet, footprint, hasSquare, sizeInSquares } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import type { Db } from './db.ts';
import type { PreparedPicture } from './images.ts';
import { bytes, flag, int, num, oneOf, text, Unreadable } from './rows.ts';
import type { Row } from './rows.ts';

export interface Actor { kind: 'screen'; role: Role; connId: string; clientId: string }
export interface MoveRequest { actor: Actor; input: MoveInput; tokenId: string; to: Square }

/** Thrown inside a transaction, so nothing is half done. */
export class Refused extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface MapPlay {
  gridId: string; tilePx: number; grid: Grid; drawLines: boolean;
  revealed: SquareSet; centre: Point; scale: Scale;
}
export interface MapRow { id: string; name: string; picture: PreparedPicture; play: null | MapPlay }
export interface TokenRow {
  id: string; kind: TokenKind; name: string; label: string; art: string; size: TokenSize;
  conditions: Condition[]; shown: boolean; at: Square;
}
export interface CampaignRow {
  id: string; edition: Edition; playersMayMove: boolean; tableMapId: string; tableLocked: boolean;
}
export interface CampaignState {
  campaign: CampaignRow; maps: MapRow[]; players: { id: string; name: string }[];
  /** By map id. Only the maps that were asked for, and the one at the table. */
  tokens: Map<string, TokenRow[]>;
}

export const newId = (): string => randomBytes(16).toString('base64url');

// ---- Reading

export function readCampaign(sql: DatabaseSync): CampaignRow {
  const row = sql.prepare('SELECT * FROM campaign').get();
  if (!row) throw new Unreadable(new Error('there is no campaign'));
  return {
    id: text(row, 'id'), edition: oneOf(['2014', '2024'], row.edition, 'edition'),
    playersMayMove: flag(row, 'players_move'), tableMapId: text(row, 'table_map_id'),
    tableLocked: flag(row, 'table_locked'),
  };
}

function toPlay(row: Row): MapPlay | null {
  if (row.grid_id === null) return null;
  const cols = int(row, 'cols');
  const rows = int(row, 'rows');
  const revealed = bytes(row, 'revealed');
  if (revealed.length !== emptySet(cols, rows).length) throw new Unreadable(new Error('wrong area size'));
  return {
    gridId: text(row, 'grid_id'), tilePx: int(row, 'tile_px'),
    grid: {
      x0: num(row, 'x0'), y0: num(row, 'y0'), cellW: num(row, 'cell_w'), cellH: num(row, 'cell_h'),
      cols, rows,
    },
    drawLines: flag(row, 'draw_lines'), revealed,
    centre: { x: num(row, 'centre_x'), y: num(row, 'centre_y') },
    scale: oneOf(SCALES, row.scale, 'scale'),
  };
}

function toMap(row: Row): MapRow {
  return {
    id: text(row, 'id'), name: text(row, 'name'),
    picture: {
      pictureId: text(row, 'picture_id'), widthPx: int(row, 'width_px'), heightPx: int(row, 'height_px'),
    },
    play: toPlay(row),
  };
}

function toConditions(value: string): Condition[] {
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch (error) {
    throw new Unreadable(error);
  }
  if (!Array.isArray(list)) throw new Unreadable(new Error('conditions are not a list'));
  return list.map((v: unknown) => oneOf(CONDITIONS, v, 'conditions'));
}

function toToken(row: Row): TokenRow {
  return {
    id: text(row, 'id'), kind: oneOf(['player', 'monster'], row.kind, 'kind'),
    name: text(row, 'name'), label: text(row, 'label'), art: text(row, 'art'),
    size: oneOf(TOKEN_SIZES, row.size, 'size'),
    conditions: toConditions(text(row, 'conditions')), shown: flag(row, 'shown'),
    at: { col: int(row, 'col'), row: int(row, 'row') },
  };
}

export function readMaps(sql: DatabaseSync): MapRow[] {
  return sql.prepare('SELECT * FROM map ORDER BY created_at, rowid').all().map(toMap);
}

export function readMap(sql: DatabaseSync, id: string): MapRow | null {
  const row = sql.prepare('SELECT * FROM map WHERE id = ?').get(id);
  return row ? toMap(row) : null;
}

const TOKEN_SQL =
  'SELECT token.*, placement.col, placement.row FROM placement JOIN token ON token.id = placement.token_id';

export function readTokens(sql: DatabaseSync, mapId: string): TokenRow[] {
  return sql.prepare(`${TOKEN_SQL} WHERE placement.map_id = ? ORDER BY token.rowid`).all(mapId).map(toToken);
}

/** Null too if the token exists but is not on this map. */
export function readToken(sql: DatabaseSync, mapId: string, id: string): TokenRow | null {
  const row = sql.prepare(`${TOKEN_SQL} WHERE placement.map_id = ? AND token.id = ?`).get(mapId, id);
  return row ? toToken(row) : null;
}

export function readPlayers(sql: DatabaseSync): { id: string; name: string }[] {
  return sql.prepare("SELECT id, name FROM token WHERE kind = 'player' ORDER BY rowid").all()
    .map((row) => ({ id: text(row, 'id'), name: text(row, 'name') }));
}

export function readState(sql: DatabaseSync, openMapIds: Iterable<string>): CampaignState {
  const campaign = readCampaign(sql);
  const wanted = new Set([campaign.tableMapId, ...openMapIds]);
  return {
    campaign, maps: readMaps(sql), players: readPlayers(sql),
    tokens: new Map([...wanted].map((id) => [id, readTokens(sql, id)])),
  };
}

// ---- Rules

export function fitsOnMap({ cols, rows }: Grid, at: Square, size: TokenSize): boolean {
  const side = sizeInSquares(size);
  return Number.isInteger(at.col) && Number.isInteger(at.row) &&
    at.col >= 0 && at.row >= 0 && at.col + side <= cols && at.row + side <= rows;
}

function isRevealed(play: MapPlay, at: Square, size: TokenSize): boolean {
  return fitsOnMap(play.grid, at, size) &&
    footprint(at, size).every((square) => hasSquare(play.revealed, play.grid.cols, square));
}

export function inHiddenArea(token: TokenRow, map: MapRow): boolean {
  return map.play === null || !isRevealed(map.play, token.at, token.size);
}

/** Shown, and no square it covers is hidden. */
export function isVisible(token: TokenRow, map: MapRow): boolean {
  return token.shown && !inHiddenArea(token, map);
}

export function mayMoveToken(
  actor: Actor, token: TokenRow, map: MapRow, playersMayMove: boolean,
): boolean {
  if (actor.role === 'dm') return true;
  return playersMayMove && token.kind === 'player' && isVisible(token, map);
}

/**
 * The only code that moves one token. A table hears `cannot-move` whatever the reason, so that a
 * refusal tells nothing about hidden tokens or squares.
 */
export function applyMove(db: Pick<Db, 'change'>, req: MoveRequest & { mapId: string }): Result {
  const { actor, tokenId, to, mapId } = req;
  const isTable = actor.role !== 'dm';
  try {
    db.change((sql) => {
      const { playersMayMove, tableMapId } = readCampaign(sql);
      if (isTable && !playersMayMove) throw new Refused('moves-off');
      const map = readMap(sql, mapId);
      if (!map || (isTable && mapId !== tableMapId)) throw new Refused('unknown-map');
      if (!map.play) throw new Refused('no-grid');
      const token = readToken(sql, mapId, tokenId);
      if (!token) throw new Refused('unknown-token');
      if (!mayMoveToken(actor, token, map, playersMayMove)) throw new Refused('not-allowed');
      if (!fitsOnMap(map.play.grid, to, token.size)) throw new Refused('off-map');
      if (isTable && !isRevealed(map.play, to, token.size)) throw new Refused('cannot-move');
      if (to.col === token.at.col && to.row === token.at.row) return; // no write, so no disk flush
      sql.prepare('UPDATE placement SET col = ?, row = ? WHERE token_id = ? AND map_id = ?')
        .run(to.col, to.row, tokenId, mapId);
    });
    return { ok: true };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: isTable && error.code !== 'moves-off' ? 'cannot-move' : error.code };
  }
}
