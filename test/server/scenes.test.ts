/** Scenes: their list, Start and Undo (docs/design/phase-6.md, section 8). */
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { SaveFailed } from '../../src/server/db.ts';
import type {
  Command, DmScene, ErrorCode, GameView, Result, SceneFields, SceneSound, SoundGroup, Square, StartReport, TokenSize,
} from '../../src/shared/protocol.ts';
import { LIMITS } from '../../src/shared/protocol.ts';
import { campaignRig, DM, DM2, fails, ok, phoneActor, TABLE } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { PHONE_KEY, tempDir } from './helpers.ts';

interface SceneRig extends CampaignRig {
  /** The map at the table at first, which is all in the light, and one that is all hidden. */
  tavern: string; cave: string;
  scenes(): DmScene[];
  names(): string[];
  make(o?: Partial<SceneFields>): Promise<string>;
  start(sceneId: string, leaveFight?: string | null): Promise<Result>;
  /** Expects that it starts. */
  started(sceneId: string): Promise<StartReport & { id: string }>;
  undo(startId: string): Promise<Result>;
  open(mapId: string): Promise<string>;
  place(mapId: string, tokenId: string, at: Square): void;
  /** Who is at a map, with the square. */
  at(mapId: string): Record<string, string>;
  /** A sound whose file exists. */
  sound(name: string, group: SoundGroup): string;
  ready(isReady?: boolean): Promise<string>;
}

const FILES = Array.from({ length: 9 }, (_, i) => String(i).padStart(22, 'f'));

async function sceneRig(t: TestContext): Promise<SceneRig> {
  const dir = join(await tempDir(t), 'data');
  await mkdir(join(dir, 'sounds'), { recursive: true });
  for (const id of FILES) await writeFile(join(dir, 'sounds', id), 'x');
  const r = await campaignRig(t, dir);
  const tavern = r.mapId();
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  let files = 0;
  const s: SceneRig = {
    ...r, tavern, cave,
    scenes: () => r.view().scenes.list,
    names: () => s.scenes().map((scene) => scene.name),
    make: (o = {}) => ok(r.dm({ name: 'scene.add', text: 'Ambush', mapId: cave, handoutId: null, sound: null, ...o })),
    start: (sceneId, leaveFight = null) => r.dm({ name: 'scene.start', sceneId, leaveFight }),
    async started(sceneId) {
      const result = await s.start(sceneId);
      assert.ok(result.ok && result.start && result.id, JSON.stringify(result));
      return { ...result.start, id: result.id };
    },
    undo: (startId) => r.dm({ name: 'scene.undo', startId }),
    open: (mapId) => ok(r.dm({ name: 'map.open', mapId })),
    place: (mapId, tokenId, { col, row }) => r.db.change((sql) => {
      sql.prepare('INSERT OR REPLACE INTO placement (token_id, map_id, col, row) VALUES (?, ?, ?, ?)').run(tokenId, mapId, col, row);
    }),
    at: (mapId) => Object.fromEntries(r.db.sql.prepare(`SELECT name, col, row FROM placement JOIN token ON token.id = token_id
      WHERE map_id = ? ORDER BY token.rowid`).all(mapId).map((x) => [x.name, `${x.col},${x.row}`])),
    sound(name, group) {
      const fileId = FILES[files] ?? assert.fail('no more files');
      files += 1;
      return r.session.addSound({ name, group, tags: [], source: { kind: 'file', fileId, format: 'mp3', durationMs: 60_000 } });
    },
    ready: (isReady = true) =>
      ok(r.table({ name: 'sound.status', status: { ready: isReady, hasRoom: true, items: [], video: null } })),
  };
  return s;
}

const NOTHING = { cameAlong: [], hidden: [], tooBig: [], noRoom: [], sound: 'unchanged', missingSounds: 0, handoutMissing: false };
const tableMap = (r: SceneRig): string => r.view().tableView.mapId;
const letter = (r: SceneRig, body = 'Dear all'): Promise<string> => ok(r.dm({ name: 'handout.text', text: 'Letter', body }));
const mix = (musicId: string | null, ambienceIds: string[] = [], musicVolume = 50, ambienceVolume = 40): SceneSound =>
  ({ musicId, ambienceIds, musicVolume, ambienceVolume });

// ---- The list

