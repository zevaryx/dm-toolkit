/**
 * Phase 4 as a DM and players meet it: the real server, a DM on a phone and on a laptop at the same
 * time, and a table. Fights, hit points and what players may learn of them. Notes and handouts are
 * in real-info-notes.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Locator } from 'playwright';
import {
  button, field, hp, isFocused, isOff, LAPTOP, NARROW, nextTurn, openDm, openRecordedTable, order, pace, PHONE, press,
  room, seen, startFight, token, turn, waitTurn, waitWords,
} from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { startProxy, until } from './real-helpers.ts';

async function addToken(dm: Dm, o: { name: string; label?: string; count?: number; hp?: number }): Promise<void> {
  const { tokens } = dm;
  const before = dm.view().open.tokens.length;
  await dm.tab('Tokens');
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: o.label === undefined ? 'Player' : 'Monster', exact: true }).check();
  await field(tokens, o.label === undefined ? 'Name' : 'Private name').fill(o.name);
  if (o.label !== undefined) await field(tokens, 'Label players see').fill(o.label);
  if (o.count) await tokens.getByLabel('How many').fill(String(o.count));
  if (o.hp) await tokens.getByLabel('Hit points').filter({ visible: true }).fill(String(o.hp));
  await press(tokens, 'Add');
  await until(() => dm.view().open.tokens.length === before + (o.count ?? 1), o.name);
}
async function showToPlayers(dm: Dm, name: string): Promise<void> {
  await dm.tab('Tokens');
  await press(dm.tokens, new RegExp(`^${name},`));
  await press(dm.tokens, 'Shown to players');
  await until(() => token(dm, name).shown, `${name} shown`);
  await press(dm.tokens, 'Tokens');
}
/** From the row in the fight: type on the pad, then the button. */
async function change(dm: Dm, name: string, digits: string, what: string): Promise<void> {
  await press(dm.fight, new RegExp(`^${name}, `));
  await pace();
  for (const digit of digits) await press(dm.sheet, digit);
  await press(dm.sheet, what);
  await dm.sheet.waitFor({ state: 'hidden' });
}

