import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEngine, gainOf, loopPoints } from '../../src/web/common/audio-engine.ts';
import type { Engine } from '../../src/web/common/audio-engine.ts';
import type { OutEffect, OutItem, SoundOut } from '../../src/shared/protocol.ts';
import { fakeAudio, settle } from './fake-audio.ts';

const FULL = { music: 100, ambience: 100, effect: 100 };
const item = (id: string, more: Partial<OutItem> = {}): OutItem => ({
  playId: id, url: `/sound/${id}`, volume: 100, loop: true, durationMs: 30_000, atMs: 0, ...more,
});
const long = (id: string, more: Partial<OutItem> = {}): OutItem => item(id, { durationMs: 120_000, ...more });
const effect = (id: string, more: Partial<OutEffect> = {}): OutEffect => ({
  playId: id, url: `/sound/${id}`, volume: 100, ageMs: 0, ...more,
});
const state = (more: Partial<SoundOut> = {}): SoundOut => ({
  volumes: FULL, music: null, ambience: [], effects: [], video: null, warm: [], ...more,
});

type Fake = ReturnType<typeof fakeAudio>;
interface Rig { fake: Fake; engine: Engine; update(more?: Partial<SoundOut>, lateMs?: number, video?: boolean): Promise<void> }

async function setUp({ unlocked = true } = {}): Promise<Rig> {
  const fake = fakeAudio();
  const engine = createEngine(fake.env, () => undefined);
  if (unlocked) assert.equal(await engine.unlock(), true);
  return {
    fake, engine,
    update(more = {}, lateMs = 0, video = false) {
      engine.update(state(more), lateMs, video);
      return settle();
    },
  };
}
const asked = (fake: Fake) => fake.requests.map((r) => r.url.replace('/sound/', ''));

test('loudness follows the square of the volumes', async () => {
  assert.equal(gainOf(50), 0.25);
  const { fake, update } = await setUp();
  await update({ volumes: { ...FULL, effect: 60 }, effects: [effect('e', { volume: 80 })] });
  assert.deepEqual(fake.heard('/sound/e'), [0.2304]);
});

test('loop points skip up to 60 ms of silence at each end', () => {
  const sound = (from: number, to: number): Float32Array =>
    Float32Array.from({ length: 1000 }, (_, i) => (i >= from && i <= to ? -0.5 : 0.0005));
  assert.deepEqual(loopPoints([sound(30, 959)], 1000), { start: 0.03, end: 0.96 });
  assert.deepEqual(loopPoints([sound(100, 999)], 1000), { start: 0.06, end: 1 });
  assert.deepEqual(loopPoints([sound(30, 959), sound(10, 500)], 1000), { start: 0.01, end: 0.96 });
  assert.deepEqual(loopPoints([new Float32Array(100)], 1000), { start: 0, end: 0.1 }, 'only silence');
  assert.deepEqual(loopPoints([], 1000), { start: 0, end: 0 });
});

test('nothing is made or fetched before the tap, and then what is wanted starts where it should be', async () => {
  const { fake, engine, update } = await setUp({ unlocked: false });
  await update({ music: item('m', { atMs: 5000, loop: false }), effects: [effect('e')], warm: ['/sound/w'] });
  assert.equal(engine.ready(), false);
  assert.equal(engine.audio(), null);
  assert.deepEqual([fake.contexts.length, fake.elements.length, fake.requests.length], [0, 0, 0]);
  assert.deepEqual(engine.items(), [{ playId: 'm', state: 'blocked', why: null }]);
  await fake.tick(4000);
  assert.equal(await engine.unlock(), true);
  await settle();
  assert.deepEqual(engine.items(), [{ playId: 'm', state: 'playing', why: null }]);
  assert.equal(fake.context().sources[0]?.offset, 9);
  assert.deepEqual(fake.heard('/sound/e'), [], 'an old effect stays silent');
  assert.deepEqual(asked(fake), ['m', 'w']);
});

