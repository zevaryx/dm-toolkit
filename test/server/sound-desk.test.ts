/** The sound desk on a real database, with a clock the test moves. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Actor } from '../../src/server/campaign.ts';
import { Refused } from '../../src/server/campaign.ts';
import { SaveFailed } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import type { Urgency } from '../../src/server/setup.ts';
import { createSoundDesk } from '../../src/server/sound-desk.ts';
import type { SoundDesk, VideoCheck } from '../../src/server/sound-desk.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import { silentOut } from '../../src/server/views.ts';
import type { DmSound, ItemStatus, Result, SceneSound, SoundCommand, SoundGroup, SoundInfo, SoundOut } from '../../src/shared/protocol.ts';
import { firstCampaign } from './campaign-rig.ts';
import { tempDir } from './helpers.ts';
import { FIRST_SOUNDS } from './pack-helpers.ts';

const DM: Actor = { kind: 'screen', role: 'dm', connId: 'd1', clientId: 'laptop' };
const PHONE: Actor = { kind: 'screen', role: 'dm', connId: 'd2', clientId: 'phone' };
const TABLE: Actor = { kind: 'screen', role: 'table', connId: 't1', clientId: 'pi' };
const TABLE2: Actor = { kind: 'screen', role: 'table', connId: 't2', clientId: 'guest' };
/** Of the table computer, and of a guest. */
const [PI, GUEST] = ['192.168.1.30', '192.168.1.31'];
/** For the YouTube player. */
const hasRoom = ({ clientId }: Actor): boolean => clientId !== 'phone';
const LINK = 'https://youtu.be/M7lc1UVf-VE';

interface Rig {
  desk: SoundDesk; db: Db; heard: Urgency[]; busy: boolean; verdict: VideoCheck;
  run(cmd: SoundCommand, actor?: Actor): Promise<Result>;
  ok(cmd: SoundCommand, actor?: Actor): Promise<Result>;
  fails(cmd: SoundCommand, error: string, actor?: Actor): Promise<void>;
  /** Adds a sound whose file exists. */
  add(name: string, group: SoundGroup, durationMs?: number): Promise<string>;
  /** At the table, unless told otherwise. */
  addVideo(name: string, group?: 'music' | 'ambience', onTable?: boolean): Promise<string>;
  play(soundId: string, actor?: Actor): Promise<Result>;
  dm(actor?: Actor): DmSound; out(actor?: Actor): SoundOut;
  ready(actor: Actor, ready?: boolean): void;
  /** The table, or another output, tells of these plays. */
  says(state: ItemStatus['state'], o?: { why?: ItemStatus['why']; ended?: boolean; atMs?: number; actor?: Actor }): Promise<void>;
  info(id: string): SoundInfo;
}

async function rig(t: TestContext): Promise<Rig> {
  const root = await tempDir(t);
  const dataDir = join(root, 'data');
  const db = await firstCampaign(dataDir);
  const files = createSoundFiles(dataDir, join(root, 'assets'));
  await mkdir(join(dataDir, 'sounds'), { recursive: true });
  await mkdir(join(root, 'assets', 'sounds'), { recursive: true });
  await files.look();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let count = 0;
  const r: Rig = {
    db, heard: [], busy: false, verdict: 'ok',
    desk: createSoundDesk({
      db, files, now: () => Date.now(), checkVideo: async () => r.verdict, isBusy: () => r.busy,
      videoArea: () => null,
    }),
    async run(cmd, actor = DM) {
      try {
        return await r.desk.run(actor, cmd);
      } catch (error) {
        assert.ok(error instanceof Refused, String(error));
        return { ok: false, error: error.code };
      }
    },
    async ok(cmd, actor) {
      const result = await r.run(cmd, actor);
      assert.ok(result.ok, JSON.stringify([cmd, result]));
      return result;
    },
    async fails(cmd, error, actor) {
      assert.deepEqual(await r.run(cmd, actor), { ok: false, error }, JSON.stringify(cmd));
    },
    async add(name, group, durationMs = 10_000) {
      count += 1;
      const fileId = String(count).padStart(22, 'f');
      await writeFile(join(dataDir, 'sounds', fileId), 'x');
      await files.look();
      return r.desk.add({ name, group, tags: [], source: { kind: 'file', fileId, format: 'mp3', durationMs } });
    },
    async addVideo(text, group = 'music', onTable = true) {
      const result = await r.ok({ name: 'sound.youtube', url: LINK, text, group, tags: [], onTable });
      return result.ok ? result.id ?? '' : '';
    },
    play: (soundId, actor) => r.run({ name: 'sound.play', soundId, at: Date.now() }, actor),
    dm: (actor = DM) => r.desk.dmPart(actor),
    out: (actor = TABLE) => r.desk.outFor(actor),
    ready: (actor, ready = true) =>
      void r.desk.run(actor, { name: 'sound.status', status: { ready, hasRoom: hasRoom(actor), items: [], video: null } }),
    async says(state, { why = null, ended = false, atMs = 0, actor = TABLE } = {}) {
      const { music, ambience, video } = r.dm();
      const items = [music, ...ambience].filter((x) => x !== null).map(({ playId }) => ({ playId, state, why }));
      await r.ok({
        name: 'sound.status',
        status: { ready: true, hasRoom: hasRoom(actor), items, video: video && { playId: video.playId, state, why, ended, atMs } },
      }, actor);
    },
    info: (id) => r.desk.library().sounds.find((s) => s.id === id) ?? assert.fail('no such sound'),
  };
  r.desk.onChange((urgency) => r.heard.push(urgency));
  t.after(() => {
    r.desk.close();
    mock.timers.reset();
    db.close();
  });
  for (const actor of [DM, PHONE]) r.desk.joined(actor, '192.168.1.20');
  r.desk.joined(TABLE, PI);
  r.ready(TABLE);
  return r;
}

// ---- Playing

test('music: one piece at a time, its position, and its end', async (t) => {
  const r = await rig(t);
  const [battle, calm] = [await r.add('Battle', 'music'), await r.add('Calm', 'music')];
  await r.play(battle);
  const [first] = [r.out().music];
  assert.ok(first);
  assert.match(first.url, /^\/sound\/[A-Za-z0-9_-]{22}$/);
  assert.deepEqual([first.volume, first.loop, first.durationMs, first.atMs], [100, true, 10_000, 0]);
  await r.says('playing');
  mock.timers.tick(35_000);
  assert.equal(r.out().music?.atMs, 5000, 'modulo the length');
  await r.play(battle);
  assert.equal(r.out().music?.playId, first.playId, 'already playing: no change');

  await Promise.all([r.play(calm), r.play(battle), r.play(calm)]);
  assert.equal(r.dm().music?.name, 'Calm', 'the last one stays');
  await r.ok({ name: 'sound.loop', soundId: calm, loop: false });
  assert.equal(r.out().music?.loop, false);
  mock.timers.tick(9999);
  assert.ok(r.dm().music);
  mock.timers.tick(1);
  assert.equal(r.dm().music, null, 'without loop it leaves after its length');
  assert.equal(r.heard.at(-1), 'soon');
});

