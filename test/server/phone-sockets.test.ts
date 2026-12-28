/** The connections of phones: who gets in, what they are sent, and the limits (docs/design/phase-5.md, sections 6 and 7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Command, Result, Square } from '../../src/shared/protocol.ts';
import { emptySet, encodeSet, putSquare } from '../../src/shared/squares.ts';
import { Client, PHONE_KEY, SCREEN, TABLE_COOKIE, until } from './helpers.ts';
import { OWN, rig } from './sockets-rig.ts';
import type { Rig } from './sockets-rig.ts';

interface Phones extends Rig {
  dm: Client;
  /** The cookie of a new guest at this address. */
  admit(address: string): string;
  /** Connects from this address. */
  open(address: string, cookie: string): Client;
  guest(address: string): Promise<Client>;
  /** Connected and playing. */
  player(address: string, name: string): Promise<{ client: Client; cookie: string }>;
}

async function phones(t: TestContext, names: string[] = [], options?: Parameters<typeof rig>[1]): Promise<Phones> {
  const r = await rig(t, options);
  r.from = OWN;
  const dm = new Client(r.port, 'dm', { cookie: r.cookie });
  await dm.ready();
  for (const [i, text] of names.entries()) {
    const added = await dm.send({
      name: 'token.add', mapId: dm.dm.open.id, kind: 'player', art: 'fighter', text, label: '', size: 'medium', count: 1,
      near: { col: 2 + (i % 12) * 3, row: 3 + Math.floor(i / 12) * 3 }, hp: null, rules: null, player: null,
    });
    assert.ok(added.ok, text);
  }
  const p: Phones = Object.assign(r, {
    dm,
    admit(address: string) {
      const result = r.session.phones.admit({
        cookies: undefined, secure: false, address, own: address === OWN, key: PHONE_KEY, userAgent: undefined,
      });
      assert.ok(result.ok && result.cookie);
      return result.cookie.split(';')[0] ?? '';
    },
    open(address: string, cookie: string) {
      r.from = address;
      return new Client(r.port, 'player', { cookie });
    },
    async guest(address: string) {
      const client = p.open(address, p.admit(address));
      await client.ready();
      return client;
    },
    async player(address: string, name: string) {
      const cookie = p.admit(address);
      const client = p.open(address, cookie);
      await client.ready();
      const characterId = client.guest.characters.find((c) => c.name === name)?.id ?? '';
      assert.deepEqual(await client.send({ name: 'player.ask', characterId }), { ok: true });
      const { phone } = client.guest.asked ?? assert.fail('the answer comes after the view');
      const request = await until(() => dm.dm.phones.waiting.find((w) => w.number === phone), 'the request');
      assert.deepEqual(await dm.send({ name: 'phone.approve', requestId: request.id, replaces: null }), { ok: true });
      await until(() => client.messages.some((m) => m.t === 'view' && m.view.role === 'player' && m.view.stage === 'playing'), 'the map');
      return { client, cookie };
    },
  });
  return p;
}

const views = (client: Client): number => client.messages.filter((m) => m.t === 'view').length;
function move(client: Client, to: Square): Promise<Result> {
  const { map, me, tokens } = client.game;
  const { col = 0, row = 0 } = tokens.find((x) => x.id === me.tokenId) ?? {};
  return client.send({ name: 'player.move', key: map?.key ?? '', from: { col, row }, to, input: 'tap' });
}

test('no cookie, one of another kind, or one from before a restart: 4401 before any data', async (t) => {
  const p = await phones(t);
  const known = p.admit('10.0.0.1');
  const token = known.split('=')[1] ?? '';
  for (const cookie of ['', p.cookie, TABLE_COOKIE, `dmtk-player=${'x'.repeat(43)}`, `dmtk=${token}`, `__Host-dmtk-player=${token}`]) {
    const client = p.open('10.0.0.1', cookie);
    assert.equal(await client.closed(), 4401, cookie);
    assert.deepEqual(client.raw, []);
  }
  // A phone is no DM, and a DM no phone.
  for (const cookie of [known, `dmtk=${token}`]) assert.equal(await new Client(p.port, 'dm', { cookie }).closed(), 4401);
  const phone = p.open('10.0.0.1', `${p.cookie}; ${known}`);
  await phone.ready();
  assert.deepEqual(phone.messages[0], { t: 'welcome', role: 'player', build: 'b', screen: null });
});

