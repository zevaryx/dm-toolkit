/** Attacks on phase 6 without a page: a campaign that came about by chance, with odd names, and the text of the rules. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../../src/server/app.ts';
import { cleanName } from '../../src/shared/parse.ts';
import type { Command } from '../../src/shared/protocol.ts';
import type { RulesEntry } from '../../src/shared/rules.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { DmClient } from '../e2e/dm-client.ts';
import { unpackFile } from './campaign-file-rig.ts';
import { atEnd, CODE, fakePages, tempDir } from './helpers.ts';

const ODD = ['Kira', '👨‍👩‍👧‍👦👨‍👩‍👧', 'שלום עולם', '\u202eevil', '"O\'Neil"', '<b>x</b>', '&lt;script&', 'e\u0301'.repeat(6), 'a\u200fb',
  '\ufeffx', '%s\\n', "'; DROP", 'Ko 7', 'W'.repeat(60), '🐉'.repeat(60), 'a  b', 'مرحبا بالعالم'];

async function open(t: TestContext): Promise<DmClient> {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  const app = await createApp({ port: 0, host: '127.0.0.1', joinCode: CODE, dataDir: join(root, 'data'), webDir, log: () => undefined });
  atEnd(t, () => app.close());
  const dm = await joinAsClient(`http://127.0.0.1:${app.port}`, CODE);
  atEnd(t, () => dm.close());
  return dm;
}
async function post(dm: DmClient, path: string, body: Uint8Array<ArrayBuffer> | string = ''): Promise<Response> {
  const reply = await fetch(`${dm.url}${path}`, { method: 'POST', headers: { origin: dm.url, cookie: dm.cookie }, body });
  assert.equal(reply.status, 200, path);
  return reply;
}
/** The rows of an export, with each random id replaced by its place of first appearance. */
function rowsOf(file: Buffer): string {
  const names = new Map<string, string>();
  return JSON.stringify(unpackFile(file).header.tables).replace(/(?<=")[A-Za-z0-9_-]{22}(?=\\?")/g, (id) => {
    const name = names.get(id) ?? `id ${names.size}`;
    names.set(id, name);
    return name;
  });
}

for (const seed of [1, 2]) {
  test(`whatever a DM did, with odd names, an export of it is taken by another app and is the same there (${seed})`, { timeout: 60_000 }, async (t) => {
    const [from, to] = [await open(t), await open(t)];
    let state = seed * 7919;
    const below = (n: number): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * n);
    };
    const pick = <T>(all: readonly T[]): T | undefined => all[below(all.length)];
    const name = (max: number): string => cleanName([...pick(ODD) ?? ''].slice(0, max).join(''), max) ?? 'X';
    await from.starterMap('cave');
    await from.starterMap('temple', false);

    const score = (): number | null => (below(3) === 0 ? null : 1 + below(30));
    function next(): Command {
      const { open: { id: mapId, tokens }, maps, scenes, fight } = from.view();
      const near = { col: below(20), row: below(12) };
      const tokenId = pick(tokens)?.id ?? mapId;
      const anyMap = pick(maps)?.id ?? mapId;
      const sceneId = pick(scenes.list)?.id ?? mapId;
      const fields = { text: name(60), mapId: anyMap, handoutId: null, sound: null };
      const seen = { round: fight?.round || 1, entryId: fight?.turnId ?? mapId };
      const add = { name: 'token.add', mapId, near, hp: score() } as const;
      const all: Command[] = [
        { name: 'map.open', mapId: anyMap }, { name: 'map.rename', mapId: anyMap, text: name(60) }, { name: 'table.show', mapId: anyMap },
        {
          ...add, kind: 'player', art: 'ranger', text: name(12), label: '', size: 'medium', count: 1, rules: null,
          player: {
            modifier: below(31) - 10, portraitId: null, details: {
              fullName: name(100), classLevel: name(60), ac: score(), speed: name(40), passive: score(),
              abilities: { str: score(), dex: score(), con: score(), int: score(), wis: score(), cha: score() },
            },
          },
        },
        { ...add, kind: 'monster', art: 'goblin', text: name(37), label: name(9), size: 'huge', count: 2, rules: { edition: '2014', id: 'm-wolf' }, player: null },
        { name: 'token.edit', tokenId, text: name(12), label: name(12), size: 'large' }, { name: 'token.delete', tokenId },
        { name: 'token.condition', tokenId, condition: 'prone', on: true }, { name: 'token.place', mapId, near },
        { name: 'scene.add', ...fields }, { name: 'scene.edit', sceneId, ...fields }, { name: 'scene.move', sceneId, beforeId: null },
        { name: 'scene.delete', sceneId }, { name: 'scene.start', sceneId, leaveFight: fight?.id ?? null }, { name: 'scene.start', sceneId, leaveFight: null },
        { name: 'scene.undo', startId: scenes.started?.id ?? mapId }, { name: 'handout.text', text: name(60), body: name(60) },
        {
          name: 'fight.make', mapId, lines: [{ text: name(40), score: 3 }],
          groups: tokens.slice(0, 4).map((token) => ({ tokenIds: [token.id], score: below(20), modifier: null })),
        },
        { name: 'fight.start', fightId: fight?.id ?? mapId }, { name: 'fight.next', seen }, { name: 'fight.end', fightId: fight?.id ?? mapId },
        { name: 'hp.change', what: 'damage', amount: 3, targets: [{ id: tokenId, half: false }] },
      ];
      return pick(all) ?? assert.fail();
    }

    let done = 0;
    for (let i = 0; i < 300; i += 1) {
      const cmd = next();
      const answer = await from.send(cmd);
      // A refusal is fine: much of this is about things that are not there.
      assert.ok(answer.ok || (answer.error !== 'lost' && answer.error !== 'save-failed'), JSON.stringify([i, cmd, answer]));
      if (answer.ok) done += 1;
      await sleep(18); // the server takes 60 messages a second
      if (i % 100 !== 99) continue;
      const file = Buffer.from(await (await post(from, '/api/campaign-file/export')).arrayBuffer());
      const { importId } = await (await post(to, '/api/campaign-file', new Uint8Array(file))).json() as { importId: string };
      await to.must({ name: 'campaign.import', importId });
      assert.equal(rowsOf(Buffer.from(await (await post(to, '/api/campaign-file/export')).arrayBuffer())), rowsOf(file));
      await from.must({ name: 'backup.restore', backupId: await from.must({ name: 'backup.make' }) });
    }
    assert.ok(done > 100, `${done} commands did something`);
  });
}

test('no entry of the rules shows the signs of the raw text around a word, such as *Spell Scroll*', async () => {
  const wrong: string[] = [];
  for (const edition of ['2014', '2024']) {
    const { entries } = JSON.parse(await readFile(new URL(`../../assets/rules/${edition}.json`, import.meta.url), 'utf8')) as { entries: RulesEntry[] };
    for (const entry of entries) {
      const [found] = /(\*\*?|__?)\w[^"*_]*\w\1/.exec(JSON.stringify([entry.facts, entry.body])) ?? [];
      if (found) wrong.push(`${edition} ${entry.name}: ${found}`);
    }
  }
  assert.deepEqual(wrong, []);
});
