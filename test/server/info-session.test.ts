/** Hit points and handouts in the session. */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Hp } from '../../src/shared/protocol.ts';
import { campaignRig, fails, FULL_HD, ok, TABLE } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';

const target = (id: string, half = false): { id: string; half: boolean } => ({ id, half });
const hpOf = (r: CampaignRig, id: string): Hp | null => r.token(id).hp;

test('hit points of several tokens change and go back together', async (t) => {
  const r = await campaignRig(t);
  const a = await r.add({ kind: 'monster', name: 'A', hp: 30 });
  const b = await r.add({ kind: 'monster', name: 'B', hp: 30 });
  const none = await r.add({ name: 'Kira' });
  assert.deepEqual([a.hp, a.lastHpChange, none.hp], [{ now: 30, max: 30, temp: 0 }, null, null]);
  await ok(r.dm({ name: 'hp.change', what: 'temp', amount: 4, targets: [target(b.id)] }));
  const id = await ok(r.dm({
    name: 'hp.change', what: 'damage', amount: 9, targets: [target(a.id), target(b.id, true), target(none.id)],
  }));
  assert.deepEqual([hpOf(r, a.id)?.now, hpOf(r, b.id), hpOf(r, none.id)], [21, { now: 30, max: 30, temp: 0 }, null]);
  assert.deepEqual(r.token(b.id).lastHpChange, { id, what: 'damage', amount: 9, half: true, fromTemp: 4 });
  assert.equal(r.token(none.id).lastHpChange, null, 'left out');
  await fails(r.dm({ name: 'hp.change', what: 'heal', amount: 1, targets: [target(none.id)] }), 'no-hp');
  await fails(r.dm({ name: 'hp.change', what: 'damage', amount: 5, targets: [target(a.id), target('none')] }), 'unknown-token');
  assert.equal(hpOf(r, a.id)?.now, 21, 'nothing changed');

  await ok(r.dm({ name: 'hp.change', what: 'heal', amount: 1, targets: [target(a.id)] }));
  assert.deepEqual(await r.dm({ name: 'hp.undo', changeId: id }), { ok: true, count: 1 }, 'the newer change stays');
  assert.deepEqual([hpOf(r, a.id)?.now, hpOf(r, b.id)], [22, { now: 30, max: 30, temp: 4 }]);
  await fails(r.dm({ name: 'hp.undo', changeId: id }), 'stale');

  const max = await ok(r.dm({ name: 'hp.change', what: 'max', amount: 12, targets: [target(none.id), target(a.id)] }));
  assert.deepEqual([hpOf(r, none.id), hpOf(r, a.id)], [{ now: 12, max: 12, temp: 0 }, { now: 12, max: 12, temp: 0 }]);
  await ok(r.dm({ name: 'token.delete', tokenId: a.id }));
  assert.deepEqual(await r.dm({ name: 'hp.undo', changeId: max }), { ok: true, count: 1 });
  assert.equal(hpOf(r, none.id), null);
  const last = await ok(r.dm({ name: 'hp.change', what: 'damage', amount: 1, targets: [target(b.id)] }));
  await ok(r.dm({ name: 'token.delete', tokenId: b.id }));
  await fails(r.dm({ name: 'hp.undo', changeId: last }), 'stale');
});

test('200 tokens in one change', async (t) => {
  const r = await campaignRig(t);
  for (let i = 0; i < 10; i += 1) {
    await ok(r.dm({
      name: 'token.add', mapId: r.mapId(), kind: 'monster', art: 'rat', text: `Rat ${i}`, label: '', size: 'tiny', count: 20,
      near: { col: 5, row: 5 }, hp: 9, rules: null, player: null,
    }));
  }
  const { tokens } = r.view().open;
  const id = await ok(r.dm({ name: 'hp.change', what: 'damage', amount: 5, targets: tokens.map((x, i) => target(x.id, i % 2 === 1)) }));
  assert.deepEqual(new Set(r.view().open.tokens.map((x, i) => `${i % 2} ${x.hp?.now}`)), new Set(['0 4', '1 7']));
  assert.deepEqual(await r.dm({ name: 'hp.undo', changeId: id }), { ok: true, count: 200 });
  assert.ok(r.view().open.tokens.every((x) => x.hp?.now === 9 && x.lastHpChange === null));
});

