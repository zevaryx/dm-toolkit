/** The Initiative tab, the turn strip, Hit points and Several tokens in the real page, against dm-fight-fake.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, Locator, Page } from 'playwright';
import type { TokenKind, TokenSize } from '../../src/shared/protocol.ts';
import { fakeFight } from './dm-fight-fake.ts';
import type { FightFake } from './dm-fight-fake.ts';
import { joinAsDm, openPage, sleep, startBrowser, startServer, until } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
const NARROW = { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true };
const SIZES = [['laptop', LAPTOP], ['phone', PHONE], ['narrow', NARROW]] as const;
/** Longer than the gap in which a second press is ignored. */
const GAP = 450;

interface Dm { page: Page; fake: FightFake; problems: string[]; fight: Locator; sheet: Locator; strip: Locator; message: Locator; tokens: Locator }

async function dm(t: TestContext, options: BrowserContextOptions = LAPTOP, prepare?: (page: Page) => Promise<void>): Promise<Dm> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let made: FightFake | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    made = await fakeFight(p);
    await prepare?.(p);
  });
  await joinAsDm(page);
  return {
    page, problems, fake: made ?? assert.fail('No fake'), fight: page.locator('#fight'), sheet: page.locator('.sheet'),
    strip: page.locator('#turn-strip'), message: page.locator('#message'), tokens: page.locator('#tokens'),
  };
}
async function add({ fake }: Dm, name: string, o: { kind?: TokenKind; shown?: boolean; count?: number; size?: TokenSize; col?: number } = {}): Promise<void> {
  const kind = o.kind ?? 'player';
  const near = { col: o.col ?? 10, row: 8 };
  const result = await fake.inject({
    name: 'token.add', mapId: fake.view().open.id, kind, art: kind === 'player' ? 'fighter' : 'goblin', text: name,
    label: kind === 'player' ? name : '', size: o.size ?? 'medium', count: o.count ?? 1, near, hp: null, rules: null, player: null,
  });
  assert.ok(result.ok, JSON.stringify(result));
  for (const token of fake.view().open.tokens.filter((x) => x.name.startsWith(name))) {
    const shown = await fake.inject({ name: 'token.shown', tokenId: token.id, shown: o.shown ?? true });
    assert.ok(shown.ok);
  }
}
/** Kira and Tom, Goblin 1 to 3 and a wolf that is hidden. All with 12 hit points but Tom. */
async function party(d: Dm): Promise<void> {
  await add(d, 'Kira', { col: 6 });
  await add(d, 'Tom', { col: 8 });
  await add(d, 'Goblin', { kind: 'monster', count: 3, col: 14 });
  await add(d, 'Wolf', { kind: 'monster', shown: false, col: 20 });
  for (const name of ['Kira', 'Goblin 1', 'Goblin 2', 'Goblin 3', 'Wolf']) d.fake.setHp(name, 12, 12);
  d.fake.push();
}
/** Kira 18, Goblin 1 to 3 15, Wolf 12, Tom 5. */
async function start(d: Dm, isStarted = true): Promise<void> {
  const { fake } = d;
  const id = (name: string): string => fake.id(name);
  fake.other({
    name: 'fight.make', mapId: fake.view().open.id, lines: [], groups: [
      { tokenIds: [id('Kira')], score: 18, modifier: null }, { tokenIds: ['Goblin 1', 'Goblin 2', 'Goblin 3'].map(id), score: 15, modifier: null },
      { tokenIds: [id('Wolf')], score: 12, modifier: null }, { tokenIds: [id('Tom')], score: 5, modifier: null },
    ],
  });
  if (isStarted) fake.other({ name: 'fight.start', fightId: fake.fight?.id ?? '' });
}

const tab = (page: Page, name: string): Promise<void> =>
  page.locator('#tabs').getByRole('button', { name, exact: true }).click();
const button = (inside: Locator, name: string | RegExp): Locator =>
  inside.getByRole('button', { name, exact: true }).filter({ visible: true });
const press = (inside: Locator, name: string | RegExp): Promise<void> => button(inside, name).click();
const field = (inside: Locator, name: string): Locator => inside.getByRole('textbox', { name, exact: true }).filter({ visible: true });
const tick = (inside: Locator, name: string): Locator => inside.getByRole('checkbox', { name, exact: true }).filter({ visible: true });
const seen = (inside: Locator, text: string): Promise<void> =>
  inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement).catch(() => false);
const waitFocus = (what: Locator, name: string): Promise<number> => until(() => focused(what), `the focus on ${name}`);
/** The page ignores what may be the second press of a double press. */
const pace = (): Promise<void> => sleep(550);
const heard = (page: Page, text: string): Promise<number> =>
  until(async () => (await page.locator('#live').textContent())?.trim() === text, `"${text}" to be announced`);
/** Hit points is open and ready. A second press in the same place is ignored for a moment, and tests press faster than people. */
async function ready(sheet: Locator): Promise<void> {
  await waitFocus(field(sheet, 'Number'), 'the number');
  await sleep(320);
}
const names = ({ fake }: Dm): string[] => fake.view().fight?.entries.filter((e) => !e.out).map((e) => e.name) ?? [];
const turn = ({ fake }: Dm): string => {
  const { fight } = fake.view();
  return `${fight?.round} ${fight?.entries.find((e) => e.id === fight.turnId)?.name}`;
};
const isOff = async (what: Locator): Promise<boolean> => await what.getAttribute('aria-disabled') === 'true';

