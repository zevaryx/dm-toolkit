import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { CharacterDetails } from '../../src/shared/character.ts';
import { COMMAND_ROLES } from '../../src/shared/protocol.ts';
import type { Command, Grid, TableView } from '../../src/shared/protocol.ts';
import { SaveFailed, StorageLost } from '../../src/server/db.ts';
import { ImageFailure } from '../../src/server/images.ts';
import { DM, DM2, FULL_HD, SAMPLE_GRID, TABLE, box, campaignRig, fails, ok } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';

const HALF: Grid = { x0: 0, y0: 0, cellW: 100, cellH: 100, cols: 20, rows: 11 };

const starter = async (r: CampaignRig, starterId = 'cave'): Promise<string> =>
  ok(r.dm({ name: 'map.starter', starterId }));

/** One of every command, with ids that suit the rig. */
const NO_DETAILS: CharacterDetails = {
  fullName: null, classLevel: null, ac: null, speed: null, passive: null,
  abilities: { str: null, dex: null, con: null, int: null, wis: null, cha: null },
};

function everyCommand(r: CampaignRig): { [K in Command['name']]: Extract<Command, { name: K }> } {
  const mapId = r.mapId();
  const gridId = r.gridId();
  const at = { col: 1, row: 1 };
  const tokenId = 'none';
  return {
    'token.move': { name: 'token.move', mapId, tokenId, to: at, input: 'drag' },
    'fit.open': { name: 'fit.open' }, 'fit.size': { name: 'fit.size', widthIn: 44, heightIn: 24 },
    'fit.step': { name: 'fit.step', step: 1 }, 'fit.select': { name: 'fit.select', corner: 1 },
    'fit.nudge': { name: 'fit.nudge', corner: 1, dx: 1, dy: 1 },
    'fit.corner': { name: 'fit.corner', corner: 1, to: { x: 5, y: 5 } },
    'fit.reset': { name: 'fit.reset' }, 'fit.rescale': { name: 'fit.rescale', acrossIn: 10, downIn: 10 },
    'fit.save': { name: 'fit.save' }, 'fit.cancel': { name: 'fit.cancel' },
    'test.start': { name: 'test.start', url: null }, 'test.stop': { name: 'test.stop' },
    'test.answer': { name: 'test.answer', smooth: true },
    'table.status': { name: 'table.status', status: FULL_HD },
    'test.running': { name: 'test.running' },
    'test.sample': { name: 'test.sample', sample: { second: 1, frames: 60, videoStalls: 0, soundOk: true } },
    'test.failed': { name: 'test.failed', reason: 'no-sound' },
    'map.open': { name: 'map.open', mapId }, 'map.starter': { name: 'map.starter', starterId: 'cave' },
    'map.rename': { name: 'map.rename', mapId, text: 'x' },
    'map.grid': { name: 'map.grid', mapId, grid: HALF, drawLines: true },
    'map.delete': { name: 'map.delete', mapId },
    'token.add': {
      name: 'token.add', mapId, kind: 'player', art: 'goblin', text: 'x', label: '', size: 'tiny', count: 1, near: at, hp: null, rules: null, player: null,
    },
    'token.rules': { name: 'token.rules', tokenId, rules: { edition: '2024', id: 'm-goblin-warrior' } },
    'token.portrait': { name: 'token.portrait', tokenId, portraitId: null, art: 'wizard' },
    'character.save': { name: 'character.save', tokenId, details: NO_DETAILS, modifier: 0, hp: null },
    'scene.add': { name: 'scene.add', text: 'x', mapId, handoutId: null, sound: null },
    'scene.edit': { name: 'scene.edit', sceneId: 'none', text: 'x', mapId, handoutId: null, sound: null },
    'scene.move': { name: 'scene.move', sceneId: 'none', beforeId: null },
    'scene.delete': { name: 'scene.delete', sceneId: 'none' },
    'scene.start': { name: 'scene.start', sceneId: 'none', leaveFight: null },
    'scene.undo': { name: 'scene.undo', startId: 'none' },
    'campaign.import': { name: 'campaign.import', importId: 'none' },
    'campaign.import-forget': { name: 'campaign.import-forget', importId: 'none' },
    'token.edit': { name: 'token.edit', tokenId, text: 'x', label: '', size: 'tiny' },
    'token.shown': { name: 'token.shown', tokenId, shown: true },
    'token.condition': { name: 'token.condition', tokenId, condition: 'prone', on: true },
    'token.place': { name: 'token.place', mapId, near: at },
    'token.takeOff': { name: 'token.takeOff', mapId, tokenId },
    'token.delete': { name: 'token.delete', tokenId },
    'areas.set': { name: 'areas.set', gridId, action: 'hide', squares: box(SAMPLE_GRID, at, at) },
    'areas.undo': { name: 'areas.undo', gridId, changeId: 'none' },
    'table.show': { name: 'table.show', mapId },
    'table.move': { name: 'table.move', mapId, centre: { x: 0, y: 0 }, follow: false },
    'table.scale': { name: 'table.scale', mapId, scale: 2 },
    'table.follow': { name: 'table.follow', on: true, centre: null },
    'table.lock': { name: 'table.lock', locked: true },
    'measure.show': { name: 'measure.show', mapId, from: at, to: at },
    'measure.clear': { name: 'measure.clear' },
    'table.text': { name: 'table.text', bothSides: false },
    'campaign.edition': { name: 'campaign.edition', edition: '2014' },
    'campaign.moves': { name: 'campaign.moves', allowed: false },
    'campaign.bloodied': { name: 'campaign.bloodied', shown: true },
    'fight.make': { name: 'fight.make', mapId, groups: [], lines: [{ text: 'x', score: 20 }] },
    'fight.add': { name: 'fight.add', fightId: 'none', groups: [], lines: [{ text: 'x', score: 20 }] },
    'fight.start': { name: 'fight.start', fightId: 'none' },
    'fight.next': { name: 'fight.next', seen: { round: 1, entryId: 'none' } },
    'fight.previous': { name: 'fight.previous', seen: { round: 1, entryId: 'none' } },
    'fight.score': { name: 'fight.score', entryId: 'none', score: 1 },
    'fight.move': { name: 'fight.move', entryId: 'none', beforeId: null },
    'fight.out': { name: 'fight.out', entryId: 'none', out: true },
    'fight.end': { name: 'fight.end', fightId: 'none' },
    'hp.change': { name: 'hp.change', what: 'damage', amount: 1, targets: [{ id: tokenId, half: false }] },
    'hp.undo': { name: 'hp.undo', changeId: 'none' },
    'handout.text': { name: 'handout.text', text: 'x', body: 'x' },
    'handout.edit': { name: 'handout.edit', handoutId: 'none', text: 'x', body: null, base: null },
    'handout.turn': { name: 'handout.turn', handoutId: 'none', turn: 90 },
    'handout.show': { name: 'handout.show', handoutId: 'none' },
    'handout.hide': { name: 'handout.hide', handoutId: 'none' },
    'handout.delete': { name: 'handout.delete', handoutId: 'none' },
    'backup.make': { name: 'backup.make' }, 'backup.restore': { name: 'backup.restore', backupId: 'x' },
    'handout.code': { name: 'handout.code' },
    'player.ask': { name: 'player.ask', characterId: 'none' },
    'player.cancel': { name: 'player.cancel' }, 'player.release': { name: 'player.release' },
    'player.move': { name: 'player.move', key: 'none', from: { col: 0, row: 0 }, to: { col: 1, row: 1 }, input: 'tap' },
    'phone.approve': { name: 'phone.approve', requestId: 'none', replaces: null },
    'phone.refuse': { name: 'phone.refuse', requestId: 'none' }, 'phone.remove': { name: 'phone.remove', phoneId: 'none' },
    'phone.address': { name: 'phone.address', index: 0 }, 'phone.newCode': { name: 'phone.newCode' },
    'table.allow': { name: 'table.allow', tableId: 'none' },
    'sound.play': { name: 'sound.play', soundId: 'none', at: 0 }, 'sound.stop': { name: 'sound.stop', playId: 'none' },
    'sound.stopEffects': { name: 'sound.stopEffects' }, 'sound.stopAll': { name: 'sound.stopAll' },
    'sound.back': { name: 'sound.back' }, 'sound.pack': { name: 'sound.pack', packId: 'space', on: true },
    'sound.putBack': { name: 'sound.putBack', packId: null },
    'sound.volume': { name: 'sound.volume', group: 'music', volume: 50 },
    'sound.output': { name: 'sound.output', to: 'here' },
    'sound.again': { name: 'sound.again' }, 'sound.corner': { name: 'sound.corner', corner: 'top-left' },
    'sound.edit': { name: 'sound.edit', soundId: 'none', text: 'x', group: 'music', tags: [] },
    'sound.own': { name: 'sound.own', soundId: 'none', volume: 50 },
    'sound.loop': { name: 'sound.loop', soundId: 'none', loop: true },
    'sound.laptop': { name: 'sound.laptop' }, 'sound.onTable': { name: 'sound.onTable', soundId: 'none', on: true },
    'sound.quick': { name: 'sound.quick', soundId: 'none', on: true },
    'sound.delete': { name: 'sound.delete', soundId: 'none' },
    'sound.youtube': { name: 'sound.youtube', url: 'x', text: 'x', group: 'music', tags: [], onTable: true },
    'sound.status': { name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } },
  };
}

