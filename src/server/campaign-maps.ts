/** Changes to maps, areas and the table view. Each runs inside a transaction the caller opened. */
import type { DatabaseSync } from 'node:sqlite';
import { pictureToSquare, squareToPicture } from '../shared/grid.ts';
import { cleanName } from '../shared/parse.ts';
import { LIMITS } from '../shared/protocol.ts';
import type { Edition, Grid, Point, Scale, Square, TokenSize } from '../shared/protocol.ts';
import { countSquares, emptySet, putSquare, sizeInSquares } from '../shared/squares.ts';
import type { SquareSet } from '../shared/squares.ts';
import { snapCentre } from '../shared/table-view.ts';
import { endFightOn } from './campaign-fight.ts';
import { newId, readCampaign, readMap, readTokens, Refused } from './campaign.ts';
import type { CampaignRow, MapPlay, MapRow } from './campaign.ts';
import type { PreparedPicture } from './images.ts';

/** A grid whose tiles are already on the disk. */
export interface CutGrid { gridId: string; tilePx: number; grid: Grid; drawLines: boolean }
export type AreaAction = 'reveal' | 'hide';

export function knownMap(sql: DatabaseSync, id: string): MapRow {
  const map = readMap(sql, id);
  if (!map) throw new Refused('unknown-map');
  return map;
}

export function playOf(map: MapRow): MapPlay {
  if (!map.play) throw new Refused('no-grid');
  return map.play;
}

export function unlocked(sql: DatabaseSync): CampaignRow {
  const campaign = readCampaign(sql);
  if (campaign.tableLocked) throw new Refused('table-locked');
  return campaign;
}

function fullSet(cols: number, rows: number): SquareSet {
  const set = emptySet(cols, rows);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) putSquare(set, cols, { col, row }, true);
  }
  return set;
}

// ---- Maps

function saveGrid(sql: DatabaseSync, mapId: string, cut: CutGrid, revealed: SquareSet): void {
  const { x0, y0, cellW, cellH, cols, rows } = cut.grid;
  const centre = snapCentre({ x: cols / 2, y: rows / 2 }, cols, rows);
  sql.prepare(`UPDATE map SET grid_id = ?, tile_px = ?, x0 = ?, y0 = ?, cell_w = ?, cell_h = ?,
    cols = ?, rows = ?, revealed = ?, centre_x = ?, centre_y = ?, draw_lines = ?, scale = 1 WHERE id = ?`)
    .run(cut.gridId, cut.tilePx, x0, y0, cellW, cellH, cols, rows, revealed, centre.x, centre.y,
      Number(cut.drawLines), mapId);
}

function insertMap(
  sql: DatabaseSync, campaignId: string, name: string, picture: PreparedPicture,
): string {
  const id = newId();
  sql.prepare(`INSERT INTO map (id, campaign_id, created_at, name, picture_id, width_px, height_px)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, campaignId, new Date().toISOString(), name, picture.pictureId, picture.widthPx, picture.heightPx);
  return id;
}

/** Refuses when there is no room for one more map. */
export function roomForMap(sql: DatabaseSync): void {
  const row = sql.prepare('SELECT count(*) AS n FROM map').get();
  if (Number(row?.n) >= LIMITS.maps) throw new Refused('limit');
}

export function addMap(
  sql: DatabaseSync, name: string, picture: PreparedPicture, cut: CutGrid | null,
): string {
  const clean = cleanName(name, LIMITS.mapName);
  if (clean === null) throw new Refused('bad-name');
  roomForMap(sql);
  const id = insertMap(sql, readCampaign(sql).id, clean, picture);
  if (cut) saveGrid(sql, id, cut, emptySet(cut.grid.cols, cut.grid.rows));
  return id;
}

export interface FirstCampaign {
  mapName: string; picture: PreparedPicture; cut: CutGrid;
  /** Where the token of phase 1 stood. Null on a new install. */
  token: { at: Square; art: string } | null;
}

/** The campaign of a first start: the sample map, fully revealed, at the table. */
export function createCampaign(sql: DatabaseSync, first: FirstCampaign): void {
  const { cut, token } = first;
  const id = newId();
  sql.prepare('INSERT INTO campaign (id, created_at) VALUES (?, ?)').run(id, new Date().toISOString());
  const mapId = insertMap(sql, id, first.mapName, first.picture);
  saveGrid(sql, mapId, cut, fullSet(cut.grid.cols, cut.grid.rows));
  sql.prepare('UPDATE campaign SET table_map_id = ?').run(mapId);
  if (!token) return;
  const tokenId = newId();
  sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown)
    VALUES (?, ?, 'player', 'Token', 'Token', ?, 'medium', 1)`).run(tokenId, id, token.art);
  sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, ?, ?)')
    .run(tokenId, mapId, token.at.col, token.at.row);
}

