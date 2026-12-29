/** Fights, hit points, notes and handouts through updates, backups and restores. */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { addHandout, readHandouts } from '../../src/server/campaign-handouts.ts';
import { makeFight } from '../../src/server/campaign-fight.ts';
import { readNote, saveNote } from '../../src/server/campaign-notes.ts';
import { newId, readState } from '../../src/server/campaign.ts';
import { openDb } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import { MIGRATIONS, versionOf } from '../../src/server/schema.ts';
import { putBack } from '../../src/server/sound-library.ts';
import { firstCampaign } from './campaign-rig.ts';
import { tempDir } from './helpers.ts';
import { makeOlder } from './old-campaign.ts';

const folder = async (t: TestContext): Promise<string> => join(await tempDir(t), 'data');

/** Every table with its rows. */
function contentOf(sql: DatabaseSync): Map<string, Record<string, unknown>[]> {
  const tables = sql.prepare("SELECT name, sql FROM main.sqlite_schema WHERE type = 'table' ORDER BY name").all();
  return new Map(tables.map((row) => [String(row.name), sql.prepare(`SELECT * FROM ${row.name}`).all()]));
}

test('campaigns of versions 1 to 3 are backed up and updated, and nothing else changes', async (t) => {
  for (const version of [1, 2, 3]) {
    const dataDir = await folder(t);
    const first = await firstCampaign(dataDir, { col: 3, row: 4 });
    first.change((sql) => {
      sql.exec(`UPDATE campaign SET edition = '2014', players_move = 0;
        UPDATE token SET conditions = '["prone"]'; UPDATE map SET scale = 0.5, draw_lines = 1`);
      putBack(sql, ['basics']);
    });
    first.close();
    await makeOlder(dataDir, version);
    const old = new DatabaseSync(join(dataDir, 'campaign.db'), { readOnly: true });
    assert.equal(versionOf(old), version);
    const before = contentOf(old);
    old.close();
    assert.equal(before.has('sound'), version > 1);
    assert.equal(before.get('token')?.length, 1);

    const { db, isNew } = await openDb({ dataDir, log: () => undefined });
    t.after(() => db.close());
    assert.deepEqual([isNew, versionOf(db.sql)], [false, MIGRATIONS.length]);
    const after = contentOf(db.sql);
    for (const [table, rows] of before) {
      const now = after.get(table) ?? [];
      assert.equal(now.length, rows.length, table);
      rows.forEach((row, i) => {
        for (const [column, value] of Object.entries(row)) assert.deepEqual(now[i]?.[column], value, `${version}: ${table}.${column}`);
      });
    }
    for (const table of ['fight', 'fight_entry', 'note', 'handout']) assert.deepEqual(after.get(table), [], table);
    const { campaign, fight, tokens, maps } = readState(db.sql, []);
    assert.deepEqual([campaign.showBloodied, fight, maps[0]?.note], [false, null, null]);
    const [token] = tokens.get(campaign.tableMapId) ?? [];
    assert.deepEqual([token?.hp, token?.modifier, token?.known, token?.note], [null, 0, false, null]);

    const [saved] = db.backups();
    assert.equal(saved?.reason, 'before-update');
    const copy = new DatabaseSync(join(dataDir, 'backups', saved.id), { readOnly: true });
    assert.deepEqual([versionOf(copy), contentOf(copy)], [version, before]);
    copy.close();
    assert.ok(db.filesInUse(), 'a backup without handouts can be read');
    await db.restore(saved.id);
    assert.equal(versionOf(db.sql), MIGRATIONS.length);
  }
});

/** A campaign with a fight that runs, a note, a text and a picture whose files are missing. */
async function full(t: TestContext): Promise<{ db: Db; dataDir: string; pictureId: string }> {
  const dataDir = await folder(t);
  const db = await firstCampaign(dataDir, { col: 3, row: 4 });
  t.after(() => db.close());
  const pictureId = newId();
  db.change((sql) => {
    const { campaign, tokens } = readState(sql, []);
    const mapId = campaign.tableMapId;
    const tokenId = tokens.get(mapId)?.[0]?.id ?? '';
    makeFight(sql, {
      name: 'fight.make', mapId, groups: [{ tokenIds: [tokenId], score: 12, modifier: 3 }], lines: [{ text: 'Lair', score: 20 }],
    }, () => 10);
    sql.exec(`UPDATE fight SET round = 1, turn_id = (SELECT id FROM fight_entry WHERE place = 0),
      shown_id = (SELECT id FROM fight_entry WHERE place = 1);
      UPDATE token SET hp_max = 12, hp_now = 5, hp_temp = 2, known = 1`);
    saveNote(sql, { kind: 'token', id: tokenId }, 'afraid\nof fire', null);
    addHandout(sql, { name: 'Letter', body: 'Come.' });
    addHandout(sql, { name: 'Portrait', picture: { pictureId, widthPx: 5, heightPx: 6 } });
  });
  return { db, dataDir, pictureId };
}

