/** Packs of built-in sounds: switched, filled up, updated from a library without them, and carried by backups and files. */
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Actor } from '../../src/server/campaign.ts';
import { newId } from '../../src/server/campaign.ts';
import { openDb } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import { createSoundDesk } from '../../src/server/sound-desk.ts';
import type { SoundDesk } from '../../src/server/sound-desk.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import type { SoundFiles } from '../../src/server/sound-files.ts';
import {
  addSound, copySounds, deleteSound, editSound, packOf, putBack, readPacks, readSounds, setOwnVolume, switchPack,
} from '../../src/server/sound-library.ts';
import type { SoundRow } from '../../src/server/sound-library.ts';
import { STARTER_SOUNDS } from '../../src/server/starter-sounds.ts';
import { COMMAND_ROLES, SOUND_LIMITS } from '../../src/shared/protocol.ts';
import type { PackState, Result, SoundCommand } from '../../src/shared/protocol.ts';
import { PACK_GROUPS, SOUND_PACKS } from '../../src/shared/sound-packs.ts';
import { house, packFile, unpackFile } from './campaign-file-rig.ts';
import type { House } from './campaign-file-rig.ts';
import { campaignRig, firstCampaign } from './campaign-rig.ts';
import { atEnd, tempDir } from './helpers.ts';
import { makeOlder } from './old-campaign.ts';
import { FIRST_ON, FIRST_SOUNDS, inPack } from './pack-helpers.ts';

const LAPTOP: Actor = { kind: 'screen', role: 'dm', connId: 'd1', clientId: 'laptop' };
const PHONE: Actor = { kind: 'screen', role: 'dm', connId: 'd2', clientId: 'phone' };
const SPACE = inPack('space');
const BASICS = inPack('basics');
const namesOf = (sounds: readonly { name: string }[]): string[] => sounds.map(({ name }) => name);

interface Rig {
  db: Db; desk: SoundDesk; files: SoundFiles; assets: string;
  /** How many times the views were sent anew. */
  told: number;
  run(cmd: SoundCommand, actor?: Actor): Promise<Result>;
  pack(id: string): PackState;
}

function deskOn(t: TestContext, db: Db, files: SoundFiles, assets: string): Rig {
  const desk = createSoundDesk({
    db, files, now: () => performance.now(), checkVideo: async () => 'ok', isBusy: () => false, videoArea: () => null,
  });
  for (const actor of [LAPTOP, PHONE]) desk.joined(actor);
  atEnd(t, async () => desk.close());
  const r: Rig = {
    db, desk, files, assets, told: 0,
    run: async (cmd, actor = LAPTOP) => desk.run(actor, cmd),
    pack: (id) => desk.dmPart(LAPTOP).packs.find((pack) => pack.id === id) ?? assert.fail(`no pack ${id}`),
  };
  desk.onChange(() => { r.told += 1; });
  return r;
}

/** `before` changes the library before the app first opens it. */
async function rig(t: TestContext, before: (db: Db) => void = () => undefined): Promise<Rig> {
  const root = await tempDir(t);
  const assets = join(root, 'assets', 'sounds');
  await mkdir(assets, { recursive: true });
  await Promise.all(STARTER_SOUNDS.map(({ id, format }) => writeFile(join(assets, `${id}.${format}`), 'x')));
  const db = await firstCampaign(join(root, 'data'));
  t.after(() => db.sql.isOpen && db.close());
  before(db);
  const files = createSoundFiles(join(root, 'data'), join(root, 'assets'));
  await files.look();
  return deskOn(t, db, files, assets);
}

/** Fills the library with the DM's own sounds until this many places are free. */
function fillUp(db: Db, free: number): void {
  db.change((sql) => {
    const count = readSounds(sql).length;
    for (let i = count; i < SOUND_LIMITS.sounds - free; i += 1) {
      addSound(sql, { name: `Own ${i}`, group: 'music', tags: [], source: { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false } });
    }
  });
}
const removeOwn = (db: Db): void => db.change((sql) => {
  for (const { id, source } of readSounds(sql)) if (source.kind === 'youtube') deleteSound(sql, id);
});

