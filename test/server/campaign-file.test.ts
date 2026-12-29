/** Campaign files: out of one app and into another, damaged ones, hostile ones, and failures on the way. */
import assert from 'node:assert/strict';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { createCampaignExport, TooManyPlayers } from '../../src/server/campaign-export.ts';
import { FileRefused } from '../../src/server/campaign-file.ts';
import type { FileHeader } from '../../src/server/campaign-file.ts';
import { newId, readMaps, readState } from '../../src/server/campaign.ts';
import { StorageLost } from '../../src/server/db.ts';
import type { RestoreStep } from '../../src/server/db.ts';
import { ImageFailure } from '../../src/server/images.ts';
import { MIGRATIONS } from '../../src/server/schema.ts';
import { addSound, readSounds, setGroupVolume, readSettings } from '../../src/server/sound-library.ts';
import type { Result } from '../../src/shared/protocol.ts';
import {
  busyCampaign, contentOf, dataFiles, firstMap, house, NEVER, openHouse, packFile, packHeader, picture, RAIN, unpackFile,
} from './campaign-file-rig.ts';
import type { House, Parts } from './campaign-file-rig.ts';
import { until } from './helpers.ts';
import { makeOlder } from './old-campaign.ts';
import { wav } from './sound-samples.ts';

const quiet = (): void => undefined;
const refusedAs = (code: string) => (error: unknown): boolean => error instanceof FileRefused && error.code === code;

/** Ids that an import replaces, in columns or lists. */
const NEW_IDS = ['picture_id', 'grid_id', 'portrait_id', 'music_id', 'ambience'];
/** Compares all but the new ids, and that these are new and there in the same places. */
function assertSame(now: ReturnType<typeof contentOf>, before: ReturnType<typeof contentOf>): void {
  assert.deepEqual(Object.keys(now), Object.keys(before));
  for (const [table, rows] of Object.entries(before)) {
    const strip = (row: Record<string, unknown>): object =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, NEW_IDS.includes(k) && v !== null ? 'id' : v]));
    assert.deepEqual(now[table]?.map(strip), rows.map(strip), table);
    rows.forEach((row, i) => {
      for (const name of NEW_IDS) {
        if (row[name] && row[name] !== '[]') assert.notEqual(now[table]?.[i]?.[name], row[name], `${table}.${name}`);
      }
    });
  }
}

test('an export has the campaign and its files, and nothing else of this computer', async (t) => {
  const from = await house(t, busyCampaign);
  const { header, files } = unpackFile(await from.export());
  assert.deepEqual([header.schema, Object.keys(header.tables).sort()], [MIGRATIONS.length,
    ['campaign', 'character', 'fight', 'fight_entry', 'handout', 'map', 'note', 'placement', 'scene', 'sound', 'sound_pack', 'token']]);
  assert.deepEqual(header.files.map(({ kind }) => kind), ['map', 'map', 'handout', 'portrait', 'sound']);
  assert.deepEqual(header.tables.sound?.rows.map((row) => row[header.tables.sound?.columns.indexOf('name') ?? -1]), ['Rain', 'Tavern']);
  assert.deepEqual(files[0], await picture(1), 'a map goes as it was uploaded');
  const letter = header.files[2]?.id ?? '';
  assert.deepEqual(files[2], await readFile(join(from.dataDir, 'pictures', letter, 'picture.jpg')), 'a handout without its original');
  assert.deepEqual(await readdir(join(from.dataDir, 'tmp')).then((names) => names.filter((n) => n.endsWith('.export'))), []);

  const info = await createCampaignExport(from).info();
  assert.deepEqual([info.sounds, info.missingPictures, info.mapsLeftOut], [2, 0, 0]);
  assert.ok(info.bytes > files.reduce((sum, file) => sum + file.length, 0) && info.freeBytes > 0);
});

