/** Turns a closed campaign into one that an older version of the app left behind. */
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate, MIGRATIONS } from '../../src/server/schema.ts';

/** The same rows in a database of that version, without what it did not know yet. */
export async function makeOlder(dataDir: string, version: number): Promise<void> {
  const path = join(dataDir, 'campaign.db');
  await rename(path, `${path}.now`);
  const old = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  migrate(old, MIGRATIONS.slice(0, version));
  old.prepare('ATTACH ? AS now').run(`${path}.now`);
  for (const { name, sql } of old.prepare("SELECT name, sql FROM main.sqlite_schema WHERE type = 'table'").all()) {
    const columns = old.prepare(`PRAGMA main.table_info(${name})`).all().map((column) => column.name).join();
    old.exec(`DELETE FROM main.${name}; INSERT INTO main.${name} (${columns}) SELECT ${columns} FROM now.${name}
      ${String(sql).includes('WITHOUT ROWID') ? '' : 'ORDER BY rowid'}`);
  }
  old.close();
  await rm(`${path}.now`);
}