/** A library as the last version without packs left it: the first 27 sounds, without those the DM has deleted. */
function asBeforePacks(db: Db, deleted: readonly string[] = []): void {
  db.change((sql) => {
    putBack(sql, ['basics']);
    sql.exec('UPDATE sound_settings SET starters_added = 1');
    for (const { id, name } of readSounds(sql)) if (deleted.includes(name)) deleteSound(sql, id);
  });
}

// ---- The catalogue

test('every built-in sound is in a pack, and every pack has a place on the screen', () => {
  assert.deepEqual(PACK_GROUPS.map(({ heading }) => heading), ['Other worlds', 'High fantasy', 'Modern and future', 'Any game']);
  assert.equal(new Set(SOUND_PACKS.map(({ id }) => id)).size, SOUND_PACKS.length);
  assert.deepEqual(new Set(STARTER_SOUNDS.map(({ pack }) => pack)), new Set(SOUND_PACKS.map(({ id }) => id)));
  assert.deepEqual(FIRST_ON, [...PACK_GROUPS[1]?.packs.map(({ id }) => id) ?? [], 'table']);
  for (const { pack, quick, id } of STARTER_SOUNDS) if (pack !== 'basics') assert.equal(quick, null, id);
});

// ---- On, off and back

test('a new library has the sounds of High fantasy and Table moments, and no others', async (t) => {
  const r = await rig(t);
  const { sounds } = r.desk.library();
  assert.deepEqual(namesOf(sounds), namesOf(FIRST_SOUNDS));
  for (const { id } of SOUND_PACKS) {
    const on = FIRST_ON.includes(id);
    const total = inPack(id).length;
    assert.deepEqual(r.pack(id), {
      id, on, filled: on, total, inLibrary: on ? total : 0, filesMissing: 0, quickCount: id === 'basics' ? 6 : 0,
    });
  }
  assert.equal(r.desk.dmPart(LAPTOP).librarySize, FIRST_SOUNDS.length);
  assert.deepEqual(sounds.map(({ pack }) => pack), FIRST_SOUNDS.map(({ pack }) => pack));
});

test('a pack is filled when it is first switched on, in one change, and off deletes nothing', async (t) => {
  const r = await rig(t);
  const before = r.desk.library().library;
  // Two devices at once: the second has nothing left to do.
  const answers = await Promise.all([r.run({ name: 'sound.pack', packId: 'space', on: true }),
    r.run({ name: 'sound.pack', packId: 'space', on: true }, PHONE)]);
  assert.deepEqual(answers, [{ ok: true, added: SPACE.length, notAdded: 0 }, { ok: true, added: 0, notAdded: 0 }]);
  assert.equal(r.told, 1);
  assert.deepEqual([r.pack('space').on, r.pack('space').inLibrary], [true, SPACE.length]);
  const filled = r.desk.library();
  assert.notEqual(filled.library, before);
  assert.deepEqual(namesOf(filled.sounds.filter(({ pack }) => pack === 'space')), namesOf(SPACE));

  const [effect] = filled.sounds.filter(({ pack, group }) => pack === 'space' && group === 'effect');
  assert.ok(effect);
  await r.run({ name: 'sound.quick', soundId: effect.id, on: true });
  const version = r.desk.library().library;
  assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'space', on: false }), { ok: true, added: 0, notAdded: 0 });
  assert.deepEqual([r.pack('space').on, r.pack('space').inLibrary, r.pack('space').quickCount], [false, SPACE.length, 1]);
  assert.notEqual(r.desk.library().library, version, 'other devices fetch the list again');
  assert.ok(r.desk.dmPart(PHONE).quick.some(({ id }) => id === effect.id));
});