test('unlock answers within 500 ms when the browser refuses, and works at the next tap', async () => {
  const { fake, engine } = await setUp({ unlocked: false });
  const context = fake.env.context.bind(fake.env);
  fake.env.context = () => {
    const made = context();
    fake.context().allowed = false;
    return made;
  };
  const answer = engine.unlock();
  await fake.tick(500);
  assert.equal(await answer, false);
  fake.context().allowed = true;
  assert.equal(await engine.unlock(), true);
  assert.equal(fake.contexts.length, 1);
  assert.equal(fake.elements.length, 10);
});

test('fades run on the audio clock, without timers', async () => {
  const { fake, update } = await setUp();
  await update({ music: item('m'), ambience: [item('a')] });
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[0], [0]]);
  fake.hang(500);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[0.1667], [0.5]]);
  fake.hang(2500);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[1], [1]]);
  await update({ music: item('m'), ambience: [item('a')], volumes: { ...FULL, music: 50 } });
  fake.hang(100);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[0.625], [1]]);
  fake.hang(100);
  assert.deepEqual(fake.heard('/sound/m'), [0.25]);
  await update({ volumes: { ...FULL, music: 50 } });
  fake.hang(500);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[0.125], [0.5]]);
  fake.hang(500);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[], []]);
});

test('a sound stopped while it fades in goes down from where it is', async () => {
  const { fake, update } = await setUp();
  await update({ music: item('m') });
  fake.hang(1500);
  await update();
  assert.deepEqual(fake.heard('/sound/m'), [0.5]);
  fake.hang(500);
  assert.deepEqual(fake.heard('/sound/m'), [0.25]);
});

test('the same state again changes nothing; own volume and loop change at once', async () => {
  const { fake, update } = await setUp();
  await update({ music: item('m', { atMs: 1000 }) });
  await update({ music: item('m', { atMs: 9000 }) });
  assert.equal(fake.context().sources.length, 1);
  fake.hang(3000);
  await update({ music: item('m', { volume: 50 }) });
  fake.hang(200);
  assert.deepEqual(fake.heard('/sound/m'), [0.25]);
  await update({ music: item('m', { volume: 50, loop: false }) });
  assert.equal(fake.context().sources[0]?.loop, false);
});

test('a loop starts inside its loop points, also from a place beyond them', async () => {
  const { fake, update } = await setUp();
  await update({ music: item('m', { durationMs: 1000, atMs: 3400 }) });
  const [source] = fake.context().sources;
  assert.deepEqual([source?.loopStart, source?.loopEnd, source?.offset], [0, 1, 0.4]);
});

test('old music plays on until the new one has loaded, then they cross over 3 s', async () => {
  const { fake, engine, update } = await setUp();
  await update({ music: item('old') });
  fake.hang(3000);
  fake.o.answerAtOnce = false;
  await update({ music: item('new') });
  await fake.tick(2000);
  assert.deepEqual(fake.heard('/sound/old'), [1]);
  assert.deepEqual(engine.items(), [{ playId: 'new', state: 'starting', why: null }]);
  await fake.requests.at(-1)?.answer();
  fake.hang(1500);
  assert.deepEqual([fake.heard('/sound/old'), fake.heard('/sound/new')], [[0.5], [0.5]]);
  fake.hang(1500);
  assert.deepEqual([fake.heard('/sound/old'), fake.heard('/sound/new')], [[], [1]]);
});

test('old music waits no longer than 10 s, and a third piece replaces one that never started', async () => {
  const { fake, update } = await setUp();
  await update({ music: item('old') });
  fake.hang(3000);
  fake.o.answerAtOnce = false;
  await update({ music: item('second') });
  await fake.tick(1000);
  await update({ music: item('third') });
  assert.equal(fake.requests.find((r) => r.url.endsWith('second'))?.aborted, true);
  await fake.tick(8900);
  assert.deepEqual(fake.heard('/sound/old'), [1]);
  await fake.tick(3200);
  assert.deepEqual(fake.heard('/sound/old'), []);
});

test('music gives way to a video over 3 s, and to silence over 1 s', async () => {
  for (const [video, left] of [[true, 0.6667], [false, 0]] as const) {
    const { fake, update } = await setUp();
    await update({ music: item('m') });
    fake.hang(3000);
    await update({}, 0, video);
    fake.hang(999.9);
    assert.ok(Math.abs((fake.heard('/sound/m')[0] ?? 0) - left) < 0.001);
  }
});