// ---- Roles

test('every command from the wrong role is refused and changes nothing', async (t) => {
  const r = await campaignRig(t);
  const before = JSON.stringify([r.view(), r.tableView()]);
  for (const cmd of Object.values(everyCommand(r))) {
    const roles = COMMAND_ROLES[cmd.name];
    if (!roles.includes('dm')) await fails(r.dm(cmd), 'not-allowed');
    if (!roles.includes('table')) await fails(r.table(cmd), 'not-allowed');
  }
  assert.equal(JSON.stringify([r.view(), r.tableView()]), before);
});

// ---- Maps

test('a first start shows the whole sample map', async (t) => {
  const r = await campaignRig(t);
  const { maps, open, campaign, tableView } = r.view();
  assert.equal(maps.length, 1);
  assert.equal(maps[0]?.name, 'Sample map');
  assert.equal(maps[0].revealedCount, 880);
  assert.match(maps[0].thumbUrl, /^\/pictures\/[A-Za-z0-9_-]{22}\/thumb\.jpg$/);
  assert.equal(open.id, tableView.mapId);
  assert.deepEqual(open.play?.grid, SAMPLE_GRID);
  assert.deepEqual(campaign, { edition: '2024', playersMayMove: true, showBloodied: false });
  assert.deepEqual([tableView.centre, tableView.scale, tableView.locked], [{ x: 20, y: 11 }, 1, false]);
  assert.ok(r.tableView().map.tiles.every((id) => id !== null));
});

