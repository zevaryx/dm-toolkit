/** The one database: opening, updating, transactions, backup and restore. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, copyFile, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BackupInfo } from '../shared/protocol.ts';
import {
  backupFiles, hasOldDatabases, listBackups, pathsIn, privateFolder,
  putInPlace, removeDatabase, writeBackup,
} from './backup-files.ts';
import type { BackupReason, Paths } from './backup-files.ts';
import { checkCampaign, checkSounds, quickCheck } from './campaign-check.ts';
import { flushFile } from './files.ts';
import { Unreadable } from './rows.ts';
import { hasCampaign, hasHandouts, hasPortraits, hasSounds, migrate, MIGRATIONS, versionOf } from './schema.ts';
import type { Migration } from './schema.ts';
import { copySounds } from './sound-library.ts';

export type { BackupReason } from './backup-files.ts';

/** The disk did not take the change, and nothing was changed. */
export class SaveFailed extends Error {}
/** The one that was to be made before something takes the place of the campaign. Nothing was changed. */
export class BackupFailed extends SaveFailed {}
/** The restore ended with no database that can be used. The app cannot go on. */
export class StorageLost extends Error {}

/** For tests: called after each step of a restore or an import. */
export type RestoreStep = 'copied' | 'checked' | 'backed-up' | 'closed' | 'replaced';
type OnStep = (step: RestoreStep) => void;

export interface FilesInUse { pictureIds: Set<string>; gridIds: Set<string>; soundIds: Set<string> }

export interface Db {
  /** The open database. Replaced by restore, so never keep a reference. */
  readonly sql: DatabaseSync;
  /** One BEGIN IMMEDIATE..COMMIT. Rolls back if `work` throws. A disk error becomes SaveFailed. */
  change<T>(work: (sql: DatabaseSync) => T): T;
  /** True from a SaveFailed until the next change that was written. */
  readonly storageFailed: boolean;
  /** Newest first. */
  backups(): BackupInfo[];
  backup(reason: BackupReason): Promise<BackupInfo>;
  /** `id` must be in backups(). Even when it rejects, `sql` may be a new one. */
  restore(id: string): Promise<void>;
  /**
   * Puts a new database, which `build` fills from nothing, in place of the live one, in the way of a
   * restore: checked first, and with a backup. `build` makes the tables too and must leave `live` as
   * it is. `mayCommit` is called right before the swap and may throw. As for `restore` if it rejects.
   */
  replaceWith(reason: 'before-import', build: Build, mayCommit?: () => void): Promise<void>;
  /** Files named by the live data or any backup. Null if one of them cannot be read. */
  filesInUse(): FilesInUse | null;
  close(): void;
}

/** Fills the database that will be the live one. */
type Build = (next: DatabaseSync, live: DatabaseSync) => void;

const BUSY = 5;
const CORRUPT = 11;
const NOT_A_DATABASE = 26;
/** Perm, busy, locked, no memory, read-only, I/O, corrupt, full, cannot open, not a database. */
const DISK_ERRORS = new Set([3, BUSY, 6, 7, 8, 10, CORRUPT, 13, 14, NOT_A_DATABASE]);

const NEWER = 'The saved campaign was made by a newer version of the app. Update the app and start again.';
const NO_BACKUP =
  'Could not make a backup, so nothing was updated. Free some disk space and start again.';

/** SQLite's main result code, or null for any other error. */
function sqliteCode(error: unknown): number | null {
  return error instanceof Error && 'errcode' in error && typeof error.errcode === 'number'
    ? error.errcode & 0xff
    : null;
}
function isDamage(error: unknown): boolean {
  const code = sqliteCode(error);
  return error instanceof Unreadable || code === CORRUPT || code === NOT_A_DATABASE;
}

/**
 * After a crash there is a -wal file. Opening a damaged database uses it up, so both files are
 * remembered and can be put back as they were. Together they are a few MB at most.
 */
function rememberCrash(path: string): () => void {
  const files = [path, `${path}-wal`];
  if (!files.every((file) => existsSync(file))) return () => undefined;
  const contents = files.map((file) => readFileSync(file));
  return () => files.forEach((file, i) => writeFileSync(file, contents[i] ?? '', { mode: 0o600 }));
}