test('a game night from the phone alone, with the laptop and the table following', { timeout: 180_000 }, async (t) => {
  const { server, browser, table } = await room(t);
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  await laptop.tab('Initiative');

  await addToken(phone, { name: 'Kira', hp: 30 });
  await addToken(phone, { name: 'Tom' });
  await addToken(phone, { name: 'Goblin', label: 'Goblin', count: 3, hp: 12 });
  await addToken(phone, { name: 'Ogre', label: 'Brute', hp: 40 });
  for (const name of ['Goblin 1', 'Goblin 2', 'Goblin 3']) await showToPlayers(phone, name);
  assert.equal(hp(laptop, 'Kira'), '30/30/0');
  assert.equal(hp(laptop, 'Tom'), 'none');

  // ---- New fight: typed totals, rolled monsters, a line
  const { fight } = phone;
  await phone.tab('Initiative');
  await press(fight, 'New fight');
  await field(fight, 'Initiative for Kira').fill('15');
  await field(fight, 'Initiative for Tom').fill('15');
  assert.equal(await fight.getByRole('checkbox', { name: /^Goblin 1, 2, 3/ }).isChecked(), true);
  assert.equal(await fight.getByRole('checkbox', { name: /^Ogre/ }).isChecked(), false);
  await press(fight, 'Raise modifier for Goblin 1, 2, 3');
  await press(fight, 'Raise modifier for Goblin 1, 2, 3');
  await field(fight, 'Initiative for Ogre').fill('99');
  await press(fight, 'Add a line');
  await field(fight, 'Name').fill('Lair "action" 🔥');
  await field(fight, 'Number').fill('-20');
  await press(fight, 'Make the order');
  await button(fight, 'Start round 1').waitFor();
  const goblins = phone.view().fight?.entries.filter((e) => e.name.startsWith('Goblin')) ?? [];
  assert.equal(new Set(goblins.map((e) => e.score)).size, 1, 'one roll for the kind');
  assert.ok((goblins[0]?.score ?? 0) >= 3 && (goblins[0]?.score ?? 0) <= 22, `rolled ${goblins[0]?.score}`);
  await seen(fight, /^Kira(,| and) .*Tom.* (both|all) have 15\. Kira goes first\.$/);
  await laptop.fight.getByRole('heading', { name: 'Order made' }).waitFor();
  assert.equal(await table.words(), '');

  // ---- Change order: known places for the rest, whatever was rolled
  await press(fight, 'More');
  await press(fight, 'Change order');
  for (const n of [1, 2, 3]) {
    await field(fight, `Initiative for Goblin ${n}`).fill('10');
    await field(fight, `Initiative for Goblin ${n}`).press('Enter');
    await until(() => phone.view().fight?.entries.find((e) => e.name === `Goblin ${n}`)?.score === 10, 'the number');
  }
  await press(fight, 'Move Tom up');
  await until(() => order(laptop).join() === 'Ogre,Tom,Kira,Goblin 1,Goblin 2,Goblin 3,Lair "action" 🔥', `the order, not ${order(laptop).join()}`);
  await press(fight, 'Done');
  await pace();
  await press(fight, 'Start round 1');
  await until(() => turn(laptop) === '1 Ogre', 'the start');
  await seen(fight, 'The table shows no turn.');
  assert.equal(await table.words(), '');
  await laptop.strip.getByText('Round 1: Ogre').waitFor();

  await nextTurn(phone);
  await waitTurn(table, 'Tom');
  await nextTurn(phone);
  await waitTurn(table, 'Kira');
  await until(async () => (await laptop.fight.locator('[data-now]').getAttribute('aria-label'))?.startsWith('Kira, now') ?? false, 'Kira on the laptop');

  // ---- Damage, heal, temporary, undo
  await change(phone, 'Kira', '8', 'Damage');
  await phone.message.getByText('Kira: 8 damage. 22 of 30 left.').waitFor();
  await change(phone, 'Kira', '5', 'Temporary');
  assert.equal(hp(laptop, 'Kira'), '22/30/5');
  await change(phone, 'Kira', '9', 'Damage');
  await phone.message.getByText('Kira: 9 damage, 5 of it temporary. 18 of 30 left.').waitFor();
  await change(phone, 'Kira', '99', 'Heal');
  assert.equal(hp(laptop, 'Kira'), '30/30/0');
  await press(phone.message, 'Undo');
  await until(() => hp(laptop, 'Kira') === '18/30/0', 'the undo on the laptop');
  await change(phone, 'Tom', '24', 'Set maximum');
  assert.equal(hp(laptop, 'Tom'), '24/24/0');

  // ---- Fireball
  await press(fight, 'More');
  await press(fight, 'Several tokens');
  for (const name of ['Kira', 'Goblin 1', 'Goblin 2', 'Goblin 3']) await fight.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) }).check();
  await press(fight, 'Half damage for Kira');
  await press(fight, 'Half damage for Goblin 2');
  await press(fight, 'Hit points for 4');
  await pace();
  for (const digit of '15') await press(phone.sheet, digit);
  await press(phone.sheet, 'Damage');
  await phone.message.getByText('15 damage to 4 tokens, half to 2 of them. At 0: Goblin 1, Goblin 3.').waitFor();
  assert.deepEqual(['Kira', 'Goblin 1', 'Goblin 2', 'Goblin 3'].map((n) => hp(laptop, n)), ['11/30/0', '0/12/0', '5/12/0', '0/12/0']);
  await press(phone.message, 'Undo');
  await until(() => hp(laptop, 'Goblin 1') === '12/12/0', 'the fireball undone');
  assert.deepEqual([hp(laptop, 'Kira'), hp(laptop, 'Goblin 2')], ['18/30/0', '12/12/0']);
  await press(fight, 'Initiative');

  // ---- At 0, out, back
  await change(phone, 'Goblin 1', '12', 'Damage');
  await phone.message.getByText('Goblin 1 is at 0 hit points.').waitFor();
  await pace();
  await press(phone.message, 'Take out of the fight');
  await until(() => !order(laptop).includes('Goblin 1'), 'Goblin 1 out');
  await laptop.fight.getByRole('heading', { name: 'Out of the fight' }).waitFor();
  await nextTurn(phone);
  await waitTurn(table, 'Goblin 2');
  await press(fight, 'Bring back Goblin 1');
  await until(() => order(laptop).join() === 'Ogre,Tom,Kira,Goblin 1,Goblin 2,Goblin 3,Lair "action" 🔥', 'its old place');
  assert.equal(turn(laptop), '1 Goblin 2');

  // ---- Reinforcements while the turn is on
  await addToken(phone, { name: 'Wolf', label: 'Wolf', hp: 11 });
  await showToPlayers(phone, 'Wolf');
  await phone.tab('Initiative');
  await press(fight, 'More');
  await press(fight, 'Add to fight');
  await field(fight, 'Initiative for Wolf').fill('10');
  await press(fight, 'Add');
  await seen(fight, 'Wolf added. Its turn comes this round.');
  await nextTurn(phone);
  await waitTurn(table, 'Goblin 3');
  await nextTurn(phone);
  await waitTurn(table, 'Wolf');
  await nextTurn(phone);
  await until(() => turn(laptop).startsWith('1 Lair'), 'the turn on the laptop');
  assert.equal(await table.words(), "Wolf's turn");
  await seen(fight, "The table still shows Wolf's turn.");
  await nextTurn(phone);
  await until(() => turn(laptop) === '2 Ogre', 'the turn on the laptop');
  await nextTurn(phone, fight, 'Previous turn');
  await until(() => turn(laptop).startsWith('1 Lair'), 'the turn on the laptop');
  // The strip above the map does the same.
  await phone.tab('Map');
  await nextTurn(phone, phone.strip);
  await until(() => turn(laptop) === '2 Ogre', 'the turn on the laptop');
  await nextTurn(phone, phone.strip);
  await waitTurn(table, 'Tom');

  // ---- End
  await phone.tab('Initiative');
  await press(fight, 'More');
  await press(fight, 'End fight');
  await press(phone.dialog, 'End fight');
  await seen(fight, 'Fight ended.');
  await waitWords(table, '');
  await seen(laptop.fight, 'No fight now.');
  assert.equal(await isOff(button(laptop.fight, 'New fight')), false);
  assert.equal(hp(laptop, 'Kira'), '18/30/0');
  for (const text of table.got) assert.ok(!/Ogre|Brute|Lair|"hp"|score|round/.test(text), text.slice(0, 400));
  assert.deepEqual([...phone.problems, ...laptop.problems, ...table.problems], []);
});