test('a starter map arrives hidden, privately, and opens only for the DM who asks', async (t) => {
  const r = await campaignRig(t);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  let id = '';
  await r.quiet(async () => {
    id = await starter(r);
    await ok(r.dm({ name: 'map.open', mapId: id }));
  });
  assert.equal(r.view().open.id, id);
  assert.notEqual(r.view(DM2).open.id, id);
  const cave = r.view().maps.find((m) => m.id === id);
  assert.deepEqual([cave?.name, cave?.size, cave?.revealedCount], ['Cave', { cols: 30, rows: 22 }, 0]);
  await fails(r.dm({ name: 'map.open', mapId: 'none' }), 'unknown-map');
  await fails(r.dm({ name: 'map.starter', starterId: 'none' }), 'unknown-map');
  for (const [fail, error] of [['damaged', 'damaged'], ['save-failed', 'save-failed'], ['cancelled', 'busy']] as const) {
    r.images.fail = fail;
    await fails(r.dm({ name: 'map.starter', starterId: 'cave' }), error);
  }
  assert.equal(r.view().maps.length, 2);
});

test('an uploaded map has no grid until it is set, and cannot be shown or played on', async (t) => {
  const r = await campaignRig(t);
  const picture = await r.images.prepare('upload.png');
  assert.equal(r.session.isLivePicture(picture.pictureId), false);
  assert.throws(() => r.session.addMap(picture, ' '), { code: 'bad-name' });
  const { mapId } = r.session.addMap(picture, ' Road ');
  assert.equal(r.session.isLivePicture(picture.pictureId), true);
  await ok(r.dm({ name: 'map.open', mapId }));
  assert.deepEqual([r.view().maps[1]?.name, r.view().maps[1]?.size], ['Road', null]);
  assert.equal(r.view().open.play, null);
  await fails(r.dm({ name: 'table.show', mapId }), 'no-grid');
  await fails(r.dm({ ...everyCommand(r)['token.add'], mapId }), 'no-grid');
  await fails(r.dm({ name: 'token.place', mapId, near: { col: 0, row: 0 } }), 'no-grid');
  await fails(r.dm({ name: 'measure.show', mapId, from: { col: 0, row: 0 }, to: { col: 0, row: 0 } }), 'no-grid');
  await fails(r.dm({ name: 'token.move', mapId, tokenId: 'x', to: { col: 0, row: 0 }, input: 'tap' }), 'no-grid');
  await fails(r.dm({ name: 'areas.set', gridId: 'x', action: 'hide', squares: 'AA==' }), 'no-grid');
  await ok(r.dm({ name: 'map.grid', mapId, grid: HALF, drawLines: true }));
  assert.equal(r.view().open.play?.drawLines, true);
  await ok(r.dm({ name: 'table.show', mapId }));
  assert.equal(r.tableView().map.gridLines, true);
});

test('no more than 100 maps', async (t) => {
  const r = await campaignRig(t);
  const picture = await r.images.prepare('upload.png');
  for (let i = 1; i < 100; i += 1) r.session.addMap(picture, `Map ${i}`);
  assert.equal(r.session.canAddMap(), false);
  assert.throws(() => r.session.addMap(picture, 'One more'), { code: 'limit' });
  await fails(r.dm({ name: 'map.starter', starterId: 'cave' }), 'limit');
});

test('rename and delete', async (t) => {
  const r = await campaignRig(t);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const table = r.mapId();
  const cave = await starter(r);
  await r.quiet(() => ok(r.dm({ name: 'map.rename', mapId: table, text: 'Secret inn' })));
  assert.equal(r.view().maps[0]?.name, 'Secret inn');
  await fails(r.dm({ name: 'map.rename', mapId: 'none', text: 'x' }), 'unknown-map');
  await fails(r.dm({ name: 'map.rename', mapId: cave, text: 'x'.repeat(61) }), 'bad-name');
  await fails(r.dm({ name: 'map.delete', mapId: table }), 'at-table');
  await fails(r.dm({ name: 'map.delete', mapId: 'none' }), 'unknown-map');

  const kira = await r.add();
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.dm2({ name: 'map.open', mapId: cave }));
  await ok(r.dm({ name: 'token.place', mapId: cave, near: { col: 0, row: 0 } }));
  await r.add({ kind: 'monster' });
  await r.quiet(() => ok(r.dm({ name: 'map.delete', mapId: cave })));
  assert.equal(r.view().open.id, table);
  assert.equal(r.view(DM2).open.id, table);
  const rows = r.db.sql.prepare('SELECT id FROM token').all();
  assert.deepEqual(rows.map((row) => row.id), [kira.id], 'the monster is gone, the player is not');
});

