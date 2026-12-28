/** Phones and the allowed table in the session (docs/design/phase-5.md, sections 5 to 9). */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Actor } from '../../src/server/session.ts';
import type { PhonesFile } from '../../src/server/store.ts';
import { CODE_ID, COMMAND_ROLES } from '../../src/shared/protocol.ts';
import type { Command, CommandName, GameView, GuestView, Result, Square } from '../../src/shared/protocol.ts';
import { campaignRig, DM2, fails, ok, phoneActor, TABLE } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { PHONE_KEY, TABLE_HASH, testPhones, until } from './helpers.ts';

interface PhoneRig extends CampaignRig {
  /** What was saved last. */
  file(): PhonesFile | null;
  /** The next saves wait for `release`, or fail. */
  disk: { gate: Promise<void> | null; isBroken: boolean };
  /** A connected guest at an address of its own. */
  phone(): Actor;
  send(phone: Actor, cmd: Command): Promise<Result>;
  guest(phone: Actor): GuestView; game(phone: Actor): GameView;
  /** Asks, and returns the id of the request. */
  ask(phone: Actor, name: string): Promise<string>;
  approve(requestId: string, replaces?: string | null): Promise<Result>;
  /** Asks and is approved. */
  play(phone: Actor, name: string): Promise<void>;
  move(phone: Actor, to: Square, o?: { from?: Square; key?: string }): Promise<Result>;
  leave(phone: Actor): void;
}

async function phoneRig(t: TestContext, { noTable = false, seen = false, addresses = ['192.168.1.20', '10.0.0.5'] } = {}): Promise<PhoneRig> {
  const disk: PhoneRig['disk'] = { gate: null, isBroken: false };
  let file: PhonesFile | null = null;
  const parts = testPhones({ seen });
  const r = await campaignRig(t, undefined, {
    ...parts, addresses,
    store: {
      async savePhonesNow(next, commit) {
        file = next();
        await disk.gate;
        if (disk.isBroken) throw new Error('no space');
        commit();
      },
      savePhonesSoon: (next) => void (file = next()),
    },
  });
  if (noTable) r.session.tableLeft(TABLE.connId);
  let count = 0;
  const p: PhoneRig = {
    ...r, disk, file: () => file,
    phone() {
      count += 1;
      const address = `192.168.1.${100 + count}`;
      const admitted = r.session.phones.admit({
        cookies: undefined, secure: false, address, own: false, key: PHONE_KEY, userAgent: 'iPhone',
      });
      assert.ok(admitted.ok && admitted.cookie);
      const actor = phoneActor(r.session.phones.check(admitted.cookie.split(';')[0], false) ?? assert.fail());
      r.session.playerJoined(actor.connId, actor.clientId, address, false);
      return actor;
    },
    send: (phone, cmd) => r.session.handle(phone, cmd),
    guest(phone) {
      const view = r.session.viewFor(phone);
      assert.ok(view.role === 'player' && view.stage === 'guest');
      return view;
    },
    game(phone) {
      const view = r.session.viewFor(phone);
      assert.ok(view.role === 'player' && view.stage === 'playing');
      return view;
    },
    async ask(phone, name) {
      const characterId = p.guest(phone).characters.find((c) => c.name === name)?.id ?? assert.fail(`${name} is not on the list`);
      await ok(p.send(phone, { name: 'player.ask', characterId }));
      return r.view().phones.waiting.at(-1)?.id ?? assert.fail('nobody waits');
    },
    approve: (requestId, replaces = null) => r.dm({ name: 'phone.approve', requestId, replaces }),
    async play(phone, name) {
      await ok(p.approve(await p.ask(phone, name)));
    },
    move(phone, to, o = {}) {
      const { me, tokens, map } = p.game(phone);
      const at = tokens.find((x) => x.id === me.tokenId);
      return p.send(phone, {
        name: 'player.move', key: o.key ?? map?.key ?? '', from: o.from ?? { col: at?.col ?? 0, row: at?.row ?? 0 }, to, input: 'tap',
      });
    },
    leave: (phone) => r.session.playerLeft(phone.connId, phone.clientId),
  };
  return p;
}

