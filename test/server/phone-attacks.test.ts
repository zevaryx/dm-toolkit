/**
 * Attacks on player phones in the server: a random session of DMs, a table and phones, in which every view of a phone
 * is compared with what the database says it may see, and which phone moved which token.
 */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { MIGRATIONS } from '../../src/server/schema.ts';
import type { Actor } from '../../src/server/session.ts';
import type { Command, PlayerView, Result, Square, TokenSize } from '../../src/shared/protocol.ts';
import { sizeInSquares } from '../../src/shared/squares.ts';
import { box, campaignRig, DM, ok, phoneActor, SAMPLE_GRID } from './campaign-rig.ts';
import type { CampaignRig } from './campaign-rig.ts';
import { join6, openDm, openPhone, openTable, PHONE_KEY, play, startApp, until } from './helpers.ts';
import { makeOlder } from './old-campaign.ts';

/** Numbers from a seed, so that a failure can be repeated. */
function dice(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

interface Row { id: string; kind: string; name: string; label: string; shown: number; known: number; size: TokenSize; col: number; row: number }

function onTable(r: CampaignRig): Row[] {
  return r.db.sql.prepare(`SELECT token.id, kind, token.name, label, shown, known, size, col, row FROM token JOIN placement ON token_id = token.id
    WHERE map_id = (SELECT table_map_id FROM campaign)`).all() as unknown as Row[];
}
function revealedAt(r: CampaignRig): (at: Square) => boolean {
  const map = r.db.sql.prepare('SELECT cols, rows, revealed FROM map WHERE id = (SELECT table_map_id FROM campaign)').get() as { cols: number; rows: number; revealed: Uint8Array };
  const bits = JSON.stringify([...map.revealed]);
  const set = JSON.parse(bits) as number[];
  // The bit order is found by asking the encoder once: a square set with one square.
  const one = Buffer.from(box({ ...SAMPLE_GRID, cols: map.cols, rows: map.rows }, { col: 1, row: 0 }, { col: 1, row: 0 }), 'base64');
  const isLowFirst = one[0] === 2;
  return ({ col, row }) => {
    const n = row * map.cols + col;
    return ((set[n >> 3] ?? 0) >> (isLowFirst ? n & 7 : 7 - (n & 7)) & 1) === 1;
  };
}
function isSeen(r: CampaignRig, t: Row): boolean {
  const lit = revealedAt(r);
  const side = sizeInSquares(t.size);
  for (let c = 0; c < side; c += 1) for (let w = 0; w < side; w += 1) if (!lit({ col: t.col + c, row: t.row + w })) return false;
  return t.shown === 1;
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`a random session, seed ${seed}: phones see only what they may, and move only their own token`, { timeout: 120_000 }, async (t) => {
    const r = await campaignRig(t);
    const roll = dice(seed * 7919);
    const pick = <T>(list: readonly T[]): T | undefined => list[roll(list.length)];
    const any = (): Square => ({ col: roll(40), row: roll(22) });
    const phones: Actor[] = [];
    let connected = new Set<Actor>();
    for (let i = 0; i < 5; i += 1) {
      const address = `192.168.1.${100 + i}`;
      const admitted = r.session.phones.admit({ cookies: undefined, secure: false, address, own: true, key: PHONE_KEY, userAgent: 'iPhone' });
      assert.ok(admitted.ok && admitted.cookie);
      const actor = phoneActor(r.session.phones.check(admitted.cookie.split(';')[0], false) ?? assert.fail());
      r.session.playerJoined(actor.connId, actor.clientId, address, true);
      phones.push(actor);
      connected.add(actor);
    }
    let names = 0;
    let secrets = new Set<string>();
    let cover: 'handout' | 'setup' | null = null;
    let backup = '';
    let hasSeenAny = false;
    const letter = await ok(r.dm({ name: 'handout.text', text: 'Private title', body: 'Body' }));
    const log: string[] = [];
    const maps = [r.mapId(), await ok(r.dm({ name: 'map.starter', starterId: 'cave' }))];
    /** What each phone plays, as the DM sees it. */
    const playing = (): Map<string, string> => new Map(r.view().phones.playing.map((p) => [p.id, p.tokenId]));
    const viewOf = (phone: Actor): PlayerView => {
      const view = r.session.viewFor(phone);
      assert.ok(view.role === 'player');
      return view;
    };

    function check(): void {
      const tokens = onTable(r);
      const mine = playing();
      const all = r.db.sql.prepare("SELECT id, name, shown, known FROM token WHERE kind = 'player'").all() as unknown as Pick<Row, 'id' | 'name' | 'shown' | 'known'>[];
      hasSeenAny = all.length > 0 && (hasSeenAny || all.some((x) => x.known === 1));
      for (const phone of phones) {
        const view = viewOf(phone);
        const text = JSON.stringify(view);
        for (const { id } of tokens) assert.ok(!text.includes(id), 'a private id');
        for (const word of ['Private', '"hp"', '"note"', ...secrets]) assert.ok(!text.includes(word), `${word} in ${text.slice(0, 300)}`);
        const own = mine.get(phone.clientId);
        assert.equal(view.stage === 'playing', own !== undefined);
        if (view.stage === 'guest') {
          const may = all.filter((x) => x.shown === 1 && (x.known === 1 || !hasSeenAny)).map((x) => x.name);
          assert.deepEqual(view.characters.map((c) => c.name), may);
          continue;
        }
        assert.equal(view.cover, cover);
        if (cover) {
          assert.deepEqual([view.map, view.tokens, view.turn, view.me.tokenId], [null, [], null, null]);
          continue;
        }
        const seen = tokens.filter((x) => isSeen(r, x));
        const key = (x: { label: string; col: number; row: number }): string => `${x.label} ${x.col} ${x.row}`;
        assert.deepEqual(view.tokens.map(key).sort(), seen.map(key).sort());
        const at = seen.find((x) => x.id === own);
        const me = view.tokens.find((x) => x.id === view.me.tokenId);
        assert.deepEqual(me && key(me), at && key(at), 'its own token');
        if (view.turn && 'name' in view.turn) {
          const { name } = view.turn;
          assert.ok(all.some((x) => x.name === name && x.known === 1 && x.shown === 1), `the turn of ${name}`);
        }
      }
    }

    async function step(): Promise<void> {
      const phone = pick(phones) ?? assert.fail();
      const token = pick(r.view().open.tokens);
      const mapId = r.mapId();
      const dm = async (cmd: Command): Promise<Result> => {
        const result = await r.dm(cmd);
        log.push(`${cmd.name} ${result.ok ? 'ok' : result.error}`);
        return result;
      };
      switch (roll(24)) {
        case 0: case 1: {
          const kind = roll(3) ? 'player' : 'monster';
          const result = await dm({ name: 'token.add', mapId, kind, art: 'goblin', text: kind === 'player' ? `P${names}x` : `Secret${names}x`, label: '', size: pick(['tiny', 'medium', 'large', 'huge'] as const) ?? 'medium', count: 1, near: any(), hp: 7, rules: null, player: null });
          if (kind === 'monster' && result.ok) secrets.add(`Secret${names}x`);
          names += 1;
          break;
        }
        case 2: if (token) await dm({ name: 'token.delete', tokenId: token.id }); break;
        case 3: case 4: if (token) await dm({ name: 'token.shown', tokenId: token.id, shown: roll(3) > 0 }); break;
        case 5: if (token?.kind === 'player') await dm({ name: 'token.edit', tokenId: token.id, text: `P${names++}x`, label: '', size: pick(['tiny', 'large', 'medium'] as const) ?? 'medium' }); break;
        case 6: if (token?.kind === 'player') await dm({ name: 'token.takeOff', mapId, tokenId: token.id }); break;
        case 7: await dm({ name: 'token.place', mapId, near: { col: roll(20), row: roll(18) } }); break;
        case 8: await dm({ name: 'table.show', mapId: pick(maps) ?? '' }); break;
        case 9: await dm({ name: 'map.open', mapId: pick(maps) ?? '' }); break;
        case 10: case 11: {
          const from = { col: roll(20), row: roll(12) };
          await r.areas(roll(3) ? 'reveal' : 'hide', from, { col: from.col + roll(10), row: from.row + roll(10) });
          break;
        }
        case 12: await dm({ name: 'campaign.moves', allowed: roll(4) > 0 }); break;
        case 13: if ((await dm({ name: 'handout.show', handoutId: letter })).ok) cover = 'handout'; break;
        case 14: {
          const up = r.view().handouts.up;
          if (up && (await dm({ name: 'handout.hide', handoutId: up.id })).ok) cover = null;
          break;
        }
        case 15:
          if (cover === 'setup') {
            await dm({ name: 'fit.cancel' });
            cover = null;
          } else if ((await dm({ name: 'fit.open' })).ok) cover = 'setup';
          break;
        case 16: case 17: {
          const view = viewOf(phone);
          const row = view.stage === 'guest' ? pick(view.characters) : undefined;
          if (row) log.push(`ask ${JSON.stringify(await r.session.handle(phone, { name: 'player.ask', characterId: row.id }))}`);
          break;
        }
        case 18: case 19: {
          const w = pick(r.view().phones.waiting);
          if (w) await dm(roll(5) ? { name: 'phone.approve', requestId: w.id, replaces: w.current?.id ?? null } : { name: 'phone.refuse', requestId: w.id });
          break;
        }
        case 20:
          if (roll(2)) await dm({ name: 'phone.remove', phoneId: pick(r.view().phones.playing)?.id ?? 'x' });
          else await r.session.handle(phone, { name: 'player.release' });
          break;
        case 21:
          if (connected.has(phone)) {
            r.session.playerLeft(phone.connId, phone.clientId);
            connected.delete(phone);
          } else {
            r.session.playerJoined(phone.connId, phone.clientId, '192.168.1.100', true);
            connected.add(phone);
          }
          break;
        case 22:
          if (cover !== null) break;
          if (!backup) backup = await ok(r.dm({ name: 'backup.make' }));
          else if ((await dm({ name: 'backup.restore', backupId: backup })).ok) {
            hasSeenAny = false;
            // The maps are those of the backup.
            r.session.viewFor(DM);
          }
          break;
        case 23: {
          const { fight } = r.view();
          if (fight) await dm(roll(3) && fight.turnId ? { name: 'fight.next', seen: { round: fight.round, entryId: fight.turnId } } : { name: 'fight.end', fightId: fight.id });
          else {
            const ids = r.view().open.tokens.map((x) => x.id);
            if (ids.length > 0) await dm({ name: 'fight.make', mapId, groups: ids.map((id, i) => ({ tokenIds: [id], score: i, modifier: null })), lines: [{ text: 'Private line', score: 3 }] });
            const made = r.view().fight;
            if (made) await dm({ name: 'fight.start', fightId: made.id });
          }
        }
      }
    }

    async function tryMove(): Promise<void> {
      const phone = pick(phones) ?? assert.fail();
      const view = viewOf(phone);
      const where = (): string[] => (r.db.sql.prepare('SELECT token_id, map_id, col, row FROM placement').all() as Record<string, unknown>[]).map((x) => JSON.stringify(x)).sort();
      const before = where();
      const mine = playing().get(phone.clientId);
      const seen = view.stage === 'playing' ? view.tokens.find((x) => x.id === view.me.tokenId) : undefined;
      const from = roll(5) && seen ? { col: seen.col, row: seen.row } : any();
      const key = view.stage === 'playing' ? view.map?.key ?? 'x' : 'x';
      const result = await r.session.handle(phone, { name: 'player.move', key, from, to: any(), input: 'tap' });
      const after = where();
      const changed = after.filter((x) => !before.includes(x));
      assert.equal(changed.length, result.ok ? changed.length : 0, 'a refused move moves nothing');
      assert.ok(changed.length <= 1);
      if (changed[0]) {
        assert.ok(changed[0].includes(mine ?? '?'), 'only its own token');
        const token = onTable(r).find((x) => x.id === mine) ?? assert.fail('on the map at the table');
        assert.ok(isSeen(r, token), 'only onto revealed squares');
        assert.ok(r.view().campaign.playersMayMove && cover === null, 'not while it is locked or covered');
      }
      // No other command reaches a token.
      for (const cmd of [{ name: 'token.move', tokenId: pick(r.tableView().tokens)?.id ?? 'x', to: any(), input: 'tap' }] as Command[]) {
        assert.deepEqual(await r.session.handle(phone, cmd), { ok: false, error: 'not-allowed' });
      }
    }

    for (let i = 0; i < 500; i += 1) {
      await step();
      try {
        check();
        await tryMove();
        check();
      } catch (error) {
        t.diagnostic(`step ${i}: ${log.slice(-8).join('; ')}`);
        throw error;
      }
    }
    const count = (what: string): number => log.filter((l) => l === what).length;
    t.diagnostic(`approved ${count('phone.approve ok')}, shown ${count('table.show ok')}, restored ${count('backup.restore ok')}, turns ${count('fight.next ok')}`);
  });
}