test('off leaves what plays alone', async (t) => {
  const r = await rig(t);
  await r.run({ name: 'sound.output', to: 'here' });
  await r.run({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } });
  const rain = r.desk.library().sounds.find(({ name }) => name === 'Rain')?.id ?? '';
  assert.deepEqual(await r.run({ name: 'sound.play', soundId: rain, at: performance.now() }), { ok: true });
  await r.run({ name: 'sound.pack', packId: 'basics', on: false });
  assert.deepEqual(r.desk.dmPart(LAPTOP).ambience.map(({ soundId }) => soundId), [rain]);
  assert.deepEqual(await r.run({ name: 'sound.play', soundId: rain, at: performance.now() }), { ok: true });
});

test('deleted sounds come back only through Put back', async (t) => {
  const r = await rig(t);
  await r.run({ name: 'sound.pack', packId: 'space', on: true });
  const idOf = (name: string): string => r.desk.library().sounds.find((s) => s.name === name)?.id ?? assert.fail(name);
  const [first, second] = [SPACE[0]?.name ?? '', SPACE[1]?.name ?? ''];
  for (const name of [first, second, 'Rain']) await r.run({ name: 'sound.delete', soundId: idOf(name) });
  for (const on of [false, true]) {
    assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'space', on }), { ok: true, added: 0, notAdded: 0 });
  }
  assert.equal(r.pack('space').inLibrary, SPACE.length - 2);
  r.desk.reload();
  assert.equal(r.pack('basics').inLibrary, BASICS.length - 1);

  r.told = 0;
  const both = await Promise.all([r.run({ name: 'sound.putBack', packId: 'space' }), r.run({ name: 'sound.putBack', packId: 'space' }, PHONE)]);
  assert.deepEqual(both, [{ ok: true, added: 2, notAdded: 0 }, { ok: true, added: 0, notAdded: 0 }]);
  assert.deepEqual([r.told, r.pack('space').inLibrary, r.pack('basics').inLibrary], [1, SPACE.length, BASICS.length - 1]);

  // All packs that are on, and not the others.
  await r.run({ name: 'sound.delete', soundId: idOf(first) });
  await r.run({ name: 'sound.pack', packId: 'space', on: false });
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: null }), { ok: true, added: 1, notAdded: 0 });
  assert.deepEqual([r.pack('space').inLibrary, r.pack('basics').inLibrary], [SPACE.length - 1, BASICS.length]);
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: 'space' }), { ok: false, error: 'not-allowed' });
});

test('a pack whose sounds were all deleted stays empty when it is switched on again', async (t) => {
  const r = await rig(t);
  for (const { id, pack } of r.desk.library().sounds) if (pack === 'table') await r.run({ name: 'sound.delete', soundId: id });
  r.desk.reload();
  assert.deepEqual([r.pack('table').on, r.pack('table').inLibrary], [true, 0]);
  for (const on of [false, true]) {
    assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'table', on }), { ok: true, added: 0, notAdded: 0 });
  }
  assert.deepEqual([r.pack('table').on, r.pack('table').inLibrary], [true, 0]);
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: 'table' }), { ok: true, added: inPack('table').length, notAdded: 0 });
});

test('the first time on adds the rest of a pack of which some sounds are there', async (t) => {
  const r = await rig(t);
  const [first] = SPACE;
  assert.ok(first);
  const { id: starterId, name, group, format, durationMs } = first;
  r.desk.add({ name: 'My stars', group, tags: [], source: { kind: 'starter', starterId, format, durationMs } });
  assert.deepEqual([r.pack('space').on, r.pack('space').filled, r.pack('space').inLibrary], [false, false, 1]);
  await r.run({ name: 'sound.pack', packId: 'space', on: false });
  assert.equal(r.pack('space').filled, false, 'off is not a first time');
  assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'space', on: true }), { ok: true, added: SPACE.length - 1, notAdded: 0 });
  assert.deepEqual([r.pack('space').filled, r.pack('space').inLibrary], [true, SPACE.length]);
  const names = namesOf(r.desk.library().sounds);
  assert.deepEqual([names.includes('My stars'), names.includes(name)], [true, false], 'the one that was there stays as it was');
});

