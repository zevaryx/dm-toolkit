/** Sound packs over real connections: commands that are not well formed, from screens that may not, and at once. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLOSE } from '../../src/shared/protocol.ts';
import { SOUND_PACKS } from '../../src/shared/sound-packs.ts';
import { join6, openDm, openPhone, openTable, startApp, until } from './helpers.ts';
import type { Client } from './helpers.ts';
import { inPack } from './pack-helpers.ts';

const state = (dm: Client): string => JSON.stringify([dm.dm.sound.packs, dm.dm.sound.librarySize]);

test('bad pack commands change nothing, and other screens may send none', async (t) => {
  const app = await startApp(t);
  const cookie = await join6(app.port);
  const dm = await openDm(app.port, cookie);
  const before = state(dm);

  const ids: unknown[] = ['nothing', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '', ' space',
    'Space', 'space\u0000', 'a'.repeat(5000), 0, 1, true, {}, [], ['space'], { toString: 'space' }];
  const bad: object[] = [
    ...ids.map((packId) => ({ name: 'sound.pack', packId, on: true })),
    ...ids.map((packId) => ({ name: 'sound.putBack', packId })),
    ...[undefined, null, 0, 1, 'true', 'false', {}].map((on) => ({ name: 'sound.pack', packId: 'space', on })),
    { name: 'sound.pack' }, { name: 'sound.putBack' }, { name: 'sound.starters' },
  ];
  // One that cannot be read ends the connection; one that only names no pack is answered with a refusal.
  let sender = dm;
  for (const cmd of bad) {
    if (sender.closeCode !== null) sender = await openDm(app.port, cookie);
    sender.ws.send(JSON.stringify({ t: 'cmd', id: 1000 + bad.indexOf(cmd), cmd }));
    const at = sender;
    const what = JSON.stringify(cmd).slice(0, 80);
    const answer = await until(() => at.messages.find((m) => m.t === 'result' && m.id === 1000 + bad.indexOf(cmd))
      ?? (at.closeCode !== null && { closed: at.closeCode }), what);
    if ('closed' in answer) assert.equal(answer.closed, CLOSE.badMessage, what);
    else assert.equal(answer.t === 'result' && answer.result.ok, false, what);
    if (bad.indexOf(cmd) % 20 === 19) await new Promise((resolve) => setTimeout(resolve, 1100)); // the limit on messages
  }
  const table = await openTable(app.port);
  const phone = await openPhone(app.port);
  for (const other of [table, phone]) {
    for (const cmd of [{ name: 'sound.pack', packId: 'space', on: true }, { name: 'sound.putBack', packId: null }]) {
      assert.equal((await other.send(cmd)).ok, false);
    }
  }
  const after = await openDm(app.port, cookie);
  assert.equal(state(after), before);

  assert.equal((await after.send({ name: 'sound.pack', packId: 'space', on: true })).ok, true);
  const views = [await openTable(app.port), await openPhone(app.port)];
  for (const other of [table, phone, ...views]) {
    const seen = other.raw.join('');
    for (const { name } of SOUND_PACKS) assert.ok(!seen.includes(name), `${name} was sent to another screen`);
  }
});

test('two DM devices that switch and put back at once add each sound once, and a restart keeps deletions', async (t) => {
  const app = await startApp(t);
  const cookie = await join6(app.port);
  const [a, b] = [await openDm(app.port, cookie), await openDm(app.port, cookie)];
  const start = a.dm.sound.librarySize;
  const on = { name: 'sound.pack', packId: 'space', on: true } as const;
  const results = await Promise.all([a.send(on), b.send(on), a.send(on), b.send(on)]);
  assert.deepEqual(results.map((r) => r.ok && r.added).sort(), [0, 0, 0, inPack('space').length].sort());
  await until(() => b.dm.sound.librarySize === start + inPack('space').length, 'the sounds, once');

  const listOf = async (port: number, of: string): Promise<{ id: string; name: string }[]> =>
    ((await (await fetch(`http://127.0.0.1:${port}/api/sounds`, { headers: { cookie: of } })).json()) as
      { sounds: { id: string; name: string }[] }).sounds;
  const hum = (await listOf(app.port, cookie)).find(({ name }) => name === 'Ship hum')?.id ?? '';
  assert.equal((await a.send({ name: 'sound.delete', soundId: hum })).ok, true);
  const back = { name: 'sound.putBack', packId: 'space' } as const;
  const twice = await Promise.all([a.send(back), b.send(back)]);
  assert.deepEqual(twice.map((r) => r.ok && r.added).sort(), [0, 1]);

  const rain = (await listOf(app.port, cookie)).find(({ name }) => name === 'Rain')?.id ?? '';
  assert.equal((await a.send({ name: 'sound.delete', soundId: rain })).ok, true);
  await app.close();
  const again = await startApp(t, {}, app.dir);
  const names = (await listOf(again.port, await join6(again.port))).map(({ name }) => name);
  assert.equal(names.includes('Rain'), false);
  assert.equal(names.filter((name) => name === 'Ship hum').length, 1);
});
