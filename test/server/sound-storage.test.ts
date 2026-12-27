/** The library in the database, and its files, through updates, backups and restores. */
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDb, restoreOffline, SaveFailed } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import { migrate, MIGRATIONS, versionOf } from '../../src/server/schema.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import type { SoundFiles } from '../../src/server/sound-files.ts';
import { SoundRefused } from '../../src/server/sound-format.ts';
import { addSound, addStarters, deleteSound, readSettings, readSounds, setGroupVolume, setOnTable } from '../../src/server/sound-library.ts';
import type { SoundSource } from '../../src/server/sound-library.ts';
import { STARTER_SOUNDS } from '../../src/server/starter-sounds.ts';
import { campaignRig, firstCampaign, ok } from './campaign-rig.ts';
import { join6, openDm, startApp, tempDir } from './helpers.ts';
import { filesIn } from './pictures-helpers.ts';
import { MARKER, realSound, wav } from './sound-samples.ts';

const never = new AbortController().signal;
const onUnix = process.platform !== 'win32';
const names = (sql: DatabaseSync): string[] => readSounds(sql).map((s) => s.name);
const fileSource = (fileId: string): SoundSource => ({ kind: 'file', fileId, format: 'wav', durationMs: 100 });
const addTo = (db: Db, name: string, fileId = 'f'.repeat(22)): string =>
  db.change((sql) => addSound(sql, { name, group: 'music', tags: ['a'], source: fileSource(fileId) }));

async function folder(t: TestContext): Promise<string> {
  return join(await tempDir(t), 'data');
}

// ---- Updates and restores

test('a version 1 campaign is backed up, updated and gets the starter sounds once', async (t) => {
  const root = await tempDir(t);
  const dataDir = join(root, 'data');
  const { db: old } = await openDb({ dataDir, log: () => undefined, migrations: MIGRATIONS.slice(0, 1) });
  const whole = join(root, 'whole');
  const current = await firstCampaign(whole, { col: 1, row: 1 });
  // The same rows, in a database of version 1.
  for (const table of ['campaign', 'map', 'token', 'placement']) {
    const rows = current.sql.prepare(`SELECT * FROM ${table}`).all();
    old.change((sql) => {
      sql.exec('PRAGMA defer_foreign_keys = ON');
      for (const row of rows) {
        const columns = Object.keys(row);
        sql.prepare(`INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => '?').join()})`).run(...Object.values(row));
        if (table === 'campaign') sql.prepare('UPDATE campaign SET table_map_id = NULL').run();
      }
      if (table === 'map') sql.prepare('UPDATE campaign SET table_map_id = (SELECT id FROM map)').run();
    });
  }
  current.close();
  old.close();
  await cp(join(whole, 'pictures'), join(dataDir, 'pictures'), { recursive: true });

  const app = await startApp(t, {}, root);
  assert.ok(app.lines.some((line) => /Backup made: .*before-update\.db/.test(line)), app.lines.join('\n'));
  const cookie = await join6(app.port);
  const dm = await openDm(app.port, cookie);
  assert.equal(dm.dm.open.tokens.length, 1);
  assert.equal(dm.dm.sound.startersMissing, 0);
  assert.deepEqual(dm.dm.sound.volumes, { music: 50, ambience: 40, effect: 60 });
  await app.close();

  const { db, isNew } = await openDb({ dataDir, log: () => undefined });
  t.after(() => db.close());
  assert.equal(isNew, false);
  assert.equal(versionOf(db.sql), MIGRATIONS.length);
  assert.deepEqual(names(db.sql), STARTER_SOUNDS.map((s) => s.name));
  assert.deepEqual(db.filesInUse()?.soundIds, new Set(), 'the backup of version 1 names no sounds');
  addTo(db, 'Mine');
  await db.restore(db.backups().find((b) => b.reason === 'before-update')?.id ?? '');
  assert.deepEqual(names(db.sql), [...STARTER_SOUNDS.map((s) => s.name), 'Mine'], 'a restore of version 1 keeps them all');
});

/** Takes a library back to version 2, as the app before that change left it, with one video more. */
function makeVersion2(dataDir: string): void {
  const old = new DatabaseSync(join(dataDir, 'campaign.db'));
  old.exec(`CREATE TABLE copy AS SELECT * FROM sound; DROP TABLE sound; PRAGMA user_version = 1`);
  old.exec('DROP TABLE sound_settings');
  migrate(old, MIGRATIONS.slice(0, 2));
  old.exec(`INSERT INTO sound SELECT id, created_at, name, kind, tags, source, ref, format, duration_ms, volume, loop, quick FROM copy;
    DROP TABLE copy;
    INSERT INTO sound (id, created_at, name, kind, source, ref) VALUES ('vvvvvvvvvvvvvvvvvvvvvv', 'z', 'Clip', 'music', 'youtube', 'M7lc1UVf-VE')`);
  old.close();
}