test('a full library takes a part of a pack, or none and leaves it off', async (t) => {
  const r = await rig(t);
  fillUp(r.db, 0);
  r.desk.reload();
  const { library } = r.desk.library();
  assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'space', on: true }), { ok: false, error: 'limit' });
  assert.deepEqual([r.pack('space').on, r.pack('space').inLibrary, r.told, r.desk.library().library], [false, 0, 0, library]);
  assert.equal(r.pack('space').filled, false);

  removeOwn(r.db);
  fillUp(r.db, 4);
  r.desk.reload();
  assert.deepEqual(await r.run({ name: 'sound.pack', packId: 'space', on: true }), { ok: true, added: 4, notAdded: SPACE.length - 4 });
  assert.deepEqual([r.pack('space').on, r.pack('space').filled, r.pack('space').inLibrary], [true, true, 4]);
  assert.equal(r.desk.dmPart(LAPTOP).librarySize, SOUND_LIMITS.sounds);
  for (const packId of ['space', null]) assert.deepEqual(await r.run({ name: 'sound.putBack', packId }), { ok: false, error: 'limit' });

  await r.run({ name: 'sound.delete', soundId: r.desk.library().sounds.find(({ pack }) => pack === null)?.id ?? '' });
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: 'space' }), { ok: true, added: 1, notAdded: SPACE.length - 5 });
  removeOwn(r.db);
  r.desk.reload();
  for (const on of [false, true]) await r.run({ name: 'sound.pack', packId: 'space', on });
  assert.equal(r.pack('space').inLibrary, 5, 'filled in part is filled');
});

test('missing files are counted, from one look at the folder', async (t) => {
  const r = await rig(t);
  const [a, b, c] = SPACE;
  assert.ok(a && b && c);
  for (const { id, format } of [a, b]) await rm(join(r.assets, `${id}.${format}`));
  assert.equal(r.pack('space').filesMissing, 0, 'no view looks at the disk');
  await r.files.look();
  r.desk.reload();
  assert.deepEqual([r.pack('space').filesMissing, r.pack('basics').filesMissing], [2, 0]);
  await r.run({ name: 'sound.pack', packId: 'space', on: true });
  assert.deepEqual(namesOf(r.desk.library().sounds.filter(({ missing }) => missing)), namesOf([a, b]));

  // One that is found to be gone when it is opened.
  await rm(join(r.assets, `${c.id}.${c.format}`));
  assert.equal(await r.files.open({ kind: 'starter', starterId: c.id, format: c.format, durationMs: c.durationMs }), null);
  assert.equal(r.pack('space').filesMissing, 3);
});

test('only a built-in sound is in a pack, whatever the ids and names of others are', async (t) => {
  const r = await rig(t);
  const add = (source: Parameters<SoundDesk['add']>[0]['source']): string => r.desk.add({ name: 'Rain', group: 'ambience', tags: [], source });
  const own = add({ kind: 'file', fileId: 'rain'.padEnd(22, 'x'), format: 'mp3', durationMs: 5 });
  const odd = add({ kind: 'file', fileId: 'airlock', format: 'mp3', durationMs: 5 });
  const old = add({ kind: 'starter', starterId: 'no-longer-there', format: 'mp3', durationMs: 5 });
  const packOf = (id: string): string | null | undefined => r.desk.library().sounds.find((s) => s.id === id)?.pack;
  assert.deepEqual([own, odd, old].map(packOf), [null, null, null]);
  assert.equal(r.pack('space').inLibrary, 0);
});

