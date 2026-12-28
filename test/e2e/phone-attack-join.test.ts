/** Attacks on joining and coming back: asleep, restarts, restores, two DMs, many phones, and the state files. */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join as joinPath } from 'node:path';
import { test } from 'node:test';
import { button, LAPTOP, openDm, pace, press, seen } from './info-rig.ts';
import { approveNewest, attack, join, placeOf, player, stands } from './phone-attack-rig.ts';
import { drawn, PORTRAIT } from './phone-rig.ts';
import { openPage, PHONE_KEY, sleep, startDmClient, startPhoneClient, startProxy, until } from './real-helpers.ts';

const at = (col: number): { col: number; row: number } => ({ col, row: 8 });

test('approved, refused, removed and given away while the phone sleeps: it shows the answer when it wakes', { timeout: 200_000 }, async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: at(8) });
  await a.dm.addToken({ text: 'Tom', at: at(12) });
  const proxy = await startProxy(t, a.server.port);
  const { page, problems } = await openPage(a.browser, `${proxy.url}/play#${PHONE_KEY}`, { ...PORTRAIT, newTable: true });
  const p = player(page, problems);
  const asleep = async (work: () => Promise<unknown>): Promise<void> => {
    proxy.block();
    await sleep(300);
    await work();
    await sleep(2500);
    proxy.unblock('discard');
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
  };
  await p.press('Play Kira');
  await p.reads('Waiting for the DM.');
  await asleep(() => approveNewest(a.dm));
  await drawn(page);
  await stands(page, 'Kira', at(8));
  await asleep(() => a.dm.must({ name: 'phone.remove', phoneId: a.dm.view().phones.playing[0]?.id ?? '' }));
  await p.reads('The DM removed this phone from Kira.');
  assert.equal(await page.locator('.token').count(), 0);
  await until(() => p.isEnabled('Pick again'), '30 seconds', 40_000);
  const other = await startPhoneClient(t, a.server.url);
  await other.play(a.dm, 'Kira');
  await p.press('Pick again');
  await p.press('Play Tom');
  await p.reads('Waiting for the DM.');
  await asleep(() => a.dm.must({ name: 'phone.refuse', requestId: a.dm.view().phones.waiting[0]?.id ?? '' }));
  await p.reads('The DM did not approve this.');
  await until(() => p.isEnabled('Pick again'), '30 seconds', 40_000);
  await p.press('Pick again');
  // The character is deleted during its sleep.
  await p.press('Play Tom');
  await p.reads('Waiting for the DM.');
  await asleep(() => a.dm.must({ name: 'token.delete', tokenId: a.dm.tokenId('Tom') }));
  await p.reads('Tom cannot be picked now. Ask the DM.');
  assert.deepEqual(problems, []);
});

test('the app restarts with a request waiting: the phone is told to scan, and the playing one goes on by itself', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: at(8) });
  await a.dm.addToken({ text: 'Tom', at: at(12) });
  const kira = await join(a);
  const { page } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { ...PORTRAIT, newTable: true });
  const tom = player(page, [], 'Tom');
  await tom.press('Play Tom');
  await tom.reads('Waiting for the DM.');
  await a.server.stop();
  await sleep(1500);
  await a.server.start();
  await tom.reads('The code has changed.');
  await until(async () => await kira.page.locator('#lost').isHidden() && await kira.isEnabled('Move'), 'the playing phone', 15_000);
  const dm = await startDmClient(t, a.server.url);
  assert.deepEqual([dm.view().phones.waiting.length, dm.view().phones.playing.map((x) => x.name)], [0, ['Kira']]);
  // The same tab scans the code once more.
  await page.goto(`${a.server.url}/play#${PHONE_KEY}`);
  await tom.press('Play Tom');
  await approveNewest(dm);
  await drawn(page);
});

test('a restore with phones connected: one plays on, one picks again, and moves still work', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: at(8) });
  const backupId = await a.dm.must({ name: 'backup.make' });
  await a.dm.addToken({ text: 'Tom', at: at(12) });
  const kira = await join(a, 'Kira');
  const tom = await join(a, 'Tom');
  await a.dm.moveToken(a.dm.tokenId('Kira'), { col: 11, row: 11 });
  await stands(kira.page, 'Kira', { col: 11, row: 11 });
  await kira.press('Move');
  await kira.press('Up');
  await a.dm.must({ name: 'backup.restore', backupId });
  await tom.reads('Your character was removed from the game.');
  await stands(kira.page, 'Kira', at(8));
  await until(() => kira.isEnabled('Move'), 'moves again');
  await kira.press('Move');
  await kira.press('Up');
  await kira.press('Move here');
  await a.dm.waitFor(() => placeOf(a.dm, 'Kira').row === 7, 'the move');
  await a.server.stop();
  const file = JSON.parse(await readFile(joinPath(a.server.dataDir, 'phones.json'), 'utf8')) as { phones: unknown[] };
  assert.equal(file.phones.length, 1);
  assert.deepEqual([...kira.problems, ...tom.problems], []);
});