test('a library of version 2 is updated: its videos play on the laptop, and also those of an old backup', async (t) => {
  const dataDir = await folder(t);
  const now = await firstCampaign(dataDir);
  addTo(now, 'Song');
  now.close();
  makeVersion2(dataDir);

  const { db } = await openDb({ dataDir, log: () => undefined });
  assert.equal(versionOf(db.sql), 3);
  const clip = (): unknown => readSounds(db.sql).find((s) => s.name === 'Clip')?.source;
  assert.deepEqual(clip(), { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false });
  db.change((sql) => setOnTable(sql, 'v'.repeat(22), true));
  assert.throws(() => db.change((sql) => sql.exec("UPDATE sound SET on_table = 1 WHERE source = 'file'")));
  const id = db.backups().find((b) => b.reason === 'before-update')?.id ?? '';
  await db.restore(id);
  assert.deepEqual(clip(), { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: true }, 'the current library stays');
  db.close();
  await writeFile(join(dataDir, 'campaign.db'), 'broken'.repeat(1000));
  await restoreOffline(dataDir, id);
  const saved = await firstCampaign(dataDir);
  t.after(() => saved.close());
  assert.deepEqual([names(saved.sql), versionOf(saved.sql)], [['Song', 'Clip'], 3]);
  assert.deepEqual(readSounds(saved.sql)[1]?.source, { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false });
});

test('a restore with the flag keeps a library of version 2 that the updated app has never opened', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  addTo(db, 'Old');
  const { id } = await db.backup('made-by-you');
  addTo(db, 'New', 'n'.repeat(22));
  db.close();
  makeVersion2(dataDir);
  await restoreOffline(dataDir, id);
  const after = await firstCampaign(dataDir);
  t.after(() => after.close());
  assert.deepEqual(names(after.sql), ['Old', 'New', 'Clip']);
  assert.deepEqual(readSounds(after.sql)[2]?.source, { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false });
  const saved = after.backups().find((b) => b.reason === 'before-restore')?.id ?? '';
  const copy = new DatabaseSync(join(dataDir, 'backups', saved), { readOnly: true });
  assert.deepEqual([versionOf(copy), copy.prepare('SELECT count(*) AS n FROM sound').get()?.n], [2, 3], 'the live data was only read');
  copy.close();
});

test('a restore keeps the current library and volumes, also when a sound file is missing', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  addTo(db, 'Old');
  const { id } = await db.backup('made-by-you');
  db.change((sql) => {
    deleteSound(sql, readSounds(sql)[0]?.id ?? '');
    setGroupVolume(sql, 'effect', 90);
    addStarters(sql);
  });
  addTo(db, 'New', 'n'.repeat(22));
  const now = readSounds(db.sql);
  await db.restore(id);
  assert.deepEqual(readSounds(db.sql), now);
  assert.deepEqual(readSettings(db.sql).volumes, { music: 50, ambience: 40, effect: 90 });
  assert.equal(readSettings(db.sql).startersAdded, true);
  db.close();

  await restoreOffline(dataDir, id);
  const again = await firstCampaign(dataDir);
  assert.deepEqual(readSounds(again.sql), now, 'with the flag too');
  again.close();
  await writeFile(join(dataDir, 'campaign.db'), 'broken'.repeat(1000));
  await restoreOffline(dataDir, id);
  const saved = await firstCampaign(dataDir);
  assert.deepEqual(names(saved.sql), ['Old'], 'the library of the backup, if the current one cannot be read');
  saved.close();
});

