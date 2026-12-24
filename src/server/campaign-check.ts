/** Checks a whole database before a restore puts it in place of the live one. */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isGoodGrid } from '../shared/grid.ts';
import { cleanName } from '../shared/parse.ts';
import { LIMITS } from '../shared/protocol.ts';
import { decodeSet, encodeSet } from '../shared/squares.ts';
import { snapCentre } from '../shared/table-view.ts';
import { fitsOnMap, readCampaign, readMaps, readTokens } from './campaign.ts';
import type { MapRow, TokenRow } from './campaign.ts';

const ID = /^[A-Za-z0-9_-]{22}$/;
/** Not the list of today: an older backup may name a picture that is no longer in it. */
const ART = /^[a-z0-9-]{1,40}$/;
const ID_COLUMNS = [
  ['campaign', 'id'], ['map', 'id'], ['map', 'picture_id'], ['map', 'grid_id'], ['token', 'id'],
] as const;

export function quickCheck(sql: DatabaseSync): boolean {
  return sql.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok';
}

function must(ok: boolean, what: string): void {
  if (!ok) throw new Error(`The backup is not usable: ${what}.`);
}

function checkMap({ name, picture, play }: MapRow): void {
  must(cleanName(name, LIMITS.mapName) === name, 'a map name');
  const size = { w: picture.widthPx, h: picture.heightPx };
  must(size.w > 0 && size.h > 0, 'a picture size');
  if (!play) return;
  const { grid, revealed, centre, tilePx } = play;
  must(isGoodGrid(size, grid), 'a grid');
  must(tilePx >= 8 && tilePx <= 48 && tilePx % 8 === 0, 'a tile size');
  must(decodeSet(encodeSet(revealed), grid.cols, grid.rows) !== null, 'the areas of a map');
  const snapped = snapCentre(centre, grid.cols, grid.rows);
  must(snapped.x === centre.x && snapped.y === centre.y, 'a table view');
}

function checkToken(token: TokenRow, { play }: MapRow): void {
  const isPlayer = token.kind === 'player';
  must(cleanName(token.name, isPlayer ? LIMITS.name : LIMITS.privateName) === token.name, 'a token name');
  must(cleanName(token.label, LIMITS.name, 0) === token.label, 'a token label');
  must(!isPlayer || token.label === token.name, 'the label of a player');
  must(ART.test(token.art), 'a token picture');
  must(play !== null && fitsOnMap(play.grid, token.at, token.size), 'the place of a token');
}

async function checkFile(path: string): Promise<void> {
  const info = await stat(path).catch(() => null);
  must(info !== null && info.isFile() && info.size > 0, 'a picture file is missing');
}

/** Throws, with the reason, unless the app can work with everything in this database. */
export async function checkCampaign(sql: DatabaseSync, dataDir: string): Promise<void> {
  must(quickCheck(sql), 'it is damaged');
  must(sql.prepare('PRAGMA foreign_key_check').get() === undefined, 'its parts do not match');
  must(sql.prepare('SELECT count(*) AS n FROM campaign').get()?.n === 1, 'it has no campaign');
  for (const [table, column] of ID_COLUMNS) {
    for (const row of sql.prepare(`SELECT ${column} AS id FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
      must(typeof row.id === 'string' && ID.test(row.id), 'an id');
    }
  }
  const maps = readMaps(sql);
  const { tableMapId } = readCampaign(sql);
  must(maps.length <= LIMITS.maps, 'too many maps');
  must(maps.some((map) => map.id === tableMapId && map.play !== null), 'the map at the table');
  for (const map of maps) {
    checkMap(map);
    const tokens = readTokens(sql, map.id);
    must(tokens.length <= LIMITS.tokensOnMap, 'too many tokens');
    for (const token of tokens) checkToken(token, map);
    const folder = join(dataDir, 'pictures', map.picture.pictureId);
    for (const file of ['original', 'picture.jpg', 'thumb.jpg']) await checkFile(join(folder, file));
    if (map.play) await checkFile(join(folder, `${map.play.gridId}.tiles`));
  }
}
