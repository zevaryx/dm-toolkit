/** Campaign file, in Setup: a campaign goes from one real app to another with real downloads and uploads. */
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, Page } from 'playwright';
import { busyCampaign, openHouse, packFile, unpackFile } from '../server/campaign-file-rig.ts';
import { wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { button, isFocused, isOff, LAPTOP, NARROW, openDm, PHONE, press } from './info-rig.ts';
import type { Dm } from './info-rig.ts';
import { sleep, startBrowser, startDmClient, startServer, tempDir, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

/** A server whose campaign has one of everything. */
async function busyServer(t: TestContext): Promise<Server> {
  const server = await startServer(t);
  await server.stop();
  for (const name of ['campaign.db', 'campaign.db-wal', 'pictures']) await rm(join(server.dataDir, name), { recursive: true, force: true });
  const { db, images } = await openHouse(t, server.dataDir, busyCampaign);
  await images.close();
  db.close();
  await server.start();
  return server;
}
async function openSetup(browser: Browser, server: Server, options: Parameters<typeof openDm>[2] = LAPTOP, prepare?: (page: Page) => Promise<void>): Promise<Dm> {
  const dm = await openDm(browser, server.url, options, prepare);
  await dm.tab('Setup');
  return dm;
}
const section = (dm: Dm): ReturnType<Page['locator']> => dm.page.locator('#campaign-file');
const says = (dm: Dm, words: string | RegExp): Promise<void> => section(dm).getByText(words, { exact: true }).filter({ visible: true }).waitFor();
async function choose(dm: Dm, path: string): Promise<void> {
  const chooser = dm.page.waitForEvent('filechooser');
  await press(section(dm), 'Import campaign');
  await (await chooser).setFiles(path);
}
async function save(dm: Dm, path: string): Promise<string> {
  const coming = dm.page.waitForEvent('download');
  await press(section(dm), 'Export campaign');
  const download = await coming;
  await download.saveAs(path);
  return download.suggestedFilename();
}

test('a campaign goes to a second app as one file, and Restore brings back what was there', { timeout: 120_000 }, async (t) => {
  const from = await busyServer(t);
  const to = await startServer(t);
  const browser = await startBrowser(t);
  const path = join(await tempDir(t, 'file'), 'x.dmtoolkit');

  const dm = await openSetup(browser, from);
  await says(dm, 'About 1 MB, with the 2 sounds your scenes use.');
  const rev = dm.view().rev;
  assert.match(await save(dm, path), /^campaign-\d{4}-\d\d-\d\d\.dmtoolkit$/);
  await says(dm, 'Your browser is saving the file. It shows how far it is.');
  assert.equal(dm.page.url(), `${from.url}/`, 'the page stays');
  assert.equal(await dm.page.getByRole('heading', { name: 'Campaign file' }).isVisible(), true);
  await press(dm.setup, 'Make backup now');
  await until(() => dm.view().rev > rev, 'the connection still works');
  assert.equal(unpackFile(await readFile(path)).header.files.length, 5);

  const phone = await openSetup(browser, to, PHONE);
  const laptop = await openSetup(browser, to);
  await choose(phone, path);
  await phone.dialog.getByText(new RegExp('^Replace your campaign with this file from \\d+ \\w+, \\d\\d:\\d\\d\\? It has 2 maps, 3 tokens, 2 handouts and 2 scenes\\. '
    + 'Sound stops, and the table may show a different map\\. A backup of now is made first, so you can go back with Restore\\.$')).waitFor();
  assert.ok(await isFocused(button(phone.dialog, 'Keep current')));
  await press(phone.dialog, 'Keep current');
  await until(() => isFocused(button(section(phone), 'Import campaign')), 'the focus to come back');
  assert.equal(phone.view().maps.length, 1);

  await sleep(550);
  await choose(phone, path);
  await press(phone.dialog, 'Replace');
  await says(phone, 'Campaign imported. To go back, restore the backup "Before import".');
  assert.ok(await isFocused(button(section(phone), 'Import campaign')));
  assert.deepEqual(laptop.view().maps.map(({ name }) => name), ['The inn', 'Cave']);
  await laptop.page.locator('#viewport[data-picture="ready"]').waitFor();
  assert.deepEqual(laptop.view().open.tokens.map(({ name }) => name), ['Token', 'Goblin 1', 'Goblin 2']);

  const backups = laptop.page.locator('#backups');
  await backups.getByText('Before import').waitFor();
  await backups.getByRole('button', { name: /^Restore / }).first().click();
  await laptop.dialog.getByText(/Maps, tokens, characters, hit points, notes, the fight, handouts, scenes, hidden areas and sound pack switches return/).waitFor();
  await press(laptop.dialog, 'Restore');
  await backups.getByText('Backup restored.').waitFor();
  assert.deepEqual(laptop.view().maps.map(({ name }) => name), ['Sample map']);
  await laptop.page.locator('#viewport[data-picture="ready"]').waitFor();
  assert.deepEqual([dm.problems, phone.problems, laptop.problems], [[], [], []]);
});

test('every refusal says what is wrong and that nothing was changed', { timeout: 120_000 }, async (t) => {
  const server = await busyServer(t);
  const browser = await startBrowser(t);
  let net: Wire | null = null;
  const dm = await openSetup(browser, server, LAPTOP, async (page) => { net = await wire(page); });
  assert.ok(net);
  const { failNext, inject, hold, release, commands, down, up }: Wire = net;
  const folder = await tempDir(t, 'files');
  const good = join(folder, 'good');
  await save(dm, good);
  const file = await readFile(good);
  const { header, files } = unpackFile(file);
  const wrong = async (content: Buffer, words: string): Promise<void> => {
    const path = join(folder, 'wrong');
    await writeFile(path, content);
    await choose(dm, path);
    await section(dm).getByRole('alert').getByText(words, { exact: true }).waitFor();
    assert.ok(await isFocused(button(section(dm), 'Import campaign')));
  };
  await wrong(files[0] ?? Buffer.alloc(0), 'This is not a campaign file from this app. Nothing was changed.');
  await wrong(file.subarray(0, file.length - 9), 'This file is damaged or not complete. Copy it again from the other computer. Nothing was changed.');
  await wrong(packFile({ header: { ...header, schema: 99 }, files }),
    'This file was made by a newer version of the app. Update the app on this computer, then try again. Nothing was changed.');

  const { page } = dm;
  const answer = async (path: string, status: number, body: object | null, words: string): Promise<void> => {
    await page.route(path, (route) => (body ? route.fulfill({ status, json: body }) : route.abort()), { times: 1 });
    await wrong(file, words);
  };
  const NO_SPACE = 'Not enough free disk space on the computer running the app. The import needs 480 MB, and 90 MB is free. Nothing was changed.';
  await answer('**/api/campaign-file', 507, { error: 'no-space', needBytes: 480 * 1024 ** 2, freeBytes: 90 * 1024 ** 2 }, NO_SPACE);
  await answer('**/api/campaign-file/info', 200, { bytes: 1, sounds: 0, missingPictures: 0, mapsLeftOut: 0, freeBytes: 0, players: 1 },
    `Not enough free disk space on the computer running the app. The import needs ${Math.ceil(2 * file.length / 1024 ** 2)} MB, and none is free. Nothing was changed.`);
  await answer('**/api/campaign-file', 503, { error: 'busy' }, 'The app is busy. Try again in a moment. Nothing was changed.');
  await answer('**/api/campaign-file', 0, null, 'The upload stopped. Try again. Nothing was changed.');

  for (const [error, words] of [
    ['backup-failed', 'The backup could not be made, so nothing was imported. Free some disk space, then try again. Nothing was changed.'],
    ['import-failed', 'The import failed. Your campaign is as it was. Nothing was changed.'],
    ['no-space', 'Not enough free disk space on the computer running the app. Nothing was changed.'],
    ['unknown-import', 'The file is not there any more. Choose it again. Nothing was changed.'],
    ['busy', 'Finish the table fit, load test or upload first. Nothing was changed.'],
  ] as const) {
    failNext('campaign.import', error);
    await choose(dm, good);
    await press(dm.dialog, 'Replace');
    await section(dm).getByRole('alert').getByText(words, { exact: true }).waitFor();
    await sleep(550);
  }

  // After a lack of space the file is still there, so it need not be sent again.
  failNext('campaign.import', 'backup-failed');
  await choose(dm, good);
  await press(dm.dialog, 'Replace');
  const again = button(section(dm), 'Try again');
  await until(() => isFocused(again), 'the focus on Try again');
  await sleep(550);
  await again.click();
  await press(dm.dialog, 'Replace');
  await says(dm, 'Campaign imported. To go back, restore the backup "Before import".');
  assert.equal(await again.isVisible(), false);
  assert.equal(commands.filter(({ name }) => name === 'campaign.import').length, 7);

  // The same while something else runs, or while the table view is locked: then once it is unlocked.
  for (const error of ['busy', 'table-locked'] as const) {
    await sleep(550);
    failNext('campaign.import', error);
    await choose(dm, good);
    await press(dm.dialog, 'Replace');
    await again.waitFor();
    await sleep(550);
    await again.click();
    await press(dm.dialog, 'Replace');
    await says(dm, 'Campaign imported. To go back, restore the backup "Before import".');
  }

  // Cancel, in time and too late.
  await sleep(550);
  hold('campaign.import');
  await choose(dm, good);
  await press(dm.dialog, 'Replace');
  await says(dm, 'Importing… 0%');
  await section(dm).getByRole('progressbar', { name: 'Import' }).waitFor();
  await press(section(dm), 'Cancel');
  await says(dm, 'Cancelling…');
  await press(section(dm), 'Cancel');
  assert.equal(commands.filter(({ name }) => name === 'campaign.import-forget').length, 1);
  release();
  await says(dm, 'Import cancelled. Nothing was changed.');
  assert.ok(await isFocused(button(section(dm), 'Import campaign')));
  await sleep(550);
  failNext('campaign.import-forget', 'busy'); // stands for one that comes after the end
  hold('campaign.import');
  await choose(dm, good);
  await press(dm.dialog, 'Replace');
  await press(section(dm), 'Cancel');
  release();
  await says(dm, 'It was too late to cancel. Campaign imported. To go back, restore the backup "Before import".');

  // The connection goes while the app imports.
  await sleep(550);
  hold('campaign.import');
  await choose(dm, good);
  await press(dm.dialog, 'Replace');
  await says(dm, 'Importing… 0%');
  assert.equal(await button(section(dm), 'Cancel').isEnabled(), true);
  down();
  await section(dm).getByText('The connection was lost. Check the maps before you try again.').waitFor({ timeout: 30_000 });
  up();
  // Until the page has connected again nobody answers.
  await until(() => Promise.race([inject({ name: 'table.lock', locked: true }).then(({ ok }) => ok), sleep(500).then(() => false)]),
    'the connection', 30_000);
  await says(dm, 'Unlock the table view first.');
  assert.equal(await button(section(dm), 'Import campaign').isDisabled(), true);
  assert.equal(await button(section(dm), 'Export campaign').isEnabled(), true);
  assert.deepEqual(dm.problems, []);
});

test('an upload shows how far it is and can be cancelled, and an export that cannot be made is not begun', { timeout: 60_000 }, async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const dm = await openSetup(browser, server, NARROW);
  const { page } = dm;
  const path = join(await tempDir(t, 'file'), 'large');
  await writeFile(path, Buffer.concat([Buffer.from('DMTKCAMP'), Buffer.alloc(40_000_000)]));
  const slow = await page.context().newCDPSession(page);
  await slow.send('Network.enable');
  await slow.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: 1e7, uploadThroughput: 2e6 });
  await choose(dm, path);
  await says(dm, /^Uploading… [1-9]\d*%$/);
  await says(dm, 'Keep this phone unlocked until the upload ends.');
  await section(dm).getByRole('progressbar', { name: 'Upload' }).waitFor();
  assert.ok(await isFocused(button(section(dm), 'Cancel')));
  await press(section(dm), 'Cancel');
  await says(dm, 'Upload cancelled. Nothing was changed.');
  await slow.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  const info = { bytes: 2.21 * 1024 ** 3, sounds: 1, missingPictures: 3, mapsLeftOut: 2, freeBytes: 1e10, players: 4 };
  await page.route('**/api/campaign-file/info', (route) => route.fulfill({ json: info }));
  await press(section(dm), 'Export campaign');
  await section(dm).getByRole('alert').getByText('The campaign is 2.3 GB. A file can hold 2 GB. Delete maps you no longer need.', { exact: true }).waitFor();
  await says(dm, '3 pictures were missing on this computer and are not in the file. 2 maps have no picture any more and are not in the file.');
  assert.equal(await button(section(dm), 'Export campaign').isDisabled(), true);
  assert.equal(page.url(), `${server.url}/`);
  // A player less may be enough, so the page asks again then.
  await page.unroute('**/api/campaign-file/info');
  let players = 104;
  await page.route('**/api/campaign-file/info', (route) => route.fulfill({ json: { ...info, bytes: 5e6, players } }));
  const client = await startDmClient(t, server.url);
  const tokenId = await client.addToken({ text: 'Kira', at: { col: 1, row: 1 } });
  await says(dm, 'This campaign has 104 players. A file can hold 100. Delete some first.');
  assert.equal(await button(section(dm), 'Export campaign').isDisabled(), true);
  players = 100;
  await client.must({ name: 'token.delete', tokenId });
  await says(dm, 'About 5 MB, with the 1 sound your scenes use.');
  assert.equal(await button(section(dm), 'Export campaign').isEnabled(), true);
  assert.deepEqual(dm.problems, []);
});

