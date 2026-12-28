/** The rules on the server: their two addresses, and the stat blocks of tokens. */
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createRules } from '../../src/server/rules.ts';
import type { Rules } from '../../src/server/rules.ts';
import type { Command, RulesRef } from '../../src/shared/protocol.ts';
import type { RulesEntry } from '../../src/shared/rules.ts';
import { campaignRig, fails, ok } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { http, join6, scan, startApp, tempDir } from './helpers.ts';

const GOBLIN: RulesEntry = {
  id: 'm-goblin-warrior', kind: 'monster', name: 'Goblin Warrior', line: 'Monster · Challenge 1/4', facts: [['Skills', ['Stealth +6']]],
  body: [{ h: 'Actions' }, { p: [{ b: ['Scimitar.'] }, ' See ', { to: 'c-prone', text: 'Prone' }] }],
  monster: {
    kind: 'Small Fey, Chaotic Neutral', ac: '15', hp: 10, dice: '3d6', speed: '30 ft.', initiative: 2,
    abilities: [8, 15, 10, 10, 8, 8], size: 'small', art: 'goblin',
  },
};
const PRONE: RulesEntry = { id: 'c-prone', kind: 'condition', name: 'Prone', line: 'Condition', facts: [], body: [{ list: [['<script>']] }] };
const book = (entries: unknown[], extra: object = {}): string => JSON.stringify({ version: 1, edition: '2024', entries, ...extra });

async function written(t: TestContext, text: string | null): Promise<{ rules: Rules; dir: string; lines: string[] }> {
  const dir = await tempDir(t);
  if (text !== null) await writeFile(join(dir, '2024.json'), text);
  const lines: string[] = [];
  return { rules: createRules({ dir, log: (line) => lines.push(line) }), dir, lines };
}

test('a missing or broken file gives nothing, says so, and is read again at the next request', async (t) => {
  const { monster } = GOBLIN;
  const broken = [
    null, '', '{', '[]', book([GOBLIN], { version: 2 }), book([GOBLIN], { edition: '2014' }), book([null]),
    book([{ ...GOBLIN, id: '../x' }]), book([{ ...GOBLIN, kind: 'trap' }]), book([{ ...GOBLIN, monster: undefined }]),
    book([{ ...PRONE, monster }]), book([{ ...GOBLIN, monster: { ...monster, initiative: 21 } }]),
    book([{ ...GOBLIN, monster: { ...monster, hp: 0 } }]), book([{ ...GOBLIN, monster: { ...monster, size: 'wide' } }]),
    book([{ ...PRONE, facts: [['a']] }]), book([{ ...PRONE, body: [{ p: 'text' }] }]), book([{ ...PRONE, body: [{ html: 'x' }] }]),
    book([{ ...PRONE, body: [{ p: [{ b: [1] }] }] }]), book([{ ...PRONE, body: [{ table: { name: '', head: [], rows: [[1]] } }] }]),
  ];
  for (const text of broken) {
    const { rules, lines } = await written(t, text);
    assert.equal(await rules.index('2024'), null, text ?? 'missing');
    assert.equal(await rules.entry({ edition: '2024', id: GOBLIN.id }), null);
    assert.equal(lines.length, 2);
    assert.match(lines[0] ?? '', /^Could not read the 2024 rules: /);
  }
  const { rules, dir } = await written(t, null);
  assert.equal(await rules.index('2024'), null);
  await writeFile(join(dir, '2024.json'), book([GOBLIN, PRONE]));
  assert.deepEqual((await rules.index('2024'))?.index, {
    edition: '2024', rows: [[GOBLIN.id, 'Goblin Warrior', 'monster', GOBLIN.line], ['c-prone', 'Prone', 'condition', 'Condition']],
  });
  await rm(join(dir, '2024.json'));
  assert.deepEqual(await rules.entry({ edition: '2024', id: 'c-prone' }), PRONE, 'kept in memory');
  assert.equal(await rules.entry({ edition: '2014', id: 'c-prone' }), null);
});

test('the DM gets the index with an ETag and each entry; anybody else gets what an unknown address gives', async (t) => {
  const app = await startApp(t);
  const dir = join(app.dir, 'assets', 'rules');
  await mkdir(dir);
  await writeFile(join(dir, '2024.json'), book([GOBLIN, PRONE]));
  const cookie = await join6(app.port);
  const get = (path: string, headers: Record<string, string> = { cookie }) => http(app.port, 'GET', path, { headers });

  const index = await get('/api/rules/2024');
  assert.deepEqual([index.status, index.headers['content-type'], index.headers['cache-control']], [200, 'application/json', 'no-cache']);
  assert.equal(JSON.parse(index.body).rows.length, 2);
  const again = await get('/api/rules/2024', { cookie, 'if-none-match': String(index.headers.etag) });
  assert.deepEqual([again.status, again.body], [304, '']);
  const entry = await get('/api/rules/2024/m-goblin-warrior');
  assert.deepEqual([entry.status, JSON.parse(entry.body)], [200, GOBLIN]);

  assert.equal((await get('/api/rules/2014')).status, 503, 'no file');
  assert.equal((await get('/api/rules/2014/m-goblin')).status, 503);
  for (const path of ['/api/rules/', '/api/rules/2020', '/api/rules/2024/', '/api/rules/2024/m-x', '/api/rules/2024/..%2f2014', '/api/rules/2024/A']) {
    const reply = await get(path);
    assert.deepEqual([reply.status, reply.body], [404, 'Not found'], path);
  }
  const origin = `http://127.0.0.1:${app.port}`;
  assert.equal((await http(app.port, 'POST', '/api/rules/2024', { headers: { cookie, origin } })).status, 405);

  const phone = await scan(app.port);
  for (const headers of [{ cookie: '' }, { cookie: phone }, { cookie: 'dmtk=x' }]) {
    const unknown = await get('/api/nothing', headers);
    for (const path of ['/api/rules/2024', '/api/rules/2014', '/api/rules/2024/c-prone']) {
      const reply = await get(path, headers);
      const { date: _a, ...got } = reply.headers;
      const { date: _b, ...wanted } = unknown.headers;
      assert.deepEqual([reply.status, reply.body, got], [404, unknown.body, wanted], path);
    }
  }
});