test('an import gives equal rows with new ids, its own pictures and sounds, and Restore brings the old campaign back', async (t) => {
  const from = await house(t, busyCampaign);
  const to = await house(t);
  to.db.change((sql) => {
    addSound(sql, { name: 'Mine', group: 'music', tags: [], source: { kind: 'youtube', videoId: 'zyxwvutsrqp', onTable: true } });
    setGroupVolume(sql, 'music', 90);
  });
  const old = contentOf(to.db.sql);
  const file = await from.export();
  const info = await to.take(file);
  assert.deepEqual({ ...info, importId: '', madeAt: '' }, { importId: '', madeAt: '', maps: 2, tokens: 3, handouts: 2, scenes: 2 });
  assert.ok(Math.abs(Date.now() - Date.parse(info.madeAt)) < 60_000);
  assert.deepEqual(contentOf(to.db.sql), old, 'nothing has changed yet');
  assert.ok(to.imports.has(info.importId) && !to.imports.has('other'));

  const percents: number[] = [];
  assert.deepEqual(await to.imports.replace(info.importId, (percent) => percents.push(percent)), { ok: true, count: 0 });
  assert.deepEqual([percents.at(-1), percents.every((p, i) => i === 0 || p > (percents[i - 1] ?? 0))], [100, true]);
  assertSame(contentOf(to.db.sql), contentOf(from.db.sql));
  const { maps, players, campaign } = readState(to.db.sql, []);
  for (const { picture: { pictureId }, play } of maps) {
    for (const name of ['original', 'picture.jpg', 'thumb.jpg']) assert.ok(await to.images.has(pictureId), name);
    if (play) assert.ok((await to.images.cleanTile(pictureId, play.gridId, 0)).length > 0);
  }
  const portrait = join(to.dataDir, 'pictures', players[0]?.portraitId ?? '');
  assert.deepEqual(await readdir(portrait), ['picture.jpg'], 'a portrait is one picture alone');
  const { width, height } = await sharp(await readFile(join(portrait, 'picture.jpg'))).metadata();
  assert.deepEqual([width, height], [384, 384]);
  assert.equal(readMaps(to.db.sql).find(({ id }) => id === campaign.tableMapId)?.name, 'The inn');

  const library = readSounds(to.db.sql);
  assert.deepEqual(library.map((s) => s.name), ['Mine', 'Rain', 'Tavern']);
  assert.equal(readSettings(to.db.sql).volumes.music, 90, 'the settings of this computer stay');
  const ids = Object.fromEntries(library.map((s) => [s.name, s.id]));
  const scenes = to.db.sql.prepare('SELECT music_id, ambience FROM scene ORDER BY place').all();
  assert.deepEqual(scenes.map((s) => [s.music_id, s.ambience]), [[null, '[]'], [ids.Tavern, JSON.stringify([ids.Rain])]]);
  const rain = library[1]?.source;
  assert.ok(rain?.kind === 'file');
  const sound = await to.soundFiles.open(rain);
  assert.deepEqual(await sound?.file.readFile(), wav(200, RAIN));
  await sound?.file.close();
  assert.ok(!to.imports.has(info.importId), 'the file is used once');
  assert.deepEqual((await readdir(join(to.dataDir, 'tmp'))).filter((n) => /part|import|upload/.test(n)), []);

  const [backup] = to.db.backups();
  assert.equal(backup?.reason, 'before-import');
  const inUse = to.db.filesInUse();
  assert.ok(inUse);
  await to.images.sweep(inUse);
  await to.soundFiles.sweep(inUse.soundIds);
  await to.db.restore(backup.id);
  assert.deepEqual(contentOf(to.db.sql), old);
  for (const { picture: { pictureId }, play } of readMaps(to.db.sql)) {
    assert.ok((await to.images.cleanTile(pictureId, play?.gridId ?? '', 0)).length > 0, 'the old picture is still there');
  }
});

test('the same sound is not added twice, and what does not fit in the library is left out and counted', async (t) => {
  const from = await house(t, busyCampaign);
  const file = await from.export();
  const to = await house(t);
  const bring = async (): Promise<unknown> => to.imports.replace((await to.take(file)).importId, quiet);
  assert.deepEqual(await bring(), { ok: true, count: 0 });
  const first = readSounds(to.db.sql);
  assert.deepEqual(await bring(), { ok: true, count: 0 });
  assert.deepEqual(readSounds(to.db.sql), first);

  to.db.change((sql) => {
    sql.exec('DELETE FROM sound');
    for (let n = 0; n < 499; n += 1) {
      addSound(sql, { name: `S ${n}`, group: 'effect', tags: [], source: { kind: 'file', fileId: newId(), format: 'mp3', durationMs: 5 } });
    }
  });
  assert.deepEqual(await bring(), { ok: true, count: 1 });
  assert.equal(readSounds(to.db.sql).length, 500);
  const [scene] = to.db.sql.prepare("SELECT ambience, music_id FROM scene WHERE name = 'Ambush'").all();
  const known = new Set(readSounds(to.db.sql).map(({ id }) => id));
  const named = [...(JSON.parse(String(scene?.ambience)) as string[]), String(scene?.music_id)];
  assert.deepEqual(named.map((id) => known.has(id)), [true, false], 'the scene can say that one is missing');
});