test('a restore brings everything back, also without the picture of a handout', async (t) => {
  const { db, pictureId } = await full(t);
  const before = contentOf(db.sql);
  const { id } = await db.backup('made-by-you');
  db.change((sql) => sql.exec('DELETE FROM fight; DELETE FROM fight_entry; DELETE FROM note; DELETE FROM handout; UPDATE token SET hp_now = 1'));
  assert.ok(db.filesInUse()?.pictureIds.has(pictureId), 'the sweep keeps what a backup names');
  await db.restore(id);
  assert.deepEqual(contentOf(db.sql), before);
  const tokenId = readState(db.sql, []).players[0]?.id ?? '';
  assert.equal(readNote(db.sql, { kind: 'token', id: tokenId })?.text, 'afraid\nof fire');
  assert.deepEqual(readHandouts(db.sql).map((h) => h.name), ['Portrait', 'Letter']);
});

test('a backup with a fight, note or handout that the app cannot work with is refused', async (t) => {
  const { db, dataDir } = await full(t);
  const { id } = await db.backup('made-by-you');
  const file = join(dataDir, 'backups', id);
  const good = await readFile(file);
  const line = '(SELECT id FROM fight_entry WHERE token_id IS NULL)';
  const player = '(SELECT id FROM fight_entry WHERE token_id IS NOT NULL)';
  const bad = [
    'UPDATE fight SET round = 0', 'UPDATE fight SET turn_id = NULL', 'UPDATE fight SET turn_id = NULL; UPDATE fight SET round = -1',
    "UPDATE fight SET id = 'x'", `UPDATE fight SET shown_id = ${line}`, `UPDATE fight_entry SET out = 1 WHERE id = ${player}`,
    `UPDATE fight_entry SET out = 1 WHERE id = ${line}`, 'UPDATE fight_entry SET place = place + 5', 'DELETE FROM fight',
    'UPDATE fight_entry SET score = 100', "UPDATE fight_entry SET name = ' x' WHERE token_id IS NULL",
    'UPDATE fight_entry SET name = hex(zeroblob(30)) WHERE token_id IS NULL',
    "UPDATE token SET kind = 'monster'; DELETE FROM placement",
    'UPDATE token SET hp_now = 13', 'UPDATE token SET hp_max = NULL', 'UPDATE token SET hp_temp = 1000', 'UPDATE token SET modifier = 21',
    "UPDATE note SET version = 'x'", "UPDATE note SET body = ''", "UPDATE note SET body = 'a' || char(13)",
    'UPDATE note SET body = hex(zeroblob(2501))', 'UPDATE note SET token_id = NULL',
    "UPDATE handout SET id = 'x' WHERE body IS NULL", "UPDATE handout SET picture_id = '../../etc' WHERE body IS NULL",
    "UPDATE handout SET name = ''", 'UPDATE handout SET turn = 45', "UPDATE handout SET body = '' WHERE body IS NOT NULL",
    'UPDATE handout SET body = hex(zeroblob(301)) WHERE body IS NOT NULL', 'UPDATE handout SET width_px = 0 WHERE body IS NULL',
    'DELETE FROM token',
  ];
  const before = contentOf(db.sql);
  for (const change of bad) {
    await writeFile(file, good);
    const copy = new DatabaseSync(file, { enableForeignKeyConstraints: false });
    copy.exec(`PRAGMA ignore_check_constraints = ON; ${change}`);
    copy.close();
    await assert.rejects(db.restore(id), change);
    assert.deepEqual(contentOf(db.sql), before, change);
  }
  await writeFile(file, good);
  await db.restore(id);
});

test('code that forgets the fight when it deletes a token or a map fails', async (t) => {
  const { db } = await full(t);
  assert.throws(() => db.change((sql) => sql.exec('DELETE FROM token')), /FOREIGN KEY/);
  assert.throws(() => db.change((sql) => sql.exec('UPDATE campaign SET table_map_id = NULL; DELETE FROM placement; DELETE FROM map')), /FOREIGN KEY/);
});
