/** Notes and handouts on the real server, with a phone, a laptop and a table, and how fast a fight and a handout reach the table. */
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import type { DmClient } from './dm-client.ts';
import {
  button, field, LAPTOP, nextTurn, openDm, openRecordedTable, pace, PHONE, press, room, seen,
} from './info-rig.ts';
import type { Dm, Table } from './info-rig.ts';
import { fakeYouTube } from './helpers.ts';
import { joinAsDm, openPage, sleep, startBrowser, startDmClient, startProxy, startServer, until } from './real-helpers.ts';

// The app asks YouTube whether a video may be embedded. No test needs the internet.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  (String(input).startsWith('https://www.youtube.com/oembed') ? Promise.resolve(Response.json({ title: 'Video' })) : realFetch(input, init));

/** The app, which runs in this process, lets sharp read JPEG only. The tests read their own screenshots and drawings. */
const allowPictures = (): void => sharp.unblock({ operation: ['VipsForeignLoadPngBuffer', 'VipsForeignLoadSvgBuffer'] });

const text = (dm: Dm): Locator => dm.sheet.getByRole('textbox');
async function openNote(dm: Dm, name: string): Promise<void> {
  await dm.tab('Tokens');
  const row = button(dm.tokens, new RegExp(`^${name},`));
  if (await row.count()) await row.click();
  await press(dm.tokens, /^Note/);
  await dm.sheet.getByRole('heading', { name: `Note: ${name}` }).waitFor();
  await until(() => text(dm).isEditable(), 'the note to be loaded');
}
async function readBack(client: DmClient, url: string, id: string): Promise<string> {
  const answer = await realFetch(`${url}/api/notes/token/${id}`, { headers: { cookie: client.cookie } });
  return (await answer.json() as { text: string }).text;
}

// ---- Notes

test('a note on two devices: it follows, asks when both changed, and nothing typed is lost', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  for (const dm of [phone, laptop]) await openNote(dm, 'Kira');
  await text(phone).fill('Has the key 🔑');
  await seen(phone.sheet, 'Saved.');
  await until(async () => await text(laptop).inputValue() === 'Has the key 🔑', 'the note on the laptop');

  await Promise.all([text(phone).fill('From the phone'), text(laptop).fill('From the laptop')]);
  const asks = (dm: Dm): Promise<boolean> => button(dm.sheet, 'Keep mine').isVisible();
  await until(async () => (await asks(phone)) || (await asks(laptop)), 'the question');
  const [loser, winner] = await asks(phone) ? [phone, laptop] : [laptop, phone];
  const mine = await text(loser).inputValue();
  assert.equal(mine, loser === phone ? 'From the phone' : 'From the laptop');
  await press(loser.sheet, 'Keep mine');
  await until(async () => await text(winner).inputValue() === mine, 'the kept one everywhere');
  assert.equal(await readBack(client, server.url, kira), mine);
  assert.equal(await asks(winner), false);

  // Deleted elsewhere while it is typed: the text stays to be copied.
  await text(phone).fill('Typed as it went');
  await client.must({ name: 'token.delete', tokenId: kira });
  await phone.sheet.getByText(/Its note is deleted too\. Copy the text if you still need it\./).waitFor();
  assert.equal(await text(phone).inputValue(), 'Typed as it went');
  assert.deepEqual([...phone.problems, ...laptop.problems], []);
});

test('a note typed while the network is away and while the server restarts is saved afterwards', { timeout: 90_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const proxy = await startProxy(t, server.port);
  const phone = await openDm(browser, proxy.url, PHONE);
  await openNote(phone, 'Kira');
  await text(phone).fill('Before');
  await seen(phone.sheet, 'Saved.');
  proxy.block();
  await text(phone).fill('Typed without a network');
  // A request that hangs is given up after 10 s.
  await phone.sheet.getByText('Not saved yet. Trying again.').filter({ visible: true }).first().waitFor({ timeout: 15_000 });
  await text(phone).press('End');
  await text(phone).pressSequentially(', and more');
  await press(phone.sheet, 'Close');
  proxy.unblock('resend');
  await until(async () => await readBack(client, server.url, kira) === 'Typed without a network, and more', 'the save', 30_000);

  await openNote(phone, 'Kira');
  await server.stop();
  await text(phone).fill('Typed during the restart');
  await seen(phone.sheet, 'Not saved yet. Trying again.');
  await server.start();
  await seen(phone.sheet, 'Saved.');
  assert.equal(await text(phone).inputValue(), 'Typed during the restart');
  assert.equal(await readBack(client, server.url, kira), 'Typed during the restart');
  assert.deepEqual(phone.problems, []);
});

