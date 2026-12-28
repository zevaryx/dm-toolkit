import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../../src/shared/protocol.ts';
import type { Command, Result, Square, TokenKind } from '../../src/shared/protocol.ts';
import { campaignRig, DM2, fails, ok } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';

type Add = Extract<Command, { name: 'token.add' }>;
const at = (col: number, row: number): Square => ({ col, row });

function add(r: CampaignRig, kind: TokenKind, o: Partial<Add> = {}): Promise<Result> {
  return r.dm({
    name: 'token.add', mapId: r.mapId(), kind, art: 'goblin', text: 'Goblin', label: '',
    size: 'medium', count: 1, near: at(5, 5), hp: null, rules: null, player: null, ...o,
  });
}
const tableMove = (r: CampaignRig, tokenId: string, to: Square): Promise<Result> =>
  r.table({ name: 'token.move', tokenId, to, input: 'drag' });
const dmMove = (r: CampaignRig, tokenId: string, to: Square): Promise<Result> =>
  r.dm({ name: 'token.move', mapId: r.mapId(), tokenId, to, input: 'drag' });
const publicId = (r: CampaignRig, label: string): string =>
  r.tableView().tokens.find((x) => x.label === label)?.id ?? 'missing';

// ---- Adding

test('monsters come numbered, hidden and side by side; players come shown', async (t) => {
  const r = await campaignRig(t);
  await r.quiet(() => ok(add(r, 'monster', { count: 3, label: ' Gob ' })));
  const { tokens } = r.view().open;
  assert.deepEqual(tokens.map((x) => [x.name, x.label, x.shown]),
    [['Goblin 1', 'Gob 1', false], ['Goblin 2', 'Gob 2', false], ['Goblin 3', 'Gob 3', false]]);
  assert.deepEqual([tokens[0]?.col, tokens[0]?.row], [5, 5]);
  assert.equal(new Set(tokens.map((x) => `${x.col},${x.row}`)).size, 3);
  await ok(add(r, 'monster', { count: 2, text: 'Rat' }));
  assert.deepEqual(r.view().open.tokens.slice(3).map((x) => [x.name, x.label]), [['Rat 1', ''], ['Rat 2', '']]);
  await ok(add(r, 'player', { text: 'Kira', label: 'ignored' }));
  assert.deepEqual(r.tableView().tokens.map((x) => [x.kind, x.label, x.movable]), [['player', 'Kira', true]]);
});

test('what cannot be added', async (t) => {
  const r = await campaignRig(t);
  await fails(add(r, 'monster', { label: 'elevenchars', count: 2 }), 'bad-name');
  await ok(add(r, 'monster', { label: 'ten chars.', count: 9 }));
  await fails(add(r, 'monster', { label: 'ten chars.', count: 10 }), 'bad-name');
  await fails(add(r, 'monster', { text: 'x'.repeat(40), count: 2 }), 'bad-name');
  await fails(add(r, 'player', { text: 'thirteen char' }), 'bad-name');
  await fails(add(r, 'player', { count: 2 }), 'limit');
  await fails(add(r, 'monster', { art: 'nothing' }), 'not-allowed');
  await fails(add(r, 'monster', { mapId: 'none' }), 'stale');
  assert.equal(r.view().open.tokens.length, 9, 'a refusal adds none');
  for (let i = 0; i < 9; i += 1) await ok(add(r, 'monster', { count: 20 }));
  await fails(add(r, 'monster', { count: 12 }), 'limit');
  await ok(add(r, 'monster', { count: 11 }));
  await fails(add(r, 'player'), 'limit');
});

