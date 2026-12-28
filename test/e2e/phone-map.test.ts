/** The map on a player's phone: the view, moves by touch, buttons and keys, and what stops them. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import type { Command, PlayerToken } from '../../src/shared/protocol.ts';
import { boxOf, drawn, grid, LANDSCAPE, NARROW, openPhone, openPlaying, sampleMap, startPhoneRig, swipe, token, TOKENS, touch } from './phone-rig.ts';
import type { Phone, PhoneRig } from './phone-rig.ts';
import { sleep, until } from './real-helpers.ts';

async function playing(t: TestContext, options?: Parameters<typeof openPlaying>[2]): Promise<{ rig: PhoneRig; phone: Phone; page: Page }> {
  const rig = await startPhoneRig(t);
  const phone = await openPlaying(t, rig, options);
  return { rig, phone, page: phone.page };
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const outline = (page: Page): Promise<boolean> => page.locator('#outline').isVisible();
const moves = (rig: PhoneRig): Command[] => rig.commands.filter((c) => c.name === 'player.move');
async function tap(page: Page, col: number, row: number): Promise<void> {
  const { x, y } = (await grid(page)).at(col, row);
  await page.touchscreen.tap(x, y);
}
/** The square on which the outline lies. */
async function chosen(page: Page): Promise<[number, number]> {
  const { side, at } = await grid(page);
  const box = await boxOf(page, '#outline');
  const zero = at(0, 0);
  return [Math.round((box.x - zero.x) / side + 0.5), Math.round((box.y - zero.y) / side + 0.5)];
}
const middleOf = async (page: Page, selector: string): Promise<{ x: number; y: number }> => {
  const b = await boxOf(page, selector);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const KIRA = '.token[data-label="Kira"]';
const near = (a: number, b: number, by = 2): boolean => Math.abs(a - b) <= by;
const place = async (page: Page): Promise<string> =>
  `${await page.locator(KIRA).getAttribute('data-col')} ${await page.locator(KIRA).getAttribute('data-row')}`;
/** Zooming draws the tokens again a moment later. */
const settled = (): Promise<void> => sleep(250);

test('it starts on the own token at 44 px, with labels once, and names for screen readers', async (t) => {
  const { phone, page } = await playing(t);
  const { side } = await grid(page);
  assert.equal(side, 44);
  const [me, map] = [await middleOf(page, KIRA), await middleOf(page, '#viewport')];
  assert.ok(near(me.x, map.x) && near(me.y, map.y));
  await page.getByRole('button', { name: 'Kira, you, column 13, row 9', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Goblin 2, monster, Prone, Bloodied, column 15, row 7', exact: true }).waitFor();
  assert.equal(await page.locator('.label.turned').count(), 0);
  assert.deepEqual(await page.locator('.labels.own span').allTextContents(), ['Kira', 'You']);
  assert.equal(await page.locator('.labels:visible').count(), 4);

  await phone.press('Whole map');
  await settled();
  assert.equal(await page.locator('.labels:visible').count(), 1, 'small squares keep the own label only');
  const whole = await grid(page);
  assert.ok(near(whole.side, 390 / 40, 0.1));
  await phone.press('My character');
  await settled();
  assert.equal((await grid(page)).side, 44);
  assert.deepEqual(phone.problems, []);
});

test('a move: Move, a square, Move here. Nothing is sent before', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.bar('Tap Move, then a square.');
  assert.equal(await page.locator('#pad-label').textContent(), 'Pan map');
  await phone.press('Move');
  assert.equal(await phone.focus(), 'map-focus');
  await phone.bar('Tap a square.');
  assert.deepEqual(await chosen(page), [12, 8]);
  assert.equal(await button(page, 'Move here').isDisabled(), true);
  assert.equal(await page.getByRole('group', { name: 'Move Kira' }).count(), 1);
  await tap(page, 13, 4);
  await phone.bar('4 squares, 20 ft.');
  await phone.waitSaid('Column 14, row 5. 4 squares.');
  assert.deepEqual(await chosen(page), [13, 4]);
  assert.deepEqual(rig.commands, []);

  rig.hold('player.move');
  await phone.press('Move here');
  await phone.bar('Moving…');
  assert.equal(await place(page), '13 4', 'at the new square at once');
  for (const name of ['Move here', 'Cancel']) assert.equal(await button(page, name).isDisabled(), true);
  rig.release();
  await phone.bar('Tap Move, then a square.');
  assert.equal(await place(page), '13 4');
  assert.equal(await phone.focus(), 'move');
  assert.equal(await outline(page), false);
  assert.deepEqual(rig.commands, [
    { name: 'player.move', key: 'map-1', from: { col: 12, row: 8 }, to: { col: 13, row: 4 }, input: 'tap' },
  ]);
});

test('the own token starts and cancels, Cancel and Esc too, and a square back home is no move', async (t) => {
  const { rig, phone, page } = await playing(t);
  await tap(page, 12, 8);
  await phone.bar('Tap a square.');
  await tap(page, 12, 8);
  await phone.bar('Tap Move, then a square.');
  await phone.press('Move');
  await tap(page, 13, 8);
  await button(page, 'Left').tap();
  await phone.bar('Tap a square.');
  assert.equal(await button(page, 'Move here').isDisabled(), true);
  await phone.press('Cancel');
  assert.equal(await outline(page), false);
  assert.equal(await phone.focus(), 'move');
  await phone.press('Move');
  await page.keyboard.press('Escape');
  assert.equal(await outline(page), false);
  assert.deepEqual(rig.commands, []);
});

test('fingers: one drags the outline or pans, two pan and zoom', async (t) => {
  const { rig, phone, page } = await playing(t);
  const before = await middleOf(page, KIRA);
  await swipe(page, { x: 100, y: 500 }, { x: 160, y: 440 });
  await sleep(150);
  const after = await middleOf(page, KIRA);
  assert.ok(near(after.x - before.x, 60) && near(after.y - before.y, -60), 'panned by the finger');

  await phone.press('Move');
  let g = await grid(page);
  await swipe(page, g.at(12, 8), g.at(9, 10));
  await phone.bar('3 squares, 15 ft.');
  assert.deepEqual(await chosen(page), [9, 10]);
  // Elsewhere one finger still pans, and the choice stays.
  const from = await middleOf(page, KIRA);
  await swipe(page, { x: 60, y: 300 }, { x: 60, y: 340 });
  await sleep(150);
  assert.ok(near((await middleOf(page, KIRA)).y - from.y, 40));
  assert.deepEqual(await chosen(page), [9, 10]);

  await touch(page, [{ x: 150, y: 400 }], [{ x: 150, y: 400 }, { x: 200, y: 400 }], [{ x: 130, y: 400 }, { x: 220, y: 400 }],
    [{ x: 100, y: 400 }, { x: 250, y: 400 }], []);
  await settled();
  g = await grid(page);
  assert.ok(g.side > 90 && g.side <= 96.01, `at most 96 px: ${g.side}`);
  await touch(page, [{ x: 50, y: 400 }], [{ x: 50, y: 400 }, { x: 350, y: 400 }], [{ x: 195, y: 400 }, { x: 205, y: 400 }], []);
  await settled();
  assert.ok(near((await grid(page)).side, 390 / 40, 0.1), 'down to the whole map');
  assert.deepEqual(await chosen(page), [9, 10]);
  await phone.press('Move here');
  await until(() => moves(rig).length === 1, 'the move');
  assert.deepEqual(moves(rig)[0], { name: 'player.move', key: 'map-1', from: { col: 12, row: 8 }, to: { col: 9, row: 10 }, input: 'drag' });
});

test('the pad and the keys: the outline stays on the map and in view', async (t) => {
  const { rig, phone, page } = await playing(t);
  const start = await middleOf(page, KIRA);
  await button(page, 'Right').click();
  await until(async () => near((await middleOf(page, KIRA)).x, start.x - 80), 'the map to pan');
  await phone.press('My character');
  await phone.press('Move');
  for (let i = 0; i < 14; i += 1) await page.keyboard.press('ArrowLeft');
  await phone.bar('12 squares, 60 ft.');
  await until(async () => (await boxOf(page, '#outline')).x >= -1, 'the outline in view');
  assert.deepEqual(await chosen(page), [0, 8]);
  await button(page, 'Up right').click();
  assert.deepEqual(await chosen(page), [1, 7]);
  assert.equal(await phone.focus(), 'Up right');
  await page.locator('#map-focus').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await until(() => moves(rig).length === 1, 'the move');
  assert.deepEqual(moves(rig)[0], { name: 'player.move', key: 'map-1', from: { col: 12, row: 8 }, to: { col: 1, row: 8 }, input: 'keys' });
  await until(async () => await phone.focus() === 'move', 'the focus on Move');

  await page.locator('#map-focus').focus();
  await page.keyboard.press('0');
  await settled();
  assert.ok((await grid(page)).side < 10);
  await page.keyboard.press('+');
  await settled();
  assert.ok((await grid(page)).side > 14);
  await page.keyboard.press('-');
  await settled();
  assert.ok((await grid(page)).side < 10);
});

test('the order of the keyboard, and tokens by keyboard', async (t) => {
  const { phone, page } = await playing(t);
  await button(page, 'Change character').focus();
  const seen: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Tab');
    seen.push(await phone.focus());
  }
  assert.deepEqual(seen, [
    'map-focus', 'Kira, you, column 13, row 9', 'Tom, player, column 11, row 10', 'Goblin 2, monster, Prone, Bloodied, column 15, row 7',
    'Ogre, monster, column 16, row 10', 'zoom-in', 'zoom-out', 'zoom-whole', 'find-me', 'move',
  ]);
  await page.getByRole('button', { name: /^Goblin 2/ }).focus();
  await page.keyboard.press('Enter');
  await phone.bar('Goblin 2: Prone, Bloodied.');
  await page.getByRole('button', { name: /^Kira, you/ }).focus();
  await page.keyboard.press(' ');
  await phone.bar('Tap a square.');
});

test('a large token stays wholly on the map', async (t) => {
  const rig = await startPhoneRig(t);
  rig.game.tokens = [token('t-kira', 'Kira', 36, 18, { size: 'huge' })];
  const phone = await openPlaying(t, rig);
  await phone.press('Move');
  for (let i = 0; i < 4; i += 1) await phone.page.keyboard.press('ArrowRight');
  for (let i = 0; i < 4; i += 1) await phone.page.keyboard.press('ArrowDown');
  await phone.press('Move here');
  await until(() => moves(rig).length === 1, 'the move');
  assert.deepEqual(moves(rig)[0], {
    name: 'player.move', key: 'map-1', from: { col: 36, row: 18 }, to: { col: 37, row: 19 }, input: 'keys',
  });
});

test('refused moves: the words, the token back, and the outline where it was', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Move');
  await tap(page, 14, 9);
  for (const [error, words] of [
    ['cannot-move', 'Cannot move there. Ask the DM.'], ['moves-off', 'The DM has turned off moves.'], ['save-failed', 'Move not made. Try again.'],
  ] as const) {
    rig.failNext('player.move', error);
    await phone.press('Move here');
    await phone.bar(words);
    await phone.waitSaid(words);
    assert.equal(await place(page), '12 8');
    assert.deepEqual(await chosen(page), [14, 9]);
  }
  rig.failNext('player.move', 'stale');
  await phone.press('Move here');
  await phone.bar('Kira was moved. Press Move to choose again.');
  assert.equal(await outline(page), false);
});

