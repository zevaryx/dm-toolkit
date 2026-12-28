/**
 * The child process that opens a stranger's campaign file first. It reads the header and tries the
 * rows in a database in memory, answers once, and is then killed by campaign-import.ts.
 */
import { open } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { checkRows } from './campaign-check.ts';
import { FileRefused, insertRows, readHeader } from './campaign-file.ts';
import { migrate, MIGRATIONS } from './schema.ts';

export type FileJobReply =
  | { ok: true; maps: number; tokens: number; handouts: number; scenes: number }
  | { ok: false; error: FileRefused['code'] };

async function check(path: string): Promise<FileJobReply> {
  const file = await open(path, 'r');
  const { header } = await readHeader(file);
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY');
  migrate(sql, MIGRATIONS.slice(0, header.schema));
  insertRows(sql, header);
  migrate(sql, MIGRATIONS);
  checkRows(sql);
  const count = (table: 'map' | 'token' | 'handout' | 'scene'): number =>
    Number(sql.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
  return { ok: true, maps: count('map'), tokens: count('token'), handouts: count('handout'), scenes: count('scene') };
}

process.umask(0o077);
// The app is gone.
process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
process.once('message', (path: string) => {
  void check(path)
    // Whatever went wrong while its values were used, the file is to blame.
    .catch((error: unknown): FileJobReply => ({ ok: false, error: error instanceof FileRefused ? error.code : 'damaged' }))
    .then((reply) => process.send?.(reply));
});
