/** Backup files, and the file steps that must survive a crash. */
import { existsSync, readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BackupInfo } from '../shared/protocol.ts';
import { quickCheck } from './campaign-check.ts';

export type BackupReason = BackupInfo['reason'];

const BACKUP_NAME =
  /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z\.(before-update|before-restore|made-by-you)\.db$/;
/** What SQLite may leave next to a database. Any of them could be replayed onto another file. */
const COMPANIONS = ['-wal', '-shm', '-journal'];

export interface Paths { dataDir: string; live: string; next: string; backups: string; tmp: string }

export function pathsIn(dataDir: string): Paths {
  return {
    dataDir, live: join(dataDir, 'campaign.db'), next: join(dataDir, 'campaign.db.new'),
    backups: join(dataDir, 'backups'), tmp: join(dataDir, 'tmp'),
  };
}

/** A folder only this user can open. */
export async function privateFolder(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

export async function flushFile(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Makes a rename in this folder last. Windows cannot open folders and does not need it. */
async function flushFolder(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const folder = await open(path, 'r');
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

export async function removeDatabase(path: string): Promise<void> {
  for (const end of ['', ...COMPANIONS]) await rm(path + end, { force: true });
}

function toInfo(name: string): BackupInfo | null {
  const [, day, h, m, s, ms, reason] = BACKUP_NAME.exec(name) ?? [];
  if (reason !== 'before-update' && reason !== 'before-restore' && reason !== 'made-by-you') return null;
  return { id: name, madeAt: `${day}T${h}:${m}:${s}.${ms}Z`, reason };
}

/** Every database in the backup folder, also one whose name was changed by hand. */
export function backupFiles(paths: Paths): string[] {
  if (!existsSync(paths.backups)) return [];
  return readdirSync(paths.backups).filter((name) => name.endsWith('.db'));
}

/** Newest first. */
export function listBackups(paths: Paths): BackupInfo[] {
  return backupFiles(paths).map(toInfo).filter((info) => info !== null)
    .sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** Writes a checked copy of the open database. Leaves nothing behind if it fails. */
export async function writeBackup(
  sql: DatabaseSync, paths: Paths, reason: BackupReason,
): Promise<BackupInfo> {
  await privateFolder(paths.backups);
  await privateFolder(paths.tmp);
  let name = '';
  const taken = new Set(listBackups(paths).map(({ madeAt }) => madeAt));
  for (let at = Date.now(); name === ''; at += 1) {
    const madeAt = new Date(at).toISOString();
    if (!taken.has(madeAt)) name = `${madeAt.replaceAll(/[:.]/g, '-')}.${reason}.db`;
  }
  const temporary = join(paths.tmp, name);
  try {
    // SQLite writes into an empty file, so the file is private from the start.
    await (await open(temporary, 'wx', 0o600)).close();
    sql.prepare('VACUUM INTO ?').run(temporary);
    const copy = new DatabaseSync(temporary, { readOnly: true });
    try {
      if (!quickCheck(copy)) throw new Error('The new backup is damaged.');
    } finally {
      copy.close();
    }
    await flushFile(temporary);
    await rename(temporary, join(paths.backups, name));
    await flushFolder(paths.backups);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined); // the first error is the one to report
    throw error;
  }
  const info = toInfo(name);
  if (!info) throw new Error('A backup got an unexpected name.');
  return info;
}

/** Keeps a copy of a closed database, and what SQLite left next to it, in a folder of its own. */
async function keepOldDatabase(paths: Paths): Promise<void> {
  const time = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const folder = join(paths.dataDir, `unreadable-${time}`);
  await privateFolder(folder);
  for (const end of ['', ...COMPANIONS]) {
    if (!existsSync(paths.live + end)) continue;
    const copy = join(folder, `campaign.db${end}`);
    await copyFile(paths.live + end, copy);
    await chmod(copy, 0o600);
    await flushFile(copy);
  }
  await flushFolder(folder);
  await flushFolder(paths.dataDir);
}

export function hasOldDatabases(paths: Paths): boolean {
  return readdirSync(paths.dataDir).some((name) => name.startsWith('unreadable-'));
}

/**
 * Puts `campaign.db.new` in place of the closed live database. `isInBackup` is false if that one
 * was too damaged for a backup.
 */
export async function putInPlace(paths: Paths, isInBackup: boolean): Promise<void> {
  const hasCompanions = COMPANIONS.some((end) => existsSync(paths.live + end));
  if (hasCompanions || (!isInBackup && existsSync(paths.live))) await keepOldDatabase(paths);
  // SQLite does not tie these files to one database and could replay them onto the new one.
  for (const end of COMPANIONS) await rm(paths.live + end, { force: true });
  await rename(paths.next, paths.live);
  await flushFolder(paths.dataDir);
}