test('a save that hangs is given up when the connection is back, and the note is saved within seconds', { timeout: 90_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const proxy = await startProxy(t, server.port);
  const phone = await openDm(browser, proxy.url, PHONE);
  await openNote(phone, 'Kira');
  let tries = 0;
  phone.page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/notes/')) tries += 1;
  });
  proxy.block();
  await text(phone).fill('Typed as the network hung');
  // The first try is given up after 10 s. The network is back just after the second one was sent.
  await until(() => tries === 2, 'the second try', 20_000);
  const back = Date.now();
  proxy.unblock('discard');
  await phone.page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  const connected = Date.now();
  await until(async () => await readBack(client, server.url, kira) === 'Typed as the network hung', 'the save', 30_000);
  t.diagnostic(`connected after ${connected - back} ms, saved ${Date.now() - connected} ms later`);
  // One second for each dead connection that the browser still holds.
  assert.ok(Date.now() - connected < 8000, `saved ${Date.now() - connected} ms after the connection was back`);
  await seen(phone.sheet, 'Saved.');
  assert.deepEqual(phone.problems, []);
});

/** Whether the page is still the one that this marked. */
const mark = (dm: Dm): Promise<void> => dm.page.evaluate(() => void Object.assign(window, { marked: true }));
const isMarked = (dm: Dm): Promise<boolean> => dm.page.evaluate(() => 'marked' in window);

test('signing out forgets notes and drafts, saved or not, and loads the page again', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const laptop = await openDm(browser, server.url, LAPTOP);
  await client.must({ name: 'handout.text', text: 'Letter', body: 'Come at dawn' });
  await openHandouts(laptop);
  await press(laptop.maps, 'Open Letter');
  await field(laptop.maps, 'Text').fill('Not saved');
  let sent = 0;
  await laptop.page.route('**/api/notes/**', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent += 1;
    return route.abort();
  });
  await openNote(laptop, 'Kira');
  await text(laptop).fill('Secret of this DM');
  await seen(laptop.sheet, 'Not saved yet. Trying again.');
  await mark(laptop);
  // A question before leaving would keep the page. There must be none.
  let asked = 0;
  laptop.page.on('dialog', (dialog) => {
    asked += 1;
    void dialog.dismiss();
  });
  await laptop.tab('Setup');
  const signedOut = laptop.page.waitForResponse('**/api/signout');
  await press(laptop.setup, 'Sign out this device');
  const question = 'Sign out this device? Notes or handout changes that are not saved yet will be lost.';
  await laptop.dialog.getByText(question, { exact: true }).waitFor();
  await press(laptop.dialog, 'Stay signed in');
  await laptop.dialog.waitFor({ state: 'hidden' });
  assert.equal(await isMarked(laptop), true, 'still the same page, signed in');
  await press(laptop.setup, 'Sign out this device');
  await press(laptop.dialog, 'Sign out');
  await signedOut;
  const before = sent;
  await until(async () => !await isMarked(laptop).catch(() => true), 'a new page');
  await laptop.page.getByRole('heading', { name: 'Join as DM' }).waitFor();
  assert.equal(await laptop.page.getByText('This device needs the code again.').count(), 0);
  await laptop.page.waitForTimeout(4000);
  assert.deepEqual([asked, sent - before], [0, 0]);
});

