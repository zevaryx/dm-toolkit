/** The campaign as rows, who may see and move a token, and the only code that moves one. */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CONDITIONS, SCALES, TOKEN_SIZES } from '../shared/protocol.ts';
import type {
  Condition, Edition, ErrorCode, Grid, Hp, MoveInput, Point, Result, Role, RulesRef, Scale, Square, TokenKind,
  TokenSize,
} from '../shared/protocol.ts';
import { emptySet, footprint, hasSquare, sizeInSquares } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import type { Db } from './db.ts';
import type { Entry, Fight } from './fight.ts';
import type { PreparedPicture } from './images.ts';
import type { Character } from './phones.ts';
import { bytes, flag, int, num, oneOf, text, textOrNull, Unreadable } from './rows.ts';
import type { Row } from './rows.ts';

export interface Actor {
  kind: 'screen'; role: Role; connId: string; clientId: string;
  /** The sign-in of a DM. */
  deviceId?: string | null;
}
export interface MoveRequest {
  actor: Actor; input: MoveInput; tokenId: string; to: Square;
  /** For a phone: where it saw its token. */
  from?: Square;
}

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
export interface MapRow {
  id: string; name: string; picture: PreparedPicture; play: null | MapPlay;
  /** The version of its note, or null without one. */
  note: string | null;
}
/** A token, wherever it stands. */
export interface TokenInfo {
  id: string; kind: TokenKind; name: string; label: string; art: string; size: TokenSize;
  conditions: Condition[]; shown: boolean;
  hp: Hp | null; modifier: number;
  /** A player whom players could see at the table under this name. */
  known: boolean;
  /** The version of its note, or null without one. */
  note: string | null;
  /** Of a monster. */
  rules: RulesRef | null;
  /** The picture of a player, which `art` stands in for while it is missing. */
  portraitId: string | null;
}
export interface PlayerRow extends Character { portraitId: string | null }
/** Who is on a map, for the DM's lists. */
export interface OnMap { players: string[]; monsters: number; monstersShown: number }
export interface TokenRow extends TokenInfo { at: Square }
export interface FightToken extends TokenInfo { onFightMap: boolean }
export interface CampaignRow {
  id: string; edition: Edition; playersMayMove: boolean; tableMapId: string; tableLocked: boolean;
  showBloodied: boolean;
}
export interface CampaignState {
  campaign: CampaignRow; maps: MapRow[]; players: PlayerRow[];
  /** By map id. Only the maps that were asked for, and the one at the table. */
  tokens: Map<string, TokenRow[]>;
  /** By map id. A map without tokens is not in it. */
  onMaps: Map<string, OnMap>;
  fight: Fight | null;
  /** The tokens in the fight, by id. */
  fightTokens: Map<string, FightToken>;
}

/** Saves a change and reads the campaign again. */
export interface CampaignStore {
  /** `covered`: a handout is about to hide the map from phones, so nobody is seen on one. */
  change<T>(work: (sql: DatabaseSync) => T, how?: { covered: boolean }): T;
}
/** What new tokens get besides their own row, in the same transaction. */
export interface AddPart {
  /** Throws Refused. */
  write(sql: DatabaseSync, tokenIds: readonly string[]): void;
  /** Called once it is saved. */
  saved(): void;
}

export const newId = (): string => randomBytes(16).toString('base64url');

// ---- Reading