test('a restore clears the undo', async (t) => {
  const r = await campaignRig(t);
  const { id } = await r.add({ hp: 10 });
  const changeId = await ok(r.dm({ name: 'hp.change', what: 'damage', amount: 4, targets: [target(id)] }));
  await ok(r.dm({ name: 'backup.restore', backupId: await ok(r.dm({ name: 'backup.make' })) }));
  assert.deepEqual([hpOf(r, id)?.now, r.token(id).lastHpChange], [6, null]);
  await fails(r.dm({ name: 'hp.undo', changeId }), 'stale');
});

test('the table hears of hit points only as the word Bloodied, of visible tokens, while the setting is on', async (t) => {
  const r = await campaignRig(t);
  const { id } = await r.add({ hp: 10 });
  const hidden = await r.add({ kind: 'monster', name: 'spy', hp: 10 });
  const change = (what: 'damage' | 'heal', amount: number, tokenId = id): Promise<string> =>
    ok(r.dm({ name: 'hp.change', what, amount, targets: [target(tokenId)] }));
  const words = (): boolean[] => r.tableView().tokens.map((x) => x.bloodied);
  await r.quiet(async () => {
    await change('damage', 7);
    await change('heal', 1);
  });
  await ok(r.dm({ name: 'campaign.bloodied', shown: true }));
  assert.equal(r.view().campaign.showBloodied, true);
  assert.deepEqual(words(), [true]);
  await r.quiet(async () => {
    await change('damage', 9);
    await change('damage', 9, hidden.id);
    await change('heal', 5);
  });
  await change('heal', 1);
  assert.deepEqual(words(), [false]);
  await change('damage', 1);
  await ok(r.dm({ name: 'campaign.bloodied', shown: false }));
  assert.deepEqual(words(), [false]);
});

// ---- Handouts

const textHandout = (r: CampaignRig, text = 'Letter', body = 'Come at once.'): Promise<string> =>
  ok(r.dm({ name: 'handout.text', text, body }));
async function pictureHandout(r: CampaignRig, name = 'Portrait'): Promise<{ id: string; pictureId: string }> {
  const picture = await r.images.prepare('photo.jpg', undefined, 'handout');
  return { id: r.session.addHandout({ name, picture }), pictureId: picture.pictureId };
}

test('a text is added, edited and shown; the table gets no name', async (t) => {
  const r = await campaignRig(t);
  let id = '';
  await r.quiet(async () => {
    id = await textHandout(r);
  });
  await fails(r.dm({ name: 'handout.text', text: 'x', body: '' }), 'bad-text');
  await fails(r.dm({ name: 'handout.text', text: 'x', body: ' \n ' }), 'bad-text');
  const row = (): ReturnType<typeof r.session.handouts>['rows'][number] | undefined => r.session.handouts().rows[0];
  const version = row()?.text?.version ?? '';
  const list = r.view().handouts.list;
  await ok(r.dm({ name: 'handout.show', handoutId: id }));
  const { handout } = r.tableView();
  assert.deepEqual(handout, { id: handout?.id, kind: 'text', text: 'Come at once.' });
  assert.notEqual(handout?.id, id);
  assert.equal(r.session.handoutPicture(handout?.id ?? ''), null, 'a text has no picture');
  assert.ok(!JSON.stringify(r.tableView()).includes('Letter'));
  await ok(r.dm({ name: 'handout.edit', handoutId: id, text: 'Old letter', body: 'Do not come.', base: version }));
  assert.deepEqual(r.tableView().handout, { id: handout?.id, kind: 'text', text: 'Do not come.' }, 'the same address');
  assert.equal(r.view().handouts.up?.name, 'Old letter');
  assert.notEqual(r.view().handouts.list, list);
  await fails(r.dm({ name: 'handout.edit', handoutId: id, text: 'x', body: 'x', base: version }), 'stale');
  // Sent again after a lost answer.
  const second = row()?.text?.version;
  await ok(r.dm({ name: 'handout.edit', handoutId: id, text: 'Old letter', body: 'Do not come.', base: version }));
  assert.deepEqual(row()?.text, { body: 'Do not come.', version: second });
  await fails(r.dm({ name: 'handout.edit', handoutId: id, text: 'x', body: null, base: null }), 'not-allowed');
  await fails(r.dm({ name: 'handout.edit', handoutId: id, text: 'x', body: ' ', base: row()?.text?.version ?? '' }), 'bad-text');
  await fails(r.dm({ name: 'handout.turn', handoutId: id, turn: 90 }), 'not-allowed');
  await ok(r.dm({ name: 'handout.delete', handoutId: id }));
  assert.deepEqual([r.tableView().handout, r.view().handouts.up], [null, null]);
  for (const name of ['handout.show', 'handout.delete'] as const) await fails(r.dm({ name, handoutId: id }), 'unknown-handout');
});