const REF: RulesRef = { edition: '2024', id: 'm-goblin-warrior' };
const OLD: RulesRef = { edition: '2014', id: 'm-goblin' };
const entries: [RulesRef, RulesEntry][] = [
  [REF, GOBLIN], [OLD, { ...GOBLIN, id: 'm-goblin' }], [{ edition: '2024', id: 'c-prone' }, PRONE],
];
const FAKE: Rules = {
  index: async () => null,
  entry: async (ref) => entries.find(([at]) => at.edition === ref.edition && at.id === ref.id)?.[1] ?? null,
};
const rig = (t: TestContext): Promise<CampaignRig> => campaignRig(t, undefined, {}, { rules: FAKE });
const goblins = (r: CampaignRig, o: Partial<Extract<Command, { name: 'token.add' }>> = {}): Command => ({
  name: 'token.add', mapId: r.mapId(), kind: 'monster', art: 'goblin', text: 'Goblin', label: '', size: 'small', count: 3,
  near: { col: 5, row: 5 }, hp: 12, rules: REF, player: null, ...o,
});

test('monsters added from the rules have the hit points that were sent and the modifier of the entry', async (t) => {
  const r = await rig(t);
  await r.quiet(() => ok(r.dm(goblins(r))));
  const added = r.view().open.tokens.map((x) => [x.name, x.shown, x.hp?.max, x.modifier, x.rules]);
  assert.deepEqual(added, ['Goblin 1', 'Goblin 2', 'Goblin 3'].map((name) => [name, false, 12, 2, REF]));
  await ok(r.dm(goblins(r, { count: 1, text: 'Untracked', hp: null })));
  const last = r.view().open.tokens.at(-1);
  assert.deepEqual([last?.name, last?.hp, last?.modifier], ['Untracked', null, 2]);

  for (const id of ['m-nobody', 'c-prone']) await fails(r.dm(goblins(r, { rules: { edition: '2024', id } })), 'unknown-rules');
  assert.equal(r.view().open.tokens.length, 4, 'nothing was added');
  assert.ok(!JSON.stringify(r.tableView()).includes('goblin-warrior'));
});

test('a stat block goes to the same monsters on this map, and changes nothing else', async (t) => {
  const r = await rig(t);
  await ok(r.dm(goblins(r, { rules: null })));
  await r.add({ kind: 'monster', name: 'Goblin Boss 1' });
  await r.add({ kind: 'player', name: 'Goblin 9' });
  const first = r.mapId();
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.dm(goblins(r, { rules: null })));
  await ok(r.dm({ name: 'map.open', mapId: first }));
  const [one] = r.view().open.tokens;
  assert.ok(one);
  const tokens = () => r.view().open.tokens.map((x) => [x.name, x.rules, x.hp?.max ?? null, x.modifier]);
  const before = tokens();

  await r.quiet(async () => {
    assert.deepEqual(await r.dm({ name: 'token.rules', tokenId: one.id, rules: OLD }), { ok: true, count: 3 });
  });
  assert.deepEqual(tokens(), before.map(([name, rules, hp, modifier]) =>
    [name, /^Goblin [123]$/.test(String(name)) ? OLD : rules, hp, modifier]));

  await ok(r.dm({ name: 'map.open', mapId: cave }));
  assert.ok(r.view().open.tokens.every((x) => x.rules === null), 'not on the other map');
  await fails(r.dm({ name: 'token.rules', tokenId: one.id, rules: REF }), 'unknown-token');
  await ok(r.dm({ name: 'map.open', mapId: first }));
  const player = r.view().open.tokens.find((x) => x.kind === 'player') ?? assert.fail('no player');
  await fails(r.dm({ name: 'token.rules', tokenId: player.id, rules: REF }), 'not-allowed');
  await fails(r.dm({ name: 'token.rules', tokenId: one.id, rules: { edition: '2014', id: 'm-goblin-warrior' } }), 'unknown-rules');
  await fails(r.dm({ name: 'token.rules', tokenId: one.id, rules: { edition: '2024', id: 'c-prone' } }), 'unknown-rules');
});
