import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refused } from '../../src/server/campaign.ts';
import * as rules from '../../src/server/fight.ts';
import type { Entry, Fight } from '../../src/server/fight.ts';
import type { Turn } from '../../src/shared/protocol.ts';
import { generator } from '../unit/random.ts';

function entry(id: string, rank: 0 | 1 | 2, tab: number, score: number | null): Entry {
  return { id, tokenId: rank === 2 ? null : id, name: rank === 2 ? id : null, score, out: false, rank, tab };
}
const ENTRIES = [
  entry('Tom', 0, 4, null), entry('Goblin 2', 1, 3, 15), entry('Goblin 1', 1, 2, 15), entry('Kira', 0, 1, 15), entry('Lair', 2, 0, 20),
];
const made = (): Fight =>
  ({ id: 'f', mapId: 'm', round: 0, turnId: null, shownId: null, entries: rules.inOrder(ENTRIES) });
const order = (fight: Fight): string => fight.entries.map((e) => e.id).join();
const turn = (fight: Fight): [number, string | null] => [fight.round, fight.turnId];
const seen = (fight: Fight): Turn => ({ round: fight.round, entryId: fight.turnId ?? '' });
const next = (fight: Fight): Fight => rules.next(fight, seen(fight));
const previous = (fight: Fight): Fight => rules.previous(fight, seen(fight));
/** From the made order, started and moved on to this one. */
function at(id: string, fight = rules.start(made())): Fight {
  let now = fight;
  while (now.turnId !== id) now = next(now);
  return now;
}
function refuses(work: () => unknown, code: string): void {
  assert.throws(work, (error) => error instanceof Refused && error.code === code, code);
}

test('the order: score, then players, monsters and lines, then the Tokens tab', () => {
  assert.equal(order(made()), 'Lair,Kira,Goblin 1,Goblin 2,Tom');
  assert.equal(order(rules.setScore(made(), 'Tom', 15)), 'Lair,Kira,Tom,Goblin 1,Goblin 2');
  assert.equal(order(rules.setScore(rules.setScore(made(), 'Goblin 1', 3), 'Goblin 1', 15)), 'Lair,Kira,Goblin 1,Goblin 2,Tom',
    'a number put right again puts the place right too');
});

test('changes by hand stay: only the named one moves', () => {
  const moved = rules.moveBefore(made(), 'Goblin 2', 'Kira');
  assert.equal(order(moved), 'Lair,Goblin 2,Kira,Goblin 1,Tom');
  assert.equal(order(rules.insert(moved, [entry('Wolf', 1, 9, 17)])), 'Lair,Wolf,Goblin 2,Kira,Goblin 1,Tom');
  assert.equal(order(rules.moveBefore(made(), 'Lair', null)), 'Kira,Goblin 1,Goblin 2,Tom,Lair');
  assert.equal(order(rules.moveBefore(made(), 'Lair', 'Goblin 2')), 'Kira,Goblin 1,Lair,Goblin 2,Tom');
  assert.equal(rules.moveBefore(moved, 'Goblin 2', 'Kira'), moved, 'a repeated press does no harm');
  assert.equal(rules.moveBefore(moved, 'Kira', 'Kira'), moved);
  assert.equal(rules.moveBefore(moved, 'Tom', null), moved);
  assert.equal(rules.setScore(moved, 'Goblin 2', 15), moved, 'the same number');
});

test('next and previous', () => {
  const first = rules.start(made());
  assert.deepEqual(turn(first), [1, 'Lair']);
  assert.equal(rules.start(first), first);
  const second = next(first);
  assert.deepEqual(turn(second), [1, 'Kira']);
  refuses(() => rules.next(second, seen(first)), 'stale');
  refuses(() => rules.next(second, { round: 2, entryId: 'Kira' }), 'stale');
  refuses(() => rules.next(made(), { round: 1, entryId: 'Lair' }), 'stale');
  const round2 = next(at('Tom'));
  assert.deepEqual(turn(round2), [2, 'Lair']);
  assert.deepEqual(turn(previous(round2)), [1, 'Tom']);
  refuses(() => previous(first), 'not-allowed');
  refuses(() => previous(at('Kira', rules.setOut(first, 'Lair', true))), 'not-allowed');
});

test('taking out, bringing back and deleting', () => {
  const without = rules.setOut(at('Kira'), 'Kira', true);
  assert.deepEqual(turn(without), [1, 'Goblin 1']);
  const back = rules.setOut(without, 'Kira', false);
  assert.deepEqual([turn(back), order(back)], [[1, 'Goblin 1'], order(made())]);
  assert.equal(rules.setOut(back, 'Kira', false), back);
  assert.deepEqual(turn(rules.setOut(at('Tom'), 'Tom', true)), [2, 'Lair']);
  assert.deepEqual(turn(rules.removeToken(at('Goblin 1'), 'Goblin 1')), [1, 'Goblin 2']);
  assert.deepEqual(turn(rules.removeToken(at('Tom'), 'Tom')), [2, 'Lair']);
  assert.equal(rules.removeToken(back, 'nobody'), back);
});