test('a new grid hides everything, moves tokens on the picture and resets the view', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  const kira = await r.add({ near: { col: 10, row: 6 } });
  const giant = await r.add({ kind: 'monster', size: 'huge', near: { col: 37, row: 19 } });
  await ok(r.dm({ name: 'table.move', mapId, centre: { x: 3, y: 3 }, follow: false }));
  await ok(r.dm({ name: 'table.scale', mapId, scale: 2 }));
  await ok(r.dm({ name: 'measure.show', mapId, from: { col: 0, row: 0 }, to: { col: 39, row: 0 } }));
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 0, row: 0 }));
  const { key } = r.tableView().map;
  const oldGrid = r.gridId();

  // The same numbers save only the lines.
  await ok(r.dm({ name: 'map.grid', mapId, grid: SAMPLE_GRID, drawLines: true }));
  assert.deepEqual([r.gridId(), r.tableView().map.key, r.view().maps[0]?.revealedCount], [oldGrid, key, 879]);
  assert.equal(r.tableView().map.gridLines, true);

  await fails(r.dm({ name: 'map.grid', mapId, grid: { ...HALF, cols: 10 }, drawLines: false }), 'bad-grid');
  await fails(r.dm({ name: 'map.grid', mapId: 'none', grid: HALF, drawLines: false }), 'unknown-map');
  await ok(r.dm({ name: 'map.grid', mapId, grid: HALF, drawLines: false }));
  assert.notEqual(r.gridId(), oldGrid);
  assert.notEqual(r.tableView().map.key, key);
  assert.equal(r.view().maps[0]?.revealedCount, 0);
  assert.deepEqual(r.tableView().map.tiles, Array(6).fill(null));
  assert.deepEqual([r.tableView().map.centre, r.tableView().map.scale], [{ x: 10, y: 5.5 }, 1]);
  assert.deepEqual([r.tableView().tokens, r.view().measure, r.view().open.lastAreaChange], [[], null, null]);
  assert.deepEqual([r.token(kira.id).col, r.token(kira.id).row], [5, 3]);
  assert.deepEqual([r.token(giant.id).col, r.token(giant.id).row], [17, 8]);
  const stale = { name: 'areas.set', gridId: oldGrid, action: 'reveal', squares: box(SAMPLE_GRID, { col: 0, row: 0 }, { col: 1, row: 1 }) } as const;
  await fails(r.dm(stale), 'stale');
  await fails(r.dm({ ...stale, gridId: r.gridId() }), 'stale'); // squares of another size
});

test('a grid that took long is checked again before it is saved', async (t) => {
  const r = await campaignRig(t);
  const cave = await starter(r);
  const [first, second] = await Promise.all([1500 / 15, 1500 / 10].map((cell) => r.dm({
    name: 'map.grid', mapId: cave, drawLines: false,
    grid: { x0: 0, y0: 0, cellW: cell, cellH: cell, cols: 1500 / cell, rows: Math.ceil(1100 / cell) },
  })));
  assert.deepEqual([first, second], [{ ok: true }, { ok: false, error: 'stale' }]);

  let release = (): void => undefined;
  r.images.hold = new Promise((resolve) => { release = resolve; });
  const changing = r.dm({ name: 'map.grid', mapId: r.mapId(), grid: HALF, drawLines: false });
  await ok(r.dm({ name: 'table.lock', locked: true }));
  release();
  await fails(changing, 'table-locked');
  assert.equal(r.view().maps[0]?.size?.cols, 40);
});

test('a grid too small for a token on the map is refused before any tiles are cut', async (t) => {
  const r = await campaignRig(t);
  await r.add({ size: 'gargantuan' });
  let cuts = 0;
  const { cut } = r.images;
  r.images.cut = (picture, grid) => {
    cuts += 1;
    return cut(picture, grid);
  };
  const grid = { x0: 0, y0: 0, cellW: 2000 / 6, cellH: 1100 / 3, cols: 6, rows: 3 };
  await fails(r.dm({ name: 'map.grid', mapId: r.mapId(), grid, drawLines: false }), 'bad-grid');
  assert.equal(cuts, 0);
  await ok(r.dm({ name: 'map.grid', mapId: r.mapId(), grid: { ...grid, cellH: 275, rows: 4 }, drawLines: false }));
  assert.equal(cuts, 1);
});

test('a starter map or grid leaves no files when refused, and keeps them after a failed save', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  const pictures = join(r.dataDir, 'pictures');
  const files = async (): Promise<string[]> => (await readdir(pictures, { recursive: true })).sort();
  const before = await files();
  const { cut } = r.images;

  r.images.cut = () => Promise.reject(new ImageFailure('damaged'));
  await fails(r.dm({ name: 'map.starter', starterId: 'cave' }), 'damaged');
  assert.deepEqual(await files(), before, 'the tiles of a starter map failed');
  r.images.cut = () => Promise.reject(new Error('no process'));
  await assert.rejects(r.dm({ name: 'map.starter', starterId: 'cave' }), /no process/);
  assert.deepEqual(await files(), before, 'the job could not start');

  const { change } = r.db;
  const failing = () => { throw new SaveFailed('disk'); };
  r.images.cut = async (picture, grid) => {
    const result = await cut(picture, grid);
    r.db.change = failing;
    return result;
  };
  for (const cmd of [
    { name: 'map.starter', starterId: 'cave' }, { name: 'map.grid', mapId, grid: HALF, drawLines: false },
  ] as const) {
    await fails(r.dm(cmd), 'save-failed');
    r.db.change = change;
    // Left for the sweep at the next start: the commit may still be replayed.
    assert.ok((await files()).length > before.length, `${cmd.name} keeps its files`);
  }
  const kept = await files();

  r.images.cut = async (picture, grid) => {
    const result = await cut(picture, grid);
    await ok(r.dm({ name: 'table.lock', locked: true }));
    return result;
  };
  await fails(r.dm({ name: 'map.grid', mapId, grid: HALF, drawLines: false }), 'table-locked');
  assert.deepEqual(await files(), kept, 'the grid was refused');
});

// ---- Areas

