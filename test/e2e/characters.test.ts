/** Characters on the real server: from a PDF or typed, with a portrait, and updated. A DM on a phone or a laptop, a table and a phone. */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Locator, Page } from 'playwright';
import type { DmToken } from '../../src/shared/protocol.ts';
import { paint } from '../server/pictures-helpers.ts';
import { pdf, sheetPdf, widget } from '../server/sheet-pdf.ts';
import {
  button, field, hp, isFocused, isOff, LAPTOP, NARROW, openDm, PHONE, press, room, seen, token,
} from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { openPage, PHONE_KEY, sleep, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

/** Before the app starts, which lets sharp read JPEG only. Red above, blue below. */
const PHOTO = await paint(400, 800, (_x, y) => (y < 400 ? [220, 30, 30] : [30, 30, 220])).jpeg().toBuffer();
const MB = 1024 * 1024;

const choosePdf = (inside: Locator, buffer: Buffer): Promise<void> =>
  inside.locator('input[type=file][accept*=pdf]').setInputFiles({ name: 'sheet.pdf', mimeType: 'application/pdf', buffer });
const choosePhoto = (inside: Locator, buffer = PHOTO): Promise<void> =>
  inside.locator('input[type=file][accept*=png]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
const value = (inside: Locator, name: string): Promise<string> => field(inside, name).inputValue();

async function openAdd(dm: Dm): Promise<void> {
  await dm.tab('Tokens');
  await press(dm.tokens, 'Add token');
  await dm.tokens.getByRole('radio', { name: 'Player', exact: true }).check();
}
async function openToken(dm: Dm, name: string): Promise<void> {
  await dm.tab('Tokens');
  await press(dm.tokens, new RegExp(`^${name},`));
}
/** What the page asked for when it sent a portrait. */
function watchPlaces(page: Page): { x: number; y: number; side: number }[] {
  const places: { x: number; y: number; side: number }[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/api/portraits') places.push({ x: Number(searchParams.get('x')), y: Number(searchParams.get('y')), side: Number(searchParams.get('side')) });
  });
  return places;
}
/** The colour in the middle of a picture, once it is there. */
async function colourOf(image: Locator): Promise<string> {
  let colour = '';
  await until(async () => {
    if (await image.count() === 0) return false;
    colour = await image.evaluate(async (element) => {
      // On a map it is a picture inside an SVG.
      const img = new Image();
      img.src = element.getAttribute('src') ?? element.getAttribute('href') ?? '';
      if (!await img.decode().then(() => true, () => false)) return '';
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context?.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
      const [red = 0, , blue = 0] = context?.getImageData(0, 0, 1, 1).data ?? [];
      return `${img.naturalWidth} ${red > blue ? 'red' : 'blue'}`;
    });
    return colour !== '';
  }, 'a picture');
  return colour;
}
const near = (actual: number | undefined, wanted: number, what: string): void =>
  assert.ok(actual !== undefined && Math.abs(actual - wanted) < 0.03, `${what}: ${actual}, not ${wanted}`);

test('a character from a PDF with a portrait, seen at the table and on a phone, then updated', { timeout: 120_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  await client.areas('reveal');
  const dm = await openDm(browser, server.url, PHONE);
  const { tokens, sheet } = dm;
  const places = watchPlaces(dm.page);

  // ---- The PDF fills the form
  await openAdd(dm);
  await choosePdf(tokens, sheetPdf({ AC: undefined }));
  await seen(tokens, 'Check this, then press Add.');
  assert.ok(await isFocused(tokens.getByText('Check this, then press Add.')));
  assert.equal(await value(tokens, 'Name'), 'Mirabel');
  await seen(tokens, 'Shortened from "Mirabel Thornwick Ashgrove". Players see this name.');
  await seen(tokens, 'Picture: Bard');
  assert.equal(await tokens.getByRole('radio', { name: 'Bard', exact: true }).count(), 0, 'the set stays closed');
  for (const [name, wanted] of [
    ['Maximum hit points', '38'], ['Armor class', ''], ['Speed', '30 ft.'], ['Initiative', '+3'], ['Passive Perception', '13'],
    ['Class and level', 'Bard 3, Fighter 2'], ['Strength', '8'], ['Charisma', '18'],
  ] as const) assert.equal(await value(tokens, name), wanted, name);
  assert.equal(await tokens.getByText('Not found in the PDF. Type it or leave it empty.').filter({ visible: true }).count(), 1);
  assert.ok(await dm.page.evaluate(() => document.documentElement.scrollTop) <= 1, 'the page itself stays');

  // ---- A portrait, placed with the keys
  await press(tokens, 'Change picture');
  const bard = tokens.getByRole('radio', { name: 'Bard', exact: true });
  assert.deepEqual([await bard.isChecked(), await isFocused(bard)], [true, true]);
  await choosePhoto(tokens);
  const box = sheet.getByRole('application', { name: 'Portrait, drag or use the arrows' });
  await until(async () => !(await isOff(button(sheet, 'Use this'))), 'the picture');
  assert.ok(await isOff(button(sheet, 'Zoom out')));
  await box.focus();
  for (let i = 0; i < 3; i += 1) await dm.page.keyboard.press('+');
  for (let i = 0; i < 60; i += 1) await dm.page.keyboard.press('ArrowUp');
  await dm.page.keyboard.press('ArrowRight');
  await press(sheet, 'Use this');
  await seen(tokens, 'Your portrait');
  near(places[0]?.side, 1 / 1.25 ** 3, 'side');
  near(places[0]?.y, 1 - 400 / 1.25 ** 3 / 800, 'the lower end');
  assert.ok((places[0]?.x ?? 1) < (1 - 1 / 1.25 ** 3) / 2, 'the picture went right, so its left part shows');
  assert.equal(await colourOf(tokens.locator('.ch-chosen img')), '144 blue');
  assert.equal(await tokens.getByRole('radio', { name: 'Bard', exact: true }).isChecked(), false);

  await field(tokens, 'Armor class').fill('99');
  await press(tokens, 'Add');
  await seen(tokens, 'Enter a whole number from 1 to 50.');
  assert.ok(await isFocused(field(tokens, 'Armor class')));
  await field(tokens, 'Armor class').fill('14');
  await press(tokens, 'Add');
  await until(() => dm.view().open.tokens.length === 1, 'the token');
  assert.equal(hp(dm, 'Mirabel'), '38/38/0');
  const [character] = dm.view().characters;
  assert.deepEqual([character?.fullName, character?.ac, character?.modifier, character?.abilities.dex], ['Mirabel Thornwick Ashgrove', 14, 3, 16]);

  // ---- At the table and on a phone
  const atTable = table.page.locator('.token[data-label="Mirabel"] image').first();
  assert.equal(await colourOf(atTable), '384 blue');
  const phone = await openPage(browser, `${server.url}/play#${PHONE_KEY}`, { ...PHONE, newTable: true });
  const row = phone.page.getByRole('button', { name: /Mirabel/ });
  assert.equal(await colourOf(row.locator('img')), '384 blue');
  await row.click();
  await client.waitFor((view) => view.phones.waiting.length === 1, 'the request');
  await client.must({ name: 'phone.approve', requestId: client.view().phones.waiting[0]?.id ?? '', replaces: null });
  assert.equal(await colourOf(phone.page.locator('.token[data-label="Mirabel"] image').first()), '384 blue');
  const sent = table.got.join('\n');
  for (const secret of ['Thornwick', 'Bard', 'passive', 'abilities', 'pictures/']) assert.ok(!sent.includes(secret), secret);

  // ---- Another portrait, dragged. The old one stays until Use this
  await openToken(dm, 'Mirabel');
  await press(tokens, 'Change picture');
  // Cancel and Close lead back to the choice, with what was picked there, and Close there to the token.
  await sheet.getByRole('radio', { name: 'Rogue', exact: true }).check();
  for (const how of ['Cancel', 'Close']) {
    await choosePhoto(sheet);
    await until(async () => !(await isOff(button(sheet, 'Use this'))), 'the picture');
    await sleep(550);
    await press(sheet, how);
    await sheet.getByRole('heading', { name: 'Picture: Mirabel' }).waitFor();
    assert.ok(await sheet.getByRole('radio', { name: 'Rogue', exact: true }).isChecked(), how);
    assert.ok(await isFocused(button(sheet, 'Choose a portrait')), how);
  }
  await sleep(550);
  await press(sheet, 'Close');
  await sheet.waitFor({ state: 'hidden' });
  assert.ok(await isFocused(button(tokens, 'Change picture')));
  // Another screen instead of it is not a way back.
  await press(tokens, 'Change picture');
  await choosePhoto(sheet);
  await box.waitFor();
  await dm.page.evaluate(() => document.querySelector<HTMLElement>('#tab-tokens')?.click());
  await sheet.waitFor({ state: 'hidden' });
  await press(tokens, 'Change picture');
  await choosePhoto(sheet);
  await until(async () => !(await isOff(button(sheet, 'Use this'))), 'the picture');
  const at = await box.boundingBox();
  assert.ok(at);
  await dm.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await dm.page.mouse.down();
  await dm.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + 100, { steps: 5 });
  await dm.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + 300, { steps: 5 });
  await dm.page.mouse.up();
  assert.equal(await colourOf(atTable), '384 blue');
  await press(sheet, 'Use this');
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(places[1], { x: 0, y: 0, side: 1 }, 'the top of the picture is the end');
  await until(async () => await colourOf(atTable) === '384 red', 'the new portrait at the table');
  await seen(dm.page.locator('body'), 'Mirabel has a new picture.');

  // ---- Damage, then an update with one change left out
  const { id } = token(dm, 'Mirabel');
  await client.must({ name: 'hp.change', what: 'damage', amount: 6, targets: [{ id, half: false }] });
  await press(tokens, /^Character/);
  await seen(sheet, 'Bard 3, Fighter 2');
  await seen(sheet, 'Only you see these details.');
  await choosePdf(sheet, sheetPdf({ CharacterName: 'Bryn Ashdown', MaxHP: '46', AC: '18', 'CLASS  LEVEL': 'Bard 4 / Fighter 2' }));
  await seen(sheet, 'Check this, then press Update.');
  const stranger = 'This PDF is for "Bryn Ashdown". You are updating Mirabel.';
  await seen(sheet, stranger);
  assert.equal(await button(sheet, 'Update').evaluate((e) => document.getElementById(e.getAttribute('aria-describedby') ?? '')?.textContent), stranger);
  const lines = sheet.getByRole('checkbox');
  assert.deepEqual(await sheet.locator('.pn-check').allInnerTexts(),
    ['Class and level: Bard 3, Fighter 2, now Bard 4, Fighter 2', 'Hit points: 32 of 38, now 40 of 46', 'Armor class: 14, now 18']);
  for (const line of await lines.all()) assert.ok(await line.isChecked());
  await client.must({ name: 'hp.change', what: 'damage', amount: 5, targets: [{ id, half: false }] });
  await seen(sheet, 'Hit points: 27 of 38, now 35 of 46');
  await lines.nth(2).uncheck();
  await press(sheet, 'Update');
  await seen(sheet, 'Mirabel updated.');
  assert.equal(hp(dm, 'Mirabel'), '35/46/0');
  const updated = dm.view().characters[0];
  assert.deepEqual([updated?.classLevel, updated?.ac, updated?.fullName], ['Bard 4, Fighter 2', 14, 'Mirabel Thornwick Ashgrove']);
  assert.equal(await colourOf(atTable), '384 red', 'the picture never changes by an update');

  await choosePdf(sheet, sheetPdf({ MaxHP: '46', AC: '14', 'CLASS  LEVEL': 'Bard 4 / Fighter 2' }));
  await seen(sheet, 'Nothing to update. The app already has these details.');
  assert.equal(await sheet.locator('.pn-warning').isVisible(), false);
  await press(sheet, 'Back');
  await button(sheet, 'Update from a PDF').waitFor();
  assert.deepEqual([dm.problems, table.problems, phone.problems], [[], [], []]);
});

