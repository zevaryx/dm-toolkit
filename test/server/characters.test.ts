/** Details and portraits of players: the commands, the rows and the memory. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createNewPortraits } from '../../src/server/character-http.ts';
import { createPortraits } from '../../src/server/portraits.ts';
import type { Command, DmToken, NewPlayer, Result } from '../../src/shared/protocol.ts';
import type { CharacterDetails } from '../../src/shared/character.ts';
import { campaignRig, DM2, fails, ok } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';

const NOBODY: CharacterDetails = {
  fullName: null, classLevel: null, ac: null, speed: null, passive: null,
  abilities: { str: null, dex: null, con: null, int: null, wis: null, cha: null },
};
const MIRABEL: CharacterDetails = {
  fullName: 'Mirabel Thornwick', classLevel: 'Bard 3, Fighter 2', ac: 15, speed: '30 ft.', passive: 13,
  abilities: { str: 8, dex: 16, con: 14, int: 10, wis: 12, cha: 18 },
};
const id = (letter: string): string => letter.repeat(22);

interface Rig extends CampaignRig {
  /** The files of the portraits, by picture id. */
  files: Map<string, Buffer>;
  upload(letter: string): string;
  portraits: ReturnType<typeof createPortraits>;
  save(token: DmToken, o?: Partial<Omit<Command & { name: 'character.save' }, 'name' | 'tokenId'>>): Promise<Result>;
  addWith(player: NewPlayer, name?: string): Promise<Result>;
}
async function rig(t: TestContext): Promise<Rig> {
  const files = new Map<string, Buffer>();
  const newPortraits = createNewPortraits();
  const portraits = createPortraits({ images: { read: async (pictureId) => files.get(pictureId) ?? null }, log: () => undefined });
  const r = await campaignRig(t, undefined, {}, { portraits, newPortraits });
  return {
    ...r, files, portraits,
    upload(letter) {
      files.set(id(letter), Buffer.from(`jpeg ${letter}`));
      newPortraits.add(id(letter));
      return id(letter);
    },
    save: (token, o = {}) => r.dm({ name: 'character.save', tokenId: token.id, details: MIRABEL, modifier: 3, hp: null, ...o }),
    addWith: (player, name = 'Mirabel') => r.dm({
      name: 'token.add', mapId: r.mapId(), kind: 'player', art: 'bard', text: name, label: '', size: 'medium', count: 1,
      near: { col: 5, row: 5 }, hp: 38, rules: null, player,
    }),
  };
}

const damage = (r: Rig, token: DmToken, amount: number): Promise<Result> =>
  r.dm({ name: 'hp.change', what: 'damage', amount, targets: [{ id: token.id, half: false }] });

test('a new player comes with details, modifier and portrait in one step', async (t) => {
  const r = await rig(t);
  const portraitId = r.upload('A');
  const tokenId = await ok(r.addWith({ details: MIRABEL, modifier: 3, portraitId }));
  const [character] = r.view().characters;
  assert.deepEqual({ ...character, updatedAt: '' }, { ...MIRABEL, tokenId, modifier: 3, updatedAt: '' });
  assert.ok(Math.abs(Date.now() - Date.parse(character?.updatedAt ?? '')) < 5000);
  assert.deepEqual([r.token(tokenId).art, r.token(tokenId).portrait], [`pictures/${portraitId}/picture.jpg`, 'ok']);
  await fails(r.addWith({ details: null, modifier: 0, portraitId }, 'Twin'), 'unknown-portrait'); // each once
  await fails(r.addWith({ details: null, modifier: 0, portraitId: id('Z') }, 'Twin'), 'unknown-portrait');
  assert.equal(r.view().open.tokens.length, 1);
  const plain = await ok(r.addWith({ details: null, modifier: 2, portraitId: null }, 'Plain'));
  assert.deepEqual(r.view().characters.map((c) => c.tokenId), [tokenId], 'without details there is no character');
  assert.equal(r.token(plain).portrait, 'none');
});

test('details go with the player, and show in the order of the Tokens tab', async (t) => {
  const r = await rig(t);
  const [tom, kira] = [await r.add({ name: 'Tom' }), await r.add({ name: 'Kira' })];
  await ok(r.save(kira));
  await ok(r.save(tom, { details: NOBODY, modifier: -1 }));
  assert.deepEqual(r.view().characters.map(({ tokenId, modifier, ac }) => [tokenId, modifier, ac]), [[tom.id, -1, null], [kira.id, 3, 15]]);
  await ok(r.dm({ name: 'token.delete', tokenId: tom.id }));
  assert.deepEqual(r.view().characters.map((c) => c.tokenId), [kira.id]);
});