test('a sign-out whose answer is lost before the connection closes still forgets', { timeout: 60_000 }, async (t) => {
  const { server, browser } = await room(t);
  const laptop = await openDm(browser, server.url, LAPTOP);
  await laptop.tab('Setup');
  await mark(laptop);
  // The answer goes missing first. The server signs the device out, and closes its connection, only afterwards.
  await laptop.page.route('**/api/signout', (route) => route.abort());
  await press(laptop.setup, 'Sign out this device');
  await laptop.setup.getByText('Not sent. Try again.').waitFor();
  assert.equal(await laptop.dialog.isVisible(), false, 'no question with nothing to lose');
  await laptop.page.unroute('**/api/signout');
  // Not awaited: the page may be loaded again before this answer is there.
  await laptop.page.evaluate(() => void fetch('/api/signout', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }));
  await until(async () => !await isMarked(laptop).catch(() => true), 'a new page');
  await laptop.page.getByRole('heading', { name: 'Join as DM' }).waitFor();
  assert.equal(await laptop.page.getByText('This device needs the code again.').count(), 0);
});

test('a sign-in that ends keeps what was typed, sends nothing meanwhile, and saves it after the next one', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const phone = await openDm(browser, server.url, PHONE);
  await openNote(phone, 'Kira');
  const statuses: number[] = [];
  phone.page.on('response', (r) => {
    if (r.request().method() === 'POST' && r.url().includes('/api/notes/')) statuses.push(r.status());
  });
  await mark(phone);
  // The server forgets its signed-in devices while the note waits.
  await server.stop();
  await text(phone).fill('Typed before the code was asked for');
  await seen(phone.sheet, 'Not saved yet. Trying again.');
  await rm(join(server.dataDir, 'devices.json'));
  await server.start();
  await phone.page.getByText('This device needs the code again.').waitFor();
  await sleep(500);
  const before = statuses.length;
  await sleep(7000);
  assert.equal(statuses.length, before, 'nothing is sent while signed out');
  assert.ok(before <= 1 && statuses.every((status) => status === 401), statuses.join());

  await joinAsDm(phone.page);
  const other = await startDmClient(t, server.url);
  await until(async () => await readBack(other, server.url, kira) === 'Typed before the code was asked for', 'the save');
  assert.equal(await isMarked(phone), true, 'the same page');
});

test('a note of 5,000 emoji is kept whole, and one more is not taken', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const phone = await openDm(browser, server.url, PHONE);
  await openNote(phone, 'Kira');
  await text(phone).fill('🐉'.repeat(5001));
  await seen(phone.sheet, 'This note is full. 5,000 characters is the most.');
  await seen(phone.sheet, 'Saved.');
  assert.equal(await readBack(client, server.url, kira), '🐉'.repeat(5000));
  // The worst case for the request's size: every character is escaped.
  await text(phone).fill('"\\\n'.repeat(1666));
  await until(async () => await readBack(client, server.url, kira) === '"\\\n'.repeat(1666).trimEnd(), 'the second text');
  assert.deepEqual(phone.problems, []);
});

test('a note that is being typed while the laptop goes back to a backup is not lost', { timeout: 60_000 }, async (t) => {
  const { server, browser, client } = await room(t);
  const kira = await client.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await client.saveNote({ kind: 'token', id: kira }, 'In the backup');
  const phone = await openDm(browser, server.url, PHONE);
  const laptop = await openDm(browser, server.url, LAPTOP);
  await laptop.tab('Setup');
  await press(laptop.setup, 'Make backup now');
  await seen(laptop.setup, 'Backup made.');
  await openNote(phone, 'Kira');
  await text(phone).fill('Newer');
  await seen(phone.sheet, 'Saved.');
  await laptop.setup.getByRole('button', { name: /^Restore / }).first().click();
  await laptop.dialog.getByText(/hit points, notes, the fight/).waitFor();
  await text(phone).fill('Newer still');
  await press(laptop.dialog, 'Restore');
  await seen(laptop.setup, 'Backup restored.');
  // Either it was saved before the restore and the note follows the backup, or the DM is asked.
  await until(async () => (await button(phone.sheet, 'Keep mine').isVisible())
    || await text(phone).inputValue() === await readBack(client, server.url, kira), 'an end');
  if (await button(phone.sheet, 'Keep mine').isVisible()) {
    await press(phone.sheet, 'Keep mine');
    await until(async () => await readBack(client, server.url, kira) === 'Newer still', 'the kept text');
  }
  assert.deepEqual([...phone.problems, ...laptop.problems], []);
});

// ---- Handouts