test('the position counts from when the output really began, once', async (t) => {
  const r = await rig(t);
  const song = await r.add('Song', 'music');
  await r.ok({ name: 'sound.loop', soundId: song, loop: false });
  await r.play(song);
  mock.timers.tick(4000); // a slow download
  await r.says('playing');
  assert.equal(r.out().music?.atMs, 0);
  mock.timers.tick(3000);
  await r.says('waiting');
  await r.says('playing');
  assert.equal(r.out().music?.atMs, 3000);
  mock.timers.tick(7000);
  assert.equal(r.dm().music, null);
});

test('six ambience sounds, a video among them', async (t) => {
  const r = await rig(t);
  const ids: string[] = [];
  for (let i = 0; i < 7; i += 1) ids.push(await r.add(`Rain ${i}`, 'ambience'));
  const [storm, sea] = [await r.addVideo('Storm', 'ambience'), await r.addVideo('Sea', 'ambience')];
  await r.play(storm);
  for (const id of ids.slice(0, 5)) assert.deepEqual(await r.play(id), { ok: true });
  assert.deepEqual(await r.play(ids[5] ?? ''), { ok: false, error: 'ambience-full' });
  assert.deepEqual(await r.play(ids[0] ?? ''), { ok: true }, 'plays already');
  assert.deepEqual(await r.play(sea), { ok: true }, 'takes the place of the other video');
  assert.equal(r.dm().video?.name, 'Sea');
  assert.equal(r.out().ambience.length, 5);
  assert.ok(r.out().ambience.every((item) => item.loop));
  await r.ok({ name: 'sound.stop', playId: r.dm().ambience[2]?.playId ?? '' });
  assert.deepEqual(r.dm().ambience.map((x) => x.name), ['Rain 0', 'Rain 1', 'Rain 3', 'Rain 4']);
  await r.ok({ name: 'sound.stop', playId: 'unknown' });
});

test('effects: late ones, the 13th, and how long they stay', async (t) => {
  const r = await rig(t);
  const [bang, long] = [await r.add('Bang', 'effect', 500), await r.add('Long', 'effect', 60_000)];
  await r.fails({ name: 'sound.play', soundId: bang, at: Date.now() - 2001 }, 'late');
  await r.ok({ name: 'sound.play', soundId: bang, at: Date.now() - 1900 });
  assert.equal(r.out().effects[0]?.ageMs, 1900);
  await r.ok({ name: 'sound.stopEffects' });
  await r.ok({ name: 'sound.play', soundId: bang, at: Date.now() + 9999 });
  assert.equal(r.out().effects[0]?.ageMs, 0, 'a clock that is ahead');
  mock.timers.tick(500);
  assert.deepEqual([r.dm().effects, r.out().effects.length], [[], 1], 'an output that is late plays it out');
  mock.timers.tick(2500);
  assert.equal(r.out().effects.length, 0);

  for (let i = 0; i < 12; i += 1) await r.play(long);
  const before = r.out().effects.map((e) => e.playId);
  await r.play(long);
  const after = r.out().effects.map((e) => e.playId);
  assert.equal(after.length, 12);
  assert.deepEqual(after.slice(0, 11), before.slice(1));
  assert.deepEqual(r.dm().effects, [long]);
  await r.ok({ name: 'sound.stopEffects' });
  assert.deepEqual([r.dm().effects, r.out().effects], [[], []]);
});

test('Stop all and Bring back', async (t) => {
  const r = await rig(t);
  const [song, rain, gone, bang] = [
    await r.add('Song', 'music'), await r.add('Rain', 'ambience'), await r.add('Gone', 'ambience'), await r.add('Bang', 'effect'),
  ];
  await r.fails({ name: 'sound.back' }, 'stale');
  await r.ok({ name: 'sound.stopAll' });
  assert.equal(r.dm().stopped, false, 'nothing played');
  for (const id of [song, rain, gone, bang]) await r.play(id);
  await r.says('playing');
  mock.timers.tick(13_000);
  const { playId } = r.out().music ?? {};
  await r.ok({ name: 'sound.stopAll' });
  await r.ok({ name: 'sound.stopAll' }); // a double tap
  assert.deepEqual(r.out(), { ...silentOut() });
  assert.deepEqual([r.dm().stopped, r.dm().canBringBack], [true, true]);
  await r.ok({ name: 'sound.delete', soundId: gone });
  mock.timers.tick(60_000);
  r.ready(TABLE, false);
  await r.fails({ name: 'sound.back' }, 'no-output');
  r.ready(TABLE);
  await r.ok({ name: 'sound.back' });
  assert.equal(r.out().music?.atMs, 3000);
  assert.notEqual(r.out().music?.playId, playId);
  assert.deepEqual([r.dm().ambience.map((x) => x.name), r.dm().effects], [['Rain'], []]);
  assert.deepEqual([r.dm().stopped, r.dm().canBringBack], [false, false]);
  for (const id of [song, rain]) {
    await r.ok({ name: 'sound.stopAll' });
    await r.play(bang);
    assert.deepEqual([r.dm().stopped, r.dm().canBringBack], [true, true], 'an effect leaves it');
    await r.ok({ name: 'sound.stopAll' });
    assert.equal(r.dm().canBringBack, true, 'also when that effect is stopped');
    await r.play(id);
    assert.deepEqual([r.dm().stopped, r.dm().canBringBack], [false, false], 'music and ambience clear it');
  }
});

// ---- Video

