/** Checks a whole database before a restore puts it in place of the live one. */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isGoodGrid } from '../shared/grid.ts';
import { cleanTags, cleanText, isSavedName } from '../shared/parse.ts';
import { INFO_LIMITS, LIMITS, RULES_ID, SOUND_LIMITS } from '../shared/protocol.ts';
import { decodeSet, encodeSet } from '../shared/squares.ts';
import { snapCentre } from '../shared/table-view.ts';
import { readHandouts } from './campaign-handouts.ts';
import { fitsOnMap, readCampaign, readMaps, readState, readTokenInfo, readTokens } from './campaign.ts';
import type { MapRow, TokenInfo, TokenRow } from './campaign.ts';
import { int, intOrNull, text, textOrNull } from './rows.ts';
import { MAX_DURATION_MS } from './sound-format.ts';
import { readPacks, readSettings, readSounds } from './sound-library.ts';
import type { SoundRow, SoundSource } from './sound-library.ts';

const ID = /^[A-Za-z0-9_-]{22}$/;
/** Not the lists of today: an older backup may name a picture, sound or pack that is no longer in them. */
const ART = /^[a-z0-9-]{1,40}$/;
const VIDEO = /^[A-Za-z0-9_-]{11}$/;
const ID_COLUMNS = [
  ['campaign', 'id'], ['map', 'id'], ['map', 'picture_id'], ['map', 'grid_id'], ['token', 'id'],
  ['fight', 'id'], ['fight_entry', 'id'], ['note', 'version'],
  ['handout', 'id'], ['handout', 'picture_id'], ['handout', 'version'],
  ['token', 'portrait_id'], ['scene', 'id'], ['scene', 'music_id'],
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

function checkPlace(token: TokenRow, { play }: MapRow): void {
  must(play !== null && fitsOnMap(play.grid, token.at, token.size), 'the place of a token');
}

const isIn = (value: number, min: number, max: number): boolean => value >= min && value <= max;

/** What a token has on every map, and on none. Reading it has checked its size and conditions. */
function checkToken({ kind, name, label, art, conditions, rules, hp, modifier }: TokenInfo): void {
  const isPlayer = kind === 'player';
  must(isSavedName(name, isPlayer ? LIMITS.name : LIMITS.privateName), 'a token name');
  must(isSavedName(label, LIMITS.name, 0), 'a token label');
  must(!isPlayer || label === name, 'the label of a player');
  must(ART.test(art), 'a token picture');
  must(new Set(conditions).size === conditions.length, 'the conditions of a token');
  // An entry that the app does not know is fine: it says so.
  must(rules === null || RULES_ID.test(rules.id), 'a stat block');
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

function checkCharacters(sql: DatabaseSync): void {
  for (const row of sql.prepare(`SELECT character.*, token.kind
      FROM character JOIN token ON token.id = character.token_id`).all()) {
    must(row.kind === 'player', 'the details of a monster');
    for (const [column, most] of [
      ['full_name', LIMITS.fullName], ['class_level', LIMITS.classLevel], ['speed', LIMITS.speed],
    ] as const) {
      const words = textOrNull(row, column);
      must(words === null || isSavedName(words, most), 'the details of a player');
    }
  }
}

/** The sounds of a scene need not be in the library: those that are not are left out and counted. */
function checkAmbience(value: string): void {
  const ids: unknown = JSON.parse(value);
  must(Array.isArray(ids) && ids.length <= LIMITS.sceneAmbience && new Set(ids).size === ids.length &&
    ids.every((id: unknown) => typeof id === 'string' && ID.test(id)), 'the sounds of a scene');
}

function checkScenes(sql: DatabaseSync): void {
  const rows = sql.prepare('SELECT * FROM scene ORDER BY place').all();
  must(rows.length <= LIMITS.scenes, 'too many scenes');
  rows.forEach((row, i) => {
    must(row.place === i, 'the order of the scenes');
    must(isSavedName(text(row, 'name'), LIMITS.sceneName), 'the name of a scene');
    checkAmbience(text(row, 'ambience'));
    for (const column of ['music_volume', 'ambience_volume']) must((intOrNull(row, column) ?? 0) % 10 === 0, 'a volume');
  });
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
  for (const id of readPacks(sql).keys()) must(ART.test(id), 'a sound pack');
  const { volumes } = readSettings(sql);
  for (const volume of Object.values(volumes)) {
    must(volume >= 0 && volume <= 100 && volume % 10 === 0, 'a volume');
  }
}

async function checkFile(path: string): Promise<void> {
  const info = await stat(path).catch(() => null);
  must(info !== null && info.isFile() && info.size > 0, 'a picture file is missing');
}

/** Everything that needs no file. Also run on an import, before its files are unpacked. */
export function checkRows(sql: DatabaseSync): void {
  must(quickCheck(sql), 'it is damaged');
  must(sql.prepare('PRAGMA foreign_key_check').get() === undefined, 'its parts do not match');
  must(sql.prepare('SELECT count(*) AS n FROM campaign').get()?.n === 1, 'it has no campaign');
  for (const [table, column] of ID_COLUMNS) {
    for (const row of sql.prepare(`SELECT ${column} AS id FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
      must(typeof row.id === 'string' && ID.test(row.id), 'an id');
    }
  }
  // Before a map is read, since that makes room for all its squares.
  for (const row of sql.prepare('SELECT cols, rows FROM map WHERE grid_id IS NOT NULL').all()) {
    must(isIn(int(row, 'cols'), 1, LIMITS.squares) && isIn(int(row, 'rows'), 1, LIMITS.squares), 'the size of a map');
  }
  checkSounds(sql);
  for (const { id } of sql.prepare('SELECT id FROM token').all()) {
    const token = typeof id === 'string' ? readTokenInfo(sql, id) : null;
    if (token) checkToken(token);
  }
  checkFight(sql);
  checkTexts(sql);
  checkCharacters(sql);
  checkScenes(sql);
  const maps = readMaps(sql);
  const { tableMapId } = readCampaign(sql);
  must(maps.length <= LIMITS.maps, 'too many maps');
  must(maps.some((map) => map.id === tableMapId && map.play !== null), 'the map at the table');
  for (const map of maps) {
    checkMap(map);
    const tokens = readTokens(sql, map.id);
    must(tokens.length <= LIMITS.tokensOnMap, 'too many tokens');
    for (const token of tokens) checkPlace(token, map);
  }
}

/** The pictures of the maps. Of all others the app can say that they are missing. */
export async function checkFiles(sql: DatabaseSync, dataDir: string): Promise<void> {
  for (const { picture, play } of readMaps(sql)) {
    const folder = join(dataDir, 'pictures', picture.pictureId);
    for (const file of ['original', 'picture.jpg', 'thumb.jpg']) await checkFile(join(folder, file));
    if (play) await checkFile(join(folder, `${play.gridId}.tiles`));
  }
}

/** Throws, with the reason, unless the app can work with everything in this database. */
export async function checkCampaign(sql: DatabaseSync, dataDir: string): Promise<void> {
  checkRows(sql);
  await checkFiles(sql, dataDir);
}