test('with a certificate a phone still joins and moves over plain HTTP, and a DM there is refused', async (t) => {
  const p = await phones(t, ['Kira'], { tlsOn: true });
  const { client } = await p.player('192.168.1.40', 'Kira');
  assert.deepEqual(await move(client, { col: 5, row: 6 }), { ok: true });
  p.from = '192.168.1.40';
  const dm = new Client(p.port, 'dm', { cookie: p.cookie });
  await until(() => dm.refusedWith !== null || dm.closeCode !== null, 'the refusal');
  assert.equal(dm.messages.length, 0);
});

test('one connection for one phone, whatever the page calls itself', async (t) => {
  const p = await phones(t);
  const cookie = p.admit('10.0.0.1');
  const first = p.open('10.0.0.1', cookie);
  await first.ready();
  const second = p.open('10.0.0.2', cookie);
  await second.ready();
  assert.equal(await first.closed(), 4409);
  assert.equal(second.closeCode, null);
});

test('a view that did not change is not sent, and the numbers have no gaps', async (t) => {
  const p = await phones(t, ['Kira']);
  const { client } = await p.player('10.0.0.1', 'Kira');
  await sleep(300);
  const before = views(client);
  const mapId = p.dm.dm.open.id;
  assert.ok((await p.dm.send({ name: 'map.rename', mapId, text: 'Private' })).ok);
  const spy = await p.dm.send({
    name: 'token.add', mapId, kind: 'monster', art: 'orc', text: 'spy', label: '', size: 'medium', count: 1, near: { col: 9, row: 9 }, hp: 5, rules: null, player: null,
  });
  assert.ok(spy.ok);
  await p.guest('10.0.0.2');
  await sleep(300);
  assert.equal(views(client), before);
  assert.ok((await p.dm.send({ name: 'token.shown', tokenId: spy.id ?? '', shown: true })).ok);
  await until(() => client.game.tokens.length === 3, 'the spy');
  const revs = client.messages.flatMap((m) => (m.t === 'view' ? [m.view.rev] : []));
  assert.deepEqual(revs, revs.map((_, i) => i));
});

test('a player added in the dark is not told to guests, once another is known', async (t) => {
  const p = await phones(t, ['Kira']);
  const guest = await p.guest('10.0.0.1');
  p.from = OWN;
  await new Client(p.port, 'table').ready(); // now Kira is known
  const { id: mapId, play } = p.dm.dm.open;
  assert.ok(play);
  const { cols, rows } = play.grid;
  const all = emptySet(cols, rows);
  for (let i = 0; i < cols * rows; i += 1) putSquare(all, cols, { col: i % cols, row: Math.floor(i / cols) }, true);
  assert.ok((await p.dm.send({ name: 'areas.set', gridId: play.gridId, action: 'hide', squares: encodeSet(all) })).ok);
  await sleep(200);
  const before = guest.messages.filter((m) => m.t !== 'beat').length;
  assert.ok((await p.dm.send({
    name: 'token.add', mapId, kind: 'player', art: 'wizard', text: 'Secret', label: '', size: 'medium', count: 1, near: { col: 9, row: 9 }, hp: null, rules: null, player: null,
  })).ok);
  await sleep(200);
  assert.equal(guest.messages.filter((m) => m.t !== 'beat').length, before);
  assert.ok(guest.raw.every((text) => !text.includes('Secret')));
});