test('only a DM may switch packs, and players are told nothing of them', async (t) => {
  for (const name of ['sound.pack', 'sound.putBack'] as const) assert.deepEqual(COMMAND_ROLES[name], ['dm']);
  const r = await campaignRig(t);
  const quiet = JSON.stringify(r.tableView());
  for (const cmd of [{ name: 'sound.pack', packId: 'space', on: true }, { name: 'sound.putBack', packId: null }] as const) {
    assert.deepEqual(await r.table(cmd), { ok: false, error: 'not-allowed' });
  }
  assert.deepEqual(await r.dm({ name: 'sound.pack', packId: 'nothing', on: true }), { ok: false, error: 'not-allowed' });
  assert.deepEqual(await r.dm({ name: 'sound.pack', packId: 'space', on: true }), { ok: true, added: SPACE.length, notAdded: 0 });
  assert.ok(r.view().sound.packs.some(({ id, on }) => id === 'space' && on));
  assert.equal(JSON.stringify(r.tableView()), quiet);
});

// ---- Updates

async function updated(t: TestContext, change: (db: Db) => void): Promise<Rig> {
  const dataDir = join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir);
  change(db);
  db.close();
  await makeOlder(dataDir, 5);
  const now = await openDb({ dataDir, log: () => undefined });
  t.after(() => now.db.sql.isOpen && now.db.close());
  return deskOn(t, now.db, createSoundFiles(dataDir, join(dataDir, '..', 'assets')), '');
}

test('an update adds the new packs once, and leaves deleted sounds deleted', async (t) => {
  const r = await updated(t, (db) => asBeforePacks(db, ['Rain', 'Roar']));
  assert.deepEqual([...readPacks(r.db.sql)], SOUND_PACKS.map(({ id }) => [id, { on: FIRST_ON.includes(id), filled: FIRST_ON.includes(id) }]));
  assert.deepEqual([r.pack('basics').on, r.pack('basics').inLibrary], [true, BASICS.length - 2]);
  assert.deepEqual(namesOf(readSounds(r.db.sql)), namesOf(FIRST_SOUNDS).filter((name) => name !== 'Rain' && name !== 'Roar'));

  const owl = r.desk.library().sounds.find(({ name }) => name === 'Owl hoot')?.id ?? '';
  await r.run({ name: 'sound.delete', soundId: owl });
  await r.run({ name: 'sound.pack', packId: 'spells', on: false });
  r.desk.reload();
  assert.deepEqual([r.pack('wilds').inLibrary, r.pack('spells').on], [inPack('wilds').length - 1, false], 'only the first start decides');
});

test('an update of a library without any of the first sounds brings none of them back', async (t) => {
  const r = await updated(t, (db) => asBeforePacks(db, namesOf(BASICS)));
  for (const on of [false, true]) await r.run({ name: 'sound.pack', packId: 'basics', on });
  assert.deepEqual([r.pack('basics').on, r.pack('basics').filled, r.pack('basics').inLibrary], [true, true, 0]);
});

test('an update of a library that is almost full adds what fits, and packs with nothing stay off', async (t) => {
  const tavern = inPack('tavern').length;
  const r = await updated(t, (db) => {
    asBeforePacks(db);
    fillUp(db, tavern + 2);
  });
  assert.equal(r.desk.dmPart(LAPTOP).librarySize, SOUND_LIMITS.sounds);
  assert.deepEqual(['basics', 'tavern', 'town', 'wilds', 'table', 'space'].map((id) => [id, r.pack(id).on, r.pack(id).inLibrary]), [
    ['basics', true, BASICS.length], ['tavern', true, tavern], ['town', true, 2], ['wilds', false, 0], ['table', false, 0], ['space', false, 0],
  ]);
});

// ---- Backups and campaign files