test('a backup with a bad library is refused when its library would be used', async (t) => {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir);
  addTo(db, 'Song');
  const { id } = await db.backup('made-by-you');
  db.close();
  const file = join(dataDir, 'backups', id);
  const good = await readFile(file);
  const bad = [
    "UPDATE sound SET ref = '../../etc/passwd'", "UPDATE sound SET source = 'starter', ref = 'a/b'",
    "UPDATE sound SET source = 'youtube', format = NULL, duration_ms = NULL, ref = 'x'", "UPDATE sound SET id = 'x'",
    "UPDATE sound SET name = ' x'", 'UPDATE sound SET name = hex(zeroblob(30))', "UPDATE sound SET tags = 'x'",
    "UPDATE sound SET tags = '[\"a\",\"A\"]'", "UPDATE sound SET tags = '[1]'", 'UPDATE sound SET duration_ms = 0',
    'UPDATE sound SET duration_ms = 86400001', "UPDATE sound SET kind = 'effect', duration_ms = 60501",
    'UPDATE sound SET loop = 2', 'PRAGMA ignore_check_constraints = ON; UPDATE sound SET on_table = 2',
    'ALTER TABLE sound DROP COLUMN on_table', 'UPDATE sound_settings SET music = 55', "UPDATE sound_settings SET corner = 'middle'",
    'DELETE FROM sound_settings', `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
      INSERT INTO sound (id, created_at, name, kind, source, ref, format, duration_ms)
      SELECT printf('%022d', i), '', 'x', 'music', 'file', printf('%022d', i), 'mp3', 5 FROM n`,
  ];
  await writeFile(join(dataDir, 'campaign.db'), 'broken'.repeat(1000));
  for (const change of bad) {
    await writeFile(file, good);
    const copy = new DatabaseSync(file);
    copy.exec(change);
    copy.close();
    await assert.rejects(restoreOffline(dataDir, id), Error, change);
  }
  await writeFile(file, good);
  await restoreOffline(dataDir, id);
});

test('a restore from the DM page stops all sound, keeps the library and ends every address', async (t) => {
  const r = await campaignRig(t);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await ok(r.table({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } }));
  await ok(r.dm({ name: 'sound.youtube', url: 'https://youtu.be/M7lc1UVf-VE', text: 'Clip', group: 'music', tags: [], onTable: true }));
  const { sounds } = r.session.sounds.library();
  const clip = sounds.find((s) => s.name === 'Clip')?.id ?? '';
  await ok(r.dm({ name: 'sound.play', soundId: clip, at: performance.now() }));
  assert.ok(r.tableView().sound.video);

  let answer: (verdict: 'ok') => void = () => undefined;
  r.video.verdict = new Promise((resolve) => { answer = resolve; });
  const adding = r.dm({ name: 'sound.youtube', url: 'https://youtu.be/M7lc1UVf-VE', text: 'Late', group: 'music', tags: [], onTable: true });
  assert.deepEqual(await r.dm({ name: 'backup.restore', backupId }), { ok: false, error: 'busy' }, 'the check of a link counts as a job');
  assert.ok(r.tableView().sound.video, 'a refused restore stops nothing');
  answer('ok');
  await ok(adding);

  const restoring = r.dm({ name: 'backup.restore', backupId });
  assert.equal(r.tableView().sound.video, null);
  assert.deepEqual(await r.dm({ name: 'sound.stopAll' }), { ok: false, error: 'busy' });
  await ok(r.table({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } }));
  await ok(restoring);
  assert.deepEqual(r.session.sounds.library().sounds.map((s) => s.name), [...sounds.map((s) => s.name), 'Late']);
  assert.equal(r.view().sound.canBringBack, false);
});

// ---- Files

async function fileRig(t: TestContext): Promise<{ files: SoundFiles; dataDir: string; root: string; put(data: Buffer): Promise<string> }> {
  const root = await tempDir(t);
  const dataDir = join(root, 'data');
  await mkdir(join(dataDir, 'tmp'), { recursive: true });
  let count = 0;
  return {
    root, dataDir, files: createSoundFiles(dataDir, join(root, 'assets')),
    async put(data) {
      const path = join(dataDir, 'tmp', `${count++}`);
      await writeFile(path, data);
      return path;
    },
  };
}

