import assert from 'node:assert/strict';
import fs, { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { SaveFailed, StorageLost, openDb, restoreOffline } from '../../src/server/db.ts';
import type { Db, RestoreStep } from '../../src/server/db.ts';
import { MIGRATIONS, versionOf } from '../../src/server/schema.ts';
import type { Migration } from '../../src/server/schema.ts';
import { firstCampaign } from './campaign-rig.ts';
import { tempDir } from './helpers.ts';

const quiet = (): void => undefined;
const onUnix = process.platform !== 'win32';

async function folder(t: TestContext): Promise<string> {
  return join(await tempDir(t), 'data');
}
function setEdition(db: Db, edition: '2014' | '2024'): void {
  db.change((sql) => sql.prepare('UPDATE campaign SET edition = ?').run(edition));
}
const editionOf = (sql: DatabaseSync): unknown => sql.prepare('SELECT edition FROM campaign').get()?.edition;

async function open(dataDir: string, migrations?: readonly Migration[]): Promise<Db> {
  return (await openDb({ dataDir, log: quiet, migrations })).db;
}
/** Opens, looks and closes. */
async function savedEdition(dataDir: string): Promise<unknown> {
  const db = await open(dataDir);
  try {
    return editionOf(db.sql);
  } finally {
    db.close();
  }
}

// ---- Opening

test('files are private, settings are safe, and a second copy of the app is told so', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  const setting = (name: string): unknown => Object.values(db.sql.prepare(`PRAGMA ${name}`).get() ?? {})[0];
  assert.deepEqual(['journal_mode', 'synchronous', 'foreign_keys', 'trusted_schema', 'locking_mode'].map(setting),
    ['wal', 2, 1, 0, 'exclusive']);
  await db.backup('made-by-you');
  if (onUnix) {
    const modeOf = async (...path: string[]): Promise<number> => (await stat(join(dataDir, ...path))).mode & 0o777;
    for (const path of [[], ['tmp'], ['backups']]) assert.equal(await modeOf(...path), 0o700, path.join());
    const files = ['campaign.db', 'campaign.db-wal', join('backups', db.backups()[0]?.id ?? '')];
    for (const file of files) assert.equal(await modeOf(file), 0o600, file);
  }
  await writeFile(join(dataDir, 'tmp', 'upload'), 'x');
  await assert.rejects(open(dataDir), /The saved campaign is in use\. The app may already be open/);
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), ['upload'], 'the running app keeps its files');
  db.close();
  (await open(dataDir)).close();
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
});

test('a change is all or nothing', async (t) => {
  const db = await firstCampaign(await folder(t));
  t.after(() => db.close());
  assert.throws(() => db.change((sql) => {
    sql.exec("UPDATE campaign SET edition = '2014'");
    throw new Error('stop');
  }), /stop/);
  assert.equal(editionOf(db.sql), '2024');
  assert.throws(() => db.change((sql) => sql.exec("UPDATE campaign SET edition = '1974'")), /CHECK/);
  assert.equal(db.storageFailed, false, 'a mistake in the app is not a full disk');
  db.sql.exec(`PRAGMA max_page_count = ${db.sql.prepare('PRAGMA page_count').get()?.page_count}`);
  assert.throws(() => db.change((sql) => {
    sql.exec("UPDATE campaign SET edition = '2014'");
    sql.exec('CREATE TABLE big (x)');
    sql.prepare('INSERT INTO big VALUES (?)').run(new Uint8Array(100_000));
  }), SaveFailed);
  assert.equal(db.storageFailed, true);
  assert.equal(editionOf(db.sql), '2024');
  setEdition(db, '2014');
  assert.equal(db.storageFailed, false);
});

test('a damaged campaign stops the start with advice, and is left alone', async (t) => {
  const dataDir = await folder(t);
  await mkdir(dataDir);
  const nonsense = 'not a database '.repeat(500);
  await writeFile(join(dataDir, 'campaign.db'), nonsense);
  await writeFile(join(dataDir, 'campaign.db-wal'), 'old changes');
  await assert.rejects(open(dataDir), /could not be read\. Nothing was deleted\. .*npm start -- --restore latest/);
  assert.equal(await readFile(join(dataDir, 'campaign.db'), 'utf8'), nonsense);
  assert.equal(await readFile(join(dataDir, 'campaign.db-wal'), 'utf8'), 'old changes');
});

// ---- Updates

const addColumn: Migration = (sql) => sql.exec('ALTER TABLE campaign ADD COLUMN extra TEXT');

