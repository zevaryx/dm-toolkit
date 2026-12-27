import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFromPlayer, parseToPlayer } from '../../src/web/common/video-messages.ts';
import type { FromPlayer, ToPlayer } from '../../src/web/common/video-messages.ts';

const load: ToPlayer = { t: 'load', videoId: 'dQw4w9WgXcQ', atSec: 12.5, loop: true };
const volume: ToPlayer = { t: 'volume', to: 100, ms: 3000 };
const state: FromPlayer = { t: 'state', state: 'looped', atSec: 0 };

test('messages to the player are read, and extra keys dropped', () => {
  for (const message of [load, volume, { ...volume, to: 0, ms: 0 }]) {
    assert.deepEqual(parseToPlayer({ ...message, extra: 1 }), message);
  }
});

test('messages from the player are read, and extra keys dropped', () => {
  const messages: FromPlayer[] = [
    { t: 'ready' }, { t: 'no-script' }, { t: 'blocked' }, { t: 'error', code: 150 }, state,
    { t: 'state', state: 'playing', atSec: 1 }, { t: 'state', state: 'paused', atSec: 1 },
    { t: 'state', state: 'buffering', atSec: 1 }, { t: 'state', state: 'ended', atSec: 1e9 },
  ];
  for (const message of messages) assert.deepEqual(parseFromPlayer({ ...message, extra: 1 }), message);
});

test('anything else is refused', () => {
  for (const junk of [null, undefined, 1, 'ready', [], {}, { t: 'play' }, { t: '__proto__' }]) {
    assert.equal(parseToPlayer(junk), null);
    assert.equal(parseFromPlayer(junk), null);
  }
  const toPlayer: unknown[] = [
    { ...load, videoId: 'short' }, { ...load, videoId: 'dQw4w9WgXcQ&x' }, { ...load, videoId: 1 },
    { ...load, atSec: -1 }, { ...load, atSec: Infinity }, { ...load, atSec: '1' }, { ...load, loop: 1 },
    { ...volume, to: 101 }, { ...volume, to: -1 }, { ...volume, to: NaN }, { ...volume, ms: -1 },
    state,
  ];
  for (const message of toPlayer) assert.equal(parseToPlayer(message), null, JSON.stringify(message));
  const fromPlayer: unknown[] = [
    { t: 'error' }, { t: 'error', code: 1.5 }, { t: 'error', code: '150' },
    { ...state, state: 'stopped' }, { ...state, atSec: -1 }, { ...state, atSec: NaN }, { ...state, atSec: 1e9 + 1 }, { t: 'state' },
    load,
  ];
  for (const message of fromPlayer) assert.equal(parseFromPlayer(message), null, JSON.stringify(message));
});
