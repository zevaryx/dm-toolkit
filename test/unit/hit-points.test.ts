import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeHp, isBloodied } from '../../src/shared/hit-points.ts';
import type { Hp, HpAction } from '../../src/shared/protocol.ts';
import { generator } from './random.ts';

const hp = (now: number, max: number, temp: number): Hp => ({ now, max, temp });

test('the vectors', () => {
  const rows: [Hp | null, HpAction, number, boolean, Hp | null, number][] = [
    [hp(12, 12, 5), 'damage', 8, false, hp(9, 12, 0), 5],
    [hp(20, 30, 0), 'damage', 7, true, hp(17, 30, 0), 0],
    [hp(4, 30, 0), 'damage', 9, false, hp(0, 30, 0), 0],
    [hp(25, 30, 2), 'heal', 10, false, hp(30, 30, 2), 0],
    [hp(20, 30, 5), 'temp', 3, false, hp(20, 30, 3), 0],
    [null, 'max', 12, false, hp(12, 12, 0), 0],
    [null, 'damage', 3, false, null, 0],
    [hp(20, 30, 5), 'max', 15, false, hp(15, 15, 5), 0],
    [hp(20, 30, 5), 'max', 40, false, hp(20, 40, 5), 0],
  ];
  for (const [from, what, amount, half, to, fromTemp] of rows) {
    const words = `${JSON.stringify(from)} ${what} ${amount}`;
    assert.deepEqual(changeHp(from, what, amount, half), to && { hp: to, fromTemp }, words);
  }
});

test('the edges', () => {
  assert.deepEqual(changeHp(hp(5, 9, 5), 'damage', 5, false), { hp: hp(5, 9, 0), fromTemp: 5 });
  assert.deepEqual(changeHp(hp(5, 9, 8), 'damage', 5, false), { hp: hp(5, 9, 3), fromTemp: 5 });
  assert.deepEqual(changeHp(hp(5, 9, 0), 'damage', 1, true), { hp: hp(5, 9, 0), fromTemp: 0 }, 'half of 1 is 0');
  assert.deepEqual(changeHp(hp(5, 9, 4), 'temp', 0, false), { hp: hp(5, 9, 0), fromTemp: 0 });
  assert.deepEqual(changeHp(hp(0, 9, 0), 'heal', 2, true), { hp: hp(2, 9, 0), fromTemp: 0 }, 'half is for damage only');
  for (const what of ['heal', 'temp'] as const) assert.equal(changeHp(null, what, 3, false), null, what);
});

test('no change leaves the ranges or alters what it was given', () => {
  const random = generator(4);
  const upTo = (n: number): number => Math.floor(random() * (n + 1));
  const actions = ['damage', 'heal', 'temp', 'max'] as const;
  let now: Hp | null = null;
  for (let i = 0; i < 5000; i += 1) {
    const what = actions[upTo(3)] ?? 'damage';
    const before = now && Object.freeze({ ...now });
    const result = changeHp(before, what, what === 'temp' ? upTo(999) : 1 + upTo(998), upTo(1) === 1);
    if (!result) {
      assert.ok(before === null && what !== 'max');
      continue;
    }
    now = result.hp;
    assert.ok(now.now >= 0 && now.now <= now.max && now.max >= 1 && now.max <= 999, JSON.stringify(now));
    assert.ok(now.temp >= 0 && now.temp <= 999 && result.fromTemp <= (before?.temp ?? 0), JSON.stringify(now));
  }
});

test('bloodied', () => {
  for (const [now, max] of [[15, 30], [15, 31], [0, 8]] as const) assert.ok(isBloodied(hp(now, max, 0)), `${now}/${max}`);
  for (const [now, max] of [[16, 31], [1, 1]] as const) assert.ok(!isBloodied(hp(now, max, 0)), `${now}/${max}`);
  assert.ok(!isBloodied(null));
  assert.ok(isBloodied(hp(5, 10, 50)), 'temporary points do not count');
});