export function readCampaign(sql: DatabaseSync): CampaignRow {
  const row = sql.prepare('SELECT * FROM campaign').get();
  if (!row) throw new Unreadable(new Error('there is no campaign'));
  return {
    id: text(row, 'id'), edition: oneOf(['2014', '2024'], row.edition, 'edition'),
    playersMayMove: flag(row, 'players_move'), tableMapId: text(row, 'table_map_id'),
    tableLocked: flag(row, 'table_locked'), showBloodied: flag(row, 'show_bloodied'),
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
    play: toPlay(row), note: textOrNull(row, 'note'),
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

function toHp(row: Row): Hp | null {
  return row.hp_max === null ? null : { now: int(row, 'hp_now'), max: int(row, 'hp_max'), temp: int(row, 'hp_temp') };
}

function toRules(row: Row): RulesRef | null {
  if (row.rules_id === null) return null;
  return { edition: oneOf(['2014', '2024'], row.rules_edition, 'rules_edition'), id: text(row, 'rules_id') };
}

function toInfo(row: Row): TokenInfo {
  return {
    id: text(row, 'id'), kind: oneOf(['player', 'monster'], row.kind, 'kind'),
    name: text(row, 'name'), label: text(row, 'label'), art: text(row, 'art'),
    size: oneOf(TOKEN_SIZES, row.size, 'size'),
    conditions: toConditions(text(row, 'conditions')), shown: flag(row, 'shown'),
    hp: toHp(row), modifier: int(row, 'modifier'), known: flag(row, 'known'), note: textOrNull(row, 'note'),
    rules: toRules(row), portraitId: textOrNull(row, 'portrait_id'),
  };
}
const toToken = (row: Row): TokenRow => ({ ...toInfo(row), at: { col: int(row, 'col'), row: int(row, 'row') } });

// Only the version of a note: this is read after every command.
const MAP_SQL = 'SELECT map.*, (SELECT version FROM note WHERE note.map_id = map.id) AS note FROM map';
const TOKEN_COLUMNS = 'token.*, (SELECT version FROM note WHERE note.token_id = token.id) AS note';

export function readMaps(sql: DatabaseSync): MapRow[] {
  return sql.prepare(`${MAP_SQL} ORDER BY created_at, rowid`).all().map(toMap);
}

export function readMap(sql: DatabaseSync, id: string): MapRow | null {
  const row = sql.prepare(`${MAP_SQL} WHERE id = ?`).get(id);
  return row ? toMap(row) : null;
}

const TOKEN_SQL = `SELECT ${TOKEN_COLUMNS}, placement.col, placement.row
  FROM placement JOIN token ON token.id = placement.token_id`;

export function readTokens(sql: DatabaseSync, mapId: string): TokenRow[] {
  return sql.prepare(`${TOKEN_SQL} WHERE placement.map_id = ? ORDER BY token.rowid`).all(mapId).map(toToken);
}

/** Null too if the token exists but is not on this map. */
export function readToken(sql: DatabaseSync, mapId: string, id: string): TokenRow | null {
  const row = sql.prepare(`${TOKEN_SQL} WHERE placement.map_id = ? AND token.id = ?`).get(mapId, id);
  return row ? toToken(row) : null;
}

/** On whatever map it is, or on none. */
export function readTokenInfo(sql: DatabaseSync, id: string): TokenInfo | null {
  const row = sql.prepare(`SELECT ${TOKEN_COLUMNS} FROM token WHERE id = ?`).get(id);
  return row ? toInfo(row) : null;
}

export const RANKS = { player: 0, monster: 1, line: 2 } as const;

function toEntry(row: Row): Entry {
  const tokenId = textOrNull(row, 'token_id');
  const kind = tokenId === null ? 'line' : oneOf(['player', 'monster'] as const, row.kind, 'kind');
  return {
    id: text(row, 'id'), tokenId, name: textOrNull(row, 'name'),
    score: row.score === null ? null : int(row, 'score'), out: flag(row, 'out'),
    rank: RANKS[kind], tab: tokenId === null ? 0 : int(row, 'tab'),
  };
}

export function readFight(sql: DatabaseSync): Fight | null {
  const row = sql.prepare('SELECT * FROM fight').get();
  if (!row) return null;
  return {
    id: text(row, 'id'), mapId: text(row, 'map_id'), round: int(row, 'round'),
    turnId: textOrNull(row, 'turn_id'), shownId: textOrNull(row, 'shown_id'),
    entries: sql.prepare(`SELECT fight_entry.*, token.kind, token.rowid AS tab
      FROM fight_entry LEFT JOIN token ON token.id = fight_entry.token_id ORDER BY place`).all().map(toEntry),
  };
}

function readFightTokens(sql: DatabaseSync, mapId: string): Map<string, FightToken> {
  const rows = sql.prepare(`SELECT ${TOKEN_COLUMNS}, EXISTS (
      SELECT 1 FROM placement WHERE placement.token_id = token.id AND placement.map_id = ?) AS on_map
    FROM fight_entry JOIN token ON token.id = fight_entry.token_id`).all(mapId);
  return new Map(rows.map((row) => [text(row, 'id'), { ...toInfo(row), onFightMap: flag(row, 'on_map') }]));
}

export function readPlayers(sql: DatabaseSync): PlayerRow[] {
  return sql.prepare("SELECT id, name, art, shown, known, portrait_id FROM token WHERE kind = 'player' ORDER BY rowid").all()
    .map((row) => ({
      id: text(row, 'id'), name: text(row, 'name'), art: text(row, 'art'),
      shown: flag(row, 'shown'), known: flag(row, 'known'), portraitId: textOrNull(row, 'portrait_id'),
    }));
}

/** Counted by the database, since the tokens of most maps are not read. */
function readOnMaps(sql: DatabaseSync): Map<string, OnMap> {
  const onMaps = new Map<string, OnMap>();
  for (const row of sql.prepare(`SELECT map_id, count(*) AS monsters, sum(shown) AS shown
      FROM placement JOIN token ON token.id = placement.token_id WHERE kind = 'monster' GROUP BY map_id`).all()) {
    onMaps.set(text(row, 'map_id'), { players: [], monsters: int(row, 'monsters'), monstersShown: int(row, 'shown') });
  }
  for (const row of sql.prepare(`SELECT map_id, name FROM placement JOIN token ON token.id = placement.token_id
      WHERE kind = 'player' ORDER BY token.rowid`).all()) {
    const mapId = text(row, 'map_id');
    const here = onMaps.get(mapId) ?? { players: [], monsters: 0, monstersShown: 0 };
    here.players.push(text(row, 'name'));
    onMaps.set(mapId, here);
  }
  return onMaps;
}

export function readState(sql: DatabaseSync, openMapIds: Iterable<string>): CampaignState {
  const campaign = readCampaign(sql);
  const wanted = new Set([campaign.tableMapId, ...openMapIds]);
  const fight = readFight(sql);
  return {
    campaign, maps: readMaps(sql), players: readPlayers(sql),
    tokens: new Map([...wanted].map((id) => [id, readTokens(sql, id)])),
    onMaps: readOnMaps(sql),
    fight, fightTokens: fight ? readFightTokens(sql, fight.mapId) : new Map(),
  };
}

export function tableMapOf(state: CampaignState): MapRow {
  const map = state.maps.find((m) => m.id === state.campaign.tableMapId);
  if (!map) throw new Error('The map at the table is missing.');
  return map;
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
 * The only code that moves one token. A table or a phone hears `cannot-move` whatever the reason, so
 * that a refusal tells nothing about hidden tokens or squares. A phone hears `stale` too, but only
 * about a token that it sees: someone else has moved it.
 */
export function applyMove(db: Pick<Db, 'change'>, req: MoveRequest & { mapId: string }): Result {
  const { actor, tokenId, to, from, mapId } = req;
  const isDm = actor.role === 'dm';
  let wasMoved = false;
  try {
    db.change((sql) => {
      const { playersMayMove, tableMapId } = readCampaign(sql);
      if (!isDm && !playersMayMove) throw new Refused('moves-off');
      const map = readMap(sql, mapId);
      if (!map || (!isDm && mapId !== tableMapId)) throw new Refused('unknown-map');
      if (!map.play) throw new Refused('no-grid');
      const token = readToken(sql, mapId, tokenId);
      if (!token) throw new Refused('unknown-token');
      if (!mayMoveToken(actor, token, map, playersMayMove)) throw new Refused('not-allowed');
      if (actor.role === 'player' && (from?.col !== token.at.col || from.row !== token.at.row)) {
        wasMoved = true;
        throw new Refused('stale');
      }
      if (!fitsOnMap(map.play.grid, to, token.size)) throw new Refused('off-map');
      if (!isDm && !isRevealed(map.play, to, token.size)) throw new Refused('cannot-move');
      if (to.col === token.at.col && to.row === token.at.row) return; // no write, so no disk flush
      sql.prepare('UPDATE placement SET col = ?, row = ? WHERE token_id = ? AND map_id = ?')
        .run(to.col, to.row, tokenId, mapId);
    });
    return { ok: true };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: isDm || wasMoved || error.code === 'moves-off' ? error.code : 'cannot-move' };
  }
}