test('a backup brings back which packs were on, and the library stays', async (t) => {
  const r = await rig(t);
  await r.run({ name: 'sound.pack', packId: 'space', on: true });
  await r.run({ name: 'sound.pack', packId: 'crypt', on: false });
  const { id } = await r.db.backup('made-by-you');
  await r.run({ name: 'sound.pack', packId: 'space', on: false });
  await r.run({ name: 'sound.pack', packId: 'crypt', on: true });
  await r.run({ name: 'sound.pack', packId: 'sea', on: true });
  const rain = r.desk.library().sounds.find(({ name }) => name === 'Rain')?.id ?? '';
  await r.run({ name: 'sound.delete', soundId: rain });
  const sounds = readSounds(r.db.sql);
  await r.db.restore(id);
  r.desk.reload();
  assert.deepEqual(['space', 'crypt', 'sea', 'basics'].map((pack) => r.pack(pack).on), [true, false, false, true]);
  assert.deepEqual(readSounds(r.db.sql), sounds);
});

test('a backup from before there were packs ends with the packs of a new library', async (t) => {
  const dataDir = join(await tempDir(t), 'data');
  const first = await firstCampaign(dataDir);
  asBeforePacks(first, ['Rain']);
  first.close();
  await makeOlder(dataDir, 5);
  const { db } = await openDb({ dataDir, log: () => undefined });
  t.after(() => db.close());
  const id = db.backups().find(({ reason }) => reason === 'before-update')?.id ?? '';
  const r = deskOn(t, db, createSoundFiles(dataDir, dataDir), '');
  await r.run({ name: 'sound.pack', packId: 'space', on: true });
  await r.run({ name: 'sound.pack', packId: 'temple', on: false });
  const sounds = readSounds(db.sql);
  await db.restore(id);
  r.desk.reload();
  assert.deepEqual(SOUND_PACKS.filter(({ id: pack }) => r.pack(pack).on).map(({ id: pack }) => pack), FIRST_ON);
  assert.deepEqual(readSounds(db.sql), sounds, 'Rain stays deleted, and the sounds of the pack that is off stay');
});

test('a pack that a backup switches on is filled if it never was in this library', async (t) => {
  const r = await rig(t);
  const copy = join(r.assets, 'copy.db');
  r.db.sql.prepare('VACUUM INTO ?').run(copy);
  const backup = new DatabaseSync(copy);
  t.after(() => backup.close());
  switchPack(backup, 'space', true);
  fillUp(r.db, 5);
  copySounds(r.db.sql, backup, () => {
    for (const name of ['One', 'Two']) {
      addSound(backup, { name, group: 'music', tags: [], source: { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable: false } });
    }
  });
  assert.deepEqual(readPacks(backup).get('space'), { on: true, filled: true });
  assert.equal(readSounds(backup).filter(({ source }) => source.kind === 'starter').length, FIRST_SOUNDS.length + 3, 'after the sounds of an import');
});

test('a backup or a file that has a pack on does not bring back what was deleted here', async (t) => {
  const r = await rig(t);
  await r.run({ name: 'sound.pack', packId: 'space', on: true });
  const { id: backupId } = await r.db.backup('made-by-you');
  for (const { id, pack } of r.desk.library().sounds) if (pack === 'space') await r.run({ name: 'sound.delete', soundId: id });
  await r.run({ name: 'sound.pack', packId: 'space', on: false });
  await r.db.restore(backupId);
  r.desk.reload();
  assert.deepEqual([r.pack('space').on, r.pack('space').filled, r.pack('space').inLibrary], [true, true, 0]);

  const to = await house(t);
  const other = deskOn(t, to.db, to.soundFiles, '');
  await other.run({ name: 'sound.pack', packId: 'space', on: true });
  for (const { id, pack } of other.desk.library().sounds) if (pack === 'space') await other.run({ name: 'sound.delete', soundId: id });
  await other.run({ name: 'sound.pack', packId: 'space', on: false });
  const { importId } = await to.take(await spaceFile(t, true));
  assert.deepEqual(await to.imports.replace(importId, () => undefined), { ok: true, count: 0 });
  other.desk.reload();
  assert.deepEqual([other.pack('space').on, other.pack('space').filled, other.pack('space').inLibrary], [true, true, 1], 'only the sound of the scene');
});