export function renameMap(sql: DatabaseSync, mapId: string, text: string): void {
  const name = cleanName(text, LIMITS.mapName);
  if (name === null) throw new Refused('bad-name');
  knownMap(sql, mapId);
  sql.prepare('UPDATE map SET name = ? WHERE id = ?').run(name, mapId);
}

export function deleteMap(sql: DatabaseSync, mapId: string): void {
  knownMap(sql, mapId);
  if (readCampaign(sql).tableMapId === mapId) throw new Refused('at-table');
  endFightOn(sql, mapId);
  sql.prepare(`DELETE FROM token WHERE kind = 'monster'
    AND id IN (SELECT token_id FROM placement WHERE map_id = ?)`).run(mapId);
  sql.prepare('DELETE FROM map WHERE id = ?').run(mapId);
}

/** The map, if its grid may be changed now. */
export function mapForGrid(sql: DatabaseSync, mapId: string): MapRow {
  const map = knownMap(sql, mapId);
  const { tableLocked, tableMapId } = readCampaign(sql);
  if (tableLocked && tableMapId === mapId) throw new Refused('table-locked');
  return map;
}

export function isSameGrid(a: Grid, b: Grid): boolean {
  return a.x0 === b.x0 && a.y0 === b.y0 && a.cellW === b.cellW && a.cellH === b.cellH &&
    a.cols === b.cols && a.rows === b.rows;
}

export function setGridLines(sql: DatabaseSync, mapId: string, drawLines: boolean): void {
  mapForGrid(sql, mapId);
  sql.prepare('UPDATE map SET draw_lines = ? WHERE id = ?').run(Number(drawLines), mapId);
}

/** The square on the new grid nearest to where the token stood on the picture. */
function carryOver(at: Square, size: TokenSize, from: Grid, to: Grid): Square {
  const side = sizeInSquares(size);
  const middle = pictureToSquare(to,
    squareToPicture(from, { x: at.col + side / 2, y: at.row + side / 2 }));
  return shiftOnto(to, {
    col: Math.round(middle.x - side / 2), row: Math.round(middle.y - side / 2),
  }, size, 'bad-grid');
}

/** False if a token of this size is bigger than the whole map. */
export function isRoomFor({ cols, rows }: Grid, size: TokenSize): boolean {
  return sizeInSquares(size) <= Math.min(cols, rows);
}

/** The nearest place where the token is wholly on the map. */
export function shiftOnto(
  grid: Grid, at: Square, size: TokenSize, ifTooLarge: 'bad-grid' | 'off-map',
): Square {
  if (!isRoomFor(grid, size)) throw new Refused(ifTooLarge);
  const side = sizeInSquares(size);
  return {
    col: Math.min(Math.max(at.col, 0), grid.cols - side),
    row: Math.min(Math.max(at.row, 0), grid.rows - side),
  };
}