test('there are 100 players at most, on whatever maps they stand', async (t) => {
  const r = await campaignRig(t);
  const { length: there } = r.view().open.playersElsewhere;
  for (let i = r.view().open.tokens.length + there; i < LIMITS.players; i += 1) await ok(add(r, 'player', { text: `P ${i}` }));
  const [first] = r.view().open.tokens;
  await fails(add(r, 'player'), 'limit');
  await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: first?.id ?? '' }));
  await fails(add(r, 'player'), 'limit');
  await ok(add(r, 'monster', { count: 20 }));
  await ok(r.dm({ name: 'token.place', mapId: r.mapId(), near: at(1, 1) }));
  await ok(r.dm({ name: 'token.delete', tokenId: first?.id ?? '' }));
  await ok(add(r, 'player'));
});

test('large tokens find free room inside the map', async (t) => {
  const r = await campaignRig(t);
  await ok(add(r, 'monster', { size: 'gargantuan', count: 4, near: at(39, 21) }));
  const { tokens } = r.view().open;
  assert.deepEqual([tokens[0]?.col, tokens[0]?.row], [36, 18]);
  const covered = tokens.flatMap((x) => Array.from({ length: 16 }, (_, i) => `${x.col + (i % 4)},${x.row + (i >> 2)}`));
  assert.equal(new Set(covered).size, 64);
  assert.ok(tokens.every((x) => x.col >= 0 && x.row >= 0 && x.col <= 36 && x.row <= 18));
  await ok(add(r, 'monster', { near: at(-9e15, 9e15) }));
  assert.deepEqual([r.view().open.tokens[4]?.col, r.view().open.tokens[4]?.row], [0, 21]);
});

// ---- Editing

test('names, size and conditions', async (t) => {
  const r = await campaignRig(t);
  const kira = await r.add({ near: at(39, 21) });
  const orc = await r.add({ kind: 'monster', near: at(20, 10) });
  await ok(r.dm({ name: 'token.edit', tokenId: kira.id, text: 'Tom', label: 'ignored', size: 'huge' }));
  const tom = r.token(kira.id);
  assert.deepEqual([tom.name, tom.label, tom.size, tom.col, tom.row], ['Tom', 'Tom', 'huge', 37, 19]);
  await fails(r.dm({ name: 'token.edit', tokenId: kira.id, text: 'x'.repeat(13), label: '', size: 'huge' }), 'bad-name');
  await ok(r.dm({ name: 'token.edit', tokenId: orc.id, text: 'x'.repeat(40), label: 'Orc', size: 'medium' }));
  assert.equal(r.token(orc.id).label, 'Orc');
  // Two devices at once: both count.
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const tick = { name: 'token.condition', tokenId: kira.id, on: true } as const;
  const results = await Promise.all([r.dm({ ...tick, condition: 'prone' }), r.dm2({ ...tick, condition: 'blinded' })]);
  assert.deepEqual(results, [{ ok: true }, { ok: true }]);
  assert.deepEqual(r.tableView().tokens[0]?.conditions, ['blinded', 'prone']);
  const { rev } = r.view();
  await ok(r.dm({ ...tick, condition: 'prone' }));
  assert.equal(r.view().rev, rev, 'it was on already');
  await ok(r.dm({ ...tick, condition: 'prone', on: false }));
  assert.deepEqual(r.tableView().tokens[0]?.conditions, ['blinded']);
  const tokenId = 'none';
  const unknown: Command[] = [
    { name: 'token.edit', tokenId, text: 'x', label: '', size: 'tiny' },
    { name: 'token.shown', tokenId, shown: true },
    { name: 'token.condition', tokenId, condition: 'prone', on: true }, { name: 'token.delete', tokenId },
  ];
  for (const cmd of unknown) await fails(r.dm(cmd), 'unknown-token');
});