test('undo puts back exactly the squares that changed, newest first', async (t) => {
  const r = await campaignRig(t);
  const count = (): number => r.view().maps[0]?.revealedCount ?? -1;
  const at = (col: number, row: number): { col: number; row: number } => ({ col, row });
  await r.quiet(() => ok(r.areas('reveal', at(0, 0), at(39, 21)))); // already revealed
  assert.equal(r.view().open.lastAreaChange, null);
  await ok(r.areas('hide', at(0, 0), at(3, 3)));
  assert.equal(count(), 880 - 16);
  await ok(r.areas('hide', at(2, 0), at(5, 3)));
  const hidden = r.view().open.lastAreaChange;
  assert.equal(hidden?.action, 'hide');
  await ok(r.areas('reveal', at(0, 0), at(9, 9)));
  assert.equal(count(), 880);
  const undo = async (changeId = r.view().open.lastAreaChange?.id ?? ''): Promise<Command> =>
    ({ name: 'areas.undo', gridId: r.gridId(), changeId });
  await fails(r.dm(await undo(hidden?.id)), 'stale');
  assert.equal(r.view().open.lastAreaChange?.action, 'reveal');
  await ok(r.dm(await undo()));
  assert.equal(count(), 880 - 24);
  await ok(r.dm(await undo()));
  assert.equal(count(), 880 - 16, 'squares of the first hide stay hidden');
  await ok(r.dm(await undo()));
  assert.equal(count(), 880);
  await fails(r.dm(await undo('none')), 'stale');

  for (let i = 0; i < 25; i += 1) await ok(r.areas(i % 2 ? 'reveal' : 'hide', at(0, 0), at(0, 0)));
  let presses = 0;
  for (; r.view().open.lastAreaChange; presses += 1) await ok(r.dm(await undo()));
  assert.equal(presses, 20);
});

test('a hide kills only the tiles it touches, before the table hears of it', async (t) => {
  const r = await campaignRig(t);
  const before = r.tableView().map;
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 7, row: 7 }));
  const after = r.tableView().map;
  assert.equal(after.key, before.key);
  assert.equal(after.tiles[0], null);
  assert.deepEqual(after.tiles.slice(1), before.tiles.slice(1));
  await ok(r.areas('reveal', { col: 0, row: 0 }, { col: 0, row: 0 }));
  assert.ok(r.tableView().map.tiles[0] && r.tableView().map.tiles[0] !== before.tiles[0]);
});

// ---- Table view

test('move and scale the table view in whole squares', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  const cave = await starter(r);
  await ok(r.dm({ name: 'table.move', mapId, centre: { x: 23.4, y: 10.6 }, follow: false }));
  assert.deepEqual(r.tableView().map.centre, { x: 23, y: 11 });
  await ok(r.dm({ name: 'table.move', mapId, centre: { x: 1e300, y: -5 }, follow: false }));
  assert.deepEqual(r.tableView().map.centre, { x: 40, y: 0 });
  await ok(r.dm({ name: 'table.scale', mapId, scale: 0.25 }));
  assert.equal(r.tableView().map.scale, 0.25);
  await fails(r.dm({ name: 'table.move', mapId: cave, centre: { x: 1, y: 1 }, follow: false }), 'stale');
  await fails(r.dm({ name: 'table.scale', mapId: cave, scale: 1 }), 'stale');
  await fails(r.dm({ name: 'table.show', mapId: 'none' }), 'unknown-map');
  const { key } = r.tableView().map;
  await ok(r.dm({ name: 'table.show', mapId: cave }));
  assert.equal(r.view().tableView.mapId, cave);
  assert.notEqual(r.tableView().map.key, key);
  await ok(r.dm({ name: 'table.show', mapId }));
  assert.deepEqual(r.tableView().map.centre, { x: 40, y: 0 }, 'each map remembers its view');
});

test('the lock stops every change of the table view, from every device', async (t) => {
  const r = await campaignRig(t);
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const mapId = r.mapId();
  const cave = await starter(r);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await ok(r.dm({ name: 'table.follow', on: true, centre: null }));
  await ok(r.dm({ name: 'table.lock', locked: true }));
  assert.equal(r.view().tableView.following, 'none');
  await r.quiet(async () => {
    for (const cmd of [
      { name: 'table.show', mapId: cave }, { name: 'table.move', mapId, centre: { x: 1, y: 1 }, follow: false },
      { name: 'table.move', mapId, centre: { x: 1, y: 1 }, follow: true }, { name: 'table.scale', mapId, scale: 2 },
      { name: 'table.follow', on: true, centre: null }, { name: 'map.grid', mapId, grid: HALF, drawLines: false },
      { name: 'map.grid', mapId, grid: SAMPLE_GRID, drawLines: true },
      { name: 'backup.restore', backupId }, { name: 'fit.open' }, { name: 'test.start', url: null },
    ] as const) {
      await fails(r.dm(cmd), 'table-locked');
      await fails(r.dm2(cmd), 'table-locked');
    }
  });
  // These still work.
  await ok(r.dm({ name: 'map.grid', mapId: cave, grid: { ...HALF, cols: 15 }, drawLines: false }));
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 1, row: 1 }));
  await ok(r.dm({ name: 'measure.show', mapId, from: { col: 5, row: 5 }, to: { col: 6, row: 6 } }));
  await ok(r.dm({ name: 'table.follow', on: false, centre: null }));
  await ok(r.dm({ name: 'table.lock', locked: false }));
  await ok(r.dm({ name: 'fit.open' }));
  await fails(r.dm({ name: 'table.lock', locked: true }), 'busy');
  await fails(r.dm({ name: 'backup.restore', backupId }), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
});