async function openHandouts(dm: Dm): Promise<void> {
  await dm.tab('Maps');
  // Back from the screen of one handout.
  if (await button(dm.maps, 'Handouts').count()) await press(dm.maps, 'Handouts');
  await dm.maps.getByRole('radio', { name: 'Handouts' }).check();
  await button(dm.maps, 'Add handout').waitFor();
}
async function addPicture(dm: Dm, name: string, mimeType: string, buffer: Buffer): Promise<void> {
  await openHandouts(dm);
  await press(dm.maps, 'Add handout');
  await dm.maps.getByRole('radio', { name: 'Picture' }).check();
  const chooser = dm.page.waitForEvent('filechooser');
  await press(dm.maps, 'Choose a picture');
  await (await chooser).setFiles({ name, mimeType, buffer });
  await press(dm.maps, 'Add');
  await dm.maps.getByText('Added. Players have not seen it.').waitFor({ timeout: 30_000 });
}
async function addText(dm: Dm, name: string, words: string): Promise<void> {
  await openHandouts(dm);
  await press(dm.maps, 'Add handout');
  await dm.maps.getByRole('radio', { name: 'Text' }).check();
  await field(dm.maps, 'Name').fill(name);
  await field(dm.maps, 'Text').fill(words);
  await press(dm.maps, 'Add');
  await seen(dm.maps, 'Added. Players have not seen it.');
}
const layer = (page: Page): Locator => page.locator('#handout');
/** Shown at every table, as the DM reads it. */
async function putUp(dm: Dm, name: string): Promise<void> {
  await pace();
  await press(dm.maps, `Show at table: ${name}`);
  await until(() => dm.view().handouts.up?.name === name && dm.view().handouts.up?.state === 'shown', `${name} at the table`);
}

/** The preview and the table, each as 192 x 108 grey dots: the mean difference and the share that is far off, of 255. */
async function compare(dm: Dm, table: Page): Promise<{ mean: number; off: number }> {
  allowPictures();
  const small = async (shot: Buffer): Promise<Buffer> => sharp(shot).resize(192, 108, { fit: 'fill' }).greyscale().raw().toBuffer();
  const stage = dm.page.locator('.ho-stage');
  const box = await stage.boundingBox() ?? assert.fail('No preview');
  const [a, b] = [await small(await dm.page.screenshot({ clip: box, scale: 'device' })), await small(await table.screenshot())];
  let sum = 0;
  let off = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    sum += d;
    if (d > 80) off += 1;
  }
  return { mean: sum / a.length, off: off / a.length };
}