test('a video as music takes over once it really plays, and never if it fails', async (t) => {
  const r = await rig(t);
  const [song, other, video] = [await r.add('Song', 'music'), await r.add('Other', 'music'), await r.addVideo('Clip')];
  await r.play(song);
  await r.play(video);
  assert.deepEqual([r.dm().music?.name, r.dm().video?.name], ['Song', 'Clip']);
  await r.says('failed', { why: 'no-internet' });
  assert.deepEqual([r.dm().video?.why, r.out().music !== null], ['no-internet', true]);

  const { playId } = r.out().video ?? {};
  await r.ok({ name: 'sound.again' });
  assert.notEqual(r.out().video?.playId, playId, 'a new try');
  await r.says('playing', { atMs: 2000 });
  assert.equal(r.dm().music, null);
  mock.timers.tick(3000);
  assert.equal(r.out().video?.atMs, 5000);
  await r.says('paused', { atMs: 6000 });
  mock.timers.tick(3000);
  assert.equal(r.out().video?.atMs, 6000);
  await r.ok({ name: 'sound.again' });
  assert.equal(r.out().video?.atMs, 6000, 'Continue goes on from there');

  await r.play(other);
  assert.deepEqual([r.dm().music?.name, r.dm().video], ['Other', null]);
  await r.play(video);
  await r.says('playing', { ended: true });
  assert.equal(r.dm().video, null);
  await r.fails({ name: 'sound.again' }, 'unknown-sound');
});

test('adding a video: the link, the check and the library', async (t) => {
  const r = await rig(t);
  const add = { name: 'sound.youtube', url: LINK, text: 'Clip', group: 'music', tags: ['x'], onTable: false } satisfies SoundCommand;
  await r.fails({ ...add, url: 'https://example.com/watch?v=M7lc1UVf-VE' }, 'bad-link');
  r.verdict = 'no-embed';
  await r.fails(add, 'video-no-embed');
  r.verdict = 'gone';
  await r.fails(add, 'video-gone');
  r.verdict = 'unknown';
  const result = await r.ok(add);
  assert.ok(result.ok && result.unchecked === true && result.id);
  assert.deepEqual(r.info(result.id), {
    id: result.id, name: 'Clip', group: 'music', tags: ['x'], durationMs: null, videoId: 'M7lc1UVf-VE',
    onTable: false, volume: 100, loop: true, quick: null, missing: false, pack: null,
  });
  await r.fails({ name: 'sound.edit', soundId: result.id, text: 'Clip', group: 'effect', tags: [] }, 'not-allowed');
  r.verdict = 'ok';
  const waiting = r.run(add);
  r.busy = true; // a restore or a load test began during the check
  assert.deepEqual(await waiting, { ok: false, error: 'busy' });
});

// ---- The library

test('editing, quick effects and deleting', async (t) => {
  const r = await rig(t);
  const { quick } = r.dm();
  for (const { id } of quick) await r.ok({ name: 'sound.quick', soundId: id, on: false });
  const ids: string[] = [];
  for (let i = 0; i < 10; i += 1) ids.push(await r.add(`E${i}`, 'effect'));
  for (const id of ids.slice(0, 9)) await r.ok({ name: 'sound.quick', soundId: id, on: true });
  await r.fails({ name: 'sound.quick', soundId: ids[9] ?? '', on: true }, 'quick-full');
  await r.ok({ name: 'sound.quick', soundId: ids[3] ?? '', on: false });
  await r.ok({ name: 'sound.quick', soundId: ids[9] ?? '', on: true });
  assert.deepEqual(r.dm().quick.map((q) => q.name), ['E0', 'E1', 'E2', 'E9', 'E4', 'E5', 'E6', 'E7', 'E8']);

  const [first = '', second = ''] = ids;
  const before = r.desk.library().library;
  await r.play(first);
  await r.ok({ name: 'sound.edit', soundId: first, text: 'Bang', group: 'effect', tags: ['a', 'b'] });
  assert.deepEqual([r.dm().effects.length, r.info(first).quick, r.info(first).tags], [1, 0, ['a', 'b']]);
  await r.ok({ name: 'sound.edit', soundId: first, text: 'Bang', group: 'music', tags: [] });
  assert.deepEqual([r.dm().effects, r.info(first).quick], [[], null], 'another group stops it');
  assert.notEqual(r.desk.library().library, before);
  const long = await r.add('Long', 'music', 60_501);
  await r.fails({ name: 'sound.edit', soundId: long, text: 'Long', group: 'effect', tags: [] }, 'too-long');
  await r.fails({ name: 'sound.loop', soundId: second, loop: false }, 'not-allowed');
  await r.fails({ name: 'sound.quick', soundId: long, on: true }, 'not-allowed');

  await r.play(long);
  const address = r.out().music?.url.slice('/sound/'.length) ?? '';
  assert.ok(r.desk.byAddress(address));
  await r.ok({ name: 'sound.own', soundId: long, volume: 30 });
  assert.equal(r.out().music?.volume, 30);
  await r.ok({ name: 'sound.delete', soundId: long });
  assert.deepEqual([r.dm().music, r.desk.byAddress(address), r.desk.byId(long)], [null, null, null]);
  for (const cmd of ['sound.delete', 'sound.play'] as const) {
    await r.fails({ name: cmd, soundId: long, at: Date.now() }, 'unknown-sound');
  }
});

test('the sounds of the first packs are added once, and can be put back', async (t) => {
  const r = await rig(t);
  const count = (): number => r.dm().packs.reduce((sum, { on, total, inLibrary }) => sum + (on ? total - inLibrary : 0), 0);
  assert.equal(r.desk.library().sounds.length, FIRST_SOUNDS.length);
  assert.equal(count(), 0);
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: null }), { ok: true, added: 0, notAdded: 0 });
  for (const { id } of r.desk.library().sounds) await r.ok({ name: 'sound.delete', soundId: id });
  assert.equal(count(), FIRST_SOUNDS.length);
  r.desk.reload();
  assert.equal(r.desk.library().sounds.length, 0, 'deleted ones do not come back by themselves');
  const room = FIRST_SOUNDS.length - 1;
  r.db.change((sql) => {
    const insert = sql.prepare(`INSERT INTO sound (id, created_at, name, kind, source, ref) VALUES (?, '', 'x', 'music', 'youtube', 'M7lc1UVf-VE')`);
    for (let i = 0; i < 500 - room; i += 1) insert.run(String(i).padStart(22, '0'));
  });
  assert.deepEqual(await r.run({ name: 'sound.putBack', packId: null }), { ok: true, added: room, notAdded: 1 });
  await r.fails({ name: 'sound.putBack', packId: null }, 'limit');
  await r.fails({ name: 'sound.youtube', url: LINK, text: 'x', group: 'music', tags: [], onTable: false }, 'limit');
});