for (const version of Array.from({ length: MIGRATIONS.length }, (_, i) => i + 1)) {
  test(`a campaign of database version ${version} without phones.json: phones join and play, and it is kept after a restart`, async (t) => {
    const first = await startApp(t);
    const cookie = await join6(first.port);
    const dm = await openDm(first.port, cookie);
    const add = (text: string, near: Square): Promise<Result> => dm.send({
      name: 'token.add', mapId: dm.dm.open.id, kind: 'player', art: 'fighter', text, label: '', size: 'medium', count: 1, near, hp: null, rules: null, player: null,
    });
    assert.ok((await add('Kira', { col: 3, row: 3 })).ok);
    await first.close();
    await makeOlder(first.dataDir, version);
    await rm(join(first.dataDir, 'phones.json'));
    const next = await startApp(t, {}, first.dir, { newTable: true });
    const later = await openDm(next.port, cookie);
    const phone = await openPhone(next.port);
    await play(later, phone, 'Kira');
    await until(() => later.dm.phones.playing.length === 1, 'the phone');
    await next.close();
    const last = await startApp(t, {}, first.dir, { newTable: true });
    const back = await openPhone(last.port, { cookie: phone.cookie });
    assert.equal(back.game.me.name, 'Kira');
    // Nobody pressed Allow: no table may move.
    const table = await openTable(last.port);
    assert.deepEqual(await table.send({ name: 'token.move', tokenId: table.table.tokens[0]?.id ?? '', to: { col: 9, row: 9 }, input: 'drag' }), { ok: false, error: 'mouse-off' });
  });
}

