/** The rules in the real page: finding, reading, stat blocks, and adding monsters from them. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import type { DmToken, RulesRef } from '../../src/shared/protocol.ts';
import type { RulesEntry } from '../../src/shared/rules.ts';
import { RULES_CREDITS } from '../../src/shared/rules.ts';
import type { DmClient } from './dm-client.ts';
import { openDm, openTable, startBrowser, startDmClient, startPhoneClient, sleep, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const SMALL = { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true };
const OLD_GOBLIN: RulesRef = { edition: '2014', id: 'm-goblin' };

interface Rig {
  server: Server; client: DmClient; page: Page; problems: string[];
  /** The small screen that is open. */
  sheet: Locator; find: Locator;
}
async function rig(t: TestContext, options: typeof LAPTOP | typeof PHONE): Promise<Rig> {
  const server = await startServer(t);
  const client = await startDmClient(t, server.url);
  const { page, problems } = await openDm(await startBrowser(t), server.url, options);
  const sheet = page.locator('.sheet');
  return { server, client, page, problems, sheet, find: sheet.getByRole('textbox', { name: 'Find by name' }) };
}
async function monsters(client: DmClient, name: string, count: number, rules: RulesRef | null, col = 8): Promise<void> {
  await client.must({
    name: 'token.add', mapId: client.view().open.id, kind: 'monster', art: 'goblin', text: name, label: '', size: 'small',
    count, near: { col, row: 6 }, hp: 7, rules, player: null,
  });
}
/** The page takes a second press in the same place for half of a double tap, for 300 ms. */
async function press(inside: Locator | Page, name: string | RegExp): Promise<void> {
  await inside.getByRole('button', { name, exact: true }).click();
  await sleep(320);
}
const heading = (inside: Locator, name: string): Promise<void> => inside.getByRole('heading', { name, exact: true, level: 2 }).waitFor();
const focusIs = (what: Locator): Promise<number> =>
  until(() => what.evaluate((e) => e === document.activeElement), 'the focus');
const tab = (page: Page, name: string): Promise<void> => press(page.locator('#tabs'), name);
const names = (sheet: Locator): Promise<string[]> => sheet.locator('.rules-list .pn-name').allTextContents();
const token = (client: DmClient, name: string): DmToken =>
  client.view().open.tokens.find((x) => x.name === name) ?? assert.fail(`no ${name}`);
/** A press on the token itself, without its neighbours in the way. */
const select = (page: Page, name: string): Promise<void> =>
  page.locator(`#token-layer button[aria-label^="${name},"]`).press('Enter');