/** Red, green, blue and white quarters, from the top left clockwise. */
function quarters(w: number, h: number): Promise<Buffer> {
  allowPictures();
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="#fff"/><rect width="50%" height="50%" fill="#f00"/>
    <rect x="50%" width="50%" height="50%" fill="#0f0"/><rect x="50%" y="50%" width="50%" height="50%" fill="#00f"/></svg>`))
    .removeAlpha().raw().toBuffer();
}
/** The colours in the four quarters of what lies on the table, from its top left clockwise. */
async function onTable(page: Page): Promise<string> {
  const { left, top, w, h } = await layer(page).locator('img').evaluate((e) => {
    const box = e.getBoundingClientRect();
    return { left: box.left, top: box.top, w: box.width, h: box.height };
  });
  allowPictures();
  const { data, info } = await sharp(await page.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const name = (x: number, y: number): string => {
    const at = (Math.round(top + y * h) * info.width + Math.round(left + x * w)) * 3;
    const [r = 0, g = 0, b = 0] = data.subarray(at, at + 3);
    return r > 180 && g > 180 && b > 180 ? 'white' : r > 180 ? 'red' : g > 180 ? 'green' : b > 180 ? 'blue' : 'black';
  };
  return [name(0.25, 0.25), name(0.75, 0.25), name(0.75, 0.75), name(0.25, 0.75)].join();
}

test('a large phone photo comes upright, small enough and without its data; a clear PNG lies on white', { timeout: 90_000 }, async (t) => {
  const { server, browser, table } = await room(t);
  const phone = await openDm(browser, server.url, PHONE);
  // Stored on its side, as a phone does. Upright it is 3024 wide and 4032 high.
  const upright = sharp(await quarters(3024, 4032), { raw: { width: 3024, height: 4032, channels: 3 } });
  const stored = sharp(await upright.rotate(270).raw().toBuffer(), { raw: { width: 4032, height: 3024, channels: 3 } });
  const photo = await stored.jpeg({ quality: 95 })
    .withExif({ IFD0: { Make: 'SecretPhone', DateTime: '2024:05:03 19:40:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
    .withMetadata({ orientation: 6 })
    .toBuffer();
  assert.equal((await sharp(photo).metadata()).orientation, 6);
  let picture = '';
  table.page.on('request', (r) => {
    if (r.url().includes('/handout/')) picture = r.url();
  });
  await addPicture(phone, 'IMG 0001.jpg', 'image/jpeg', photo);
  await putUp(phone, 'IMG 0001');
  assert.equal(await onTable(table.page), 'red,green,blue,white');
  const served = Buffer.from(await (await realFetch(picture)).arrayBuffer());
  const about = await sharp(served).metadata();
  assert.deepEqual([about.width, about.height, about.exif], [1440, 1920, undefined]);
  assert.equal(served.includes('SecretPhone'), false);
  const box = await layer(table.page).locator('img').boundingBox();
  assert.ok(box && Math.abs(box.height - 1000) < 1 && Math.abs(box.width - 750) < 1, JSON.stringify(box));

  // Turned from the phone while it is up: quickly twice, then once.
  await button(phone.maps, 'Turn').dblclick();
  await until(async () => await onTable(table.page) === 'blue,white,red,green', 'half a turn');
  await press(phone.maps, 'Turn');
  await until(async () => await onTable(table.page) === 'green,blue,white,red', 'three quarters');
  const same = await compare(phone, table.page);
  t.diagnostic(`photo: preview differs by ${same.mean.toFixed(1)}, ${(same.off * 100).toFixed(1)} % far off`);
  assert.ok(same.off < 0.02, 'the preview is what lies on the table');

  const clear = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect x="350" y="250" width="100" height="100" fill="#000"/></svg>')).png().toBuffer();
  await addPicture(phone, 'Clear "map".png', 'image/png', clear);
  await putUp(phone, 'Clear "map"');
  assert.equal(await onTable(table.page), 'white,white,white,white');
  assert.equal((await realFetch(picture)).status, 200);
  await pace();
  await press(phone.bar, 'Take down: Clear "map"');
  await layer(table.page).waitFor({ state: 'hidden' });
  assert.equal((await realFetch(picture)).status, 404, 'the address is dead');
  // In the list each picture is whole, the tall one too: it lies inside its box, not cut by it.
  await press(phone.maps, 'Handouts');
  const thumbs = phone.maps.locator('.ho-thumb img:visible');
  await until(() => thumbs.evaluateAll((all) => all.length === 2 && all.every((e) => e instanceof HTMLImageElement && e.complete)), 'the thumbnails');
  assert.deepEqual(await thumbs.evaluateAll((all) => all.map((image) => {
    const own = image.getBoundingClientRect();
    const box = image.parentElement?.getBoundingClientRect();
    return box !== undefined && own.height <= box.height + 0.5 && own.width <= box.width + 0.5 && getComputedStyle(image).objectFit === 'contain';
  })), [true, true]);
  assert.deepEqual([...phone.problems, ...table.problems], []);
});

/** 600 characters each. */
const TEXTS: Record<string, string> = {
  prose: 'The seal is broken. Whoever reads this, do not go down to the mine before the moon is full, for he waits there. '.repeat(6).slice(0, 600),
  wide: 'WWWW MMMM '.repeat(60),
  emoji: '🐉🔥⚔️ '.repeat(120),
};

test('a text at the limit lies at the table as the preview shows it, inside its boxes', { timeout: 90_000 }, async (t) => {
  const { server, browser, table } = await room(t);
  const laptop = await openDm(browser, server.url, LAPTOP);
  for (const [name, words] of Object.entries(TEXTS)) {
    const long = [...words].slice(0, 600).join('').trimEnd();
    await addText(laptop, name, long);
    await putUp(laptop, name);
    const blocks = await layer(table.page).locator('.handout-text').evaluateAll((all) => all.map((e) => {
      const p = e.querySelector('p')!;
      return {
        text: p.textContent, size: parseFloat(getComputedStyle(p).fontSize),
        fits: p.scrollWidth <= e.clientWidth + 1 && p.getBoundingClientRect().height <= e.getBoundingClientRect().height + 1,
      };
    }));
    assert.equal(blocks.length, 2);
    for (const block of blocks) {
      assert.equal(block.text, long);
      assert.ok(block.fits, `${name} does not fit`);
      assert.ok(block.size >= 30, `${name}: letters of ${block.size} px`);
    }
    const preview = await laptop.page.locator('.ho-words').first().evaluate((e) => parseFloat((e as HTMLElement).style.fontSize));
    assert.equal(preview, blocks[0]?.size, 'the letters of the preview');
    const same = await compare(laptop, table.page);
    t.diagnostic(`${name}: ${preview} px, preview differs by ${same.mean.toFixed(1)}, ${(same.off * 100).toFixed(1)} % far off`);
    assert.ok(same.off < 0.05, `${name}: the preview is what lies on the table`);
  }
  assert.deepEqual([...laptop.problems, ...table.problems], []);
});

test('the preview is right for a table with a small, dense screen', { timeout: 60_000 }, async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const { page: table, problems } = await openPage(browser, `${server.url}/table`, { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1.5 });
  const phone = await openDm(browser, server.url, PHONE);
  await until(() => phone.view().table?.screen !== undefined, 'the table');
  await addText(phone, 'Letter', TEXTS['prose']?.slice(0, 250) ?? '');
  await putUp(phone, 'Letter');
  const size = await layer(table).locator('.handout-text p').first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  assert.equal(await phone.page.locator('.ho-words').first().evaluate((e) => parseFloat((e as HTMLElement).style.fontSize)), size);
  const same = await compare(phone, table);
  assert.ok(same.off < 0.05, `${(same.off * 100).toFixed(1)} % far off`);
  assert.deepEqual([...phone.problems, ...problems], []);
});

test('a handout keeps clear of the video in every corner, is replaced, and comes to tables that join or reload', { timeout: 120_000 }, async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const table = await openRecordedTable(browser, server.url, fakeYouTube);
  const laptop = await openDm(browser, server.url, LAPTOP);
  await addText(laptop, 'Letter', TEXTS['prose']?.slice(0, 200) ?? '');
  await putUp(laptop, 'Letter');
  const map = sharp(await quarters(1600, 900), { raw: { width: 1600, height: 900, channels: 3 } });
  await addPicture(laptop, 'Treasure.png', 'image/png', await map.png().toBuffer());
  // Until the new one is up the old one stays.
  await layer(table.page).locator('.handout-text').first().waitFor();

  const sound = laptop.page.locator('#sound');
  await laptop.tab('Sound');
  await press(sound, 'Add sound');
  const form = sound.locator('form').filter({ has: laptop.page.getByLabel('YouTube link') });
  await form.getByLabel('YouTube link').fill('https://youtu.be/M7lc1UVf-VE');
  await form.getByLabel('Name').fill('Video');
  await form.getByLabel('Show on the table').setChecked(true);
  await press(form, 'Add');
  await sound.locator('.snd-row').filter({ hasText: 'Video' }).locator('.snd-press:not([aria-disabled])').click();
  await table.page.locator('body[data-video]').waitFor();

  async function clearOfVideo(what: string): Promise<void> {
    await until(() => table.page.evaluate(() => {
      const video = document.querySelector('#youtube iframe')?.getBoundingClientRect();
      const parts = [...document.querySelectorAll('#handout img, #handout .handout-text')].map((e) => e.getBoundingClientRect());
      return video !== undefined && parts.length > 0 && parts.every((p) =>
        (p.right <= video.left - 39 || p.left >= video.right + 39 || p.bottom <= video.top - 39 || p.top >= video.bottom + 39)
        && p.left >= 39 && p.top >= 39 && p.right <= innerWidth - 39 && p.bottom <= innerHeight - 39);
    }), `${what} clear of the video`);
  }
  async function everyCorner(name: string): Promise<void> {
    const corners = new Set<string>();
    for (let i = 0; i < 4; i += 1) {
      const corner = await table.page.locator('body').getAttribute('data-video') ?? '';
      corners.add(corner);
      await clearOfVideo(`${name}, ${corner}`);
      await laptop.tab('Sound');
      await pace();
      await press(sound, 'Move video');
      await until(async () => await table.page.locator('body').getAttribute('data-video') !== corner, 'the next corner');
    }
    assert.equal(corners.size, 4);
  }
  await everyCorner('Letter');
  await laptop.tab('Maps');
  await putUp(laptop, 'Treasure');
  assert.equal(await layer(table.page).locator('.handout-text').count(), 0);
  await everyCorner('Treasure');
  await laptop.tab('Maps');
  await press(laptop.maps, 'Turn');
  await clearOfVideo('Treasure, turned');
  await laptop.tab('Sound');
  await press(sound, 'Stop all');
  await until(async () => (await layer(table.page).locator('img').boundingBox())?.height === 1000, 'the whole height again');

  // A table with another screen that joins, and one that reloads.
  const late = await openRecordedTable(browser, server.url);
  await until(() => onTable(late.page).then((c) => c === 'white,red,green,blue'), 'the picture at the later table');
  await table.page.reload();
  await until(async () => await layer(table.page).locator('img').count() === 1 && await onTable(table.page) === 'white,red,green,blue', 'the picture after a reload');

  // Deleted while it is up.
  await laptop.tab('Maps');
  await press(laptop.maps, 'Delete');
  await laptop.dialog.getByText('Delete "Treasure"? This cannot be undone. It is at the table now and will be taken down.').waitFor();
  await press(laptop.dialog, 'Delete');
  for (const page of [table.page, late.page]) await layer(page).waitFor({ state: 'hidden' });
  await laptop.bar.waitFor({ state: 'hidden' });
  assert.deepEqual([...laptop.problems, ...table.problems, ...late.problems], []);
});

test('table fit and the load test take a handout down, and nothing can be shown meanwhile', { timeout: 90_000 }, async (t) => {
  const { server, browser, table, client } = await room(t);
  const laptop = await openDm(browser, server.url, LAPTOP);
  const phone = await openDm(browser, server.url, PHONE);
  await addText(laptop, 'Letter', 'Come at dawn');
  await putUp(laptop, 'Letter');
  await phone.tab('Setup');
  await phone.setup.getByText(/takes the handout down/).first().waitFor();
  await press(phone.setup, 'Table fit');
  await layer(table.page).waitFor({ state: 'hidden' });
  await until(() => laptop.view().handouts.up === null, 'no handout');
  // Every DM page shows the steps of the fit now. The server refuses too.
  await laptop.page.locator('#fit').waitFor();
  const [letter] = await client.handouts();
  assert.deepEqual(await client.send({ name: 'handout.show', handoutId: letter?.id ?? '' }), { ok: false, error: 'busy' });
  await client.must({ name: 'fit.cancel' });
  await putUp(laptop, 'Letter');
  await client.must({ name: 'test.start', url: null });
  await layer(table.page).waitFor({ state: 'hidden' });
  // Every DM page turned to Setup, where the test is.
  await laptop.tab('Maps');
  await laptop.maps.getByText('Not available during the load test.').filter({ visible: true }).waitFor();
  await client.must({ name: 'test.stop' });
  await putUp(laptop, 'Letter');
  assert.deepEqual([...laptop.problems, ...phone.problems, ...table.problems], []);
});

// ---- Speed

const SIDE = 200;
const CELL = 20;
/** In the page: the first frame in which this holds, on the clock that both pages share. */
const frameWhen = (page: Page, what: string, wanted: string): Promise<number> => page.evaluate(([kind, value]) =>
  new Promise<number>((resolve, reject) => {
    const from = performance.now();
    const isShown = (e: Element | null): boolean => e !== null && e.getClientRects().length > 0;
    const holds = (): boolean => {
      const handout = document.querySelector('#handout');
      if (kind === 'turn') return isShown(document.querySelector('#turn-bottom')) && document.querySelector('#turn-bottom')?.textContent?.trim() === value;
      if (kind === 'handout') return isShown(handout) && (handout?.querySelector('img')?.naturalWidth ?? 0) > 0;
      return !isShown(handout);
    };
    const frame = (): void => {
      if (holds()) resolve(Date.now());
      else if (performance.now() - from > 8000) reject(new Error(`Never ${kind} ${value}`));
      else requestAnimationFrame(frame);
    };
    frame();
  }), [what, wanted] as const);
const tapTime = (page: Page): Promise<void> => page.evaluate(() =>
  document.addEventListener('click', () => Object.assign(window, { tapped: Date.now() }), { capture: true }));
const tapped = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { tapped: number }).tapped);

async function speed(t: TestContext, delayMs: number): Promise<void> {
  const server = await startServer(t);
  const url = delayMs ? (await startProxy(t, server.port, delayMs)).url : server.url;
  const client = await startDmClient(t, server.url);
  const noise = { type: 'gaussian', mean: 170, sigma: 20 } as const;
  const px = SIDE * CELL;
  const picture = await sharp({ create: { width: px, height: px, channels: 3, background: '#aaa', noise } }).jpeg({ quality: 80 }).toBuffer();
  const mapId = await client.upload(Uint8Array.from(picture), 'Large');
  await client.must({ name: 'map.grid', mapId, drawLines: true, grid: { x0: 0, y0: 0, cellW: CELL, cellH: CELL, cols: SIDE, rows: SIDE } });
  await client.areas('reveal');
  for (let i = 0; i < 5; i += 1) await client.addToken({ text: `Gob ${i}`, at: { col: 88 + i * 6, row: 95 }, kind: 'monster', count: 20, hp: 9 });
  await client.must({ name: 'table.show', mapId });
  const names = client.view().open.tokens.map(({ name }) => name);
  assert.equal(names.length, 100);
  await client.must({ name: 'fight.make', mapId, lines: [], groups: names.map((name, i) => ({ tokenIds: [client.tokenId(name)], score: 99 - i, modifier: null })) });
  await client.must({ name: 'fight.start', fightId: client.view().fight?.id ?? '' });
  const scan = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#aaa', noise } }).jpeg({ quality: 90 }).toBuffer();
  await client.uploadHandout(Uint8Array.from(scan), 'Scan');

  const browser = await startBrowser(t);
  const table: Table = await openRecordedTable(browser, url);
  const phone = await openDm(browser, url, PHONE);
  await phone.tab('Maps');
  await press(phone.maps, 'Open: Large').catch(() => undefined);
  await phone.tab('Initiative');
  await tapTime(phone.page);
  const report = (what: string, times: number[], limit: number): void => {
    const sorted = times.toSorted((a, b) => a - b);
    t.diagnostic(`${what}: median ${sorted[sorted.length >> 1]} ms, max ${sorted.at(-1)} ms`);
    assert.ok((sorted.at(-1) ?? Infinity) < limit, `the slowest ${what} took ${sorted.at(-1)} ms`);
  };
  const turns: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    const entries = client.view().fight?.entries ?? [];
    const at = entries.findIndex((e) => e.id === client.view().fight?.turnId);
    const next = entries[at + 1]?.name ?? '';
    const shown = frameWhen(table.page, 'turn', `${next}'s turn`);
    await nextTurn(phone);
    turns.push(await shown - await tapped(phone.page));
  }
  report('turn change', turns, 250);

  await openHandouts(phone);
  const [ups, downs]: [number[], number[]] = [[], []];
  for (let i = 0; i < 6; i += 1) {
    await pace();
    const up = frameWhen(table.page, 'handout', '');
    await press(phone.maps, 'Show at table: Scan');
    ups.push(await up - await tapped(phone.page));
    await phone.bar.waitFor();
    await pace();
    const down = frameWhen(table.page, 'none', '');
    await press(phone.bar, 'Take down: Scan');
    downs.push(await down - await tapped(phone.page));
    await phone.bar.waitFor({ state: 'hidden' });
  }
  report('handout', ups, 1000);
  report('take down', downs, 250);
  assert.deepEqual([...phone.problems, ...table.problems], []);
}

test('a turn, a handout and its going are at the table in time, on a large map with 100 tokens', { timeout: 120_000 }, (t) => speed(t, 0));
test('they are in time with 20 ms more each way', { timeout: 120_000 }, (t) => speed(t, 20));