/** Opens and locks the live database. Throws Unreadable if, and only if, its content is damaged. */
function openLive(path: string): DatabaseSync {
  const putBack = rememberCrash(path);
  const sql = new DatabaseSync(path);
  try {
    sql.exec('PRAGMA locking_mode = EXCLUSIVE'); // before anything else, so that no -shm is made
    sql.exec('PRAGMA journal_mode = WAL');
    sql.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF');
    sql.exec('BEGIN IMMEDIATE; COMMIT'); // takes the lock now, and keeps it
    if (!quickCheck(sql)) throw new Unreadable(new Error('quick_check failed'));
    return sql;
  } catch (error) {
    sql.close();
    if (!isDamage(error)) throw error;
    putBack();
    throw error instanceof Unreadable ? error : new Unreadable(error);
  }
}

/** Moves everything into the main file. False if SQLite could not. */
function checkpoint(sql: DatabaseSync): boolean {
  return sql.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0;
}

function writesSoFar(sql: DatabaseSync): unknown {
  return sql.prepare('SELECT total_changes() AS n').get()?.n;
}

// ---- Opening

async function update(
  sql: DatabaseSync, paths: Paths, migrations: readonly Migration[], log: (line: string) => void,
): Promise<void> {
  const version = versionOf(sql);
  if (version > migrations.length) throw new Error(NEWER);
  if (version === migrations.length) return;
  if (version > 0 && hasCampaign(sql)) {
    const { id } = await writeBackup(sql, paths, 'before-update').catch((error: unknown) => {
      throw new Error(NO_BACKUP, { cause: error });
    });
    log(`Updating saved data. Backup made: data/backups/${id}`);
  }
  try {
    migrate(sql, migrations);
  } catch (error) {
    throw new Error('The saved campaign could not be updated. It was left as it was, and nothing was lost.',
      { cause: error });
  }
}

export async function openDb(o: {
  dataDir: string; log(line: string): void;
  /** Tests pass a longer list. */
  migrations?: readonly Migration[];
  onRestoreStep?: OnStep;
}): Promise<{ db: Db; isNew: boolean }> {
  const paths = pathsIn(o.dataDir);
  const migrations = o.migrations ?? MIGRATIONS;
  await privateFolder(paths.dataDir);
  // SQLite gives its other files the mode of this one.
  await (await open(paths.live, 'a', 0o600)).close();
  await chmod(paths.live, 0o600);
  let sql: DatabaseSync;
  try {
    sql = openLive(paths.live);
  } catch (error) {
    if (sqliteCode(error) !== BUSY) throw error;
    throw new Error('The saved campaign is in use. The app may already be open in another window. ' +
      'Close it, then start again.', { cause: error });
  }
  try {
    // Only now is it certain that no other copy of the app is using these.
    await removeDatabase(paths.next);
    await rm(paths.tmp, { recursive: true, force: true });
    await privateFolder(paths.tmp);
    await update(sql, paths, migrations, o.log);
    const isNew = !hasCampaign(sql);
    return { db: createDb(sql, paths, migrations, o), isNew };
  } catch (error) {
    sql.close();
    throw error;
  }
}