test('players belong to every map; taking off, placing and deleting', async (t) => {
  const r = await campaignRig(t);
  const home = r.mapId();
  const kira = await r.add();
  const orc = await r.add({ kind: 'monster' });
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  assert.deepEqual(r.view().open.playersElsewhere, [{ id: kira.id, name: 'Kira' }]);
  await fails(r.dm({ name: 'token.shown', tokenId: kira.id, shown: false }), 'unknown-token');
  await ok(r.dm({ name: 'token.place', mapId: cave, near: at(29, 21) }));
  assert.deepEqual([r.token(kira.id).col, r.token(kira.id).row], [29, 21]);
  assert.deepEqual(r.view().open.playersElsewhere, []);
  // Growing shifts it inwards on both maps.
  await ok(r.dm({ name: 'token.edit', tokenId: kira.id, text: 'Kira', label: '', size: 'large' }));
  assert.deepEqual([r.token(kira.id).col, r.token(kira.id).row], [28, 20]);
  await ok(r.dm({ name: 'token.takeOff', mapId: cave, tokenId: kira.id }));
  assert.deepEqual(r.view().open.tokens, []);
  await ok(r.dm({ name: 'map.open', mapId: home }));
  assert.deepEqual([r.token(kira.id).col, r.token(kira.id).row], [5, 5]);
  await fails(r.dm({ name: 'token.takeOff', mapId: home, tokenId: orc.id }), 'not-allowed');
  await fails(r.dm({ name: 'token.takeOff', mapId: cave, tokenId: kira.id }), 'stale');
  await ok(r.dm({ name: 'token.delete', tokenId: kira.id }));
  assert.deepEqual(r.tableView().tokens, []);
  assert.equal(r.db.sql.prepare('SELECT count(*) AS n FROM placement').get()?.n, 1);
});

test('placing players leaves out those too big for the map', async (t) => {
  const r = await campaignRig(t);
  const mapId = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  const grid = { x0: 0, y0: 0, cellW: 500, cellH: 550, cols: 3, rows: 2 };
  await ok(r.dm({ name: 'map.grid', mapId, grid, drawLines: false }));
  const giant = await r.add({ name: 'Giant', size: 'huge' });
  await ok(r.dm({ name: 'map.open', mapId }));
  const place = { name: 'token.place', mapId, near: at(0, 0) } as const;
  await fails(r.dm(place), 'off-map');
  await ok(r.dm({ name: 'map.open', mapId: r.view().tableView.mapId }));
  await r.add({ name: 'Kira' });
  await r.add({ name: 'Tom', size: 'large' });
  await ok(r.dm({ name: 'map.open', mapId }));
  await ok(r.dm(place));
  assert.deepEqual(r.view().open.tokens.map((x) => x.name), ['Kira', 'Tom']);
  assert.deepEqual(r.view().open.playersElsewhere, [{ id: giant.id, name: 'Giant' }]);
  await fails(r.dm(place), 'off-map');
  await ok(r.dm({ name: 'map.open', mapId: r.view().tableView.mapId }));
  await ok(r.dm({ name: 'token.delete', tokenId: giant.id }));
  await ok(r.dm({ name: 'map.open', mapId }));
  await ok(r.dm(place)); // nobody is missing
});

// ---- Moving

test('the DM moves any token, but only on the map that is open', async (t) => {
  const r = await campaignRig(t);
  const orc = await r.add({ kind: 'monster', size: 'large' });
  await ok(dmMove(r, orc.id, at(38, 20)));
  assert.deepEqual([r.token(orc.id).col, r.token(orc.id).row], [38, 20]);
  for (const to of [at(39, 20), at(38, 21), at(-1, 0), at(0, -1), at(9e15, 0)]) await fails(dmMove(r, orc.id, to), 'off-map');
  await fails(dmMove(r, 'none', at(0, 0)), 'unknown-token');
  const cmd = { name: 'token.move', tokenId: orc.id, to: at(1, 1), input: 'tap' } as const;
  await fails(r.dm(cmd), 'stale');
  await fails(r.dm({ ...cmd, mapId: 'other' }), 'stale');
  const heard = r.heard.length;
  const { rev } = r.view();
  await ok(dmMove(r, orc.id, at(38, 20)));
  assert.deepEqual([r.heard.length, r.view().rev], [heard, rev], 'the same square sends nothing');
});