test('a sound whose file is missing cannot be played', async (t) => {
  const r = await rig(t);
  const id = r.desk.add({
    name: 'Lost', group: 'effect', tags: [], source: { kind: 'file', fileId: 'x'.repeat(22), format: 'wav', durationMs: 5 },
  });
  assert.equal(r.info(id).missing, true);
  assert.deepEqual(await r.play(id), { ok: false, error: 'file-missing' });
});

// ---- Outputs

test('nothing starts while the output is away or blocked, and what plays goes on', async (t) => {
  const r = await rig(t);
  const [song, other] = [await r.add('Song', 'music'), await r.add('Other', 'music')];
  await r.play(song);
  const { playId } = r.out().music ?? {};
  assert.ok(playId);
  r.ready(TABLE, false);
  assert.deepEqual([r.dm().outputs.sounds, r.dm().music?.state], [{ where: 'table', state: 'blocked' }, 'blocked']);
  assert.deepEqual(await r.play(other), { ok: false, error: 'no-output' });
  r.desk.left('t1');
  assert.deepEqual([r.dm().outputs.sounds.state, r.dm().music?.state], ['away', 'waiting']);
  assert.deepEqual(await r.play(other), { ok: false, error: 'no-output' });
  r.desk.joined({ ...TABLE, connId: 't9' }, PI);
  r.ready({ ...TABLE, connId: 't9' });
  assert.equal(r.out({ ...TABLE, connId: 't9' }).music?.playId, playId, 'nothing restarts');
});

test('a DM device takes over the sounds: the table falls silent and learns nothing more', async (t) => {
  const r = await rig(t);
  const [song, bang] = [await r.add('Song', 'music'), await r.add('Bang', 'effect')];
  await r.ok({ name: 'sound.quick', soundId: bang, on: true });
  await r.ok({ name: 'sound.volume', group: 'music', volume: 10 });
  await r.play(song);
  await r.says('playing');
  mock.timers.tick(4000);
  assert.deepEqual(r.out().warm, [], 'never at a table');
  const { playId } = r.out().music ?? {};
  r.ready(PHONE);
  await r.ok({ name: 'sound.output', to: 'here' }, PHONE);
  assert.deepEqual([r.dm(PHONE).outputs.sounds, r.dm().outputs.sounds],
    [{ where: 'here', state: 'ready' }, { where: 'other', state: 'ready' }]);
  const { out } = r.dm(PHONE);
  assert.deepEqual([out?.music?.playId, out?.music?.atMs, out?.warm.length, r.dm().out],
    [playId, 4000, r.dm().quick.filter((q) => !q.missing).length, null]);

  const silent = JSON.stringify(r.out());
  assert.deepEqual(JSON.parse(silent), { ...silentOut(), volumes: { music: 10, ambience: 40, effect: 60 } },
    'the volumes stay as they were, so that the fade out does not get louder');
  await r.play(bang);
  await r.ok({ name: 'sound.volume', group: 'music', volume: 90 });
  await r.ok({ name: 'sound.stopAll' });
  assert.equal(JSON.stringify(r.out()), silent);
  assert.equal(r.dm().volumes.music, 90);

  r.desk.left('d2');
  assert.deepEqual(r.dm().outputs.sounds, { where: 'other', state: 'away' }, 'it stays chosen');
  r.desk.joined({ ...PHONE, connId: 'd7' }, '192.168.1.20');
  assert.deepEqual(r.dm({ ...PHONE, connId: 'd7' }).outputs.sounds, { where: 'here', state: 'blocked' }, 'after a reload');
  await r.ok({ name: 'sound.output', to: 'table' });
  assert.equal(r.out().volumes.music, 10, 'nothing of that group plays there');
  await r.play(song);
  assert.equal(r.out().volumes.music, 90);
});

test('the first table plays; another takes over after 60 s, or when the DM says so', async (t) => {
  const r = await rig(t);
  const song = await r.add('Song', 'music');
  r.desk.joined(TABLE2, GUEST);
  r.ready(TABLE2);
  await r.play(song);
  assert.ok(r.out(TABLE).music);
  assert.deepEqual(r.out(TABLE2), silentOut());
  r.desk.left('t1');
  mock.timers.tick(59_000);
  assert.equal(r.out(TABLE2).music, null);
  r.desk.joined({ ...TABLE, connId: 't5' }, PI);
  mock.timers.tick(5000);
  assert.ok(r.out({ ...TABLE, connId: 't5' }).music, 'it kept its place');
  r.desk.left('t5');
  mock.timers.tick(60_000);
  assert.ok(r.out(TABLE2).music);

  r.desk.left('t2');
  r.desk.joined({ ...TABLE, connId: 't6' }, PI);
  assert.equal(r.out({ ...TABLE, connId: 't6' }).music, null);
  await r.ok({ name: 'sound.output', to: 'table' });
  assert.ok(r.out({ ...TABLE, connId: 't6' }).music);
  r.desk.left('t6');
  mock.timers.tick(60_000);
  r.desk.joined({ ...TABLE2, connId: 't7' }, GUEST);
  assert.ok(r.out({ ...TABLE2, connId: 't7' }).music, 'nobody waits for the place any more');
  assert.ok(!JSON.stringify(r.dm()).includes('guest'), 'a DM page never hears a client id of a table');
});

test('a table that comes back after more than 60 s goes on where it is, and only another one starts again', async (t) => {
  const r = await rig(t);
  await r.play(await r.add('Song', 'music', 200_000));
  await r.says('playing');
  mock.timers.tick(10_000);
  r.desk.left('t1');
  mock.timers.tick(70_000);
  const back = { ...TABLE, connId: 't2' };
  r.desk.joined(back, PI);
  assert.equal(r.out(back).music?.atMs, 80_000);
  mock.timers.tick(5000);
  await r.says('playing', { actor: back }); // it never stopped
  assert.equal(r.out(back).music?.atMs, 85_000);

  r.desk.left('t2');
  mock.timers.tick(60_000);
  const other = { ...TABLE2, connId: 't3' };
  r.desk.joined(other, GUEST);
  assert.equal(r.out(other).music?.atMs, 145_000);
  r.ready(other);
  assert.equal(r.dm().music?.state, 'starting');
  mock.timers.tick(3000); // it has to load the file
  await r.says('playing', { actor: other });
  assert.equal(r.out(other).music?.atMs, 145_000);
});