test('someone else moves the token: the choice ends, and the view follows only out of sight', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Move');
  await tap(page, 14, 9);
  const view = await middleOf(page, '#picture');
  rig.token('t-kira', { col: 13, row: 10 });
  await phone.bar('Kira was moved. Press Move to choose again.');
  await phone.waitSaid('Kira was moved. Press Move to choose again.');
  assert.equal(await outline(page), false);
  assert.deepEqual(await middleOf(page, '#picture'), view, 'the view stays');
  rig.token('t-kira', { col: 35, row: 18 });
  const map = await middleOf(page, '#viewport');
  await until(async () => near((await middleOf(page, KIRA)).x, map.x) && near((await middleOf(page, KIRA)).y, map.y), 'the view to follow');
});

test('the turn: words, the own one, and arrowheads', async (t) => {
  const { rig, phone, page } = await playing(t);
  assert.equal(await page.locator('#turn').isVisible(), false);
  rig.toGame({ turn: { tokenId: 't-gob', mine: false } });
  await phone.sees('Goblin 2\'s turn');
  await phone.waitSaid('Goblin 2\'s turn.');
  const [mark, goblin] = [await middleOf(page, '#turn-mark'), await middleOf(page, '.token[data-label="Goblin 2"]')];
  assert.ok(near(mark.x, goblin.x) && near(mark.y, goblin.y));
  // A phone is held upright: the number is there once.
  assert.equal(await page.locator('.token[data-label="Goblin 2"] .number').count(), 1);
  rig.toGame({ turn: { tokenId: 't-kira', mine: true } });
  await phone.sees('Your turn');
  await phone.waitSaid('Your turn.');
  assert.equal(await page.locator('#turn-arrow').isVisible(), true);
  rig.toGame({ turn: { name: 'Mira', mine: false } });
  await phone.sees('Mira\'s turn');
  // Out of sight, the turn carries a name, which another character may have too.
  rig.toGame({ turn: { name: 'Kira', mine: false } });
  await phone.sees('Kira\'s turn');
  rig.toGame({ turn: { name: 'Kira', mine: true }, me: { ...rig.game.me, tokenId: null } });
  await phone.sees('Your turn');
  assert.equal(await page.locator('#turn-arrow').isVisible(), true);
  rig.toGame({ turn: null });
  await page.locator('#turn').waitFor({ state: 'hidden' });
});