test('an update keeps the damage that was done since the PDF was read', async (t) => {
  const r = await rig(t);
  const kira = await r.add({ hp: 44 });
  const seen = 44;
  await ok(damage(r, kira, 6));
  await ok(r.save(kira, { hp: { seen, max: 52 } }));
  assert.deepEqual(r.token(kira.id).hp, { now: 46, max: 52, temp: 0 });
  await fails(r.save(kira, { hp: { seen, max: 60 }, modifier: 9 }), 'stale');
  assert.deepEqual([r.token(kira.id).hp?.max, r.view().characters[0]?.modifier], [52, 3], 'nothing of a refused one is saved');
  await ok(r.save(kira, { hp: { seen: 52, max: null } }));
  assert.equal(r.token(kira.id).hp, null);
  await fails(r.save(kira, { hp: { seen: 52, max: 60 } }), 'stale');
  await ok(r.save(kira, { hp: { seen: null, max: 30 } }));
  assert.deepEqual(r.token(kira.id).hp, { now: 30, max: 30, temp: 0 });
});

test('an earlier change of hit points can be undone unless the maximum has changed', async (t) => {
  const r = await rig(t);
  const kira = await r.add({ hp: 44 });
  await ok(damage(r, kira, 6));
  const changeId = r.token(kira.id).lastHpChange?.id ?? '';
  await ok(r.save(kira));
  await ok(r.save(kira, { hp: { seen: 44, max: 44 } }));
  assert.equal(r.token(kira.id).lastHpChange?.id, changeId);
  await ok(r.save(kira, { hp: { seen: 44, max: 52 } }));
  assert.equal(r.token(kira.id).lastHpChange, null);
  const undone = await r.dm({ name: 'hp.undo', changeId });
  assert.notDeepEqual(undone, { ok: true, count: 1 });
  assert.deepEqual(r.token(kira.id).hp, { now: 46, max: 52, temp: 0 });
});

test('details are for players, on whatever map they stand', async (t) => {
  const r = await rig(t);
  const kira = await r.add();
  const orc = await r.add({ kind: 'monster', name: 'Orc' });
  await fails(r.save(orc), 'not-allowed');
  await fails(r.save({ ...orc, id: 'gone' }), 'unknown-token');
  await fails(r.dm({ name: 'token.portrait', tokenId: orc.id, portraitId: null, art: 'orc' }), 'not-allowed');
  await fails(r.dm({ name: 'token.portrait', tokenId: 'gone', portraitId: null, art: 'orc' }), 'unknown-token');
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const cave = await ok(r.dm({ name: 'map.starter', starterId: 'cave' }));
  await ok(r.dm({ name: 'map.open', mapId: cave }));
  await ok(r.save(kira, { modifier: 5 }));
  assert.equal(r.view().characters[0]?.modifier, 5);
});

test('a portrait takes the place of the old one, whose address dies', async (t) => {
  const r = await rig(t);
  const kira = await r.add();
  await ok(r.dm({ name: 'token.shown', tokenId: kira.id, shown: true }));
  const shown = (): string => r.tableView().tokens[0]?.art ?? '';
  const change = (portraitId: string | null, art = 'bard'): Promise<Result> =>
    r.dm({ name: 'token.portrait', tokenId: kira.id, portraitId, art });
  const jpegAt = (art: string): string | undefined => r.portraits.get(art.replace('portrait/', ''))?.toString();

  await ok(change(r.upload('A')));
  const first = shown();
  assert.match(first, /^portrait\/[A-Za-z0-9_-]{22}$/);
  assert.ok(!first.includes(id('A')));
  assert.equal(jpegAt(first), 'jpeg A');
  await ok(change(r.upload('B')));
  const second = shown();
  assert.notEqual(second, first);
  assert.deepEqual([jpegAt(first), jpegAt(second)], [undefined, 'jpeg B']);
  await fails(change(id('B')), 'unknown-portrait');
  assert.equal(shown(), second, 'a refused change keeps the picture');
  await ok(change(null, 'rogue'));
  assert.deepEqual([shown(), r.token(kira.id).art, r.token(kira.id).portrait, jpegAt(second)], ['rogue', 'rogue', 'none', undefined]);

  await ok(change(r.upload('C')));
  const third = shown();
  await ok(r.dm({ name: 'token.delete', tokenId: kira.id }));
  assert.equal(jpegAt(third), undefined, 'the player is gone');
});

test('a portrait whose file is gone shows the starter picture', async (t) => {
  const r = await rig(t);
  const kira = await r.add();
  await ok(r.dm({ name: 'token.shown', tokenId: kira.id, shown: true }));
  const portraitId = r.upload('A');
  r.files.clear();
  await ok(r.dm({ name: 'token.portrait', tokenId: kira.id, portraitId, art: 'bard' }));
  assert.deepEqual([r.token(kira.id).art, r.token(kira.id).portrait, r.tableView().tokens[0]?.art], ['bard', 'missing', 'bard']);
});