test('an update makes a backup first; a failing one changes nothing', async (t) => {
  const dataDir = await folder(t);
  const first = await firstCampaign(dataDir);
  setEdition(first, '2014');
  first.close();

  const failing: Migration = (sql) => {
    addColumn(sql);
    sql.exec("UPDATE campaign SET edition = '2024'");
    throw new Error('oops');
  };
  await assert.rejects(open(dataDir, [...MIGRATIONS, failing]), /could not be updated\. It was left as it was/);
  const same = await open(dataDir);
  assert.deepEqual([versionOf(same.sql), editionOf(same.sql)], [MIGRATIONS.length, '2014']);
  assert.throws(() => same.sql.prepare('SELECT extra FROM campaign'));
  assert.equal(same.backups()[0]?.reason, 'before-update');
  same.close();

  const lines: string[] = [];
  const { db, isNew } = await openDb({ dataDir, log: (line) => lines.push(line), migrations: [...MIGRATIONS, addColumn] });
  assert.deepEqual([isNew, versionOf(db.sql), editionOf(db.sql)], [false, MIGRATIONS.length + 1, '2014']);
  const backups = db.backups();
  assert.equal(backups.length, 2);
  assert.deepEqual(lines, [`Updating saved data. Backup made: data/backups/${backups[0]?.id}`]);
  await db.restore(backups[0]?.id ?? '');
  assert.equal(versionOf(db.sql), MIGRATIONS.length + 1, 'an old backup is updated when it is restored');
  db.close();
  await assert.rejects(open(dataDir), /made by a newer version of the app\. Update the app/);
});

test('without a backup nothing is updated', async (t) => {
  const dataDir = await folder(t);
  (await firstCampaign(dataDir)).close();
  await writeFile(join(dataDir, 'backups'), 'in the way');
  await assert.rejects(open(dataDir, [...MIGRATIONS, addColumn]),
    /^Error: Could not make a backup, so nothing was updated\. Free some disk space and start again\.$/);
  const db = await open(dataDir);
  assert.equal(versionOf(db.sql), MIGRATIONS.length);
  db.close();
});

// ---- Backups

test('backups are listed newest first, and one that fails leaves nothing behind', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  t.after(() => db.close());
  assert.deepEqual(db.backups(), []);
  const made = [];
  for (let i = 0; i < 3; i += 1) made.push(await db.backup('made-by-you'));
  await writeFile(join(dataDir, 'backups', 'notes.txt'), 'mine');
  assert.deepEqual(db.backups(), made.toReversed());
  assert.match(made[0]?.id ?? '', /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.made-by-you\.db$/);
  assert.equal(new Date(made[0]?.madeAt ?? '').toISOString(), made[0]?.madeAt);
  await rename(join(dataDir, 'backups'), join(dataDir, 'away'));
  await writeFile(join(dataDir, 'backups'), 'in the way');
  await assert.rejects(db.backup('made-by-you'), SaveFailed);
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
});

test('pictures of the live data and of every backup are in use', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  t.after(() => db.close());
  const old = db.sql.prepare('SELECT picture_id, grid_id FROM map').get();
  await db.backup('made-by-you');
  db.change((sql) => sql.exec("UPDATE map SET picture_id = 'new-picture', grid_id = 'new-grid'"));
  assert.deepEqual(db.filesInUse(), {
    pictureIds: new Set(['new-picture', old?.picture_id]), gridIds: new Set(['new-grid', old?.grid_id]),
    soundIds: new Set(),
  });
  const bad = join(dataDir, 'backups', 'renamed by hand.db');
  await writeFile(bad, 'broken');
  assert.equal(db.filesInUse(), null, 'a backup that cannot be read may need any picture');
  await rm(bad);
  assert.ok(db.filesInUse());
  await mkdir(join(dataDir, 'unreadable-2026'));
  assert.equal(db.filesInUse(), null);
});

// ---- Restore while running

test('a restore brings the campaign back and keeps the current one', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  t.after(() => db.close());
  const before = db.sql;
  const { id } = await db.backup('made-by-you');
  setEdition(db, '2014');
  await db.restore(id);
  assert.notEqual(db.sql, before);
  assert.equal(editionOf(db.sql), '2024');
  const [newest] = db.backups();
  assert.equal(newest?.reason, 'before-restore');
  await db.restore(newest.id);
  assert.equal(editionOf(db.sql), '2014');
  await assert.rejects(db.restore('../campaign.db'), /no such backup/);
  await assert.rejects(open(dataDir), /in use/, 'the new database is locked too');
});