const dark = [{ col: 0, row: 10 }, { col: 39, row: 21 }] as const;

// ---- Asking and answering

test('a phone asks, the DM page shows it, and the approval is on disk before it counts', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  const phone = r.phone();
  assert.deepEqual(r.view().phones.offered, ['Kira']);
  const request = await r.ask(phone, 'Kira');
  const [waiting] = r.view().phones.waiting;
  assert.equal(waiting?.device, 'iPhone');
  assert.equal(waiting?.number, r.guest(phone).asked?.phone);
  assert.equal(waiting?.current, null);
  assert.equal(r.lines.filter((line) => line === 'A phone asks to join.').length, 1);

  let release = (): void => undefined;
  r.disk.gate = new Promise((resolve) => { release = resolve; });
  const approving = r.approve(request);
  await until(() => r.file(), 'the write');
  assert.equal(r.guest(phone).asked?.name, 'Kira', 'still waiting');
  await fails(r.send(phone, { name: 'player.cancel' }), 'stale');
  await fails(r.dm2({ name: 'phone.approve', requestId: request, replaces: null }), 'answered');
  await fails(r.dm2({ name: 'phone.refuse', requestId: request }), 'answered');
  const made = await r.dm({ name: 'backup.make' });
  assert.ok(made.ok);
  await fails(r.dm({ name: 'backup.restore', backupId: made.id ?? '' }), 'busy');
  release();
  await ok(approving);
  assert.equal(r.game(phone).me.name, 'Kira');
  assert.deepEqual(r.view().phones.waiting, []);
  assert.deepEqual(r.view().phones.playing.map((p) => [p.name, p.connected]), [['Kira', true]]);
  assert.equal(r.file()?.phones.length, 1);
  assert.equal(r.file()?.table, TABLE_HASH, 'the table keeps its permission');
  r.leave(phone);
  assert.equal(r.view().phones.playing[0]?.connected, false);
  await ok(r.send(phone, { name: 'player.release' }));
  assert.deepEqual(r.file()?.phones, []);
});

test('a write that fails approves nobody and allows no table', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  const phone = r.phone();
  const request = await r.ask(phone, 'Kira');
  r.session.tableJoined('t2', 'other', '192.168.1.31', 'other hash');
  r.disk.isBroken = true;
  await fails(r.approve(request), 'save-failed');
  assert.equal(r.guest(phone).asked?.name, 'Kira');
  await fails(r.dm({ name: 'table.allow', tableId: 't2' }), 'save-failed');
  assert.deepEqual(r.view().tables.map((x) => x.mayMove), [true, false]);
  r.disk.isBroken = false;
  await ok(r.approve(request));
  assert.equal(r.game(phone).me.name, 'Kira');
});

test('two phones for one character: the second DM gets stale and sees the first', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  r.session.dmJoined(DM2.connId, DM2.clientId);
  const [a, b, c] = [r.phone(), r.phone(), r.phone()];
  await r.play(a, 'Kira');
  const [second, third] = [await r.ask(b, 'Kira'), await r.ask(c, 'Kira')];
  const both = await Promise.all([
    r.dm({ name: 'phone.approve', requestId: second, replaces: a.clientId }),
    r.dm2({ name: 'phone.approve', requestId: third, replaces: a.clientId }),
  ]);
  assert.deepEqual(both, [{ ok: true }, { ok: false, error: 'stale' }]);
  assert.equal(r.guest(a).news?.kind, 'moved');
  assert.equal(r.guest(c).news?.kind, 'given');
  assert.equal(r.view().phones.playing[0]?.id, b.clientId);
  await fails(r.dm2({ name: 'phone.approve', requestId: third, replaces: b.clientId }), 'answered');
});