test('nothing reaches a table while a hidden creature has its turn, and a second table learns no more', { timeout: 90_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const add = (text: string, col: number, shown: boolean, kind: 'player' | 'monster'): Promise<string> =>
    client.addToken({ text, label: text === 'Assassin' ? 'Shade' : text, at: { col, row: 10 }, shown, kind, hp: 20 });
  await add('Kira', 10, true, 'player');
  await add('Goblin', 14, true, 'monster');
  const assassin = await add('Assassin', 18, false, 'monster');
  const phone = await openDm(browser, server.url, PHONE);
  await phone.tab('Initiative');
  await startFight(client, { Kira: 20, Assassin: 15, Goblin: 5 }, { 'Lair action': 10 });
  await waitTurn(table, 'Kira');

  // The table answers pings, so only what is not a ping counts.
  const views = (from: string[]): string[] => from.filter((x) => (JSON.parse(x) as { t: string }).t === 'view');
  await client.waitFor((v) => v.fight?.shownId === v.fight?.turnId, 'the mark');
  const before = views(table.got).length;
  await nextTurn(phone);
  await seen(phone.fight, "The table still shows Kira's turn.");
  await client.must({ name: 'hp.change', what: 'damage', amount: 15, targets: [{ id: assassin, half: false }] });
  await client.must({ name: 'token.condition', tokenId: assassin, condition: 'prone', on: true });
  await client.saveNote({ kind: 'token', id: assassin }, 'Poisoned blade');
  await client.moveToken(assassin, { col: 20, row: 12 });
  await client.must({ name: 'handout.text', text: 'Secret plan', body: 'Not yet' });

  const second = await openRecordedTable(browser, server.url);
  await waitTurn(second, 'Kira');
  await nextTurn(phone);
  assert.equal(turn(phone), '1 Lair action');
  await nextTurn(phone, phone.fight, 'Previous turn');
  await nextTurn(phone);
  await client.must({ name: 'fight.out', entryId: client.entry('Assassin').id, out: true });
  // A message that a table does get comes after all that it might have been sent.
  await nextTurn(phone);
  await waitTurn(table, 'Goblin');
  await waitTurn(second, 'Goblin');
  const during = views(table.got).slice(before);
  // The second table's coming may be told to nobody but the DM.
  assert.equal(during.length, 1, `one message, for the Goblin, not ${during.length}`);
  const strip = (x: string | undefined): unknown => {
    const { view } = JSON.parse(x ?? '{}') as { view: Record<string, unknown> };
    return { ...view, sound: null, rev: 0 };
  };
  assert.deepEqual(strip(views(second.got)[0]), strip(views(table.got)[before - 1]), 'its first view is the one that the first table had');
  for (const text of [...table.got, ...second.got]) {
    assert.ok(!/Assassin|Shade|Lair|Poisoned|Secret|Not yet|score|"hp"|"round"/.test(text), text.slice(0, 500));
    for (const { id, entry } of [{ id: assassin, entry: client.entry('Assassin').id }]) assert.ok(!text.includes(id) && !text.includes(entry));
  }

  // Shown in its own turn: token and mark in one step. Hidden again: both go.
  await client.must({ name: 'fight.out', entryId: client.entry('Assassin').id, out: false });
  await nextTurn(phone, phone.fight, 'Previous turn');
  await nextTurn(phone, phone.fight, 'Previous turn');
  assert.equal(turn(phone), '1 Assassin');
  assert.equal(await table.words(), "Goblin's turn");
  await client.must({ name: 'token.shown', tokenId: assassin, shown: true });
  for (const each of [table, second]) await waitTurn(each, 'Shade');
  await client.must({ name: 'token.shown', tokenId: assassin, shown: false });
  for (const each of [table, second]) await waitWords(each, '');
  assert.deepEqual([...phone.problems, ...table.problems, ...second.problems], []);
});