test('an output that waits for a tap begins where the music has got to by then', async (t) => {
  const r = await rig(t);
  await r.play(await r.add('Song', 'music', 200_000));
  await r.says('playing');
  mock.timers.tick(10_000);
  r.desk.left('t1');
  const next = { ...TABLE2, connId: 't2' };
  r.desk.joined(next, PI);
  await r.says('blocked', { actor: next });
  mock.timers.tick(30_000);
  await r.says('starting', { actor: next }); // the tap
  mock.timers.tick(2000); // it has to load the file
  await r.says('playing', { actor: next });
  assert.equal(r.out(next).music?.atMs, 40_000);
  mock.timers.tick(1000);
  assert.equal(r.out(next).music?.atMs, 41_000);
});

test('a table from the same address takes the place at once, or after 3 s if it was already there; another address waits', async (t) => {
  const r = await rig(t);
  await r.play(await r.add('Song', 'music'));
  await r.says('playing');
  r.desk.joined(TABLE2, GUEST);
  const restarted = { ...TABLE, connId: 't3', clientId: 'pi-2' };
  r.desk.joined(restarted, PI); // before the server has noticed that the old page is gone
  assert.equal(r.out(restarted).music, null, 'the first one is still there');
  r.desk.left('t1');
  mock.timers.tick(2999);
  assert.equal(r.out(restarted).music, null, 'the old page may only be reconnecting');
  r.heard.length = 0;
  mock.timers.tick(1);
  assert.ok(r.out(restarted).music);
  assert.deepEqual(r.heard, ['soon']);
  assert.equal(r.out(TABLE2).music, null);
  r.ready(restarted);
  assert.equal(r.dm().outputs.sounds.state, 'ready');

  r.desk.left('t3');
  mock.timers.tick(5000);
  const again = { ...TABLE, connId: 't4', clientId: 'pi-3' };
  r.desk.joined(again, PI);
  assert.ok(r.out(again).music, 'also when it comes after');
  mock.timers.tick(60_000);
  assert.ok(r.out(again).music, 'nobody waits for the place any more');
  assert.equal(r.out(TABLE2).music, null);
  for (const view of [r.dm(), r.out(again), r.out(TABLE2), r.desk.library()]) assert.ok(!JSON.stringify(view).includes('192.168.'));
});

test('a table that reconnects keeps its place, also with a second page open on the same computer', async (t) => {
  const r = await rig(t);
  await r.play(await r.add('Song', 'music', 200_000));
  await r.says('playing');
  const forgotten = { ...TABLE, connId: 't2', clientId: 'pi-tab' };
  r.desk.joined(forgotten, PI);
  mock.timers.tick(10_000);
  r.desk.left('t1');
  mock.timers.tick(2000);
  const back = { ...TABLE, connId: 't3' };
  r.desk.joined(back, PI);
  assert.equal(r.out(back).music?.atMs, 12_000);
  assert.equal(r.dm().music?.state, 'blocked', 'not started again, only not heard from yet');
  mock.timers.tick(60_000);
  assert.ok(r.out(back).music);
  assert.equal(r.out(forgotten).music, null);
});

// ---- Videos on the laptop

const LAPTOP2: Actor = { kind: 'screen', role: 'dm', connId: 'd3', clientId: 'laptop-2' };
const laptopOf = (r: Rig, actor = DM): unknown => r.dm(actor).outputs.laptop;
/** The device that has the video, by its client id. */
const videoOn = (r: Rig): string[] =>
  [DM, PHONE, LAPTOP2, TABLE].filter((actor) => r.out(actor).video !== null).map(({ clientId }) => clientId);

test('a video plays on the laptop, started from the phone, and the table is told nothing', async (t) => {
  const r = await rig(t);
  const video = await r.addVideo('Clip', 'music', false);
  const table = JSON.stringify(r.out());
  await r.fails({ name: 'sound.play', soundId: video, at: Date.now() }, 'no-laptop', PHONE);
  assert.deepEqual([laptopOf(r), r.dm().out], [{ where: 'none', ready: false }, null]);
  r.ready(PHONE);
  assert.deepEqual(await r.play(video, PHONE), { ok: false, error: 'no-laptop' }, 'a phone has no room for it');

  r.ready(DM, false);
  assert.deepEqual([laptopOf(r), r.dm().out], [{ where: 'here', ready: false }, null], 'nobody is asked for a tap yet');
  r.heard.length = 0;
  assert.deepEqual(await r.play(video, PHONE), { ok: false, error: 'laptop-blocked' });
  assert.ok(r.dm().out, 'now that page asks for one');
  assert.deepEqual([r.heard, r.dm().video], [['now'], null]);
  r.ready(DM);
  assert.deepEqual(await r.play(video, PHONE), { ok: true });
  assert.deepEqual(videoOn(r), ['laptop']);
  assert.deepEqual([r.dm(PHONE).video?.onTable, r.dm(PHONE).video?.area], [false, null]);
  await r.says('playing', { actor: DM });
  for (const volume of [10, 90]) await r.ok({ name: 'sound.volume', group: 'music', volume });
  await r.ok({ name: 'sound.own', soundId: video, volume: 30 });
  assert.deepEqual([r.out(DM).video?.volume, r.out(DM).volumes.music], [30, 90]);
  r.desk.interrupt('fit');
  assert.ok(r.dm().video, 'table fit leaves it alone');
  await r.ok({ name: 'sound.stopAll' });
  assert.equal(JSON.stringify(r.out()), table);

  await r.play(await r.add('Song', 'music'));
  assert.equal(r.out().volumes.music, 90, 'the table is told once it plays music');
});

test('which laptop: the one in hand, else the one that has it, else the newest, best one that needs no tap', async (t) => {
  const r = await rig(t);
  const [clip, other] = [await r.addVideo('Clip', 'music', false), await r.addVideo('Other', 'music', false)];
  r.desk.joined(LAPTOP2);
  r.ready(DM);
  r.ready(LAPTOP2, false);
  await r.play(clip, PHONE);
  assert.deepEqual(videoOn(r), ['laptop'], 'the newer one needs a tap');
  r.ready(LAPTOP2);
  await r.play(other, PHONE);
  assert.deepEqual(videoOn(r), ['laptop'], 'it stays');
  await r.play(clip, LAPTOP2);
  assert.deepEqual([videoOn(r), laptopOf(r), laptopOf(r, LAPTOP2)],
    [['laptop-2'], { where: 'other', ready: true }, { where: 'here', ready: true }]);
  await r.says('paused', { actor: LAPTOP2, atMs: 5000 });
  await r.ok({ name: 'sound.again' }, DM);
  assert.deepEqual([videoOn(r), r.out(DM).video?.atMs], [['laptop'], 5000]);
  await r.ok({ name: 'sound.stopAll' });
  await r.ok({ name: 'sound.back' }, LAPTOP2);
  assert.deepEqual(videoOn(r), ['laptop-2']);
  await r.ok({ name: 'sound.stopAll' });

  // Neither has the place now: the newest one gets it.
  r.desk.left('d3');
  r.desk.left('d1');
  const [first, second] = [{ ...DM, connId: 'd4', clientId: 'a' }, { ...DM, connId: 'd5', clientId: 'b' }];
  for (const actor of [first, second]) {
    r.desk.joined(actor);
    r.ready(actor);
  }
  await r.play(clip, PHONE);
  assert.ok(r.out(second).video);
});