test('the character is deleted as the approval is written: the file is written again', async (t) => {
  const r = await phoneRig(t);
  const kira = await r.add({ name: 'Kira' });
  await r.add({ name: 'Tom' }); // without anyone left, `seen` changes too, and is written before the approval ends
  const phone = r.phone();
  const request = await r.ask(phone, 'Kira');
  let release = (): void => undefined;
  r.disk.gate = new Promise((resolve) => { release = resolve; });
  const approving = r.approve(request);
  await ok(r.dm({ name: 'token.delete', tokenId: kira.id }));
  assert.equal(r.file()?.phones.length, 1);
  release();
  await fails(approving, 'stale');
  assert.deepEqual(r.file()?.phones, []);
  assert.equal(r.guest(phone).news?.kind, 'gone');
});

test('cancel, another choice and a refusal', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  await r.add({ name: 'Tom' });
  const phone = r.phone();
  const first = await r.ask(phone, 'Kira');
  const second = await r.ask(phone, 'Tom');
  await fails(r.approve(first), 'cancelled');
  await ok(r.send(phone, { name: 'player.cancel' }));
  await ok(r.send(phone, { name: 'player.cancel' }));
  await fails(r.approve(second), 'cancelled');
  await ok(r.dm({ name: 'phone.refuse', requestId: await r.ask(phone, 'Kira') }));
  assert.deepEqual(r.guest(phone).news && { ...r.guest(phone).news, id: 0 }, { id: 0, kind: 'refused', name: 'Kira' });
  await fails(r.send(phone, { name: 'player.ask', characterId: r.guest(phone).characters[0]?.id ?? '' }), 'wait');
});

test('phones that keep asking write a few lines only', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  // Each at an address of its own: one phone alone has to wait after three.
  for (const phone of Array.from({ length: 7 }, () => r.phone())) {
    for (let i = 0; i < 3; i += 1) {
      await r.ask(phone, 'Kira');
      await ok(r.send(phone, { name: 'player.cancel' }));
    }
  }
  assert.equal(r.lines.filter((line) => line === 'A phone asks to join.').length, 5);
});

test('a player may give only its own commands', async (t) => {
  const r = await phoneRig(t);
  const kira = await r.add({ name: 'Kira' });
  const phone = r.phone();
  await r.play(phone, 'Kira');
  const before = JSON.stringify([r.view().maps, r.view().open, r.view().campaign]);
  for (const name of Object.keys(COMMAND_ROLES) as CommandName[]) {
    if (COMMAND_ROLES[name].includes('player')) continue;
    // Refused by the name alone, so the rest does not matter.
    await fails(r.send(phone, { name, tokenId: kira.id, mapId: r.mapId() } as unknown as Command), 'not-allowed');
    if (name.startsWith('phone.') || name === 'table.allow') await fails(r.table({ name } as unknown as Command), 'not-allowed');
  }
  assert.equal(JSON.stringify([r.view().maps, r.view().open, r.view().campaign]), before);
  for (const name of ['player.ask', 'player.move', 'player.cancel', 'player.release'] as const) {
    await fails(r.dm({ name } as unknown as Command), 'not-allowed');
    await fails(r.table({ name } as unknown as Command), 'not-allowed');
  }
});

// ---- The map and moves

