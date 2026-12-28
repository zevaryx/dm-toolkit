/**
 * The leak test for scenes (docs/design/phase-6.md, section 12). The quiet campaign changes its table by hand, the
 * busy one with scenes. What a table, a phone that plays and a phone that waits receive must not tell them apart.
 * The recorder is a small copy of the one in leak.test.ts, without tiles, pictures and headers, which scenes do not touch.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { serverNow } from '../../src/server/sockets.ts';
import type { PlayerView, SceneSound, SoundGroup, TableView, View } from '../../src/shared/protocol.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { DmClient } from '../e2e/dm-client.ts';
import { atEnd, Client, CODE, openPhone, play, SCREEN, startApp, until } from './helpers.ts';
import { chunk, format, riff } from './sound-samples.ts';

const RANDOM_ID = /(?<=["/])[A-Za-z0-9_-]{22}(?=["/])/g;
type Seen = TableView | PlayerView;
function playersOnly(view: View): Seen {
  assert.ok(view.role !== 'dm');
  return view;
}

/** Random values by the order in which they appear, and no times. */
function createNormal(): (message: object, view?: Seen) => string {
  const names = new Map<string, string>();
  return (message, seen) => {
    const view = structuredClone(seen);
    // They come in the order of their random ids.
    if (view && 'tokens' in view) view.tokens.sort((a, b) => a.row - b.row || a.col - b.col);
    return JSON.stringify({ ...message, view }).replace(/"(now|atMs|ageMs|mayAskAt)":\d+/g, '"$1":0').replace(RANDOM_ID, (id) => {
      const name = names.get(id) ?? `<id ${names.size + 1}>`;
      names.set(id, name);
      return name;
    });
  };
}

interface Watcher {
  client: Client;
  /** Everything since the last call, but for beats and answers to its own commands. */
  news(): Promise<string[]>;
  /** The last view on its own, without `rev`, which counts the steps. */
  look(): string;
}
function watch(client: Client): Watcher {
  const normal = createNormal();
  let read = 0;
  return {
    client,
    async news() {
      await sleep(120); // longer than the server groups changes
      const pong = once(client.ws, 'pong');
      client.ws.ping();
      await pong;
      const fresh = client.messages.slice(read).filter((m) => m.t !== 'beat' && m.t !== 'result');
      read = client.messages.length;
      return fresh.map((m) => normal(m, m.t === 'view' ? playersOnly(m.view) : undefined));
    },
    look() {
      const last = client.messages.findLast((m) => m.t === 'view');
      assert.ok(last?.t === 'view');
      return createNormal()({}, { ...playersOnly(last.view), rev: 0 });
    },
  };
}

/** Views that a step brought to the table, the phone that plays and the phone that waits. */
interface Step { name: string; news: string[][]; looks: string[] }

async function addSound(url: string, dm: DmClient, name: string, group: SoundGroup): Promise<string> {
  const file = riff(format(), chunk('data', Buffer.alloc(8000 * 20, 7)));
  const reply = await fetch(`${url}/api/sounds?${new URLSearchParams({ name, group, tags: '' })}`, {
    method: 'POST', headers: { origin: url, cookie: dm.cookie }, body: new Uint8Array(file),
  });
  assert.equal(reply.status, 200);
  const { soundId } = await reply.json();
  return soundId;
}