test('scenes are added, edited, put in order and deleted', async (t) => {
  const r = await sceneRig(t);
  const [a, b, c] = [await r.make({ text: 'A' }), await r.make({ text: 'B' }), await r.make({ text: 'C' })];
  assert.deepEqual(r.scenes()[0], { id: a, name: 'A', mapId: r.cave, handoutId: null, sound: null, missingSounds: 0 });
  const move = (sceneId: string, beforeId: string | null): Promise<string> => ok(r.dm({ name: 'scene.move', sceneId, beforeId }));
  for (const [id, before, order] of [[c, a, 'CAB'], [c, null, 'ABC'], [a, c, 'BAC'], [a, a, 'BAC'], [b, a, 'BAC'], [a, null, 'BCA']] as const) {
    await move(id, before);
    assert.equal(r.names().join(''), order);
  }
  await fails(r.dm({ name: 'scene.move', sceneId: 'none', beforeId: null }), 'unknown-scene');
  await fails(r.dm({ name: 'scene.move', sceneId: a, beforeId: 'none' }), 'unknown-scene');
  await ok(r.dm({ name: 'scene.edit', sceneId: b, text: ' B2 ', mapId: r.tavern, handoutId: null, sound: mix(null) }));
  assert.deepEqual(r.scenes()[0], { id: b, name: 'B2', mapId: r.tavern, handoutId: null, sound: mix(null), missingSounds: 0 });
  await ok(r.dm({ name: 'scene.delete', sceneId: c }));
  await fails(r.dm({ name: 'scene.delete', sceneId: c }), 'unknown-scene');
  await r.make({ text: 'D' });
  assert.deepEqual(r.db.sql.prepare('SELECT name, place FROM scene ORDER BY place').all().map((x) => `${x.name}${x.place}`), ['B20', 'A1', 'D2']);
});

test('what a scene names must exist and fit, and there are 100 at most', async (t) => {
  const r = await sceneRig(t);
  const [song, rain, bang] = [r.sound('Song', 'music'), r.sound('Rain', 'ambience'), r.sound('Bang', 'effect')];
  const video = (group: 'music' | 'ambience'): Promise<string> =>
    ok(r.dm({ name: 'sound.youtube', url: 'https://youtu.be/M7lc1UVf-VE', text: 'Clip', group, tags: [], onTable: true }));
  const [film, fire] = [await video('music'), await video('ambience')];
  const scene = await r.make({ sound: mix(film, [rain]) });
  const wrong: [Partial<SceneFields>, ErrorCode][] = [
    [{ text: '  ' }, 'bad-name'], [{ mapId: 'none' }, 'unknown-map'], [{ handoutId: 'none' }, 'unknown-handout'],
    [{ sound: mix('none') }, 'unknown-sound'], [{ sound: mix(rain) }, 'unknown-sound'], [{ sound: mix(null, [song]) }, 'unknown-sound'],
    [{ sound: mix(null, [rain, bang]) }, 'unknown-sound'], [{ sound: mix(film, [fire]) }, 'two-videos'],
  ];
  for (const [change, error] of wrong) {
    const fields = { text: 'X', mapId: r.cave, handoutId: null, sound: null, ...change };
    await fails(r.dm({ name: 'scene.add', ...fields }), error);
    await fails(r.dm({ name: 'scene.edit', sceneId: scene, ...fields }), error);
  }
  await fails(r.dm({ name: 'scene.edit', sceneId: 'none', text: 'X', mapId: r.cave, handoutId: null, sound: null }), 'unknown-scene');
  assert.equal(r.scenes().length, 1);
  for (let i = 1; i < LIMITS.scenes; i += 1) await r.make();
  await fails(r.dm({ name: 'scene.add', text: 'X', mapId: r.cave, handoutId: null, sound: null }), 'limit');
});

test('a scene outlives its map, handout and sounds', async (t) => {
  const r = await sceneRig(t);
  const [song, rain] = [r.sound('Song', 'music'), r.sound('Rain', 'ambience')];
  const id = await r.make({ handoutId: await letter(r), sound: mix(song, [rain], 70, 20) });
  await ok(r.dm({ name: 'sound.edit', soundId: rain, text: 'Rain', group: 'music', tags: [] }));
  await ok(r.dm({ name: 'sound.delete', soundId: song }));
  assert.deepEqual([r.scenes()[0]?.sound, r.scenes()[0]?.missingSounds], [mix(null, [], 70, 20), 2]);
  await ok(r.dm({ name: 'handout.delete', handoutId: r.scenes()[0]?.handoutId ?? '' }));
  await ok(r.dm({ name: 'map.delete', mapId: r.cave }));
  assert.deepEqual([r.scenes()[0]?.mapId, r.scenes()[0]?.handoutId], [null, null]);
  await fails(r.start(id), 'unknown-map');
});