test('a picture: its address lives while it is up, and the pictures of the DM are found', async (t) => {
  const r = await campaignRig(t);
  const { id, pictureId } = await pictureHandout(r);
  assert.equal(r.session.isLivePicture(pictureId), true);
  await ok(r.dm({ name: 'handout.turn', handoutId: id, turn: 90 }));
  await ok(r.dm({ name: 'handout.show', handoutId: id }));
  const first = r.tableView().handout;
  assert.deepEqual(first, { id: first?.id, kind: 'picture', w: 2000, h: 1100, turn: 90 });
  assert.equal(r.session.handoutPicture(first?.id ?? '')?.toString(), 'photo.jpg');
  await ok(r.dm({ name: 'handout.turn', handoutId: id, turn: 180 }));
  assert.deepEqual(r.tableView().handout, { ...first, turn: 180 });
  await ok(r.dm({ name: 'handout.show', handoutId: id })); // try again
  const second = r.tableView().handout?.id ?? '';
  assert.notEqual(second, first?.id);
  assert.equal(r.session.handoutPicture(first?.id ?? ''), null);
  const letter = await textHandout(r);
  await fails(r.dm({ name: 'handout.hide', handoutId: letter }), 'stale');
  await ok(r.dm({ name: 'handout.hide', handoutId: id }));
  assert.equal(r.session.handoutPicture(second), null);
  await r.quiet(() => ok(r.dm({ name: 'handout.hide', handoutId: id })));
  await rm(join(r.dataDir, 'pictures', pictureId), { recursive: true });
  await fails(r.dm({ name: 'handout.show', handoutId: id }), 'file-missing');
});