async function checkLayout(page: Page, inside: Locator): Promise<void> {
  const small = await inside.evaluate((host) => [...host.querySelectorAll('button, input:not([type=checkbox]), label:has(input)')]
    .map((e) => ({ text: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 43.9 || box.height < 43.9 || box.right > innerWidth + 0.5 || box.left < 0))
    .map(({ text, box }) => `${text} ${box.width} x ${box.height} at ${box.left}`));
  assert.deepEqual(small, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await inside.evaluate((host) => host.scrollWidth <= host.clientWidth), 'it scrolls sideways');
}

for (const [size, options] of SIZES) {
  test(`${size}: a new fight, its ties, and its start`, async (t) => {
    const d = await dm(t, options);
    const { page, fake, fight, problems } = d;
    await tab(page, 'Initiative');
    await seen(fight, 'No fight now.');
    await seen(fight, 'No tokens on this map. Add them in Tokens first.');
    assert.ok(await isOff(button(fight, 'New fight')));
    await party(d);
    await press(fight, 'New fight');
    await waitFocus(fight.getByRole('heading', { name: 'New fight' }), 'the heading');
    for (const name of ['Kira', 'Tom', 'Goblin 1, 2, 3']) assert.ok(await tick(fight, name).isChecked(), name);
    const wolf = tick(fight, 'Wolf, Hidden from players');
    assert.ok(!await wolf.isChecked());
    await checkLayout(page, fight);

    // Enter goes on, and never sends the form. A tap on a name leads to its number.
    await fight.getByText('Kira', { exact: true }).filter({ visible: true }).click();
    await waitFocus(field(fight, 'Initiative for Kira'), 'the number of Kira');
    await page.keyboard.type('15');
    await page.keyboard.press('Enter');
    await waitFocus(field(fight, 'Initiative for Tom'), 'the number of Tom');
    await page.keyboard.press('Enter');
    await page.keyboard.type('15');
    await page.keyboard.press('Enter');
    await waitFocus(field(fight, 'Initiative for Wolf'), 'the number of the wolf');
    await page.keyboard.type('200');
    assert.ok(await wolf.isChecked(), 'typing ticks the row');
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
    assert.equal(fake.sent('fight.make').length, 0);

    await press(fight, 'Make the order');
    await seen(fight, 'Enter a whole number from -20 to 99.');
    await waitFocus(field(fight, 'Initiative for Wolf'), 'the wrong number');
    await field(fight, 'Initiative for Wolf').fill('');
    await press(fight, 'Raise modifier for Wolf');
    await press(fight, 'Raise modifier for Wolf');
    await seen(fight, '+2');

    await press(fight, 'Add a line');
    await press(fight, 'Make the order');
    await seen(fight, 'Enter a name.');
    await field(fight, 'Name').fill('Lair action');
    await field(fight, 'Number').fill('20');
    await checkLayout(page, fight);
    await press(fight, 'Make the order');
    await fight.getByRole('heading', { name: 'Order made' }).waitFor();
    const id = (name: string): string => fake.id(name);
    assert.deepEqual(fake.sent('fight.make').map(({ groups, lines }) => ({ groups, lines })), [{
      groups: [
        { tokenIds: [id('Kira')], score: 15, modifier: null }, { tokenIds: [id('Tom')], score: null, modifier: null },
        { tokenIds: ['Goblin 1', 'Goblin 2', 'Goblin 3'].map(id), score: 15, modifier: null },
        { tokenIds: [id('Wolf')], score: null, modifier: 2 },
      ],
      lines: [{ text: 'Lair action', score: 20 }],
    }]);
    await seen(fight, 'Kira, Goblin 1, Goblin 2 and Goblin 3 all have 15. Kira goes first.');
    assert.equal(await fight.locator('.fight-ties p').count(), 1, 'none for the same monsters');
    await seen(fight, 'No number yet');
    assert.ok(await d.strip.isHidden());

    // The second tap of a double tap is on Next turn, which stands in the same place.
    await button(fight, 'Start round 1').dblclick();
    await fight.getByRole('heading', { name: 'Round 1' }).waitFor();
    await sleep(200);
    assert.equal(turn(d), '1 Lair action');
    await seen(fight, 'The table shows no turn.');
    assert.equal(await button(fight, /^Lair action/).count(), 0, 'a line is not a button');
    await checkLayout(page, fight);
    assert.deepEqual(problems, []);
  });
}

test('nobody ticked, and a fight that another device made first', async (t) => {
  const d = await dm(t);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await press(fight, 'New fight');
  for (const name of ['Kira', 'Tom', 'Goblin 1, 2, 3']) await tick(fight, name).uncheck();
  await press(fight, 'Make the order');
  await seen(fight, 'Tick who is in the fight.');
  assert.equal(fake.sent('fight.make').length, 0);

  // A monster that players see now stays in its row, with what was typed.
  await field(fight, 'Initiative for Wolf').fill('7');
  await fake.inject({ name: 'token.shown', tokenId: fake.id('Wolf'), shown: true });
  await tick(fight, 'Wolf').waitFor();
  assert.equal(await field(fight, 'Initiative for Wolf').inputValue(), '7');

  await start(d);
  await fight.getByRole('heading', { name: 'Round 1' }).waitFor();
  await seen(fight, 'A fight was made on another device.');
});

test('turns: double and held presses count once, another device goes first, and the way back', async (t) => {
  const d = await dm(t);
  const { fake, fight, page, strip } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  await heard(page, 'Round 1. Kira\'s turn.');
  const next = button(fight, 'Next turn');
  assert.ok(await isOff(button(fight, 'Previous turn')));
  assert.ok(await isOff(button(strip, 'Previous turn')));

  await next.dblclick();
  await heard(page, 'Round 1. Goblin 1\'s turn.');
  await sleep(200);
  assert.equal(turn(d), '1 Goblin 1');
  assert.ok(await focused(next));
  // The strip and the tab count together.
  await sleep(GAP);
  await next.click();
  await button(strip, 'Next turn').click();
  await sleep(100);
  assert.equal(turn(d), '1 Goblin 2');

  await sleep(GAP);
  await next.focus();
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.down('Enter');
    await sleep(30);
  }
  await page.keyboard.up('Enter');
  assert.equal(turn(d), '1 Goblin 3');

  // Another device was first: nothing happens but that its turn shows.
  await sleep(GAP);
  fake.hold('fight.next');
  await next.click();
  fake.other({ name: 'fight.next', seen: { round: 1, entryId: fake.fight?.turnId ?? '' } });
  fake.release();
  await sleep(100);
  assert.equal(turn(d), '1 Wolf');
  assert.ok(await d.message.isHidden());
  await button(fight, /^Wolf, now, initiative 12, 12 of 12 hit points, hidden from players$/).waitFor();
  await seen(fight, 'The table still shows Goblin 3\'s turn.');
  await seen(strip, 'Hidden from players');

  // Over the end of the round and back.
  await sleep(GAP);
  await next.click();
  await sleep(GAP);
  await next.click();
  await seen(strip, 'Round 2: Kira');
  await fight.getByRole('heading', { name: 'Round 2' }).waitFor();
  await sleep(GAP);
  await press(fight, 'Previous turn');
  await heard(page, 'Round 1. Tom\'s turn.');

  // Not sent.
  await sleep(GAP);
  fake.failNext('fight.next', 'save-failed');
  await next.click();
  await d.message.getByText(/^Changes cannot be saved/).waitFor();
  assert.equal(turn(d), '1 Tom');
});