test('removed: the next message has no map. Then a new code closes it', async (t) => {
  const p = await phones(t, ['Kira', 'Tom']);
  const { client, cookie } = await p.player('10.0.0.1', 'Kira');
  const { client: tom } = await p.player('10.0.0.2', 'Tom');
  const seen = client.raw.length;
  assert.ok((await p.dm.send({ name: 'phone.remove', phoneId: p.dm.dm.phones.playing[0]?.id ?? '' })).ok);
  await until(() => client.raw.slice(seen).some((text) => text.includes('"removed"')), 'the news');
  assert.ok(client.raw.slice(seen).every((text) => !/"map"|"tiles"|"turn"/.test(text)));
  assert.ok((await p.dm.send({ name: 'phone.newCode' })).ok);
  assert.equal(await client.closed(), 4401);
  assert.equal(await p.open('10.0.0.1', cookie).closed(), 4401);
  assert.equal(tom.closeCode, null);
  assert.deepEqual(await move(tom, { col: 9, row: 9 }), { ok: true });
});

test('a phone sends at most 1 KB', async (t) => {
  const p = await phones(t);
  const phone = await p.guest('10.0.0.1');
  phone.ws.send('x'.repeat(1025));
  assert.equal(await phone.closed(), 1009);
});

test('a guest that alternates its choice at 5 a second: the DM approves another and removes a third', async (t) => {
  const p = await phones(t, ['Kira', 'Tom', 'Ash']);
  const third = await p.player('192.168.1.51', 'Ash');
  const pest = await p.guest('192.168.1.52');
  const other = await p.guest('192.168.1.53');
  const pick = (client: Client, name: string): string => client.guest.characters.find((c) => c.name === name)?.id ?? '';
  const lists = new Set<string>();
  const answers: Result[] = [];
  assert.ok((await other.send({ name: 'player.ask', characterId: pick(other, 'Tom') })).ok);
  const names = ['Kira', 'Tom', 'Kira', 'Tom', 'Kira', 'Tom', 'Kira', 'Tom', 'Kira', 'Tom'];
  for (const [i, name] of names.entries()) {
    if (i % 5 === 0 && i > 0) p.skip(1000);
    answers.push(await pest.send({ name: 'player.ask', characterId: pick(pest, name) }));
    lists.add(p.dm.dm.phones.waiting.map((w) => w.id).join());
    await sleep(60);
    if (i !== 5) continue;
    const request = p.dm.dm.phones.waiting[0] ?? assert.fail('nobody waits');
    assert.equal(request.name, 'Tom', 'the older one stays first');
    assert.deepEqual(await p.dm.send({ name: 'phone.approve', requestId: request.id, replaces: null }), { ok: true });
    const playing = p.dm.dm.phones.playing.find((x) => x.name === 'Ash') ?? assert.fail('Ash is not played');
    assert.deepEqual(await p.dm.send({ name: 'phone.remove', phoneId: playing.id }), { ok: true });
  }
  assert.deepEqual(answers.map((a) => (a.ok ? 'ok' : a.error)), ['ok', 'ok', 'ok', ...Array<string>(7).fill('wait')]);
  assert.ok(lists.size <= 5, `${lists.size} different lists`);
  assert.equal(other.game.me.name, 'Tom');
  assert.equal(third.client.guest.news?.kind, 'removed');
});

test('5 commands a second for each phone, also over two connections', async (t) => {
  const p = await phones(t);
  const cookie = p.admit('10.0.0.1');
  const first = p.open('10.0.0.1', cookie);
  await first.ready();
  for (let i = 0; i < 3; i += 1) assert.ok((await first.send({ name: 'player.cancel' })).ok);
  const second = p.open('10.0.0.1', cookie);
  await second.ready();
  const results = await Promise.all(Array.from({ length: 5 }, () => second.send({ name: 'player.cancel' })));
  assert.equal(results.filter((x) => x.ok).length, 2);
  const other = await p.guest('10.0.0.1');
  assert.ok((await other.send({ name: 'player.cancel' })).ok);
  p.skip(1000);
  assert.ok((await second.send({ name: 'player.cancel' })).ok);
});

