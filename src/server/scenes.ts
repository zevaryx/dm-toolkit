/** Scenes as rows. Changes run inside a transaction the caller opened, and throw Refused. */
import type { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/parse.ts';
import { LIMITS } from '../shared/protocol.ts';
import type { CommandOf, DmScene, SceneFields, SceneSound, SoundGroup, SoundInfo } from '../shared/protocol.ts';
import { newId, readCampaign, readMap, Refused } from './campaign.ts';
import { int, text, textOrNull, Unreadable } from './rows.ts';
import type { Row } from './rows.ts';

export interface SceneRow {
  id: string; name: string; mapId: string | null; handoutId: string | null;
  /** With ids that may not be in the library any more. */
  sound: SceneSound | null;
}

function toIds(value: string): string[] {
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch (error) {
    throw new Unreadable(error);
  }
  if (!Array.isArray(list)) throw new Unreadable(new Error('the ambience of a scene is not a list'));
  return list.map((id: unknown) => {
    if (typeof id !== 'string') throw new Unreadable(new Error('a sound of a scene is not an id'));
    return id;
  });
}

function toScene(row: Row): SceneRow {
  return {
    id: text(row, 'id'), name: text(row, 'name'), mapId: textOrNull(row, 'map_id'), handoutId: textOrNull(row, 'handout_id'),
    sound: row.music_volume === null ? null : {
      musicId: textOrNull(row, 'music_id'), ambienceIds: toIds(text(row, 'ambience')),
      musicVolume: int(row, 'music_volume'), ambienceVolume: int(row, 'ambience_volume'),
    },
  };
}

/** In the DM's order. Read after every change. */
export function readScenes(sql: DatabaseSync): SceneRow[] {
  return sql.prepare('SELECT * FROM scene ORDER BY place').all().map(toScene);
}

/** For the view: without the sounds that are gone or in another group, which are counted. */
export function dmScenes(rows: readonly SceneRow[], library: readonly SoundInfo[]): DmScene[] {
  const groups = new Map(library.map(({ id, group }) => [id, group]));
  return rows.map(({ id, name, mapId, handoutId, sound }) => {
    if (!sound) return { id, name, mapId, handoutId, sound, missingSounds: 0 };
    const musicId = sound.musicId !== null && groups.get(sound.musicId) === 'music' ? sound.musicId : null;
    const ambienceIds = sound.ambienceIds.filter((soundId) => groups.get(soundId) === 'ambience');
    const missingSounds = Number(musicId !== sound.musicId) + sound.ambienceIds.length - ambienceIds.length;
    return { id, name, mapId, handoutId, sound: { ...sound, musicId, ambienceIds }, missingSounds };
  });
}

function checkSound(sql: DatabaseSync, { musicId, ambienceIds }: SceneSound): void {
  const find = sql.prepare('SELECT kind, source FROM sound WHERE id = ?');
  const wanted: [string, SoundGroup][] = ambienceIds.map((id) => [id, 'ambience']);
  if (musicId !== null) wanted.push([musicId, 'music']);
  let videos = 0;
  for (const [id, group] of wanted) {
    const row = find.get(id);
    if (row?.kind !== group) throw new Refused('unknown-sound');
    if (row.source === 'youtube') videos += 1;
  }
  if (videos > 1) throw new Refused('two-videos');
}

/** The values of the columns from `name` on. */
function checked(sql: DatabaseSync, { text: typed, mapId, handoutId, sound }: SceneFields) {
  const name = cleanName(typed, LIMITS.sceneName);
  if (name === null) throw new Refused('bad-name');
  if (!readMap(sql, mapId)) throw new Refused('unknown-map');
  if (handoutId !== null && !sql.prepare('SELECT 1 FROM handout WHERE id = ?').get(handoutId)) {
    throw new Refused('unknown-handout');
  }
  if (sound) checkSound(sql, sound);
  return [
    name, mapId, handoutId, sound?.musicId ?? null, JSON.stringify(sound?.ambienceIds ?? []),
    sound?.musicVolume ?? null, sound?.ambienceVolume ?? null,
  ] as const;
}

const idsInOrder = (sql: DatabaseSync): string[] =>
  sql.prepare('SELECT id FROM scene ORDER BY place').all().map((row) => text(row, 'id'));

/** Places 0 to n-1. No two scenes may have the same one at any time. */
function savePlaces(sql: DatabaseSync, ids: readonly string[]): void {
  sql.exec('UPDATE scene SET place = -1 - place');
  const put = sql.prepare('UPDATE scene SET place = ? WHERE id = ?');
  ids.forEach((id, place) => put.run(place, id));
}

/** Returns the id. */
export function addScene(sql: DatabaseSync, cmd: CommandOf<'scene.add'>): string {
  const place = idsInOrder(sql).length;
  if (place >= LIMITS.scenes) throw new Refused('limit');
  const values = checked(sql, cmd);
  const id = newId();
  sql.prepare(`INSERT INTO scene (id, campaign_id, place, name, map_id, handout_id, music_id, ambience, music_volume, ambience_volume)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, readCampaign(sql).id, place, ...values);
  return id;
}

export function editScene(sql: DatabaseSync, cmd: CommandOf<'scene.edit'>): void {
  if (!idsInOrder(sql).includes(cmd.sceneId)) throw new Refused('unknown-scene');
  sql.prepare(`UPDATE scene SET name = ?, map_id = ?, handout_id = ?, music_id = ?, ambience = ?, music_volume = ?, ambience_volume = ?
    WHERE id = ?`).run(...checked(sql, cmd), cmd.sceneId);
}

export function moveScene(sql: DatabaseSync, { sceneId, beforeId }: CommandOf<'scene.move'>): void {
  const ids = idsInOrder(sql);
  if (!ids.includes(sceneId) || (beforeId !== null && !ids.includes(beforeId))) throw new Refused('unknown-scene');
  if (beforeId === sceneId) return;
  const others = ids.filter((id) => id !== sceneId);
  const next = others.toSpliced(beforeId === null ? others.length : others.indexOf(beforeId), 0, sceneId);
  if (next.some((id, i) => id !== ids[i])) savePlaces(sql, next);
}

export function deleteScene(sql: DatabaseSync, sceneId: string): void {
  if (sql.prepare('DELETE FROM scene WHERE id = ?').run(sceneId).changes === 0) throw new Refused('unknown-scene');
  savePlaces(sql, idsInOrder(sql));
}