test('the turn mark goes with the creature, on every map size, and only while its map is open', async (t) => {
  const d = await dm(t);
  const { fake, page, strip } = d;
  await party(d);
  await add(d, 'Ogre', { kind: 'monster', size: 'large', col: 24 });
  const mark = page.locator('.turn-mark');
  await start(d, false);
  assert.ok(await mark.isHidden());
  fake.other({ name: 'fight.start', fightId: fake.fight?.id ?? '' });
  const around = async (name: string): Promise<void> => {
    const token = page.locator(`.token[aria-label^="${name},"] .disc`);
    await until(async () => {
      const disc = await token.boundingBox();
      const all = await mark.locator('svg').evaluateAll((arrows) => arrows.map((a) => {
        const { left, right, top, bottom } = a.getBoundingClientRect();
        return { left, right, top, bottom };
      }));
      if (!disc || all.length !== 4) return false;
      const sizes = all.every((a) => a.right - a.left >= 13.9);
      // One beyond each corner, none over the picture.
      const corners = new Set(all.map((a) => `${a.right <= disc.x + 1} ${a.left >= disc.x + disc.width - 1} ${a.bottom <= disc.y + 1} ${a.top >= disc.y + disc.height - 1}`));
      return sizes && corners.size === 4 && ![...corners].some((c) => c === 'false false false false');
    }, `the mark around ${name}`);
  };
  await around('Kira');
  assert.match(await page.locator('.token[aria-label^="Kira,"]').getAttribute('aria-label') ?? '', /its turn now/);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await around('Kira');
  await fake.inject({ name: 'token.move', mapId: fake.view().open.id, tokenId: fake.id('Kira'), to: { col: 16, row: 12 }, input: 'tap' });
  await around('Kira');
  await press(strip, 'Next turn');
  await around('Goblin 1');

  assert.ok((await fake.inject({ name: 'map.starter', starterId: 'cave' })).ok);
  await tab(page, 'Maps');
  await page.locator('#maps').getByRole('button', { name: /^Open/ }).filter({ visible: true }).last().click();
  await until(() => fake.view().open.id !== fake.fight?.mapId, 'the other map');
  await until(() => mark.isHidden(), 'the mark to go');
  await tab(page, 'Initiative');
  await d.fight.getByText(/^This fight is on /).waitFor();
  await sleep(GAP);
  await press(d.fight, 'Next turn');
  await until(() => turn(d) === '1 Goblin 2', 'the turn');
  await press(d.fight, 'Open map');
  await until(() => fake.view().open.id === fake.fight?.mapId, 'the map of the fight');
  await around('Goblin 2');
});