test('two downloads at once, music first, and effects do not wait', async () => {
  const { fake, update } = await setUp();
  fake.o.answerAtOnce = false;
  await update({ ambience: [item('a'), item('b'), item('c')] });
  assert.deepEqual(asked(fake), ['a', 'b']);
  await update({ ambience: [item('a'), item('b'), item('c')], music: item('m'), effects: [effect('e')] });
  assert.deepEqual(asked(fake), ['a', 'b', 'e']);
  await fake.requests[0]?.answer();
  assert.deepEqual(asked(fake), ['a', 'b', 'e', 'm']);
  await update({ ambience: [item('c')], music: item('m') });
  assert.equal(fake.requests[1]?.aborted, true);
  assert.deepEqual(asked(fake), ['a', 'b', 'e', 'm', 'c']);
});

test('a failed download is tried three times more, and once the server is back', async () => {
  const { fake, engine, update } = await setUp();
  fake.o.answerAtOnce = false;
  await update({ music: item('m') });
  for (let i = 0; i < 4; i += 1) {
    assert.equal(fake.requests.length, i + 1);
    assert.equal(engine.items()[0]?.state, 'starting');
    await fake.requests[i]?.refuse(i % 2 ? new TypeError('Failed to fetch') : fake.refused(503));
    await fake.tick(3000);
  }
  assert.equal(fake.requests.length, 4);
  assert.deepEqual(engine.items(), [{ playId: 'm', state: 'failed', why: null }]);
  engine.lost(0);
  engine.lost(null);
  await update({ music: item('m') });
  await fake.requests[4]?.answer();
  assert.equal(engine.items()[0]?.state, 'playing');
});

test('the server comes back while a retry is under way: one copy plays, and a stop ends it', async () => {
  for (const sound of [item('a'), long('a')]) {
    const { fake, engine, update } = await setUp();
    fake.o.answerAtOnce = false;
    await update({ ambience: [sound] });
    await fake.requests[0]?.refuse(fake.refused(503));
    await fake.tick(3000);
    assert.equal(fake.requests.length, 2, 'the retry is open');
    engine.lost(0);
    engine.lost(null);
    await update({ ambience: [sound] });
    for (const request of fake.requests) await request.answer();
    assert.equal(fake.heard('/sound/a').length, 1);
    await fake.tick(2000);
    await update();
    await fake.tick(3000);
    assert.deepEqual(fake.heard('/sound/a'), []);
  }
});

test('the server comes back while a sound waits for its retry or its turn: it is fetched once', async () => {
  const { fake, engine, update } = await setUp();
  fake.o.answerAtOnce = false;
  const all = { ambience: [item('a'), item('b'), item('c')] };
  await update(all);
  await fake.requests[0]?.refuse(fake.refused(503)); // c takes its place
  await fake.tick(3000); // a waits for its turn
  engine.lost(0);
  engine.lost(null);
  await update(all);
  for (let i = 1; i < fake.requests.length; i += 1) await fake.requests[i]?.answer();
  await fake.tick(3000);
  assert.deepEqual(asked(fake), ['a', 'b', 'c', 'a']);
  for (const id of ['a', 'b', 'c']) assert.equal(fake.heard(`/sound/${id}`).length, 1, id);
});

test('a missing file and one that cannot be decoded fail at once', async () => {
  const { fake, engine, update } = await setUp();
  fake.o.answerAtOnce = false;
  fake.o.undecodable.add('/sound/bad');
  await update({ music: item('gone'), ambience: [item('bad')] });
  await fake.requests[0]?.refuse(fake.refused(404));
  await fake.requests[1]?.answer();
  assert.deepEqual(engine.items(), [
    { playId: 'gone', state: 'failed', why: 'missing' }, { playId: 'bad', state: 'failed', why: 'cannot-play' },
  ]);
  await fake.tick(10_000);
  assert.equal(fake.requests.length, 2);
});