test('a restart in the middle of a fight loses nothing, and the table shows the same turn', { timeout: 90_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 30 });
  await client.addToken({ text: 'Goblin', at: { col: 14, row: 10 }, kind: 'monster', hp: 12, count: 3 });
  const wolf = await client.addToken({ text: 'Wolf', at: { col: 18, row: 10 }, kind: 'monster', hp: 11, shown: false });
  await client.saveNote({ kind: 'token', id: wolf }, 'Bites\nand runs\nthird line');
  await startFight(client, { Kira: 20, Wolf: 15, 'Goblin 1': 10, 'Goblin 2': 10, 'Goblin 3': 10 }, { Lair: 1 });
  await client.must({ name: 'fight.out', entryId: client.entry('Goblin 2').id, out: true });
  await client.must({ name: 'hp.change', what: 'temp', amount: 4, targets: [{ id: client.tokenId('Kira'), half: false }] });
  await client.must({ name: 'hp.change', what: 'damage', amount: 7, targets: [{ id: client.tokenId('Kira'), half: false }, { id: wolf, half: true }] });
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  for (const dm of [phone, laptop]) await dm.tab('Initiative');
  await nextTurn(phone);
  await until(() => turn(laptop) === '1 Wolf', 'the turn on the laptop');
  await waitTurn(table, 'Kira');
  const letter = await client.must({ name: 'handout.text', text: 'Letter', body: 'Come at dawn' });
  await client.must({ name: 'handout.show', handoutId: letter });
  await table.page.locator('#handout').getByText('Come at dawn').first().waitFor();

  const old = phone.view();
  await server.stop();
  await until(() => isOff(button(phone.fight, 'Next turn')), 'Next turn to be off without the server');
  await server.start();
  for (const dm of [phone, laptop]) {
    await until(() => dm.view() !== old && dm.view().tableCount === 1 && dm.view().otherDmCount === 1, 'everyone back', 20_000);
    const forget = (view: typeof old): unknown => ({ ...view.fight, entries: view.fight?.entries.map((e) => ({ ...e, token: { ...e.token, lastHpChange: null } })) });
    assert.deepEqual(forget(dm.view()), forget(old));
    assert.equal(hp(dm, 'Kira'), '27/30/0');
    assert.equal(hp(dm, 'Wolf'), '8/11/0');
    assert.equal(dm.view().handouts.up, null);
    await dm.bar.waitFor({ state: 'hidden' });
  }
  await table.page.locator('#handout').waitFor({ state: 'hidden' });
  await waitTurn(table, 'Kira');
  await seen(phone.fight, /^Bites\s+and runs\s+third line$/);
  await nextTurn(laptop);
  await waitTurn(table, 'Goblin 1');
  await until(() => turn(phone) === '1 Goblin 1', 'the turn on the phone');
  assert.deepEqual([...phone.problems, ...laptop.problems, ...table.problems], []);
});