// ---- Start

test('one step: the map, the players, the handout and the open map, with one view for everybody', async (t) => {
  const r = await sceneRig(t);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  await r.add({ name: 'Kira' });
  const note = await letter(r);
  const id = await r.make({ handoutId: note });
  await r.open(r.cave);
  await ok(r.areas('reveal', { col: 0, row: 0 }, { col: 4, row: 4 }));
  await ok(r.dm({ name: 'table.move', mapId: r.tavern, centre: { x: 20, y: 10 }, follow: false }));
  await r.open(r.tavern);
  const heard = r.heard.length;
  const start = await r.started(id);
  assert.deepEqual(r.heard.slice(heard), ['now']);
  const { id: _, ...report } = start;
  assert.deepEqual(report, { ...NOTHING, cameAlong: ['Kira'] });
  assert.equal(tableMap(r), r.cave);
  assert.deepEqual([r.view().open.id, r.view(DM2).open.id], [r.cave, r.tavern], 'only this device follows');
  assert.equal(r.view().handouts.up?.id, note);
  assert.deepEqual([r.tableView().handout?.kind, r.tableView().tokens.map((x) => x.label)], ['text', ['Kira']]);
  const { started } = r.view().scenes;
  assert.deepEqual([started?.sceneId, started?.name, started?.canUndo, started?.id], [id, 'Ambush', true, start.id]);
  assert.ok(Math.abs(Date.parse(started?.at ?? '') - Date.now()) < 5000);
  // The place on the old map stays.
  assert.deepEqual(Object.keys(r.at(r.tavern)), ['Kira']);
});