test('nonsense from a phone that plays: it moves nothing, and the app goes on', async (t) => {
  const app = await startApp(t);
  const dm = await openDm(app.port, await join6(app.port));
  for (const [i, text] of ['Kira', 'Tom'].entries()) {
    await dm.send({ name: 'token.add', mapId: dm.dm.open.id, kind: 'player', art: 'fighter', text, label: '', size: 'medium', count: 1, near: { col: 3 + i * 3, row: 3 }, hp: null, rules: null, player: null });
  }
  let phone = await openPhone(app.port);
  await play(dm, phone, 'Kira');
  const { cookie } = phone;
  const places = (): string => JSON.stringify(dm.dm.open.tokens.map(({ name, col, row }) => [name, col, row]));
  await until(() => dm.dm.open.tokens.length === 2, 'both tokens');
  const before = places();
  const tom = phone.game.tokens.find((x) => x.label === 'Tom')?.id;
  const key = phone.game.map?.key;
  const good = { name: 'player.move', key, from: { col: 3, row: 3 }, to: { col: 5, row: 5 }, input: 'tap' };
  const raw: unknown[] = [
    { t: 'cmd', id: 1, cmd: { ...good, to: { col: 1.5, row: 2 } } }, { t: 'cmd', id: 1, cmd: { ...good, to: { col: -1, row: 2 } } },
    { t: 'cmd', id: 1, cmd: { ...good, to: { col: 1e300, row: 2 } } }, { t: 'cmd', id: 1, cmd: { ...good, to: null } },
    { t: 'cmd', id: 1, cmd: { ...good, key: { toString: 1 } } }, { t: 'cmd', id: 1, cmd: { ...good, from: [3, 3] } },
    { t: 'cmd', id: 1, cmd: { name: '__proto__' } }, { t: 'cmd', id: 1, cmd: { name: 'player.ask', characterId: '__proto__' } },
    { t: 'cmd', id: 1, cmd: { name: 'token.move', tokenId: tom, to: { col: 9, row: 9 }, input: 'tap' } },
    { t: 'cmd', id: 1, cmd: { name: 'phone.approve', requestId: 'x', replaces: null } },
    { t: 'cmd', id: 1, cmd: { ...good, padding: 'x'.repeat(2000) } }, 'null', [], 5, '{"t":',
  ];
  for (const message of raw) {
    phone.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    await new Promise((resolve) => setTimeout(resolve, 60));
    if (phone.closeCode !== null) phone = await openPhone(app.port, { cookie });
    assert.equal(places(), before, JSON.stringify(message).slice(0, 120));
    assert.equal(phone.game.me.name, 'Kira');
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.deepEqual(await phone.send(Object.assign({ tokenId: tom, mapId: 'x' }, good)), { ok: true });
  await until(() => dm.dm.open.tokens.find((x) => x.name === 'Kira')?.col === 5, 'its own token');
  assert.equal(dm.dm.open.tokens.find((x) => x.name === 'Tom')?.col, 6);
});