test('changing the order: numbers, Up and Down with their focus, Take out and Bring back', async (t) => {
  const d = await dm(t, PHONE);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  await press(fight, 'More');
  await press(fight, 'Change order');
  await waitFocus(fight.getByRole('heading', { name: 'Change order' }), 'the heading');
  await checkLayout(page, fight);

  const up = button(fight, 'Move Tom up');
  await up.focus();
  await page.keyboard.press('Enter');
  await heard(page, 'Tom is now 5 of 6.');
  assert.ok(await focused(up), 'the focus stays though the row moved');
  for (const place of [4, 3, 2, 1]) {
    await page.keyboard.press('Enter');
    await heard(page, `Tom is now ${place} of 6.`);
  }
  await waitFocus(button(fight, 'Move Tom down'), 'the other one at the end');
  assert.deepEqual(names(d), ['Tom', 'Kira', 'Goblin 1', 'Goblin 2', 'Goblin 3', 'Wolf']);
  assert.equal(turn(d), '1 Kira');

  const wolf = field(fight, 'Initiative for Wolf');
  await wolf.fill('abc');
  await wolf.press('Enter');
  await seen(fight, 'Enter a whole number from -20 to 99.');
  await wolf.fill('16');
  await wolf.press('Enter');
  await heard(page, 'Wolf is now 1 of 6.');
  await wolf.press('Tab');
  assert.equal(fake.sent('fight.score').length, 1, 'leaving the field does not send it again');

  // Its turn passes on, and the focus goes to the next row.
  await press(fight, 'Take out Kira');
  await heard(page, 'Kira is out of the fight. Round 1. Goblin 1\'s turn.');
  await waitFocus(button(fight, 'Take out Goblin 1'), 'the next row');
  // Down goes past one that is out, which keeps its place.
  await press(fight, 'Move Tom down');
  assert.deepEqual(fake.view().fight?.entries.slice(0, 4).map((e) => e.name), ['Wolf', 'Kira', 'Goblin 1', 'Tom']);
  await press(fight, 'Bring back Kira');
  await waitFocus(button(fight, 'Take out Kira'), 'the row that is back');
  assert.equal(turn(d), '1 Goblin 1');

  await sleep(GAP);
  await press(fight, 'Done');
  await waitFocus(button(fight, 'More'), 'More');
  assert.deepEqual(d.problems, []);
});

test('changing the order: a number that was not sent goes again with Enter and with Done', async (t) => {
  const d = await dm(t);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  await press(fight, 'More');
  await press(fight, 'Change order');
  const wolf = field(fight, 'Initiative for Wolf');
  const score = (): number | null | undefined => fake.view().fight?.entries.find((e) => e.name === 'Wolf')?.score;
  const marked = (): Promise<string | null> => wolf.getAttribute('aria-invalid');
  const sent = (count: number): Promise<number> => until(() => fake.sent('fight.score').length === count, `${count} sent`);

  fake.failNext('fight.score', 'late');
  await wolf.fill('16');
  await wolf.press('Enter');
  await seen(fight, 'Not sent. Try again.');
  // Still failing: Done stays and focuses the field.
  fake.failNext('fight.score', 'late');
  await press(fight, 'Done');
  await sent(2);
  await waitFocus(wolf, 'the number that was not sent');
  assert.equal(await marked(), 'true');
  fake.failNext('fight.score', 'late');
  await wolf.press('Enter');
  await sent(3);
  assert.equal(score(), 12);

  await sleep(GAP);
  await press(fight, 'Done');
  await waitFocus(button(fight, 'More'), 'More');
  assert.equal(score(), 16);
  assert.equal(fake.sent('fight.score').length, 4);

  // A number that cannot be taken keeps the screen.
  await press(fight, 'More');
  await press(fight, 'Change order');
  await wolf.fill('abc');
  await sleep(GAP);
  await press(fight, 'Done');
  await waitFocus(wolf, 'the wrong number');
  await seen(fight, 'Enter a whole number from -20 to 99.');
  assert.equal(fake.sent('fight.score').length, 4);
  assert.deepEqual(d.problems, []);
});

test('changing the order: only the answer was lost, so the mark goes with the new score', async (t) => {
  const d = await dm(t);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  await press(fight, 'More');
  await press(fight, 'Change order');
  const wolf = field(fight, 'Initiative for Wolf');
  fake.loseNext('fight.score');
  await wolf.fill('15');
  await wolf.press('Enter');
  await seen(fight, 'Not sent. Try again.');
  assert.equal(await wolf.getAttribute('aria-invalid'), 'true');
  fake.up();
  await until(async () => await wolf.getAttribute('aria-invalid') === null, 'the mark to go', 15_000);
  assert.equal(await fight.getByText('Not sent. Try again.', { exact: true }).count(), 0);
  await press(fight, 'Done');
  await waitFocus(button(fight, 'More'), 'More');
  assert.equal(fake.sent('fight.score').length, 1);
});

test('add to a fight, everyone in it, and its end', async (t) => {
  const d = await dm(t);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  await press(fight, 'More');
  await press(fight, 'Add to fight');
  await seen(fight, 'Everyone on this map is in the fight.');
  await button(fight, 'Add a line').waitFor();
  await add(d, 'Bat', { kind: 'monster' });
  await add(d, 'Rat', { kind: 'monster' });
  assert.ok(!await tick(fight, 'Bat').isChecked());
  await press(fight, 'Add');
  await seen(fight, 'Tick who joins the fight.');
  await field(fight, 'Initiative for Bat').fill('14');
  await press(fight, 'Add');
  await seen(fight, 'Bat added. Its turn comes this round.');
  await press(fight, 'More');
  await press(fight, 'Add to fight');
  assert.equal(await tick(fight, 'Bat').count(), 0);
  await field(fight, 'Initiative for Rat').fill('30');
  await press(fight, 'Add');
  await seen(fight, 'Rat added. Its turn comes next round.');

  const dialog = page.getByRole('dialog');
  await press(fight, 'More');
  await press(fight, 'End fight');
  await seen(dialog, 'End the fight? The order is cleared. Hit points, conditions and notes stay.');
  await page.keyboard.press('Enter');
  assert.equal(fake.sent('fight.end').length, 0, 'Keep fighting is the default');
  await press(fight, 'End fight');
  await press(dialog, 'End fight');
  await seen(fight, 'Fight ended.');
  await waitFocus(fight.getByRole('heading', { name: 'Initiative' }), 'the heading');
  assert.ok(await d.strip.isHidden());
});

