/** Attacks on what the player page looks like and how it is worked: names, sizes, large text, keyboard only. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { LAPTOP, openDm, press, startFight } from './info-rig.ts';
import { approveNewest, attack, join, placeOf, player } from './phone-attack-rig.ts';
import { drawn, LANDSCAPE, NARROW, PORTRAIT } from './phone-rig.ts';
import { openPage, PHONE_KEY, until } from './real-helpers.ts';

const TABLET = { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true };
const TABLET_UP = { viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true };
const LOW = { viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true };
const NAMES = ['WWWWWWWWWWWW', '👩‍🚀🐉🐉🐉🐉', 'שרה בת דוד', 'محمد', 'Ḱ̷̛̯i̴͇͝ra', 'a.b\'"<b>&'];

async function large(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
}
/** What cannot be reached or read. */
const faults = (page: Page): Promise<string[]> => page.evaluate(() => {
  const found: string[] = [];
  if (document.documentElement.scrollWidth > innerWidth) found.push(`the page is ${document.documentElement.scrollWidth} px wide`);
  for (const b of document.querySelectorAll('button')) {
    const r = b.getBoundingClientRect();
    if (r.width === 0) continue;
    const name = b.getAttribute('aria-label') ?? b.textContent;
    if (r.width < 44 || r.height < 44) found.push(`${name} is ${r.width} x ${r.height}`);
    if (r.left < 0 || r.right > innerWidth + 0.5) found.push(`${name} is cut off`);
    if (b.scrollWidth > b.clientWidth + 1) found.push(`the words of ${name} are cut off`);
  }
  for (const e of document.querySelectorAll('#my-name, #turn, #before-block, #map-message, #lost .lost-block')) {
    if (e.getClientRects().length === 0) continue;
    if (e.scrollHeight > e.clientHeight + 2) found.push(`#${e.id}: ${e.scrollHeight} px of words in ${e.clientHeight} px`);
  }
  const map = document.querySelector('#viewport')!.getBoundingClientRect();
  if (map.height > 0 && map.height < 200) found.push(`the map is ${map.height} px high`);
  return found;
});

for (const [size, options, isLarge] of [
  ['320 px', NARROW, false], ['320 px, text at 200%', NARROW, true], ['390 px', PORTRAIT, false], ['landscape', LANDSCAPE, false], ['landscape, text at 200%', LANDSCAPE, true],
  ['a low screen', LOW, false], ['tablet', TABLET, false], ['tablet upright, text at 200%', TABLET_UP, true],
] as const) {
  test(`${size}: every state with difficult names fits`, { timeout: 200_000 }, async (t) => {
    const a = await attack(t);
    for (const [i, text] of NAMES.entries()) await a.dm.addToken({ text, at: { col: 4 + i * 3, row: 8 } });
    await a.dm.addToken({ text: 'Goblin', kind: 'monster', label: 'WWWWWWWWWWWW', at: { col: 6, row: 10 }, conditions: ['prone', 'poisoned', 'grappled', 'restrained'] });
    await startFight(a.dm, { WWWWWWWWWWWW: 20 });
    const [long = ''] = NAMES;
    const { page, problems } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { ...options, newTable: true }, isLarge ? large : undefined);
    const p = player(page, problems, long);
    const all: string[] = [];
    const look = async (state: string): Promise<void> => {
      await page.waitForTimeout(250);
      all.push(...(await faults(page)).map((f) => `${state}: ${f}`));
    };
    await p.reads('Who are you playing?');
    for (const name of NAMES) assert.equal(await page.locator('.row-title').getByText(a.dm.view().open.tokens.find((x) => x.id === a.dm.tokenId(name))?.name ?? '', { exact: true }).count(), 1, name);
    await look('list');
    await page.getByRole('button', { name: `Play ${long}`, exact: true }).click();
    await p.reads('Waiting for the DM.');
    await look('waiting');
    await approveNewest(a.dm);
    await drawn(page);
    await look('welcome');
    await p.bars('Tap Move, then a square.');
    await look('idle, own turn');
    await p.press('Move');
    await look('moving');
    await p.press('Up');
    await look('chosen');
    await a.dm.moveToken(a.dm.tokenId(long), { col: 5, row: 9 });
    await p.bars(`${long} was moved. Press Move to choose again.`);
    await look('was moved');
    await a.dm.must({ name: 'campaign.moves', allowed: false });
    await p.bars('The DM has turned off moves.');
    await look('locked');
    await a.dm.must({ name: 'token.shown', tokenId: a.dm.tokenId(long), shown: false });
    await p.bars(`${long} is not on the map right now. Ask the DM if that is wrong.`);
    await look('not on the map');
    await page.locator('.token[data-label="WWWWWWWWWWWW"]').first().focus();
    await page.keyboard.press('Enter');
    await look('token info');
    await p.press('Change character');
    await look('question');
    await p.press('Stay');
    await a.dm.must({ name: 'phone.remove', phoneId: a.dm.view().phones.playing[0]?.id ?? '' });
    await p.reads(`The DM removed this phone from ${long}.`);
    await look('removed');
    assert.deepEqual([...all, ...problems], []);
  });
}

