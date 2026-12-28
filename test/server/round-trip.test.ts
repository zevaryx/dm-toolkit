/**
 * A campaign with everything of phase 6 goes from one app to another through the real commands and addresses, is
 * played there, and the old campaign comes back (docs/design/phase-6.md, sections 8 and 9).
 */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.ts';
import type { DmView, ImportInfo } from '../../src/shared/protocol.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { DmClient } from '../e2e/dm-client.ts';
import { unpackFile } from './campaign-file-rig.ts';
import type { Parts } from './campaign-file-rig.ts';
import { allowTable, atEnd, CODE, fakePages, openTable, tempDir, until } from './helpers.ts';
import type { Client } from './helpers.ts';
import { paint } from './pictures-helpers.ts';
import { wav } from './sound-samples.ts';

interface House { dm: DmClient; table: Client; dataDir: string }
async function open(t: TestContext): Promise<House> {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  const dataDir = join(root, 'data');
  await allowTable(dataDir);
  const app = await createApp({ port: 0, host: '127.0.0.1', joinCode: CODE, dataDir, webDir, log: () => undefined });
  atEnd(t, () => app.close());
  const dm = await joinAsClient(`http://127.0.0.1:${app.port}`, CODE);
  atEnd(t, () => dm.close());
  const table = await openTable(app.port);
  await table.send({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } });
  return { dm, table, dataDir };
}

async function post(dm: DmClient, path: string, body: Uint8Array | string = ''): Promise<Response> {
  const reply = await fetch(`${dm.url}${path}`, {
    method: 'POST', headers: { origin: dm.url, cookie: dm.cookie }, body: typeof body === 'string' ? body : new Uint8Array(body),
  });
  assert.equal(reply.status, 200, path);
  return reply;
}
const exported = async (dm: DmClient): Promise<Buffer> => Buffer.from(await (await post(dm, '/api/campaign-file/export')).arrayBuffer());
async function bring(dm: DmClient, file: Buffer): Promise<ImportInfo> {
  const info = await (await post(dm, '/api/campaign-file', file)).json() as ImportInfo;
  await dm.must({ name: 'campaign.import', importId: info.importId });
  return info;
}

const picture = (seed: number, w: number, h: number): Promise<Buffer> =>
  paint(w, h, (x, y) => [(x * 3 + seed) % 256, (y * 5) % 256, seed]).png().toBuffer();

interface Made { cave: string; ambush: string; kira: string; portraitId: string }
/** Two maps, characters with portraits, stat blocks, a fight that runs, notes, handouts and scenes with sounds. `shade`: of its pictures and sounds. */
async function prepare(dm: DmClient, shade = 0): Promise<Made> {
  const tavern = await dm.starterMap('temple');
  await dm.areas('reveal');
  const add = async (name: string, seed: number): Promise<{ tokenId: string; portraitId: string }> => {
    const { portraitId } = await (await post(dm, '/api/portraits?x=0.25&y=0&side=1', await picture(seed + shade, 600, 300))).json() as { portraitId: string };
    const tokenId = await dm.must({
      name: 'token.add', mapId: tavern, kind: 'player', art: 'ranger', text: name, label: '', size: 'medium', count: 1,
      near: { col: 5, row: seed % 10 }, hp: 31, rules: null,
      player: {
        modifier: 3, portraitId, details: {
          fullName: `${name} of the Hill`, classLevel: 'Ranger 4', ac: 15, speed: '30 ft.', passive: 14,
          abilities: { str: 10, dex: 16, con: 12, int: 8, wis: 14, cha: null },
        },
      },
    });
    return { tokenId, portraitId };
  };
  const kira = await add('Kira', 40);
  await add('Tom', 90);
  await dm.must({
    name: 'token.add', mapId: tavern, kind: 'monster', art: 'goblin', text: 'Goblin', label: 'Goblin', size: 'small', count: 3,
    near: { col: 9, row: 9 }, hp: 10, rules: { edition: '2024', id: 'm-goblin-warrior' }, player: null,
  });
  const goblin = dm.tokenId('Goblin 1');
  await dm.must({ name: 'token.condition', tokenId: goblin, condition: 'prone', on: true });
  await dm.saveNote({ kind: 'token', id: goblin }, 'Has the key.');
  await dm.saveNote({ kind: 'map', id: tavern }, 'The floor is loose.');
  await dm.must({
    name: 'fight.make', mapId: tavern, lines: [{ text: 'Rockfall', score: 5 }],
    groups: ['Kira', 'Tom', 'Goblin 1'].map((name, i) => ({ tokenIds: [dm.tokenId(name)], score: 18 - i, modifier: null })),
  });
  await dm.must({ name: 'fight.start', fightId: dm.view().fight?.id ?? '' });
  await dm.nextTurn();
  await dm.must({ name: 'hp.change', what: 'damage', amount: 4, targets: [{ id: goblin, half: false }] });

  const cave = await dm.starterMap('cave', false);
  await dm.areas('reveal', [0, 0, 20, 20]);
  const letter = await dm.uploadHandout(new Uint8Array(await picture(7 + shade, 320, 200)), 'Letter');
  await dm.must({ name: 'handout.text', text: 'Riddle', body: 'What walks\non four legs?' });
  const sound = async (name: string, group: string, level: number): Promise<string> => {
    const { soundId } = await (await post(dm, `/api/sounds?${new URLSearchParams({ name, group, tags: 'cave' })}`, wav(400, level + shade))).json() as { soundId: string };
    return soundId;
  };
  const drums = await sound('Drums', 'music', 30);
  const drips = await sound('Drips', 'ambience', 60);
  await sound('Not in a scene', 'effect', 90);
  await dm.must({ name: 'scene.add', text: 'Rest', mapId: tavern, handoutId: null, sound: null });
  const ambush = await dm.must({
    name: 'scene.add', text: 'Ambush', mapId: cave, handoutId: letter,
    sound: { musicId: drums, ambienceIds: [drips], musicVolume: 70, ambienceVolume: 20 },
  });
  return { cave, ambush, kira: kira.tokenId, portraitId: kira.portraitId };
}