test('everyone out: no turn, and whoever comes back gets it', async (t) => {
  const d = await dm(t);
  const { fake, fight, page } = d;
  await party(d);
  await tab(page, 'Initiative');
  await start(d);
  for (const e of [...fake.fight?.entries ?? []]) fake.other({ name: 'fight.out', entryId: e.id, out: true });
  await seen(fight, 'Everyone is out of the fight.');
  for (const name of ['Next turn', 'Previous turn']) assert.ok(await isOff(button(fight, name)), name);
  await press(fight, 'Bring back Goblin 2');
  await waitFocus(button(fight, /^Goblin 2, now/), 'the row that is back');
  assert.ok(!await isOff(button(fight, 'Next turn')));
});

for (const [size, options] of SIZES) {
  test(`${size}: damage from a row by pad and by keys, with its Undo`, async (t) => {
    const d = await dm(t, options);
    const { fake, fight, message, page, sheet, problems } = d;
    await party(d);
    fake.setHp('Goblin 1', 7, 12, 5);
    await start(d);
    await tab(page, 'Initiative');
    const row = button(fight, /^Goblin 1,/);
    await row.click();
    await ready(sheet);
    await seen(sheet, 'Type a number first.');
    await seen(sheet, 'Temporary 5');
    for (const name of ['Damage', 'Heal', 'Temporary', 'Set maximum']) assert.ok(await isOff(button(sheet, name)), name);
    if (size === 'phone') {
      assert.ok(await page.locator('.sheet-body').evaluate((b) => b.scrollHeight <= b.clientHeight), 'all of it is in sight');
    }
    await checkLayout(page, sheet);
    for (const name of ['Damage', 'Heal']) assert.ok((await button(sheet, name).boundingBox())!.height >= 56);
    for (const key of ['0', '0', '1', '2']) await press(sheet, key);
    assert.equal(await field(sheet, 'Number').inputValue(), '12');
    await press(sheet, 'Delete last digit');
    await press(sheet, 'Clear');
    await press(sheet, '8');
    assert.ok(await focused(field(sheet, 'Number')), 'the focus stays on the number');
    await button(sheet, 'Damage').dblclick();
    await seen(message, 'Goblin 1: 8 damage, 5 of it temporary. 4 of 12 left.');
    await waitFocus(row, 'the row');
    assert.equal(fake.sent('hp.change').length, 1);
    assert.ok(await sheet.isHidden(), 'the second press opened nothing');

    // Real keys. A held Enter counts once, and does not open the row again.
    await row.press('Enter');
    await ready(sheet);
    await seen(sheet, 'Last change: 8 damage.');
    await seen(sheet, 'Bloodied');
    await page.keyboard.type('9x9');
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.down('Enter');
      await sleep(30);
    }
    await page.keyboard.up('Enter');
    assert.equal(fake.sent('hp.change').length, 2);
    assert.ok(await sheet.isHidden());
    await seen(message, 'Goblin 1 is at 0 hit points.');
    await button(fight, /0 of 12 hit points, Down/).waitFor();
    await press(message, 'Undo');
    await seen(message, 'Goblin 1: undone. 4 of 12 now.');
    assert.deepEqual(fake.info.get(fake.id('Goblin 1'))?.hp, { now: 4, max: 12, temp: 0 });
    assert.deepEqual(problems, []);
  });
}

test('at 0: Take out of the fight for a monster, never for a player', async (t) => {
  const d = await dm(t, PHONE);
  const { fight, message, page, sheet } = d;
  await party(d);
  await start(d);
  await tab(page, 'Initiative');
  const kill = async (name: RegExp): Promise<void> => {
    await button(fight, name).click();
    await ready(sheet);
    await page.keyboard.type('50');
    await page.keyboard.press('Enter');
    await sheet.waitFor({ state: 'hidden' });
  };
  await kill(/^Kira,/);
  await seen(message, 'Kira is at 0 hit points.');
  assert.equal(await message.getByRole('button').count(), 1);
  assert.equal(turn(d), '1 Kira');
  await kill(/^Goblin 1,/);
  await press(message, 'Take out of the fight');
  await seen(message, 'Goblin 1 is out of the fight.');
  await waitFocus(button(fight, /^Goblin 2,/), 'the next row');
  await button(fight, 'Bring back Goblin 1').waitFor();

  await button(fight, /^Goblin 2,/).click();
  await ready(sheet);
  await press(sheet, 'Take out of the fight');
  await sheet.waitFor({ state: 'hidden' });
  await waitFocus(button(fight, /^Goblin 3,/), 'the row after that');
});