test('following: one device, only while its map is at the table, kept for 60 s without it', async (t) => {
  const r = await campaignRig(t);
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const mapId = r.mapId();
  const pan = (x: number): Command => ({ name: 'table.move', mapId, centre: { x, y: 11 }, follow: true });
  await fails(r.dm(pan(5)), 'stale');
  await ok(r.dm({ name: 'table.follow', on: true, centre: { x: 8, y: 11 } }));
  assert.equal(r.tableView().map.centre.x, 8);
  assert.deepEqual([r.view().tableView.following, r.view(DM2).tableView.following], ['me', 'other']);
  await ok(r.dm(pan(9)));
  await fails(r.dm2(pan(10)), 'stale');
  await ok(r.dm2({ name: 'table.follow', on: false, centre: null }));
  assert.equal(r.view().tableView.following, 'me', 'another device cannot turn it off');

  r.session.dmLeft(DM.connId);
  mock.timers.tick(59_000);
  r.session.dmJoined(DM.connId, DM.clientId);
  mock.timers.tick(59_000);
  await ok(r.dm(pan(11)));
  r.session.dmLeft(DM.connId);
  mock.timers.tick(60_000);
  assert.equal(r.view(DM2).tableView.following, 'none');
  r.session.dmJoined(DM.connId, DM.clientId);
  await fails(r.dm(pan(12)), 'stale');

  await ok(r.dm({ name: 'table.follow', on: true, centre: null }));
  await ok(r.dm2({ name: 'table.follow', on: true, centre: null }));
  assert.equal(r.view().tableView.following, 'other');
  const cave = await starter(r);
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await fails(r.dm({ name: 'table.follow', on: true, centre: { x: 1, y: 1 } }), 'stale');
  assert.equal(r.view().tableView.following, 'other');
});

// ---- Measuring

test('the table sees a measurement only while both ends are revealed on its map', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  const line = { from: { col: 2, row: 3 }, to: { col: 9, row: 5 } };
  await ok(r.dm({ name: 'measure.show', mapId, ...line }));
  assert.deepEqual([r.tableView().measure, r.view().measure], [line, line]);
  await ok(r.areas('hide', line.to, line.to));
  assert.deepEqual([r.tableView().measure, r.view().measure], [null, null]);
  await r.quiet(() => ok(r.dm({ name: 'measure.show', mapId, from: line.to, to: line.from })));
  await ok(r.areas('reveal', line.to, line.to));
  assert.ok(r.tableView().measure);
  await ok(r.dm({ name: 'measure.clear' }));
  assert.equal(r.tableView().measure, null);
  await fails(r.dm({ name: 'measure.show', mapId, from: line.from, to: { col: 40, row: 0 } }), 'off-map');

  const cave = await starter(r);
  await fails(r.dm({ name: 'measure.show', mapId: cave, ...line }), 'stale');
  await ok(r.dm({ name: 'measure.show', mapId, ...line }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  assert.equal(r.tableView().measure, null, 'opening another map ends it');
  await r.quiet(() => ok(r.dm({ name: 'measure.show', mapId: cave, ...line })));
  await ok(r.dm({ name: 'map.open', mapId }));
  await ok(r.dm({ name: 'measure.show', mapId, ...line }));
  r.session.dmLeft(DM.connId);
  assert.equal(r.tableView().measure, null, 'so does losing the connection');
});

// ---- What the table hears

test('hidden changes and passing time give the table no new view', async (t) => {
  const r = await campaignRig(t);
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.after(() => mock.timers.reset());
  const goblin = await r.add({ kind: 'monster', name: 'Marked boss', label: 'Boss' });
  const { rev } = r.tableView();
  await r.quiet(async () => {
    await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: goblin.id, to: { col: 1, row: 1 }, input: 'drag' }));
    await ok(r.dm({ name: 'token.condition', tokenId: goblin.id, condition: 'prone', on: true }));
    await ok(r.dm({ name: 'token.edit', tokenId: goblin.id, text: 'Other', label: 'L', size: 'large' }));
    await ok(r.dm({ name: 'campaign.edition', edition: '2014' }));
    await ok(r.dm({ name: 'backup.make' }));
    r.session.dmJoined(DM2.connId, DM2.clientId);
    await ok(r.dm({ name: 'token.delete', tokenId: goblin.id }));
  });
  await ok(r.dm({ name: 'test.start', url: null }));
  const testRev = r.tableView().rev;
  assert.equal(testRev, rev + 1);
  mock.timers.tick(5000);
  await ok(r.dm({ name: 'campaign.edition', edition: '2024' }));
  assert.equal(r.tableView().rev, testRev, 'only the time left is different');
  assert.deepEqual(r.tableView().activity, { kind: 'test', phase: 'starting', videoId: null, endsInMs: 15_000 });
  await ok(r.dm({ name: 'test.stop' }));
});

test('private facts never reach the table', async (t) => {
  const r = await campaignRig(t);
  await ok(r.dm({ name: 'map.rename', mapId: r.mapId(), text: 'MARKED map' }));
  const shown = await r.add({ kind: 'monster', name: 'MARKED name', label: 'Guard' });
  await ok(r.dm({ name: 'token.shown', tokenId: shown.id, shown: true }));
  await r.add({ kind: 'monster', name: 'MARKED other', label: 'MARKED' });
  const text = JSON.stringify(r.tableView());
  assert.ok(text.includes('Guard'));
  assert.ok(!text.includes(shown.id) && !text.includes(r.mapId()) && !text.includes(r.gridId()), text);
  assert.ok(!/MARKED|918273|joinCode|tableUrl|pictures|lastTest|DmCount/.test(text), text);
});