async function checkLayout(page: Page, sheet: Locator): Promise<void> {
  const small = await sheet.evaluate((host) => [...host.querySelectorAll('button:not(.rules-link), select, input')]
    .map((e) => ({ text: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 43.9 || box.height < 43.9 || box.right > innerWidth + 0.5 || box.left < 0))
    .map(({ text, box }) => `${text} ${box.width} x ${box.height}`));
  assert.deepEqual(small, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await sheet.locator('.sheet-body').evaluate((e) => e.scrollWidth <= e.clientWidth), 'only tables scroll sideways');
}

for (const [size, options] of [['laptop', LAPTOP], ['phone', PHONE]] as const) {
  test(`${size}: a name is found, its entry opens, and the way back leads to the same place`, async (t) => {
    const { page, sheet, find, problems } = await rig(t, options);
    await press(page, 'Rules');
    await focusIs(find);
    await sheet.getByText('Type a name, or choose what to show.').waitFor();
    await sheet.getByText('2024 rules. Change this in Setup.').waitFor();
    await find.fill('FIRE');
    const found = await names(sheet);
    assert.ok(found.indexOf('Fireball') < found.indexOf('Wall of Fire') && found.includes('Wall of Fire'), found.join());
    await sheet.getByRole('status').filter({ hasText: `${found.length} found.` }).waitFor({ state: 'attached' });
    await checkLayout(page, sheet);

    const row = sheet.getByRole('button', { name: 'Fireball, spell, level 3', exact: true });
    await row.click();
    await heading(sheet, 'Fireball');
    await focusIs(sheet.getByRole('heading', { name: 'Fireball' }));
    await sheet.getByText('A bright streak flashes from you').waitFor();
    assert.equal(await sheet.getByRole('button', { name: 'Add to map' }).count(), 0);
    await checkLayout(page, sheet);
    await press(sheet, 'Rules');
    await focusIs(row);
    assert.equal(await find.inputValue(), 'FIRE');

    await press(sheet, 'Clear');
    await focusIs(find);
    await sheet.getByRole('heading', { name: 'Last opened' }).waitFor();
    assert.deepEqual(await names(sheet), ['Fireball']);
    await sheet.getByRole('combobox', { name: 'Show' }).selectOption('Spells');
    assert.equal((await names(sheet)).length, 50);
    await press(sheet, 'Show 50 more');
    assert.equal((await names(sheet)).length, 100);
    await focusIs(sheet.locator('.rules-list .pn-row').nth(50));

    await find.fill('beholder');
    await sheet.getByText('Nothing called "beholder" in the 2024 rules. The app has only the free rules, not everything from the books.').first().waitFor();
    await find.fill('goblin war');
    await press(sheet, 'Search everything');
    assert.deepEqual(await names(sheet), ['Goblin Warrior', 'Hobgoblin Warrior']);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await focusIs(page.getByRole('button', { name: 'Rules', exact: true }));
    assert.deepEqual(problems, []);
  });

  test(`${size}: three goblin warriors are added from the rules, hidden from players, and Cancel leads back`, async (t) => {
    const { server, client, page, sheet, find, problems } = await rig(t, options);
    const table = await openTable(await startBrowser(t), server.url);
    await press(page, 'Rules');
    await find.fill('goblin w');
    await press(sheet, 'Goblin Warrior, monster, challenge 1/4');
    await sheet.getByRole('heading', { name: 'Actions', exact: true, level: 3 }).waitFor();
    await sheet.getByText('minus 1').first().waitFor({ state: 'attached' });
    await sheet.getByText(/^Goes on ".+"\.$/).waitFor();
    const add = sheet.getByRole('button', { name: 'Add to map', exact: true });
    assert.ok(((await add.boundingBox())?.height ?? 0) >= 48);
    await add.click();

    const form = page.locator('#tokens');
    await form.getByText('From the 2024 rules: Goblin Warrior.').waitFor();
    await form.getByText('The average. The dice are 3d6.').waitFor();
    await form.getByText('Initiative +2. You can change it in New fight.').waitFor();
    assert.equal(await form.getByRole('radio', { name: 'Player', exact: true }).isVisible(), false);
    assert.equal(await form.getByRole('textbox', { name: 'Label players see' }).inputValue(), '');
    await press(form, 'Cancel');
    await heading(sheet, 'Goblin Warrior');
    await press(sheet, 'Rules');
    assert.equal(await find.inputValue(), 'goblin w', 'what was typed is still there');
    await press(sheet, 'Goblin Warrior, monster, challenge 1/4');
    await add.click();
    await form.getByRole('textbox', { name: 'How many' }).fill('3');
    await press(form, 'Add');
    await client.waitFor((v) => v.open.tokens.length === 3, 'three goblins');
    assert.deepEqual(client.view().open.tokens.map((x) => [x.name, x.label, x.size, x.art, x.shown, x.hp, x.modifier, x.rules]),
      [1, 2, 3].map((n) => [`Goblin Warrior ${n}`, '', 'small', 'goblin', false, { now: 10, max: 10, temp: 0 }, 2, { edition: '2024', id: 'm-goblin-warrior' }]));
    await page.getByText('Added, hidden from players.').filter({ visible: true }).first().waitFor();
    assert.ok(!(await table.page.content()).includes('Goblin'));

    // The next form is an ordinary one again.
    await tab(page, 'Tokens');
    await press(form, 'Add token');
    await form.getByRole('radio', { name: 'Monster', exact: true }).check();
    assert.equal(await form.getByRole('textbox', { name: 'Private name' }).inputValue(), '');
    await press(form, 'Choose from the rules');
    assert.equal(await sheet.getByRole('combobox', { name: 'Show' }).evaluate((e: HTMLSelectElement) => e.value), 'Monsters');
    await sheet.getByRole('button', { name: /^Aboleth, monster/ }).click();
    await heading(sheet, 'Aboleth');
    assert.deepEqual([...problems, ...table.problems], []);
  });

  test(`${size}: a condition and the stat block open from Hit points, and the typed number is still there after`, async (t) => {
    const { client, page, sheet, problems } = await rig(t, options);
    await monsters(client, 'Goblin', 3, OLD_GOBLIN);
    const { id } = token(client, 'Goblin 1');
    await client.must({ name: 'token.condition', tokenId: id, condition: 'prone', on: true });
    await client.saveNote({ kind: 'token', id }, 'Knows the way.');
    await page.locator('#token-layer button').nth(2).waitFor();
    await select(page, 'Goblin 1');
    await page.locator('#token-note').waitFor({ state: 'hidden' });
    await press(page, /^Hit points/);
    await press(sheet, '1');
    await press(sheet, '2');
    const number = sheet.getByRole('textbox', { name: 'Number' });
    const prone = sheet.getByRole('button', { name: 'Read about Prone' });
    await prone.click();
    await heading(sheet, 'Prone');
    assert.equal(await sheet.getByText('2014 rules.').count(), 0, "a condition is in the campaign's edition");
    await press(sheet, 'Hit points');
    assert.equal(await number.inputValue(), '12');
    await focusIs(prone);

    await press(sheet, 'Stat block: Goblin 1');
    await heading(sheet, 'Goblin');
    await sheet.getByText('Goblin 1 has 7 of 7 hit points.').waitFor();
    await sheet.getByText('2014 rules. This monster was added with them.').waitFor();
    assert.equal(await sheet.getByRole('button', { name: 'Add to map' }).count(), 0);
    await checkLayout(page, sheet);
    await prone.click();
    await heading(sheet, 'Prone');
    await press(sheet, 'Goblin');
    await heading(sheet, 'Goblin');
    await client.must({ name: 'hp.change', what: 'damage', amount: 2, targets: [{ id, half: false }] });
    await sheet.getByText('Goblin 1 has 5 of 7 hit points.').waitFor();
    await press(sheet.locator('.rules-back'), 'Hit points');
    assert.equal(await number.inputValue(), '12');
    await press(sheet, 'Damage');
    await until(() => token(client, 'Goblin 1').hp?.now === 0, 'the damage');
    assert.deepEqual(problems, []);
  });
}

test('the stat block opens from the map, with the note on it, and closes when the token is deleted', async (t) => {
  const { client, page, sheet, problems } = await rig(t, PHONE);
  await monsters(client, 'Goblin', 1, OLD_GOBLIN);
  const { id } = token(client, 'Goblin');
  await client.saveNote({ kind: 'token', id }, 'Knows the way.');
  await page.locator('#token-layer button').waitFor();
  await select(page, 'Goblin');
  const stats = page.locator('#move-buttons').getByRole('button', { name: 'Stat block: Goblin, has a note', exact: true });
  await stats.click();
  await heading(sheet, 'Goblin');
  await sheet.getByRole('button', { name: /^Note/ }).click();
  await heading(sheet, 'Note: Goblin');
  await press(sheet, 'Close');
  await focusIs(stats);
  await stats.click();
  await client.must({ name: 'token.delete', tokenId: id });
  await sheet.waitFor({ state: 'hidden' });
  await page.getByText('This token was deleted.').first().waitFor();
  assert.deepEqual(problems, []);
});

test('Use this gives the same monsters a stat block, and their hit points stay', async (t) => {
  const { client, page, sheet, find, problems } = await rig(t, LAPTOP);
  await monsters(client, 'Goblin', 3, null);
  await monsters(client, 'Goblin Boss 1', 1, null, 20);
  await tab(page, 'Tokens');
  const details = page.locator('#tokens');
  await details.getByRole('button', { name: /^Goblin 1,/ }).click();
  await press(details, /^Stat block\s+None/);
  await heading(sheet, 'Stat block for Goblin 1');
  await find.fill('goblin war');
  await press(sheet, 'Goblin Warrior, monster, challenge 1/4');
  assert.equal(await sheet.getByRole('button', { name: 'Add to map' }).count(), 0);
  await press(sheet, 'Use this');
  await sheet.getByRole('status').getByText('Goblin 1, 2 and 3 have this stat block now. Hit points did not change.').waitFor();
  await heading(sheet, 'Goblin Warrior');
  assert.deepEqual(client.view().open.tokens.map((x) => [x.name, x.rules?.id ?? null, x.hp?.max]), [
    ['Goblin 1', 'm-goblin-warrior', 7], ['Goblin 2', 'm-goblin-warrior', 7], ['Goblin 3', 'm-goblin-warrior', 7], ['Goblin Boss 1', null, 7],
  ]);
  await press(sheet, 'Close');
  await details.getByRole('button', { name: /^Stat block\s+Goblin Warrior/ }).waitFor();

  await details.getByRole('checkbox', { name: 'Prone' }).check();
  await sheet.waitFor({ state: 'hidden' });
  await press(details, 'Read about Prone');
  await heading(sheet, 'Prone');
  await press(sheet, 'Close');
  await details.getByRole('button', { name: /^Stat block/ }).click();
  await press(sheet, 'Change stat block');
  await heading(sheet, 'Stat block for Goblin 1');
  await press(sheet, 'Goblin Warrior');
  await heading(sheet, 'Goblin Warrior');
  assert.deepEqual(problems, []);
});

test('the list follows the edition of the campaign, and About has the credits', async (t) => {
  const { client, page, sheet, find, problems } = await rig(t, LAPTOP);
  await press(page, 'Rules');
  await find.fill('goblin');
  await until(async () => (await names(sheet)).includes('Goblin Warrior'), 'the 2024 rules');
  await client.must({ name: 'campaign.edition', edition: '2014' });
  await sheet.getByText('2014 rules. Change this in Setup.').waitFor();
  await until(async () => (await names(sheet))[0] === 'Goblin', 'the 2014 rules');
  assert.ok(!(await names(sheet)).includes('Goblin Warrior'));
  await press(sheet, 'Goblin, monster, challenge 1/4');
  await sheet.getByText('7 (2d6)').waitFor();
  await press(sheet, 'Rules');
  await press(sheet, 'About these rules');
  for (const { text, links } of RULES_CREDITS) {
    const credit = sheet.locator('p').filter({ hasText: text });
    assert.equal(await credit.textContent(), text);
    assert.deepEqual(await credit.locator('a[target="_blank"]').evaluateAll((all) => all.map((a) => a.getAttribute('href'))), links);
  }
  assert.deepEqual(problems, []);
});

test('without a connection the list still works, and an entry comes when the connection does', async (t) => {
  const { page, sheet, find } = await rig(t, PHONE);
  await press(page, 'Rules');
  await find.fill('shield');
  await until(async () => (await names(sheet)).length > 1, 'the list');
  await page.context().setOffline(true);
  await find.fill('fireball');
  await press(sheet, 'Fireball, spell, level 3');
  await sheet.getByText('Not connected. Trying again.').waitFor();
  await page.context().setOffline(false);
  await sheet.getByText('A bright streak flashes from you').waitFor();
  await page.context().setOffline(true);
  await page.waitForTimeout(300);
  assert.ok(await sheet.getByText('A bright streak flashes from you').isVisible());
});

test('rules that cannot be read say so, and Try again works', async (t) => {
  const { page, sheet, find } = await rig(t, PHONE);
  await page.route('**/api/rules/2024', (route) => route.fulfill({ status: 503, body: '' }));
  await press(page, 'Rules');
  await sheet.getByText('The rules did not load.').waitFor();
  await page.unroute('**/api/rules/2024');
  await press(sheet, 'Try again');
  await sheet.getByText('Type a name, or choose what to show.').waitFor();
  await find.fill('prone');
  await sheet.getByRole('button', { name: 'Prone, condition' }).waitFor();
});

test('the text of an entry goes in as text, a link leads on, and a wide table scrolls in its own box', async (t) => {
  const { page, sheet, find, problems } = await rig(t, PHONE);
  const evil = '<script>document.title = "bad"</script><img src=x onerror=alert(1)>';
  const wide = Array.from({ length: 9 }, (_, i) => [`Column${i}`]);
  const entry: RulesEntry = {
    id: 's-fireball', kind: 'spell', name: evil, line: evil, facts: [[evil, [evil]]],
    body: [{ h: evil }, { p: [evil, { b: [evil] }, { to: 'c-prone', text: 'Prone' }, ' -4'] }, { list: [[evil]] },
      { table: { name: '', head: wide, rows: [wide] } }],
  };
  await page.route('**/api/rules/2024/s-fireball', (route) => route.fulfill({ json: entry }));
  await press(page, 'Rules');
  await find.fill('fireball');
  await press(sheet, 'Fireball, spell, level 3');
  await heading(sheet, evil);
  assert.equal(await sheet.locator('script, img').count(), 0);
  assert.notEqual(await page.title(), 'bad');
  await sheet.getByText('\u22124').waitFor();
  const box = sheet.getByRole('region', { name: `${evil}, table` });
  await until(async () => (await box.getAttribute('tabindex')) === '0', 'the box to take the focus');
  await checkLayout(page, sheet);
  await press(sheet, 'Prone');
  await heading(sheet, 'Prone');
  await press(sheet, evil);
  await focusIs(sheet.getByRole('button', { name: 'Prone', exact: true }));
  assert.deepEqual(problems, []);
});

test('the book fits beside a phone that asks, and is gone during table fit; without a grid nothing is added', async (t) => {
  const { server, client, page, sheet, find } = await rig(t, SMALL);
  await client.must({
    name: 'token.add', mapId: client.view().open.id, kind: 'player', art: 'fighter', text: 'Kira', label: '', size: 'medium', count: 1,
    near: { col: 5, row: 5 }, hp: null, rules: null, player: null,
  });
  const header = page.locator('header');
  const book = page.getByRole('button', { name: 'Rules', exact: true });
  await client.must({ name: 'table.lock', locked: true });
  await page.locator('#table-locked').waitFor();
  const height = (await header.boundingBox())?.height ?? 0;
  assert.ok(height <= 54, `${height} px`);
  const phone = await startPhoneClient(t, server.url);
  await phone.ask('Kira');
  await header.getByRole('button', { name: /1 asking/ }).waitFor();
  assert.deepEqual([(await header.boundingBox())?.height, await page.locator('#status').boundingBox().then((b) => b?.width)], [height, 16]);
  assert.equal(await page.locator('#status-text').textContent(), 'Connected');
  const { x = 0, width = 0 } = (await book.boundingBox()) ?? {};
  assert.ok(width >= 44 && x + width <= 320, `${x} ${width}`);
  // On its side the tools share the header's row.
  const upright = page.viewportSize() ?? { width: 320, height: 568 };
  await tab(page, 'Map');
  for (const [w, h] of [[640, 320], [667, 375], [740, 360], [844, 390]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const parts = page.locator('#status, #table-locked, #phones-asking button, #tools button, #rules-open').filter({ visible: true });
    const boxes = (await parts.evaluateAll((all) => all.map((e) => {
      const { left, right } = e.getBoundingClientRect();
      return { name: e.textContent?.trim() || e.id, left, right };
    }))).sort((a, b) => a.left - b.left);
    assert.equal(boxes.length, 8);
    boxes.forEach((one, i) => assert.ok(one.right <= (boxes[i + 1]?.left ?? w) + 0.5, `${w} px: ${JSON.stringify(boxes)}`));
  }
  await page.setViewportSize(upright);
  // Enter closes the keyboard, which lies over the list.
  await book.click();
  await find.fill('wolf');
  await find.press('Enter');
  assert.equal(await find.evaluate((e) => e === document.activeElement), false);
  assert.equal(await find.inputValue(), 'wolf');
  await press(sheet, 'Close');
  await client.must({ name: 'table.lock', locked: false });

  const table = await openTable(await startBrowser(t), server.url);
  await client.must({ name: 'fit.open' });
  await book.waitFor({ state: 'hidden' });
  await client.must({ name: 'fit.cancel' });
  await book.waitFor();
  assert.deepEqual(table.problems, []);

  await client.upload(Uint8Array.from(await sharp({ create: { width: 700, height: 700, channels: 3, background: '#786' } }).png().toBuffer()), 'Bare');
  await tab(page, 'Maps');
  await page.locator('#maps').getByRole('button', { name: 'Open: Bare' }).click();
  await book.click();
  await find.fill('goblin war');
  await press(sheet, 'Goblin Warrior, monster, challenge 1/4');
  await sheet.getByText('Set the grid of this map first.').waitFor();
  assert.ok(await sheet.getByRole('button', { name: 'Add to map' }).isDisabled());
});