test('no hit points yet, a new maximum, temporary ones, and Undo in the screen', async (t) => {
  const d = await dm(t);
  const { fake, message, page, sheet, tokens } = d;
  await party(d);
  await button(tokens, /^Tom,/).click();
  await button(tokens, /^Hit points Not set/).click();
  await ready(sheet);
  await seen(sheet, 'No hit points yet. Type the maximum.');
  await page.keyboard.type('30');
  assert.ok(await isOff(button(sheet, 'Damage')));
  await page.keyboard.press('Enter');
  await seen(message, 'Tom: maximum 30. 30 of 30 now.');
  await button(tokens, /^Hit points 30 of 30/).click();
  await ready(sheet);
  await page.keyboard.type('5');
  await press(sheet, 'Temporary');
  await seen(message, 'Tom: 5 temporary.');
  await button(tokens, /^Hit points/).click();
  await ready(sheet);
  await page.keyboard.type('0');
  assert.ok(await isOff(button(sheet, 'Heal')));
  await press(sheet, 'Temporary');
  await seen(message, 'Tom: temporary removed.');
  assert.deepEqual(fake.info.get(fake.id('Tom'))?.hp, { now: 30, max: 30, temp: 0 });
  await button(tokens, /^Hit points/).click();
  await ready(sheet);
  await press(sheet, 'Undo');
  await seen(sheet, 'Temporary 5');
  await seen(sheet, 'Tom: undone. 30 of 30 now.');
  await ready(sheet);
  // It stays on its own token.
  await page.locator('.token[aria-label^="Kira,"]').press('Enter');
  await sheet.getByRole('heading', { name: 'Tom' }).waitFor();
  await press(sheet, 'Edit token');
  await tokens.getByRole('heading', { name: 'Tom' }).waitFor();
  assert.ok(await sheet.isHidden());
});

test('an Undo that fails says so in the screen, and goes if it can never work', async (t) => {
  const d = await dm(t);
  const { fake, page, sheet, tokens } = d;
  await party(d);
  fake.setHp('Goblin 1', 20, 30);
  fake.other({ name: 'hp.change', what: 'damage', amount: 3, targets: [{ id: fake.id('Goblin 1'), half: false }] });
  await tab(page, 'Tokens');
  await button(tokens, /^Goblin 1,/).click();
  await button(tokens, /^Hit points 17 of 30/).click();
  await ready(sheet);
  fake.failNext('hp.undo', 'save-failed');
  await press(sheet, 'Undo');
  await until(async () => await sheet.getByRole('alert').textContent() !== '', 'the reason');
  await seen(sheet, 'Last change: 3 damage.');
  fake.failNext('hp.undo', 'stale');
  await press(sheet, 'Undo');
  await seen(sheet, 'This can no longer be undone.');
  assert.equal(await button(sheet, 'Undo').count(), 0);
  // A newer change has its own.
  fake.other({ name: 'hp.change', what: 'heal', amount: 1, targets: [{ id: fake.id('Goblin 1'), half: false }] });
  await seen(sheet, 'Last change: 1 healed.');
  await press(sheet, 'Undo');
  await seen(sheet, 'Goblin 1: undone. 17 of 30 now.');
  assert.deepEqual(d.problems, []);
});

test('what fails or is offline sends nothing later, and the number stays', async (t) => {
  const d = await dm(t, PHONE);
  const { fake, fight, page, sheet } = d;
  await party(d);
  await start(d);
  await tab(page, 'Initiative');
  await button(fight, /^Kira,/).click();
  await ready(sheet);
  await page.keyboard.type('6');
  fake.failNext('hp.change', 'late');
  await page.keyboard.press('Enter');
  await seen(sheet, 'Not sent. Try again.');
  assert.equal(await field(sheet, 'Number').inputValue(), '6');

  fake.down();
  await until(() => isOff(button(sheet, 'Damage')), 'Damage to be off');
  await seen(sheet, 'Not connected. Trying again.');
  await page.keyboard.press('Enter');
  await button(sheet, 'Damage').click({ force: true });
  await press(sheet, 'Close');
  assert.ok(await isOff(button(fight, 'Next turn')));
  await button(fight, 'Next turn').click({ force: true });
  const before = fake.commands.filter((c) => /^(hp|fight)\./.test(c.name)).length;
  await button(fight, /^Kira,/).click();
  await ready(sheet);
  await page.keyboard.type('4');
  fake.up();
  await until(async () => !await isOff(button(sheet, 'Damage')), 'the connection', 15_000);
  assert.equal(await field(sheet, 'Number').inputValue(), '4');
  await sleep(300);
  assert.equal(fake.commands.filter((c) => /^(hp|fight)\./.test(c.name)).length, before);
  assert.equal(fake.info.get(fake.id('Kira'))?.hp?.now, 12);
  assert.equal(turn(d), '1 Kira');
});