test('turning player moves off reaches the table', async (t) => {
  const r = await campaignRig(t);
  await ok(r.dm({ name: 'campaign.moves', allowed: false }));
  assert.equal(r.tableView().playersMayMove, false);
  assert.equal(r.view().campaign.playersMayMove, false);
});

// ---- Saving

test('a full disk rolls back, shows on the DM page, and is forgotten after the next save', async (t) => {
  const r = await campaignRig(t);
  const kira = await r.add();
  const pages = Number(r.db.sql.prepare('PRAGMA page_count').get()?.page_count);
  r.db.sql.exec(`PRAGMA max_page_count = ${pages}`);
  const before = r.view();
  await r.quiet(async () => {
    const result = await r.dm({
      ...everyCommand(r)['token.add'], kind: 'monster', text: 'Goblin', label: '', count: 20,
    }).then(async (first) => {
      let last = first;
      for (let i = 0; last.ok && i < 9; i += 1) {
        last = await r.dm({ ...everyCommand(r)['token.add'], kind: 'monster', text: 'Goblin', label: '', count: 20 });
      }
      return last;
    });
    assert.deepEqual(result, { ok: false, error: 'save-failed' });
  });
  assert.equal(r.view().storageFailed, true);
  assert.equal(before.storageFailed, false);
  assert.equal(r.heard.at(-1), 'now');
  assert.equal(r.view().open.tokens.length % 20, 1, 'all of one command, or none');
  assert.equal(r.db.sql.prepare('SELECT count(*) AS n FROM token').get()?.n, r.view().open.tokens.length);
  const same = { name: 'token.move', mapId: r.mapId(), tokenId: kira.id, to: { col: kira.col, row: kira.row }, input: 'tap' } as const;
  await ok(r.dm(same));
  assert.equal(r.view().storageFailed, true, 'nothing was written, so nothing is proved');
  r.db.sql.exec('PRAGMA max_page_count = 100000');
  await ok(r.dm({ ...same, to: { col: 9, row: 9 } }));
  assert.equal(r.view().storageFailed, false);
});

// ---- Backups

test('a restore is a map switch and clears what is only in memory', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  await r.add();
  await ok(r.dm({ name: 'campaign.edition', edition: '2014' }));
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  assert.deepEqual(r.view().backups.map((b) => [b.id, b.reason]), [[backupId, 'made-by-you']]);
  const cave = await starter(r);
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.dm({ name: 'map.open', mapId }));
  await ok(r.dm({ name: 'campaign.edition', edition: '2024' }));
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 1, row: 1 }));
  await ok(r.dm({ name: 'measure.show', mapId, from: { col: 5, row: 5 }, to: { col: 6, row: 6 } }));
  await ok(r.dm({ name: 'table.follow', on: true, centre: null }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  const before = r.tableView();

  await fails(r.dm({ name: 'backup.restore', backupId: 'none' }), 'stale');
  const restoring = r.dm({ name: 'backup.restore', backupId });
  await fails(r.dm({ name: 'campaign.edition', edition: '2024' }), 'busy');
  await fails(r.table({ name: 'token.move', tokenId: 'x', to: { col: 0, row: 0 }, input: 'tap' }), 'busy');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  assert.equal(r.session.beginUpload(), null);
  assert.throws(() => r.session.addMap({ pictureId: 'x', widthPx: 1, heightPx: 1 }, 'x'), { code: 'busy' });
  await ok(restoring);

  assert.equal(r.view().campaign.edition, '2014');
  assert.deepEqual([r.view().maps.length, r.view().open.id], [1, mapId], 'the open map is gone');
  assert.deepEqual([r.view().measure, r.view().open.lastAreaChange, r.view().tableView.following], [null, null, 'none']);
  assert.deepEqual(r.view().backups.map((b) => b.reason), ['before-restore', 'made-by-you']);
  const after = r.tableView();
  assert.notEqual(after.map.key, before.map.key);
  assert.equal(after.map.revealed, r.view().open.play?.revealed);
  assert.ok(after.map.tiles.every((id) => id !== null && !before.map.tiles.includes(id)));
  assert.equal(after.tokens.length, 1);
  assert.notEqual(after.tokens[0]?.id, before.tokens[0]?.id);
  await ok(r.dm({ name: 'campaign.edition', edition: '2024' }));
});

test('a restore that fails after the database was opened again starts over from what is there', async (t) => {
  const r = await campaignRig(t);
  const mapId = r.mapId();
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await ok(r.dm({ name: 'campaign.edition', edition: '2014' }));
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 1, row: 1 }));
  await ok(r.dm({ name: 'measure.show', mapId, from: { col: 5, row: 5 }, to: { col: 6, row: 6 } }));
  await ok(r.dm({ name: 'table.follow', on: true, centre: null }));
  const before = r.tableView();
  const { restore } = r.db;
  r.db.restore = async (id) => {
    await restore(id);
    throw new Error('too late');
  };
  await fails(r.dm({ name: 'backup.restore', backupId }), 'save-failed');
  assert.match(r.lines.at(-1) ?? '', /Could not restore the backup: too late/);
  assert.deepEqual([r.view().campaign.edition, r.view().maps[0]?.revealedCount], ['2024', 880]);
  assert.deepEqual([r.view().open.lastAreaChange, r.view().measure, r.view().tableView.following], [null, null, 'none']);
  const { key, tiles } = r.tableView().map;
  assert.notEqual(key, before.map.key);
  assert.ok(tiles.every((id) => id !== null && !before.map.tiles.includes(id)));

  // One that fails before the database was closed forgets nothing.
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 1, row: 1 }));
  r.db.restore = () => Promise.reject(new Error('too early'));
  await r.quiet(() => fails(r.dm({ name: 'backup.restore', backupId }), 'save-failed'));
  assert.ok(r.view().open.lastAreaChange);
  assert.deepEqual(r.lost, []);
});