test('an effect plays once, only within 2 s of its tap, and not if stopped meanwhile', async () => {
  const cases = [[0, 0, true], [1200, 800, true], [1200, 801, false], [2001, 0, false], [0, 2500, false]] as const;
  for (const [ageMs, lateMs, plays] of cases) {
    const { fake, update } = await setUp();
    await update({ effects: [effect('e', { ageMs })] }, lateMs);
    await update({ effects: [effect('e', { ageMs })] });
    assert.equal(fake.context().sources.length, plays ? 1 : 0, `${ageMs} + ${lateMs}`);
  }
  for (const [wait, stop, plays] of [[1500, false, true], [1501, false, false], [100, true, false]] as const) {
    const { fake, update } = await setUp();
    fake.o.answerAtOnce = false;
    await update({ effects: [effect('e', { ageMs: 400 })] }, 100);
    await fake.tick(wait);
    if (stop) await update();
    await fake.requests[0]?.answer();
    assert.equal(fake.context().sources.length, plays ? 1 : 0, `${wait} ms, stopped: ${stop}`);
  }
});

test('the same effect plays on top of itself from memory, and stopping fades every one', async () => {
  const { fake, update } = await setUp();
  const twice = [effect('e'), effect('f', { url: '/sound/e' })];
  await update({ effects: twice.slice(0, 1) });
  await update({ effects: twice });
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(fake.heard('/sound/e'), [1, 1]);
  await update();
  fake.hang(500);
  assert.deepEqual(fake.heard('/sound/e'), [0.5, 0.5]);
});

test('decoded effects are kept up to 64 MB, the least recently used goes first', async () => {
  const { fake, update } = await setUp();
  fake.o.bufferLength = (24 * 1024 * 1024) / 8; // 24 MB each, so two fit
  let id = 0;
  const play = (name: string) => update({ effects: [effect(`p${id++}`, { url: `/sound/${name}` })] });
  for (const name of ['a', 'b', 'a', 'c', 'a', 'b']) await play(name);
  assert.deepEqual(asked(fake), ['a', 'b', 'c', 'b']);
});

test('quick effects are loaded ahead one by one, as far as they fit, and failures are not repeated', async () => {
  const { fake, engine, update } = await setUp();
  fake.o.answerAtOnce = false;
  fake.o.bufferLength = (24 * 1024 * 1024) / 8;
  const warm = ['a', 'b', 'c', 'd'].map((n) => `/sound/${n}`);
  await update({ warm });
  assert.deepEqual(asked(fake), ['a']);
  await fake.requests[0]?.answer();
  await fake.requests[1]?.refuse(new TypeError('Failed to fetch'));
  await fake.requests[2]?.answer();
  await fake.requests[3]?.answer();
  await update({ warm });
  assert.deepEqual(asked(fake), ['a', 'b', 'c', 'd']);
  await update({ warm, effects: [effect('x', { url: '/sound/a' })] });
  assert.deepEqual(fake.heard('/sound/a'), [1], 'from memory');
  engine.lost(0);
  await update({ warm });
  assert.deepEqual(asked(fake).slice(4), ['b']);
});

test('long music plays from an element, which goes back to the pool', async () => {
  const { fake, engine, update } = await setUp();
  await update({ music: long('m', { atMs: 125_000 }) });
  const [element] = fake.playing('/sound/m');
  assert.ok(element);
  assert.deepEqual([element.loop, element.currentTime], [true, 5]);
  assert.equal(engine.items()[0]?.state, 'playing');
  fake.hang(3000);
  assert.deepEqual(fake.heard('/sound/m'), [1]);
  await update();
  await fake.tick(1200);
  assert.deepEqual(fake.playing('/sound/m'), []);
  assert.deepEqual([...fake.urls.values()], ['silence'], 'the file is let go');
  assert.equal(fake.timers(), 0);
});

test('long ambience overlaps its end with its start', async () => {
  const { fake, update } = await setUp();
  await update({ ambience: [long('a')] });
  fake.hang(1000);
  const [first] = fake.playing('/sound/a');
  assert.ok(first && !first.loop);
  first.currentTime = 117.9;
  first.ontimeupdate?.();
  assert.equal(fake.playing('/sound/a').length, 1);
  first.currentTime = 118;
  first.ontimeupdate?.();
  await settle();
  assert.equal(fake.playing('/sound/a').length, 2);
  fake.hang(1000);
  assert.deepEqual(fake.heard('/sound/a'), [0.5, 0.5]);
  await fake.tick(1200);
  assert.deepEqual(fake.heard('/sound/a'), [1]);
  assert.notEqual(fake.playing('/sound/a')[0], first);
});