test('two DM pages with the Phones screen open: the second answer says so, and the row goes everywhere', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: at(8) });
  const dms = [await openDm(a.browser, a.server.url, LAPTOP), await openDm(a.browser, a.server.url, PORTRAIT)];
  const phone = await startPhoneClient(t, a.server.url);
  await phone.ask('Kira');
  for (const dm of dms) {
    await dm.page.getByRole('button', { name: '1 asking: phones waiting to join' }).click();
    await button(dm.sheet, /^Approve Phone \d\d as Kira$/).waitFor();
  }
  await pace();
  await Promise.all(dms.map((dm) => press(dm.sheet, /^Approve Phone \d\d as Kira$/)));
  await phone.waitFor((v) => v.stage === 'playing', 'the map');
  for (const dm of dms) await seen(dm.sheet, 'Connected');
  const said = await Promise.all(dms.map((dm) => dm.sheet.locator('.ph-message').textContent()));
  assert.equal(said.filter((s) => /now plays Kira/.test(s ?? '')).length, 1, said.join(' / '));
  assert.equal(said.filter((s) => s === 'This was already answered.').length, 1, said.join(' / '));
});

for (const [name, spoil] of [
  ['cut in the middle', (s: string) => s.slice(0, s.length / 2)],
  ['empty', () => ''],
  ['missing', null],
  ['with an entry twice', (s: string) => { const f = JSON.parse(s); f.phones.push(f.phones[0]); return JSON.stringify(f); }],
  ['with a byte order mark, as Notepad saves it', (s: string) => `\ufeff${s}`],
  ['with one bad entry beside a good one', (s: string) => { const f = JSON.parse(s); f.phones.push({ ...f.phones[0], id: 'x', number: 7 }); return JSON.stringify(f); }],
] as [string, ((s: string) => string) | null][]) {
  test(`phones.json ${name}: the app starts, and a phone can join`, async (t) => {
    const a = await attack(t);
    await a.dm.addToken({ text: 'Kira', at: at(8) });
    const first = await startPhoneClient(t, a.server.url);
    await first.play(a.dm, 'Kira');
    await a.server.stop();
    const path = joinPath(a.server.dataDir, 'phones.json');
    if (spoil) await writeFile(path, spoil(await readFile(path, 'utf8')));
    else await (await import('node:fs/promises')).rm(path);
    await a.server.start();
    const dm = await startDmClient(t, a.server.url);
    t.diagnostic(`${name}: ${dm.view().phones.playing.length} playing; ${a.server.lines.filter((l) => /phones\.json/.test(l)).join(' ')}`);
    if (dm.view().phones.playing.length === 0) {
      const again = await startPhoneClient(t, a.server.url);
      await again.play(dm, 'Kira');
    }
    assert.equal(dm.view().phones.playing.length, 1);
  });
}

test('24 phones play, the 25th is told, and one that sleeps comes back although all pages are taken', { timeout: 200_000 }, async (t) => {
  const a = await attack(t);
  const names = Array.from({ length: 25 }, (_, i) => `P${i + 1}`);
  for (const [i, text] of names.entries()) await a.dm.addToken({ text, at: { col: 2 + (i % 12) * 3, row: 2 + Math.floor(i / 12) * 4 } });
  const phones = [];
  for (const text of names.slice(0, 24)) {
    const phone = await startPhoneClient(t, a.server.url);
    await phone.play(a.dm, text);
    phones.push(phone);
  }
  const { page } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { ...PORTRAIT, newTable: true });
  const late = player(page, [], 'P25');
  await late.reads('Too many phones are connected.');
  const first = phones[0] ?? assert.fail();
  await first.close();
  await late.reads('Who are you playing?');
  const back = await startPhoneClient(t, a.server.url, { cookie: first.cookie });
  assert.equal(back.game().me.name, 'P1');
  await late.reads('Too many phones are connected.');
  // One is removed: there is room again, by itself.
  await a.dm.must({ name: 'phone.remove', phoneId: a.dm.view().phones.playing[5]?.id ?? '' });
  await phones[5]?.close();
  await late.press('Play P25');
  await approveNewest(a.dm);
  await drawn(page);
  const moved = await Promise.all([back, ...phones.slice(1, 5), ...phones.slice(6)].map((phone) => {
    const own = phone.game().tokens.find((x) => x.id === phone.game().me.tokenId) ?? assert.fail();
    return phone.move({ col: own.col, row: own.row + 1 });
  }));
  assert.deepEqual(moved.filter((r) => !r.ok), []);
});