test('a laptop that needs a tap takes no video from another, and a narrow one keeps its own', async (t) => {
  const r = await rig(t);
  const [clip, other] = [await r.addVideo('Clip', 'music', false), await r.addVideo('Other', 'music', false)];
  r.desk.joined(LAPTOP2);
  r.ready(DM);
  r.ready(LAPTOP2, false);
  await r.play(clip, DM);
  await r.says('playing', { actor: DM });
  assert.deepEqual(await r.play(other, LAPTOP2), { ok: false, error: 'no-laptop' }, 'only the laptop has the button for a tap');
  assert.deepEqual([videoOn(r), r.dm().video?.name, r.dm().video?.state], [['laptop'], 'Clip', 'playing']);

  const narrow = (state: 'playing' | 'paused'): Promise<Result> => r.ok({ name: 'sound.status', status: {
    ready: true, hasRoom: false, items: [], video: { playId: r.dm().video?.playId ?? '', state, why: null, atMs: 9, ended: false },
  } }, DM);
  await narrow('playing');
  assert.deepEqual([videoOn(r), laptopOf(r)], [['laptop'], { where: 'here', ready: true }]);
  await narrow('paused');
  await r.ok({ name: 'sound.again' }, PHONE);
  assert.deepEqual(videoOn(r), ['laptop']);
  await r.fails({ name: 'sound.laptop' }, 'no-laptop', PHONE);
  await r.ok({ name: 'sound.laptop' }, LAPTOP2);
  assert.deepEqual(videoOn(r), ['laptop-2'], 'only when the DM says so');
  assert.equal(r.dm().video?.state, 'blocked');
});

test('a laptop that is away keeps its video, and the DM can take it elsewhere', async (t) => {
  const r = await rig(t);
  r.ready(DM);
  await r.play(await r.addVideo('Clip', 'music', false), PHONE);
  await r.says('playing', { actor: DM, atMs: 1000 });
  mock.timers.tick(2000);
  r.desk.left('d1');
  r.desk.joined(LAPTOP2);
  r.ready(LAPTOP2);
  assert.deepEqual([r.dm(PHONE).video?.state, laptopOf(r, LAPTOP2), videoOn(r)], ['waiting', { where: 'none', ready: false }, []]);
  const back = { ...DM, connId: 'd9' };
  r.desk.joined(back);
  assert.equal(r.out(back).video?.atMs, 3000, 'the same page after a reload');
  r.desk.left('d9');
  await r.ok({ name: 'sound.laptop' }, LAPTOP2);
  assert.deepEqual([videoOn(r), r.out(LAPTOP2).video?.atMs], [['laptop-2'], 3000]);
});

test('Show on the table moves a video that plays, both ways, and is saved', async (t) => {
  const r = await rig(t);
  r.ready(DM);
  const [clip, song] = [await r.addVideo('Clip', 'ambience', false), await r.add('Song', 'music')];
  await r.fails({ name: 'sound.onTable', soundId: song, on: true }, 'not-allowed');
  await r.fails({ name: 'sound.onTable', soundId: 'none', on: true }, 'unknown-sound');
  await r.play(clip, PHONE);
  await r.says('playing', { actor: DM, atMs: 1000 });
  await r.ok({ name: 'sound.volume', group: 'ambience', volume: 70 });
  assert.equal(r.out().volumes.ambience, 40);
  mock.timers.tick(4000);
  const before = r.desk.library().library;
  await r.ok({ name: 'sound.onTable', soundId: clip, on: true }, PHONE);
  assert.deepEqual([videoOn(r), r.out().video?.atMs, r.out().volumes.ambience, r.dm().video?.state], [['pi'], 5000, 70, 'starting']);
  assert.ok(r.info(clip).onTable && r.desk.library().library !== before);
  await r.says('playing', { atMs: 6000 });
  await r.ok({ name: 'sound.onTable', soundId: clip, on: true });
  assert.equal(r.dm().video?.state, 'playing', 'no change');
  await r.ok({ name: 'sound.onTable', soundId: clip, on: false }, PHONE);
  assert.deepEqual([videoOn(r), r.out(DM).video?.atMs], [['laptop'], 6000]);

  // Without a laptop it leaves the table all the same.
  await r.ok({ name: 'sound.onTable', soundId: clip, on: true });
  r.desk.left('d1');
  await r.ok({ name: 'sound.onTable', soundId: clip, on: false }, PHONE);
  assert.deepEqual([videoOn(r), r.dm(PHONE).video?.state], [[], 'waiting']);
  r.desk.reload();
  assert.equal(r.info(clip).onTable, false);
});

test('Bring back starts what it can, and says what is missing if that is nothing', async (t) => {
  const r = await rig(t);
  r.ready(DM);
  const [clip, rain] = [await r.addVideo('Clip', 'music', false), await r.add('Rain', 'ambience')];
  await r.play(clip);
  await r.ok({ name: 'sound.stopAll' });
  r.desk.left('d1');
  await r.fails({ name: 'sound.back' }, 'no-laptop', PHONE);
  r.desk.joined(DM);
  r.ready(DM);
  await r.ok({ name: 'sound.back' }, PHONE);
  await r.play(rain);
  await r.ok({ name: 'sound.stopAll' });
  r.desk.left('d1');
  await r.ok({ name: 'sound.back' }, PHONE);
  assert.deepEqual([r.dm(PHONE).ambience.length, r.dm(PHONE).video?.state], [1, 'waiting']);
});

test('a refused play changes nothing, not even the laptop', async (t) => {
  const r = await rig(t);
  const [clip, storm] = [await r.addVideo('Clip', 'music', false), await r.addVideo('Storm', 'ambience', false)];
  r.desk.joined(LAPTOP2);
  r.ready(DM);
  r.ready(LAPTOP2);
  await r.play(clip, DM);
  await r.says('playing', { actor: DM });
  for (let i = 0; i < 6; i += 1) await r.play(await r.add(`Rain ${i}`, 'ambience'));
  const before = JSON.stringify([r.dm(), r.dm(LAPTOP2), r.out(DM)]);
  assert.deepEqual(await r.play(storm, LAPTOP2), { ok: false, error: 'ambience-full' });
  assert.equal(JSON.stringify([r.dm(), r.dm(LAPTOP2), r.out(DM)]), before);
});