test('another device, or this one after a reload, can cancel an import; a view that says so is all it needs', { timeout: 60_000 }, async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  // The import itself is over in a moment, so the page is told about one that never ends.
  let importing: object | null = null;
  let campaignKey = '';
  const names: string[] = [];
  const dm = await openDm(browser, server.url, PHONE, async (page) => {
    await page.routeWebSocket(/\/ws/, (ws) => {
      const real = ws.connectToServer();
      real.onMessage((text) => {
        const message = JSON.parse(String(text)) as { t: string; view?: Record<string, unknown> };
        if (message.t === 'view' && message.view) {
          Object.assign(message.view, { importing, ...(campaignKey && { campaignKey }) });
        }
        ws.send(JSON.stringify(message));
      });
      ws.onMessage((text) => {
        const { cmd } = JSON.parse(String(text)) as { cmd?: { name: string; importId?: string } };
        if (cmd) names.push(`${cmd.name} ${cmd.importId ?? ''}`);
        real.send(text);
      });
    });
  });
  const client = await startDmClient(t, server.url);
  let moves = false;
  const tell = async (next: typeof importing): Promise<void> => {
    importing = next;
    await client.must({ name: 'campaign.moves', allowed: moves });
    moves = !moves;
  };
  const importId = 'I'.repeat(22);
  const notice = dm.page.locator('#notice-import');
  const cancel = button(notice, 'Cancel the import');
  await tell({ importId, percent: 20, cancelled: false });
  await notice.getByText('A campaign is being imported.').waitFor();
  await cancel.click();
  await notice.getByText('Cancelling the import…').waitFor();
  assert.equal(await isOff(cancel), true);
  await cancel.click({ force: true });
  assert.deepEqual(names.filter((name) => name.startsWith('campaign.')), [`campaign.import-forget ${importId}`]);
  await tell(null);
  await dm.message.getByText('Import cancelled. Nothing was changed.').waitFor();
  assert.equal(await notice.isVisible(), false);

  await tell({ importId, percent: 90, cancelled: false });
  await cancel.click();
  campaignKey = 'another';
  await tell(null);
  await dm.message.getByText('It was too late to cancel. Campaign imported. To go back, restore the backup "Before import".').waitFor();
  // Cancelled by somebody else: nothing to press, and nothing to say here.
  await tell({ importId, percent: 1, cancelled: true });
  await notice.getByText('Cancelling the import…').waitFor();
  assert.equal(await isOff(cancel), true);
  assert.deepEqual(dm.problems, []);
});
