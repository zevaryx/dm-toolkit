/** The database layout, one step per version. Never edit a step that has been released. */
import type { DatabaseSync } from 'node:sqlite';

export type Migration = (sql: DatabaseSync) => void;

function version1(sql: DatabaseSync): void {
  sql.exec(`
CREATE TABLE campaign (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT '2024' CHECK (edition IN ('2014','2024')),
  players_move INTEGER NOT NULL DEFAULT 1,
  table_map_id TEXT REFERENCES map(id) DEFERRABLE INITIALLY DEFERRED,
  table_locked INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE map (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, name TEXT NOT NULL,
  picture_id TEXT NOT NULL, width_px INTEGER NOT NULL, height_px INTEGER NOT NULL,
  -- all null until the grid is set
  grid_id TEXT, tile_px INTEGER, x0 REAL, y0 REAL, cell_w REAL, cell_h REAL,
  cols INTEGER, rows INTEGER, revealed BLOB, centre_x REAL, centre_y REAL,
  draw_lines INTEGER NOT NULL DEFAULT 0, scale REAL NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE token (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('player','monster')),
  name TEXT NOT NULL, label TEXT NOT NULL, art TEXT NOT NULL, size TEXT NOT NULL,
  conditions TEXT NOT NULL DEFAULT '[]', shown INTEGER NOT NULL
) STRICT;
CREATE TABLE placement (
  token_id TEXT NOT NULL REFERENCES token(id) ON DELETE CASCADE,
  map_id TEXT NOT NULL REFERENCES map(id) ON DELETE CASCADE,
  col INTEGER NOT NULL, row INTEGER NOT NULL, PRIMARY KEY (token_id, map_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX placement_map ON placement(map_id);
`);
}

function version2(sql: DatabaseSync): void {
  sql.exec(`
CREATE TABLE sound (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('music','ambience','effect')),
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL CHECK (source IN ('file','starter','youtube')),
  ref TEXT NOT NULL,                     -- file id, starter id or video id
  format TEXT CHECK (format IN ('mp3','m4a','ogg','wav')), duration_ms INTEGER,
  volume INTEGER NOT NULL DEFAULT 100 CHECK (volume BETWEEN 10 AND 100),
  loop INTEGER NOT NULL DEFAULT 1, quick INTEGER UNIQUE CHECK (quick BETWEEN 0 AND 8),
  CHECK ((source = 'youtube') = (format IS NULL) AND (source = 'youtube') = (duration_ms IS NULL)),
  CHECK (source <> 'youtube' OR kind <> 'effect'), CHECK (quick IS NULL OR kind = 'effect')
) STRICT;
CREATE TABLE sound_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  music INTEGER NOT NULL DEFAULT 50, ambience INTEGER NOT NULL DEFAULT 40, effects INTEGER NOT NULL DEFAULT 60,
  corner TEXT NOT NULL DEFAULT 'bottom-right', starters_added INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO sound_settings (id) VALUES (1);
`);
}

/** Until then all videos played on one device. Now each says whether it plays at the table. */
function version3(sql: DatabaseSync): void {
  sql.exec(`ALTER TABLE sound ADD COLUMN on_table INTEGER NOT NULL DEFAULT 0
    CHECK (on_table = 0 OR (on_table = 1 AND source = 'youtube'))`);
}

/**
 * The fight, hit points, notes and handouts. What a fight refers to does not cascade, so that code
 * which deletes a token or map without ending its part in the fight fails.
 */
function version4(sql: DatabaseSync): void {
  sql.exec(`
ALTER TABLE campaign ADD COLUMN show_bloodied INTEGER NOT NULL DEFAULT 0;
ALTER TABLE token ADD COLUMN hp_max INTEGER CHECK (hp_max BETWEEN 1 AND 999);
ALTER TABLE token ADD COLUMN hp_now INTEGER
  CHECK ((hp_now IS NULL) = (hp_max IS NULL) AND hp_now BETWEEN 0 AND hp_max);
ALTER TABLE token ADD COLUMN hp_temp INTEGER NOT NULL DEFAULT 0 CHECK (hp_temp BETWEEN 0 AND 999);
ALTER TABLE token ADD COLUMN modifier INTEGER NOT NULL DEFAULT 0 CHECK (modifier BETWEEN -10 AND 20);
ALTER TABLE token ADD COLUMN known INTEGER NOT NULL DEFAULT 0;   -- a player whom players could see under this name
CREATE TABLE fight_entry (
  id TEXT PRIMARY KEY, token_id TEXT UNIQUE REFERENCES token(id), name TEXT,
  score INTEGER CHECK (score BETWEEN -20 AND 99),     -- null: no number yet
  out INTEGER NOT NULL DEFAULT 0, place INTEGER NOT NULL UNIQUE,
  CHECK ((token_id IS NULL) <> (name IS NULL))
) STRICT;
CREATE TABLE fight (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL UNIQUE REFERENCES campaign(id),
  map_id TEXT NOT NULL REFERENCES map(id),
  round INTEGER NOT NULL DEFAULT 0 CHECK (round >= 0),  -- 0: order made, not started
  turn_id TEXT REFERENCES fight_entry(id),              -- null: not started, or everyone is out
  shown_id TEXT REFERENCES fight_entry(id)              -- the last turn players could see
) STRICT;
CREATE TABLE note (
  token_id TEXT UNIQUE REFERENCES token(id) ON DELETE CASCADE,
  map_id TEXT UNIQUE REFERENCES map(id) ON DELETE CASCADE,
  version TEXT NOT NULL, body TEXT NOT NULL,
  CHECK ((token_id IS NULL) <> (map_id IS NULL))
) STRICT;
CREATE TABLE handout (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, name TEXT NOT NULL, turn INTEGER NOT NULL DEFAULT 0 CHECK (turn IN (0,90,180,270)),
  picture_id TEXT, width_px INTEGER, height_px INTEGER, version TEXT, body TEXT,
  CHECK ((picture_id IS NULL) = (width_px IS NULL) AND (picture_id IS NULL) = (height_px IS NULL)),
  CHECK ((picture_id IS NULL) <> (body IS NULL)), CHECK ((body IS NULL) = (version IS NULL))
) STRICT;
`);
}

