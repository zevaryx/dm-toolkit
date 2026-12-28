/** The fight in the session: its commands, and the turn that players see (docs/design/phase-4.md, section 7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import type { DmFight, FightEntry, FightGroup } from '../../src/shared/protocol.ts';
import { campaignRig, DM2, fails, ok, TABLE } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { TABLE_HASH } from './helpers.ts';

const group = (tokenIds: string[], score: number | null, modifier: number | null = null): FightGroup =>
  ({ tokenIds, score, modifier });

interface FightRig extends CampaignRig {
  ids: { kira: string; tom: string; rat: string; spy: string };
  fight(): DmFight; entry(name: string): FightEntry;
  /** The name of the one with the turn. */
  now(): string | null;
  next(): Promise<void>; previous(): Promise<void>;
  /** The label at the mark, the name in the words, or null. */
  mark(): string | null;
  show(name: string, shown: boolean): Promise<string>;
}

/** Kira and Tom in the light, Rat shown, Spy hidden from players. Order: Spy 20, Kira 15, Lair 12, Rat 10, Tom 5. */
async function fightRig(t: TestContext, { make = true } = {}): Promise<FightRig> {
  const r = await campaignRig(t);
  const kira = await r.add({ name: 'Kira', near: { col: 2, row: 2 } });
  const tom = await r.add({ name: 'Tom', near: { col: 4, row: 2 } });
  const rat = await r.add({ kind: 'monster', name: 'big rat', label: 'Rat', near: { col: 6, row: 2 } });
  const spy = await r.add({ kind: 'monster', name: 'spy', near: { col: 8, row: 2 } });
  await ok(r.dm({ name: 'token.shown', tokenId: rat.id, shown: true }));
  const ids = { kira: kira.id, tom: tom.id, rat: rat.id, spy: spy.id };
  const f: FightRig = {
    ...r, ids,
    fight: () => r.view().fight ?? assert.fail('there is no fight'),
    entry: (name) => f.fight().entries.find((e) => e.name === name) ?? assert.fail(name),
    now: () => f.fight().entries.find((e) => e.id === f.fight().turnId)?.name ?? null,
    async next() {
      const { round, turnId } = f.fight();
      await ok(r.dm({ name: 'fight.next', seen: { round, entryId: turnId ?? '' } }));
    },
    async previous() {
      const { round, turnId } = f.fight();
      await ok(r.dm({ name: 'fight.previous', seen: { round, entryId: turnId ?? '' } }));
    },
    mark() {
      const { turn, tokens } = r.tableView();
      if (!turn) return null;
      if ('name' in turn) return `name ${turn.name}`;
      return tokens.find((token) => token.id === turn.tokenId)?.label ?? assert.fail('the mark is on a token that is not there');
    },
    show: (name, shown) => ok(r.dm({ name: 'token.shown', tokenId: f.entry(name).token?.id ?? '', shown })),
  };
  if (make) {
    await ok(r.dm({
      name: 'fight.make', mapId: r.mapId(), lines: [{ text: 'Lair', score: 12 }],
      groups: [group([kira.id], 15), group([tom.id], 5), group([rat.id], 10), group([spy.id], 20)],
    }));
  }
  return f;
}
const start = (r: FightRig): Promise<string> => ok(r.dm({ name: 'fight.start', fightId: r.fight().id }));

// ---- Commands

