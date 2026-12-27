/**
 * Pictures of the real app for looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Locator, Page } from 'playwright';
import type { Point } from '../../src/shared/protocol.ts';
import { openDm, openPage, pictureReady, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import { routeYouTube } from './sound-rig.ts';

const dir = process.env['SHOTS'];
const LAPTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const TABLE = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 };
/** The cave of the starter maps, in squares. */
const COLS = 30;
const ROWS = 22;

/** Screen point at the middle of a square of the open map, counted from 0. */
async function square(page: Page, col: number, row: number): Promise<Point> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const box = await page.locator('#map-image').boundingBox();
  assert.ok(box);
  return { x: box.x + ((col + 0.5) / COLS) * box.width, y: box.y + ((row + 0.5) / ROWS) * box.height };
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

const press = (inside: Locator | Page, name: string | RegExp): Promise<void> =>
  inside.getByRole('button', { name, exact: true }).click();
const tab = (page: Page, name: string): Promise<void> => press(page.locator('#tabs'), name);
const tool = (page: Page, name: string): Promise<void> => press(page.getByRole('group', { name: 'Tools' }), name);
const mapReady = (page: Page): Promise<void> => page.locator('#viewport[data-picture="ready"]').waitFor();

/** Uploads a picture in the Maps tab, which leads on to the grid steps. */
async function upload(page: Page, name: string, buffer: Buffer): Promise<void> {
  await tab(page, 'Maps');
  await press(page.locator('#maps'), 'Add map');
  const chooser = page.waitForEvent('filechooser');
  await press(page.locator('#maps'), 'Upload a picture');
  await (await chooser).setFiles({ name, mimeType: 'image/png', buffer });
  await press(page.locator('#maps'), 'Upload');
  await page.locator('#grid-steps').waitFor();
  await page.locator('#grid-steps').getByText('Loading map…').waitFor({ state: 'hidden' });
  await mapReady(page);
}

async function moveMark(page: Page, name: string, by: number): Promise<void> {
  const mark = page.locator('#overlay').getByRole('button', { name });
  for (const key of ['ArrowRight', 'ArrowDown']) {
    for (let i = 0; i < Math.floor(by / 10); i += 1) await mark.press(`Shift+${key}`);
    for (let i = 0; i < by % 10; i += 1) await mark.press(key);
  }
}