test('320 px with text at 200%: why the character cannot be moved can be read without scrolling a box that does not look like one', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const { page } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { ...NARROW, newTable: true }, large);
  const p = player(page, []);
  await p.press('Play Kira');
  await approveNewest(a.dm);
  await drawn(page);
  const cut: string[] = [];
  const look = async (words: string): Promise<void> => {
    await p.bars(words);
    const [need, has] = await page.locator('#bar-words').evaluate((e) => [e.scrollHeight, e.clientHeight]) as [number, number];
    if (need > has + 2) cut.push(`"${words}" needs ${need} px and has ${has} px`);
  };
  await p.bars('Tap Move, then a square.');
  await p.press('Move');
  await a.dm.moveToken(a.dm.tokenId('Kira'), { col: 11, row: 9 });
  await look('Kira was moved. Press Move to choose again.');
  await a.dm.must({ name: 'campaign.moves', allowed: false });
  await look('The DM has turned off moves.');
  await a.dm.must({ name: 'token.shown', tokenId: a.dm.tokenId('Kira'), shown: false });
  await look('Kira is not on the map right now. Ask the DM if that is wrong.');
  await page.screenshot({ path: '/tmp/bar-200.png' });
  assert.deepEqual(cut, []);
});

test('keyboard only: join, move, zoom, read a token and change the character', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await a.dm.addToken({ text: 'Tom', at: { col: 12, row: 10 } });
  const { page, problems } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { viewport: { width: 1024, height: 768 }, newTable: true });
  const p = player(page, problems);
  const focus = (): Promise<string> => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.id || document.activeElement?.tagName || '');
  const tabTo = async (name: string): Promise<void> => {
    const seen: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      const now = await focus();
      if (now === name) return;
      seen.push(now);
    }
    assert.fail(`${name} cannot be reached: ${seen.join(', ')}`);
  };
  await p.reads('Who are you playing?');
  await tabTo('Play Kira');
  await page.keyboard.press('Enter');
  await p.reads('Waiting for the DM.');
  await approveNewest(a.dm);
  await drawn(page);
  await p.bars('Tap Move, then a square.');
  for (const [col, row] of [[11, 9], [12, 8]] as const) {
    await tabTo('move');
    await page.keyboard.press('Enter');
    assert.equal(await focus(), 'Map');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await a.dm.waitFor(() => { const at = placeOf(a.dm, 'Kira'); return at.col === col && at.row === row; }, 'the move');
    await until(async () => await focus() === 'move', 'the focus on Move');
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#outline').isVisible(), false);
  assert.equal(await focus(), 'move');
  await tabTo('Tom, player, column 13, row 11');
  await page.keyboard.press('Enter');
  await p.bars('Tom.');
  // The DM takes the phone away while a question is open.
  await tabTo('change');
  await page.keyboard.press('Enter');
  assert.equal(await focus(), 'confirm-safe');
  await a.dm.must({ name: 'phone.remove', phoneId: a.dm.view().phones.playing[0]?.id ?? '' });
  await p.reads('The DM removed this phone from Kira.');
  assert.equal(await focus(), 'title');
  assert.deepEqual(problems, []);
});

test('the DM page with difficult names: every row of Phones fits at 320 px, also with a long wait', async (t) => {
  const a = await attack(t);
  for (const [i, text] of NAMES.entries()) await a.dm.addToken({ text, at: { col: 4 + i * 3, row: 8 } });
  await join(a, NAMES[0] ?? '');
  const { page } = await openPage(a.browser, `${a.server.url}/play#${PHONE_KEY}`, { ...PORTRAIT, newTable: true });
  await page.getByRole('button', { name: `Play ${NAMES[0]}, on another phone` }).click();
  await page.getByText('Waiting for the DM.').waitFor();
  for (const options of [NARROW, LAPTOP]) {
    const dm = await openDm(a.browser, a.server.url, options);
    await dm.tab('Setup');
    await press(dm.setup, 'Phones');
    await dm.sheet.locator('.ph-row').nth(1).waitFor();
    const bad = await dm.page.evaluate(() => {
      const out: string[] = document.documentElement.scrollWidth > innerWidth ? ['the page is too wide'] : [];
      for (const e of document.querySelectorAll('.sheet .ph-row, .sheet .ph-row button, .sheet .ph-row span, .sheet .ph-code svg')) {
        const r = e.getBoundingClientRect();
        if (r.width > 0 && (r.right > innerWidth + 0.5 || r.left < 0)) out.push(`${e.textContent} is cut off`);
      }
      return out;
    });
    assert.deepEqual([...bad, ...dm.problems], []);
    await dm.page.context().close();
  }
});