test('one roll for each group, players without a number, and the modifier is remembered', async (t) => {
  const r = await fightRig(t, { make: false });
  const [a, b] = [await r.add({ kind: 'monster', name: 'Goblin 1' }), await r.add({ kind: 'monster', name: 'Goblin 2' })];
  r.dice.push(1, 13);
  await ok(r.dm({
    name: 'fight.make', mapId: r.mapId(), lines: [{ text: 'Lair', score: 20 }],
    groups: [group([a.id, b.id], null, -4), group([r.ids.kira], null, 2), group([r.ids.rat], null)],
  }));
  assert.deepEqual(r.fight().entries.map((e) => [e.name, e.score]),
    [['Lair', 20], ['big rat', 13], ['Goblin 1', -3], ['Goblin 2', -3], ['Kira', null]]);
  assert.deepEqual([r.token(a.id).modifier, r.token(b.id).modifier, r.token(r.ids.rat).modifier], [-4, -4, 0]);
  await ok(r.dm({ name: 'fight.end', fightId: r.fight().id }));
  r.dice.push(5);
  await ok(r.dm({ name: 'fight.make', mapId: r.mapId(), groups: [group([a.id], null)], lines: [] }));
  assert.equal(r.fight().entries[0]?.score, 1, 'the modifier of before');
  r.dice.push(9);
  await ok(r.dm({ name: 'fight.add', fightId: r.fight().id, groups: [group([b.id], null, 3)], lines: [] }));
  assert.deepEqual(r.fight().entries.map((e) => e.score), [12, 1]);
});

test('what cannot be made or added', async (t) => {
  const r = await fightRig(t, { make: false });
  const mapId = r.mapId();
  await fails(r.dm({ name: 'fight.make', mapId, groups: [], lines: [] }), 'not-allowed');
  await fails(r.dm({ name: 'fight.make', mapId, groups: [group([r.ids.kira, 'none'], 5, 9)], lines: [] }), 'unknown-token');
  assert.equal(r.token(r.ids.kira).modifier, 0, 'nothing is half done');
  const lines = Array.from({ length: 200 }, (_, i) => ({ text: `L${i}`, score: 1 }));
  await fails(r.dm({ name: 'fight.make', mapId, groups: [group([r.ids.kira], 5)], lines }), 'limit');
  for (const name of ['fight.next', 'fight.previous'] as const) {
    await fails(r.dm({ name, seen: { round: 1, entryId: 'none' } }), 'no-fight');
  }
  await fails(r.dm({ name: 'fight.start', fightId: 'none' }), 'no-fight');
  await ok(r.dm({ name: 'fight.end', fightId: 'none' }));

  await ok(r.dm({ name: 'fight.make', mapId, groups: [], lines }));
  assert.equal(r.fight().entries.length, 200);
  await fails(r.dm({ name: 'fight.add', fightId: r.fight().id, groups: [], lines: [{ text: 'x', score: 1 }] }), 'limit');
  await fails(r.dm({ name: 'fight.make', mapId, groups: [group([r.ids.kira], 5)], lines: [] }), 'stale');
  await fails(r.dm({ name: 'fight.end', fightId: 'none' }), 'stale');
  await fails(r.dm({ name: 'fight.start', fightId: 'none' }), 'stale');
  await ok(r.dm({ name: 'fight.end', fightId: r.fight().id }));
  assert.equal(r.view().fight, null);

  await ok(r.dm({ name: 'fight.make', mapId, groups: [group([r.ids.kira], 5)], lines: [] }));
  const fightId = r.fight().id;
  await fails(r.dm({ name: 'fight.add', fightId, groups: [group([r.ids.kira], 5)], lines: [] }), 'stale');
  await fails(r.dm({ name: 'fight.add', fightId, groups: [group(['none'], 5)], lines: [] }), 'unknown-token');
  await fails(r.dm({ name: 'fight.add', fightId: 'none', groups: [group([r.ids.tom], 5)], lines: [] }), 'stale');
  await fails(r.dm({ name: 'fight.add', fightId, groups: [], lines: [] }), 'not-allowed');
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await fails(r.dm({ name: 'fight.add', fightId, groups: [group([r.ids.tom], 5)], lines: [] }), 'stale');
  await fails(r.dm({ name: 'fight.make', mapId, groups: [group([r.ids.kira], 5)], lines: [] }), 'stale');
  await ok(r.dm({ name: 'fight.start', fightId }));
  await ok(r.dm({ name: 'fight.score', entryId: r.entry('Kira').id, score: 7 }));
});

test('two devices press Next at once: one step', async (t) => {
  const r = await fightRig(t);
  await start(r);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const seen = { round: 1, entryId: r.fight().turnId ?? '' };
  const results = await Promise.all([r.dm({ name: 'fight.next', seen }), r.dm2({ name: 'fight.next', seen })]);
  assert.deepEqual(results, [{ ok: true }, { ok: false, error: 'stale' }]);
  assert.equal(r.now(), 'Kira');
});

