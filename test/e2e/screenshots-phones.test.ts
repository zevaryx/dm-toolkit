/**
 * Pictures of the players' phones, and of what the DM page and the table show of them, in the real app, for
 * looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots-phones.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { button, openDm, pace, press, startFight, turn } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { drawn, grid } from './phone-rig.ts';
import { HD, openPage, openTable, PHONE_KEY, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

const dir = process.env['SHOTS'];
const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

/** Every picture that is on the screen has arrived, and nothing is still moving. */
async function settled(page: Page): Promise<void> {
  await until(() => page.evaluate(() => [...document.images]
    .filter((image) => image.getClientRects().length > 0)
    .every((image) => image.complete && image.naturalWidth > 0)), 'the pictures on the page');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500); // moves and transitions
}

test('screenshots of the players\' phones', { skip: dir ? false : 'set SHOTS to a directory', timeout: 300_000 }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const server = await startServer(t, { noTable: true });
  const browser = await startBrowser(t);
  const problems: string[][] = [];
  const shot = async (page: Page, name: string): Promise<void> => {
    await settled(page);
    await page.screenshot({ path: join(dir ?? '', `${name}.png`) });
  };
  const open = async (which: Browser, path: string, options: BrowserContextOptions): Promise<Page> => {
    const opened = await openPage(which, `${server.url}${path}`, options);
    problems.push(opened.problems);
    return opened.page;
  };
  /** Scans the code, and has the list of characters. */
  const scan = async (userAgent: string): Promise<Page> => {
    const page = await open(browser, `/play#${PHONE_KEY}`, { ...PHONE, userAgent });
    await page.getByRole('heading', { name: 'Who are you playing?' }).waitFor();
    return page;
  };
  const tap = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
  const sees = (page: Page, text: string): Promise<void> => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();

  // ---- The scene: a cave, half of it known, with a fight in it
  const dm = await startDmClient(t, server.url);
  await dm.starterMap('cave');
  await dm.must({ name: 'map.grid', mapId: dm.view().open.id, grid: dm.play().grid, drawLines: true });
  await dm.areas('reveal', [0, 9, 14, 12]);
  await dm.areas('reveal', [1, 1, 20, 10]);
  await dm.addToken({ text: 'Kira', art: 'ranger', at: { col: 8, row: 13 }, hp: 31 });
  await dm.addToken({ text: 'Tom', art: 'paladin', at: { col: 6, row: 14 }, hp: 44, conditions: ['poisoned'] });
  await dm.addToken({ text: 'Ash', art: 'wizard', at: { col: 6, row: 11 }, hp: 22 });
  await dm.addToken({ text: 'Goblin', art: 'goblin', kind: 'monster', at: { col: 10, row: 17 }, count: 3, hp: 7 });
  await dm.moveToken(dm.tokenId('Goblin 1'), { col: 10, row: 15 });
  await dm.moveToken(dm.tokenId('Goblin 2'), { col: 8, row: 16 });
  await dm.moveToken(dm.tokenId('Goblin 3'), { col: 11, row: 10 });
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Goblin 2'), condition: 'prone', on: true });
  await dm.addToken({ text: 'Ogre', art: 'ogre', kind: 'monster', size: 'large', at: { col: 11, row: 12 }, hp: 59 });
  await startFight(dm, { Tom: 18, 'Goblin 1': 15, Kira: 14, 'Goblin 2': 13, Ogre: 12, Ash: 9, 'Goblin 3': 7 });

  // ---- A new table: its mouse is off until the DM allows it
  const table = await openTable(browser, server.url, undefined, { ...HD, newTable: true });
  problems.push(table.problems);
  const screen = table.page;
  await screen.getByText(/^Screen \d\d: the mouse is off until the DM allows it\.$/).waitFor();
  await shot(screen, '23-table-screen-number');

  // In the dark, so that phones cannot pick her yet.
  await dm.addToken({ text: 'Bryn', art: 'cleric', at: { col: 25, row: 17 }, hp: 27 });
  const handheld = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  problems.push(handheld.problems, laptop.problems);
  const calm = (which: Dm): Promise<void> => which.message.waitFor({ state: 'hidden', timeout: 20_000 });
  await laptop.tab('Initiative');
  await button(laptop.page.locator('#notice-mouse'), /^Allow the mouse/).waitFor();
  await shot(laptop.page, '20-laptop-allow-screen');
  await press(laptop.page.locator('#notice-mouse'), /^Allow the mouse/);
  await shot(laptop.page, '21-laptop-allow-question');
  await press(laptop.dialog, 'Allow');
  await until(() => dm.view().tables[0]?.mayMove === true, 'the mouse of the table');
  await screen.locator('#screen-note').waitFor({ state: 'hidden' });

  // ---- The code at the table
  await dm.must({ name: 'handout.code' });
  await screen.locator('#handout svg').nth(1).waitFor();
  await shot(screen, '22-table-code');
  await dm.must({ name: 'handout.hide', handoutId: 'code' });

  // ---- Tom and Ash play already; then Kira asks
  const answer = async (page: Page, name: string): Promise<void> => {
    await tap(page, `Play ${name}`);
    const { phones: { waiting: [request] } } = await dm.waitFor((v) => v.phones.waiting.length === 1, 'the request');
    await dm.must({ name: 'phone.approve', requestId: request?.id ?? '', replaces: request?.current?.id ?? null });
    await drawn(page);
  };
  const tom = await scan(ANDROID);
  await answer(tom, 'Tom');
  const ash = await scan(IPHONE);
  await answer(ash, 'Ash');
  await ash.context().close();
  await dm.waitFor((v) => v.phones.playing.some((p) => !p.connected), 'the phone that is away');

  const kira = await scan(IPHONE);
  await shot(kira, '01-player-pick');
  await tap(kira, 'Play Kira');
  await sees(kira, 'Waiting for the DM.');
  await shot(kira, '02-player-waiting');

  await handheld.tab('Initiative');
  const asking = handheld.page.getByRole('button', { name: '1 asking: phones waiting to join' });
  await asking.waitFor();
  await calm(handheld);
  await shot(handheld.page, '13-dm-phone-asking');
  await asking.click();
  await button(handheld.sheet, /^Approve Phone/).waitFor();
  await shot(handheld.page, '14-dm-phone-request');
  await laptop.page.getByRole('button', { name: '1 asking: phones waiting to join' }).waitFor();
  await calm(laptop);
  await shot(laptop.page, '17-laptop-asking');
  await laptop.page.getByRole('button', { name: '1 asking: phones waiting to join' }).click();
  await button(laptop.sheet, /^Approve Phone/).waitFor();
  await shot(laptop.page, '18-laptop-phones');
  await press(laptop.sheet, 'Close');

  await pace();
  await press(handheld.sheet, /^Approve Phone/);
  await drawn(kira);
  await sees(kira, 'You are playing Kira.');
  await shot(kira, '03-player-map');
  await handheld.sheet.getByText(/now plays Kira\.$/).waitFor();
  await shot(handheld.page, '15-dm-phone-playing');
  await handheld.sheet.getByRole('button', { name: 'New code' }).scrollIntoViewIfNeeded();
  await handheld.sheet.locator('.ph-message').getByText(/./).waitFor({ state: 'hidden', timeout: 20_000 });
  await shot(handheld.page, '16-dm-phone-code');
  await press(handheld.sheet, 'Close');
  await laptop.tab('Tokens');
  await laptop.tokens.getByRole('button', { name: /^Kira,.*on a phone/ }).waitFor();
  await calm(laptop);
  await shot(laptop.page, '19-laptop-tokens');

  // ---- Her turn: she chooses a square
  while (turn(dm) !== '1 Kira') await dm.nextTurn();
  await sees(kira, 'Your turn');
  await sees(kira, 'Tap Move, then a square.');
  await shot(kira, '04-player-your-turn');
  await tap(kira, 'Move');
  const squares = await grid(kira);
  const to = squares.at(9, 11);
  await kira.touchscreen.tap(to.x, to.y);
  await sees(kira, '2 squares, 10 ft.');
  await shot(kira, '05-player-choose-square');
  await kira.setViewportSize({ width: 844, height: 390 });
  await drawn(kira);
  await shot(kira, '12-player-landscape');
  await kira.setViewportSize(PHONE.viewport);
  await drawn(kira);
  await tap(kira, 'Move here');
  await until(() => dm.view().open.tokens.some((x) => x.name === 'Kira' && x.row === 11), 'the move');
  await tap(kira, 'Whole map');
  await kira.waitForTimeout(300);
  await drawn(kira);
  await shot(kira, '06-player-whole-map');
  await tap(kira, 'My character');

  // ---- What may be in the way
  await dm.must({ name: 'handout.text', text: 'Letter', body: 'Come to the old mill before moonrise.' });
  const letter = (await dm.handouts())[0]?.id ?? assert.fail('No letter');
  await dm.must({ name: 'handout.show', handoutId: letter });
  await sees(kira, 'The DM is showing something. Look at the table.');
  await shot(kira, '09-player-handout');
  await dm.must({ name: 'handout.hide', handoutId: letter });
  await dm.must({ name: 'token.shown', tokenId: dm.tokenId('Kira'), shown: false });
  await sees(kira, 'Kira is not on the map right now. Ask the DM if that is wrong.');
  await drawn(kira);
  await shot(kira, '10-player-not-on-map');
  await dm.must({ name: 'token.shown', tokenId: dm.tokenId('Kira'), shown: true });

  // ---- A TV on a wall: every text once
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Kira'), condition: 'blinded', on: true });
  await laptop.tab('Setup');
  await press(laptop.setup, 'Table text faces both sides');
  await screen.locator('body[data-text="once"]').waitFor();
  await laptop.page.mouse.move(0, 0);
  await calm(laptop);
  await shot(laptop.page, '27-laptop-table-text');
  await shot(screen, '24-table-tv-fight');
  const poem = 'To whoever finds this,\n\nThe old mill is not empty. Three of us went in before moonrise and only I came out. '
    + 'Do not trust the ferryman. Bring silver, and do not answer when it calls you by your name.\n\nMira';
  await dm.must({ name: 'handout.text', text: 'Warning', body: poem });
  const warning = (await dm.handouts()).find((x) => x.name === 'Warning')?.id ?? assert.fail('No warning');
  await dm.must({ name: 'handout.show', handoutId: warning });
  await screen.locator('#handout p').waitFor();
  await shot(screen, '25-table-tv-handout');
  await dm.must({ name: 'handout.code' });
  await screen.locator('#handout svg').nth(1).waitFor();
  await shot(screen, '26-table-tv-code');
  await dm.must({ name: 'handout.hide', handoutId: 'code' });
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Kira'), condition: 'blinded', on: false });

  // ---- Removed; and another phone is refused
  const phoneOf = (name: string): string => dm.view().phones.playing.find((p) => p.name === name)?.id ?? assert.fail(`No phone of ${name}`);
  await dm.must({ name: 'phone.remove', phoneId: phoneOf('Kira') });
  await sees(kira, 'The DM removed this phone from Kira.');
  await shot(kira, '08-player-removed');
  const other = await scan(ANDROID);
  await tap(other, 'Play Kira');
  const { phones: { waiting: [request] } } = await dm.waitFor((v) => v.phones.waiting.length === 1, 'the last request');
  await dm.must({ name: 'phone.refuse', requestId: request?.id ?? '' });
  await sees(other, 'The DM did not approve this.');
  await shot(other, '07-player-refused');
  await dm.must({ name: 'campaign.moves', allowed: false });
  await sees(tom, 'The DM has turned off moves.');
  await shot(tom, '11-player-moves-off');

  assert.deepEqual(problems.flat(), []);
});