test('a tap on a token shows its name and conditions, as they are now', async (t) => {
  const { rig, phone, page } = await playing(t);
  await tap(page, 14, 6);
  await phone.bar('Goblin 2: Prone, Bloodied.');
  rig.token('t-gob', { conditions: [], bloodied: false });
  await phone.bar('Goblin 2.');
  await tap(page, 9, 12);
  await phone.bar('Tap Move, then a square.');
});

test('locked, not on the map, and nothing revealed', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Move');
  await tap(page, 13, 7);
  rig.toGame({ playersMayMove: false });
  await phone.bar('The DM has turned off moves.');
  assert.equal(await button(page, 'Move here').isDisabled(), true);
  await phone.press('Cancel');
  assert.equal(await button(page, 'Move').isDisabled(), true);
  await tap(page, 14, 6);
  await phone.sees('Goblin 2: Prone, Bloodied.');
  await phone.sees('The DM has turned off moves.');

  const me = { ...rig.game.me, tokenId: null };
  rig.toGame({ playersMayMove: true, me, tokens: TOKENS.slice(1) });
  const gone = 'Kira is not on the map right now. Ask the DM if that is wrong.';
  await phone.bar(gone);
  await phone.waitSaid(gone);
  assert.equal(await button(page, 'My character').isDisabled(), true);
  assert.equal(await button(page, 'Move').isDisabled(), true);
  rig.toGame({ map: sampleMap('dark', () => false), tokens: [] });
  await phone.sees('Nothing on this map is revealed yet.');
  await phone.bar(gone);
  // Then the first room is revealed, with the character in it.
  rig.toGame({ map: sampleMap('dark', (col) => col < 20), tokens: TOKENS, me: { ...me, tokenId: 't-kira' } });
  await drawn(page);
  await settled();
  assert.equal((await grid(page)).side, 44);
});

