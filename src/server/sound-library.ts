/** The sounds as rows, and the rules for changing them. Everything here runs inside `db.change`. */
import type { DatabaseSync } from 'node:sqlite';
import { SOUND_LIMITS } from '../shared/protocol.ts';
import type { ScreenCorner, SoundGroup, Volumes } from '../shared/protocol.ts';
import { newId, Refused } from './campaign.ts';
import { flag, int, oneOf, text, Unreadable } from './rows.ts';
import type { Row } from './rows.ts';
import { SOUND_FORMATS } from './sound-format.ts';
import type { SoundFormat } from './sound-format.ts';
import { STARTER_SOUNDS } from './starter-sounds.ts';

export type SoundSource =
  | { kind: 'file'; fileId: string; format: SoundFormat; durationMs: number }
  | { kind: 'starter'; starterId: string; format: SoundFormat; durationMs: number }
  /** `onTable`: it plays at the table, not on the laptop. */
  | { kind: 'youtube'; videoId: string; onTable: boolean };
export interface NewSound { name: string; group: SoundGroup; tags: string[]; source: SoundSource }
export interface SoundRow extends NewSound {
  id: string; volume: number; loop: boolean;
  /** Its place among the quick effects, from 0. */
  quick: number | null;
}
export interface SoundSettings { volumes: Volumes; corner: ScreenCorner; startersAdded: boolean }

const GROUPS: readonly SoundGroup[] = ['music', 'ambience', 'effect'];
const CORNERS: readonly ScreenCorner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const VOLUME_COLUMNS: Record<SoundGroup, string> = { music: 'music', ambience: 'ambience', effect: 'effects' };
const COLUMNS = ['id', 'created_at', 'name', 'kind', 'tags', 'source', 'ref', 'format', 'duration_ms',
  'volume', 'loop', 'quick', 'on_table'];
const SETTINGS = ['music', 'ambience', 'effects', 'corner', 'starters_added'];

// ---- Reading

function toTags(value: string): string[] {
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch (error) {
    throw new Unreadable(error);
  }
  if (!Array.isArray(list)) throw new Unreadable(new Error('tags are not a list'));
  return list.map((tag: unknown) => {
    if (typeof tag !== 'string') throw new Unreadable(new Error('a tag is not text'));
    return tag;
  });
}

function toSource(row: Row): SoundSource {
  const kind = oneOf(['file', 'starter', 'youtube'] as const, row.source, 'source');
  const ref = text(row, 'ref');
  const onTable = flag(row, 'on_table');
  if (kind === 'youtube') return { kind, videoId: ref, onTable };
  const file = { format: oneOf(SOUND_FORMATS, row.format, 'format'), durationMs: int(row, 'duration_ms') };
  return kind === 'file' ? { kind, fileId: ref, ...file } : { kind, starterId: ref, ...file };
}

function toSound(row: Row): SoundRow {
  return {
    id: text(row, 'id'), name: text(row, 'name'), group: oneOf(GROUPS, row.kind, 'kind'),
    tags: toTags(text(row, 'tags')), source: toSource(row), volume: int(row, 'volume'),
    loop: flag(row, 'loop'), quick: row.quick === null ? null : int(row, 'quick'),
  };
}

export function readSounds(sql: DatabaseSync): SoundRow[] {
  return sql.prepare('SELECT * FROM sound ORDER BY created_at, rowid').all().map(toSound);
}

export function readSettings(sql: DatabaseSync): SoundSettings {
  const row = sql.prepare('SELECT * FROM sound_settings').get();
  if (!row) throw new Unreadable(new Error('there are no sound settings'));
  return {
    volumes: { music: int(row, 'music'), ambience: int(row, 'ambience'), effect: int(row, 'effects') },
    corner: oneOf(CORNERS, row.corner, 'corner'), startersAdded: flag(row, 'starters_added'),
  };
}

function need(sql: DatabaseSync, id: string): SoundRow {
  const row = sql.prepare('SELECT * FROM sound WHERE id = ?').get(id);
  if (!row) throw new Refused('unknown-sound');
  return toSound(row);
}

/** The starter sounds that were deleted, or came with an update. */
export function missingStarters(sounds: readonly SoundRow[]): typeof STARTER_SOUNDS {
  const here = new Set(sounds.map(({ source }) => (source.kind === 'starter' ? source.starterId : '')));
  return STARTER_SOUNDS.filter(({ id }) => !here.has(id));
}

// ---- Adding

/** Throws Refused('limit') when the library is full. */
export function roomForSound(sql: DatabaseSync): void {
  const count = sql.prepare('SELECT count(*) AS n FROM sound').get()?.n;
  if (typeof count !== 'number' || count >= SOUND_LIMITS.sounds) throw new Refused('limit');
}

/** Refuses what cannot be an effect. */
function checkGroup(group: SoundGroup, source: SoundSource): void {
  if (group !== 'effect') return;
  if (source.kind === 'youtube') throw new Refused('not-allowed');
  if (source.durationMs > SOUND_LIMITS.effectMs) throw new Refused('too-long');
}