test('two that want the same new portrait at once: only one gets it', async (t) => {
  const r = await rig(t);
  const [tom, kira] = [await r.add({ name: 'Tom' }), await r.add({ name: 'Kira' })];
  const portraitId = r.upload('A');
  const both = await Promise.all([tom, kira].map((token) =>
    r.dm({ name: 'token.portrait', tokenId: token.id, portraitId, art: 'bard' })));
  assert.deepEqual(both.filter((result) => result.ok).length, 1);
  assert.equal(r.view().open.tokens.filter((token) => token.portrait === 'ok').length, 1);
});

test('the portraits in memory: read once, limited, and forgotten', async () => {
  let reads = 0;
  const files = new Map<string, Buffer | Error>();
  const lines: string[] = [];
  const portraits = createPortraits({
    images: {
      async read(pictureId) {
        reads += 1;
        const file = files.get(pictureId);
        if (file instanceof Error) throw file;
        return file ?? null;
      },
    },
    log: (line) => lines.push(line),
  });
  const ids = Array.from({ length: 101 }, (_, i) => `p${i}`);
  for (const one of ids) files.set(one, Buffer.from(one));
  await portraits.sync(ids);
  await portraits.sync(ids);
  assert.equal(reads, 101);
  assert.deepEqual([portraits.state('p99'), portraits.state('p100'), portraits.artFor('p100')], ['ok', 'missing', null], 'at most 100');

  const at = (one: string): string => portraits.artFor(one)?.slice('portrait/'.length) ?? '';
  const old = at('p0');
  assert.equal(portraits.get(old)?.toString(), 'p0');
  assert.deepEqual([portraits.get('p0'), portraits.get(''), portraits.get('__proto__')], [null, null, null]);
  await portraits.sync(['p1']);
  assert.equal(portraits.get(old), null);
  await portraits.sync(['p0', 'p1']);
  assert.notEqual(at('p0'), old, 'a new address each time');
  portraits.forgetAll();
  assert.deepEqual([portraits.artFor('p0'), portraits.state('p0')], [null, 'missing']);

  for (const one of ['a', 'b', 'c']) files.set(one, Buffer.alloc(9 * 1024 * 1024));
  files.set('bad', new Error('secret path'));
  files.set('empty', Buffer.alloc(0));
  await portraits.sync(['a', 'b', 'c', 'bad', 'empty']);
  await portraits.sync(['a', 'b', 'c', 'bad', 'empty']);
  assert.deepEqual(['a', 'b', 'c', 'bad', 'empty'].map(portraits.state), ['ok', 'ok', 'missing', 'missing', 'missing'], 'at most 20 MB');
  assert.deepEqual(lines, ['A portrait could not be read.']);

  // A file that could not be read is tried again, one that is not there is not, and one without room when there is some.
  files.set('bad', Buffer.from('good now'));
  files.set('empty', Buffer.from('late'));
  reads = 0;
  await portraits.sync(['a', 'b', 'c', 'bad', 'empty']);
  assert.deepEqual([reads, ...['c', 'bad', 'empty'].map(portraits.state)], [1, 'missing', 'ok', 'missing']);
  reads = 0;
  await portraits.sync(['a', 'c', 'bad', 'empty']);
  assert.deepEqual([reads, ...['a', 'c', 'bad', 'empty'].map(portraits.state)], [1, 'ok', 'ok', 'ok', 'missing']);
});

test('a portrait that could not be read shows by itself once a later try finds it, with one more view', async (t) => {
  let isBroken = false;
  const newPortraits = createNewPortraits();
  const portraits = createPortraits({
    images: {
      async read() {
        if (isBroken) throw new Error('busy disk');
        return Buffer.from('jpeg');
      },
    },
    log: () => undefined,
  });
  const r = await campaignRig(t, undefined, {}, { portraits, newPortraits });
  const kira = await r.add({ name: 'Kira' });
  newPortraits.add(id('A'));
  await ok(r.dm({ name: 'token.portrait', tokenId: kira.id, portraitId: id('A'), art: 'bard' }));
  portraits.forgetAll();
  isBroken = true;
  const touch = async (on: boolean): Promise<void> => {
    await ok(r.dm({ name: 'token.condition', tokenId: kira.id, condition: 'prone', on }));
    await new Promise(setImmediate);
  };
  await touch(true);
  assert.equal(r.token(kira.id).portrait, 'missing');
  isBroken = false;
  const revs: string[] = [];
  r.session.onChange(() => revs.push(r.token(kira.id).portrait));
  await touch(false);
  assert.deepEqual(revs, ['missing', 'ok']);
});

test('a portrait that is no longer wanted when it has been read gets no address', async () => {
  let finish = (): void => undefined;
  const portraits = createPortraits({
    images: { read: () => new Promise((resolve) => (finish = () => resolve(Buffer.from('x')))) }, log: () => undefined,
  });
  const reading = portraits.sync(['a']);
  portraits.forgetAll();
  finish();
  await reading;
  assert.equal(portraits.artFor('a'), null);
});
