/** Database version 5: stat blocks, characters, portraits and scenes. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { makeFight } from '../../src/server/campaign-fight.ts';
import { addHandout } from '../../src/server/campaign-handouts.ts';
import { saveNote } from '../../src/server/campaign-notes.ts';
import { newId, readState } from '../../src/server/campaign.ts';
import { openDb } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import { MIGRATIONS, versionOf } from '../../src/server/schema.ts';
import { firstCampaign } from './campaign-rig.ts';
import { tempDir } from './helpers.ts';
import { makeOlder } from './old-campaign.ts';

type Content = Map<string, Record<string, unknown>[]>;
function contentOf(sql: DatabaseSync): Content {
  const tables = sql.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' ORDER BY name").all();
  return new Map(tables.map((row) => [String(row.name), sql.prepare(`SELECT * FROM ${row.name}`).all()]));
}

/** A player and a monster on the map, a fight that runs, a note and a handout. */
async function campaign(t: TestContext): Promise<{ db: Db; dataDir: string }> {
  const dataDir = join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir, { col: 3, row: 4 });
  t.after(() => {
    if (db.sql.isOpen) db.close();
  });
  db.change((sql) => {
    const { campaign: { id, tableMapId: mapId }, players } = readState(sql, []);
    const monsterId = newId();
    sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown, hp_max, hp_now, modifier)
      VALUES (?, ?, 'monster', 'Goblin 1', '', 'goblin', 'small', 0, 7, 5, 2)`).run(monsterId, id);
    sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, 6, 6)').run(monsterId, mapId);
    const playerId = players[0]?.id ?? '';
    makeFight(sql, {
      name: 'fight.make', mapId, groups: [{ tokenIds: [playerId], score: 12, modifier: 3 }], lines: [{ text: 'Lair', score: 20 }],
    }, () => 10);
    saveNote(sql, { kind: 'token', id: monsterId }, 'afraid', null);
    addHandout(sql, { name: 'Letter', body: 'Come.' });
  });
  return { db, dataDir };
}

const PLAYER = "(SELECT id FROM token WHERE kind = 'player')";
const MONSTER = "(SELECT id FROM token WHERE kind = 'monster')";
/** One of everything that version 5 adds. */
function addPrep(sql: DatabaseSync, portraitId: string): void {
  sql.prepare("UPDATE token SET portrait_id = ? WHERE kind = 'player'").run(portraitId);
  sql.exec(`UPDATE token SET rules_edition = '2014', rules_id = 'm-goblin' WHERE kind = 'monster';
    INSERT INTO character (token_id, updated_at, class_level, ac, str) VALUES (${PLAYER}, '2026-12-28T10:00:00.000Z', 'Fighter 5', 18, 16)`);
  sql.prepare(`INSERT INTO scene (id, campaign_id, name, place, map_id, handout_id, music_id, ambience, music_volume, ambience_volume)
    SELECT ?, campaign.id, 'Ambush', 0, table_map_id, (SELECT id FROM handout), ?, '[]', 50, 40 FROM campaign`).run(newId(), newId());
}

test('a campaign of version 4 is backed up and updated, and everything in it stays', async (t) => {
  const { db: first, dataDir } = await campaign(t);
  first.close();
  await makeOlder(dataDir, 4);
  const old = new DatabaseSync(join(dataDir, 'campaign.db'), { readOnly: true });
  assert.equal(versionOf(old), 4);
  const before = contentOf(old);
  old.close();

  const { db } = await openDb({ dataDir, log: () => undefined });
  t.after(() => db.close());
  assert.equal(versionOf(db.sql), MIGRATIONS.length);
  function check(after: Content): void {
    for (const [table, rows] of before) {
      const now = after.get(table) ?? [];
      assert.equal(now.length, rows.length, table);
      rows.forEach((row, i) => {
        for (const [column, value] of Object.entries(row)) assert.deepEqual(now[i]?.[column], value, `${table}.${column}`);
      });
    }
    assert.deepEqual([after.get('character'), after.get('scene')], [[], []]);
  }
  check(contentOf(db.sql));
  const { tokens, campaign: { tableMapId } } = readState(db.sql, []);
  assert.deepEqual(tokens.get(tableMapId)?.map((x) => [x.rules, x.portraitId]), [[null, null], [null, null]]);

  const [saved] = db.backups();
  assert.equal(saved?.reason, 'before-update');
  assert.ok(db.filesInUse(), 'a backup without portraits can be read');
  db.change((sql) => addPrep(sql, newId()));
  await db.restore(saved.id);
  check(contentOf(db.sql));
});

test('stat blocks, characters, portraits and scenes go with a backup and come back', async (t) => {
  const { db } = await campaign(t);
  const portraitId = newId();
  db.change((sql) => addPrep(sql, portraitId));
  const before = contentOf(db.sql);
  assert.ok(db.filesInUse()?.pictureIds.has(portraitId), 'the live campaign');
  const { id } = await db.backup('before-import');
  assert.deepEqual(db.backups().map((b) => [b.id, b.reason]), [[id, 'before-import']]);
  db.change((sql) => sql.exec('DELETE FROM scene; DELETE FROM character; UPDATE token SET portrait_id = NULL, rules_id = NULL, rules_edition = NULL'));
  assert.ok(db.filesInUse()?.pictureIds.has(portraitId), 'the backup');
  await db.restore(id);
  assert.deepEqual(contentOf(db.sql), before);
  const { players, tokens, campaign: { tableMapId } } = readState(db.sql, []);
  assert.equal(players[0]?.portraitId, portraitId);
  assert.deepEqual(tokens.get(tableMapId)?.map((x) => x.rules), [null, { edition: '2014', id: 'm-goblin' }]);
});

test('the database itself refuses values that do not fit', async (t) => {
  const { db } = await campaign(t);
  db.change((sql) => addPrep(sql, newId()));
  const before = contentOf(db.sql);
  const bad = [
    `UPDATE token SET rules_edition = '5e' WHERE id = ${MONSTER}`, `UPDATE token SET rules_id = NULL WHERE id = ${MONSTER}`,
    `UPDATE token SET rules_edition = NULL WHERE id = ${MONSTER}`,
    `UPDATE token SET rules_edition = '2014', rules_id = 'm-goblin' WHERE id = ${PLAYER}`,
    `UPDATE token SET portrait_id = 'x' WHERE id = ${MONSTER}`,
    ...['ac', 'passive'].flatMap((c) => [`UPDATE character SET ${c} = 0`, `UPDATE character SET ${c} = 51`]),
    ...['str', 'dex', 'con', 'int', 'wis', 'cha'].flatMap((c) => [`UPDATE character SET ${c} = 0`, `UPDATE character SET ${c} = 31`]),
    "UPDATE character SET ac = 'x'", 'UPDATE character SET updated_at = NULL', "UPDATE character SET token_id = 'none'",
    'UPDATE scene SET music_volume = 101', 'UPDATE scene SET ambience_volume = -1', 'UPDATE scene SET music_volume = NULL',
    'UPDATE scene SET music_volume = NULL, ambience_volume = NULL',
    "UPDATE scene SET music_volume = NULL, ambience_volume = NULL, music_id = NULL, ambience = '[\"a\"]'",
    'UPDATE scene SET name = NULL', "UPDATE scene SET map_id = 'none'", "UPDATE scene SET handout_id = 'none'",
    `INSERT INTO scene (id, campaign_id, name, place) SELECT 'b', id, 'Same place', 0 FROM campaign`,
  ];
  for (const change of bad) {
    assert.throws(() => db.change((sql) => sql.exec(change)), /constraint|cannot store/i, change);
    assert.deepEqual(contentOf(db.sql), before, change);
  }
  db.change((sql) => sql.exec("UPDATE scene SET music_volume = NULL, ambience_volume = NULL, music_id = NULL, ambience = '[]'"));
});

test('details go with their player, and a scene outlives its map and handout', async (t) => {
  const { db } = await campaign(t);
  db.change((sql) => {
    addPrep(sql, newId());
    const mapId = newId();
    sql.prepare(`INSERT INTO map (id, campaign_id, created_at, name, picture_id, width_px, height_px)
      SELECT ?, id, '', 'Cave', ?, 10, 10 FROM campaign`).run(mapId, newId());
    sql.prepare('UPDATE scene SET map_id = ?').run(mapId);
    sql.prepare('DELETE FROM map WHERE id = ?').run(mapId);
    sql.exec(`DELETE FROM handout; UPDATE fight SET turn_id = NULL, shown_id = NULL; DELETE FROM fight_entry; DELETE FROM fight;
      DELETE FROM token WHERE id = ${PLAYER}`);
  });
  const after = contentOf(db.sql);
  assert.deepEqual(after.get('character'), []);
  assert.deepEqual(after.get('scene')?.map((s) => [s.name, s.map_id, s.handout_id]), [['Ambush', null, null]]);
});