test('Next or Previous on another device within a second of the last step is stale; the same device goes on', async (t) => {
  const r = await fightRig(t);
  await start(r);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const seen = (): { round: number; entryId: string } => ({ round: r.fight().round, entryId: r.fight().turnId ?? '' });
  for (const [step, name] of [['next', 'Kira'], ['next', 'Lair'], ['previous', 'Kira']] as const) {
    await ok(r.dm({ name: `fight.${step}`, seen: seen() }));
    assert.equal(r.now(), name);
    for (const other of ['fight.next', 'fight.previous'] as const) await fails(r.dm2({ name: other, seen: seen() }), 'stale');
    assert.equal(r.now(), name);
  }
  // A press that was refused does not make the wait longer, nor hold up the first device.
  await sleep(1050);
  await ok(r.dm2({ name: 'fight.next', seen: seen() }));
  await fails(r.dm({ name: 'fight.next', seen: seen() }), 'stale');
  await ok(r.dm2({ name: 'fight.next', seen: seen() }));
  assert.equal(r.now(), 'big rat');
  await ok(r.dm({ name: 'fight.end', fightId: r.fight().id }));
  await fails(r.dm({ name: 'fight.next', seen: { round: 1, entryId: 'none' } }), 'no-fight');
});

test('a line is added whichever map is open; tokens need the map of the fight', async (t) => {
  const r = await fightRig(t);
  const fightId = r.fight().id;
  const extra = await r.add({ kind: 'monster', name: 'Bat' });
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.dm({ name: 'fight.add', fightId, groups: [], lines: [{ text: 'Flood', score: 1 }] }));
  assert.equal(r.fight().entries.at(-1)?.name, 'Flood');
  await fails(r.dm({ name: 'fight.add', fightId, groups: [group([extra.id], 3)], lines: [{ text: 'Fire', score: 1 }] }), 'stale');
  await fails(r.dm({ name: 'fight.add', fightId: 'none', groups: [], lines: [{ text: 'Fire', score: 1 }] }), 'stale');
});

test('the order, deleted tokens and maps', async (t) => {
  const r = await fightRig(t);
  const names = (): string[] => r.fight().entries.map((e) => e.name);
  assert.deepEqual(names(), ['spy', 'Kira', 'Lair', 'big rat', 'Tom']);
  await ok(r.dm({ name: 'fight.move', entryId: r.entry('Tom').id, beforeId: r.entry('spy').id }));
  await ok(r.dm({ name: 'fight.score', entryId: r.entry('Lair').id, score: 1 }));
  assert.deepEqual(names(), ['Tom', 'spy', 'Kira', 'big rat', 'Lair']);
  await start(r);
  await ok(r.dm({ name: 'token.delete', tokenId: r.ids.tom }));
  assert.deepEqual([names(), r.now()], [['spy', 'Kira', 'big rat', 'Lair'], 'spy']);
  await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: r.ids.kira }));
  assert.equal(r.entry('Kira').token?.unseen, 'off-map');

  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  const home = r.mapId();
  await ok(r.dm({ name: 'table.show', mapId: cave }));
  assert.equal(r.entry('big rat').token?.unseen, 'other-map');
  assert.equal(r.entry('spy').token?.unseen, 'not-shown');
  await ok(r.dm({ name: 'map.delete', mapId: home }));
  assert.equal(r.view().fight, null);
  assert.equal(r.view().maps.length, 1);
});

// ---- What players see

test('hidden turns, lines and the order itself are never heard of; visible turns move the mark', async (t) => {
  const r = await fightRig(t);
  assert.equal(r.mark(), null, 'the order says nothing');
  await r.quiet(() => start(r)); // the spy is first
  await r.next();
  assert.deepEqual([r.now(), r.mark()], ['Kira', 'Kira']);
  await r.quiet(async () => {
    await r.next(); // the lair
    await r.previous();
    await r.previous(); // the spy
    await r.next();
    await r.next();
  });
  assert.deepEqual([r.now(), r.mark()], ['Lair', 'Kira']);
  assert.equal(r.fight().shownId, r.entry('Kira').id);
  await r.next();
  assert.equal(r.mark(), 'Rat');
});