test('a phone sees what the table sees, and which token is its own', async (t) => {
  const r = await phoneRig(t);
  const kira = await r.add({ name: 'Kira', near: { col: 3, row: 3 } });
  await r.add({ name: 'big spy', kind: 'monster', near: { col: 6, row: 3 } });
  const phone = r.phone();
  await r.play(phone, 'Kira');
  const table = r.tableView();
  const game = r.game(phone);
  assert.equal(game.cover, null);
  const { centre: _c, scale: _s, ...map } = table.map;
  assert.deepEqual(game.map, map);
  assert.deepEqual(game.tokens, table.tokens.map(({ movable: _, ...token }) => token));
  assert.equal(game.me.tokenId, table.tokens[0]?.id);
  assert.ok(!JSON.stringify(game).includes(kira.id));
  assert.ok(!JSON.stringify(game).includes('spy'));

  await ok(r.areas('hide', ...dark));
  await ok(r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: kira.id, to: { col: 3, row: 12 }, input: 'drag' }));
  assert.deepEqual([r.game(phone).me.tokenId, r.game(phone).tokens], [null, []]);
  const gone = JSON.stringify(r.game(phone));
  await ok(r.dm({ name: 'token.takeOff', mapId: r.mapId(), tokenId: kira.id }));
  assert.equal(JSON.stringify(r.game(phone)), gone, 'off the map and in the dark look the same');
  await ok(r.dm({ name: 'token.place', mapId: r.mapId(), near: { col: 3, row: 3 } }));
  assert.ok(r.game(phone).me.tokenId);
  assert.notEqual(r.game(phone).me.tokenId, game.me.tokenId, 'a new id');
});