async function run(t: TestContext, word: string, busy: boolean): Promise<{ steps: Step[]; raw: string; privateIds: string[] }> {
  const app = await startApp(t);
  const url = `http://127.0.0.1:${app.port}`;
  const dm = await joinAsClient(url, CODE);
  atEnd(t, () => dm.close());
  const tavern = dm.view().open.id;
  await dm.must({ name: 'map.rename', mapId: tavern, text: `${word} tavern` });
  const kira = await dm.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const tom = await dm.addToken({ text: 'Tom', at: { col: 7, row: 5 } });
  const cave = await dm.starterMap('cave', false);
  await dm.must({ name: 'map.rename', mapId: cave, text: `${word} cave` });
  await dm.areas('reveal');
  if (busy) await dm.addToken({ text: `${word} boss`, label: 'Boss', kind: 'monster', at: { col: 0, row: 0 }, shown: false });
  const temple = await dm.starterMap('temple', false);
  await dm.areas('reveal');
  await dm.must({ name: 'token.place', mapId: temple, near: { col: 3, row: 3 } });
  await dm.must({ name: 'map.open', mapId: tavern });
  const letter = await dm.must({ name: 'handout.text', text: `${word} letter`, body: 'Dear all' });
  const [song, rain] = [await addSound(url, dm, `${word} song`, 'music'), await addSound(url, dm, `${word} rain`, 'ambience')];

  const table = new Client(app.port, 'table', { client: 'pi' });
  await table.ready();
  await table.send({ name: 'table.status', status: SCREEN });
  await table.send({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } });
  const [phone, guest] = [await openPhone(app.port), await openPhone(app.port)];
  const helper = new Client(app.port, 'dm', { cookie: dm.cookie });
  await helper.ready();
  await play(helper, phone, 'Kira');
  await until(() => guest.guest.characters.some((c) => c.name === 'Kira' && c.taken), 'Kira is taken');
  helper.ws.close();
  const watchers = [table, phone, guest].map(watch);
  for (const watcher of watchers) await watcher.news();

  const steps: Step[] = [];
  const settle = async (name: string): Promise<void> => {
    const news: string[][] = [];
    for (const watcher of watchers) news.push(await watcher.news());
    steps.push({ name, news, looks: watchers.map((watcher) => watcher.look()) });
  };
  const scene = (text: string, mapId: string, handoutId: string | null = null, sound: SceneSound | null = null): Promise<string> =>
    dm.must({ name: 'scene.add', text: `${word} ${text}`, mapId, handoutId, sound });
  const start = (sceneId: string): Promise<string> => dm.must({ name: 'scene.start', sceneId, leaveFight: null });
  const show = (mapId: string): Promise<string> => dm.must({ name: 'table.show', mapId });
  const mix = { musicId: song, ambienceIds: [rain], musicVolume: 80, ambienceVolume: 20 };

  // ---- Prepared in private
  let [plain, full] = ['', ''];
  if (busy) {
    plain = await scene('visit', temple);
    full = await scene('ambush', cave, letter, mix);
    const other = await scene('dream', tavern, letter, { ...mix, musicVolume: 0 });
    await dm.must({ name: 'scene.move', sceneId: other, beforeId: plain });
    await dm.must({ name: 'scene.edit', sceneId: other, text: `${word} nightmare`, mapId: cave, handoutId: null, sound: null });
    await dm.must({ name: 'scene.delete', sceneId: other });
  }
  await settle('scenes are made');

  // ---- Only the map changes: the same messages, one by one
  let started = '';
  if (busy) started = await start(plain);
  else await show(temple);
  await settle('another map');
  if (busy) await dm.must({ name: 'scene.undo', startId: started });
  else await show(tavern);
  await settle('and back');
  if (busy) await start(plain);
  else await show(temple);
  await settle('the map again');
  if (busy) await start(plain);
  await settle('a second start of the same scene');
  await show(tavern);
  await settle('back by hand');

  // ---- All of it: the end is the same
  if (busy) {
    started = await start(full);
  } else {
    const { size } = dm.view().maps.find((m) => m.id === cave) ?? {};
    assert.ok(size);
    await dm.must({ name: 'map.open', mapId: cave });
    await show(cave);
    const { centre } = dm.view().tableView;
    await dm.must({ name: 'token.place', mapId: cave, near: { col: Math.floor(centre.x), row: Math.floor(centre.y) } });
    await dm.must({ name: 'sound.volume', group: 'music', volume: 80 });
    await dm.must({ name: 'sound.volume', group: 'ambience', volume: 20 });
    for (const soundId of [song, rain]) await dm.must({ name: 'sound.play', soundId, at: serverNow() });
    await dm.must({ name: 'handout.show', handoutId: letter });
  }
  await settle('a whole scene');
  if (busy) {
    await dm.must({ name: 'scene.undo', startId: started });
  } else {
    await dm.must({ name: 'handout.hide', handoutId: letter });
    await dm.must({ name: 'sound.stopAll' });
    await dm.must({ name: 'sound.volume', group: 'music', volume: 50 });
    await dm.must({ name: 'sound.volume', group: 'ambience', volume: 40 });
    for (const tokenId of [kira, tom]) await dm.must({ name: 'token.takeOff', mapId: cave, tokenId });
    await show(tavern);
  }
  await settle('and all of it undone');
  const raw = [table, phone, guest].flatMap((client) => client.raw).join('\n');
  return { steps, raw, privateIds: [kira, tom, tavern, cave, temple, letter, song, rain, plain, full, started].filter(Boolean) };
}

test('players cannot tell a scene from the same change made by hand', { timeout: 60_000 }, async (t) => {
  const quiet = await run(t, 'Zyxomma', false);
  const busy = await run(t, 'Quagswag', true);
  const [ofQuiet, ofBusy] = [quiet, busy].map(({ steps }) => new Map(steps.map((step) => [step.name, step])));
  const at = (steps: Map<string, Step> | undefined, name: string): Step => steps?.get(name) ?? assert.fail(name);
  const counts = (steps: Map<string, Step> | undefined, name: string): number[] => at(steps, name).news.map((news) => news.length);

  assert.deepEqual(quiet.steps.map((s) => s.name), busy.steps.map((s) => s.name));
  for (const { name, looks } of quiet.steps) {
    looks.forEach((look, i) => assert.equal(at(ofBusy, name).looks[i], look, `${name}, ${i}`));
  }
  for (const name of ['scenes are made', 'another map', 'and back', 'the map again', 'a second start of the same scene', 'back by hand']) {
    assert.deepEqual(at(ofBusy, name).news, at(ofQuiet, name).news, name);
  }
  assert.deepEqual(counts(ofBusy, 'scenes are made'), [0, 0, 0]);
  assert.deepEqual(counts(ofBusy, 'another map'), [1, 1, 0]);
  assert.deepEqual(counts(ofBusy, 'a second start of the same scene'), [0, 0, 0]);
  // One step, and nothing for the phone that waits.
  for (const name of ['a whole scene', 'and all of it undone']) assert.deepEqual(counts(ofBusy, name), [1, 1, 0], name);
  assert.match(at(ofBusy, 'a whole scene').looks[0] ?? '', /"music":\{.*Dear all/);
  assert.match(at(ofBusy, 'a whole scene').looks[1] ?? '', /"cover":"handout"/);

  for (const { raw, privateIds } of [quiet, busy]) {
    for (const word of ['Zyxomma', 'Quagswag', 'Boss', 'scene', 'cameAlong', 'started', ...privateIds]) {
      assert.ok(!raw.includes(word), `${word} reached players`);
    }
  }
});