test('going back to a backup made in the middle of a fight, with a handout up and Hit points open elsewhere', { timeout: 90_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 30 });
  await client.addToken({ text: 'Goblin', at: { col: 14, row: 10 }, kind: 'monster', hp: 12, count: 2 });
  await client.saveNote({ kind: 'token', id: kira }, 'As it was');
  await startFight(client, { Kira: 20, 'Goblin 1': 10, 'Goblin 2': 10 });
  await client.nextTurn();
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  await laptop.tab('Setup');
  await press(laptop.setup, 'Make backup now');
  await seen(laptop.setup, 'Backup made.');
  const kept = laptop.view();

  await client.must({ name: 'hp.change', what: 'damage', amount: 25, targets: [{ id: kira, half: false }] });
  await client.saveNote({ kind: 'token', id: kira }, 'Changed since');
  await client.must({ name: 'token.delete', tokenId: client.tokenId('Goblin 2') });
  await client.must({ name: 'fight.end', fightId: client.view().fight?.id ?? '' });
  await startFight(client, { Kira: 3 });
  const letter = await client.must({ name: 'handout.text', text: 'Letter', body: 'Come at dawn' });
  await client.must({ name: 'handout.show', handoutId: letter });
  await table.page.locator('#handout').getByText('Come at dawn').first().waitFor();
  await phone.tab('Initiative');
  await press(phone.fight, /^Kira, /);
  await seen(phone.sheet, '5 of 30');

  await laptop.setup.getByRole('button', { name: /^Restore / }).first().click();
  await laptop.dialog.getByText(/Maps, tokens, characters, hit points, notes, the fight, handouts, scenes, hidden areas and sound pack switches return to that time/).waitFor();
  await press(laptop.dialog, 'Restore');
  await seen(laptop.setup, 'Backup restored.');
  await seen(phone.sheet, '30 of 30');
  await until(() => phone.view().fight?.entries.length === 3, 'the fight of the backup');
  assert.deepEqual(phone.view().fight, kept.fight);
  assert.deepEqual(phone.view().open.tokens, kept.open.tokens);
  assert.equal(phone.view().handouts.up, null);
  await table.page.locator('#handout').waitFor({ state: 'hidden' });
  await waitTurn(table, 'Goblin 1');
  await press(phone.sheet, 'Close');
  await nextTurn(phone);
  await waitTurn(table, 'Goblin 2');
  assert.deepEqual(await client.handouts(), []);
  assert.deepEqual([...phone.problems, ...laptop.problems, ...table.problems], []);
});

test('two devices press Next at the same time, twice each: nobody is skipped', { timeout: 90_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  for (const [i, text] of ['Ann', 'Bob', 'Cid', 'Dan', 'Eve', 'Fay'].entries()) await client.addToken({ text, at: { col: 8 + i * 2, row: 10 }, hp: 10 });
  await startFight(client, { Ann: 20, Bob: 19, Cid: 18, Dan: 17, Eve: 16, Fay: 15 });
  // Slow enough on the way that both have pressed before either hears of the other.
  const { url } = await startProxy(t, server.port, 250);
  const devices = [await openDm(browser, url, PHONE), await openDm(browser, url, LAPTOP)];
  for (const dm of devices) await dm.tab('Initiative');
  for (const expected of ['1 Bob', '1 Cid', '1 Dan', '1 Eve', '1 Fay', '2 Ann']) {
    await pace();
    await Promise.all(devices.map((dm) => button(dm.fight, 'Next turn').dblclick()));
    await until(() => devices.every((dm) => turn(dm) === expected), `${expected}, not ${turn(client)}`);
  }
  // Damage from both at once counts twice, and a double press on Damage once.
  for (const dm of devices) {
    await press(dm.fight, /^Bob, /);
    await field(dm.sheet, 'Number').fill('3');
  }
  await pace();
  await Promise.all(devices.map((dm) => button(dm.sheet, 'Damage').dblclick()));
  for (const dm of devices) await dm.sheet.waitFor({ state: 'hidden' });
  await until(() => hp(client, 'Bob') !== '10/10/0', 'the damage');
  for (const dm of devices) await until(() => hp(dm, 'Bob') === '4/10/0', `4 of 10, not ${hp(dm, 'Bob')}`);
  assert.equal(turn(client), '2 Ann');
});