const addScene = (sql: DatabaseSync, ambience: readonly string[]): void => void sql.prepare(`INSERT INTO scene
  (id, campaign_id, name, place, map_id, handout_id, music_id, ambience, music_volume, ambience_volume)
  SELECT ?, campaign.id, 'Bridge', 0, table_map_id, NULL, NULL, ?, 50, 40 FROM campaign`).run(newId(), JSON.stringify(ambience));
/** A file whose one scene has a sound of the pack Space, which is on or off in it. */
async function spaceFile(t: TestContext, on: boolean): Promise<Buffer> {
  const from = await house(t);
  from.db.change((sql) => {
    switchPack(sql, 'space', true);
    switchPack(sql, 'space', on);
    switchPack(sql, 'table', false);
    addScene(sql, [readSounds(sql).find(({ name }) => name === 'Ship hum')?.id ?? '']);
  });
  return from.export();
}
const sceneSound = (db: Db): string | undefined => {
  const [id] = JSON.parse(String(db.sql.prepare('SELECT ambience FROM scene').get()?.ambience)) as string[];
  return readSounds(db.sql).find((sound) => sound.id === id)?.name;
};

test('a campaign file has its packs with it, and the pack of its scenes comes whole', async (t) => {
  const file = await spaceFile(t, true);
  assert.deepEqual(unpackFile(file).header.tables.sound_pack, { columns: ['id', 'is_on', 'is_filled'], rows: [['space', 1, 1], ['table', 0, 0]] });
  const to = await house(t);
  const r = deskOn(t, to.db, to.soundFiles, '');
  assert.equal(r.pack('space').inLibrary, 0);
  const { importId } = await to.take(file);
  assert.deepEqual(await to.imports.replace(importId, () => undefined), { ok: true, count: 0 });
  r.desk.reload();
  assert.deepEqual([r.pack('space').on, r.pack('space').inLibrary, r.pack('table').on, r.pack('basics').on], [true, SPACE.length, false, true]);
  assert.equal(r.desk.library().sounds.filter(({ name }) => name === 'Ship hum').length, 1, 'not once more for the scene');
  assert.equal(sceneSound(to.db), 'Ship hum');
});

/** Imports a file, and gives the ambience of its one scene as it is in the library then. */
async function importScene(to: House, file: Buffer): Promise<SoundRow[]> {
  const { importId } = await to.take(file);
  assert.deepEqual(await to.imports.replace(importId, () => undefined), { ok: true, count: 0 });
  const ids: unknown = JSON.parse(String(to.db.sql.prepare('SELECT ambience FROM scene').get()?.ambience));
  assert.ok(Array.isArray(ids));
  const sounds = readSounds(to.db.sql);
  return ids.map((id: unknown) => sounds.find((sound) => sound.id === id) ?? assert.fail('not in the library'));
}

test('a pack sound keeps the settings of the file when its pack is filled, and its format and length are ours', async (t) => {
  const from = await house(t);
  const hum = SPACE.find(({ name }) => name === 'Ship hum') ?? assert.fail();
  from.db.change((sql) => {
    switchPack(sql, 'space', true);
    const id = readSounds(sql).find(({ name }) => name === 'Ship hum')?.id ?? '';
    editSound(sql, id, { name: 'Our ship', group: 'ambience', tags: ['bridge'] });
    setOwnVolume(sql, id, 30);
    sql.prepare("UPDATE sound SET format = 'wav', duration_ms = 1 WHERE id = ?").run(id);
    addScene(sql, [id]);
  });
  const to = await house(t);
  const [sound] = await importScene(to, await from.export());
  assert.ok(sound);
  assert.deepEqual([sound.name, sound.tags, sound.volume], ['Our ship', ['bridge'], 30]);
  assert.deepEqual(sound.source, { kind: 'starter', starterId: hum.id, format: hum.format, durationMs: hum.durationMs });
  assert.equal(readSounds(to.db.sql).filter(({ source }) => packOf(source) === 'space').length, SPACE.length, 'not one more');
});

