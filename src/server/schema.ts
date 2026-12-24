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

export const MIGRATIONS: readonly Migration[] = [version1];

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

/** False for a database that was never filled, such as after a crash during the first start. */
export function hasCampaign(sql: DatabaseSync): boolean {
  const table = sql.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'campaign'").get();
  return table !== undefined && sql.prepare('SELECT 1 FROM campaign').get() !== undefined;
}
