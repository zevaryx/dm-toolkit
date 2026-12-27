/**
 * Pictures of fights, hit points, notes and handouts in the real app, for looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots-info.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright';
import sharp from 'sharp';
import { button, field, openDm, pace, press, seen, turn, waitTurn } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import { routeYouTube } from './sound-rig.ts';

const dir = process.env['SHOTS'];
const LAPTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

// The app asks YouTube whether a video may be embedded. No picture needs the internet.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  (String(input).startsWith('https://www.youtube.com/oembed') ? Promise.resolve(Response.json({ title: 'Video' })) : realFetch(input, init));

/** A "wanted" poster on parchment, 1200 x 1600. */
const POSTER = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" font-family="DejaVu Serif, serif" text-anchor="middle">
<defs><radialGradient id="p" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="#f1e2bb"/><stop offset=".7" stop-color="#dcc48c"/><stop offset="1" stop-color="#a98a55"/></radialGradient></defs>
<rect width="1200" height="1600" fill="url(#p)"/>
<g fill="none" stroke="#4a3118"><rect x="45" y="45" width="1110" height="1510" stroke-width="10"/><rect x="68" y="68" width="1064" height="1464" stroke-width="3"/></g>
<g fill="#8a6a3c" opacity=".22"><circle cx="190" cy="1330" r="90"/><circle cx="1040" cy="260" r="55"/><circle cx="990" cy="1440" r="34"/></g>
<g fill="#3a2412"><text x="600" y="265" font-size="200" font-weight="bold" textLength="980" lengthAdjust="spacingAndGlyphs">WANTED</text>
<text x="600" y="355" font-size="58" letter-spacing="12">DEAD OR ALIVE</text></g>
<rect x="250" y="420" width="700" height="760" fill="#e9d6a8" stroke="#3a2412" stroke-width="8"/>
<g stroke="#2e1c0e" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
<path d="M285 1176 C320 1040 440 1010 505 990 L695 990 C770 1015 885 1045 915 1176" fill="#8d6c45"/>
<path d="M505 990 L600 1100 L695 990" fill="#c9aa78"/>
<path d="M430 720 C425 560 510 500 600 500 C695 500 775 560 770 720 C770 860 690 975 600 975 C510 975 430 860 430 720Z" fill="#e3c395"/>
<path d="M425 735 C380 520 500 455 610 462 C740 455 830 545 775 740 C760 640 735 600 700 580 C620 640 520 640 465 610 C440 645 432 690 425 735Z" fill="#4a2f18"/>
<path d="M430 730 C395 715 392 790 440 805 M770 730 C805 715 808 790 760 805" fill="#e3c395"/>
<path d="M478 700 Q525 670 572 705 M632 705 Q680 665 724 690"/>
<ellipse cx="527" cy="735" rx="26" ry="15" fill="#f7ecd2"/><ellipse cx="675" cy="735" rx="26" ry="15" fill="#f7ecd2"/>
<circle cx="531" cy="736" r="8" fill="#2e1c0e"/><circle cx="671" cy="736" r="8" fill="#2e1c0e"/>
<path d="M600 735 L585 825 Q603 842 625 828"/>
<path d="M540 885 Q600 865 665 880" /><path d="M520 868 Q560 850 600 866 Q645 848 690 870" stroke-width="15"/>
<path d="M690 760 L735 845 M697 800 L724 788 M712 828 L740 815" stroke="#8c2f1e" stroke-width="7"/>
<path d="M545 930 l8 12 M575 940 l5 13 M605 944 l0 13 M635 940 l-5 13 M662 928 l-8 12" stroke-width="6"/></g>
<g fill="#3a2412"><text x="600" y="1280" font-size="84" font-weight="bold">Garrick Vane</text>
<text x="600" y="1350" font-size="40" font-style="italic">for robbery on the Forest Road</text>
<text x="600" y="1460" font-size="78" font-weight="bold" fill="#7d241a">200 GOLD</text>
<text x="600" y="1510" font-size="30">by order of the Reeve of Millbrook</text></g></svg>`;

/** A hand-drawn treasure map, 1600 x 1100. */
const TREASURE = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100" font-family="DejaVu Serif, serif" font-style="italic">
<defs><radialGradient id="p" cx="50%" cy="50%" r="70%"><stop offset="0" stop-color="#f0e0b6"/><stop offset=".75" stop-color="#d9bf86"/><stop offset="1" stop-color="#9c7b47"/></radialGradient></defs>
<rect width="1600" height="1100" fill="url(#p)"/>
<g fill="none" stroke="#4a3118" stroke-linecap="round" stroke-linejoin="round">
<path d="M190 330 C270 170 520 120 700 190 C850 110 1150 120 1300 250 C1480 320 1500 560 1370 660 C1420 850 1200 990 990 920 C850 1020 560 990 470 870 C270 900 120 730 210 590 C110 500 130 390 190 330Z" stroke-width="9" fill="#e6cf98"/>
<path d="M600 430 l70 -130 l70 130 M700 450 l95 -175 l95 175 M850 430 l60 -110 l60 110 M668 340 l22 22 l18 -16 M768 326 l28 30 l24 -20" stroke-width="7"/>
<path d="M800 455 C760 540 900 580 850 660 C800 740 940 790 1000 915" stroke="#3f6178" stroke-width="12"/>
<path d="M330 640 l30 -60 l30 60 z M360 640 v28 M400 700 l30 -60 l30 60 z M430 700 v28 M280 720 l30 -60 l30 60 z M310 720 v28 M380 550 l30 -60 l30 60 z M410 550 v28 M470 620 l30 -60 l30 60 z M500 620 v28" stroke-width="6"/>
<path d="M300 460 C420 430 470 520 580 540 C700 560 700 700 830 690 C960 680 1000 540 1130 570" stroke="#8c2f1e" stroke-width="10" stroke-dasharray="26 24"/>
<path d="M1145 545 l80 80 M1225 545 l-80 80" stroke="#8c2f1e" stroke-width="22"/>
<path d="M255 450 h70 v-45 l-35 -30 l-35 30 z M275 450 v-22 h18 v22" stroke-width="6"/>
<g transform="translate(1450 930)" stroke-width="5"><circle r="88"/><path d="M0 -120 L22 -22 L120 0 L22 22 L0 120 L-22 22 L-120 0 L-22 -22Z" fill="#c9a96b"/></g>
<path d="M60 230 q25 -22 50 0 t50 0 M80 870 q25 -22 50 0 t50 0 M130 920 q25 -22 50 0 t50 0 M1420 170 q25 -22 50 0 t50 0" stroke-width="5"/></g>
<g fill="#3a2412"><text x="800" y="90" font-size="62" font-weight="bold" text-anchor="middle">The Isle of the Drowned King</text>
<text x="220" y="362" font-size="38">Fisher's hut</text><text x="900" y="270" font-size="38">Grey Teeth</text>
<text x="250" y="790" font-size="38">Whispering Wood</text><text x="1060" y="690" font-size="38">ten paces north</text>
<text x="1450" y="792" font-size="40" text-anchor="middle">N</text></g></svg>`;

