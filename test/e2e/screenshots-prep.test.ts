/**
 * Pictures of the rules, characters, scenes and the campaign file, in the real app, for looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots-prep.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Browser, Locator, Page } from 'playwright';
import type { SceneSound } from '../../src/shared/protocol.ts';
import { sheetPdf } from '../server/sheet-pdf.ts';
import { button, field, openDm, pace, press, seen, startFight } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { drawn } from './phone-rig.ts';
import { HD, openPage, openTable, PHONE_KEY, startBrowser, startDmClient, startServer, tempDir, until } from './real-helpers.ts';

const dir = process.env['SHOTS'];
const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

/** Every picture that is on the screen has arrived, and nothing is still moving. */
async function settled(page: Page): Promise<void> {
  await until(() => page.evaluate(() => [...document.images]
    .filter((image) => image.getClientRects().length > 0)
    .every((image) => image.complete && image.naturalWidth > 0)), 'the pictures on the page');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500); // moves and transitions
}

interface Look { sky: string; cloak: string; skin: string; hair: string }
/** A drawn face, as somebody may have it for a character. The browser draws it: the app has turned SVG off in sharp. */
async function face(browser: Browser, o: Look): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  await page.setContent(`<body style="margin:0"><svg style="display:block" xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="0 0 900 1200">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${o.sky}"/><stop offset="1" stop-color="#1a1a22"/></linearGradient></defs>
    <rect width="900" height="1200" fill="url(#g)"/><circle cx="730" cy="170" r="80" fill="#f4e7b5" opacity=".8"/>
    <path d="M60 1200C90 860 240 760 450 760s360 100 390 440z" fill="${o.cloak}"/><path d="M330 740h240v110c-60 70-180 70-240 0z" fill="${o.skin}"/>
    <path d="M230 470C200 180 330 120 450 120s250 60 220 350l-20 330H250z" fill="${o.hair}"/>
    <ellipse cx="450" cy="490" rx="175" ry="230" fill="${o.skin}"/><path d="M270 430c60-160 300-190 360 0-90-70-250-90-360 0z" fill="${o.hair}"/>
    <g fill="#fff"><ellipse cx="380" cy="480" rx="34" ry="20"/><ellipse cx="520" cy="480" rx="34" ry="20"/></g>
    <g fill="#26333a"><circle cx="382" cy="480" r="16"/><circle cx="518" cy="480" r="16"/></g>
    <path d="M345 435q35-24 72 0M483 435q35-24 72 0" stroke="${o.hair}" stroke-width="14" fill="none" stroke-linecap="round"/>
    <path d="M450 490l-20 90h40" stroke="#00000055" stroke-width="8" fill="none"/><path d="M385 630q65 46 130 0" stroke="#8c3b36" stroke-width="14" fill="none" stroke-linecap="round"/>
  </svg>`);
  const picture = await page.screenshot({ type: 'jpeg', quality: 88 });
  await page.close();
  return picture;
}
const RANGER = { sky: '#4d7f73', cloak: '#2f5b3b', skin: '#d9a57e', hair: '#5b2d1a' };
const BARD = { sky: '#b06a4a', cloak: '#6b2747', skin: '#8f5c3e', hair: '#1c1720' };
const GUARD = { sky: '#5a6f9c', cloak: '#54606e', skin: '#e2b896', hair: '#b98b3e' };