test('revealing moves the mark at once; hiding takes it, and it comes back with a new id', async (t) => {
  const r = await fightRig(t);
  await start(r);
  await r.show('spy', true);
  const { turn, tokens } = r.tableView();
  assert.ok(turn && 'tokenId' in turn && tokens.some((x) => x.id === turn.tokenId), 'token and mark in one view');
  await r.show('spy', false);
  assert.equal(r.mark(), null);
  assert.equal(r.fight().shownId, null, 'the table shows no turn');
  await r.next();
  await r.next();
  await r.next();
  assert.equal(r.mark(), 'Rat');
  const before = r.tableView().turn;
  await r.next(); // Tom
  await r.next(); // the spy, hidden
  await r.show('Tom', false);
  assert.equal(r.mark(), null);
  await r.show('Tom', true);
  assert.equal(r.mark(), 'Tom', 'back, although it is the turn of the spy');
  assert.notDeepEqual(r.tableView().turn, before);
  // Hidden by the areas, not by a tick.
  await ok(r.areas('hide', { col: 4, row: 2 }, { col: 4, row: 2 }));
  assert.equal(r.mark(), 'name Tom');
  await ok(r.areas('reveal', { col: 4, row: 2 }, { col: 4, row: 2 }));
  assert.equal(r.mark(), 'Tom');
});

test('a known player in the dark or off the map gets the same words, and one set to hidden none', async (t) => {
  const r = await fightRig(t);
  await start(r);
  await r.next();
  await ok(r.areas('hide', { col: 0, row: 10 }, { col: 9, row: 12 }));
  await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: r.ids.kira, to: { col: 2, row: 11 }, input: 'drag' }));
  assert.equal(r.entry('Kira').token?.unseen, 'hidden-area');
  const words = JSON.stringify(r.tableView().turn);
  assert.equal(words, '{"name":"Kira"}');
  await r.quiet(async () => {
    await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: r.ids.kira, to: { col: 5, row: 11 }, input: 'drag' }));
    await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: r.ids.kira }));
  });
  await ok(r.dm({ name: 'token.place', mapId: r.mapId(), near: { col: 2, row: 11 } }));
  await r.show('Kira', false);
  assert.equal(r.mark(), null);
  await r.show('Kira', true);
  assert.equal(r.mark(), 'name Kira');
  // The turn of a known player in the dark is a visible one.
  await r.next();
  await r.next();
  assert.equal(r.mark(), 'Rat');
  await r.previous();
  await r.previous();
  assert.equal(r.mark(), 'name Kira');
  // A new name was never seen.
  await ok(r.dm({ name: 'token.edit', tokenId: r.ids.kira, text: 'Mira', label: '', size: 'large' }));
  assert.equal(r.mark(), null);
  await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: r.ids.kira, to: { col: 2, row: 5 }, input: 'drag' }));
  assert.equal(r.mark(), 'Mira');
  await ok(r.dm({ name: 'token.edit', tokenId: r.ids.kira, text: 'Mira', label: '', size: 'medium' }));
  await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: r.ids.kira, to: { col: 2, row: 11 }, input: 'drag' }));
  assert.equal(r.mark(), 'name Mira', 'the same name stays known');
});

test('a player nobody could see yet counts as hidden', async (t) => {
  const r = await fightRig(t, { make: false });
  await ok(r.areas('hide', { col: 0, row: 10 }, { col: 9, row: 12 }));
  const ally = await r.add({ name: 'Ally', near: { col: 3, row: 11 } });
  r.session.tableLeft(TABLE.connId);
  const late = await r.add({ name: 'Late', near: { col: 12, row: 3 } }); // in the light, but there is no table
  await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: late.id, to: { col: 3, row: 12 }, input: 'drag' }));
  r.session.tableJoined(TABLE.connId, TABLE.clientId, '192.168.1.30', TABLE_HASH);
  await ok(r.dm({
    name: 'fight.make', mapId: r.mapId(), lines: [], groups: [group([r.ids.kira], 9), group([ally.id], 8), group([late.id], 7)],
  }));
  await start(r);
  await r.quiet(async () => {
    await r.next();
    await r.next();
  });
  assert.equal(r.now(), 'Late');
  assert.equal(r.mark(), 'Kira');
});

