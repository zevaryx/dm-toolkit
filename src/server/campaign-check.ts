/** Checks a whole database before a restore puts it in place of the live one. */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isGoodGrid } from '../shared/grid.ts';
import { cleanTags, cleanText, isSavedName } from '../shared/parse.ts';
import { INFO_LIMITS, LIMITS, SOUND_LIMITS } from '../shared/protocol.ts';
import { decodeSet, encodeSet } from '../shared/squares.ts';
import { snapCentre } from '../shared/table-view.ts';
import { readHandouts } from './campaign-handouts.ts';
import { fitsOnMap, readCampaign, readMaps, readState, readTokenInfo, readTokens } from './campaign.ts';
import type { MapRow, TokenInfo, TokenRow } from './campaign.ts';
import { text } from './rows.ts';
import { MAX_DURATION_MS } from './sound-format.ts';
import { readSettings, readSounds } from './sound-library.ts';
import type { SoundRow, SoundSource } from './sound-library.ts';

const ID = /^[A-Za-z0-9_-]{22}$/;
/** Not the lists of today: an older backup may name a picture or sound that is no longer in them. */
const ART = /^[a-z0-9-]{1,40}$/;
const VIDEO = /^[A-Za-z0-9_-]{11}$/;
const ID_COLUMNS = [
  ['campaign', 'id'], ['map', 'id'], ['map', 'picture_id'], ['map', 'grid_id'], ['token', 'id'],
  ['fight', 'id'], ['fight_entry', 'id'], ['note', 'version'],
  ['handout', 'id'], ['handout', 'picture_id'], ['handout', 'version'],
] as const;

/** True if the source names something that may be played or put into a path. */
export function isGoodSource(source: SoundSource): boolean {
  switch (source.kind) {
    case 'file': return ID.test(source.fileId);
    case 'starter': return ART.test(source.starterId);
    case 'youtube': return VIDEO.test(source.videoId);
  }
}

export function quickCheck(sql: DatabaseSync): boolean {
  return sql.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok';
}

function must(ok: boolean, what: string): void {
  if (!ok) throw new Error(`The backup is not usable: ${what}.`);
}

function checkMap({ name, picture, play }: MapRow): void {
  must(isSavedName(name, LIMITS.mapName), 'a map name');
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
  must(isSavedName(token.name, isPlayer ? LIMITS.name : LIMITS.privateName), 'a token name');
  must(isSavedName(token.label, LIMITS.name, 0), 'a token label');
  must(!isPlayer || token.label === token.name, 'the label of a player');
  must(ART.test(token.art), 'a token picture');
  must(play !== null && fitsOnMap(play.grid, token.at, token.size), 'the place of a token');
}

const isIn = (value: number, min: number, max: number): boolean => value >= min && value <= max;

/** What a token has on every map, and on none. */
function checkTokenInfo({ hp, modifier }: TokenInfo): void {
  must(isIn(modifier, INFO_LIMITS.minModifier, INFO_LIMITS.maxModifier), 'a modifier');
  if (!hp) return;
  must(isIn(hp.max, 1, INFO_LIMITS.hp) && isIn(hp.now, 0, hp.max) && isIn(hp.temp, 0, INFO_LIMITS.hp), 'hit points');
}

function checkFight(sql: DatabaseSync): void {
  const { fight, fightTokens } = readState(sql, []);
  const places = sql.prepare('SELECT place FROM fight_entry ORDER BY place').all();
  must(places.length <= INFO_LIMITS.entries, 'too many in the fight');
  must(places.every((row, i) => row.place === i), 'the order of the fight');
  if (!fight) return must(places.length === 0, 'an order without a fight');
  const { round, turnId, shownId, entries } = fight;
  for (const { name, score } of entries) {
    must(name === null || isSavedName(name, INFO_LIMITS.line), 'a line of the fight');
    must(score === null || isIn(score, INFO_LIMITS.minScore, INFO_LIMITS.maxScore), 'an initiative number');
  }
  for (const token of fightTokens.values()) {
    must(token.kind === 'player' || token.onFightMap, 'a monster of the fight is on another map');
  }
  const inIt = entries.filter((entry) => !entry.out);
  must(round >= 0 && (round > 0 || (turnId === null && shownId === null)), 'a turn before the fight started');
  must(turnId === null ? round === 0 || inIt.length === 0 : inIt.some(({ id }) => id === turnId), 'the turn');
  must(shownId === null || inIt.some(({ id, tokenId }) => id === shownId && tokenId !== null), 'the turn at the table');
}

function checkTexts(sql: DatabaseSync): void {
  for (const row of sql.prepare('SELECT body FROM note').all()) {
    const body = text(row, 'body');
    must(body !== '' && cleanText(body, INFO_LIMITS.note) === body, 'a note');
  }
  const handouts = readHandouts(sql);
  must(handouts.length <= INFO_LIMITS.handouts, 'too many handouts');
  for (const handout of handouts) {
    must(isSavedName(handout.name, INFO_LIMITS.handoutName), 'the name of a handout');
    // A missing picture is fine: the list says so.
    if (handout.picture) must(handout.picture.widthPx > 0 && handout.picture.heightPx > 0, 'a picture size');
    else must(handout.text.body !== '' && cleanText(handout.text.body, INFO_LIMITS.handoutText) === handout.text.body, 'the text of a handout');
  }
}

function checkSound({ id, name, group, tags, source }: SoundRow): void {
  must(ID.test(id), 'an id');
  must(isSavedName(name, SOUND_LIMITS.name), 'a sound name');
  must(JSON.stringify(cleanTags(tags)) === JSON.stringify(tags), 'the tags of a sound');
  must(isGoodSource(source), 'the file of a sound');
  if (source.kind === 'youtube') return;
  const most = group === 'effect' ? SOUND_LIMITS.effectMs : MAX_DURATION_MS;
  must(source.durationMs >= 1 && source.durationMs <= most, 'the length of a sound');
}

/** Throws unless the app can work with the library. A missing file is fine: its row says so. */
export function checkSounds(sql: DatabaseSync): void {
  const sounds = readSounds(sql);
  must(sounds.length <= SOUND_LIMITS.sounds, 'too many sounds');
  sounds.forEach(checkSound);
  const { volumes } = readSettings(sql);
  for (const volume of Object.values(volumes)) {
    must(volume >= 0 && volume <= 100 && volume % 10 === 0, 'a volume');
  }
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
  checkSounds(sql);
  for (const { id } of sql.prepare('SELECT id FROM token').all()) {
    const token = typeof id === 'string' ? readTokenInfo(sql, id) : null;
    if (token) checkTokenInfo(token);
  }
  checkFight(sql);
  checkTexts(sql);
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