for (const [cover, words] of [
  ['handout', 'The DM is showing something. Look at the table.'], ['setup', 'The DM is setting up the table.'],
] as const) {
  test(`covered by a ${cover}: no map, no token, no move, and the view is kept`, async (t) => {
    const { rig, phone, page } = await playing(t);
    await phone.press('Zoom in');
    await settled();
    await phone.press('Move');
    const { side } = await grid(page);
    const { game } = rig;
    rig.toGame({ cover, map: null, tokens: [], me: { ...game.me, tokenId: null } });
    await phone.sees(words);
    await phone.waitSaid(words);
    assert.equal(await page.locator('.token').count(), 0);
    assert.equal(await page.locator('#picture').isVisible(), false);
    assert.equal(await outline(page), false);
    assert.equal(await button(page, 'Move').isDisabled(), true);
    assert.equal(await button(page, 'Up').isDisabled(), true);
    rig.toGame(game);
    await page.locator(KIRA).waitFor();
    assert.equal((await grid(page)).side, side);
  });
}

test('a cover that comes in the middle of a zoom: afterwards everything has the size of the new zoom', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Whole map');
  const names = page.locator('.label .name');
  await until(async () => await names.filter({ visible: true }).count() === 0, 'the small squares');
  await page.evaluate(() => document.getElementById('find-me')?.click());
  const { map, tokens, me } = rig.game;
  rig.toGame({ cover: 'handout', map: null, tokens: [], me: { ...me, tokenId: null } });
  await phone.sees('The DM is showing something. Look at the table.');
  await page.waitForTimeout(200); // the zoom would have been drawn by now
  rig.toGame({ cover: null, map, tokens, me });
  await drawn(page);
  await until(async () => await names.filter({ visible: true }).count() === TOKENS.length, 'all labels');
});