test('a table that connects makes the players in sight known before its first view', async (t) => {
  const r = await fightRig(t, { make: false });
  r.session.tableLeft(TABLE.connId);
  const late = await r.add({ name: 'Late', near: { col: 12, row: 3 } });
  r.session.tableJoined(TABLE.connId, TABLE.clientId, '192.168.1.30', TABLE_HASH);
  r.session.tableLeft(TABLE.connId);
  await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: late.id }));
  await ok(r.dm({ name: 'token.place', mapId: r.mapId(), near: { col: 12, row: 3 } }));
  await ok(r.dm({ name: 'fight.make', mapId: r.mapId(), lines: [], groups: [group([late.id], 8)] }));
  await start(r);
  await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: late.id }));
  assert.equal(r.mark(), 'name Late');
  // A disk that does not take this does not keep the table out.
  await ok(r.dm({ name: 'token.edit', tokenId: r.ids.tom, text: 'Tim', label: '', size: 'medium' }));
  r.db.sql.exec('PRAGMA query_only = ON');
  r.session.tableJoined(TABLE.connId, TABLE.clientId, '192.168.1.30', TABLE_HASH);
  assert.equal(r.view().storageFailed, true);
  r.db.sql.exec('PRAGMA query_only = OFF');
  assert.equal(r.mark(), 'name Late');
});

test('the marked one is taken out or deleted: the mark moves on in its own turn, and goes in a hidden one', async (t) => {
  for (const act of ['out', 'delete'] as const) {
    const r = await fightRig(t);
    const remove = (name: string): Promise<string> => {
      const { id, token } = r.entry(name);
      return ok(r.dm(act === 'out' ? { name: 'fight.out', entryId: id, out: true } : { name: 'token.delete', tokenId: token?.id ?? '' }));
    };
    await start(r);
    await r.next();
    await r.next();
    await r.next(); // the rat
    await remove('big rat');
    assert.deepEqual([r.now(), r.mark()], ['Tom', 'Tom'], act);
    await r.next(); // the spy
    assert.equal(r.mark(), 'Tom');
    await remove('Tom');
    assert.equal(r.mark(), null, act);
    if (act === 'out') await r.quiet(() => ok(r.dm({ name: 'fight.out', entryId: r.entry('Tom').id, out: false })));
    await r.next();
    assert.equal(r.mark(), 'Kira');
    await remove('Kira'); // next is the lair
    assert.deepEqual([r.now(), r.mark()], ['Lair', null], act);
    await r.quiet(() => remove('spy'));
  }
});

test('hidden ones that leave say nothing; the end takes the mark; another map takes it along', async (t) => {
  const r = await fightRig(t);
  await start(r);
  await r.next();
  const spy = r.entry('spy').id;
  await r.quiet(async () => {
    await ok(r.dm({ name: 'fight.out', entryId: spy, out: true }));
    await ok(r.dm({ name: 'fight.out', entryId: spy, out: false }));
    await r.next(); // the lair
  });
  const home = r.mapId();
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'table.show', mapId: cave }));
  assert.equal(r.mark(), 'name Kira');
  await ok(r.dm({ name: 'table.show', mapId: home }));
  assert.equal(r.mark(), 'Kira');
  await ok(r.dm({ name: 'fight.end', fightId: r.fight().id }));
  assert.equal(r.mark(), null);
});

test('a restore brings back the fight and the turn that players saw', async (t) => {
  const r = await fightRig(t);
  await start(r);
  await r.next();
  await r.next(); // the lair, while the table shows Kira
  const before = r.fight();
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await ok(r.dm({ name: 'fight.end', fightId: before.id }));
  await ok(r.dm({ name: 'backup.restore', backupId }));
  assert.deepEqual(r.fight(), before);
  assert.equal(r.mark(), 'Kira');
});