/** The rows, with each random id replaced by its place of first appearance. */
function rowsOf({ header: { tables } }: Parts): object {
  const names = new Map<string, string>();
  const { sound = { columns: [], rows: [] }, ...others } = tables;
  // When a sound was added is a matter of the library that has it.
  const added = sound.columns.indexOf('created_at');
  const sounds = sound.rows.map((row) => row.toSpliced(added, 1));
  return JSON.parse(JSON.stringify({ ...others, sounds }).replace(/(?<=")[A-Za-z0-9_-]{22}(?=\\?")/g, (id) => {
    const name = names.get(id) ?? `id ${names.size}`;
    names.set(id, name);
    return name;
  }));
}
/** What a DM sees of the campaign. The rest is compared as rows. */
const seen = ({ maps, tableView, scenes, characters, campaign }: DmView): object =>
  structuredClone({ maps, tableView, scenes, characters, campaign });

test('a campaign is the same in a second app, a scene starts there, and Restore brings the old one back', { timeout: 120_000 }, async (t) => {
  const from = await open(t);
  const { ambush, cave } = await prepare(from.dm);
  const file = await exported(from.dm);

  const to = await open(t);
  const { dm, table } = to;
  // It has a campaign of its own, with the parts that an import replaces.
  await prepare(dm, 100);
  const before = seen(dm.view());
  const own = unpackFile(await exported(dm));

  const info = await bring(dm, file);
  assert.deepEqual([info.maps, info.tokens, info.handouts, info.scenes], [3, 5, 2, 2]);
  const now = await exported(dm);
  assert.deepEqual(rowsOf(unpackFile(now)), rowsOf(unpackFile(file)));
  const [sent, arrived] = [file, now].map(unpackFile);
  assert.ok(sent && arrived);
  assert.deepEqual(arrived.header.files.map(({ kind }) => kind), sent.header.files.map(({ kind }) => kind));
  for (const [i, { kind, id }] of arrived.header.files.entries()) {
    assert.ok(sent.header.files.every((other) => other.id !== id), `a new id for a ${kind}`);
    const [a, b] = [arrived.files[i] ?? Buffer.alloc(0), sent.files[i] ?? Buffer.alloc(0)];
    if (kind === 'map' || kind === 'sound') assert.ok(a.equals(b), `the same ${kind}`);
    else {
      const [x, y] = [await sharp(a).metadata(), await sharp(b).metadata()];
      assert.deepEqual([x.width, x.height], [y.width, y.height], `the same size of a ${kind}`);
    }
  }
  const { fight, characters, scenes, open: { tokens } } = dm.view();
  assert.equal(fight?.round, 1);
  assert.equal(fight?.entries.find((e) => e.id === fight.turnId)?.name, 'Tom');
  assert.deepEqual(fight?.entries.find((e) => e.name === 'Goblin 1')?.token?.hp, { now: 6, max: 10, temp: 0 });
  assert.deepEqual(characters.map((c) => [c.fullName, c.modifier]), [['Kira of the Hill', 3], ['Tom of the Hill', 3]]);
  assert.deepEqual(tokens.filter((x) => x.rules?.id === 'm-goblin-warrior').map((x) => x.name), ['Goblin 1', 'Goblin 2', 'Goblin 3']);
  assert.deepEqual(scenes.list.map((s) => [s.name, s.missingSounds]), [['Rest', 0], ['Ambush', 0]]);

  // ---- The scene starts, with everything that came along in the file
  await until(() => table.table.tokens.length === 2, 'the players at the table');
  assert.ok(table.table.tokens.every(({ art }) => art.startsWith('portrait/')));
  const refused = await dm.send({ name: 'scene.start', sceneId: ambush, leaveFight: null });
  assert.ok(!refused.ok && refused.error === 'fight-running');
  const started = await dm.send({ name: 'scene.start', sceneId: ambush, leaveFight: fight?.id ?? '' });
  assert.ok(started.ok);
  assert.deepEqual(started.start, {
    cameAlong: ['Kira', 'Tom'], hidden: [], tooBig: [], noRoom: [], sound: 'changed', missingSounds: 0, handoutMissing: false,
  });
  assert.equal(dm.view().tableView.mapId, cave);
  await until(() => table.table.handout?.kind === 'picture' && table.table.sound.music && table.table.sound.ambience.length === 1, 'the scene at the table');
  const { handout, sound, tokens: shown } = table.table;
  assert.deepEqual(shown.map(({ label }) => label).sort(), ['Kira', 'Tom']);
  for (const path of [`/handout/${handout?.id}`, sound.music?.url, ...shown.map(({ art }) => `/${art}`)]) {
    assert.equal((await fetch(`${dm.url}${path}`)).status, 200, path);
  }

  // ---- And everything from before comes back, with its pictures and sounds
  const [backup] = dm.view().backups;
  assert.equal(backup?.reason, 'before-import');
  await dm.must({ name: 'backup.restore', backupId: backup.id });
  assert.deepEqual(seen(dm.view()), before);
  const back = unpackFile(await exported(dm));
  assert.deepEqual([back.header.tables, back.header.files], [own.header.tables, own.header.files]);
  assert.ok(back.files.every((bytes, i) => bytes.equals(own.files[i] ?? Buffer.alloc(0))));
  await until(() => table.table.tokens.length === 2 && table.table.tokens.every(({ art }) => art.startsWith('portrait/')), 'the old table');
  for (const { art } of table.table.tokens) assert.equal((await fetch(`${dm.url}/${art}`)).status, 200);
});