test('a show that is still loading gives way to a later show, a hide, a deletion, fit, and stops a restore', async (t) => {
  const r = await campaignRig(t);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  const { id } = await pictureHandout(r);
  const letter = await textHandout(r);
  /** Starts to show the picture, does something else meanwhile, and lets it finish. */
  async function during(work: () => Promise<unknown>): Promise<unknown> {
    let release = (): void => undefined;
    r.images.hold = new Promise((resolve) => { release = resolve; });
    const shown = r.dm({ name: 'handout.show', handoutId: id });
    await work();
    release();
    r.images.hold = null;
    return shown;
  }
  const stale = { ok: false, error: 'stale' };
  assert.deepEqual(await during(() => ok(r.dm({ name: 'handout.show', handoutId: letter }))), stale);
  assert.equal(r.view().handouts.up?.name, 'Letter', 'the later one stays');
  assert.deepEqual(await during(() => ok(r.dm({ name: 'handout.hide', handoutId: letter }))), stale);
  assert.equal(r.tableView().handout, null);
  assert.deepEqual(await during(() => fails(r.dm({ name: 'backup.restore', backupId }), 'busy')), { ok: true });
  assert.deepEqual(await during(() => ok(r.dm({ name: 'fit.open' }))), { ok: false, error: 'busy' });
  assert.equal(r.tableView().handout, null, 'fit took the one before down');
  await fails(r.dm({ name: 'handout.show', handoutId: letter }), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
  assert.deepEqual(await during(async () => {
    await ok(r.dm({ name: 'fit.open' }));
    await ok(r.dm({ name: 'fit.cancel' }));
  }), stale);
  assert.deepEqual(await during(() => ok(r.dm({ name: 'handout.delete', handoutId: id }))), stale);
});

test('a restore takes the handout down, brings the rows back and keeps their files', async (t) => {
  const r = await campaignRig(t);
  const { id, pictureId } = await pictureHandout(r);
  const backupId = await ok(r.dm({ name: 'backup.make' }));
  await ok(r.dm({ name: 'handout.delete', handoutId: id }));
  assert.equal(r.session.isLivePicture(pictureId), false);
  assert.ok(r.db.filesInUse()?.pictureIds.has(pictureId), 'a backup names it');
  await ok(r.dm({ name: 'handout.show', handoutId: await textHandout(r) }));
  const address = r.tableView().handout?.id;
  assert.ok(address);
  const { list } = r.view().handouts;
  await rm(join(r.dataDir, 'pictures', pictureId), { recursive: true }); // missing pictures do not stop it
  await ok(r.dm({ name: 'backup.restore', backupId }));
  assert.equal(r.tableView().handout, null);
  assert.deepEqual(r.session.handouts().rows.map((row) => row.name), ['Portrait']);
  assert.notEqual(r.view().handouts.list, list);
});

test('no more than 200 handouts', async (t) => {
  const r = await campaignRig(t);
  r.db.change((sql) => {
    const add = sql.prepare(`INSERT INTO handout (id, campaign_id, created_at, name, version, body)
      SELECT ?, id, ?, 'x', ?, 'x' FROM campaign`);
    for (let i = 0; i < 199; i += 1) add.run(String(i).padStart(22, '0'), `2020 ${i}`, String(i).padStart(22, 'v'));
  });
  assert.equal(r.session.canAddHandout(), true);
  await textHandout(r, 'Last');
  assert.equal(r.session.canAddHandout(), false);
  assert.equal(r.session.handouts().rows[0]?.name, 'Last', 'newest first');
  await fails(r.dm({ name: 'handout.text', text: 'x', body: 'x' }), 'limit');
});

test('the DM reads how the tables are doing, and no table is told', async (t) => {
  const r = await campaignRig(t);
  const id = await textHandout(r);
  const up = (): string | undefined => r.view().handouts.up?.state;
  await ok(r.dm({ name: 'handout.show', handoutId: id }));
  assert.equal(up(), 'loading');
  const address = r.tableView().handout?.id ?? '';
  const say = async (state: 'loading' | 'shown' | 'failed', at = address, actor = TABLE): Promise<number> => {
    r.heard.length = 0;
    const { rev } = r.tableView();
    await ok(r.session.handle(actor, { name: 'table.status', status: { ...FULL_HD, handout: { id: at, state } } }));
    assert.equal(r.tableView().rev, rev);
    assert.ok(r.heard.every((urgency) => urgency === 'soon'));
    return r.heard.length;
  };
  assert.equal(await say('failed', 'A'.repeat(22)), 0, 'another address');
  assert.equal(r.view().table?.handout, null, 'nothing of it is kept');
  assert.equal(await say('loading'), 0);
  assert.equal(await say('shown'), 1);
  assert.equal(up(), 'shown');
  const guest = { ...TABLE, connId: 't2', clientId: 'guest' };
  r.session.tableJoined(guest.connId, guest.clientId, '192.168.1.31', null);
  assert.equal(up(), 'loading');
  assert.equal(await say('failed', address, guest), 1);
  assert.equal(up(), 'failed');
  r.session.tableLeft(guest.connId);
  assert.equal(up(), 'shown');
  r.session.tableLeft(TABLE.connId);
  assert.equal(up(), 'waiting');
});
