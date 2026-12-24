/**
 * One practice combat, as a DM and players would do it: a laptop, a phone and the table page, all in
 * real browsers, on an uploaded picture. The app is killed in the middle and started again.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BrowserContextOptions, Locator, Page } from 'playwright';
import sharp from 'sharp';
import { buildWeb } from '../../scripts/build.ts';
import type { DmToken, DmView, ServerMessage } from '../../src/shared/protocol.ts';
import { brightnessAt, joinAsDm, openPage, openTable, pictureReady, sleep, startBrowser, tempDir, until } from './real-helpers.ts';
import type { Opened } from './real-helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
/** The squares drawn on the picture. The thin strip around them is cut off. */
const DRAWN = { x0: 5, y0: 4, cell: 64, cols: 24, rows: 14 };
const PICTURE = { w: 1546, h: 904 };

async function drawPicture(): Promise<Buffer> {
  const { x0, y0, cell, cols, rows } = DRAWN;
  let d = '';
  for (let col = 0; col <= cols; col += 1) d += `M${x0 + col * cell} 0V${PICTURE.h}`;
  for (let row = 0; row <= rows; row += 1) d += `M0 ${y0 + row * cell}H${PICTURE.w}`;
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${PICTURE.w}" height="${PICTURE.h}">
    <rect width="100%" height="100%" fill="#cdb"/><path d="${d}" stroke="#321" stroke-width="2"/></svg>`)).png().toBuffer();
}

interface Running { child: ChildProcess; port: number }

async function startApp(t: TestContext, dataDir: string, webDir: string, port = 0): Promise<Running> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
    fileURLToPath(new URL('./app-child.ts', import.meta.url)), dataDir, webDir, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  assert.ok(child.stdout);
  const [line] = await once(child.stdout, 'data');
  return { child, port: Number(String(line)) };
}

interface Dm extends Opened { view(): DmView }

async function openDm(browser: Parameters<typeof openPage>[0], url: string, options: BrowserContextOptions): Promise<Dm> {
  let view: DmView | null = null;
  const opened = await openPage(browser, url, options, async (page) => {
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload)) as ServerMessage;
      if (message.t === 'view' && message.view.role === 'dm') view = message.view;
    }));
  });
  await joinAsDm(opened.page);
  return { ...opened, view: () => view ?? assert.fail('No view') };
}

const tab = (page: Page, name: string): Promise<void> =>
  page.locator('#tabs').getByRole('button', { name, exact: true }).click();
const tool = (page: Page, name: string): Promise<void> =>
  page.getByRole('group', { name: 'Tools' }).getByRole('button', { name }).click();
const press = (inside: Locator, name: string | RegExp): Promise<void> => inside.getByRole('button', { name, exact: true }).click();
const bar = (page: Page): Locator => page.locator('#action-bar');
const named = (dm: Dm, name: string): DmToken =>
  dm.view().open.tokens.find((x) => x.name === name) ?? assert.fail(`No ${name}`);
const at = ({ col, row }: { col: number; row: number }): string => `${col},${row}`;

/** The middle of a square of the drawn grid, on a DM page. */
async function onDm(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const box = await page.locator('#map-image').boundingBox() ?? assert.fail('No map');
  const zoom = box.width / PICTURE.w;
  return { x: box.x + (DRAWN.x0 + (col + 0.5) * DRAWN.cell) * zoom, y: box.y + (DRAWN.y0 + (row + 0.5) * DRAWN.cell) * zoom };
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}
/** On the projector: 40 px per inch, with the map in the middle. */
const onTable = (col: number, row: number): { x: number; y: number } => ({ x: 960 + (col - 11.5) * 40, y: 540 + (row - 6.5) * 40 });

test('a practice combat, from the upload to going back to a backup, with a kill -9 in the middle', { timeout: 120_000 }, async (t) => {
  const file = { name: 'Old mine.png', mimeType: 'image/png', buffer: await drawPicture() };
  const root = await tempDir(t, 'combat');
  await cp(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
  await buildWeb(root);
  const [dataDir, webDir] = [join(root, 'data'), join(root, 'dist', 'web')];
  let app = await startApp(t, dataDir, webDir);
  const url = `http://127.0.0.1:${app.port}`;
  const browser = await startBrowser(t);
  const { page: table, problems: tableProblems } = await openTable(browser, url);
  const laptop = await openDm(browser, url, LAPTOP);
  const phone = await openDm(browser, url, PHONE);
  const { page } = laptop;
  const token = (label: string): Locator => table.locator(`.token[data-label="${label}"]`);
  const tokenAt = async (label: string): Promise<string> =>
    `${await token(label).getAttribute('data-col')},${await token(label).getAttribute('data-row')}`;
  const isDark = async (col: number, row: number): Promise<boolean> => (await brightnessAt(table, onTable(col, row))) < 3;

  // ---- The map: upload, match the drawn squares, show it
  const maps = page.locator('#maps');
  const steps = page.locator('#grid-steps');
  await tab(page, 'Maps');
  await press(maps, 'Add map');
  const chooser = page.waitForEvent('filechooser');
  await press(maps, 'Upload a picture');
  await (await chooser).setFiles(file);
  await press(maps, 'Upload');
  await press(steps, 'Yes, match them');
  const mark = (name: string): Locator => page.locator('svg').getByRole('button', { name });
  /** With the keys a mark can be put on a known place: it stops at the edge of the picture. */
  async function keys(name: string, list: [key: string, times: number][]): Promise<void> {
    await mark(name).focus();
    for (const [key, times] of list) for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
  }
  await steps.getByText('Put the box around 3 by 3 squares.').waitFor();
  await keys('Top left mark', [['Shift+ArrowLeft', 20], ['Shift+ArrowUp', 20], ['ArrowRight', DRAWN.x0], ['ArrowDown', DRAWN.y0]]);
  // It stops 12 pixels right of and below the other one; 3 squares are 192.
  await keys('Bottom right mark', [['Shift+ArrowLeft', 45], ['Shift+ArrowUp', 45], ['Shift+ArrowRight', 18], ['Shift+ArrowDown', 18]]);
  await press(steps, 'Next');
  await steps.getByText('24 across').waitFor();
  await steps.getByText('14 down').waitFor();
  await press(steps, 'Next');
  await steps.getByText('24 x 14 squares').waitFor();
  await press(steps, 'Save');
  await maps.getByText('Grid saved.').waitFor();
  assert.deepEqual(laptop.view().open.play?.grid, { x0: 5, y0: 4, cellW: 64, cellH: 64, cols: 24, rows: 14 });
  await press(maps, 'Show at table: Old mine');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Nothing is revealed yet, so the table will be black.').waitFor();
  await press(dialog, 'Show');
  await until(() => isDark(3, 3), 'a black table');
  assert.equal(await table.locator('.token').count(), 0);

  // ---- Three players from the phone, five monsters from the laptop
  await tab(phone.page, 'Maps');
  await press(phone.page.locator('#maps'), 'Open: Old mine');
  await until(() => phone.view().open.id === laptop.view().open.id, 'the map on the phone');
  for (const name of ['Kira', 'Tom', 'Zoë']) {
    const tokens = phone.page.locator('#tokens');
    await tab(phone.page, 'Tokens');
    await press(tokens, 'Add token');
    await tokens.getByRole('radio', { name: 'Player', exact: true }).check();
    await tokens.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
    await press(tokens, 'Add');
    await until(() => phone.view().open.tokens.some((x) => x.name === name), name);
  }
  const tokens = page.locator('#tokens');
  await tab(page, 'Tokens');
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: 'Monster', exact: true }).check();
  await tokens.getByRole('textbox', { name: 'Private name' }).fill('Ambusher');
  await tokens.getByRole('textbox', { name: 'Label players see' }).fill('Goblin');
  await tokens.getByRole('textbox', { name: 'How many' }).or(tokens.getByRole('spinbutton', { name: 'How many' })).fill('5');
  await press(tokens, 'Add');
  await until(() => laptop.view().open.tokens.length === 8, 'eight tokens');

  const starts: Record<string, [number, number]> = {
    Kira: [2, 2], Tom: [3, 4], 'Zoë': [5, 3],
    'Ambusher 1': [15, 8], 'Ambusher 2': [17, 8], 'Ambusher 3': [19, 10], 'Ambusher 4': [16, 11], 'Ambusher 5': [21, 12],
  };
  for (const [name, [col, row]] of Object.entries(starts)) {
    const { col: c, row: r } = named(laptop, name);
    const [from, to] = [await onDm(page, c, r), await onDm(page, col, row)];
    await page.mouse.click(from.x, from.y);
    await bar(page).getByText(`${name}. Tap a square.`).waitFor();
    await page.mouse.click(to.x, to.y);
    await until(() => at(named(laptop, name)) === `${col},${row}`, `${name} in place`);
    await page.keyboard.press('Escape');
  }
  assert.equal(await table.locator('.token').count(), 0, 'nothing is revealed');

  // ---- Reveal the first room
  async function area(box: [number, number, number, number], action: 'Reveal' | 'Hide'): Promise<void> {
    await tool(page, 'Areas');
    const before = laptop.view().open.play?.revealed;
    await drag(page, await onDm(page, box[0], box[1]), await onDm(page, box[2], box[3]));
    await press(bar(page), action);
    await until(() => laptop.view().open.play?.revealed !== before, action);
  }
  await area([1, 1, 7, 5], 'Reveal');
  await until(async () => (await table.locator('.token').count()) === 3, 'three players');
  await pictureReady(table);
  await until(async () => !(await isDark(6, 5)), 'the first room');
  assert.equal(await isDark(8, 5), true);
  assert.equal(await isDark(16, 9), true);

  // ---- Players move with the mouse: click and click, drag, and into the dark
  const click = async (col: number, row: number): Promise<void> => {
    const { x, y } = onTable(col, row);
    await table.mouse.click(x, y);
  };
  await click(2, 2);
  await click(6, 2);
  await until(() => at(named(laptop, 'Kira')) === '6,2', 'Kira on the laptop');
  await drag(table, onTable(3, 4), onTable(7, 4));
  await until(() => at(named(phone, 'Tom')) === '7,4', 'Tom on the phone');
  await click(5, 3);
  await click(9, 3);
  await table.locator('#message-top').getByText('Cannot move there. Ask the DM.').waitFor();
  await until(async () => (await tokenAt('Zoë')) === '5,3', 'Zoë to go back');

  // ---- The second room, and three of the five come out
  await area([8, 4, 13, 4], 'Reveal');
  await area([14, 7, 22, 12], 'Reveal');
  await pictureReady(table);
  assert.equal(await table.locator('.token').count(), 3, 'monsters are still hidden');
  assert.equal((await table.content()).includes('Goblin'), false);
  await tool(page, 'Move');
  for (const name of ['Ambusher 1', 'Ambusher 2', 'Ambusher 3']) {
    const { x, y } = await onDm(page, ...starts[name] ?? assert.fail());
    await page.mouse.click(x, y);
    await press(bar(page), 'Show to players');
    await bar(page).getByText(`${name} is now shown to players.`).waitFor();
    await page.keyboard.press('Escape');
  }
  await until(async () => (await table.locator('.token').count()) === 6, 'three goblins');
  assert.equal((await table.content()).includes('Ambusher'), false);

  // ---- Conditions from the phone, a measurement from the laptop
  await tab(phone.page, 'Tokens');
  await press(phone.page.locator('#tokens'), /^Ambusher 2/);
  await phone.page.locator('#tokens').getByRole('checkbox', { name: 'Prone' }).check();
  await table.getByRole('img', { name: 'Goblin 2, monster, Prone' }).waitFor();
  await tool(page, 'Measure');
  await drag(page, await onDm(page, 7, 4), await onDm(page, 15, 8));
  await bar(page).getByText('40 ft, 8 squares').waitFor();
  assert.equal(await table.locator('#measure').isVisible(), false);
  await bar(page).getByRole('checkbox', { name: 'Show at the table' }).check();
  await table.locator('#measure').getByText('40 ft').first().waitFor();
  await tool(page, 'Move');
  await table.locator('#measure').waitFor({ state: 'hidden' });

  // ---- A backup, to go back to later
  await tab(phone.page, 'Setup');
  await press(phone.page.locator('#backups'), 'Make backup now');
  await phone.page.locator('#backups').getByText('Backup made.').waitFor();
  const kept = laptop.view().open.tokens;

  // ---- Hide the room Zoë stands in, and bring it back
  await area([4, 2, 5, 3], 'Hide');
  await token('Zoë').waitFor({ state: 'detached' });
  await until(() => isDark(5, 3), 'the hide');
  assert.equal(await token('Kira').count(), 1);
  await until(() => named(laptop, 'Zoë').inHiddenArea === true, 'the hide on the laptop');
  await sleep(600); // a press that reveals is ignored just after an answer
  await press(bar(page), 'Undo hide');
  await token('Zoë').waitFor();
  assert.equal(await tokenAt('Zoë'), '5,3');

  // ---- Lock the view
  await tool(page, 'Table');
  await press(bar(page), 'Lock table view');
  await phone.page.locator('#table-locked').waitFor();
  await until(() => page.getByRole('button', { name: 'Larger squares' }).isDisabled(), 'the lock on the laptop');

  // ---- kill -9 right after a move and a condition were accepted
  await click(6, 2);
  await click(11, 4);
  await until(() => at(named(laptop, 'Kira')) === '11,4', 'the last move');
  const before = laptop.view();
  app.child.kill('SIGKILL');
  await once(app.child, 'exit');
  await page.locator('#status-text').getByText(/onnect/).waitFor();
  app = await startApp(t, dataDir, webDir, app.port);
  for (const [name, dm] of Object.entries({ laptop, phone })) {
    await until(() => dm.view() !== before && dm.view().tableCount === 1 && dm.view().otherDmCount === 1, `the ${name} and the table back`, 20_000);
    assert.equal(await dm.page.getByLabel('Join code').isVisible(), false);
  }
  await until(() => laptop.view().open.id === before.open.id, 'the same map');
  assert.deepEqual(laptop.view().open.tokens, before.open.tokens);
  assert.deepEqual(laptop.view().open.play, before.open.play);
  assert.deepEqual({ ...laptop.view().tableView, following: '' }, { ...before.tableView, following: '' });
  assert.equal(laptop.view().tableView.locked, true);
  await pictureReady(table);
  assert.equal(await tokenAt('Kira'), '11,4');
  assert.equal(await isDark(6, 4), false);
  assert.equal(await isDark(0, 0), true);

  // ---- The fight goes on
  await click(11, 4);
  await click(14, 8);
  await until(() => at(named(laptop, 'Kira')) === '14,8', 'a move after the restart');
  await tool(page, 'Move');
  await tab(page, 'Tokens');
  await press(tokens, /^Ambusher 1/);
  await press(tokens, 'Delete');
  await press(dialog, 'Delete');
  await token('Goblin 1').waitFor({ state: 'detached' });

  // ---- Back to the backup: first unlock
  await tab(page, 'Setup');
  const backups = page.locator('#backups');
  const restore = backups.getByRole('button', { name: /^Restore / }).first();
  await until(() => restore.isDisabled(), 'no restore while locked');
  await tool(page, 'Table');
  await press(bar(page), 'Lock table view');
  await until(() => restore.isEnabled(), 'restore');
  await restore.click();
  await press(dialog, 'Restore');
  await backups.getByText('Backup restored.').waitFor();
  assert.deepEqual(laptop.view().open.tokens, kept);
  await token('Goblin 1').waitFor();
  await pictureReady(table);
  assert.equal(await tokenAt('Kira'), '6,2');
  await click(6, 2);
  await click(2, 5);
  await until(() => at(named(phone, 'Kira')) === '2,5', 'a move after the restore');

  assert.deepEqual([...laptop.problems, ...phone.problems, ...tableProblems], []);
});