function version5(sql: DatabaseSync): void {
  sql.exec(`
ALTER TABLE token ADD COLUMN rules_edition TEXT CHECK (rules_edition IN ('2014','2024'));
ALTER TABLE token ADD COLUMN rules_id TEXT
  CHECK ((rules_id IS NULL) = (rules_edition IS NULL) AND (rules_id IS NULL OR kind = 'monster'));
ALTER TABLE token ADD COLUMN portrait_id TEXT CHECK (portrait_id IS NULL OR kind = 'player');
CREATE TABLE character (
  token_id TEXT PRIMARY KEY REFERENCES token(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL, full_name TEXT, class_level TEXT, speed TEXT,
  ac INTEGER CHECK (ac BETWEEN 1 AND 50), passive INTEGER CHECK (passive BETWEEN 1 AND 50),
  str INTEGER CHECK (str BETWEEN 1 AND 30), dex INTEGER CHECK (dex BETWEEN 1 AND 30),
  con INTEGER CHECK (con BETWEEN 1 AND 30), int INTEGER CHECK (int BETWEEN 1 AND 30),
  wis INTEGER CHECK (wis BETWEEN 1 AND 30), cha INTEGER CHECK (cha BETWEEN 1 AND 30)
) STRICT;
CREATE TABLE scene (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  name TEXT NOT NULL, place INTEGER NOT NULL UNIQUE,
  map_id TEXT REFERENCES map(id) ON DELETE SET NULL,
  handout_id TEXT REFERENCES handout(id) ON DELETE SET NULL,
  -- sound ids without a foreign key, because a restore empties and refills that table
  music_id TEXT, ambience TEXT NOT NULL DEFAULT '[]',
  -- both null: leave the sound as it is
  music_volume INTEGER CHECK (music_volume BETWEEN 0 AND 100),
  ambience_volume INTEGER CHECK (ambience_volume BETWEEN 0 AND 100),
  CHECK ((music_volume IS NULL) = (ambience_volume IS NULL)),
  CHECK (music_volume IS NOT NULL OR (music_id IS NULL AND ambience = '[]'))
) STRICT;
`);
}

/**
 * Which packs of built-in sounds are on, and which were ever filled: only the first time on adds sounds. A pack
 * without a row is new to this library: see `settlePacks`.
 */
function version6(sql: DatabaseSync): void {
  sql.exec(`CREATE TABLE sound_pack (id TEXT PRIMARY KEY, is_on INTEGER NOT NULL CHECK (is_on IN (0,1)),
    is_filled INTEGER NOT NULL CHECK (is_filled IN (0,1))) STRICT`);
}

export const MIGRATIONS: readonly Migration[] = [version1, version2, version3, version4, version5, version6];

export function versionOf(sql: DatabaseSync): number {
  const value = sql.prepare('PRAGMA user_version').get()?.user_version;
  if (typeof value !== 'number') throw new Error('The database has no version.');
  return value;
}

/** Runs the missing steps, each with its new version number in one transaction. */
export function migrate(sql: DatabaseSync, migrations: readonly Migration[]): void {
  for (let version = versionOf(sql); version < migrations.length; version += 1) {
    const step = migrations[version];
    if (!step) return;
    sql.exec('BEGIN IMMEDIATE');
    try {
      step(sql);
      sql.exec(`PRAGMA user_version = ${version + 1}`); // cannot be bound; a number we counted
      sql.exec('COMMIT');
    } catch (error) {
      if (sql.isTransaction) sql.exec('ROLLBACK');
      throw error;
    }
  }
}

function hasTable(sql: DatabaseSync, name: string): boolean {
  return sql.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** False for a database from before there were sounds. */
export const hasSounds = (sql: DatabaseSync): boolean => hasTable(sql, 'sound');

/** False for a database from before there were handouts. */
export const hasHandouts = (sql: DatabaseSync): boolean => hasTable(sql, 'handout');

/** False for a database from before there were portraits. */
export const hasPortraits = (sql: DatabaseSync): boolean =>
  sql.prepare("SELECT 1 FROM pragma_table_info('token') WHERE name = 'portrait_id'").get() !== undefined;

/** False for a database that was never filled, such as after a crash during the first start. */
export function hasCampaign(sql: DatabaseSync): boolean {
  return hasTable(sql, 'campaign') && sql.prepare('SELECT 1 FROM campaign').get() !== undefined;
}