test('each reason not to start changes nothing', async (t) => {
  const r = await sceneRig(t);
  const id = await r.make();
  const here = await r.make({ mapId: r.tavern });
  const refused = (error: ErrorCode, sceneId = id): Promise<void> => r.quiet(() => fails(r.start(sceneId), error));
  await refused('unknown-scene', 'none');
  r.db.change((sql) => sql.exec(`UPDATE map SET grid_id = NULL WHERE id = '${r.cave}'`));
  await ok(r.dm({ name: 'map.rename', mapId: r.cave, text: 'Cave 2' })); // reads the campaign again
  await refused('no-grid');
  r.db.change((sql) => sql.exec(`UPDATE map SET grid_id = 'x' WHERE id = '${r.cave}'`));
  await ok(r.dm({ name: 'map.rename', mapId: r.cave, text: 'Cave' }));

  await ok(r.dm({ name: 'table.lock', locked: true }));
  await refused('table-locked');
  await r.started(here);
  await ok(r.dm({ name: 'table.lock', locked: false }));

  await ok(r.dm({ name: 'fit.open' }));
  await refused('busy');
  await fails(r.undo(r.view().scenes.started?.id ?? ''), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
  await ok(r.dm({ name: 'test.start', url: null }));
  await refused('busy');
  await ok(r.dm({ name: 'test.stop' }));
  assert.equal(tableMap(r), r.tavern);
  await r.started(id);
});

test('a running fight on the map at the table asks, with the fight that was agreed to', async (t) => {
  const r = await sceneRig(t);
  const rat = await r.add({ kind: 'monster', name: 'Rat' });
  const [id, here] = [await r.make(), await r.make({ mapId: r.tavern })];
  const makeFight: Command = { name: 'fight.make', mapId: r.tavern, lines: [], groups: [{ tokenIds: [rat.id], score: 9, modifier: null }] };
  const fightId = (): string => r.view().fight?.id ?? '';
  await ok(r.dm(makeFight));
  const undo = (await r.started(id)).id; // only prepared: no question
  await ok(r.undo(undo));
  await ok(r.dm({ name: 'fight.start', fightId: fightId() }));
  const old = fightId();
  assert.deepEqual(await r.start(id), { ok: false, error: 'fight-running', id: old });
  await r.started(here); // the map stays
  await ok(r.dm({ name: 'fight.end', fightId: old }));
  await ok(r.dm(makeFight));
  await ok(r.dm({ name: 'fight.start', fightId: fightId() }));
  assert.deepEqual(await r.start(id, old), { ok: false, error: 'fight-running', id: fightId() }, 'another one asks again');
  const before = r.view().fight;
  await ok(r.start(id, fightId()));
  assert.deepEqual([r.view().fight?.round, r.view().fight?.turnId], [before?.round, before?.turnId]);
  await r.started(here); // from a map without the fight
});

test('what happens while the picture of the handout is read counts, and a second start waits', async (t) => {
  const r = await sceneRig(t);
  const picture = await r.images.prepare('letter.png');
  const handoutId = r.session.addHandout({ name: 'Letter', picture });
  const [id, other] = [await r.make({ handoutId }), await r.make()];
  let release = (): void => undefined;
  const hold = (): void => void (r.images.hold = new Promise((resolve) => (release = resolve)));
  hold();
  const first = r.start(id);
  await fails(r.start(other), 'busy');
  await ok(r.dm({ name: 'table.lock', locked: true }));
  release();
  await fails(first, 'table-locked');
  assert.deepEqual([tableMap(r), r.view().handouts.up], [r.tavern, null]);
  await ok(r.dm({ name: 'table.lock', locked: false }));

  // A handout whose show is still loading gives way.
  hold();
  const showing = r.dm({ name: 'handout.show', handoutId });
  await r.started(other);
  release();
  await fails(showing, 'stale');
  r.images.hold = null;

  await rm(join(r.dataDir, 'pictures', picture.pictureId, 'picture.jpg'));
  assert.equal((await r.started(id)).handoutMissing, true);
  assert.equal(r.view().handouts.up, null);
});

test('a start and a move in the same tick: the token is moved on the old map, and comes along', async (t) => {
  const r = await sceneRig(t);
  const kira = await r.add({ name: 'Kira' });
  const id = await r.make({ handoutId: await letter(r) });
  const move = (col: number): Promise<Result> =>
    r.table({ name: 'token.move', tokenId: r.tableView().tokens[0]?.id ?? '', to: { col, row: 9 }, input: 'drag' });
  const results = await Promise.all([move(8), r.start(id), move(9)]);
  assert.deepEqual(results.map((x) => x.ok), [true, true, true]);
  assert.equal(r.at(r.tavern).Kira, '9,9', 'both before the first await of the start had ended');
  assert.equal(r.token(kira.id).name, 'Kira');
  assert.equal(r.view().open.id, r.cave);
});

test('a save that fails changes nothing', async (t) => {
  const r = await sceneRig(t);
  await r.add({ name: 'Kira' });
  const song = r.sound('Song', 'music');
  await r.ready();
  const id = await r.make({ handoutId: await letter(r), sound: mix(song) });
  const before = { ...r.view(), rev: 0 };
  const real = r.db.change;
  const broken = t.mock.method(r.db, 'change', (work: Parameters<typeof real>[0]) => real((sql) => {
    work(sql);
    throw new SaveFailed('disk');
  }));
  await r.quiet(() => fails(r.start(id), 'save-failed'));
  broken.mock.restore();
  const after = { ...r.view(), rev: 0 };
  assert.deepEqual({ ...after, storageFailed: false }, { ...before, storageFailed: false });
  await r.started(id); // and it is not stuck
});

// ---- Players

test('players on the table map come along; those with a place there stay, and others stay off', async (t) => {
  const r = await sceneRig(t);
  const kira = await r.add({ name: 'Kira' });
  const tom = await r.add({ name: 'Tom' });
  const away = await r.add({ name: 'Away' });
  await r.add({ kind: 'monster', name: 'Rat' });
  await ok(r.dm({ name: 'token.takeOff', mapId: r.tavern, tokenId: away.id }));
  r.place(r.cave, tom.id, { col: 12, row: 7 });
  await r.open(r.cave);
  await ok(r.areas('reveal', { col: 10, row: 5 }, { col: 14, row: 9 }));
  const start = await r.started(await r.make());
  assert.deepEqual([start.cameAlong, start.hidden], [['Kira'], []]);
  assert.equal(r.at(r.cave).Tom, '12,7');
  const at = r.token(kira.id);
  assert.equal(Math.max(Math.abs(at.col - 12), Math.abs(at.row - 7)), 1, 'beside Tom');
  assert.deepEqual(Object.keys(r.at(r.cave)), ['Kira', 'Tom'], 'nobody else');
  assert.deepEqual((await r.started(await r.make())).cameAlong, [], 'again: everybody is there');
});

test('with no player at the table all come, shown ones first, to the light before the dark', async (t) => {
  const r = await sceneRig(t);
  const secret = await r.add({ name: 'Secret' });
  const kira = await r.add({ name: 'Kira' });
  const tom = await r.add({ name: 'Tom' });
  for (const { id } of [secret, kira, tom]) await ok(r.dm({ name: 'token.takeOff', mapId: r.tavern, tokenId: id }));
  r.db.change((sql) => sql.prepare('UPDATE token SET shown = 0 WHERE id = ?').run(secret.id));
  await r.open(r.cave);
  // Two squares, far from the middle.
  await ok(r.areas('reveal', { col: 0, row: 0 }, { col: 1, row: 0 }));
  const start = await r.started(await r.make());
  assert.deepEqual([start.cameAlong, start.hidden], [['Secret', 'Kira', 'Tom'], ['Secret']]);
  assert.deepEqual([r.at(r.cave).Kira, r.at(r.cave).Tom], ['1,0', '0,0']);
  const { centre } = r.view().tableView;
  assert.equal(r.at(r.cave).Secret, `${Math.floor(centre.x)},${Math.floor(centre.y)}`);
});

test('too big, and a full map: the scene starts all the same', async (t) => {
  const r = await sceneRig(t);
  await r.add({ name: 'Kira' });
  await r.add({ name: 'Tom' });
  const size: TokenSize = 'gargantuan';
  await r.add({ name: 'Giant', size });
  const rat = r.db.sql.prepare('SELECT campaign_id FROM token').get()?.campaign_id;
  r.db.change((sql) => {
    sql.prepare('UPDATE map SET cols = 3, rows = 80, revealed = ? WHERE id = ?').run(new Uint8Array(30), r.cave);
    for (let i = 0; i < LIMITS.tokensOnMap - 1; i += 1) {
      sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown)
        VALUES (?, ?, 'monster', 'Rat', '', 'rat', 'tiny', 0)`).run(`rat-${i}`, rat ?? '');
      sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, ?, ?)').run(`rat-${i}`, r.cave, i % 3, Math.floor(i / 3));
    }
  });
  const start = await r.started(await r.make());
  assert.deepEqual([start.cameAlong, start.noRoom, start.tooBig], [['Kira'], ['Tom'], ['Giant']]);
  assert.equal(tableMap(r), r.cave);
});

test('monsters stay where they are when a scene starts again', async (t) => {
  const r = await sceneRig(t);
  await r.open(r.cave);
  const rat = await r.add({ kind: 'monster', name: 'Rat', hp: 7 });
  const id = await r.make();
  await r.started(id);
  await ok(r.dm({ name: 'token.move', mapId: r.cave, tokenId: rat.id, to: { col: 9, row: 9 }, input: 'drag' }));
  await ok(r.dm({ name: 'hp.change', what: 'damage', amount: 7, targets: [{ id: rat.id, half: false }] }));
  await r.started(id);
  assert.deepEqual([r.token(rat.id).col, r.token(rat.id).hp?.now], [9, 0]);
});

// ---- Who has been seen

test('with phones only, a player who arrives behind the handout is not known until it is taken down', async (t) => {
  const r = await sceneRig(t);
  const kira = await r.add({ name: 'Kira' });
  const admitted = r.session.phones.admit({
    cookies: undefined, secure: false, address: '192.168.1.101', own: false, key: PHONE_KEY, userAgent: 'iPhone',
  });
  assert.ok(admitted.ok && admitted.cookie);
  const phone = phoneActor(r.session.phones.check(admitted.cookie.split(';')[0], false) ?? assert.fail());
  r.session.playerJoined(phone.connId, phone.clientId, '192.168.1.101', false);
  const guest = r.session.viewFor(phone);
  assert.ok(guest.role === 'player' && guest.stage === 'guest');
  await ok(r.session.handle(phone, { name: 'player.ask', characterId: guest.characters[0]?.id ?? '' }));
  await ok(r.dm({ name: 'phone.approve', requestId: r.view().phones.waiting[0]?.id ?? '', replaces: null }));
  r.session.tableLeft(TABLE.connId);
  const game = (): GameView => {
    const view = r.session.viewFor(phone);
    assert.ok(view.role === 'player' && view.stage === 'playing');
    return view;
  };
  const known = (name: string): unknown => r.db.sql.prepare('SELECT known FROM token WHERE name = ?').get(name)?.known;

  await r.open(r.cave);
  const late = await r.add({ name: 'Late', near: { col: 3, row: 3 } });
  await ok(r.areas('reveal', { col: 0, row: 0 }, { col: 9, row: 9 }));
  const note = await letter(r);
  const [covered, open] = [await r.make({ handoutId: note }), await r.make()];
  const first = await r.started(covered);
  assert.deepEqual([game().cover, game().map, known('Late')], ['handout', null, 0]);
  await ok(r.undo(first.id));
  assert.equal(known('Late'), 0);

  // The opposite: a handout that the start takes down.
  await ok(r.dm({ name: 'handout.show', handoutId: note }));
  await r.started(open);
  assert.equal(game().cover, null);
  assert.deepEqual(game().tokens.map((x) => x.label).sort(), ['Kira', 'Late']);
  assert.equal(known('Late'), 1);
  assert.deepEqual([r.token(late.id).name, r.token(kira.id).name], ['Late', 'Kira']);
});

// ---- Sound

test('the sound follows, and what is wrong with it is only told', async (t) => {
  const r = await sceneRig(t);
  const [song, rain, wind] = [r.sound('Song', 'music'), r.sound('Rain', 'ambience'), r.sound('Wind', 'ambience')];
  const id = await r.make({ sound: mix(song, [rain, wind], 80, 10) });
  assert.equal((await r.started(id)).sound, 'no-output');
  assert.deepEqual([r.view().sound.music, r.view().sound.volumes.music], [null, 50]);
  await r.ready();
  await ok(r.dm({ name: 'sound.play', soundId: rain, at: Math.round(performance.now()) }));
  const before = r.tableView().sound.ambience[0]?.playId;
  await ok(r.dm({ name: 'sound.delete', soundId: wind }));
  const heard = r.heard.length;
  const start = await r.started(id);
  assert.deepEqual(r.heard.slice(heard), ['now']);
  assert.deepEqual([start.sound, start.missingSounds], ['changed', 1]);
  const { sound } = r.tableView();
  assert.deepEqual([sound.ambience.map((x) => x.playId), sound.music !== null], [[before], true], 'the rain goes on');
  assert.deepEqual([sound.volumes.music, sound.volumes.ambience], [80, 10]);

  await ok(r.undo(start.id));
  assert.deepEqual([r.tableView().sound.music, r.tableView().sound.ambience.map((x) => x.playId)], [null, [before]]);
  assert.deepEqual([r.view().sound.volumes.music, r.view().sound.volumes.ambience], [50, 40]);
  // Nothing in it: quiet. No sound at all: as it is.
  await r.started(await r.make());
  assert.equal(r.view().sound.ambience.length, 1);
  assert.equal((await r.started(await r.make({ sound: mix(null) }))).sound, 'changed');
  assert.equal(r.view().sound.ambience.length, 0);
});

test('Undo leaves the sound that the DM has now, if the scene did not change it', async (t) => {
  const r = await sceneRig(t);
  const rain = r.sound('Rain', 'ambience');
  await r.ready();
  const start = await r.started(await r.make());
  await ok(r.dm({ name: 'sound.play', soundId: rain, at: Math.round(performance.now()) }));
  await ok(r.undo(start.id));
  assert.equal(r.view().sound.ambience.length, 1);
});

// ---- Undo

test('Undo brings back the map, the handout and the players who were not moved since', async (t) => {
  const r = await sceneRig(t);
  const kira = await r.add({ name: 'Kira' });
  const tom = await r.add({ name: 'Tom' });
  const third = await ok(r.dm({ name: 'map.starter', starterId: 'temple' }));
  const note = await letter(r);
  await ok(r.dm({ name: 'handout.show', handoutId: note }));
  const address = r.tableView().handout?.id;
  await r.open(third);
  const start = await r.started(await r.make());
  assert.equal(r.tableView().handout, null);
  const { col, row } = r.token(tom.id);
  await ok(r.dm({ name: 'token.move', mapId: r.cave, tokenId: tom.id, to: { col: col + 1, row }, input: 'drag' }));
  await ok(r.dm({ name: 'handout.edit', handoutId: note, text: 'Letter', body: 'New words', base: (r.session.handouts().rows[0]?.text?.version) ?? null }));
  const heard = r.heard.length;
  await ok(r.undo(start.id));
  assert.deepEqual(r.heard.slice(heard), ['now']);
  assert.deepEqual([tableMap(r), r.view().open.id, r.view().scenes.started], [r.tavern, third, null]);
  assert.deepEqual(Object.keys(r.at(r.cave)), ['Tom']);
  const { handout } = r.tableView();
  assert.ok(handout?.kind === 'text' && handout.text === 'New words' && handout.id !== address, 'under a new address');
  assert.ok(r.at(r.tavern).Kira && kira.name === 'Kira');
  await fails(r.undo(start.id), 'stale');
});

test('an Undo that cannot be saved changes nothing, and the same Undo works the next time', async (t) => {
  const r = await sceneRig(t);
  await r.add({ name: 'Kira' });
  const third = await ok(r.dm({ name: 'map.starter', starterId: 'temple' }));
  await ok(r.dm({ name: 'handout.show', handoutId: await letter(r) }));
  await r.open(third);
  const start = await r.started(await r.make());
  assert.equal(r.view().open.id, r.cave);
  const seen = (): unknown => ({ ...r.view(), rev: 0, storageFailed: false });
  const before = seen();
  const real = r.db.change;
  const broken = t.mock.method(r.db, 'change', (work: Parameters<typeof real>[0]) => real((sql) => {
    work(sql);
    throw new SaveFailed('disk');
  }));
  await r.quiet(() => fails(r.undo(start.id), 'save-failed'));
  broken.mock.restore();
  assert.deepEqual(seen(), before, 'also the open map');
  await ok(r.undo(start.id));
  assert.deepEqual([tableMap(r), r.view().open.id, r.at(r.cave)], [r.tavern, third, {}]);
  assert.equal(r.tableView().handout?.kind, 'text');
});

test('Undo says what became of the sound, and brings the map back without it', async (t) => {
  const r = await sceneRig(t);
  const [song, rain] = [r.sound('Song', 'music'), r.sound('Rain', 'ambience')];
  await r.ready();
  await ok(r.dm({ name: 'sound.play', soundId: rain, at: Math.round(performance.now()) }));
  const id = await r.make({ sound: mix(song) });
  const undone = async (what: () => Promise<unknown>): Promise<unknown> => {
    const start = await r.started(id);
    await what();
    const result = await r.undo(start.id);
    assert.equal(tableMap(r), r.tavern);
    return result.ok && result.undo;
  };
  assert.deepEqual(await undone(async () => undefined), { sound: 'changed', missingSounds: 0 });
  assert.deepEqual(await undone(() => r.ready(false)), { sound: 'no-output', missingSounds: 0 });
  await r.ready();
  await ok(r.dm({ name: 'sound.stopAll' }));
  await ok(r.dm({ name: 'sound.play', soundId: rain, at: Math.round(performance.now()) }));
  assert.deepEqual(await undone(() => ok(r.dm({ name: 'sound.delete', soundId: rain }))), { sound: 'changed', missingSounds: 1 });
  const start = await r.started(await r.make());
  assert.deepEqual(await r.undo(start.id), { ok: true, undo: { sound: 'unchanged', missingSounds: 0 } });
});

test('Undo on another device leaves its map, and a deleted handout stays away', async (t) => {
  const r = await sceneRig(t);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const note = await letter(r);
  await ok(r.dm({ name: 'handout.show', handoutId: note }));
  const start = await r.started(await r.make());
  await ok(r.dm2({ name: 'map.open', mapId: r.cave }));
  await ok(r.dm({ name: 'handout.delete', handoutId: note }));
  await ok(r.dm2({ name: 'scene.undo', startId: start.id }));
  assert.deepEqual([tableMap(r), r.view(DM2).open.id, r.view(DM).open.id], [r.tavern, r.cave, r.cave]);
  assert.equal(r.tableView().handout, null);
});

test('the code for phones is taken down by a start and comes back', async (t) => {
  const r = await sceneRig(t);
  await ok(r.dm({ name: 'handout.code' }));
  const start = await r.started(await r.make());
  assert.equal(r.tableView().handout, null);
  await ok(r.undo(start.id));
  assert.equal(r.tableView().handout?.kind, 'code');
});

test('Undo ends with another map at the table, the old map deleted or the scene deleted, and not with the same scene again', async (t) => {
  const r = await sceneRig(t);
  const id = await r.make();
  const again = (): Promise<{ id: string }> => r.started(id);
  let start = await again();
  await ok(r.dm({ name: 'table.show', mapId: r.tavern }));
  assert.equal(r.view().scenes.started, null);
  await fails(r.undo(start.id), 'stale');

  start = await again();
  await ok(r.dm({ name: 'table.lock', locked: true }));
  assert.deepEqual([r.view().scenes.started?.canUndo, r.view().scenes.started?.undoMovesTable], [true, true]);
  await fails(r.undo(start.id), 'table-locked');
  const same = await again(); // the lock lets the same map start
  assert.deepEqual([same.id, r.view().scenes.started?.undoMovesTable], [start.id, true]);
  await fails(r.undo(start.id), 'table-locked');
  await ok(r.dm({ name: 'table.lock', locked: false }));
  await ok(r.undo(start.id));
  assert.equal(tableMap(r), r.tavern, 'back to before the first start');

  start = await again();
  await ok(r.dm({ name: 'map.delete', mapId: r.tavern }));
  assert.deepEqual([r.view().scenes.started?.id, r.view().scenes.started?.canUndo], [start.id, false]);
  await fails(r.undo(start.id), 'stale');
  await ok(r.dm({ name: 'scene.delete', sceneId: id }));
  assert.equal(r.view().scenes.started, null);
});

test('a scene started twice keeps the way back to before the first start, for both devices', async (t) => {
  const r = await sceneRig(t);
  const rain = r.sound('Rain', 'ambience');
  const kira = await r.add({ name: 'Kira' });
  const note = await letter(r);
  await ok(r.dm({ name: 'handout.show', handoutId: note }));
  const id = await r.make({ sound: mix(null, [rain]) });
  r.session.dmJoined(DM2.connId, DM2.clientId);

  // Two devices at once. The sound cannot change yet.
  const [first, second] = await Promise.all([r.started(id), r.dm2({ name: 'scene.start', sceneId: id, leaveFight: null })]);
  assert.ok(second.ok && second.id === first.id);
  assert.deepEqual([first.cameAlong, second.start?.cameAlong], [['Kira'], []]);
  // Later once more: the table computer is there now, and the players were taken off the map.
  await r.ready();
  const tom = await r.add({ name: 'Tom' });
  for (const { id: tokenId } of [kira, tom]) await ok(r.dm({ name: 'token.takeOff', mapId: r.cave, tokenId }));
  const { at } = r.view().scenes.started ?? {};
  const third = await r.started(id);
  assert.deepEqual([third.sound, third.cameAlong], ['changed', ['Kira', 'Tom']]);
  assert.equal(r.view().scenes.started?.at, at);

  await ok(r.dm2({ name: 'scene.undo', startId: first.id }));
  assert.deepEqual([tableMap(r), r.at(r.cave), r.view().scenes.started, r.view(DM2).open.id], [r.tavern, {}, null, r.tavern]);
  assert.deepEqual([r.tableView().handout?.kind, r.view().sound.ambience], ['text', []]);
  await fails(r.undo(first.id), 'stale');

  // Not another scene, also on the same map: that start is a step of its own.
  const one = await r.started(id);
  const other = await r.started(await r.make({ text: 'Camp' }));
  assert.notEqual(other.id, one.id);
  await fails(r.undo(one.id), 'stale');
  // What was there before is gone: the last start can still be undone, as far as it goes.
  const again = await r.started(id);
  assert.equal(r.view().scenes.started?.undoMovesTable, false);
  await ok(r.undo(again.id));
});

test('scenes come back with a backup, without the start', async (t) => {
  const r = await sceneRig(t);
  const id = await r.make();
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await r.started(id);
  await ok(r.dm({ name: 'scene.delete', sceneId: id }));
  await r.started(await r.make({ text: 'Other' }));
  await ok(r.dm({ name: 'backup.restore', backupId }));
  assert.deepEqual([r.names(), r.view().scenes.started], [['Ambush'], null]);
});

test('the table hears nothing of scenes until one starts', async (t) => {
  const r = await sceneRig(t);
  await r.quiet(async () => {
    const [a, b] = [await r.make({ text: 'A' }), await r.make({ text: 'B' })];
    await ok(r.dm({ name: 'scene.move', sceneId: b, beforeId: a }));
    await ok(r.dm({ name: 'scene.edit', sceneId: a, text: 'C', mapId: r.tavern, handoutId: null, sound: null }));
    await ok(r.dm({ name: 'scene.delete', sceneId: b }));
  });
});