test('an upload is kept clean, private and under a name that says nothing', async (t) => {
  const { files, dataDir, put } = await fileRig(t);
  const { fileId, format, durationMs } = await files.keep(await put(await realSound('tone.mp3')), never);
  assert.match(fileId, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(format, 'mp3');
  assert.deepEqual(await filesIn(dataDir), [join('sounds', fileId)]);
  const path = join(dataDir, 'sounds', fileId);
  assert.ok(!(await readFile(path)).includes(MARKER));
  if (onUnix) assert.equal((await stat(path)).mode & 0o777, 0o600);
  const source: SoundSource = { kind: 'file', fileId, format, durationMs };
  assert.equal(files.isMissing(source), false);
  const opened = await files.open(source);
  assert.deepEqual([opened?.type, opened?.size], ['audio/mpeg', (await stat(path)).size]);
  await opened?.file.close();

  let told = 0;
  files.onMissing(() => { told += 1; });
  await rm(path);
  assert.equal(await files.open(source), null);
  assert.equal(await files.open(source), null);
  assert.deepEqual([files.isMissing(source), told], [true, 1]);
});

test('a file that cannot be opened now is not missing', { skip: !onUnix }, async (t) => {
  const { files, dataDir } = await fileRig(t);
  const source = fileSource('l'.repeat(22));
  await mkdir(join(dataDir, 'sounds'), { recursive: true });
  const path = join(dataDir, 'sounds', 'l'.repeat(22));
  await symlink(path, path); // leads to itself, which is an error other than "not there"
  await files.look();
  let told = 0;
  files.onMissing(() => { told += 1; });
  await assert.rejects(files.open(source), { code: 'ELOOP' });
  assert.deepEqual([files.isMissing(source), told], [false, 0]);
  await rm(path);
  await writeFile(path, '');
  assert.equal(await files.open(source), null);
  assert.deepEqual([files.isMissing(source), told], [true, 1], 'an empty file is as good as none');
});

test('a refused, stopped or unsaved upload leaves nothing in the sounds folder', async (t) => {
  const { files, dataDir, put } = await fileRig(t);
  await assert.rejects(files.keep(await put(Buffer.from('only text here')), never), SoundRefused);
  await assert.rejects(files.keep(await put(wav(500).subarray(0, 900)), never), SoundRefused);
  await assert.rejects(files.keep(await put(wav(500)), AbortSignal.abort()), { name: 'AbortError' });
  assert.ok(!(await readdir(dataDir)).includes('sounds'));
  await writeFile(join(dataDir, 'sounds'), 'in the way');
  await assert.rejects(files.keep(await put(wav(500)), never), SaveFailed);
  await rm(join(dataDir, 'sounds'));
  const both = await Promise.all([files.keep(await put(wav(500)), never), files.keep(await put(wav(700)), never)]);
  assert.deepEqual(both.map((x) => x.durationMs), [500, 700]);
});

test('only good names become paths, and folders are not sounds', async (t) => {
  const { files, root, dataDir } = await fileRig(t);
  await mkdir(join(root, 'assets', 'sounds'), { recursive: true });
  await writeFile(join(root, 'secret.mp3'), 'x');
  await writeFile(join(root, 'assets', 'sounds', 'bell.mp3'), 'x');
  await mkdir(join(dataDir, 'sounds', 'd'.repeat(22)), { recursive: true });
  const starter = (starterId: string): SoundSource => ({ kind: 'starter', starterId, format: 'mp3', durationMs: 5 });
  for (const source of [starter('../../secret'), starter('nothing'), fileSource('../secret'), fileSource('d'.repeat(22)),
    { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false } as const]) {
    assert.equal(await files.open(source), null);
  }
  const bell = await files.open(starter('bell'));
  assert.ok(bell);
  await bell.file.close();
});

test('the sweep keeps what the library or a backup names', async (t) => {
  const { files, dataDir, root } = await fileRig(t);
  const home = join(dataDir, 'sounds');
  await files.sweep(new Set()); // no folder yet
  await mkdir(home);
  const [live, backedUp, gone] = ['a'.repeat(22), 'b'.repeat(22), 'c'.repeat(22)];
  for (const name of [live, backedUp, gone, 'notes.txt']) await writeFile(join(home, name), 'x');
  await writeFile(join(root, 'outside'), 'x');
  if (onUnix) await symlink(join(root, 'outside'), join(home, 'd'.repeat(22)));
  const db = await firstCampaign(dataDir);
  t.after(() => db.close());
  const old = addTo(db, 'Backed up', backedUp);
  await db.backup('made-by-you');
  db.change((sql) => deleteSound(sql, old));
  addTo(db, 'Live', live);
  const inUse = db.filesInUse();
  assert.deepEqual(inUse?.soundIds, new Set([live, backedUp]));
  await files.sweep(inUse.soundIds);
  assert.deepEqual((await readdir(home)).sort(), [live, backedUp, ...(onUnix ? ['d'.repeat(22)] : []), 'notes.txt'].sort());
});

test('the app sweeps sounds at the start, but not while a backup cannot be read', async (t) => {
  const root = await tempDir(t);
  const first = await startApp(t, {}, root);
  await first.close();
  const stray = join(root, 'data', 'sounds', 's'.repeat(22));
  await mkdir(join(root, 'data', 'sounds'), { recursive: true });
  await writeFile(stray, 'x');
  await mkdir(join(root, 'data', 'backups'), { recursive: true });
  const broken = join(root, 'data', 'backups', 'mine.db');
  await writeFile(broken, 'broken');
  await (await startApp(t, {}, root)).close();
  assert.ok(await stat(stray));
  await rm(broken);
  await (await startApp(t, {}, root)).close();
  await assert.rejects(stat(stray));
});