test('a portrait and a sound that were missing are missing after an import too, and the scene starts without them', { timeout: 60_000 }, async (t) => {
  const from = await open(t);
  const { ambush, portraitId } = await prepare(from.dm);
  const { header } = unpackFile(await exported(from.dm));
  await rm(join(from.dataDir, 'pictures', portraitId), { recursive: true });
  const [drums] = header.files.filter(({ kind }) => kind === 'sound');
  await rm(join(from.dataDir, 'sounds', drums?.id ?? ''), { recursive: true });
  const file = await exported(from.dm);
  assert.deepEqual(unpackFile(file).header.files.length, header.files.length - 2);

  const { dm, table } = await open(t);
  await bring(dm, file);
  assert.deepEqual(dm.view().open.tokens.map((x) => [x.name, x.portrait]).slice(0, 2), [['Kira', 'missing'], ['Tom', 'ok']]);
  assert.deepEqual(dm.view().scenes.list.map((s) => s.missingSounds), [0, 0], 'its row is there, only the file is not');
  await until(() => table.table.tokens.length === 2, 'the players at the table');
  assert.deepEqual(table.table.tokens.map(({ label, art }) => [label, art.split('/')[0]]).sort(), [['Kira', 'ranger'], ['Tom', 'portrait']]);
  const started = await dm.send({ name: 'scene.start', sceneId: ambush, leaveFight: dm.view().fight?.id ?? '' });
  assert.ok(started.ok);
  assert.deepEqual([started.start?.sound, started.start?.missingSounds], ['changed', 1]);
  await until(() => table.table.sound.ambience.length === 1, 'the sound that is there');
  assert.equal(table.table.sound.music, null);
});