test('a character is typed by hand, on a laptop and on a narrow phone', { timeout: 120_000 }, async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  for (const [name, options] of [['Oda', LAPTOP], ['Pim', NARROW]] as const) {
    const dm = await openDm(browser, server.url, options);
    const { tokens, sheet } = dm;
    await openAdd(dm);
    await seen(tokens, 'Or type it yourself');
    await press(tokens, 'Add');
    assert.ok(await isFocused(field(tokens, 'Name')), 'only the name is required');
    await field(tokens, 'Name').fill(name);
    const more = button(tokens, 'More details');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    await more.click();
    await field(tokens, 'Initiative').fill('-1');
    await field(tokens, 'Wisdom').fill('31');
    await press(tokens, 'Add');
    await seen(tokens, 'Enter a whole number from 1 to 30.');
    await field(tokens, 'Wisdom').fill('9');
    await press(tokens, 'Add');
    const added = (): DmToken | undefined => dm.view().open.tokens.find((x) => x.name === name);
    await until(() => added() !== undefined, name);
    const saved = dm.view().characters.find((c) => c.tokenId === added()?.id);
    assert.deepEqual([saved?.modifier, saved?.abilities.wis, saved?.ac, saved?.fullName, added()?.hp], [-1, 9, null, null, null]);
    assert.equal(await dm.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    // A token from before, without details.
    const plain = `${name} 2`;
    await openAdd(dm);
    await field(tokens, 'Name').fill(plain);
    await press(tokens, 'Add');
    await until(() => dm.view().open.tokens.some((x) => x.name === plain), plain);
    await openToken(dm, plain);
    await button(tokens, /^Character.*No details/).click();
    await seen(sheet, 'No details yet.');
    await button(sheet, 'Choose a PDF').waitFor();
    await press(sheet, 'Type them');
    await field(sheet, 'Maximum hit points').fill('21');
    await field(sheet, 'Armor class').fill('12');
    await press(sheet, 'Save');
    await seen(sheet, 'Saved.');
    await until(() => hp(dm, plain) === '21/21/0', 'the hit points');

    // Another device changes the maximum after another one was typed here. An untouched field follows it instead.
    await press(sheet, 'Edit');
    const client = await startDmClient(t, server.url);
    await field(sheet, 'Maximum hit points').fill('30');
    await client.must({ name: 'hp.change', what: 'max', amount: 25, targets: [{ id: token(dm, plain).id, half: false }] });
    await press(sheet, 'Save');
    await seen(sheet, 'The maximum hit points were changed on another device. Look at them, then try again.');
    assert.equal(await value(sheet, 'Maximum hit points'), '25');
    await press(sheet, 'Close');
    assert.deepEqual(dm.problems, []);
    await dm.page.context().close();
  }
});

