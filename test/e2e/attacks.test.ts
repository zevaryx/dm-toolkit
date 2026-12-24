/** Two devices at once, odd names, browser back and reload, quick presses, and a player who holds on. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import sharp from 'sharp';
import type { Grid } from '../../src/shared/protocol.ts';
import type { DmClient } from './dm-client.ts';
import { wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import {
  joinAsDm, openPage, openTable, pictureReady, sampleSquare, startBrowser, startDmClient, startServer, until,
} from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const blank = new Uint8Array(await sharp({ create: { width: 1200, height: 660, channels: 3, background: '#a86' } }).png().toBuffer());
/** The sample map is 2000 x 1100 pixels. */
const sampleGrid = (cols: number): Grid => ({ x0: 0, y0: 0, cellW: 2000 / cols, cellH: 2000 / cols, cols, rows: (cols * 11) / 20 });

interface Rig { server: Server; browser: Browser; page: Page; net: Wire; problems: string[]; other: DmClient }

/** A DM page, and a second DM device without a page. */
async function setUp(t: TestContext, options: BrowserContextOptions = LAPTOP, before?: (dm: DmClient) => Promise<void>): Promise<Rig> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const other = await startDmClient(t, server.url);
  await before?.(other);
  let net: Wire | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    net = await wire(p);
  });
  assert.ok(net);
  await joinAsDm(page);
  return { server, browser, page, net, problems, other };
}
const tab = (page: Page, name: string): Promise<void> => page.locator('#tabs').getByRole('button', { name, exact: true }).click();
const press = (inside: Locator, name: string | RegExp): Promise<void> => inside.getByRole('button', { name, exact: true }).click();

test('a name can have 12 characters, whatever they are', async (t) => {
  const { page, other } = await setUp(t);
  const tokens = page.locator('#tokens');
  await tab(page, 'Tokens');
  for (const name of ['<b>Kira</b>', 'مرحبا بكم', '🐉🐉🐉🐉🐉🐉🐉🐉🐉🐉🐉🐉']) {
    await press(tokens, 'Add token');
    await tokens.getByRole('textbox', { name: 'Name', exact: true }).pressSequentially(name);
    await tokens.getByRole('button', { name: 'Add', exact: true }).dblclick();
    await tokens.getByRole('heading', { name: 'Tokens' }).waitFor();
    const view = await other.waitFor((v) => v.open.tokens.length > 0, 'the token');
    assert.deepEqual(view.open.tokens.map((x) => x.name), [name], 'one token with the whole name');
    await other.must({ name: 'token.delete', tokenId: view.open.tokens[0]?.id ?? '' });
  }
});

for (const [size, options] of [['laptop', LAPTOP], ['phone', PHONE]] as const) {
  test(`${size}: a long map name without spaces stays inside the page`, async (t) => {
    const name = 'W'.repeat(60);
    const { page } = await setUp(t, options, async (dm) => {
      const mapId = await dm.upload(blank, name);
      await dm.must({ name: 'map.grid', mapId, grid: { x0: 0, y0: 0, cellW: 30, cellH: 30, cols: 40, rows: 22 }, drawLines: true });
      await dm.must({ name: 'map.open', mapId: dm.view().tableView.mapId });
    });
    /** Where the text itself ends, also if a box cuts it off. */
    const outside = (): Promise<string[]> => page.evaluate((text) => {
      const found: string[] = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!node.textContent?.includes(text)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const { width, right } = range.getBoundingClientRect();
        if (width > 0 && right > innerWidth + 1) found.push(`${node.parentElement?.id || node.parentElement?.className} ends at ${Math.round(right)}`);
      }
      return found;
    }, name);
    const maps = page.locator('#maps');
    await tab(page, 'Maps');
    await press(maps, `Open: ${name}`);
    await page.locator('#notice-other').waitFor();
    const banner = await outside();
    await tab(page, 'Maps');
    const list = await outside();
    await press(maps, `More: ${name}`);
    await press(maps, `Grid: ${name}`);
    await page.locator('#grid-steps').getByText('40 x 22 squares').waitFor();
    assert.deepEqual({ banner, list, steps: await outside() }, { banner: [], list: [], steps: [] });
  });
}

test('conditions ticked on two devices at the same moment are both kept', async (t) => {
  const { page, net, other } = await setUp(t);
  const tokenId = await other.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const tokens = page.locator('#tokens');
  await tab(page, 'Tokens');
  await press(tokens, /^Kira/);
  net.hold('token.condition'); // a slow Wi-Fi
  await tokens.getByRole('checkbox', { name: 'Prone' }).check();
  await other.must({ name: 'token.condition', tokenId, condition: 'stunned', on: true });
  net.release();
  await other.waitFor((v) => v.open.tokens[0]?.conditions.includes('prone') === true, 'the first one');
  assert.deepEqual(other.view().open.tokens[0]?.conditions, ['prone', 'stunned']);
});