test('screenshots', { skip: dir ? false : 'set SHOTS to a directory' }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const temple = await readFile(new URL('../../assets/maps/temple.png', import.meta.url));
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const shot = async (page: Page, name: string): Promise<void> => {
    await page.waitForTimeout(400); // moves and transitions
    await page.screenshot({ path: join(dir ?? '', `${name}.png`) });
  };

  // The scene.
  const dm = await startDmClient(t, server.url);
  const { page: tv } = await openPage(browser, `${server.url}/table`, TABLE);
  await dm.starterMap('forest-road', false);
  await dm.starterMap('cave');
  const { grid } = dm.play();
  await dm.must({ name: 'map.grid', mapId: dm.view().open.id, grid, drawLines: true });
  await dm.areas('reveal', [0, 9, 14, 12]);
  await dm.areas('reveal', [1, 1, 27, 10]);
  await dm.addToken({ text: 'Kira', art: 'ranger', at: { col: 8, row: 13 } });
  await dm.addToken({ text: 'Tom', art: 'paladin', at: { col: 4, row: 12 }, conditions: ['poisoned'] });
  await dm.addToken({ text: 'Ash', art: 'wizard', at: { col: 6, row: 11 } });
  await dm.addToken({ text: 'Goblin', art: 'goblin', kind: 'monster', at: { col: 10, row: 17 }, count: 3 });
  await dm.moveToken(dm.tokenId('Goblin 1'), { col: 10, row: 15 });
  await dm.moveToken(dm.tokenId('Goblin 2'), { col: 8, row: 16 });
  await dm.must({ name: 'token.condition', tokenId: dm.tokenId('Goblin 2'), condition: 'prone', on: true });
  await dm.moveToken(dm.tokenId('Goblin 3'), { col: 24, row: 17 });
  await dm.must({ name: 'token.shown', tokenId: dm.tokenId('Goblin 3'), shown: false });
  await dm.addToken({ text: 'Ogre', label: '', art: 'ogre', kind: 'monster', size: 'large', at: { col: 7, row: 6 } });
  await dm.moveToken(dm.tokenId('Ogre'), { col: 7, row: 6 });
  await dm.must({ name: 'backup.make' });
  await pictureReady(tv);
  await tv.getByRole('button', { name: 'Start session' }).waitFor({ state: 'hidden' });
  await until(async () => (await tv.locator('.token').count()) === 6, 'the tokens at the table');

  const { page: laptop, problems } = await openDm(browser, server.url, LAPTOP);
  await press(laptop, /^Kira, player/);
  await shot(laptop, '01-laptop-move');
  await tool(laptop, 'Areas');
  await drag(laptop, await square(laptop, 19, 12), await square(laptop, 28, 20));
  await shot(laptop, '02-laptop-areas');
  await tool(laptop, 'Measure');
  await laptop.getByLabel('Show at the table').check();
  await drag(laptop, await square(laptop, 6, 11), await square(laptop, 7, 7));
  await shot(laptop, '03-laptop-measure');
  await tv.locator('#measure').waitFor();
  await shot(tv, '16-table-play');
  await tool(laptop, 'Table');
  await press(laptop, 'Larger squares');
  await laptop.locator('#scale-text').getByText('1 square = 1 1/2 inches').waitFor();
  await shot(laptop, '04-laptop-table-tool');
  await press(laptop, '1 inch squares');
  await tool(laptop, 'Move');
  await shot(laptop, '05-laptop-tokens');
  await press(laptop.locator('#tokens'), /^Goblin 2/);
  await shot(laptop, '06-laptop-token-edit');
  await tab(laptop, 'Setup');
  await shot(laptop, '09-laptop-setup');

  const kira = await tv.locator('.token[data-label="Kira"]').boundingBox();
  assert.ok(kira);
  await tv.mouse.click(kira.x + kira.width / 2, kira.y + kira.height / 2);
  await tv.mouse.move(kira.x + kira.width / 2 + 120, kira.y + kira.height / 2 + 160, { steps: 4 }); // 40 px a square
  await shot(tv, '17-table-held-token');
  await tv.keyboard.press('Escape');

  const { page: phone, problems: phoneProblems } = await openDm(browser, server.url, PHONE);
  await press(phone, 'Zoom in');
  await press(phone, 'Zoom in');
  await press(phone, 'Zoom in');
  for (let i = 0; i < 3; i += 1) await press(phone.locator('#move-pad'), 'Left');
  await press(phone.locator('#move-pad'), 'Down');
  await press(phone.locator('#token-layer'), /^Goblin 1/);
  await shot(phone, '10-phone-map');
  await tab(phone, 'Tokens');
  await shot(phone, '12-phone-tokens');
  await tab(phone, 'Map');
  await tool(phone, 'Table');
  await press(phone, 'Whole map');
  await shot(phone, '15-phone-table-tool');
  await tool(phone, 'Areas');
  const [from, to] = [await square(phone, 19, 12), await square(phone, 28, 20)];
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (from.x + to.x) / 2, y: to.y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await shot(phone, '11-phone-areas');

  await upload(phone, 'Old temple.png', temple);
  await press(phone.locator('#grid-steps'), 'Yes, match them');
  await phone.waitForTimeout(200); // the view is set after the layout
  await moveMark(phone, 'Bottom right mark', 118);
  await moveMark(phone, 'Top left mark', 67);
  await drag(phone, { x: 60, y: 480 }, { x: 25, y: 440 });
  await shot(phone, '14-phone-grid-match');
  await press(phone.locator('#grid-steps'), 'Cancel');
  await press(phone.locator('#maps'), 'Open: Forest road');
  await phone.getByText(/^You are looking at "Forest road"/).waitFor();
  await mapReady(phone);
  await tab(phone, 'Maps');
  await shot(phone, '13-phone-maps');

  await tab(laptop, 'Maps');
  await press(laptop.locator('#maps'), 'More: Old temple');
  await press(laptop.locator('#maps'), 'Grid: Old temple');
  await press(laptop.locator('#grid-steps'), 'No, or I know how many');
  await laptop.getByRole('textbox', { name: 'Squares across', exact: true }).fill('24');
  await press(laptop.locator('#grid-steps'), 'Next');
  await laptop.locator('#grid-steps').getByText('24 x 18 squares', { exact: true }).waitFor();
  await shot(laptop, '08-laptop-grid-check');
  await press(laptop.locator('#grid-steps'), 'Save');
  await laptop.locator('#maps').getByText('Grid saved.').waitFor();
  await press(laptop.locator('#maps'), 'More: Old temple');
  await press(laptop.locator('#maps'), 'Open: Cave');
  await until(async () => laptop.locator('#notice-other').isHidden(), 'the map at the table');
  await mapReady(laptop);
  await laptop.locator('#maps').evaluate((panel) => panel.scrollTo(0, 0));
  await shot(laptop, '07-laptop-maps');
  assert.deepEqual([...problems, ...phoneProblems], []);
});