test('every error of a PDF or a portrait is told, and the form stays', { timeout: 120_000 }, async (t) => {
  const server = await startServer(t);
  const dm = await openDm(await startBrowser(t), server.url, PHONE);
  const { tokens, sheet, page } = dm;
  await openAdd(dm);
  await field(tokens, 'Name').fill('Kept');
  const good = sheetPdf();
  for (const [file, words] of [
    [Buffer.from('PK a zip file'), 'This file is not a PDF.'],
    [Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(41 * MB)]), 'This file is 42 MB. The limit is 20 MB.'],
    [good.subarray(0, 700), 'This PDF could not be opened. Export it again on D&D Beyond.'],
    [pdf([widget('Total', '(1)')]), 'This does not look like a D&D Beyond character. Use Export to PDF there, or type the details here.'],
  ] as const) {
    await choosePdf(tokens, file);
    await seen(tokens, words);
    assert.ok(await isFocused(button(tokens, 'Choose a PDF')), words);
    assert.equal(await value(tokens, 'Name'), 'Kept');
  }
  let answer = (): void => undefined;
  await page.route('**/api/characters/read', async (route) => {
    await new Promise<void>((resolve) => (answer = resolve));
    await route.abort();
  });
  await choosePdf(tokens, good);
  await seen(tokens, 'Reading the PDF…');
  assert.ok(await isOff(button(tokens, 'Choose a PDF')));
  answer();
  await seen(tokens, 'The PDF was not read. Try again.');
  await page.unroute('**/api/characters/read');
  // What is typed while a PDF is read stays, and so does the focus.
  await page.route('**/api/characters/read', async (route) => {
    await new Promise<void>((resolve) => (answer = resolve));
    await route.continue();
  });
  await choosePdf(tokens, good);
  await seen(tokens, 'Reading the PDF…');
  await press(tokens, 'More details');
  await field(tokens, 'Armor class').fill('17');
  await field(tokens, 'Name').fill('Kept!');
  answer();
  await seen(tokens, 'Check this, then press Add.');
  assert.deepEqual([await value(tokens, 'Name'), await value(tokens, 'Armor class'), await value(tokens, 'Maximum hit points')], ['Kept!', '17', '38']);
  assert.ok(await isFocused(field(tokens, 'Name')));
  await field(tokens, 'Name').fill('Kept');
  await page.unroute('**/api/characters/read');

  // ---- Portraits
  await press(tokens, 'Change picture');
  await choosePhoto(tokens, Buffer.from('GIF89a'));
  await seen(tokens, 'This file is not a PNG, JPEG or WebP picture.');
  await choosePhoto(tokens, PHOTO.subarray(0, 20));
  await seen(sheet, 'This picture could not be opened. Try saving it again as PNG or JPEG.');
  assert.ok(await isOff(button(sheet, 'Use this')));
  await press(sheet, 'Cancel');
  await sheet.waitFor({ state: 'hidden' });
  await page.route('**/api/portraits?*', (route) => route.abort());
  await choosePhoto(tokens);
  await until(async () => !(await isOff(button(sheet, 'Use this'))), 'the picture');
  await press(sheet, 'Use this');
  await until(async () => (await sheet.locator('.pn-error').allInnerTexts()).some((text) => text !== ''), 'an error');
  assert.ok(await isFocused(button(sheet, 'Use this')));
  await page.unroute('**/api/portraits?*');
  await press(sheet, 'Use this');
  await seen(tokens, 'Your portrait');
  await press(tokens, 'Add');
  await until(() => dm.view().open.tokens.length === 1, 'the token');

  // ---- The file is lost
  const { art } = token(dm, 'Kept');
  assert.match(art, /^pictures\//);
  await server.stop();
  await rm(join(server.dataDir, art, '..'), { recursive: true });
  await server.start();
  await until(() => token(dm, 'Kept').portrait === 'missing', 'the page to be back', 20_000);
  await openToken(dm, 'Kept');
  await seen(tokens, 'Portrait missing. Choose it again.');
  await press(tokens, 'Change picture');
  await sheet.getByRole('radio', { name: 'Rogue', exact: true }).check();
  await press(sheet, 'Use this');
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual([token(dm, 'Kept').art, token(dm, 'Kept').portrait], ['rogue', 'none']);
  assert.deepEqual(dm.problems, []);
});