test('phone: from the map, a double press on Damage does not move the token', async (t) => {
  const d = await dm(t, PHONE);
  const { fake, message, page, sheet } = d;
  await party(d);
  await start(d);
  await page.locator('.token[aria-label^="Goblin 2,"]').press('Enter');
  const bar = page.locator('#action-bar');
  await button(bar, 'Hit points 12 of 12').click();
  await ready(sheet);
  await press(sheet, '3');
  const at = await button(sheet, 'Damage').boundingBox() ?? assert.fail('No Damage');
  for (const [x, y] of [[at.x + 40, at.y + 20], [at.x + 44, at.y + 23]] as const) {
    await page.touchscreen.tap(x, y);
    await sleep(120);
  }
  await seen(message, 'Goblin 2: 3 damage. 9 of 12 left.');
  await button(bar, 'Hit points 9 of 12').waitFor();
  assert.equal(fake.sent('token.move').length, 0);
  assert.equal(fake.sent('hp.change').length, 1);
  // The message never covers Next turn.
  await button(d.strip, 'Next turn').click({ timeout: 1000 });
  await until(() => turn(d) === '1 Goblin 1', 'the turn');
  await checkLayout(page, page.locator('#map-top'));
  await checkLayout(page, bar);
  for (const name of ['Hit points 9 of 12', 'Note', 'Hide from players', 'Edit']) {
    const box = await button(bar, name).boundingBox();
    const panel = await page.locator('#move-panel').boundingBox();
    assert.ok(box && panel && box.y >= panel.y && box.y + box.height <= panel.y + panel.height + 0.5, name);
  }
});

for (const [size, options] of [['laptop', LAPTOP], ['phone', PHONE]] as const) {
  test(`${size}: several tokens, half for some, and Undo for all that were not changed since`, async (t) => {
    const d = await dm(t, options);
    const { fake, page, sheet, tokens } = d;
    await party(d);
    fake.setHp('Goblin 1', 20, 30);
    await tab(page, 'Tokens');
    await press(tokens, 'Several tokens');
    await waitFocus(tokens.getByRole('heading', { name: 'Several tokens' }), 'the heading');
    assert.ok(await isOff(button(tokens, 'Hit points')));
    for (const name of ['Tom', 'Goblin 1', 'Goblin 2', 'Goblin 3']) await tokens.getByRole('checkbox', { name: new RegExp(`^${name}`) }).check();
    await press(tokens, 'Half damage for Goblin 1');
    await press(tokens, 'Half damage for Goblin 2');
    await checkLayout(page, tokens);
    await press(tokens, 'Hit points for 4');
    await sheet.getByRole('heading', { name: '4 tokens' }).waitFor();
    await page.keyboard.type('15');
    await press(sheet, 'Damage');
    const words = '15 damage to 3 tokens, half to 2 of them. At 0: Goblin 3. Tom has no hit points and was left out.';
    await seen(d.message, words);
    await seen(tokens, words);
    assert.deepEqual(['Goblin 1', 'Goblin 2', 'Goblin 3'].map((name) => fake.info.get(fake.id(name))?.hp?.now), [13, 5, 0]);

    fake.other({ name: 'hp.change', what: 'heal', amount: 1, targets: [{ id: fake.id('Goblin 2'), half: false }] });
    await press(tokens, 'Undo');
    await seen(tokens, 'Undone for 2 tokens. Goblin 2 was changed again since and stays as it is.');
    assert.deepEqual(['Goblin 1', 'Goblin 2', 'Goblin 3'].map((name) => fake.info.get(fake.id(name))?.hp?.now), [20, 6, 12]);
    // After a change the ticks and Half are gone, and the result is in sight.
    assert.equal(await tokens.getByRole('checkbox', { checked: true }).count(), 0);
    assert.equal(await tokens.locator('.several-half:visible').count(), 0);
    assert.ok(await tokens.locator('.several-result').evaluate((box) => {
      const { top, bottom } = box.getBoundingClientRect();
      return top >= 0 && bottom <= window.innerHeight;
    }), 'the result in sight');
    // Half is for damage alone.
    for (const name of ['Tom', 'Goblin 1', 'Goblin 2', 'Goblin 3']) await tokens.getByRole('checkbox', { name: new RegExp(`^${name}`) }).check();
    await press(tokens, 'Half damage for Goblin 1');
    await press(tokens, 'Hit points for 4');
    await page.keyboard.type('2');
    await press(sheet, 'Heal');
    await seen(d.message, '2 healed for 3 tokens. Tom has no hit points and was left out.');
    assert.ok(fake.sent('hp.change').at(-1)?.targets.every((x) => !x.half));
    assert.deepEqual(d.problems, []);
  });
}

test('tokens: hit points when added, in the list and in the details, and a note goes with its token', async (t) => {
  const d = await dm(t);
  const { fake, page, tokens } = d;
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: 'Monster', exact: true }).check();
  await field(tokens, 'Private name').fill('Ogre');
  await field(tokens, 'Hit points').fill('0');
  await press(tokens, 'Add');
  await seen(tokens, 'Enter a whole number from 1 to 999.');
  await field(tokens, 'Hit points').fill('59');
  await press(tokens, 'Add');
  await button(tokens, 'Ogre, Medium, 59 of 59 hit points, Hidden from players').waitFor();
  assert.equal(fake.sent('token.add')[0]?.hp, 59);
  Object.assign(fake.info.get(fake.id('Ogre')) ?? {}, { note: 'n1' });
  fake.mapNote = 'n2';
  fake.push();
  await page.getByRole('button', { name: 'Map note, has a note' }).waitFor();
  await button(tokens, 'Ogre, Medium, 59 of 59 hit points, Hidden from players, has a note').click();
  await button(tokens, /^Hit points 59 of 59/).waitFor();
  await press(tokens, 'Delete');
  await seen(page.getByRole('dialog'), 'Delete Ogre? Its note is deleted too.');
});