test('another map centres on the token again, or shows the whole map without one', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Whole map');
  await settled();
  rig.toGame({ map: sampleMap('map-2'), tokens: [token('t-kira', 'Kira', 30, 4)] });
  await until(async () => (await grid(page)).side === 44, 'the start of the other map');
  const [me, map] = [await middleOf(page, KIRA), await middleOf(page, '#viewport')];
  assert.ok(near(me.x, map.x) && near(me.y, map.y));
  rig.toGame({ map: sampleMap('map-3'), tokens: [], me: { ...rig.game.me, tokenId: null } });
  await drawn(page);
  await until(async () => near((await boxOf(page, '#picture')).width, 390), 'the whole map');
});

test('loading, a map that fails, and by itself again', async (t) => {
  const rig = await startPhoneRig(t);
  rig.tileFault = 500;
  rig.toGame();
  const phone = await openPhone(t, rig.url);
  await phone.sees('The map did not load. Trying again.');
  assert.equal(await button(phone.page, 'Move').isDisabled(), true);
  rig.tileFault = null;
  await drawn(phone.page);
  await phone.page.locator('#map-message').waitFor({ state: 'hidden' });
  assert.equal(await button(phone.page, 'Move').isEnabled(), true);
  rig.tileFault = 503;
  rig.toGame({ map: sampleMap('map-2') });
  await phone.sees('Loading map…');
});

test('zooming keeps a picture on screen while sharper tiles load, and hidden squares black', async (t) => {
  const rig = await startPhoneRig(t);
  rig.game.map = sampleMap('map-1', (col) => col !== 13);
  const { page, press } = await openPlaying(t, rig);
  await press('Whole map');
  await settled();
  await drawn(page);
  rig.tileFault = 503;
  await press('My character');
  // The old picture gives way after 2 s even without the new tiles.
  await sleep(2500);
  assert.equal(await page.locator('#viewport').getAttribute('data-picture'), 'loading');
  const level = (col: number): Promise<number> => page.evaluate((at) => {
    const canvas = document.querySelector<HTMLCanvasElement>('#picture canvas');
    const kira = document.querySelector('.token[data-label="Kira"]')?.getBoundingClientRect();
    if (!canvas || !kira) throw new Error('No map');
    const box = canvas.getBoundingClientRect();
    const scale = canvas.width / box.width;
    const [x, y] = [kira.x + (at - 12) * 44 + 4 - box.x, kira.y + 88 + 4 - box.y].map((n) => Math.round(n * scale));
    const { data } = canvas.getContext('2d')!.getImageData(x!, y!, Math.round(36 * scale), Math.round(36 * scale));
    let most = 0;
    for (let i = 0; i < data.length; i += 4) most = Math.max(most, data[i]!, data[i + 1]!, data[i + 2]!);
    return most;
  }, col);
  assert.ok(await level(12) > 60, 'the scaled picture');
  assert.equal(await level(13), 0);
  rig.tileFault = null;
  await drawn(page);
  assert.equal(await level(13), 0);
});

test('a lost connection: nothing for a second, then dimmed, then a button', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Move');
  await tap(page, 13, 7);
  rig.close(1001);
  await until(() => rig.connections === 2 && rig.open() === 1, 'the page to come back');
  await sleep(200);
  assert.equal(await page.locator('#lost').isVisible(), false);
  assert.equal(await outline(page), true, 'a short loss keeps the choice');

  rig.down();
  await sleep(300);
  assert.equal(await page.locator('#lost').isVisible(), false);
  await phone.press('Move here');
  await phone.bar('Move not made. Try again.');
  await phone.sees('Reconnecting…');
  await phone.waitSaid('Reconnecting…');
  assert.equal(await outline(page), false);
  assert.equal(await button(page, 'Move').isDisabled(), true);
  assert.equal(await button(page, 'Change character').isDisabled(), true);
  const words = 'Not connected. Check the Wi-Fi. If it still fails, scan the code again.';
  await phone.sees(words);
  rig.up();
  await phone.press('Try now');
  await page.locator('#lost').waitFor({ state: 'hidden' });
  await phone.waitSaid('Connected.');
  assert.deepEqual(moves(rig), [], 'nothing was queued');
});

