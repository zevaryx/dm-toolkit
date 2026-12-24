import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarise } from '../../src/shared/loadtest.ts';
import type { TestSample } from '../../src/shared/protocol.ts';

const at = '2026-01-01T00:00:00.000Z';
const run = (change: (second: number) => Partial<TestSample> = () => ({})): TestSample[] =>
  Array.from({ length: 120 }, (_, second) => ({
    second, frames: 30, videoStalls: 0, soundOk: true, ...change(second),
  }));

test('passes at exactly the limits', () => {
  assert.deepEqual(summarise(run(), true, true, at), {
    verdict: 'pass', reasons: [], withVideo: true,
    averageFps: 30, lowestFps: 30, videoStalls: 0, finishedAt: at,
  });
  const dip = run((s) => ({ frames: s === 50 ? 24 : s === 51 ? 36 : 30 }));
  assert.equal(summarise(dip, true, true, at).verdict, 'pass');
});

test('the first 10 seconds are ignored', () => {
  const rough = run((s) => (s < 10 ? { frames: 0, soundOk: false, videoStalls: 9 } : {}));
  assert.equal(summarise(rough, true, true, at).verdict, 'pass');
});

test('slow picture, stalls and stutter fail', () => {
  assert.deepEqual(summarise(run(() => ({ frames: 29 })), true, true, at).reasons, ['slow-picture']);
  const low = summarise(run((s) => ({ frames: s === 10 ? 23 : 60 })), true, true, at);
  assert.deepEqual([low.verdict, low.reasons, low.lowestFps], ['fail', ['slow-picture'], 23]);
  const all = summarise(run((s) => ({ frames: 20, videoStalls: s < 60 ? 1 : 3 })), false, true, at);
  assert.deepEqual(all.reasons, ['slow-picture', 'video-stalls', 'stutter-reported']);
  assert.equal(all.videoStalls, 3);
});

test('a missing second counts as zero', () => {
  const result = summarise(run().filter((s) => s.second !== 119), true, true, at);
  assert.equal(result.lowestFps, 0);
  assert.equal(result.averageFps, (30 * 109) / 110);
  assert.equal(result.verdict, 'fail');
  assert.equal(summarise([], true, false, at).averageFps, 0);
});

test('lost sound means not finished', () => {
  const result = summarise(run((s) => ({ soundOk: s !== 70 })), false, true, at);
  assert.deepEqual([result.verdict, result.reasons], ['not-finished', ['no-sound']]);
});

test('stalls do not count without a video', () => {
  const result = summarise(run(() => ({ videoStalls: 2 })), true, false, at);
  assert.deepEqual([result.verdict, result.videoStalls], ['pass', 0]);
});