function createDb(
  first: DatabaseSync, paths: Paths, migrations: readonly Migration[],
  { log, onRestoreStep: onStep = () => undefined }: { log(line: string): void; onRestoreStep?: OnStep },
): Db {
  let sql = first;
  let storageFailed = false;

  function rollBack(): void {
    if (!sql.isTransaction) return;
    try {
      sql.exec('ROLLBACK');
    } catch {
      // Tried again before the next change. The error that led here is the one to report.
    }
  }

  function change<T>(work: (sql: DatabaseSync) => T): T {
    rollBack(); // only if an earlier one failed
    try {
      sql.exec('BEGIN IMMEDIATE');
      const before = writesSoFar(sql);
      const result = work(sql);
      const wrote = writesSoFar(sql) !== before;
      sql.exec('COMMIT');
      if (wrote) storageFailed = false;
      return result;
    } catch (error) {
      rollBack();
      if (!DISK_ERRORS.has(sqliteCode(error) ?? 0)) throw error;
      storageFailed = true;
      throw new SaveFailed('The change could not be saved.', { cause: error });
    }
  }

  async function backup(reason: BackupReason): Promise<BackupInfo> {
    try {
      return await writeBackup(sql, paths, reason);
    } catch (error) {
      throw new SaveFailed('The backup could not be made.', { cause: error });
    }
  }

  /** The way of a restore and of an import. `base` is the file that the new database starts as. */
  async function swap(
    reason: BackupReason, base: string | null, build: Build, mayCommit: () => void = () => undefined,
  ): Promise<void> {
    try {
      await prepareNext(paths, base, (next) => build(next, sql), migrations, onStep);
      await backup(reason).catch((error: unknown) => {
        throw new BackupFailed('The backup could not be made.', { cause: error });
      });
      onStep('backed-up');
      if (!checkpoint(sql)) throw new SaveFailed('The current data could not be written.');
      mayCommit();
    } catch (error) {
      await removeDatabase(paths.next).catch(() => undefined); // removed at the next start if not now
      throw error;
    }
    let failure: unknown = null;
    try {
      sql.close();
      onStep('closed');
      await putInPlace(paths, true, log);
      onStep('replaced');
    } catch (error) {
      failure = error;
    }
    try {
      sql = openLive(paths.live);
    } catch (error) {
      throw new StorageLost('The saved campaign could not be opened again after it was replaced. ' +
        'Nothing was deleted. Start the app again.', { cause: error });
    }
    if (failure !== null) {
      await removeDatabase(paths.next).catch(() => undefined); // as above
      throw failure;
    }
    storageFailed = false;
  }

  async function restore(id: string): Promise<void> {
    if (!listBackups(paths).some((b) => b.id === id)) throw new Error('There is no such backup.');
    await swap('before-restore', join(paths.backups, id), (next, live) => updateBackup(next, live, migrations));
  }

  return {
    get sql() {
      return sql;
    },
    get storageFailed() {
      return storageFailed;
    },
    change, backup, restore,
    replaceWith: (reason, build, mayCommit) => swap(reason, null, build, mayCommit),
    backups: () => listBackups(paths),
    filesInUse: () => filesInUse(sql, paths),
    close: () => sql.close(),
  };
}

function filesInUse(live: DatabaseSync, paths: Paths): FilesInUse | null {
  const pictureIds = new Set<string>();
  const gridIds = new Set<string>();
  const soundIds = new Set<string>();
  function addFrom(sql: DatabaseSync): void {
    for (const row of sql.prepare('SELECT picture_id, grid_id FROM map').all()) {
      if (typeof row.picture_id === 'string') pictureIds.add(row.picture_id);
      if (typeof row.grid_id === 'string') gridIds.add(row.grid_id);
    }
    if (hasHandouts(sql)) {
      for (const row of sql.prepare('SELECT picture_id FROM handout').all()) {
        if (typeof row.picture_id === 'string') pictureIds.add(row.picture_id);
      }
    }
    if (hasPortraits(sql)) {
      for (const row of sql.prepare('SELECT portrait_id FROM token').all()) {
        if (typeof row.portrait_id === 'string') pictureIds.add(row.portrait_id);
      }
    }
    if (!hasSounds(sql)) return;
    for (const { ref } of sql.prepare("SELECT ref FROM sound WHERE source = 'file'").all()) {
      if (typeof ref === 'string') soundIds.add(ref);
    }
  }
  if (hasOldDatabases(paths)) return null; // nobody knows which files those name
  try {
    addFrom(live);
    for (const name of backupFiles(paths)) {
      const sql = new DatabaseSync(join(paths.backups, name), { readOnly: true });
      try {
        addFrom(sql);
      } finally {
        sql.close();
      }
    }
  } catch {
    return null; // a file that cannot be read may name any file
  }
  return { pictureIds, gridIds, soundIds };
}

// ---- Restoring

/**
 * With --restore the live data may still be of an older version. It is only read, so temporary tables
 * stand in for what the newer ones add: a column for its sounds in version 3, and the packs in version 6.
 */
function readAsNewest(sql: DatabaseSync): void {
  const version = versionOf(sql);
  if (version >= 6) return;
  sql.exec('PRAGMA temp_store = MEMORY; CREATE TEMP TABLE sound_pack (id TEXT, is_on INTEGER, is_filled INTEGER)');
  if (version === 2) sql.exec('CREATE TEMP TABLE sound AS SELECT *, 0 AS on_table FROM main.sound ORDER BY rowid');
}

function hasGoodSounds(sql: DatabaseSync): boolean {
  try {
    readAsNewest(sql);
    checkSounds(sql);
    return true;
  } catch {
    return false; // damaged, or from before there were sounds
  }
}