test('screenshots of the rules, characters, scenes and the campaign file', { skip: dir ? false : 'set SHOTS to a directory', timeout: 300_000 }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const files = await tempDir(t, 'files');
  const problems: string[][] = [];
  const shot = async (page: Page, name: string): Promise<void> => {
    await settled(page);
    await page.screenshot({ path: join(dir ?? '', `${name}.png`) });
  };

  // ---- The campaign: a temple with a fight, a cave and a road that are ready, sounds and handouts
  const dm = await startDmClient(t, server.url);
  const post = async (path: string, body: Uint8Array): Promise<Record<string, string>> => {
    const reply = await fetch(`${server.url}${path}`, { method: 'POST', headers: { origin: server.url, cookie: dm.cookie }, body: new Uint8Array(body) });
    assert.equal(reply.status, 200, path);
    return await reply.json() as Record<string, string>;
  };
  const [sample = ''] = dm.view().maps.map(({ id }) => id);
  const temple = await dm.starterMap('temple');
  await dm.must({ name: 'map.delete', mapId: sample });
  await dm.areas('reveal', [0, 5, 24, 13]);
  const addPlayer = async (name: string, art: string, at: { col: number; row: number }, hp: number, classLevel: string, ac: number, look?: Look): Promise<void> => {
    const portraitId = look ? (await post('/api/portraits?x=0.13&y=0.05&side=0.75', await face(browser, look)))['portraitId'] ?? '' : null;
    await dm.must({
      name: 'token.add', mapId: temple, kind: 'player', art, text: name, label: '', size: 'medium', count: 1, near: at, hp, rules: null,
      player: {
        modifier: 3, portraitId,
        details: { fullName: name, classLevel, ac, speed: '30 ft.', passive: 14, abilities: { str: 12, dex: 17, con: 14, int: 10, wis: 15, cha: 8 } },
      },
    });
  };
  await addPlayer('Kira', 'ranger', { col: 9, row: 12 }, 38, 'Ranger 5', 16, RANGER);
  await addPlayer('Tom', 'paladin', { col: 11, row: 13 }, 44, 'Paladin 5', 18, GUARD);
  await addPlayer('Ash', 'wizard', { col: 8, row: 14 }, 27, 'Wizard 5', 13);
  const addMonsters = (mapId: string, name: string, id: string, art: string, count: number, col: number, row: number, hp: number, size: 'small' | 'medium' | 'large' = 'small'): Promise<string> =>
    dm.must({
      name: 'token.add', mapId, kind: 'monster', art, text: name, label: name.split(' ')[0] ?? '', size, count, near: { col, row }, hp,
      rules: { edition: '2024', id }, player: null,
    });
  await addMonsters(temple, 'Goblin Warrior', 'm-goblin-warrior', 'goblin', 3, 12, 9, 10);
  await addMonsters(temple, 'Ogre', 'm-ogre', 'ogre', 1, 14, 11, 68, 'large');
  for (const { id: tokenId, kind } of dm.view().open.tokens) if (kind === 'monster') await dm.must({ name: 'token.shown', tokenId, shown: true });
  const goblin = dm.tokenId('Goblin Warrior 2');
  for (const condition of ['poisoned', 'prone'] as const) await dm.must({ name: 'token.condition', tokenId: goblin, condition, on: true });
  await dm.saveNote({ kind: 'token', id: goblin }, 'Carries the key to the crypt.');
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Tom'), condition: 'frightened', on: true });
  const cave = await dm.starterMap('cave', false);
  await dm.areas('reveal', [0, 9, 14, 12]);
  await dm.areas('reveal', [1, 1, 20, 10]);
  await addMonsters(cave, 'Bandit', 'm-bandit', 'bandit', 4, 6, 8, 11, 'medium');
  await dm.must({ name: 'token.shown', tokenId: dm.tokenId('Bandit 1'), shown: true });
  // Tom is at the other end of the cave already, so the others come along beside him.
  await dm.must({ name: 'token.place', mapId: cave, near: { col: 17, row: 5 } });
  for (const name of ['Kira', 'Ash']) await dm.must({ name: 'token.takeOff', mapId: cave, tokenId: dm.tokenId(name) });
  const road = await dm.starterMap('forest-road', false);
  await dm.areas('reveal');
  await dm.must({ name: 'map.open', mapId: temple });
  await dm.must({ name: 'handout.text', text: 'Letter from Mira', body: 'Come to the old mill before moonrise.' });
  const { sounds } = await (await fetch(`${server.url}/api/sounds`, { headers: { cookie: dm.cookie } })).json() as { sounds: { id: string; group: string }[] };
  const [music, ambience] = ['music', 'ambience'].map((group) => sounds.filter((x) => x.group === group).map(({ id }) => id));
  const sound: SceneSound = { musicId: music?.[0] ?? null, ambienceIds: ambience?.slice(0, 2) ?? [], musicVolume: 60, ambienceVolume: 40 };
  const scene = (text: string, mapId: string, o: { handoutId?: string; sound?: SceneSound } = {}): Promise<string> =>
    dm.must({ name: 'scene.add', text, mapId, handoutId: o.handoutId ?? null, sound: o.sound ?? null });
  await scene('On the road', road, { sound: { ...sound, musicId: null } });
  await scene('The ruined temple', temple);
  await scene('Ambush in the cave', cave, { sound });
  await scene('The letter', road, { handoutId: (await dm.handouts())[0]?.id ?? '' });

  const table = await openTable(browser, server.url, undefined, HD);
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  problems.push(table.problems, phone.problems, laptop.problems);
  const calm = async (which: Dm): Promise<void> => {
    await which.message.waitFor({ state: 'hidden', timeout: 20_000 });
    await which.page.mouse.move(0, 0);
  };
  const find = (which: Dm): Locator => field(which.sheet, 'Find by name');
  const heading = (inside: Locator, name: string): Promise<void> => inside.getByRole('heading', { name, exact: true }).first().waitFor();
  const openRules = (which: Dm): Promise<void> => button(which.page.locator('header'), 'Rules').click();

  // ---- Rules
  await openRules(phone);
  await find(phone).fill('gob');
  await shot(phone.page, '01-phone-rules-search');
  await press(phone.sheet, /^Goblin Warrior, monster/);
  await heading(phone.sheet, 'Goblin Warrior');
  await seen(phone.sheet, 'Goes on "Ruined temple".');
  await shot(phone.page, '02-phone-goblin-warrior');
  await openRules(laptop);
  await find(laptop).fill('dragon');
  await shot(laptop.page, '03-laptop-rules-search');
  await find(laptop).fill('adult red');
  await press(laptop.sheet, /^Adult Red Dragon, monster/);
  await heading(laptop.sheet, 'Legendary Actions');
  await shot(laptop.page, '04-laptop-legendary-monster');
  await laptop.sheet.getByRole('heading', { name: 'Legendary Actions' }).scrollIntoViewIfNeeded();
  await shot(laptop.page, '05-laptop-legendary-actions');
  await press(laptop.sheet, 'Close');
  await pace();
  const look = async (typed: string, row: RegExp, name: string): Promise<void> => {
    await press(phone.sheet, 'Rules');
    await find(phone).fill(typed);
    await press(phone.sheet, row);
    await heading(phone.sheet, name);
    await pace();
  };
  await look('fireb', /^Fireball, spell/, 'Fireball');
  await shot(phone.page, '06-phone-spell');
  await look('prone', /^Prone, condition/, 'Prone');
  await shot(phone.page, '07-phone-condition');
  await press(phone.sheet, 'Rules');
  await pace();
  await press(phone.sheet, 'About these rules');
  await heading(phone.sheet, 'About these rules');
  await shot(phone.page, '08-phone-about-rules');
  await press(phone.sheet, 'Close');

  // ---- In a fight
  await startFight(dm, { Kira: 19, 'Goblin Warrior 1': 16, Tom: 14, 'Goblin Warrior 2': 12, Ogre: 9, Ash: 7, 'Goblin Warrior 3': 4 });
  await dm.nextTurn();
  await dm.must({ name: 'hp.change', what: 'damage', amount: 4, targets: [{ id: goblin, half: false }] });
  await dm.must({ name: 'hp.change', what: 'damage', amount: 9, targets: [{ id: dm.tokenId('Kira'), half: false }] });
  await phone.tab('Initiative');
  await phone.fight.getByRole('button', { name: /Goblin Warrior 2/ }).first().click();
  await field(phone.sheet, 'Number').fill('5');
  await shot(phone.page, '09-phone-hit-points');
  await press(phone.sheet, 'Stat block: Goblin Warrior 2');
  await heading(phone.sheet, 'Goblin Warrior');
  await shot(phone.page, '10-phone-stat-block');
  await press(phone.sheet, 'Close');
  await laptop.tab('Initiative');
  await laptop.fight.getByRole('button', { name: /Ogre/ }).first().click();
  await press(laptop.sheet, 'Stat block: Ogre');
  await heading(laptop.sheet, 'Ogre');
  await shot(laptop.page, '11-laptop-stat-block');
  await press(laptop.sheet, 'Close');

  // ---- Adding
  await openRules(phone);
  await find(phone).fill('goblin w');
  await press(phone.sheet, /^Goblin Warrior, monster/);
  await pace();
  await press(phone.sheet, 'Add to map');
  await seen(phone.tokens, 'From the 2024 rules: Goblin Warrior.');
  await shot(phone.page, '12-phone-add-monster');
  await press(phone.tokens, 'Cancel');
  await press(phone.sheet, 'Close');
  await phone.tab('Tokens');
  await press(phone.tokens, 'Add token');
  await shot(phone.page, '13-phone-add-player');
  const choosePdf = async (inside: Locator, which: Dm, name: string, changes: Record<string, string>): Promise<void> => {
    const chooser = which.page.waitForEvent('filechooser');
    await press(inside, name);
    await (await chooser).setFiles({ name: 'sheet.pdf', mimeType: 'application/pdf', buffer: sheetPdf(changes) });
  };
  await choosePdf(phone.tokens, phone, 'Choose a PDF', { Passive1: '--' });
  await seen(phone.tokens, 'Check this, then press Add.');
  await shot(phone.page, '14-phone-filled-form');
  await field(phone.tokens, 'Passive Perception').scrollIntoViewIfNeeded();
  await phone.page.locator('#tokens').evaluate((e) => e.scrollBy(0, 500));
  await shot(phone.page, '15-phone-filled-form-below');
  const choosePhoto = async (inside: Locator, which: Dm): Promise<void> => {
    const chooser = which.page.waitForEvent('filechooser');
    await press(inside, 'Choose a portrait');
    await (await chooser).setFiles({ name: 'face.jpg', mimeType: 'image/jpeg', buffer: await face(browser, BARD) });
    await until(() => button(which.sheet, 'Use this').isEnabled(), 'the picture');
  };
  await press(phone.tokens, 'Change picture');
  await choosePhoto(phone.tokens, phone);
  await press(phone.sheet, 'Zoom in');
  await shot(phone.page, '16-phone-place-portrait');
  await press(phone.sheet, 'Use this');
  await seen(phone.tokens, 'Your portrait');
  await shot(phone.page, '17-phone-portrait-chosen');
  await press(phone.tokens, 'Add');
  await dm.waitFor((v) => v.open.tokens.some((x) => x.name === 'Mirabel'), 'Mirabel');
  await dm.moveToken(dm.tokenId('Mirabel'), { col: 10, row: 15 });

  // ---- The character screen
  const openPlayer = async (which: Dm, name: string): Promise<void> => {
    await which.tab('Tokens');
    await press(which.tokens, new RegExp(`^${name},`));
  };
  await openPlayer(laptop, 'Kira');
  await calm(laptop);
  await shot(laptop.page, '18-laptop-player-details');
  await openPlayer(phone, 'Kira');
  await press(phone.tokens, /^Hit points/);
  await press(phone.sheet, 'Character: Kira');
  await seen(phone.sheet, 'Ranger 5');
  await shot(phone.page, '19-phone-character');
  await choosePdf(phone.sheet, phone, 'Update from a PDF', { CharacterName: 'Kira', 'CLASS  LEVEL': 'Ranger 6', MaxHP: '45', AC: '17', DEXmod: '18', 'DEXmod ': '18', DEX: '+4', Init: '+4' });
  await seen(phone.sheet, 'Check this, then press Update.');
  await shot(phone.page, '20-phone-update');
  await press(phone.sheet, 'Close');

  // ---- Scenes
  const openScenes = async (which: Dm): Promise<void> => {
    await which.tab('Maps');
    await which.maps.getByRole('radio', { name: 'Scenes' }).check();
    await heading(which.maps, 'Scenes');
  };
  await openScenes(phone);
  await shot(phone.page, '21-phone-scenes');
  await press(phone.maps, 'More: Ambush in the cave');
  await press(phone.maps, 'Edit: Ambush in the cave');
  await phone.maps.getByRole('combobox', { name: 'Music' }).waitFor();
  await shot(phone.page, '22-phone-scene-form');
  await openScenes(laptop);
  await press(laptop.maps, 'More: Ambush in the cave');
  await press(laptop.maps, 'Edit: Ambush in the cave');
  await shot(laptop.page, '23-laptop-scene-form');
  await press(laptop.maps, 'Cancel');
  await press(laptop.maps, 'Start: Ambush in the cave');
  await laptop.dialog.waitFor();
  await shot(laptop.page, '24-laptop-fight-question');
  await press(laptop.dialog, 'Start');
  await laptop.message.getByText(/^"Ambush in the cave" started\./).waitFor();
  await shot(laptop.page, '25-laptop-scene-started');
  await until(() => table.page.locator('.token').count().then((n) => n >= 5), 'the players at the table');
  await shot(table.page, '26-table-scene');
  await press(phone.maps, 'Cancel');
  await phone.page.waitForTimeout(700);
  await press(phone.maps, 'Start: On the road');
  await phone.message.getByText(/^"On the road" started\./).waitFor();
  await shot(phone.page, '27-phone-scene-started');
  await phone.page.setViewportSize({ width: 844, height: 390 });
  await calm(phone);
  await shot(phone.page, '32-phone-on-its-side');
  await phone.page.setViewportSize(PHONE.viewport);

  // ---- A phone of a player
  const player = await openPage(browser, `${server.url}/play#${PHONE_KEY}`, PHONE);
  problems.push(player.problems);
  await player.page.getByRole('button', { name: 'Play Kira', exact: true }).waitFor();
  await shot(player.page, '28-player-pick');
  await player.page.getByRole('button', { name: 'Play Kira', exact: true }).click();
  const { phones: { waiting: [request] } } = await dm.waitFor((v) => v.phones.waiting.length === 1, 'the request');
  await dm.must({ name: 'phone.approve', requestId: request?.id ?? '', replaces: null });
  await drawn(player.page);
  await shot(player.page, '29-player-map');

  // ---- The campaign file
  await phone.tab('Setup');
  await phone.setup.getByRole('heading', { name: 'Campaign file' }).scrollIntoViewIfNeeded();
  await phone.setup.getByText(/^About \d+ MB, with/).waitFor();
  await phone.setup.locator('#campaign-file').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await calm(phone);
  await shot(phone.page, '30-phone-campaign-file');
  await laptop.tab('Setup');
  await laptop.setup.locator('#campaign-file').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const download = laptop.page.waitForEvent('download');
  await press(laptop.setup, 'Export campaign');
  const path = join(files, 'x.dmtoolkit');
  await (await download).saveAs(path);
  const chooser = laptop.page.waitForEvent('filechooser');
  await press(laptop.setup, 'Import campaign');
  await (await chooser).setFiles(path);
  await laptop.dialog.getByText(/^Replace your campaign with this file/).waitFor();
  await calm(laptop);
  await shot(laptop.page, '31-laptop-import-question');
  await press(laptop.dialog, 'Keep current');

  // ---- What stays in the list after a start with a warning, and the scene form with large text on a narrow phone
  await dm.must({ name: 'scene.add', text: 'The dark crypt', mapId: await dm.starterMap('temple', false), handoutId: null, sound });
  await dm.must({ name: 'table.lock', locked: false });
  await openScenes(laptop);
  await press(laptop.maps, 'Start: The dark crypt');
  await laptop.message.getByText(/^"The dark crypt" started\./).waitFor();
  await calm(laptop);
  await laptop.maps.evaluate((e) => e.scrollTo(0, 0));
  await shot(laptop.page, '33-laptop-scene-warnings');
  const narrow = await openDm(browser, server.url, { ...PHONE, viewport: { width: 320, height: 640 } });
  const cdp = await narrow.page.context().newCDPSession(narrow.page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  problems.push(narrow.problems);
  await openScenes(narrow);
  await narrow.maps.evaluate((e) => e.scrollTo(0, 0));
  await shot(narrow.page, '34-large-text-scenes');
  await press(narrow.maps, 'Add scene');
  await narrow.maps.getByRole('radio', { name: 'Change it' }).check();
  await narrow.maps.getByRole('combobox', { name: 'Ambience' }).scrollIntoViewIfNeeded();
  await shot(narrow.page, '35-large-text-scene-form');
  await press(narrow.maps, 'Cancel');
  await narrow.tab('Tokens');
  await press(narrow.tokens, /^Tom,/);
  await press(narrow.tokens, /^Hit points/);
  await shot(narrow.page, '36-large-text-hit-points');

  assert.deepEqual(problems.flat(), []);
});