test('a backup that is not whole is refused, and nothing changes', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir, { col: 1, row: 1 });
  t.after(() => db.close());
  const { id } = await db.backup('made-by-you');
  const file = join(dataDir, 'backups', id);
  const good = await readFile(file);
  setEdition(db, '2014');
  const spoil = [
    "UPDATE map SET revealed = x'00'", 'UPDATE map SET revealed = NULL', "UPDATE map SET picture_id = '../../etc'",
    'UPDATE map SET cols = 41', 'UPDATE map SET cell_w = 1', 'UPDATE map SET centre_x = 0.25', 'UPDATE map SET scale = 3',
    'UPDATE map SET tile_px = 47', 'UPDATE map SET grid_id = NULL', 'UPDATE placement SET col = 40',
    "UPDATE token SET size = 'vast'", "UPDATE token SET conditions = '[\"happy\"]'", "UPDATE token SET art = '../x'",
    "UPDATE token SET name = 'other'", "UPDATE campaign SET table_map_id = NULL",
    "PRAGMA foreign_keys = OFF; DELETE FROM map", 'DELETE FROM campaign', 'PRAGMA user_version = 9',
  ];
  for (const change of spoil) {
    await writeFile(file, good);
    const copy = new DatabaseSync(file);
    copy.exec(change);
    copy.close();
    await assert.rejects(db.restore(id), Error, change);
  }
  await writeFile(file, 'broken');
  await assert.rejects(db.restore(id));
  await writeFile(file, good);
  const pictures = join(dataDir, 'pictures');
  const [picture = ''] = await readdir(pictures);
  for (const name of await readdir(join(pictures, picture))) {
    await rename(join(pictures, picture, name), join(dataDir, 'aside'));
    await assert.rejects(db.restore(id), /a picture file is missing/, name);
    await rename(join(dataDir, 'aside'), join(pictures, picture, name));
  }
  assert.equal(editionOf(db.sql), '2014');
  assert.equal(db.backups().length, 1, 'no backup was made for a restore that never began');
  assert.ok(!(await readdir(dataDir)).some((name) => name.startsWith('campaign.db.new')));
  await db.restore(id);
  assert.equal(editionOf(db.sql), '2024');
});

test('if the file cannot be put in place the old one is opened again; if neither opens, the app is told', async (t) => {
  const dataDir = await folder(t);
  (await firstCampaign(dataDir)).close();
  let atClosed = quiet as () => void | Promise<void>;
  const { rmSync, writeFileSync } = await import('node:fs');
  const { db } = await openDb({
    dataDir, log: quiet, onRestoreStep: (step: RestoreStep) => { if (step === 'closed') void atClosed(); },
  });
  const { id } = await db.backup('made-by-you');
  setEdition(db, '2014');
  atClosed = () => rmSync(join(dataDir, 'campaign.db.new'));
  await assert.rejects(db.restore(id), /ENOENT/);
  assert.equal(editionOf(db.sql), '2014');
  setEdition(db, '2014');
  atClosed = () => {
    rmSync(join(dataDir, 'campaign.db.new'));
    writeFileSync(join(dataDir, 'campaign.db'), 'broken'.repeat(1000));
  };
  await assert.rejects(db.restore(id), StorageLost);
});

const failure = (code: string): Error => Object.assign(new Error(code), { code, syscall: 'test' });

test('a restore is done once the file is in place, even if the folder cannot be flushed', { skip: !onUnix }, async (t) => {
  const dataDir = await folder(t);
  (await firstCampaign(dataDir)).close();
  const lines: string[] = [];
  const log = (line: string): void => void lines.push(line);
  const { db } = await openDb({ dataDir, log });
  const { id } = await db.backup('made-by-you');
  setEdition(db, '2014');
  const real = fs.open;
  const open = t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) =>
    (args[0] === dataDir ? Promise.reject(failure('EIO')) : real(...args)));
  syncBuiltinESMExports();
  try {
    await db.restore(id);
    assert.equal(editionOf(db.sql), '2024');
    setEdition(db, '2014');
    db.close();
    await restoreOffline(dataDir, id, { log });
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await savedEdition(dataDir), '2024');
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /was replaced, but .*: EIO$/);
});