test('player.move: each refusal', async (t) => {
  const r = await phoneRig(t);
  const kira = await r.add({ name: 'Kira', near: { col: 3, row: 3 } });
  const tom = await r.add({ name: 'Tom', near: { col: 8, row: 3 } });
  await ok(r.areas('hide', ...dark));
  const [phone, guest] = [r.phone(), r.phone()];
  await r.play(phone, 'Kira');
  const at = (id: string): Square => ({ col: r.token(id).col, row: r.token(id).row });
  const guestMove = { name: 'player.move', key: r.tableView().map.key, from: at(tom.id), to: { col: 9, row: 3 }, input: 'tap' } as const;
  await fails(r.send(guest, guestMove), 'not-allowed');
  await ok(r.move(phone, { col: 4, row: 4 }));
  assert.deepEqual(at(kira.id), { col: 4, row: 4 });
  // Whatever else a message names, the token is the phone's own.
  await ok(r.send(phone, { ...guestMove, from: { col: 4, row: 4 }, to: { col: 5, row: 4 }, tokenId: tom.id } as Command));
  assert.deepEqual([at(kira.id), at(tom.id)], [{ col: 5, row: 4 }, { col: 8, row: 3 }]);

  // The DM moves it as the player presses Move here: whoever comes first, it ends where the DM put it.
  const byDm = (col: number): Promise<Result> =>
    r.dm({ name: 'token.move', mapId: r.mapId(), tokenId: kira.id, to: { col, row: 4 }, input: 'drag' });
  assert.deepEqual(await Promise.all([byDm(10), r.move(phone, { col: 6, row: 4 }, { from: { col: 5, row: 4 } })]), [{ ok: true }, { ok: false, error: 'stale' }]);
  assert.deepEqual(at(kira.id), { col: 10, row: 4 });
  assert.deepEqual(await Promise.all([r.move(phone, { col: 6, row: 4 }), byDm(5)]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(at(kira.id), { col: 5, row: 4 });

  await fails(r.move(phone, { col: 6, row: 4 }, { key: 'old' }), 'stale');
  await fails(r.move(phone, { col: 6, row: 4 }, { from: { col: 4, row: 4 } }), 'stale');
  for (const to of [{ col: 5, row: 12 }, { col: 40, row: 4 }, { col: -1, row: 4 }]) await fails(r.move(phone, to), 'cannot-move');

  await ok(r.dm({ name: 'campaign.moves', allowed: false }));
  await fails(r.move(phone, { col: 6, row: 4 }), 'moves-off');
  await ok(r.dm({ name: 'campaign.moves', allowed: true }));

  // Out of sight: the same answer, right or wrong.
  await ok(r.dm({ name: 'token.shown', tokenId: kira.id, shown: false }));
  for (const from of [{ col: 5, row: 4 }, { col: 1, row: 1 }]) await fails(r.move(phone, { col: 6, row: 4 }, { from }), 'cannot-move');
  await ok(r.dm({ name: 'token.shown', tokenId: kira.id, shown: true }));

  // Covered: the same again, whatever the key.
  const { map } = r.game(phone);
  const letter = await ok(r.dm({ name: 'handout.text', text: 'Letter', body: 'Dear all' }));
  await ok(r.dm({ name: 'handout.show', handoutId: letter }));
  for (const key of [map?.key ?? '', 'old']) await fails(r.move(phone, { col: 6, row: 4 }, { key, from: { col: 5, row: 4 } }), 'cannot-move');
  await ok(r.dm({ name: 'handout.hide', handoutId: letter }));

  await ok(r.dm({ name: 'phone.remove', phoneId: phone.clientId }));
  await fails(r.send(phone, { ...guestMove, from: { col: 5, row: 4 } }), 'not-allowed');
  assert.deepEqual(at(kira.id), { col: 5, row: 4 });
});

test('a handout, fit and the load test cover the map; the code does not', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  const phone = r.phone();
  await r.play(phone, 'Kira');
  const open = JSON.stringify(r.game(phone));
  const covered = (cover: GameView['cover']): void => {
    const view = r.game(phone);
    assert.deepEqual([view.cover, view.map, view.tokens, view.turn, view.me.tokenId], [cover, null, [], null, null]);
  };
  const letter = await ok(r.dm({ name: 'handout.text', text: 'Letter', body: 'Dear all' }));
  await ok(r.dm({ name: 'handout.show', handoutId: letter }));
  covered('handout');
  await ok(r.dm2({ name: 'handout.code' }));
  assert.equal(JSON.stringify(r.game(phone)), open);
  assert.deepEqual(r.view().handouts.up && { id: r.view().handouts.up?.id, name: r.view().handouts.up?.name }, { id: CODE_ID, name: '' });
  await ok(r.dm({ name: 'handout.show', handoutId: letter }));
  covered('handout');
  await ok(r.dm({ name: 'fit.open' }));
  covered('setup');
  await fails(r.dm({ name: 'handout.code' }), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
  assert.equal(JSON.stringify(r.game(phone)), open);
  await ok(r.dm({ name: 'test.start', url: null }));
  covered('setup');
  await ok(r.dm({ name: 'test.stop' }));
});

test('the code is shown while a picture is still loading: the later one is up', async (t) => {
  const r = await phoneRig(t);
  const image = await r.images.prepare(join(r.dataDir, 'none'));
  const picture = r.session.addHandout({ name: 'Map', picture: image });
  let release = (): void => undefined;
  r.images.hold = new Promise((resolve) => { release = resolve; });
  const loading = r.dm({ name: 'handout.show', handoutId: picture });
  await ok(r.dm2({ name: 'handout.code' }));
  release();
  await fails(loading, 'stale');
  assert.equal(r.tableView().handout?.kind, 'code');
});

test('a new code or address does not cancel a handout that another DM is just showing', async (t) => {
  for (const cmd of [{ name: 'phone.newCode' }, { name: 'phone.address', index: 1 }] as const) {
    const r = await phoneRig(t);
    const picture = r.session.addHandout({ name: 'Map', picture: await r.images.prepare(join(r.dataDir, 'none')) });
    await ok(r.dm({ name: 'handout.code' }));
    let release = (): void => undefined;
    r.images.hold = new Promise((resolve) => { release = resolve; });
    const loading = r.dm2({ name: 'handout.show', handoutId: picture });
    await ok(r.dm(cmd));
    assert.equal(r.tableView().handout?.kind, 'code');
    release();
    await ok(loading);
    assert.equal(r.tableView().handout?.kind, 'picture');
  }
});

test('who became known by an approval counts at once, also after a restart, but not after a restore', async (t) => {
  const r = await phoneRig(t, { noTable: true });
  const empty = await r.dm({ name: 'backup.make' });
  assert.ok(empty.ok);
  const kira = await r.add({ name: 'Kira', near: { col: 3, row: 3 } });
  await ok(r.areas('hide', ...dark));
  await r.add({ name: 'Ally', near: { col: 3, row: 15 } });
  assert.equal(r.file()?.seen ?? false, false);
  await r.play(r.phone(), 'Kira');
  assert.equal(r.file()?.seen, true);
  await ok(r.dm({ name: 'token.delete', tokenId: kira.id }));
  assert.deepEqual(r.view().phones.offered, [], 'the name of who waits in the dark');

  await ok(r.dm({ name: 'backup.restore', backupId: empty.id ?? '' }));
  assert.equal(r.file()?.seen, false);
  await r.add({ name: 'Zed' });
  assert.deepEqual(r.view().phones.offered, ['Zed']);

  // The last character is gone: whoever comes next is a new party.
  const again = await phoneRig(t, { noTable: true, seen: true });
  assert.equal(again.file()?.seen, false);
  await again.add({ name: 'Ally' });
  assert.deepEqual(again.view().phones.offered, ['Ally']);
});

test('the turn says whether it is the phone\'s own, also out of sight and with two of one name', async (t) => {
  const r = await phoneRig(t);
  const [one, two] = [await r.add({ name: 'Kira', near: { col: 3, row: 3 } }), await r.add({ name: 'Kira', near: { col: 6, row: 3 } })];
  const phones = [r.phone(), r.phone()] as const;
  const list = r.guest(phones[0]).characters;
  for (const [i, phone] of phones.entries()) {
    await ok(r.send(phone, { name: 'player.ask', characterId: list[i]?.id ?? '' }));
    await ok(r.dm({ name: 'phone.approve', requestId: r.view().phones.waiting[0]?.id ?? '', replaces: null }));
  }
  await ok(r.dm({
    name: 'fight.make', mapId: r.mapId(), lines: [],
    groups: [{ tokenIds: [one.id], score: 9, modifier: null }, { tokenIds: [two.id], score: 5, modifier: null }],
  }));
  await ok(r.dm({ name: 'fight.start', fightId: r.view().fight?.id ?? '' }));
  const mine = (): (boolean | undefined)[] => phones.map((p) => r.game(p).turn?.mine);
  assert.deepEqual(mine(), [true, false]);
  await ok(r.areas('hide', { col: 0, row: 0 }, { col: 20, row: 8 }));
  assert.deepEqual(phones.map((p) => r.game(p).turn), [{ name: 'Kira', mine: true }, { name: 'Kira', mine: false }]);
  assert.deepEqual(r.tableView().turn, { name: 'Kira' }, 'the table is not told whose phone it is');
  const { fight } = r.view();
  await ok(r.dm({ name: 'fight.next', seen: { round: 1, entryId: fight?.turnId ?? '' } }));
  assert.deepEqual(mine(), [false, true]);
  // Hidden from players: no turn at all, on its own phone too.
  await ok(r.dm({ name: 'token.shown', tokenId: two.id, shown: false }));
  assert.deepEqual(phones.map((p) => r.game(p).turn), [null, null]);
});

test('only a phone, no table: what it sees is known, but not what happens behind a handout', async (t) => {
  const r = await phoneRig(t, { noTable: true });
  await r.add({ name: 'Kira', near: { col: 3, row: 3 } });
  await ok(r.areas('hide', ...dark));
  const phone = r.phone();
  const offered = (): string[] => r.view().phones.offered;
  const ally = await r.add({ name: 'Ally', near: { col: 3, row: 15 } });
  assert.deepEqual(offered(), ['Kira', 'Ally'], 'a guest sees no map, so nobody is known');
  await r.play(phone, 'Kira');
  assert.deepEqual(offered(), ['Kira'], 'the approval showed the map');
  const letter = await ok(r.dm({ name: 'handout.text', text: 'Letter', body: 'Dear all' }));
  await ok(r.dm({ name: 'handout.show', handoutId: letter }));
  await ok(r.areas('reveal', ...dark));
  await ok(r.areas('hide', ...dark));
  await ok(r.dm({ name: 'handout.hide', handoutId: letter }));
  assert.deepEqual(offered(), ['Kira']);
  await ok(r.dm({
    name: 'fight.make', mapId: r.mapId(), lines: [], groups: [{ tokenIds: [ally.id], score: 9, modifier: null }],
  }));
  await ok(r.dm({ name: 'fight.start', fightId: r.view().fight?.id ?? '' }));
  assert.equal(r.game(phone).turn, null, 'no name of someone nobody saw');

  // Still in the light when the cover ends: then it is seen, without any other change.
  await ok(r.dm({ name: 'handout.show', handoutId: letter }));
  await ok(r.areas('reveal', ...dark));
  assert.deepEqual(offered(), ['Kira']);
  await ok(r.dm({ name: 'handout.hide', handoutId: letter }));
  assert.deepEqual(offered(), ['Kira', 'Ally']);
  assert.ok(r.game(phone).turn);
  await ok(r.areas('hide', ...dark));
  assert.deepEqual(r.game(phone).turn, { name: 'Ally', mine: false });

  // Nobody is connected any more.
  r.leave(phone);
  await r.add({ name: 'Late', near: { col: 6, row: 3 } });
  assert.deepEqual(offered(), ['Kira', 'Ally']);
  r.session.playerJoined(phone.connId, phone.clientId, 'x', false);
  assert.deepEqual(offered(), ['Kira', 'Ally', 'Late'], 'known before its first view');
});

test('a removed phone gets a list, and may not ask at once', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  const phone = r.phone();
  await r.play(phone, 'Kira');
  await ok(r.dm({ name: 'phone.remove', phoneId: phone.clientId }));
  await ok(r.dm({ name: 'phone.remove', phoneId: phone.clientId }));
  const view = r.guest(phone);
  assert.deepEqual(Object.keys(view).sort(), ['asked', 'characters', 'mayAskAt', 'news', 'rev', 'role', 'stage']);
  assert.equal(view.news?.kind, 'removed');
  assert.ok(view.mayAskAt > 0);
  assert.deepEqual(r.file()?.phones, []);
});

test('after a restore without its character a phone picks again; with it, it plays on', async (t) => {
  const r = await phoneRig(t);
  const early = await r.dm({ name: 'backup.make' });
  await r.add({ name: 'Kira' });
  const phone = r.phone();
  await r.play(phone, 'Kira');
  const late = await r.dm({ name: 'backup.make' });
  assert.ok(early.ok && late.ok);
  await ok(r.dm({ name: 'token.edit', tokenId: r.view().open.tokens[0]?.id ?? '', text: 'Mira', label: '', size: 'medium' }));
  assert.equal(r.game(phone).me.name, 'Mira');
  const restoring = r.dm({ name: 'backup.restore', backupId: late.id ?? '' });
  await fails(r.send(phone, { name: 'player.release' }), 'busy');
  await ok(restoring);
  assert.equal(r.game(phone).me.name, 'Kira');
  assert.ok(r.game(phone).me.tokenId);
  await ok(r.dm({ name: 'backup.restore', backupId: early.id ?? '' }));
  assert.deepEqual([r.guest(phone).news?.kind, r.guest(phone).characters], ['deleted', []]);
  assert.deepEqual(r.file()?.phones, []);
  await r.add({ name: 'Zed' });
  assert.deepEqual(r.view().phones.offered, ['Zed']);
});

// ---- The code

test('the code: another address or key changes the one that is up', async (t) => {
  const r = await phoneRig(t);
  const code = (): unknown => {
    const { handout } = r.tableView();
    return handout?.kind === 'code' ? handout.code : null;
  };
  const { code: first } = r.view().phones;
  assert.deepEqual([first?.address, first?.addresses], [0, 2]);
  await ok(r.dm({ name: 'phone.address', index: 1 }));
  assert.equal(code(), null, 'it is not put up by itself');
  await ok(r.dm({ name: 'phone.address', index: 0 }));
  await ok(r.dm({ name: 'handout.code' }));
  assert.deepEqual(code(), first?.qr);
  await fails(r.dm({ name: 'phone.address', index: 2 }), 'stale');
  await ok(r.dm({ name: 'phone.address', index: 1 }));
  assert.notDeepEqual(code(), first?.qr);
  assert.deepEqual(code(), r.view().phones.code?.qr);
  const { id } = r.tableView().handout ?? { id: '' };
  await ok(r.table({ name: 'table.status', status: { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: { id, state: 'shown' } } }));
  assert.equal(r.view().handouts.up?.state, 'shown');
  const before = code();
  await ok(r.dm({ name: 'phone.newCode' }));
  assert.notDeepEqual(code(), before);
  await fails(r.dm({ name: 'handout.hide', handoutId: 'other' }), 'stale');
  await ok(r.dm({ name: 'handout.hide', handoutId: CODE_ID }));
  assert.equal(r.view().handouts.up, null);
});

test('without a network there is no code', async (t) => {
  const r = await phoneRig(t, { addresses: [] });
  assert.equal(r.view().phones.code, null);
  await fails(r.dm({ name: 'handout.code' }), 'no-network');
  await fails(r.dm({ name: 'phone.address', index: 0 }), 'stale');
});

test('a new code forgets guests and keeps phones that play', async (t) => {
  const r = await phoneRig(t);
  await r.add({ name: 'Kira' });
  const [plays, guest] = [r.phone(), r.phone()];
  await r.play(plays, 'Kira');
  const request = await r.ask(guest, 'Kira');
  await ok(r.dm({ name: 'phone.newCode' }));
  assert.deepEqual([plays, guest].map((p) => r.session.phones.isKnown(p.clientId)), [true, false]);
  await fails(r.approve(request, plays.clientId), 'cancelled');
  assert.deepEqual(r.session.phones.admit({
    cookies: undefined, secure: false, address: 'x', own: false, key: PHONE_KEY, userAgent: undefined,
  }), { ok: false, error: 'wrong-key' });
  r.leave(guest);
});

// ---- The table's mouse

test('a table that is not allowed hears mouse-off, whatever it asks for', async (t) => {
  const r = await phoneRig(t);
  const kira = await r.add({ name: 'Kira' });
  await ok(r.areas('hide', ...dark));
  const stranger: Actor = { ...TABLE, connId: 't2', clientId: 'stranger' };
  const number = r.session.tableJoined('t2', 'stranger', '192.168.1.66', 'its hash');
  const bare = r.session.tableJoined('t3', 'bare', '192.168.1.67', null);
  assert.deepEqual(r.view().tables.map(({ id, number: n, mayMove }) => [id, n, mayMove]).slice(1), [['t2', number, false], ['t3', bare, false]]);
  const id = r.tableView().tokens[0]?.id ?? '';
  const move = (tokenId: string, col: number): Command => ({ name: 'token.move', tokenId, to: { col, row: 5 }, input: 'tap' });
  for (const cmd of [move(id, 6), move(kira.id, 6), move('nobody', 6), move(id, 99)]) {
    await fails(r.session.handle(stranger, cmd), 'mouse-off');
  }
  await ok(r.table(move(id, 6)));
  await fails(r.dm({ name: 'table.allow', tableId: 't9' }), 'stale');
  await fails(r.dm({ name: 'table.allow', tableId: 't3' }), 'not-allowed');
  await ok(r.dm({ name: 'table.allow', tableId: 't2' }));
  await ok(r.session.handle(stranger, move(id, 7)));
  await fails(r.table(move(id, 8)), 'mouse-off');
  assert.equal(r.file()?.table, 'its hash');
});