test('with nobody left there is no turn, and the first one back has it', () => {
  let fight = at('Lair', next(at('Lair', next(rules.start(made())))));
  assert.equal(fight.round, 3);
  for (const { id } of fight.entries) fight = rules.setOut(fight, id, true);
  assert.deepEqual(turn(fight), [3, null]);
  refuses(() => rules.next(fight, { round: 3, entryId: 'Lair' }), 'stale');
  assert.deepEqual(turn(rules.setOut(fight, 'Goblin 1', false)), [3, 'Goblin 1']);
  assert.deepEqual(turn(rules.insert(fight, [entry('Rat', 1, 8, 1), entry('Bat', 1, 9, 2)])), [3, 'Bat']);
  let ready = made();
  for (const { id } of ready.entries) ready = rules.setOut(ready, id, true);
  refuses(() => rules.start(ready), 'not-allowed');
  assert.equal(rules.setOut(ready, 'Kira', false).turnId, null, 'nobody has started it');
});

test('an entry that leaves takes its mark away, and no other does', () => {
  const fight = { ...at('Goblin 1'), shownId: 'Kira' };
  assert.equal(rules.setOut(fight, 'Kira', true).shownId, null);
  assert.equal(rules.removeToken(fight, 'Kira').shownId, null);
  assert.equal(rules.setOut(fight, 'Goblin 1', true).shownId, 'Kira');
});

test('an entry that is gone is stale', () => {
  const fight = made();
  refuses(() => rules.setScore(fight, 'x', 1), 'stale');
  refuses(() => rules.setOut(fight, 'x', true), 'stale');
  refuses(() => rules.moveBefore(fight, 'x', null), 'stale');
  refuses(() => rules.moveBefore(fight, 'Kira', 'x'), 'stale');
});

test('after any steps nobody is lost, only the named one moved, and the turn is never out', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = generator(seed);
    const upTo = (n: number): number => Math.floor(random() * n);
    const score = (): number | null => (upTo(6) === 0 ? null : upTo(12));
    let made = 0;
    const fresh = (): Entry => {
      made += 1;
      const rank = ([0, 1, 2] as const)[upTo(3)] ?? 0;
      return entry(`e${made}`, rank, rank === 2 ? 0 : made, score());
    };
    let fight: Fight = {
      id: 'f', mapId: 'm', round: 0, turnId: null, shownId: null, entries: rules.inOrder(Array.from({ length: 1 + upTo(6) }, fresh)),
    };
    for (let step = 0; step < 80; step += 1) {
      const before = structuredClone(fight);
      const old = fight;
      const ids = fight.entries.map((e) => e.id);
      const some = ids[upTo(ids.length)] ?? 'none';
      let named: string[] = [some];
      let added = 0;
      let removed = 0;
      const what = upTo(9);
      try {
        if (what === 0) fight = rules.start(fight);
        else if (what <= 2) [fight, named] = [next(fight), []];
        else if (what === 3) [fight, named] = [previous(fight), []];
        else if (what === 4) fight = rules.setScore(fight, some, upTo(12));
        else if (what === 5) fight = rules.moveBefore(fight, some, upTo(4) === 0 ? null : ids[upTo(ids.length)] ?? null);
        else if (what === 6) fight = rules.setOut(fight, some, upTo(3) > 0);
        else if (what === 7) {
          const more = Array.from({ length: 1 + upTo(2) }, fresh);
          added = more.length;
          named = more.map((e) => e.id);
          fight = rules.insert(fight, more);
        } else {
          fight = rules.removeToken(fight, some);
          removed = old.entries.length - fight.entries.length;
        }
      } catch (error) {
        assert.ok(error instanceof Refused, String(error));
      }
      const words = `seed ${seed}, step ${step}, ${what}`;
      assert.deepEqual(old, before, `${words}: what it was given stays as it was`);
      const now = fight.entries.map((e) => e.id);
      assert.equal(new Set(now).size, ids.length + added - removed, words);
      assert.deepEqual(now.filter((id) => !named.includes(id)), ids.filter((id) => !named.includes(id)), words);
      const current = fight.entries.find((e) => e.id === fight.turnId);
      const someoneIsIn = fight.entries.some((e) => !e.out);
      if (fight.round === 0) assert.equal(fight.turnId, null, words);
      else assert.equal(current !== undefined && !current.out, someoneIsIn, words);
    }
  }
});