test('a file that another program holds for a moment is renamed a little later', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  t.after(() => db.close());
  const real = fs.rename;
  const codes = ['EBUSY', 'EPERM', 'EACCES'];
  const held = [...codes];
  const mocked = t.mock.method(fs, 'rename', (from: string, to: string) => {
    const code = held.shift();
    return code === undefined ? real(from, to) : Promise.reject(failure(code));
  });
  syncBuiltinESMExports();
  try {
    const { id } = await db.backup('made-by-you');
    setEdition(db, '2014');
    let renames = 0;
    mocked.mock.mockImplementation((from: string, to: string) => {
      renames += to.endsWith('campaign.db') ? 1 : 0;
      return to.endsWith('campaign.db') && renames <= codes.length
        ? Promise.reject(failure(codes[renames - 1] ?? '')) : real(from, to);
    });
    await db.restore(id);
    assert.equal(renames, codes.length + 1);
    assert.equal(editionOf(db.sql), '2024');
    mocked.mock.mockImplementation(() => Promise.reject(failure('ENOSPC')));
    const before = mocked.mock.callCount();
    await assert.rejects(db.backup('made-by-you'), SaveFailed);
    assert.equal(mocked.mock.callCount() - before, 1, 'other errors are not tried again');
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a backup whose names have invisible characters, as older versions allowed, can be restored', async (t) => {
  const db = await firstCampaign(await folder(t), { col: 1, row: 1 });
  t.after(() => db.close());
  db.change((sql) => sql.exec("UPDATE map SET name = 'Ca' || char(8203) || 've'"));
  const { id } = await db.backup('made-by-you');
  await db.restore(id);
});

// ---- Restore with the flag

test('the flag refuses while the app runs, and changes nothing', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  await assert.rejects(restoreOffline(dataDir, 'latest'), /There is no backup to restore/);
  const { id } = await db.backup('made-by-you');
  setEdition(db, '2014');
  const before = await readdir(dataDir, { recursive: true });
  await assert.rejects(restoreOffline(dataDir, 'latest'), /The app is running\. Stop it first/);
  assert.deepEqual(await readdir(dataDir, { recursive: true }), before);
  assert.equal(editionOf(db.sql), '2014');
  db.close();
  for (const which of ['nope', '../campaign.db', `backups/${id}`]) {
    await assert.rejects(restoreOffline(dataDir, which), new RegExp(`no backup with that name.*\n${id.replaceAll('.', '\\.')}$`));
  }
});

test('latest skips backups of a restore, so running it twice does not undo it', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  await db.backup('made-by-you');
  setEdition(db, '2014');
  db.close();
  await restoreOffline(dataDir, 'latest');
  assert.equal(await savedEdition(dataDir), '2024');
  await restoreOffline(dataDir, 'latest');
  assert.equal(await savedEdition(dataDir), '2024');
  const again = await open(dataDir);
  const { id } = again.backups().findLast((b) => b.reason === 'before-restore') ?? { id: '' };
  again.close();
  await restoreOffline(dataDir, id);
  assert.equal(await savedEdition(dataDir), '2014', 'a name works for any backup');
});

test('changes left in a -wal file go into the backup, not onto the restored campaign', async (t) => {
  const running = await folder(t);
  const db = await firstCampaign(running);
  await db.backup('made-by-you');
  setEdition(db, '2014');
  const crashed = await folder(t);
  await cp(running, crashed, { recursive: true }); // as a power cut would leave it
  db.close();
  assert.ok((await stat(join(crashed, 'campaign.db-wal'))).size > 0);
  await restoreOffline(crashed, 'latest');
  assert.ok(!(await readdir(crashed)).includes('campaign.db-wal'));
  assert.equal(await savedEdition(crashed), '2024');
  const after = await open(crashed);
  const kept = new DatabaseSync(join(crashed, 'backups', after.backups()[0]?.id ?? ''), { readOnly: true });
  assert.equal(editionOf(kept), '2014');
  kept.close();
  after.close();
});

test('a damaged campaign is kept in its own folder, with its -wal file', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  await db.backup('made-by-you');
  db.close();
  await writeFile(join(dataDir, 'campaign.db'), 'broken'.repeat(1000));
  await writeFile(join(dataDir, 'campaign.db-wal'), 'old changes');
  await restoreOffline(dataDir, 'latest');
  assert.equal(await savedEdition(dataDir), '2024');
  const kept = (await readdir(dataDir)).filter((name) => name.startsWith('unreadable-'));
  assert.equal(kept.length, 1);
  assert.equal(await readFile(join(dataDir, kept[0] ?? '', 'campaign.db'), 'utf8'), 'broken'.repeat(1000));
  assert.equal(await readFile(join(dataDir, kept[0] ?? '', 'campaign.db-wal'), 'utf8'), 'old changes');

  await rm(join(dataDir, 'campaign.db'));
  await restoreOffline(dataDir, 'latest'); // also when the file is gone
  assert.equal(await savedEdition(dataDir), '2024');
});

test('a disk that cannot be read is not taken for damage', { skip: !onUnix || process.getuid?.() === 0 }, async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  await db.backup('made-by-you');
  db.close();
  const { chmod } = await import('node:fs/promises');
  await chmod(join(dataDir, 'campaign.db'), 0o000);
  await assert.rejects(restoreOffline(dataDir, 'latest'));
  assert.ok(!(await readdir(dataDir)).some((name) => name.startsWith('unreadable-')));
});