test('sound screenshots', { skip: dir ? false : 'set SHOTS to a directory' }, async (t) => {
  await mkdir(dir ?? '', { recursive: true });
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const shot = async (page: Page, name: string): Promise<void> => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(dir ?? '', `${name}.png`) });
  };
  const { page: tv } = await openPage(browser, `${server.url}/table`, TABLE);
  await pictureReady(tv);
  // YouTube itself stays out of the pictures: a stand-in answers for it.
  await routeYouTube(tv, 'plays');
  const { page: laptop, problems } = await openDm(browser, server.url, LAPTOP);
  const { page: phone, problems: phoneProblems } = await openDm(browser, server.url, PHONE);
  await routeYouTube(laptop, 'plays');
  const group = (page: Page, name: string): Promise<void> =>
    page.locator('#sound').getByRole('radio', { name, exact: true }).filter({ visible: true }).first().click();
  const scrollTo = (page: Page, what: Locator): Promise<void> =>
    what.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  for (const page of [laptop, phone]) await tab(page, 'Sound');
  const sound = phone.locator('#sound');

  await group(phone, 'Music');
  await press(sound, /^Play Tavern evening/);
  await group(phone, 'Ambience');
  await press(sound, /^Play Rain/);
  await press(sound, /^Play Campfire/);
  await phone.waitForTimeout(3500);
  await sound.evaluate((el) => el.scrollTo(0, 0));
  await press(sound, 'Thunder, effect');
  await shot(phone, '01-phone-sound');
  await shot(laptop, '02-laptop-sound');
  await scrollTo(phone, sound.getByRole('heading', { name: 'Library' }));
  await shot(phone, '03-phone-library');
  await group(laptop, 'Effects');
  await scrollTo(laptop, laptop.locator('#sound').getByRole('heading', { name: 'Library' }));
  await shot(laptop, '04-laptop-library');
  await press(sound, 'Edit Rain');
  await shot(phone, '05-phone-edit');
  await press(sound, 'Sound');
  await press(sound, 'Add sound');
  await shot(phone, '06-phone-add');
  await press(sound, 'Sound');
  await sound.locator('.snd-plays-on').click();
  await shot(phone, '07-phone-plays-on');
  await press(sound, 'Sound');
  await sound.evaluate((el) => el.scrollTo(0, 0));
  await press(sound, 'Stop all');
  await shot(phone, '08-phone-stopped');

  await group(phone, 'Music');
  await press(sound, 'Add sound');
  await sound.getByLabel('YouTube link').fill('https://youtu.be/M7lc1UVf-VE');
  const form = sound.locator('form').filter({ has: phone.getByLabel('YouTube link') });
  await form.getByLabel('Name').fill('Storm at sea');
  await scrollTo(phone, sound.getByRole('heading', { name: 'YouTube link' }));
  await shot(phone, '10-phone-add-youtube');
  await press(form, 'Add');
  const note = sound.locator(':scope > .pn-note');
  await note.waitFor();
  await note.waitFor({ state: 'hidden' }); // it would cover the pictures
  await press(sound, 'Edit Storm at sea');
  await shot(phone, '11-phone-edit-video');
  await press(sound, 'Sound');
  await group(laptop, 'Music');
  await press(laptop.locator('#sound'), /^Play Storm at sea/);
  await sound.locator('.snd-playing').getByLabel('Show on the table').waitFor();
  await laptop.locator('#youtube iframe').waitFor();
  await until(async () => sound.getByText('Starting YouTube…').isHidden(), 'the video');
  await sound.evaluate((el) => el.scrollTo(0, 0));
  await laptop.locator('#sound').evaluate((el) => el.scrollTo(0, 0));
  await shot(phone, '12-phone-playing-video');
  await shot(laptop, '13-laptop-video');
  await sound.locator('.snd-plays-on').click();
  await shot(phone, '14-phone-plays-on-youtube');
  await press(sound, 'Sound');
  await sound.locator('.snd-playing').getByLabel('Show on the table').click();
  await tv.locator('#youtube iframe').waitFor();
  await sound.getByText('Video: bottom right').waitFor();
  await shot(tv, '15-table-video');
  await sound.evaluate((el) => el.scrollTo(0, 0));
  await shot(phone, '16-phone-playing-on-table');
  await press(sound, 'Stop all');
  await tv.close();
  await phone.getByText('The table computer is not connected. Nothing can be heard.').waitFor();
  await shot(phone, '09-phone-warning');
  assert.deepEqual([...problems, ...phoneProblems], []);
});