test('a campaign from before the limit of 100 players still opens, is backed up and restored; only a file cannot hold it', async (t) => {
  const from = await house(t, busyCampaign);
  from.db.change((sql) => {
    const { campaign: { id, tableMapId } } = readState(sql, []);
    for (let i = 0; i < 120; i += 1) {
      const tokenId = newId();
      sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown)
        VALUES (?, ?, 'player', ?, ?, 'fighter', 'medium', 1)`).run(tokenId, id, `P ${i}`, `P ${i}`);
      sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, 0, 0)').run(tokenId, tableMapId);
    }
  });
  const before = contentOf(from.db.sql);
  const exporting = createCampaignExport({ dataDir: from.dataDir, db: from.db, soundFiles: from.soundFiles });
  assert.equal((await exporting.info()).players, 121);
  await assert.rejects(exporting.open(), TooManyPlayers);
  const { id } = await from.db.backup('made-by-you');
  from.db.change((sql) => sql.exec("DELETE FROM token WHERE name LIKE 'P %'"));
  const parts = unpackFile(await from.export());
  await from.db.restore(id);
  assert.deepEqual(contentOf(from.db.sql), before);
  from.db.close();
  await from.images.close();
  const again = await openHouse(t, from.dataDir);
  assert.deepEqual(contentOf(again.db.sql), before);

  const to = await house(t);
  many('token', 100, PLAYER)[1](parts); // by another app
  await assert.rejects(to.take(packFile(parts)), refusedAs('damaged'));
});

test('missing pictures stay out: a map with its fight and table view, a handout and a portrait only as pictures', async (t) => {
  const from = await house(t, busyCampaign);
  const maps = readMaps(from.db.sql);
  const [inn, cave] = maps;
  assert.ok(inn && cave);
  const pictures = join(from.dataDir, 'pictures');
  const { header: { files } } = unpackFile(await from.export());
  const exporter = createCampaignExport(from);
  await rm(join(pictures, cave.picture.pictureId), { recursive: true });
  await rm(join(pictures, inn.picture.pictureId, 'original'));
  await rm(join(pictures, files[2]?.id ?? ''), { recursive: true });
  await writeFile(join(pictures, files[3]?.id ?? '', 'picture.jpg'), '');
  const { mapsLeftOut, missingPictures } = await exporter.info();
  assert.deepEqual([mapsLeftOut, missingPictures], [1, 2]);

  const to = await house(t);
  const info = await to.take(await from.export());
  assert.deepEqual([info.maps, info.handouts], [1, 2]);
  assert.deepEqual(await to.imports.replace(info.importId, quiet), { ok: true, count: 0 });
  const { players, fight } = readState(to.db.sql, []);
  assert.ok(fight && players[0]?.portraitId && players[0].portraitId !== files[3]?.id);
  assert.equal(await to.images.has(players[0].portraitId), false);

  // With the map at the table gone, another one that has a grid takes its place, or there is nothing to export.
  await rm(join(pictures, inn.picture.pictureId), { recursive: true });
  await assert.rejects(exporter.info(), { code: 'file-missing' });
  await assert.rejects(exporter.open(), { code: 'file-missing' });
});

test('without the picture of the map at the table, another map is there, and its fight and monsters stay behind', async (t) => {
  const from = await house(t);
  const { importId } = await from.take(await (await house(t, busyCampaign)).export());
  assert.ok((await from.imports.replace(importId, quiet)).ok);
  const [inn, cave] = readMaps(from.db.sql);
  assert.ok(inn?.play && cave);
  const { grid } = inn.play;
  const cut = await from.images.cut(cave.picture, grid);
  from.db.change((sql) => sql.prepare(`UPDATE map SET (tile_px, x0, y0, cell_w, cell_h, cols, rows, revealed, centre_x, centre_y) =
    (SELECT tile_px, x0, y0, cell_w, cell_h, cols, rows, revealed, centre_x, centre_y FROM map WHERE id = ?), grid_id = ? WHERE id = ?`)
    .run(inn.id, cut.gridId, cave.id));
  await rm(join(from.dataDir, 'pictures', inn.picture.pictureId), { recursive: true });
  const to = await house(t);
  const info = await to.take(await from.export());
  assert.deepEqual([info.maps, info.tokens], [1, 1]);
  assert.ok((await to.imports.replace(info.importId, quiet)).ok);
  const state = readState(to.db.sql, []);
  assert.deepEqual([state.campaign.tableMapId, state.fight], [cave.id, null]);
  assert.equal(readMaps(from.db.sql).length, 2, 'the campaign here is as it was');
});

test('a file of every older version of the database is taken', async (t) => {
  for (let version = 1; version < MIGRATIONS.length; version += 1) {
    const from = await house(t);
    from.db.change((sql) => sql.exec("UPDATE campaign SET edition = '2014'"));
    const file = unpackFile(await from.export());
    from.db.close();
    await makeOlder(from.dataDir, version);
    const old = new DatabaseSync(join(from.dataDir, 'campaign.db'), { readOnly: true });
    const tables: FileHeader['tables'] = {};
    for (const name of Object.keys(file.header.tables)) {
      const columns = old.prepare(`PRAGMA table_info(${name})`).all().map((c) => String(c.name));
      if (columns.length === 0) continue;
      tables[name] = { columns, rows: old.prepare(`SELECT * FROM ${name}`).all().map((row) => columns.map((c) => {
        const value = row[c] ?? null;
        return value instanceof Uint8Array ? Buffer.from(value).toString('base64') : Number(value) === value ? value : value as string | null;
      })) };
    }
    old.close();
    const to = await house(t);
    const info = await to.take(packFile({ header: { ...file.header, schema: version, tables }, files: file.files }));
    assert.deepEqual([info.maps, info.tokens, info.scenes], [1, 1, 0], `version ${version}`);
    assert.deepEqual(await to.imports.replace(info.importId, quiet), { ok: true, count: 0 });
    const { campaign, players } = readState(to.db.sql, []);
    assert.deepEqual([campaign.edition, players[0]?.name], ['2014', 'Token']);
    // A table that this version does not have is as unknown as any other.
    if (version < 4) {
      const more = { ...tables, note: file.header.tables.note };
      await assert.rejects(to.take(packFile({ header: { ...file.header, schema: version, tables: more }, files: file.files })), refusedAs('damaged'));
    }
  }
});

test('a file that is cut, longer or has one other byte is refused, wherever that is', async (t) => {
  const from = await house(t, busyCampaign);
  const to = await house(t);
  const file = await from.export();
  const headerEnd = 16 + file.readUInt32BE(12) + 32;
  for (const length of [16, 17, 500, headerEnd - 40, headerEnd - 1, headerEnd, headerEnd + 1, headerEnd + 5000, file.length - 33, file.length - 1]) {
    await assert.rejects(to.take(file.subarray(0, length)), refusedAs('damaged'), `cut to ${length}`);
  }
  for (const length of [0, 4, 7]) await assert.rejects(to.take(file.subarray(0, length)), refusedAs('not-ours'), `cut to ${length}`);
  await assert.rejects(to.take(Buffer.concat([file, Buffer.from('x')])), refusedAs('damaged'), 'one more');
  const { files } = unpackFile(file);
  let at = headerEnd;
  const places: [string, number][] = [['length', 14], ['header', 200], ['hash of the header', headerEnd - 5]];
  for (const [i, { length }] of files.entries()) {
    places.push([`file ${i}`, at + Math.floor(length / 2)], [`hash ${i}`, at + length + 3]);
    at += length + 32;
  }
  for (const [what, place] of places) {
    const other = Buffer.from(file);
    other[place] = (other[place] ?? 0) ^ 1;
    await assert.rejects(to.take(other), refusedAs('damaged'), what);
  }
  await assert.rejects(to.take(await picture(1)), refusedAs('not-ours'));
  await assert.rejects(to.take(packHeader(Buffer.from('{}'), 2)), refusedAs('newer'));
  await assert.rejects(to.take(packHeader(Buffer.from('{}'), 0)), refusedAs('damaged'));
  const newer = { schema: MIGRATIONS.length + 1, somethingNew: true };
  await assert.rejects(to.take(packHeader(Buffer.from(JSON.stringify(newer)))), refusedAs('newer'));
  const large = Buffer.alloc(33 * 1024 * 1024, ' ');
  await assert.rejects(to.take(packHeader(large)), refusedAs('damaged'));
  assert.equal((await dataFiles(to.dataDir)).filter((name) => name.endsWith('.import')).length, 0);
});

/** Changes a good file and says what is wrong with it. */
type Attack = [what: string, change: (parts: Parts) => void];
const table = ({ header }: Parts, name: string): { columns: string[]; rows: (string | number | null)[][] } => {
  const found = header.tables[name];
  assert.ok(found, name);
  return found;
};
/** Sets a value in the first row for which `where` holds. */
const put = (name: string, column: string, value: string | number | null, where?: [string, unknown]): Attack =>
  [`${name}.${column} = ${String(value).slice(0, 30)}`, (parts) => {
    const { columns, rows } = table(parts, name);
    const row = rows.find((r) => !where || r[columns.indexOf(where[0])] === where[1]);
    assert.ok(row && columns.includes(column));
    row[columns.indexOf(column)] = value;
  }];
const PLAYER: [string, unknown] = ['kind', 'player'];
const MONSTER: [string, unknown] = ['kind', 'monster'];
/** `n` more rows like the first one, with new ids. */
const many = (name: string, n: number, where?: [string, unknown]): Attack => [`${n} more in ${name}`, (parts) => {
  const { columns, rows } = table(parts, name);
  const first = rows.find((r) => !where || r[columns.indexOf(where[0])] === where[1]);
  assert.ok(first);
  for (let i = 0; i < n; i += 1) {
    rows.push(first.map((v, c) => (columns[c] === 'id' ? newId() : columns[c] === 'place' ? 1000 + i : columns[c] === 'portrait_id' ? null : v)));
  }
}];

const ATTACKS: Attack[] = [
  // Text that no check of its own would find.
  put('token', 'conditions', `[]${' '.repeat(20_000)}`), put('map', 'revealed', 'A'.repeat(20_004), ['name', 'Cave']),
  put('map', 'name', `Cave${'\u200b'.repeat(20_000)}`), put('token', 'label', '\u200b'.repeat(20_001), MONSTER),
  ['an unknown table', (p) => { p.header.tables.sound_settings = { columns: ['id'], rows: [] }; }],
  ['a table of SQLite', (p) => { p.header.tables.sqlite_schema = { columns: ['sql'], rows: [['x']] }; }],
  ['a table with SQL', (p) => { p.header.tables['note; DROP TABLE map'] = { columns: [], rows: [] }; }],
  ['a missing table', (p) => { delete p.header.tables.note; }],
  ['an unknown column', (p) => { table(p, 'note').columns[0] = 'rowid'; }],
  ['a column twice', (p) => { const { columns } = table(p, 'note'); columns[1] = columns[0] ?? ''; }],
  ['a missing column', (p) => { const { columns, rows } = table(p, 'handout'); columns.pop(); rows.forEach((r) => r.pop()); }],
  ['a short row', (p) => { table(p, 'map').rows[0]?.pop(); }],
  ['a nested value', (p) => { table(p, 'map').rows[0]?.splice(3, 1, ['x'] as never); }],
  ['a value that is true', (p) => { table(p, 'map').rows[0]?.splice(3, 1, true as never); }],
  ['another field', (p) => { Object.assign(p.header, { path: '/etc/passwd' }); }],
  ['a field of a file', (p) => { Object.assign(p.header.files[0] ?? {}, { path: '/etc/passwd' }); }],
  ['a schema of 0', (p) => { p.header.schema = 0; }], ['a schema of 4.5', (p) => { p.header.schema = 4.5; }],
  ['an older schema with newer tables', (p) => { p.header.schema = 4; }],
  ['a wrong date', (p) => { p.header.madeAt = '<b>yesterday</b>'; }],
  ['an unknown kind', (p) => { Object.assign(p.header.files[0] ?? {}, { kind: 'script' }); }],
  ['a kind of an object', (p) => { Object.assign(p.header.files[0] ?? {}, { kind: 'constructor' }); }],
  ['a file twice', (p) => { p.header.files.push({ ...p.header.files[0]! }); p.files.push(p.files[0]!); }],
  ['a file that no row names', (p) => { p.header.files.push({ kind: 'portrait', id: newId(), bytes: 3 }); p.files.push(Buffer.from('abc')); }],
  ['a map without its picture', (p) => { p.header.files.shift(); p.files.shift(); }],
  ['a size that is too small', (p) => { p.header.files[0]!.bytes -= 1; }],
  ['a size that is not whole', (p) => { p.header.files[0]!.bytes += 0.5; }],
  ['a size below 0', (p) => { p.header.files[0]!.bytes *= -1; }],
  ['a huge size', (p) => { p.header.files[0]!.bytes = 31 * 1024 * 1024; }],
  ['an id with a path', (p) => {
    p.header.files[0]!.id = '../../../../devices.json';
    const { columns, rows } = table(p, 'map');
    rows[0]![columns.indexOf('picture_id')] = '../../../../devices.json';
  }],
  put('map', 'grid_id', '../../../../../../x.json'), put('map', 'id', '../x'), put('token', 'portrait_id', '../../devices.json', PLAYER),
  put('token', 'id', 'short'), put('token', 'art', 'pictures/x/picture.jpg'), put('token', 'art', '../goblin'),
  put('token', 'art', 'portrait/aaaaaaaaaaaaaaaaaaaaaa', PLAYER),
  put('token', 'name', 'a\u0000b'), put('token', 'name', 'A name that is longer than players can have', PLAYER),
  put('token', 'label', 'Someone', PLAYER), put('token', 'size', 'endless'), put('token', 'conditions', '["dead"]'),
  put('token', 'conditions', '["prone","prone"]'), put('token', 'conditions', '{'), put('token', 'kind', 'dm'),
  put('token', 'shown', 2), put('token', 'hp_now', 9999, MONSTER), put('token', 'modifier', 999), put('token', 'portrait_id', newId(), MONSTER),
  put('token', 'rules_id', '../../x', MONSTER), put('token', 'rules_id', 'm-goblin', PLAYER), put('token', 'rules_edition', '5e', MONSTER),
  put('map', 'cols', 2_000_000_000), put('map', 'cols', 100_000), put('map', 'rows', 0), put('map', 'cols', 1.5), put('map', 'cell_w', 0),
  put('map', 'revealed', 'AAAA'), put('map', 'revealed', '!!!'), put('map', 'revealed', 7), put('map', 'centre_x', 0.123),
  put('map', 'created_at', 'x'.repeat(40)), put('map', 'created_at', '2026-13-45T99:99:99Z'), put('map', 'name', ''),
  put('map', 'scale', 3), put('map', 'tile_px', 7),
  put('campaign', 'table_map_id', newId()), put('campaign', 'table_map_id', null), put('campaign', 'edition', '3.5'), many('campaign', 1),
  put('placement', 'col', 99), put('placement', 'map_id', newId()), put('placement', 'col', -1),
  put('character', 'ac', 99), put('character', 'class_level', 'x'.repeat(61)), put('character', 'speed', 'a\nb'),
  put('character', 'updated_at', 'now'), put('character', 'token_id', newId()),
  ['the details of a monster', (p) => {
    const { columns, rows } = table(p, 'token');
    const goblin = rows.find((r) => r[columns.indexOf('kind')] === 'monster')?.[columns.indexOf('id')] ?? null;
    table(p, 'character').rows[0]![0] = goblin;
  }],
  put('note', 'body', ''), put('note', 'body', 'x'.repeat(5001)), put('note', 'version', 'v1'),
  put('handout', 'body', 'x'.repeat(601), ['name', 'Riddle']), put('handout', 'turn', 45), put('handout', 'version', '../x', ['name', 'Riddle']),
  put('fight', 'turn_id', newId()), put('fight', 'round', -1), put('fight_entry', 'place', 7), put('fight_entry', 'score', 1000),
  put('scene', 'name', ''), put('scene', 'place', 5), put('scene', 'ambience', '["../../x"]'), put('scene', 'ambience', '{}', ['name', 'Ambush']),
  put('scene', 'ambience', JSON.stringify(Array.from({ length: 7 }, newId)), ['name', 'Ambush']), put('scene', 'music_id', '../../x', ['name', 'Ambush']),
  put('scene', 'music_volume', 101, ['name', 'Ambush']), put('scene', 'music_volume', 55, ['name', 'Ambush']), put('scene', 'handout_id', newId()),
  put('sound', 'ref', '../../devices.json', ['source', 'file']), put('sound', 'ref', '../x', ['source', 'youtube']),
  put('sound', 'tags', '[1]'), put('sound', 'format', 'exe', ['source', 'file']), put('sound', 'duration_ms', -5, ['source', 'file']),
  many('token', 100, PLAYER), many('token', 20_000, MONSTER), many('handout', 200), many('scene', 99),
  ['more than 100 maps', (p) => {
    const { columns, rows } = table(p, 'map');
    for (let i = 0; i < 100; i += 1) {
      const id = newId();
      rows.push(rows[1]!.map((v, c) => (columns[c] === 'id' ? newId() : columns[c] === 'picture_id' ? id : v)));
      p.header.files.push({ kind: 'map', id, bytes: 1 });
      p.files.push(Buffer.from('x'));
    }
  }],
];

test('a hostile file is refused before anything of it is used', { timeout: 300_000 }, async (t) => {
  const from = await house(t, busyCampaign);
  const to = await house(t);
  const good = await from.export();
  const before = [contentOf(to.db.sql), await dataFiles(to.dataDir)];
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let attack = ATTACKS[next++]; attack; attack = ATTACKS[next++]) {
      const [what, change] = attack;
      const parts = unpackFile(good);
      change(parts);
      await assert.rejects(to.take(packFile(parts)), refusedAs('damaged'), what);
    }
  }));
  // JSON that no JSON.stringify makes.
  const { header } = unpackFile(good);
  const text = JSON.stringify(header);
  for (const [what, json] of [
    ['a prototype', text.replace('{', '{"__proto__":{"schema":5},')], ['deep nesting', '['.repeat(5_000_000)],
    ['a number out of range', text.replace('"schema":5', '"schema":1e999')], ['no JSON', 'x'], ['nothing', ''], ['null', 'null'], ['a list', '[]'],
  ] as const) await assert.rejects(to.take(packHeader(Buffer.from(json))), refusedAs('damaged'), what);
  await assert.rejects(to.take(packHeader(Buffer.from([0x7b, 0xff, 0x7d]))), refusedAs('damaged'), 'not UTF-8');
  const after = (await dataFiles(to.dataDir)).filter((name) => !name.endsWith('.upload'));
  assert.deepEqual([contentOf(to.db.sql), after], before);
  assert.deepEqual(to.lines, []);
});

test('what nothing has checked does not come along: spaces around conditions, and a grid that a map does not have', async (t) => {
  const parts = unpackFile(await (await house(t, busyCampaign)).export());
  const cave: [string, unknown] = ['name', 'Cave'];
  for (const [, change] of [
    put('token', 'conditions', `[ "prone"${' '.repeat(19_000)}]`, MONSTER), put('token', 'conditions', ' '.repeat(19_000) + '[]', PLAYER),
    put('map', 'revealed', 'A'.repeat(20_000), cave), ...['tile_px', 'x0', 'y0', 'cell_w', 'cell_h', 'cols', 'rows', 'centre_x', 'centre_y']
      .map((column) => put('map', column, 7, cave)),
  ]) change(parts);
  const to = await house(t);
  assert.ok((await to.imports.replace((await to.take(packFile(parts))).importId, quiet)).ok);
  assert.deepEqual(to.db.sql.prepare('SELECT DISTINCT conditions FROM token ORDER BY conditions').all().map((row) => row.conditions), ['["prone"]', '[]']);
  assert.deepEqual({ ...to.db.sql.prepare(`SELECT grid_id, tile_px, x0, y0, cell_w, cell_h, cols, rows, revealed, centre_x, centre_y
    FROM map WHERE name = 'Cave'`).get() }, {
    grid_id: null, tile_px: null, x0: null, y0: null, cell_w: null, cell_h: null, cols: null, rows: null, revealed: null, centre_x: null, centre_y: null,
  });
});

test('names lose what cannot be seen, and unknown entries and sounds that are not in the file do not stop an import', async (t) => {
  const parts = unpackFile(await (await house(t, busyCampaign)).export());
  for (const [, change] of [put('map', 'name', 'The\u202e inn\u200b'), put('token', 'rules_id', 'm-from-the-future', MONSTER)]) change(parts);
  const index = parts.header.files.findIndex(({ kind }) => kind === 'sound');
  parts.header.files.splice(index, 1);
  parts.files.splice(index, 1);
  const to = await house(t);
  const { importId } = await to.take(packFile(parts));
  assert.deepEqual(await to.imports.replace(importId, quiet), { ok: true, count: 0 });
  assert.equal(readMaps(to.db.sql)[0]?.name, 'The inn');
  const rain = readSounds(to.db.sql).find(({ name }) => name === 'Rain')?.source;
  assert.ok(rain?.kind === 'file' && to.soundFiles.isMissing(rain));
});

/** The new files are gone, and the campaign and the files of before are there. */
async function assertUntouched(to: House, before: [unknown, string[]], what: string): Promise<void> {
  assert.deepEqual(contentOf(to.db.sql), before[0], what);
  assert.deepEqual((await dataFiles(to.dataDir)).filter((name) => !name.startsWith('tmp')), before[1], what);
  assert.deepEqual((await readdir(join(to.dataDir, 'tmp'))).filter((n) => /part|import$/.test(n)), [], what);
  assert.ok(!(await readdir(to.dataDir)).includes('campaign.db.new'), what);
}

test('a picture or sound that is not one, a bomb, or another size stops the import, and nothing of it stays', async (t) => {
  const good = await (await house(t, busyCampaign)).export();
  const bomb = await sharp({ create: { width: 12_100, height: 9000, channels: 3, background: '#000' } }).png().toBuffer();
  assert.ok(bomb.length < 2_000_000);
  const to = await house(t);
  const before: [unknown, string[]] = [contentOf(to.db.sql), await dataFiles(to.dataDir).then((n) => n.filter((x) => !x.startsWith('tmp')))];
  for (const [what, index, content, error] of [
    ['a script as a map', 1, Buffer.from('<script>alert(1)</script>'), 'a picture could not be used'],
    ['a bomb as a map', 0, bomb, 'a picture could not be used'], ['a bomb as a handout', 2, bomb, 'a picture could not be used'],
    ['a bomb as a portrait', 3, bomb, 'a picture could not be used'], ['another size', 1, await picture(1, 300, 90), 'the new campaign was refused'],
    ['a script as a sound', 4, Buffer.from('<script>alert(1)</script>'), 'a sound could not be used'],
  ] as const) {
    const parts = unpackFile(good);
    parts.files[index] = content;
    parts.header.files[index]!.bytes = content.length;
    const { importId } = await to.take(packFile(parts));
    to.lines.length = 0;
    assert.deepEqual(await to.imports.replace(importId, quiet), { ok: false, error: 'import-failed' }, what);
    assert.deepEqual(to.lines, [`Could not import the campaign: ${error}.`]);
    assert.ok(!to.imports.has(importId));
    await assertUntouched(to, before, what);
  }
  assert.deepEqual(to.db.backups(), []);
});

test('what the sound itself says wins over its row', async (t) => {
  const parts = unpackFile(await (await house(t, busyCampaign)).export());
  for (const [, change] of [put('sound', 'format', 'mp3', ['source', 'file']), put('sound', 'duration_ms', 999_999, ['source', 'file'])]) change(parts);
  const to = await house(t);
  assert.ok((await to.imports.replace((await to.take(packFile(parts))).importId, quiet)).ok);
  const rain = readSounds(to.db.sql).find(({ name }) => name === 'Rain')?.source;
  assert.ok(rain?.kind === 'file');
  assert.deepEqual([rain.format, rain.durationMs], ['wav', 200]);
});

test('a failure at any step leaves the old campaign, and none of the new files', async (t) => {
  const file = await (await house(t, busyCampaign)).export();
  let failAt: RestoreStep | null = null;
  const to = await house(t, firstMap, {
    onRestoreStep(step) {
      if (step === failAt) throw new Error('secret words of the file');
    },
  });
  const before: [unknown, string[]] = [contentOf(to.db.sql), await dataFiles(to.dataDir).then((n) => n.filter((x) => !x.startsWith('tmp')))];
  for (const step of ['copied', 'checked', 'backed-up', 'closed'] as const) {
    const { importId } = await to.take(file);
    failAt = step;
    assert.deepEqual(await to.imports.replace(importId, quiet), { ok: false, error: 'import-failed' }, step);
    failAt = null;
    await assertUntouched(to, before, step);
  }
  assert.ok(!to.lines.join().includes('secret'), to.lines.join());

  // Every picture job, one after the other.
  const { prepare, cut } = to.images;
  for (let n = 1; n <= 5; n += 1) {
    let calls = 0;
    const step = <A extends unknown[], R>(work: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
      calls += 1;
      return calls === n ? Promise.reject(new ImageFailure('damaged')) : work(...args);
    };
    Object.assign(to.images, { prepare: step(prepare), cut: step(cut) });
    const { importId } = await to.take(file);
    assert.deepEqual(await to.imports.replace(importId, quiet), { ok: false, error: 'import-failed' }, `job ${n}`);
    await assertUntouched(to, before, `job ${n}`);
  }
  Object.assign(to.images, { prepare, cut });
  assert.ok((await to.imports.replace((await to.take(file)).importId, quiet)).ok, 'and then it works');
});

test('after no space and no backup the file waits for another try, and nothing has begun without space', async (t) => {
  const file = await (await house(t, busyCampaign)).export();
  let free = 1e12;
  const to = await house(t, firstMap, { free: async () => free });
  const before: [unknown, string[]] = [contentOf(to.db.sql), await dataFiles(to.dataDir).then((n) => n.filter((x) => !x.startsWith('tmp')))];
  let begun = 0;
  const replace = (): Promise<Result> => to.imports.replace(importId, quiet, () => { begun += 1; });
  let { importId } = await to.take(file);
  free = file.length;
  assert.deepEqual(await replace(), { ok: false, error: 'no-space' });
  assert.deepEqual([begun, to.imports.has(importId)], [0, true]);
  free = 1e12;
  const backups = join(to.dataDir, 'backups');
  await rm(backups, { recursive: true, force: true });
  await writeFile(backups, 'not a folder');
  assert.deepEqual(await replace(), { ok: false, error: 'backup-failed' });
  assert.deepEqual([begun, to.imports.has(importId)], [1, true]);
  await rm(backups);
  // The disk fills up on the way.
  const { prepare } = to.images;
  to.images.prepare = async () => {
    free = 0;
    throw new ImageFailure('save-failed');
  };
  assert.deepEqual(await replace(), { ok: false, error: 'no-space' });
  to.images.prepare = prepare;
  await to.imports.forget(importId);
  await assertUntouched(to, before, 'after all three');
  // One that was stopped does not wait on.
  free = 1e12;
  ({ importId } = await to.take(file));
  to.images.prepare = async () => {
    void to.imports.forget(importId);
    free = 0;
    throw new ImageFailure('save-failed');
  };
  await replace();
  to.images.prepare = prepare;
  assert.equal(to.imports.has(importId), false);
  await assertUntouched(to, before, 'stopped');
  free = 1e12;
  ({ importId } = await to.take(file));
  free = 0;
  assert.equal((await replace()).ok, false);
  free = 1e12;
  assert.ok((await replace()).ok, 'the second try');
});

test('a file waits for an hour or until the next one, and an import can be stopped', async (t) => {
  const file = await (await house(t, busyCampaign)).export();
  const to = await house(t);
  const first = await to.take(file);
  const second = await to.take(file);
  assert.deepEqual([to.imports.has(first.importId), to.imports.has(second.importId)], [false, true]);
  assert.deepEqual(await to.imports.replace(first.importId, quiet), { ok: false, error: 'unknown-import' });
  const waiting = async (dataDir: string): Promise<number> =>
    (await readdir(join(dataDir, 'tmp'))).filter((name) => name.endsWith('.import')).length;
  assert.equal(await waiting(to.dataDir), 1);
  await to.imports.forget('another');
  assert.ok(to.imports.has(second.importId));
  await to.imports.forget(second.importId);
  assert.deepEqual([to.imports.has(second.importId), await waiting(to.dataDir)], [false, 0]);

  const before: [unknown, string[]] = [contentOf(to.db.sql), await dataFiles(to.dataDir).then((n) => n.filter((x) => !x.startsWith('tmp')))];
  const { importId } = await to.take(file);
  const running = to.imports.replace(importId, () => void to.imports.forget(importId));
  assert.deepEqual(await running, { ok: false, error: 'import-failed' });
  await assertUntouched(to, before, 'stopped');

  const gone = new AbortController();
  const path = join(to.dataDir, 'tmp', 'x.upload');
  await writeFile(path, file);
  const checking = to.imports.take(path, gone.signal);
  setTimeout(() => gone.abort(), 20);
  await assert.rejects(checking, { name: 'AbortError' });

  const hasty = await house(t, firstMap, { keepMs: 100, replaceMs: 1, checkMs: 30_000 });
  const late = await hasty.take(file);
  assert.deepEqual(await hasty.imports.replace(late.importId, quiet), { ok: false, error: 'import-failed' });
  const forgotten = await hasty.take(file);
  await until(() => !hasty.imports.has(forgotten.importId), 'the file to be forgotten');
  const slow = await house(t, firstMap, { checkMs: 1 });
  await assert.rejects(slow.take(file), refusedAs('damaged'), 'a check that takes too long');
  assert.deepEqual(NEVER.aborted, false);
  assert.ok(!(new StorageLost('') instanceof FileRefused));
});

test('a file that this computer wrote is taken by itself, and data that is not of the campaign is not touched', async (t) => {
  const from = await house(t, busyCampaign);
  const own = ['devices.json', 'phones.json', 'password.json', 'running.json', 'state.json'];
  for (const name of own) await writeFile(join(from.dataDir, name), `secret ${name}`);
  const file = await from.export();
  assert.ok(!file.includes('secret '));
  assert.ok((await from.imports.replace((await from.take(file)).importId, quiet)).ok);
  for (const name of own) assert.equal(await readFile(join(from.dataDir, name), 'utf8'), `secret ${name}`);
  const again = await openHouse(t, (from.db.close(), from.dataDir));
  assert.equal(readMaps(again.db.sql).length, 2);
});