// The page takes a press as meant for the turn it shows, however new that is, so the server holds up the second device.
test('Next pressed on a second device just after the first one skips nobody', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  for (const [i, text] of ['Ann', 'Bob', 'Cid'].entries()) await client.addToken({ text, at: { col: 8 + i * 2, row: 10 } });
  await startFight(client, { Ann: 20, Bob: 19, Cid: 18 });
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  for (const dm of [phone, laptop]) await dm.tab('Initiative');
  await pace();
  await press(phone.fight, 'Next turn');
  await laptop.fight.getByRole('button', { name: /^Bob, now/ }).waitFor();
  await press(laptop.fight, 'Next turn');
  // The note comes after whatever the press did.
  await client.saveNote({ kind: 'token', id: client.tokenId('Ann') }, 'After the press');
  await until(() => token(laptop, 'Ann').note !== null, 'the note');
  assert.equal(turn(laptop), '1 Bob');
});

test('a fight of 70 with quotes, emoji and markup in names, on a phone of 320 px', { timeout: 120_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const odd = ['"Al" O\'Neil', '👩‍👩‍👧‍👦 Clan', '<b>Bold</b>', 'שלום', '\\\\"]};'];
  for (const [i, text] of odd.entries()) await client.addToken({ text, at: { col: 4 + i * 2, row: 4 }, hp: 9 });
  for (const i of [0, 1, 2, 3]) await client.addToken({ text: `Kobold ${'ABCD'[i]}`, label: 'Kobold', at: { col: 20, row: 4 + i * 4 }, kind: 'monster', hp: 5, count: 17 });
  const phone = await openDm(browser, server.url, NARROW);
  const { fight } = phone;
  await phone.tab('Initiative');
  await press(fight, 'New fight');
  for (const [i, name] of odd.entries()) await field(fight, `Initiative for ${name}`).fill(String(90 - i));
  await press(fight, 'Make the order');
  await button(fight, 'Start round 1').waitFor();
  assert.equal(order(phone).length, 73);
  assert.deepEqual(order(phone).slice(0, 5), odd);
  await pace();
  await press(fight, 'Start round 1');
  for (const [i, name] of odd.entries()) {
    if (i > 0) await nextTurn(phone);
    await waitWords(table, `${name}'s turn`);
  }
  assert.equal(await fight.locator('b').count(), 0);
  for (let i = 0; i < 12; i += 1) await nextTurn(phone);
  const now = await fight.locator('[data-now]').boundingBox();
  const next = await button(fight, 'Next turn').boundingBox();
  assert.ok(now && next && now.y >= 0 && now.y + now.height <= next.y + 1, 'the current row is in sight, above Next turn');
  for (const inside of [fight, phone.strip, phone.page.locator('#tabs')]) {
    assert.ok(await inside.evaluate((e) => e.scrollWidth <= e.clientWidth), 'nothing is cut off sideways');
  }
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const tops = await phone.page.locator('#tabs button').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().top));
  assert.equal(new Set(tops).size, 1, 'all six tabs on one row');

  // Everybody at once.
  await press(fight, 'More');
  await press(fight, 'Several tokens');
  for (const box of await fight.locator('.several').getByRole('checkbox').all()) await box.check();
  await press(fight, 'Hit points for 73');
  await field(phone.sheet, 'Number').fill('4');
  await pace();
  await press(phone.sheet, 'Damage');
  await phone.message.getByText(/^4 damage to 73 tokens\./).waitFor();
  assert.equal(client.view().open.tokens.filter((x) => (x.hp?.max ?? 0) - (x.hp?.now ?? 0) === 4).length, 73);
  assert.deepEqual([...phone.problems, ...table.problems], []);
});