test('a table moves visible players, and every refusal is the same', async (t) => {
  const r = await campaignRig(t);
  const kira = await r.add();
  const hiddenPlayer = await r.add({ name: 'Ghost', near: at(8, 8) });
  await ok(r.dm({ name: 'token.shown', tokenId: hiddenPlayer.id, shown: false }));
  const orc = await r.add({ kind: 'monster', label: 'Orc', near: at(12, 12) });
  await ok(r.dm({ name: 'token.shown', tokenId: orc.id, shown: true }));
  await ok(r.areas('hide', at(20, 0), at(39, 21)));
  const id = publicId(r, 'Kira');
  await ok(tableMove(r, id, at(7, 7)));
  assert.deepEqual([r.token(kira.id).col, r.token(kira.id).row], [7, 7]);
  assert.equal(publicId(r, 'Kira'), id, 'the id stays while the token is visible');

  await r.quiet(async () => {
    for (const [tokenId, to] of [
      ['none', at(1, 1)], [kira.id, at(1, 1)], [hiddenPlayer.id, at(1, 1)], [orc.id, at(1, 1)],
      [publicId(r, 'Orc'), at(1, 1)], [id, at(-1, 0)], [id, at(0, 22)], [id, at(20, 5)], [id, at(9e15, 5)],
    ] as const) await fails(tableMove(r, tokenId, to), 'cannot-move');
    await fails(r.table({ name: 'token.move', mapId: r.mapId(), tokenId: id, to: at(1, 1), input: 'tap' }), 'cannot-move');
  });
  await ok(r.dm({ name: 'campaign.moves', allowed: false }));
  await fails(tableMove(r, id, at(1, 1)), 'moves-off');
  await fails(tableMove(r, 'none', at(1, 1)), 'moves-off');
  await ok(dmMove(r, kira.id, at(1, 1)));
});

test('a token on another map cannot be moved from the table', async (t) => {
  const r = await campaignRig(t);
  await r.add();
  const id = publicId(r, 'Kira');
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'table.show', mapId: cave }));
  assert.deepEqual(r.tableView().tokens, []);
  await fails(tableMove(r, id, at(1, 1)), 'cannot-move');
});

// ---- Who sees what

test('one hidden square hides the whole of a large token', async (t) => {
  const r = await campaignRig(t);
  const giant = await r.add({ name: 'Giant', size: 'huge', near: at(10, 10) });
  const id = publicId(r, 'Giant');
  await ok(r.areas('hide', at(12, 12), at(12, 12)));
  assert.deepEqual(r.tableView().tokens, []);
  assert.deepEqual([r.token(giant.id).shown, r.token(giant.id).inHiddenArea], [true, true]);
  await fails(tableMove(r, id, at(1, 1)), 'cannot-move');
  await r.quiet(() => ok(dmMove(r, giant.id, at(11, 11))));
  await ok(dmMove(r, giant.id, at(13, 13)));
  const back = publicId(r, 'Giant');
  assert.ok(back !== 'missing' && back !== id, 'a new id when it comes back');
  // One covered square is hidden at the new place.
  await r.quiet(() => fails(tableMove(r, back, at(11, 11)), 'cannot-move'));
  await ok(tableMove(r, back, at(13, 10)));
});

test('ids change on every return, and the order follows the random ids', async (t) => {
  const r = await campaignRig(t);
  for (let i = 0; i < 6; i += 1) await r.add({ name: `P${i}` });
  const seen = new Set<string>();
  const p0 = r.view().open.tokens[0];
  assert.ok(p0);
  for (let i = 0; i < 10; i += 1) {
    const ids = r.tableView().tokens.map((x) => x.id);
    assert.deepEqual(ids, ids.toSorted());
    const id = publicId(r, 'P0');
    assert.ok(!seen.has(id) && id !== p0.id);
    seen.add(id);
    await ok(r.dm({ name: 'token.shown', tokenId: p0.id, shown: false }));
    assert.equal(publicId(r, 'P0'), 'missing');
    await ok(r.dm({ name: 'token.shown', tokenId: p0.id, shown: true }));
  }
});