test('a token dragged while the grid changes does not land on a square nobody chose', async (t) => {
  const { page, net, other } = await setUp(t);
  await other.addToken({ text: 'Kira', at: { col: 20, row: 15 } });
  await until(() => net.view()?.open.tokens.length === 1, 'the token');
  const map = await page.locator('#map-image').boundingBox() ?? assert.fail('No map');
  const at = (col: number, row: number) => ({ x: map.x + ((col + 0.5) / 40) * map.width, y: map.y + ((row + 0.5) / 22) * map.height });
  const [from, to] = [at(20, 15), at(25, 15)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await other.must({ name: 'map.grid', mapId: other.view().open.id, grid: sampleGrid(20), drawLines: true });
  await until(() => net.view()?.open.play?.grid.cols === 20, 'the new grid');
  await page.mouse.up();
  // The page sends in order: once its next command has arrived, so has any move.
  await tab(page, 'Setup');
  await press(page.locator('#backups'), 'Make backup now');
  await page.locator('#backups').getByText('Backup made.').waitFor();
  const token = net.view()?.open.tokens[0] ?? assert.fail('No token');
  // Left where it was, at (20, 15) of 40, or put where the pointer is, at (25, 15) of 40.
  const places = [[10, 7], [10, 8], [12, 7], [13, 7], [12, 8], [13, 8]];
  assert.ok(places.some(([col, row]) => token.col === col && token.row === row), `it is at ${token.col}, ${token.row}`);
});

test('a player holds a token while the DM changes everything', async (t) => {
  const { server, browser, other, problems } = await setUp(t);
  const kira = await other.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const tom = await other.addToken({ text: 'Tom', at: { col: 20, row: 10 } });
  const mapId = other.view().open.id;
  const { page: table, problems: tableProblems } = await openTable(browser, server.url);
  const held = async (): Promise<boolean> => (await table.locator('.token.held').count()) > 0;
  const click = async (col: number, row: number): Promise<void> => {
    const { x, y } = sampleSquare(col, row);
    await table.mouse.click(x, y);
  };
  const place = (id: string) => other.view().open.tokens.find((x) => x.id === id) ?? assert.fail();

  // What does not touch this token leaves it in the hand.
  await click(10, 10);
  assert.equal(await held(), true);
  await other.must({ name: 'token.condition', tokenId: kira, condition: 'prone', on: true });
  await other.moveToken(tom, { col: 22, row: 12 });
  await other.areas('hide', [30, 0, 5, 5]);
  await other.areas('reveal', [30, 0, 5, 5]);
  await until(async () => (await table.locator('.token[data-label="Tom"]').getAttribute('data-col')) === '22', 'Tom');
  assert.equal(await held(), true);
  await click(12, 11);
  await until(() => place(kira).col === 12, 'the move');

  // The ground goes away in the middle of a drag: nothing moves.
  const { x, y } = sampleSquare(12, 11);
  await table.mouse.move(x, y);
  await table.mouse.down();
  await table.mouse.move(x + 200, y, { steps: 4 });
  assert.equal(await held(), true);
  await other.must({ name: 'map.grid', mapId, grid: sampleGrid(20), drawLines: true });
  await until(async () => !(await held()), 'the token to be let go');
  const before = [place(kira).col, place(kira).row];
  await table.mouse.up();
  await other.areas('reveal');
  await other.must({ name: 'map.grid', mapId, grid: sampleGrid(40), drawLines: true });
  await other.areas('reveal');
  assert.deepEqual(before, [6, 5]);

  await other.moveToken(kira, { col: 10, row: 10 });
  const backupId = await other.must({ name: 'backup.make' });
  await until(async () => (await table.locator('.token[data-label="Kira"]').getAttribute('data-col')) === '10', 'Kira');
  await pictureReady(table);
  await click(10, 10);
  assert.equal(await held(), true);
  await other.must({ name: 'backup.restore', backupId });
  await until(async () => !(await held()), 'the token to be let go by a restore');
  await pictureReady(table);
  await click(10, 10);
  await click(15, 10);
  await until(() => place(kira).col === 15, 'a move after the restore');
  assert.deepEqual([...problems, ...tableProblems], []);
});

test('back, reload and double presses do nothing twice and lose nothing', async (t) => {
  const { server, browser, page, other, problems } = await setUp(t);
  const maps = page.locator('#maps');
  await tab(page, 'Maps');
  await press(maps, 'Add map');
  const chooser = page.waitForEvent('filechooser');
  await press(maps, 'Upload a picture');
  await (await chooser).setFiles({ name: 'Cellar.png', mimeType: 'image/png', buffer: Buffer.from(blank) });
  await maps.getByRole('button', { name: 'Upload', exact: true }).dblclick();
  await page.locator('#grid-steps').getByRole('button', { name: 'Yes, match them' }).click();
  await page.reload();
  await page.locator('#viewport[data-picture="ready"]').waitFor();
  assert.equal(await page.locator('#grid-steps').isVisible(), false);
  await tab(page, 'Maps');
  await maps.getByText('Grid not set', { exact: true }).waitFor();
  assert.deepEqual(other.view().maps.map((m) => m.name), ['Sample map', 'Cellar']);

  await page.goto('about:blank');
  await other.waitFor((v) => v.otherDmCount === 0, 'the page gone');
  await page.goBack();
  await page.locator('#viewport[data-picture="ready"]').waitFor();
  await other.waitFor((v) => v.otherDmCount === 1, 'the page back');
  const { page: table } = await openTable(browser, server.url);
  await other.waitFor((v) => v.tableCount === 1, 'the table');
  await table.goto('about:blank');
  await other.waitFor((v) => v.tableCount === 0, 'the table gone');
  await table.goBack();
  await pictureReady(table);
  await other.waitFor((v) => v.tableCount === 1, 'the table back');

  await tab(page, 'Setup');
  const backups = page.locator('#backups');
  await backups.getByRole('button', { name: 'Make backup now' }).dblclick();
  await backups.getByText('Backup made.').waitFor();
  assert.equal(other.view().backups.length, 1);
  await backups.getByRole('button', { name: /^Restore / }).dblclick();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).dblclick();
  await backups.getByText('Backup restored.').waitFor();
  assert.equal(other.view().backups.length, 2, 'one more, from before the restore');
  assert.deepEqual(problems, []);
});