test('a fight with the keyboard alone', { timeout: 90_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 30 });
  await client.addToken({ text: 'Goblin', at: { col: 14, row: 10 }, kind: 'monster', hp: 7 });
  const laptop = await openDm(browser, server.url, LAPTOP);
  const { page, fight, sheet } = laptop;
  const { keyboard } = page;
  /** Tab until it has the focus, as somebody without a mouse has to. */
  async function tabTo(what: Locator, name: string, key = 'Tab'): Promise<void> {
    for (let i = 0; i < 60; i += 1) {
      if (await what.count() === 1 && await isFocused(what)) return;
      await keyboard.press(key);
    }
    assert.fail(`${name} cannot be reached with ${key}`);
  }
  await tabTo(page.locator('#tab-fight'), 'Initiative');
  await keyboard.press('Enter');
  await tabTo(button(fight, 'New fight'), 'New fight');
  await keyboard.press('Enter');
  await tabTo(field(fight, 'Initiative for Kira'), 'the number of Kira');
  await keyboard.type('12');
  await keyboard.press('Enter');
  assert.equal(await isFocused(field(fight, 'Initiative for Goblin')), true, 'Enter goes to the next number');
  await keyboard.type('8');
  await tabTo(button(fight, 'Make the order'), 'Make the order');
  await keyboard.press('Enter');
  await button(fight, 'Start round 1').waitFor();
  await tabTo(button(fight, 'Start round 1'), 'Start round 1');
  await pace();
  await keyboard.press('Enter');
  await waitTurn(table, 'Kira');
  await pace();
  assert.equal(await isFocused(button(fight, 'Next turn')), true, 'the focus stays on the button');
  await keyboard.press('Space');
  await waitTurn(table, 'Goblin');
  assert.equal(await isFocused(button(fight, 'Next turn')), true);
  await tabTo(button(fight, /^Goblin, now/), 'the row', 'Shift+Tab');
  await keyboard.press('Enter');
  await until(() => isFocused(field(sheet, 'Number')), 'the focus on the number');
  await pace();
  await keyboard.type('7');
  await keyboard.press('Enter');
  await laptop.message.getByText('Goblin is at 0 hit points.').waitFor();
  await until(() => isFocused(button(fight, /^Goblin, now/)), 'the focus back on the row');
  await keyboard.press('Enter');
  await until(() => isFocused(field(sheet, 'Number')), 'the focus on the number');
  await keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await tabTo(button(fight, 'More'), 'More', 'Shift+Tab');
  await keyboard.press('Enter');
  await tabTo(button(fight, 'End fight'), 'End fight');
  await keyboard.press('Enter');
  await laptop.dialog.waitFor();
  assert.equal(await isFocused(button(laptop.dialog, 'Keep fighting')), true);
  await keyboard.press('Tab');
  await keyboard.press('Enter');
  await waitWords(table, '');
  await until(() => isFocused(fight.getByRole('heading', { name: 'Initiative' })), 'the focus on the heading');
  assert.deepEqual([...laptop.problems, ...table.problems], []);
});