test('the first move of each phone in a second passes; all others share 10', async (t) => {
  const names = ['A1', 'B2', 'C3', 'D4', 'E5'];
  const p = await phones(t, names);
  const clients: Client[] = [];
  for (const [i, name] of names.entries()) clients.push((await p.player(`10.0.0.${i + 1}`, name)).client);
  const guest = await p.guest('10.0.0.9');
  p.skip(2000);
  // Refused without being counted.
  const key = clients[0]?.game.map?.key ?? '';
  for (let i = 0; i < 5; i += 1) {
    const result = await guest.send({ name: 'player.move', key, from: { col: 1, row: 1 }, to: { col: 2, row: 1 }, input: 'tap' });
    assert.deepEqual(result, { ok: false, error: 'not-allowed' });
  }
  let passed = 0;
  for (const client of clients.slice(0, 4)) {
    const row = 14 + clients.indexOf(client);
    for (let col = 5; col < 10; col += 1) {
      const result = await move(client, { col, row });
      if (result.ok) passed += 1;
      else assert.equal(result.error, 'busy');
    }
  }
  assert.equal(passed, 4 + 10);
  assert.ok(clients[4]);
  assert.deepEqual(await move(clients[4], { col: 5, row: 19 }), { ok: true });
  assert.deepEqual(await move(clients[4], { col: 6, row: 19 }), { ok: false, error: 'busy' });
});

test('4 pages of guests for one address, but any number on the laptop', async (t) => {
  const p = await phones(t);
  for (let i = 0; i < 4; i += 1) await p.guest('10.0.0.1');
  assert.equal(await p.open('10.0.0.1', p.admit('10.0.0.1')).closed(), 4429);
  await p.guest('10.0.0.2');
  for (let i = 0; i < 6; i += 1) await p.guest(OWN);
});

test('24 pages; an approved phone takes the place of a guest that has not asked', async (t) => {
  const p = await phones(t, ['Kira', 'Tom']);
  const { client, cookie } = await p.player('10.0.0.1', 'Kira');
  client.ws.close();
  await client.closed();
  const guests: Client[] = [];
  for (let i = 0; i < 24; i += 1) guests.push(await p.guest(`10.0.1.${i}`));
  const [asks] = guests;
  assert.ok(asks);
  const tom = asks.guest.characters.find((c) => c.name === 'Tom')?.id ?? '';
  assert.ok((await asks.send({ name: 'player.ask', characterId: tom })).ok);
  assert.equal(await p.open('10.0.2.1', p.admit('10.0.2.1')).closed(), 4429);
  await p.open('10.0.0.1', cookie).ready();
  assert.equal(await guests[1]?.closed(), 4429);
  assert.ok(guests.every((g, i) => i === 1 || g.closeCode === null));
  // Phones do not take the places of tables.
  p.from = '10.0.0.3';
  await new Client(p.port, 'table').ready();
});

test('20 new WebSockets in 10 s, apart from those of the table', async (t) => {
  const p = await phones(t);
  for (let i = 0; i < 20; i += 1) assert.equal(await p.open('10.0.0.1', '').closed(), 4401);
  assert.equal(await p.open('10.0.0.1', '').refused(), 429);
  await new Client(p.port, 'table').ready();
  assert.equal(await new Client(p.port, 'dm').closed(), 4401);
  p.skip(10_000);
  assert.equal(await p.open('10.0.0.1', '').closed(), 4401);
});

// ---- The table's mouse

test('a table hears whether its mouse works, and when that changes', async (t) => {
  const p = await phones(t);
  const table = new Client(p.port, 'table');
  const other = new Client(p.port, 'table', { cookie: `dmtk-table=${'o'.repeat(43)}` });
  await table.ready();
  await other.ready();
  const told = (client: Client): boolean[] => client.messages.flatMap((m) => (m.t === 'mouse' ? [m.allowed] : []));
  assert.deepEqual([told(table), told(other)], [[true], [false]]);
  const [welcome] = other.messages;
  assert.ok(welcome?.t === 'welcome' && welcome.screen !== null);
  const row = await until(() => p.dm.dm.tables.find((x) => x.number === welcome.screen), 'the row');
  assert.equal(row.mayMove, false);
  assert.ok((await p.dm.send({ name: 'table.allow', tableId: row.id })).ok);
  await until(() => told(other).length === 2 && told(table).length === 2, 'the messages');
  assert.deepEqual([told(table), told(other)], [[true, false], [false, true]]);
});

