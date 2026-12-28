/** How the session wires up rules, portraits, scenes and campaign files. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { SessionOptions } from '../../src/server/session.ts';
import type { Command, DmView, Result } from '../../src/shared/protocol.ts';
import { campaignRig, DM, DM2, fails, ok } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { startApp } from './helpers.ts';

test('the view says who is on each map', async (t) => {
  const r = await campaignRig(t);
  const first = r.mapId();
  await r.add({ name: 'Tom' });
  await r.add({ name: 'Kira' });
  const goblin = await r.add({ kind: 'monster', name: 'Goblin' });
  await r.add({ kind: 'monster', name: 'Orc' });
  await ok(r.dm({ name: 'token.shown', tokenId: goblin.id, shown: true }));
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  const who = (id: string): unknown => {
    const map = r.view().maps.find((m) => m.id === id);
    return [map?.players, map?.monsters, map?.monstersShown];
  };
  assert.deepEqual(who(first), [['Tom', 'Kira'], 2, 1]);
  assert.deepEqual(who(cave), [[], 0, 0]);
  // Counted for a map that nobody has open, too.
  r.session.dmJoined(DM2.connId, DM2.clientId);
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.dm2({ name: 'token.takeOff', mapId: first, tokenId: r.view(DM2).open.tokens[0]?.id ?? '' }));
  assert.deepEqual(who(first), [['Kira'], 2, 1]);
});

test('without rules, details, scenes or a file, nothing is there and nothing changes', async (t) => {
  const r = await campaignRig(t);
  const kira = await r.add();
  assert.deepEqual([kira.rules, kira.portrait], [null, 'none']);
  const { characters, scenes, importing } = r.view();
  assert.deepEqual([characters, scenes, importing], [[], { list: [], started: null }, null]);
  await fails(r.dm({ name: 'token.rules', tokenId: kira.id, rules: { edition: '2024', id: 'm-goblin' } }), 'unknown-rules');
  await fails(r.dm({ name: 'campaign.import', importId: 'none' }), 'unknown-import');
  assert.deepEqual(await r.dm({ name: 'campaign.import-forget', importId: 'none' }), { ok: true });
  assert.equal(r.view().open.tokens.length, 1);
});

test('a portrait shows for the DM under its own path and for players under its address, or not at all', async (t) => {
  const portraitId = 'P'.repeat(22);
  let isThere = true;
  const r = await campaignRig(t, undefined, {}, {
    portraits: {
      sync: async () => false, get: () => null, forgetAll: () => undefined,
      artFor: (id) => (isThere && id === portraitId ? 'portrait/address' : null),
      state: () => (isThere ? 'ok' : 'missing'),
    },
  });
  const kira = await r.add();
  assert.equal(r.session.isLivePicture(portraitId), false);
  r.db.change((sql) => sql.prepare('UPDATE token SET portrait_id = ?').run(portraitId));
  await ok(r.dm({ name: 'token.condition', tokenId: kira.id, condition: 'prone', on: true }));
  const seen = (): unknown => [r.token(kira.id).art, r.token(kira.id).portrait, r.tableView().tokens[0]?.art];
  assert.deepEqual(seen(), [`pictures/${portraitId}/picture.jpg`, 'ok', 'portrait/address']);
  assert.equal(r.session.isLivePicture(portraitId), true);
  assert.ok(!JSON.stringify(r.tableView()).includes(portraitId));
  isThere = false;
  await ok(r.dm({ name: 'token.condition', tokenId: kira.id, condition: 'prone', on: false }));
  assert.deepEqual(seen(), ['goblin', 'missing', 'goblin']);
});

type Imports = SessionOptions['imports'];
async function importRig(t: TestContext, replace: Imports['replace']): Promise<CampaignRig> {
  return campaignRig(t, undefined, {}, { imports: { has: (id) => id === 'file', forget: async () => undefined, replace } });
}

test('during an import all changes are refused and the DM sees how far it is; then the new campaign is read', async (t) => {
  let during: unknown = null;
  const r = await importRig(t, async (_id, onPercent) => {
    onPercent(40);
    const other: Result = await r.dm({ name: 'campaign.moves', allowed: false });
    during = [r.view().importing, other, r.session.beginUpload(), r.session.whyNoImport()];
    const { id } = await r.db.backup('made-by-you');
    r.db.change((sql) => sql.exec("UPDATE campaign SET edition = '2014'"));
    await r.db.restore(id);
    return { ok: true, count: 3 };
  });
  await ok(r.dm({ name: 'campaign.bloodied', shown: true }));
  assert.equal(r.session.whyNoImport(), null);
  const views: DmView['importing'][] = [];
  r.session.onChange(() => views.push(r.view().importing));
  assert.deepEqual(await r.dm({ name: 'campaign.import', importId: 'file' }), { ok: true, count: 3 });
  assert.deepEqual(during, [{ importId: 'file', percent: 40, cancelled: false }, { ok: false, error: 'busy' }, null, 'busy']);
  assert.deepEqual([views[0], views.at(-1)], [{ importId: 'file', percent: 0, cancelled: false }, null]);
  assert.deepEqual(r.view().campaign, { edition: '2024', playersMayMove: true, showBloodied: true });
  await ok(r.dm({ name: 'campaign.moves', allowed: false }));
});

test('any DM device can stop an import, and all see that it was told to', async (t) => {
  const seen: DmView['importing'][] = [];
  const r = await importRig(t, async (_id, onPercent) => {
    onPercent(40);
    const { importId } = r.view(DM2).importing ?? {};
    await ok(r.dm2({ name: 'campaign.import-forget', importId: 'another' }));
    seen.push(r.view().importing);
    await ok(r.dm2({ name: 'campaign.import-forget', importId: importId ?? '' }));
    onPercent(50);
    seen.push(r.view().importing);
    return { ok: false, error: 'import-failed' };
  });
  r.session.dmJoined(DM2.connId, DM2.clientId);
  await fails(r.dm({ name: 'campaign.import', importId: 'file' }), 'import-failed');
  assert.deepEqual(seen, [{ importId: 'file', percent: 40, cancelled: false }, { importId: 'file', percent: 50, cancelled: true }]);
  assert.equal(r.view().importing, null);
});

test('an import that is refused or fails leaves the campaign, and one is not begun while something else runs', async (t) => {
  let answer = async (): Promise<Result> => ({ ok: false, error: 'no-space' });
  const r = await importRig(t, () => answer());
  const start: Command = { name: 'campaign.import', importId: 'file' };
  await fails(r.dm(start), 'no-space');
  answer = async () => {
    throw new Error('broken');
  };
  await fails(r.dm(start), 'import-failed');
  assert.equal(r.view().importing, null);
  assert.ok(r.lines.some((line) => line.includes('Could not import the campaign: broken')));

  const end = r.session.beginUpload();
  await fails(r.dm(start), 'busy');
  end?.();
  await ok(r.dm({ name: 'table.lock', locked: true }));
  assert.equal(r.session.whyNoImport(), 'table-locked');
  await fails(r.dm(start), 'table-locked');
  await ok(r.dm({ name: 'table.lock', locked: false }));
  assert.equal(r.session.viewFor(DM).role, 'dm');
});

test('without space for an import, the handout stays up and the music plays on; the campaign has a new key only when it was replaced', async (t) => {
  let work: Imports['replace'] = async () => ({ ok: false, error: 'no-space' });
  const r = await importRig(t, (...args) => work(...args));
  const key = r.view().campaignKey;
  const note = await ok(r.dm({ name: 'handout.text', text: 'Letter', body: 'Dear all' }));
  await ok(r.dm({ name: 'handout.show', handoutId: note }));
  const interrupted = r.tableView().handout?.id;
  await fails(r.dm({ name: 'campaign.import', importId: 'file' }), 'no-space');
  assert.equal(r.tableView().handout?.id, interrupted);
  work = async (_id, _onPercent, onStart) => {
    onStart?.();
    return { ok: false, error: 'backup-failed' };
  };
  await fails(r.dm({ name: 'campaign.import', importId: 'file' }), 'backup-failed');
  assert.deepEqual([r.tableView().handout, r.view().campaignKey], [null, key]);
  await ok(r.dm({ name: 'backup.restore', backupId: await ok(r.dm({ name: 'backup.make' })) }));
  assert.notEqual(r.view().campaignKey, key);
});

test('the initiative of a player of the fight is there with another map open', async (t) => {
  const r = await campaignRig(t);
  const { id } = await r.add({ name: 'Tom' });
  await ok(r.dm({ name: 'fight.make', mapId: r.mapId(), groups: [{ tokenIds: [id], score: 12, modifier: 3 }], lines: [] }));
  await ok(r.dm({ name: 'map.open', mapId: await ok(r.dm({ name: 'map.starter', starterId: 'cave' })) }));
  assert.equal(r.view().open.tokens.length, 0);
  assert.equal(r.view().fight?.entries[0]?.token?.modifier, 3);
});

test('without a sign-in, the new addresses look like any unknown one', async (t) => {
  const { port } = await startApp(t);
  for (const path of ['/api/rules/2024', '/portrait/x', '/api/campaign-file/info', '/nothing']) {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.deepEqual([answer.status, await answer.text()], [404, 'Not found'], path);
  }
});