/** `before` is the grid id the map had when the tiles were ordered. */
export function changeGrid(
  sql: DatabaseSync, mapId: string, before: string | null, cut: CutGrid,
): void {
  const map = mapForGrid(sql, mapId);
  if ((map.play?.gridId ?? null) !== before) throw new Refused('stale');
  if (map.play) {
    const put = sql.prepare('UPDATE placement SET col = ?, row = ? WHERE token_id = ? AND map_id = ?');
    for (const token of readTokens(sql, mapId)) {
      const { col, row } = carryOver(token.at, token.size, map.play.grid, cut.grid);
      put.run(col, row, token.id, mapId);
    }
  }
  saveGrid(sql, mapId, cut, emptySet(cut.grid.cols, cut.grid.rows));
}

// ---- Areas

function saveAreas(sql: DatabaseSync, mapId: string, revealed: SquareSet): void {
  sql.prepare('UPDATE map SET revealed = ? WHERE id = ?').run(revealed, mapId);
}

function playWithGrid(sql: DatabaseSync, mapId: string, gridId: string): MapPlay {
  const play = playOf(knownMap(sql, mapId));
  if (play.gridId !== gridId) throw new Refused('stale');
  return play;
}

/** The squares that really changed, or null if there were none. */
export function setAreas(
  sql: DatabaseSync, mapId: string, gridId: string, action: AreaAction, chosen: SquareSet,
): SquareSet | null {
  const { revealed } = playWithGrid(sql, mapId, gridId);
  if (chosen.length !== revealed.length) throw new Refused('stale');
  const flips = revealed.map((byte, i) => (chosen[i] ?? 0) & (action === 'reveal' ? ~byte : byte));
  if (countSquares(flips) === 0) return null;
  saveAreas(sql, mapId, revealed.map((byte, i) => byte ^ (flips[i] ?? 0)));
  return flips;
}

export function undoAreas(sql: DatabaseSync, mapId: string, gridId: string, flips: SquareSet): void {
  const { revealed } = playWithGrid(sql, mapId, gridId);
  saveAreas(sql, mapId, revealed.map((byte, i) => byte ^ (flips[i] ?? 0)));
}

// ---- Table view and campaign

/** The table's map, if the view may change and the sender still means that map. */
function tableMap(sql: DatabaseSync, mapId: string): { id: string; play: MapPlay } {
  if (unlocked(sql).tableMapId !== mapId) throw new Refused('stale');
  return { id: mapId, play: playOf(knownMap(sql, mapId)) };
}

export function showMap(sql: DatabaseSync, mapId: string): void {
  const { tableMapId } = unlocked(sql);
  playOf(knownMap(sql, mapId));
  if (tableMapId !== mapId) sql.prepare('UPDATE campaign SET table_map_id = ?').run(mapId);
}

export function centreTable(sql: DatabaseSync, mapId: string, target: Point): void {
  const { id, play } = tableMap(sql, mapId);
  const { x, y } = snapCentre(target, play.grid.cols, play.grid.rows);
  if (x === play.centre.x && y === play.centre.y) return;
  sql.prepare('UPDATE map SET centre_x = ?, centre_y = ? WHERE id = ?').run(x, y, id);
}

export function scaleTable(sql: DatabaseSync, mapId: string, scale: Scale): void {
  const { id } = tableMap(sql, mapId);
  sql.prepare('UPDATE map SET scale = ? WHERE id = ?').run(scale, id);
}

export function lockTable(sql: DatabaseSync, locked: boolean): void {
  sql.prepare('UPDATE campaign SET table_locked = ?').run(Number(locked));
}

export function setEdition(sql: DatabaseSync, edition: Edition): void {
  sql.prepare('UPDATE campaign SET edition = ?').run(edition);
}

export function setPlayersMove(sql: DatabaseSync, allowed: boolean): void {
  sql.prepare('UPDATE campaign SET players_move = ?').run(Number(allowed));
}

export function setShowBloodied(sql: DatabaseSync, shown: boolean): void {
  sql.prepare('UPDATE campaign SET show_bloodied = ?').run(Number(shown));
}