/**
 * Brings the copy of a backup up to date. The sounds belong to the app, not to the campaign, so
 * those in `live` replace the backup's if they can be read. Which packs are on comes from the backup.
 */
function updateBackup(next: DatabaseSync, live: DatabaseSync | null, migrations: readonly Migration[]): void {
  if (versionOf(next) > migrations.length) throw new Error(NEWER);
  migrate(next, migrations);
  if (live && hasGoodSounds(live)) copySounds(live, next);
}

/** Step 1: `campaign.db.new`, built, checked and flushed, all in one file. It starts as `base`, or empty. */
async function prepareNext(
  paths: Paths, base: string | null, build: (next: DatabaseSync) => void, migrations: readonly Migration[],
  onStep: OnStep,
): Promise<void> {
  await removeDatabase(paths.next);
  if (base === null) await (await open(paths.next, 'wx', 0o600)).close();
  else await copyFile(base, paths.next);
  await chmod(paths.next, 0o600);
  onStep('copied');
  const sql = new DatabaseSync(paths.next);
  try {
    sql.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF');
    build(sql);
    if (versionOf(sql) !== migrations.length) throw new Error('The new database has the wrong version.');
    await checkCampaign(sql, paths.dataDir);
    if (!checkpoint(sql)) throw new Error('The new database could not be written.');
    sql.exec('PRAGMA journal_mode = DELETE');
  } finally {
    sql.close();
  }
  await flushFile(paths.next);
  onStep('checked');
}

/** The live database for the flag. Null if it is missing or damaged; any other trouble throws. */
function openForRestore(paths: Paths): DatabaseSync | null {
  if (!existsSync(paths.live)) return null;
  try {
    return openLive(paths.live);
  } catch (error) {
    if (error instanceof Unreadable) return null;
    if (sqliteCode(error) !== BUSY) throw error;
    throw new Error('The app is running. Stop it first, then try again. Nothing was changed.',
      { cause: error });
  }
}

/**
 * Keeps the app from starting on this data until `release`, for work on the other files. Null if a
 * running app has it. Damaged data does not matter here, since no app runs on it.
 */
export function lockOffline(dataDir: string): { release(): void } | null {
  const { live } = pathsIn(dataDir);
  if (!existsSync(live)) return { release: () => undefined };
  try {
    const sql = openLive(live);
    return { release: () => sql.close() };
  } catch (error) {
    if (sqliteCode(error) === BUSY) return null;
    if (error instanceof Unreadable) return { release: () => undefined };
    throw error;
  }
}

/** True once the current data is in a backup. False if it is too damaged for one. */
async function backUpCurrent(sql: DatabaseSync, paths: Paths): Promise<boolean> {
  try {
    if (hasCampaign(sql)) await writeBackup(sql, paths, 'before-restore');
    return checkpoint(sql);
  } catch (error) {
    if (isDamage(error)) return false;
    throw new Error('Could not make a backup of the current data, so nothing was restored. ' +
      'Free some disk space and try again.', { cause: error });
  }
}

/** For the --restore flag. `which` is 'latest' or a file name from the list of backups. */
export async function restoreOffline(
  dataDir: string, which: string,
  { log = () => undefined, onStep = () => undefined }: { log?(line: string): void; onStep?: OnStep } = {},
): Promise<void> {
  const paths = pathsIn(dataDir);
  const all = listBackups(paths);
  // Skipping these means that running it twice does not undo it.
  const chosen = which === 'latest'
    ? all.find((b) => b.reason !== 'before-restore')
    : all.find((b) => b.id === which);
  if (!chosen) {
    throw new Error(which === 'latest' || all.length === 0
      ? 'There is no backup to restore. Nothing was changed.'
      : `There is no backup with that name. Nothing was changed. The backups are:\n${all.map((b) => b.id).join('\n')}`);
  }
  let sql = openForRestore(paths);
  try {
    const live = sql;
    await prepareNext(paths, join(paths.backups, chosen.id), (next) => updateBackup(next, live, MIGRATIONS), MIGRATIONS, onStep);
    const isSafe = sql !== null && (await backUpCurrent(sql, paths));
    sql?.close();
    sql = null;
    onStep('backed-up');
    onStep('closed');
    await putInPlace(paths, isSafe, log);
    onStep('replaced');
  } catch (error) {
    await removeDatabase(paths.next).catch(() => undefined); // removed at the next start if not now
    throw error;
  } finally {
    sql?.close();
  }
}