test('a token that is deleted while its hit points are open closes them', async (t) => {
  const d = await dm(t);
  await party(d);
  await button(d.tokens, /^Goblin 1,/).click();
  await button(d.tokens, /^Hit points/).click();
  await d.sheet.getByRole('heading', { name: 'Goblin 1' }).waitFor();
  await d.fake.inject({ name: 'token.delete', tokenId: d.fake.id('Goblin 1') });
  await seen(d.message, 'This token was deleted.');
  assert.ok(await d.sheet.isHidden());
});

test('laptop: the strip is at the end of the tools row, or under it without room', async (t) => {
  const d = await dm(t);
  await party(d);
  await start(d);
  const tools = d.page.locator('#tools');
  const place = async () => ({ tools: await tools.boundingBox() ?? assert.fail(), strip: await d.strip.boundingBox() ?? assert.fail() });
  const wide = await place();
  assert.ok(Math.abs(wide.strip.y - wide.tools.y) < 2 && wide.strip.x > wide.tools.x + wide.tools.width - 1);
  await d.page.setViewportSize({ width: 940, height: 800 });
  const narrow = await place();
  assert.ok(narrow.strip.y >= narrow.tools.y + narrow.tools.height - 1);
  await checkLayout(d.page, d.page.locator('#map-top'));
});

test('the first lines of a note show for the current row only, and in the details', async (t) => {
  const d = await dm(t);
  const { fake, fight, page, tokens } = d;
  await party(d);
  for (const name of ['Kira', 'Tom']) {
    fake.notes.set(`v ${name}`, `Has the silver key.\n\nRuns at 3.\nThird line v ${name}`);
    Object.assign(fake.info.get(fake.id(name)) ?? {}, { note: `v ${name}` });
  }
  await start(d);
  await tab(page, 'Initiative');
  const lines = fight.locator('.fight-note:not(:empty)');
  await until(async () => await lines.count() === 1, 'the note');
  // No full stop at a line's end, so that the cut after two lines never shows double dots.
  assert.equal(await lines.textContent(), 'Has the silver key\nRuns at 3\nThird line v Kira');
  assert.equal(await lines.evaluate((e) => getComputedStyle(e).webkitLineClamp), '2');
  await press(fight, 'Next turn');
  await until(async () => await lines.count() === 0, 'the note to go');
  await tab(page, 'Tokens');
  await button(tokens, /^Tom,/).click();
  await button(tokens, 'Note Has the silver key.').waitFor();
  // A newer note that does not load: the answer is not a note.
  await page.route(`**/api/notes/token/${fake.id('Tom')}`, (route) => route.fulfill({ json: {} }));
  Object.assign(fake.info.get(fake.id('Tom')) ?? {}, { note: 'v newer' });
  fake.push();
  await button(tokens, 'Note Has a note').waitFor();
  assert.deepEqual(d.problems, []);
});

test('several tokens: one that players cannot see says why, as a fight row does', async (t) => {
  const d = await dm(t, PHONE);
  await add(d, 'Lurker', { kind: 'monster', shown: false });
  await add(d, 'Kira');
  await tab(d.page, 'Tokens');
  await press(d.tokens, 'Several tokens');
  const row = d.tokens.locator('.several-row').filter({ hasText: 'Lurker' });
  await row.getByText('Hidden from players').waitFor();
  assert.equal(await row.locator('.pn-state .pn-icon').count(), 1);
  assert.equal(await d.tokens.locator('.several-row').filter({ hasText: 'Kira' }).locator('.pn-state .pn-icon').count(), 0);
  assert.deepEqual(d.problems, []);
});

test('changing the order: Done stays on a number that cannot be taken', async (t) => {
  const d = await dm(t, PHONE);
  await party(d);
  await start(d);
  await tab(d.page, 'Initiative');
  await press(d.fight, 'More');
  await press(d.fight, 'Change order');
  const field = d.fight.getByRole('textbox', { name: 'Initiative for Kira' });
  await field.fill('x');
  await press(d.fight, 'Done');
  await waitFocus(field, 'the field');
  assert.equal(await field.getAttribute('aria-invalid'), 'true');
  await field.fill('3');
  await pace();
  await press(d.fight, 'Done');
  await field.waitFor({ state: 'hidden' });
  assert.deepEqual(d.problems, []);
});

test('at 320 px: Take out is named in full, and both its buttons are one line', async (t) => {
  const d = await dm(t, { ...PHONE, viewport: { width: 320, height: 568 } });
  await party(d);
  d.fake.setHp('Goblin 1', 2, 7);
  await start(d);
  await tab(d.page, 'Initiative');
  await button(d.fight, /^Goblin 1,/).click();
  const oneLine = async (what: Locator): Promise<void> => {
    assert.equal(await what.textContent(), 'Take out');
    assert.ok((await what.boundingBox() ?? { height: 99 }).height <= 48, 'one line');
  };
  await oneLine(button(d.sheet, 'Take out of the fight'));
  // What is said while the dialog is open is said inside it.
  await d.page.keyboard.press('Enter');
  await d.sheet.locator('[aria-live="polite"]').getByText('Type a number first.').waitFor({ state: 'attached' });
  await d.page.keyboard.type('5');
  await press(d.sheet, 'Damage');
  await oneLine(button(d.message, 'Take out of the fight'));
  assert.deepEqual(d.problems, []);
});