test('one video that is there twice, for the laptop and for the table, stays two sounds', async (t) => {
  const from = await house(t);
  from.db.change((sql) => addScene(sql, [false, true].map((onTable) =>
    addSound(sql, { name: 'Rain', group: 'ambience', tags: [], source: { kind: 'youtube', videoId: 'M7lc1UVf-VE', onTable } }))));
  const sounds = await importScene(await house(t), await from.export());
  assert.deepEqual(sounds.map(({ source }) => source.kind === 'youtube' && source.onTable), [false, true]);
});

test('a pack of which only the sounds of the file fit is on, and filled', async (t) => {
  const from = await house(t);
  from.db.change((sql) => {
    switchPack(sql, 'space', true);
    addScene(sql, readSounds(sql).filter(({ source }) => packOf(source) === 'space').slice(-3).map(({ id }) => id));
  });
  const to = await house(t);
  const r = deskOn(t, to.db, to.soundFiles, '');
  fillUp(to.db, 3);
  await importScene(to, await from.export());
  r.desk.reload();
  assert.deepEqual([r.pack('space').on, r.pack('space').filled, r.pack('space').inLibrary], [true, true, 3]);
  assert.equal(r.desk.dmPart(LAPTOP).librarySize, SOUND_LIMITS.sounds);
});

test('a file for a full library is taken: its own sounds come before the packs', async (t) => {
  const to = await house(t);
  const r = deskOn(t, to.db, to.soundFiles, '');
  fillUp(to.db, 1);
  const { importId } = await to.take(await spaceFile(t, true));
  assert.deepEqual(await to.imports.replace(importId, () => undefined), { ok: true, count: 0 });
  r.desk.reload();
  assert.equal(sceneSound(to.db), 'Ship hum');
  assert.deepEqual([r.pack('space').on, r.pack('space').inLibrary, r.desk.dmPart(LAPTOP).librarySize], [true, 1, SOUND_LIMITS.sounds]);
});

test('a campaign file from before there were packs ends with the packs of a new library', async (t) => {
  const { header, files } = unpackFile(await spaceFile(t, true));
  const { sound_pack: _, ...tables } = header.tables;
  const to = await house(t);
  const r = deskOn(t, to.db, to.soundFiles, '');
  await r.run({ name: 'sound.pack', packId: 'sea', on: true });
  await r.run({ name: 'sound.pack', packId: 'town', on: false });
  const { importId } = await to.take(packFile({ header: { ...header, schema: 5, tables }, files }));
  assert.deepEqual(await to.imports.replace(importId, () => undefined), { ok: true, count: 0 });
  r.desk.reload();
  assert.deepEqual(SOUND_PACKS.filter(({ id }) => r.pack(id).on).map(({ id }) => id), FIRST_ON);
  assert.equal(sceneSound(to.db), 'Ship hum', 'the scene keeps its sound, although its pack is off');
});

test('the switches survive a restart', async (t) => {
  const dataDir = join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir);
  const r = deskOn(t, db, createSoundFiles(dataDir, dataDir), '');
  await r.run({ name: 'sound.pack', packId: 'cyberpunk', on: true });
  await r.run({ name: 'sound.pack', packId: 'basics', on: false });
  db.close();
  const again = await firstCampaign(dataDir);
  t.after(() => again.close());
  const next = deskOn(t, again, createSoundFiles(dataDir, dataDir), '');
  assert.deepEqual(['cyberpunk', 'basics', 'tavern', 'space'].map((id) => next.pack(id).on), [true, false, true, false]);
});