test('a move whose answer is lost was made after all', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Move');
  await tap(page, 13, 7);
  rig.hold('player.move');
  await phone.press('Move here');
  await until(() => moves(rig).length === 1, 'the move');
  rig.game = { ...rig.game, tokens: rig.game.tokens.map((x): PlayerToken => (x.id === 't-kira' ? { ...x, col: 13, row: 7 } : x)) };
  rig.close(1001);
  await phone.bar('Tap Move, then a square.');
  assert.equal(await place(page), '13 7');
  assert.equal((await phone.said()).includes('was moved'), false);
});

test('Change character asks first', async (t) => {
  const { rig, phone, page } = await playing(t);
  await phone.press('Change character');
  await phone.sees('Stop playing Kira on this phone? The DM must approve your next one.');
  assert.equal(await phone.focus(), 'confirm-safe');
  await phone.press('Stay');
  assert.equal(await phone.focus(), 'change');
  assert.deepEqual(rig.commands, []);
  rig.failNext('player.release', 'busy');
  await phone.press('Change character');
  await phone.press('Stop playing');
  await phone.bar('Not sent. Try again.');
  await phone.press('Change character');
  await phone.press('Stop playing');
  await phone.sees('Who are you playing?');
  // A question about a map that has gone goes too.
  rig.toGame();
  await drawn(page);
  await phone.press('Change character');
  rig.toGuest({ news: { id: 5, kind: 'removed', name: 'Kira' } });
  await phone.sees('The DM removed this phone from Kira.');
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

for (const [name, options, isLarge] of [
  ['320 px wide', NARROW, false], ['landscape', LANDSCAPE, false], ['low landscape', { ...LANDSCAPE, viewport: { width: 568, height: 320 } }, false],
  ['320 px wide with text at 200%', NARROW, true],
] as const) {
  test(`the layout: ${name}`, async (t) => {
    const { rig, phone, page } = await playing(t, options);
    if (isLarge) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Page.enable');
      await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    }
    rig.toGame({ turn: { tokenId: 't-kira', mine: true } });
    await phone.press('Move');
    await phone.press('Up');
    await sleep(100);
    const found = await page.evaluate(() => {
      const shown = [...document.querySelectorAll('header, #turn, #viewport, #bar')].map((e) => e.getBoundingClientRect());
      return {
        wide: document.documentElement.scrollWidth > innerWidth,
        small: [...document.querySelectorAll('button')].map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent, r: b.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0 && (r.width < 44 || r.height < 44 || r.right > innerWidth || r.left < 0)).map((b) => b.name),
        overlap: shown.some((a, i) => shown.some((b, j) => i < j
          && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)),
        map: document.querySelector('#viewport')!.getBoundingClientRect().height >= 200,
        main: document.querySelector('#move-here')!.getBoundingClientRect().height >= 56,
        zoomFits: document.querySelector('#zoom')!.getBoundingClientRect().bottom <= document.querySelector('#viewport')!.getBoundingClientRect().bottom,
      };
    });
    assert.deepEqual(found, { wide: false, small: [], overlap: false, map: true, main: true, zoomFits: true });
    const [map, bar] = [await boxOf(page, '#viewport'), await boxOf(page, '#bar')];
    if (options.viewport.width > options.viewport.height) assert.ok(bar.x >= map.x + map.width - 1, 'the bar is beside the map');
    else assert.ok(bar.y >= map.y + map.height - 1);
    await phone.press('Move here');
    await until(() => moves(rig).length === 1, 'the move');
  });
}

test('the action bar keeps its height, whatever it says', async (t) => {
  const { rig, phone, page } = await playing(t, NARROW);
  const { height } = await boxOf(page, '#bar');
  const same = async (): Promise<void> => assert.equal((await boxOf(page, '#bar')).height, height);
  await phone.press('Move');
  await same();
  await tap(page, 13, 7);
  rig.failNext('player.move', 'cannot-move');
  await phone.press('Move here');
  await phone.bar('Cannot move there. Ask the DM.');
  await same();
  rig.toGame({ me: { ...rig.game.me, tokenId: null }, tokens: [] });
  await phone.bar('Kira is not on the map right now. Ask the DM if that is wrong.');
  await same();
});