test('the allowed mouse moves while two other tables send moves without pause', async (t) => {
  const p = await phones(t);
  const table = new Client(p.port, 'table');
  await table.ready();
  const [token] = table.table.tokens;
  assert.ok(token);
  const cmd = (col: number): Command => ({ name: 'token.move', tokenId: token.id, to: { col, row: 9 }, input: 'drag' });
  const others = ['a', 'b'].map((c) => new Client(p.port, 'table', { cookie: `dmtk-table=${c.repeat(43)}` }));
  for (const other of others) await other.ready();
  for (let i = 0; i < 5; i += 1) {
    const refused = Promise.all(others.flatMap((other) => Array.from({ length: 8 }, () => other.send(cmd(3)))));
    assert.deepEqual(await table.send(cmd(10 + i)), { ok: true });
    assert.ok((await refused).every((x) => !x.ok && x.error === 'mouse-off'));
  }
});

test('the allowed table gets in when all places are taken', async (t) => {
  const p = await phones(t);
  const strangers: Client[] = [];
  for (let i = 0; i < 16; i += 1) {
    p.from = `10.0.1.${i % 4}`;
    const stranger = new Client(p.port, 'table', { cookie: '' });
    await stranger.ready();
    strangers.push(stranger);
  }
  p.from = '10.0.0.1';
  assert.equal(await new Client(p.port, 'table', { cookie: '' }).refused(), 503);
  const table = new Client(p.port, 'table');
  await table.ready();
  await table.send({ name: 'table.status', status: SCREEN });
  assert.equal(await strangers.at(-1)?.closed(), 4429);
  // Behind one address too.
  table.ws.close();
  await table.closed();
  p.from = '10.0.1.0';
  await new Client(p.port, 'table').ready();
  assert.equal(await strangers[12]?.closed(), 4429, 'there was a free place, but not at this address');
});

// ---- Nobody starves

test('24 phones that reconnect and move at the limit: table and DM connect, and a DM moves in under 250 ms', { timeout: 60_000 }, async (t) => {
  const names = Array.from({ length: 24 }, (_, i) => `P${i}`);
  const p = await phones(t, names);
  const known: { cookie: string; client: Client; address: string }[] = [];
  for (const [i, name] of names.entries()) {
    const address = `10.0.1.${i}`;
    known.push({ ...(await p.player(address, name)), address });
    if (i % 4 === 3) p.skip(1000); // the DM's own messages are counted too
  }
  let isOver = false;
  const busyPhone = async (phone: typeof known[number], i: number): Promise<void> => {
    for (let n = 0; !isOver; n += 1) {
      if (n % 10 === 9) {
        phone.client = p.open(phone.address, phone.cookie);
        await until(() => phone.client.messages.some((m) => m.t === 'view') || phone.client.refusedWith !== null || phone.client.closeCode !== null, 'an end');
      }
      if (phone.client.closeCode === null && phone.client.refusedWith === null) {
        await move(phone.client, { col: 2 + n % 30, row: i % 20 }).catch(() => undefined);
      }
      await sleep(100);
    }
  };
  const all = Promise.all(known.map(busyPhone));
  try {
    const [token] = p.dm.dm.open.tokens;
    assert.ok(token);
    const waits: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      p.from = OWN;
      const table = new Client(p.port, 'table');
      const dm = new Client(p.port, 'dm', { cookie: p.cookie });
      await Promise.all([table.ready(), dm.ready()]);
      const from = performance.now();
      const to = { col: 3 + i, row: 21 };
      const moved = await dm.send({ name: 'token.move', mapId: dm.dm.open.id, tokenId: token.id, to, input: 'drag' });
      assert.ok(moved.ok, JSON.stringify(moved));
      await until(() => table.raw.some((text) => text.includes(`"col":${to.col},"row":21`)), 'the table');
      waits.push(performance.now() - from);
      for (const client of [table, dm]) {
        client.ws.close();
        await client.closed();
      }
    }
    assert.ok(Math.max(...waits) < 250, `${waits.map(Math.round).join(' ')} ms`);
  } finally {
    isOver = true;
    await all;
  }
});