test('a fight goes on while other maps are open and at the table, and ends with its map', { timeout: 60_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const sample = client.view().open.id;
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 30 });
  await client.addToken({ text: 'Goblin', at: { col: 16, row: 8 }, kind: 'monster', hp: 12, count: 2 });
  await startFight(client, { Kira: 20, 'Goblin 1': 10, 'Goblin 2': 9 });
  await waitTurn(table, 'Kira');
  const phone = await openDm(browser, server.url, PHONE);
  const cave = await client.starterMap('cave');
  await phone.tab('Maps');
  await press(phone.maps, 'Open: Cave');
  await until(() => phone.view().open.id === cave, 'the cave');
  await phone.tab('Initiative');
  await seen(phone.fight, 'This fight is on "Sample map".');
  await press(phone.fight, 'More');
  await press(phone.fight, 'Add to fight');
  await press(phone.fight, 'Add a line');
  await field(phone.fight, 'Name').fill('Flood');
  await field(phone.fight, 'Number').fill('1');
  await press(phone.fight, 'Add');
  await until(() => order(phone).at(-1) === 'Flood', 'the line, from another map');
  assert.equal(await table.words(), "Kira's turn");
  await change(phone, 'Goblin 1', '12', 'Damage');
  await phone.message.getByText('Goblin 1 is at 0 hit points.').waitFor();
  await nextTurn(phone);
  await seen(phone.fight, "The table still shows Kira's turn.");
  await press(phone.fight, 'Open map');
  await until(() => phone.view().open.id === sample, 'the map of the fight');
  await client.must({ name: 'table.show', mapId: sample });
  await waitTurn(table, 'Goblin 1');

  await client.must({ name: 'table.show', mapId: cave });
  await client.must({ name: 'map.delete', mapId: sample });
  await seen(phone.fight, 'Fight ended.');
  await waitWords(table, '');
  assert.deepEqual([...phone.problems, ...table.problems], []);
});

test('Bloodied reaches the table only while the setting is on', { timeout: 60_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const goblin = await client.addToken({ text: 'Goblin', at: { col: 16, row: 8 }, kind: 'monster', hp: 12 });
  const targets = [{ id: goblin, half: false }];
  await client.must({ name: 'hp.change', what: 'damage', amount: 6, targets });
  const phone = await openDm(browser, server.url, PHONE);
  assert.ok(!table.got.some((text) => text.includes('"bloodied":true')));
  await phone.tab('Setup');
  await press(phone.setup, 'Show Bloodied to players');
  await table.page.getByText('Bloodied').first().waitFor();
  await client.must({ name: 'hp.change', what: 'heal', amount: 1, targets });
  await until(async () => await table.page.getByText('Bloodied').count() === 0, 'the word to go');
  assert.deepEqual([...phone.problems, ...table.problems], []);
});

test('Undo in Several tokens says on the screen when it could not undo', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 30 });
  await client.addToken({ text: 'Tom', at: { col: 12, row: 10 }, hp: 30 });
  const { fight, sheet, ...laptop } = await openDm(browser, server.url, LAPTOP);
  await laptop.tab('Initiative');
  await press(fight, 'Several tokens');
  for (const name of ['Kira', 'Tom']) await fight.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) }).check();
  await press(fight, 'Hit points for 2');
  await field(sheet, 'Number').fill('5');
  await pace();
  await press(sheet, 'Damage');
  await seen(fight, '5 damage to 2 tokens.');
  // Another device changes both, so that there is nothing left to undo.
  for (const name of ['Kira', 'Tom']) await client.must({ name: 'hp.change', what: 'heal', amount: 1, targets: [{ id: client.tokenId(name), half: false }] });
  await press(fight, 'Undo');
  await seen(fight, 'This can no longer be undone.');
  assert.equal(await button(fight, 'Undo').count(), 0, 'the Undo that does nothing is gone');
});

test('with a handout up on a phone of 320 px, the result of a change lies below the bar', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 }, hp: 20 });
  await client.must({ name: 'handout.text', text: 'Letter', body: 'Come at dawn' });
  const [letter] = await client.handouts();
  await client.must({ name: 'handout.show', handoutId: letter?.id ?? '' });
  const phone = await openDm(browser, server.url, NARROW);
  await phone.bar.waitFor();
  await phone.tab('Tokens');
  await press(phone.tokens, /^Kira,/);
  await press(phone.tokens, /^Hit points/);
  await pace();
  await press(phone.sheet, '3');
  await press(phone.sheet, 'Damage');
  await phone.message.waitFor();
  const [bar, message] = [await phone.bar.boundingBox(), await phone.message.boundingBox()];
  assert.ok(bar && message && message.y >= bar.y + bar.height, JSON.stringify({ bar, message }));
  assert.equal(await phone.message.locator('p').evaluate((e) => getComputedStyle(e).webkitLineClamp), '8');
  await press(phone.bar, 'Take down: Letter');
  await phone.bar.waitFor({ state: 'hidden' });
  assert.deepEqual(phone.problems, []);
});