test('ten elements are enough: a leaving sound gives its own up, and a loop without a second one starts again', async () => {
  const { fake, engine, update } = await setUp();
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  await update({ ambience: names.map((n) => long(n)) });
  for (let i = 0; i < 6; i += 1) await update({ ambience: names.map((n) => long(n)), music: long(`m${i}`) });
  assert.equal(fake.elements.length, 10);
  assert.ok(engine.items().every((i) => i.state === 'playing'));
  assert.equal(fake.playing('/sound/m5').length, 1);
  assert.equal(fake.playing('/sound/a').length, 1);
  const [a] = fake.playing('/sound/a');
  assert.ok(a);
  a.currentTime = 119;
  a.ontimeupdate?.();
  assert.equal(fake.playing('/sound/a').length, 1);
  a.paused = a.ended = true;
  a.onended?.();
  assert.deepEqual([a.currentTime, a.paused], [0, false]);
});

test('an element that may not play asks for one more tap, then counts as failed', async () => {
  const { fake, engine, update } = await setUp();
  fake.o.refusePlay = 'NotAllowedError';
  await update({ music: long('m') });
  assert.equal(engine.items()[0]?.state, 'blocked');
  assert.equal(engine.ready(), false);
  await update({ music: long('m') });
  assert.equal(fake.requests.length, 1, 'not tried again without a tap');
  await engine.unlock();
  await settle();
  assert.deepEqual(engine.items(), [{ playId: 'm', state: 'failed', why: 'cannot-play' }]);
  assert.equal(engine.ready(), true);
});

test('losing the server: plays on for 60 s, then fades by the audio clock alone', async () => {
  const { fake, engine, update } = await setUp();
  const music = item('m');
  await update({ music });
  fake.hang(3000);
  engine.lost(5000);
  fake.hang(55_000);
  assert.deepEqual(fake.heard('/sound/m'), [1]);
  fake.hang(1500);
  assert.deepEqual(fake.heard('/sound/m'), [0.5]);
  fake.hang(1500);
  assert.deepEqual(fake.heard('/sound/m'), [0]);
  engine.lost(null);
  await update({ music });
  assert.equal(fake.context().sources.length, 1, 'not started again');
  fake.hang(1500);
  assert.deepEqual(fake.heard('/sound/m'), [0.5]);
  fake.hang(1500);
  assert.deepEqual(fake.heard('/sound/m'), [1]);
});

test('a short loss changes nothing, and what was stopped during a long one is not heard again', async () => {
  const { fake, engine, update } = await setUp();
  const both = { music: item('m'), ambience: [item('a')] };
  await update(both);
  fake.hang(3000);
  engine.lost(5000);
  fake.hang(10_000);
  engine.lost(null);
  await update(both);
  fake.hang(70_000);
  assert.deepEqual([fake.heard('/sound/m'), fake.heard('/sound/a')], [[1], [1]]);
  engine.lost(0);
  fake.hang(70_000);
  engine.lost(null);
  await update({ ambience: both.ambience });
  fake.hang(50);
  assert.deepEqual(fake.heard('/sound/m'), []);
  fake.hang(2950);
  assert.deepEqual(fake.heard('/sound/a'), [1]);
});

test('null is silence, and a context that stops running counts as blocked', async () => {
  const { fake, engine, update } = await setUp();
  await update({ music: item('m') });
  fake.context().setState('interrupted');
  assert.deepEqual([engine.ready(), engine.items()[0]?.state], [false, 'blocked']);
  fake.context().setState('running');
  assert.deepEqual([engine.ready(), engine.items()[0]?.state], [true, 'playing']);
  engine.update(null, 0, false);
  fake.hang(1000);
  assert.deepEqual(fake.heard('/sound/m'), []);
  assert.deepEqual(engine.items(), []);
});