test('a page that has become narrow gets no video that it does not have already', async (t) => {
  const r = await rig(t);
  const [clip, other] = [await r.addVideo('Clip', 'music', false), await r.addVideo('Other', 'music', false)];
  const rain = await r.add('Rain', 'ambience');
  const room = (hasIt: boolean): Promise<Result> =>
    r.ok({ name: 'sound.status', status: { ready: true, hasRoom: hasIt, items: [], video: null } }, DM);
  await room(true);
  await r.play(clip);
  await r.play(rain);
  await room(false);
  assert.deepEqual(videoOn(r), ['laptop'], 'it keeps the one it has');
  assert.deepEqual(await r.play(other), { ok: false, error: 'no-laptop' });
  assert.deepEqual([videoOn(r), r.dm().video?.name], [['laptop'], 'Clip']);

  await r.ok({ name: 'sound.stopAll' });
  await r.ok({ name: 'sound.back' });
  assert.deepEqual([videoOn(r), r.dm().ambience.length, r.dm().video?.state], [[], 1, 'waiting']);
  await r.ok({ name: 'sound.onTable', soundId: clip, on: true });
  await room(true);
  await room(false);
  await r.ok({ name: 'sound.onTable', soundId: clip, on: false });
  assert.deepEqual([videoOn(r), r.dm().video?.state], [[], 'waiting']);
  await room(true);
  await r.ok({ name: 'sound.laptop' });
  assert.deepEqual(videoOn(r), ['laptop']);
  await r.ok({ name: 'sound.onTable', soundId: clip, on: true });
  await room(false);
  await r.ok({ name: 'sound.onTable', soundId: clip, on: false });
  assert.deepEqual(videoOn(r), [], 'nor one that comes from the table');
});

test('a narrowed laptop that plays, and a wide page that needs a tap: nobody is sent to a button that is not there', async (t) => {
  const r = await rig(t);
  const [clip, other] = [await r.addVideo('Clip', 'music', false), await r.addVideo('Other', 'music', false)];
  r.desk.joined(LAPTOP2);
  r.ready(DM);
  r.ready(LAPTOP2, false);
  await r.play(clip, DM);
  await r.ok({ name: 'sound.status', status: { ready: true, hasRoom: false, items: [], video: null } }, DM);
  assert.deepEqual(await r.play(other, PHONE), { ok: false, error: 'no-laptop' });
  assert.deepEqual([videoOn(r), r.dm(LAPTOP2).out], [['laptop'], null]);
});

test('an idle laptop that was loaded again keeps its place before it has said anything', async (t) => {
  const r = await rig(t);
  const clip = await r.addVideo('Clip', 'music', false);
  r.desk.joined(LAPTOP2);
  r.ready(DM);
  r.ready(LAPTOP2);
  await r.play(clip, DM);
  await r.ok({ name: 'sound.stopAll' });
  r.desk.left('d1');
  const back = { ...DM, connId: 'd8' };
  r.desk.joined(back);
  assert.deepEqual(laptopOf(r, back), { where: 'here', ready: false });
  assert.deepEqual(await r.play(clip, PHONE), { ok: false, error: 'laptop-blocked' }, 'it needs a tap, and no other takes over');
  r.ready(back);
  await r.play(clip, PHONE);
  assert.ok(r.out(back).video);
});

test('sounds that come back to the table do not tell it the volume of a video on the laptop', async (t) => {
  const r = await rig(t);
  r.ready(DM);
  await r.play(await r.addVideo('Clip', 'ambience', false));
  await r.ok({ name: 'sound.volume', group: 'ambience', volume: 90 });
  await r.ok({ name: 'sound.output', to: 'here' });
  await r.ok({ name: 'sound.volume', group: 'effect', volume: 20 });
  assert.deepEqual(r.out().volumes, { music: 50, ambience: 40, effect: 60 });
  await r.ok({ name: 'sound.output', to: 'table' });
  assert.deepEqual(r.out().volumes, { music: 50, ambience: 40, effect: 20 });
  await r.play(await r.add('Rain', 'ambience'));
  assert.equal(r.out().volumes.ambience, 90);
});

// ---- Reports

test('reports count only from the output, for its own part, and only when something changed', async (t) => {
  const r = await rig(t);
  const [song, video] = [await r.add('Song', 'music'), await r.addVideo('Storm', 'ambience', false)];
  for (const actor of [DM, PHONE]) r.ready(actor);
  await r.play(song);
  await r.play(video);
  r.heard.length = 0;
  r.desk.joined(TABLE2, GUEST);
  await r.says('failed', { actor: TABLE2 });
  await r.says('failed', { actor: PHONE });
  assert.deepEqual([r.dm().music?.state, r.dm().video?.state, r.heard], ['starting', 'starting', []]);
  await r.says('playing');
  assert.deepEqual([r.dm().music?.state, r.dm().video?.state, r.heard], ['playing', 'starting', ['soon']]);
  await r.says('playing', { atMs: 1000 });
  assert.equal(r.heard.length, 1, 'the same again');
  await r.says('paused', { actor: DM });
  assert.deepEqual([r.dm().music?.state, r.dm().video?.state, r.heard.length], ['playing', 'paused', 2]);
  await r.ok({
    name: 'sound.status', status: { ready: true, hasRoom: true, items: [{ playId: 'no', state: 'failed', why: null }], video: null },
  }, TABLE);
  assert.equal(r.heard.length, 2);
});

test('only reports are taken while a load test or a restore runs', async (t) => {
  const r = await rig(t);
  const [song, video] = [await r.add('Song', 'music'), await r.addVideo('Clip')];
  await r.play(song);
  await r.play(video);
  r.desk.interrupt('fit');
  assert.deepEqual([r.dm().video, r.dm().music?.name], [null, 'Song'], 'fit ends only the video');
  await r.ok({ name: 'sound.stopAll' });
  await r.ok({ name: 'sound.back' });
  await r.ok({ name: 'sound.stopAll' });
  r.desk.interrupt('test');
  assert.deepEqual([r.dm().canBringBack, r.dm().stopped], [false, false]);
  r.busy = true;
  await r.fails({ name: 'sound.play', soundId: song, at: Date.now() }, 'busy');
  await r.fails({ name: 'sound.stopAll' }, 'busy');
  await r.ok({ name: 'sound.status', status: { ready: false, hasRoom: true, items: [], video: null } }, TABLE);
  assert.equal(r.dm().outputs.sounds.state, 'blocked');
});