export function addSound(sql: DatabaseSync, { name, group, tags, source }: NewSound): string {
  roomForSound(sql);
  checkGroup(group, source);
  const id = newId();
  const ref = source.kind === 'file' ? source.fileId
    : source.kind === 'starter' ? source.starterId : source.videoId;
  const file = source.kind === 'youtube' ? null : source;
  sql.prepare(`INSERT INTO sound (id, created_at, name, kind, tags, source, ref, format, duration_ms, on_table)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, new Date().toISOString(), name, group,
    JSON.stringify(tags), source.kind, ref, file?.format ?? null, file?.durationMs ?? null,
    Number(source.kind === 'youtube' && source.onTable));
  return id;
}

/** Adds the starter sounds that are not in the library, as far as there is room. Returns how many. */
export function addStarters(sql: DatabaseSync): number {
  const sounds = readSounds(sql);
  const added = missingStarters(sounds).slice(0, Math.max(0, SOUND_LIMITS.sounds - sounds.length));
  for (const { id: starterId, name, group, tags, format, durationMs, quick } of added) {
    const id = addSound(sql, { name, group, tags: [...tags], source: { kind: 'starter', starterId, format, durationMs } });
    sql.prepare('UPDATE sound SET quick = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sound WHERE quick = ?)')
      .run(quick, id, quick);
  }
  sql.exec('UPDATE sound_settings SET starters_added = 1');
  return added.length;
}

// ---- Changing

export function editSound(
  sql: DatabaseSync, id: string, { name, group, tags }: Omit<NewSound, 'source'>,
): void {
  checkGroup(group, need(sql, id).source);
  sql.prepare(`UPDATE sound SET name = ?, kind = ?, tags = ?, quick = iif(kind = ?, quick, NULL) WHERE id = ?`)
    .run(name, group, JSON.stringify(tags), group, id);
}

export function setOwnVolume(sql: DatabaseSync, id: string, volume: number): void {
  need(sql, id);
  sql.prepare('UPDATE sound SET volume = ? WHERE id = ?').run(volume, id);
}

/** Music only: ambience always loops and effects never do. */
export function setLoop(sql: DatabaseSync, id: string, loop: boolean): void {
  if (need(sql, id).group !== 'music') throw new Refused('not-allowed');
  sql.prepare('UPDATE sound SET loop = ? WHERE id = ?').run(Number(loop), id);
}

/** Gives an effect the first free place among the quick ones, or takes it away. */
export function setQuick(sql: DatabaseSync, id: string, on: boolean): void {
  const { group, quick } = need(sql, id);
  if (group !== 'effect') throw new Refused('not-allowed');
  if (on === (quick !== null)) return;
  const taken = new Set(readSounds(sql).map((sound) => sound.quick));
  const free = Array.from({ length: SOUND_LIMITS.quick }, (_, place) => place).find((place) => !taken.has(place));
  if (on && free === undefined) throw new Refused('quick-full');
  sql.prepare('UPDATE sound SET quick = ? WHERE id = ?').run(on ? free ?? null : null, id);
}

export function setOnTable(sql: DatabaseSync, id: string, on: boolean): void {
  if (need(sql, id).source.kind !== 'youtube') throw new Refused('not-allowed');
  sql.prepare('UPDATE sound SET on_table = ? WHERE id = ?').run(Number(on), id);
}

/** The file stays, because a backup may name it. */
export function deleteSound(sql: DatabaseSync, id: string): void {
  need(sql, id);
  sql.prepare('DELETE FROM sound WHERE id = ?').run(id);
}

export function setGroupVolume(sql: DatabaseSync, group: SoundGroup, volume: number): void {
  sql.prepare(`UPDATE sound_settings SET ${VOLUME_COLUMNS[group]} = ?`).run(volume); // a name from the list above
}

export function setCorner(sql: DatabaseSync, corner: ScreenCorner): void {
  sql.prepare('UPDATE sound_settings SET corner = ?').run(corner);
}

/** Replaces the library and the settings in `to` with those in `from`. */
export function copySounds(from: DatabaseSync, to: DatabaseSync): void {
  const sounds = from.prepare(`SELECT ${COLUMNS.join(', ')} FROM sound ORDER BY rowid`).all();
  const settings = from.prepare(`SELECT ${SETTINGS.join(', ')} FROM sound_settings`).get();
  if (!settings) throw new Unreadable(new Error('there are no sound settings'));
  to.exec('BEGIN IMMEDIATE');
  try {
    to.exec('DELETE FROM sound');
    const insert = to.prepare(`INSERT INTO sound (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`);
    for (const row of sounds) insert.run(...COLUMNS.map((name) => row[name] ?? null));
    to.prepare(`UPDATE sound_settings SET ${SETTINGS.map((name) => `${name} = ?`).join(', ')}`)
      .run(...SETTINGS.map((name) => settings[name] ?? null));
    to.exec('COMMIT');
  } catch (error) {
    if (to.isTransaction) to.exec('ROLLBACK');
    throw error;
  }
}