const png = (svg: string): Promise<Buffer> => sharp(Buffer.from(svg)).png().toBuffer();
const mapReady = (page: Page): Promise<void> => page.locator('#viewport[data-picture="ready"]').waitFor();

/** Every picture that is on the screen has arrived, and nothing is still moving. */
async function settled(page: Page): Promise<void> {
  await until(() => page.evaluate(() => [...document.images]
    .filter((image) => image.getClientRects().length > 0)
    .every((image) => image.complete && image.naturalWidth > 0)), 'the pictures on the page');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500); // moves and transitions
}

test('screenshots of fights, hit points, notes and handouts', { skip: dir ? false : 'set SHOTS to a directory', timeout: 300_000 }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const server = await startServer(t);
  // The app in this process lets sharp read JPEG only; the drawings here are SVG.
  sharp.unblock({ operation: ['VipsForeignLoadPngBuffer', 'VipsForeignLoadSvgBuffer'] });
  const browser = await startBrowser(t);
  const shot = async (page: Page, name: string): Promise<void> => {
    await settled(page);
    await page.screenshot({ path: join(dir ?? '', `${name}.png`) });
  };

  // ---- The scene
  const dm = await startDmClient(t, server.url);
  const sharpTv = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
  const screen = await sharpTv.newPage();
  screen.setDefaultTimeout(10_000);
  const tableProblems: string[] = [];
  screen.on('pageerror', (error) => tableProblems.push(error.message));
  await routeYouTube(screen, 'plays');
  await screen.goto(`${server.url}/table`);

  await dm.starterMap('cave');
  const { grid } = dm.play();
  await dm.must({ name: 'map.grid', mapId: dm.view().open.id, grid, drawLines: true });
  await dm.areas('reveal', [0, 9, 14, 12]);
  await dm.areas('reveal', [1, 1, 27, 10]);
  await dm.addToken({ text: 'Kira', art: 'ranger', at: { col: 8, row: 13 }, hp: 31 });
  await dm.addToken({ text: 'Tom', art: 'paladin', at: { col: 4, row: 12 }, hp: 44, conditions: ['poisoned'] });
  await dm.addToken({ text: 'Ash', art: 'wizard', at: { col: 6, row: 11 }, hp: 22 });
  await dm.addToken({ text: 'Goblin', art: 'goblin', kind: 'monster', at: { col: 10, row: 17 }, count: 3, hp: 7 });
  await dm.moveToken(dm.tokenId('Goblin 1'), { col: 10, row: 15 });
  await dm.moveToken(dm.tokenId('Goblin 2'), { col: 8, row: 16 });
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Goblin 2'), condition: 'prone', on: true });
  await dm.moveToken(dm.tokenId('Goblin 3'), { col: 24, row: 17 });
  await dm.must({ name: 'token.shown', tokenId: dm.tokenId('Goblin 3'), shown: false });
  await dm.addToken({ text: 'Ogre', art: 'ogre', kind: 'monster', size: 'large', at: { col: 11, row: 12 }, hp: 59 });
  const hurt = (name: string, amount: number): Promise<string> =>
    dm.must({ name: 'hp.change', what: 'damage', amount, targets: [{ id: dm.tokenId(name), half: false }] });
  await hurt('Kira', 7);
  await hurt('Tom', 6);
  await hurt('Ash', 5);
  await hurt('Goblin 1', 2);
  await dm.saveNote({ kind: 'token', id: dm.tokenId('Goblin 1') },
    'Carries the iron key to the cell.\nFlees to the north tunnel at 3 hit points or fewer.\n\nSpeaks a little Common. Will trade what he knows for his life.');
  await dm.saveNote({ kind: 'map', id: dm.view().open.id },
    'Dripping water covers quiet steps.\nThe rope bridge holds two people at most.\nChest behind the fallen pillar: 40 silver, a healing potion.');
  await screen.locator('#board[data-picture="ready"]').waitFor({ state: 'attached' });
  await screen.getByRole('button', { name: 'Start session' }).waitFor({ state: 'hidden' });
  await until(async () => (await screen.locator('.token').count()) === 6, 'the tokens at the table');

  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  const { fight } = phone;
  const calm = (which: Dm): Promise<void> => which.message.waitFor({ state: 'hidden', timeout: 20_000 });
  const forward = async (): Promise<void> => {
    const before = turn(dm);
    await dm.nextTurn();
    await until(() => turn(dm) !== before && turn(phone) === turn(dm) && turn(laptop) === turn(dm), 'the next turn');
  };

  // ---- New fight, the order, the fight
  await phone.tab('Initiative');
  await press(fight, 'New fight');
  await field(fight, 'Initiative for Kira').fill('15');
  await field(fight, 'Initiative for Tom').fill('18');
  await field(fight, 'Initiative for Ash').fill('9');
  await field(fight, 'Initiative for Goblin 1, 2').fill('15');
  await field(fight, 'Initiative for Ogre').fill('12');
  await field(fight, 'Initiative for Ogre').blur();
  assert.equal(await fight.getByRole('checkbox', { name: /^Goblin 3/ }).isChecked(), false);
  await fight.evaluate((el) => el.scrollTo(0, 0));
  await shot(phone.page, '01-phone-new-fight');
  await field(fight, 'Initiative for Goblin 3').fill('7');
  await press(fight, 'Make the order');
  await button(fight, 'Start round 1').waitFor();
  await seen(fight, /have 15\. Kira goes first\.$/);
  await shot(phone.page, '02-phone-order-tie');
  await pace();
  await press(fight, 'Start round 1');
  await until(() => turn(dm) === '1 Tom', 'the start');
  await until(() => turn(laptop) === '1 Tom' && turn(phone) === '1 Tom', 'the start on the pages');
  for (let i = 0; i < 9; i += 1) await forward();
  assert.equal(turn(dm), '2 Goblin 1');
  await calm(phone);
  await shot(phone.page, '03-phone-fight-running');

  // ---- Hit points
  await press(fight, /^Ogre, /);
  await pace();
  for (const digit of '14') await press(phone.sheet, digit);
  await shot(phone.page, '04-phone-hit-points');
  await press(phone.sheet, 'Damage');
  await phone.sheet.waitFor({ state: 'hidden' });
  await phone.message.getByText('Ogre: 14 damage. 45 of 59 left.').waitFor();
  await shot(phone.page, '05-phone-damage-message');
  await calm(phone);

  await press(fight, 'More');
  await press(fight, 'Several tokens');
  for (const name of ['Goblin 1', 'Goblin 2', 'Ogre', 'Tom']) await fight.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) }).check();
  await press(fight, 'Half damage for Ogre');
  await press(fight, 'Half damage for Tom');
  await shot(phone.page, '06-phone-several-half');
  await press(fight, 'Initiative');
  await press(fight, 'More');
  await press(fight, 'Change order');
  await shot(phone.page, '07-phone-change-order');
  await press(fight, 'Done');

  // ---- Map, token, note
  await phone.tab('Map');
  await mapReady(phone.page);
  for (let i = 0; i < 2; i += 1) await press(phone.page.locator('body'), 'Zoom in');
  for (let i = 0; i < 2; i += 1) await press(phone.page.locator('#move-pad'), 'Left').catch(() => undefined);
  await phone.page.locator('#token-layer').getByRole('button', { name: /^Goblin 1/ }).click();
  await mapReady(phone.page);
  await shot(phone.page, '08-phone-map-turn-strip');
  await phone.tab('Tokens');
  await press(phone.tokens, /^Goblin 1,/);
  await shot(phone.page, '09-phone-token-details');
  await press(phone.tokens, /^Note/);
  await phone.sheet.getByRole('heading', { name: 'Note: Goblin 1' }).waitFor();
  await until(async () => (await phone.sheet.getByRole('textbox').inputValue()) !== '', 'the note');
  await shot(phone.page, '10-phone-note');
  await press(phone.sheet, 'Close');

  // ---- Handouts
  const poster = await dm.uploadHandout(new Uint8Array(await png(POSTER)), 'Wanted: Garrick Vane');
  await dm.must({
    name: 'handout.text', text: 'Letter from the Reeve',
    body: 'Friends,\n\nCome to the old mill before moonrise. Tell no one. The man you seek has friends in the watch.\n\n- M.',
  });
  const letter = (await dm.handouts()).find((h) => h.name === 'Letter from the Reeve')?.id ?? assert.fail('No letter');
  const map = await png(TREASURE);
  const treasure = await dm.uploadHandout(new Uint8Array(map), 'Treasure map');
  await dm.must({ name: 'handout.show', handoutId: poster });
  await screen.locator('#handout img').waitFor();
  await phone.tab('Maps');
  await phone.maps.getByRole('radio', { name: 'Handouts' }).check();
  await button(phone.maps, 'Add handout').waitFor();
  await until(() => phone.view().handouts.up?.state === 'shown', 'the poster at the table');
  await shot(phone.page, '11-phone-handouts');
  await press(phone.maps, 'Open Wanted: Garrick Vane');
  await button(phone.maps, 'Take down: Wanted: Garrick Vane').or(phone.maps.getByRole('button', { name: 'Take down' })).first().waitFor();
  await shot(phone.page, '12-phone-handout-preview');
  await press(phone.maps, 'Handouts');
  await press(phone.maps, 'Add handout');
  await phone.maps.getByRole('radio', { name: 'Picture' }).check();
  const chooser = phone.page.waitForEvent('filechooser');
  await press(phone.maps, 'Choose a picture');
  await (await chooser).setFiles({ name: 'Smugglers cove.png', mimeType: 'image/png', buffer: map });
  await button(phone.maps, 'Add').waitFor();
  await shot(phone.page, '13-phone-add-handout');
  await press(phone.maps, 'Cancel');

  // ---- Laptop
  // No handout over the map while the laptop shows the fight.
  await dm.must({ name: 'handout.hide', handoutId: poster });
  await laptop.page.locator('#handout-bar').waitFor({ state: 'hidden' });
  await laptop.tab('Initiative');
  await mapReady(laptop.page);
  await calm(laptop);
  await shot(laptop.page, '14-laptop-fight-map');
  await press(laptop.fight, /^Goblin 1, /);
  await pace();
  await press(laptop.sheet, '5');
  await shot(laptop.page, '15-laptop-hit-points');
  await press(laptop.sheet, 'Close');
  await dm.must({ name: 'handout.show', handoutId: poster });
  await until(() => laptop.view().handouts.up?.state === 'shown', 'the poster at the table again');
  await laptop.tab('Maps');
  await laptop.maps.getByRole('radio', { name: 'Handouts' }).check();
  await button(laptop.maps, 'Add handout').waitFor();
  await shot(laptop.page, '16-laptop-handouts');
  await dm.must({ name: 'handout.hide', handoutId: poster });
  await screen.locator('#handout').waitFor({ state: 'hidden' });

  // ---- The table, and the hidden goblin's turn
  for (let i = 0; turn(dm) !== '3 Kira' && i < 20; i += 1) await forward();
  await waitTurn({ page: screen, problems: tableProblems, got: [], words: async () => (await screen.locator('#turn-bottom').textContent())?.trim() ?? '' }, 'Kira');
  await shot(screen, '18-table-turn');
  for (let i = 0; turn(dm) !== '3 Goblin 3' && i < 20; i += 1) await forward();
  await laptop.tab('Initiative');
  await mapReady(laptop.page);
  await calm(laptop);
  await shot(laptop.page, '17-laptop-hidden-turn');

  await dm.must({ name: 'handout.show', handoutId: letter });
  await screen.locator('#handout').getByText(/old mill/).first().waitFor();
  await shot(screen, '19-table-text-handout');
  await dm.must({ name: 'handout.show', handoutId: poster });
  await screen.locator('#handout img').waitFor();
  await shot(screen, '20-table-picture-handout');

  await dm.must({ name: 'handout.show', handoutId: treasure });
  await screen.locator('#handout img').waitFor();
  await routeYouTube(laptop.page, 'plays');
  await laptop.tab('Sound');
  const sound = laptop.page.locator('#sound');
  await sound.getByRole('radio', { name: 'Music', exact: true }).filter({ visible: true }).first().click();
  await press(sound, 'Add sound');
  const form = sound.locator('form').filter({ has: laptop.page.getByLabel('YouTube link') });
  await form.getByLabel('YouTube link').fill('https://youtu.be/M7lc1UVf-VE');
  await form.getByLabel('Name').fill('Storm at sea');
  await press(form, 'Add');
  await press(sound, /^Play Storm at sea/);
  await sound.locator('.snd-playing').getByLabel('Show on the table').click();
  await screen.locator('#youtube iframe').waitFor();
  await seen(sound, 'Video: bottom right');
  await shot(screen, '21-table-handout-video');

  assert.deepEqual([...phone.problems, ...laptop.problems, ...tableProblems], []);
});