test('addresses die with a restore', async (t) => {
  const r = await rig(t);
  await r.play(await r.add('Song', 'music'));
  const address = r.out().music?.url.slice('/sound/'.length) ?? '';
  assert.ok(r.desk.byAddress(address));
  r.desk.reload();
  assert.deepEqual([r.desk.byAddress(address), r.dm().music], [null, null]);
});

// ---- The mix of a scene

const mixOf = (musicId: string | null, ambienceIds: string[] = [], musicVolume = 50, ambienceVolume = 40): SceneSound =>
  ({ musicId, ambienceIds, musicVolume, ambienceVolume });

test('a mix: what is in both goes on, the rest changes, effects stay, and nobody is told', async (t) => {
  const r = await rig(t);
  const [song, calm] = [await r.add('Song', 'music'), await r.add('Calm', 'music')];
  const [rain, wind, bang] = [await r.add('Rain', 'ambience'), await r.add('Wind', 'ambience'), await r.add('Bang', 'effect')];
  for (const id of [song, rain, bang]) await r.play(id);
  await r.says('playing');
  mock.timers.tick(3000);
  const { music, ambience: [first] } = r.out();
  const heard = r.heard.length;
  assert.deepEqual(r.desk.mix(DM, mixOf(song, [wind, rain], 80, 10)), { sound: 'changed', missing: 0 });
  assert.equal(r.heard.length, heard);
  assert.deepEqual([r.out().music?.playId, r.out().music?.atMs, r.out().effects.length], [music?.playId, 3000, 1]);
  assert.deepEqual(r.dm().ambience.map((x) => [x.name, x.state]), [['Rain', 'playing'], ['Wind', 'starting']]);
  assert.equal(r.out().ambience[0]?.playId, first?.playId);
  assert.deepEqual([r.out().volumes.music, r.out().volumes.ambience, r.out().volumes.effect], [80, 10, 60]);

  const before = r.desk.snapshot();
  assert.deepEqual(before, {
    music: { soundId: song, group: 'music', from: 3000 },
    ambience: [{ soundId: rain, group: 'ambience', from: 3000 }, { soundId: wind, group: 'ambience', from: 0 }],
    volumes: { music: 80, ambience: 10 },
  });
  assert.equal(r.desk.mix(DM, mixOf(calm)).sound, 'changed');
  assert.deepEqual([r.dm().music?.name, r.dm().ambience], ['Calm', []]);
  mock.timers.tick(1000);
  r.desk.mix(DM, before);
  assert.deepEqual([r.out().music?.atMs, r.out().ambience.map((x) => x.atMs), r.out().volumes.music], [3000, [3000, 0], 80]);
  r.desk.mix(DM, mixOf(null));
  assert.deepEqual([r.dm().music, r.dm().ambience, r.dm().stopped, r.dm().canBringBack], [null, [], false, false]);
});

test('a mix without its output changes nothing, not even the volumes; a sound that is gone is left out', async (t) => {
  const r = await rig(t);
  const [song, rain, tune] = [await r.add('Song', 'music'), await r.add('Rain', 'ambience'), await r.add('Tune', 'music')];
  await r.play(song);
  await r.ok({ name: 'sound.edit', soundId: tune, text: 'Tune', group: 'ambience', tags: [] });
  assert.deepEqual(r.desk.mix(DM, mixOf(tune, [rain, 'none'])), { sound: 'changed', missing: 2 });
  assert.deepEqual([r.dm().music, r.dm().ambience.map((x) => x.name)], [null, ['Rain']]);
  r.ready(TABLE, false);
  assert.deepEqual(r.desk.mix(DM, mixOf(song, [rain], 90, 90)), { sound: 'no-output', missing: 0 });
  assert.deepEqual([r.dm().music, r.dm().volumes.music], [null, 50]);
  assert.equal(r.desk.mix(DM, mixOf(null, [rain], 90, 90)).sound, 'changed', 'nothing new needs it');
  assert.equal(r.desk.mix(DM, mixOf(null)).sound, 'changed', 'quiet needs no output');
});

test('a video in a mix: the music before it plays until the video does, and a laptop is needed for one there', async (t) => {
  const r = await rig(t);
  const [song, rain] = [await r.add('Song', 'music'), await r.add('Rain', 'ambience')];
  const film = await r.addVideo('Film');
  await r.play(song);
  await r.says('playing');
  assert.equal(r.desk.mix(DM, mixOf(film, [rain])).sound, 'changed');
  assert.deepEqual([r.dm().music?.name, r.dm().video?.name], ['Song', 'Film']);
  assert.equal(r.desk.snapshot().music?.soundId, song, 'what is heard');
  const playId = r.dm().video?.playId;
  await r.says('playing');
  assert.deepEqual([r.dm().music, r.desk.snapshot().music?.soundId], [null, film]);
  r.desk.mix(DM, mixOf(film));
  assert.equal(r.dm().video?.playId, playId, 'a video goes on too');
  assert.equal(r.desk.mix(DM, mixOf(song)).sound, 'changed');
  assert.equal(r.dm().video, null);

  await r.ok({ name: 'sound.onTable', soundId: film, on: false });
  const heard = r.heard.length;
  assert.equal(r.desk.mix(PHONE, mixOf(film, [rain])).sound, 'no-laptop');
  r.ready(DM, false);
  const later = r.heard.length;
  assert.equal(r.desk.mix(PHONE, mixOf(film, [rain])).sound, 'laptop-blocked');
  assert.equal(r.heard.length, later, 'also without a view of its own');
  assert.ok(later >= heard);
  assert.deepEqual([r.dm().music?.name, r.dm().ambience], ['Song', []]);
});

test('the volumes of a mix that cannot be saved leave the sound as it is', async (t) => {
  const r = await rig(t);
  const song = await r.add('Song', 'music');
  await r.play(song);
  t.mock.method(r.db, 'change', () => {
    throw new SaveFailed('disk');
  });
  assert.equal(r.desk.mix(DM, mixOf(null, [], 90)).sound, 'save-failed');
  assert.deepEqual([r.dm().music?.name, r.dm().volumes.music], ['Song', 50]);
});