test('if the restored campaign cannot be read, the app is told and nothing more is written', async (t) => {
  const r = await campaignRig(t);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  const { restore } = r.db;
  r.db.restore = async (id) => {
    await restore(id);
    r.db.sql.exec('PRAGMA ignore_check_constraints = ON; UPDATE campaign SET players_move = 7');
  };
  await fails(r.dm({ name: 'backup.restore', backupId }), 'save-failed');
  assert.equal(r.lost.length, 1);
  assert.ok(r.lost[0] instanceof StorageLost);
  await fails(r.dm({ name: 'campaign.edition', edition: '2014' }), 'busy');
});

test('a restore waits for nobody: uploads and picture jobs refuse it', async (t) => {
  const r = await campaignRig(t);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  const restore = { name: 'backup.restore', backupId } as const;
  const end = r.session.beginUpload();
  await fails(r.dm(restore), 'busy');
  end?.();
  end?.(); // counted once
  let release = (): void => undefined;
  r.images.hold = new Promise((resolve) => { release = resolve; });
  const adding = r.dm({ name: 'map.starter', starterId: 'cave' });
  await fails(r.dm(restore), 'busy');
  release();
  await ok(adding);
  await ok(r.dm(restore));
  assert.equal(r.view().maps.length, 1);
});

test('a table that is told nothing new still answers, and unknown connections are refused', async (t) => {
  const r = await campaignRig(t);
  const stranger = { ...DM, connId: 'gone' };
  await fails(r.session.handle(stranger, { name: 'map.open', mapId: r.mapId() }), 'stale');
  await ok(r.session.handle(TABLE, { name: 'table.status', status: FULL_HD }));
});

// ---- Sound

const HEARS: Command = { name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } };
async function addVideo(r: CampaignRig): Promise<string> {
  return ok(r.dm({ name: 'sound.youtube', url: 'https://youtu.be/M7lc1UVf-VE', text: 'Clip', group: 'music', tags: [], onTable: true }));
}

test('fit ends the video and the load test all sound, before the table hears of them', async (t) => {
  const r = await campaignRig(t);
  await ok(r.table(HEARS));
  const video = await addVideo(r);
  const play = async (): Promise<string> => ok(r.dm({ name: 'sound.play', soundId: video, at: performance.now() }));
  const heard: [string, boolean][] = [];
  r.session.onChange(() => heard.push([r.tableView().activity.kind, r.tableView().sound.video !== null]));

  await play();
  assert.equal(r.view().sound.video?.area?.length, 4);
  await ok(r.dm({ name: 'fit.open' }));
  assert.ok(!heard.some(([kind, hasVideo]) => kind === 'fit' && hasVideo));
  await ok(r.dm({ name: 'fit.cancel' }));
  await play();
  await ok(r.dm({ name: 'test.start', url: null }));
  assert.ok(!heard.some(([kind, hasVideo]) => kind === 'test' && hasVideo));
  assert.equal(r.view().sound.canBringBack, false);
  await fails(r.dm({ name: 'sound.play', soundId: video, at: performance.now() }), 'busy');
  await fails(r.dm({ name: 'sound.volume', group: 'music', volume: 10 }), 'busy');
  await ok(r.table(HEARS));
  await ok(r.dm({ name: 'test.stop' }));
  await play();
});

test('only the table that plays gets a new view when sound changes, and its number never falls', async (t) => {
  const r = await campaignRig(t);
  const guest = { ...TABLE, connId: 't2', clientId: 'guest' };
  const viewOf = (actor: typeof TABLE): TableView => {
    const view = r.session.viewFor(actor);
    assert.ok(view.role === 'table');
    return view;
  };
  await ok(r.table(HEARS));
  r.session.tableJoined(guest.connId, guest.clientId, '192.168.1.31', null);
  const video = await addVideo(r);
  const [first, other] = [r.tableView().rev, JSON.stringify(viewOf(guest))];
  await ok(r.dm({ name: 'sound.play', soundId: video, at: performance.now() }));
  const { rev } = r.tableView();
  assert.ok(rev > first);
  assert.equal(JSON.stringify(viewOf(guest)), other);
  await ok(r.dm({ name: 'campaign.moves', allowed: false }));
  assert.ok(r.tableView().rev > rev && viewOf(guest).rev > rev);

  const before = viewOf(guest).rev;
  r.session.tableLeft(TABLE.connId);
  await ok(r.dm({ name: 'sound.output', to: 'table' }));
  assert.ok(viewOf(guest).sound.video, 'it takes over');
  assert.ok(viewOf(guest).rev > before);
});

test('a full disk is told for sounds too, and nothing half done stays', async (t) => {
  const r = await campaignRig(t);
  const before = r.view().sound;
  r.db.sql.exec('PRAGMA query_only = ON');
  await fails(r.dm({ name: 'sound.volume', group: 'music', volume: 10 }), 'save-failed');
  assert.equal(r.view().storageFailed, true);
  r.db.sql.exec('PRAGMA query_only = OFF');
  assert.deepEqual(r.view().sound, before);
  await ok(r.dm({ name: 'sound.volume', group: 'music', volume: 10 }));
  assert.deepEqual([r.view().sound.volumes.music, r.view().storageFailed], [10, false]);
});
