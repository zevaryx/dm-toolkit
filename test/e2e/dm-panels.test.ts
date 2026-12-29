/** The Tokens and Maps tabs, uploads, grid steps, campaign and backups, in the real page. */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import { numberGrid } from '../../src/shared/grid.ts';
import type { Command, DmView } from '../../src/shared/protocol.ts';
import { wire } from './helpers.ts';
import type { Wire } from './helpers.ts';
import { CODE, openPage, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const SIZES = [['laptop', LAPTOP], ['phone', PHONE]] as const;
const MB = 1024 * 1024;

// Made before any server starts: it stops sharp from reading files in this process.
const pictures = await mkdtemp(join(tmpdir(), 'dmtk-panels-'));
after(() => rm(pictures, { recursive: true, force: true }));
const GRIDDED = join(pictures, 'Old_mine.png');
const SIZED = join(pictures, 'cave 30x22.png');
const LONG = join(pictures, 'long.png');
{
  const [w, h, cell, x0, y0] = [1900, 1400, 70, 23, 41];
  let d = '';
  for (let x = x0; x <= w; x += cell) d += `M${x} 0V${h}`;
  for (let y = y0; y <= h; y += cell) d += `M0 ${y}H${w}`;
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="#ccb"/><path d="${d}" stroke="#321" stroke-width="2"/></svg>`)).png().toFile(GRIDDED);
  const blank = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#786' } }).png();
  await blank(1500, 1100).toFile(SIZED);
  await blank(12001, 10).toFile(LONG);
}

for (const [how, options] of [['mouse', LAPTOP], ['touch', PHONE]] as const) {
  test(`${how}: a double press that hides a token with Shown to players does not show it again`, async (t) => {
    const d = await dm(t, options);
    await addToken(d, 'Player', 'Kira');
    await tab(d.page, 'Tokens');
    await press(d.tokens, /^Kira/);
    const toggle = d.tokens.getByRole('button', { name: 'Shown to players' });
    const box = await toggle.boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    if (how === 'touch') await d.page.touchscreen.tap(x, y);
    else await d.page.mouse.click(x, y);
    await d.tokens.getByRole('button', { name: 'Shown to players', pressed: false }).waitFor();
    await d.page.waitForTimeout(100);
    if (how === 'touch') await d.page.touchscreen.tap(x, y);
    else {
      await d.page.mouse.down({ clickCount: 2 });
      await d.page.mouse.up({ clickCount: 2 });
    }
    await d.page.waitForTimeout(200);
    assert.equal(d.wire.commands.filter((c) => c.name === 'token.shown').length, 1);
    assert.equal(d.view().open.tokens[0]?.shown, false);
    await d.page.waitForTimeout(400);
    await toggle.click();
    await until(() => d.view().open.tokens[0]?.shown === true, 'the token to be shown');
  });
}

interface FileData { name: string; mimeType: string; buffer: Buffer }
interface Dm {
  page: Page; wire: Wire; problems: string[];
  tokens: Locator; maps: Locator; steps: Locator; dialog: Locator;
  view(): DmView;
}

async function dm(t: TestContext, options: typeof LAPTOP | typeof PHONE, running?: Server): Promise<Dm & { server: Server }> {
  const server = running ?? await startServer(t);
  const browser = await startBrowser(t);
  let link: Wire | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    link = await wire(p);
  });
  await page.getByLabel('Join code').fill(CODE);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  const w: Wire = link ?? assert.fail('No connection');
  await until(() => w.view() !== null, 'the first view');
  return {
    server, page, wire: w, problems,
    tokens: page.locator('#tokens'), maps: page.locator('#maps'), steps: page.locator('#grid-steps'),
    dialog: page.getByRole('dialog'),
    view: () => w.view() ?? assert.fail('No view'),
  };
}

async function tab(page: Page, name: 'Map' | 'Tokens' | 'Maps' | 'Setup'): Promise<void> {
  await page.getByRole('tab', { name, exact: true })
    .or(page.locator('#tabs').getByRole('button', { name, exact: true })).first().click();
}

const press = (inside: Locator, name: string | RegExp): Promise<void> =>
  inside.getByRole('button', { name, exact: true }).click();
const field = (inside: Locator, name: string): Locator => inside.getByRole('textbox', { name, exact: true });
/** Some words are in the page more than once, of which one is shown. */
const seen = (inside: Locator | Page, text: string): Promise<void> =>
  inside.getByText(text).filter({ visible: true }).first().waitFor();
const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);

async function addToken(
  { page, tokens, wire: w }: Dm, kind: 'Player' | 'Monster', name: string, fill?: () => Promise<void>,
): Promise<void> {
  const before = w.view()?.open.tokens.length ?? 0;
  await tab(page, 'Tokens');
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: kind, exact: true }).check();
  await field(tokens, kind === 'Player' ? 'Name' : 'Private name').fill(name);
  await fill?.();
  await press(tokens, 'Add');
  await until(() => (w.view()?.open.tokens.length ?? 0) > before, 'the new token');
}

async function choose({ page, maps }: Dm, file: string | FileData): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await press(maps, 'Upload a picture');
  await (await chooser).setFiles(file);
}

async function upload(d: Dm, file: string): Promise<void> {
  await tab(d.page, 'Maps');
  await press(d.maps, 'Add map');
  await choose(d, file);
  await press(d.maps, 'Upload');
}

async function addStarter(d: Dm, name: string): Promise<void> {
  await tab(d.page, 'Maps');
  await press(d.maps, 'Add map');
  await press(d.maps, `Add ${name}`);
  await d.maps.getByText(`"${name}" was added.`, { exact: false }).waitFor();
}

/** Every control is big enough for a finger, and nothing sticks out of the page. */
async function checkLayout(page: Page, inside: Locator): Promise<void> {
  const small = await inside.evaluate((host) => [...host.querySelectorAll('button, select, input:not([type=checkbox], [type=radio], [type=file]), label:has(input)')]
    .map((e) => ({ text: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 43.9 || box.height < 43.9 || box.right > innerWidth + 0.5 || box.left < 0))
    .map(({ text, box }) => `${text} ${box.width} x ${box.height} at ${box.left}`));
  assert.deepEqual(small, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

for (const [size, options] of SIZES) {
  test(`${size}: tokens are added, and a monster's label is never filled in`, async (t) => {
    const d = await dm(t, options);
    const { page, tokens } = d;
    await tab(page, 'Tokens');
    await tokens.getByText('No tokens on this map. Add a player or a monster.').waitFor();
    await press(tokens, 'Add token');
    await checkLayout(page, tokens);
    await press(tokens, 'Add');
    await tokens.getByText('Enter a name.').waitFor();
    assert.equal(await focused(field(tokens, 'Name')), true);
    await press(tokens, 'Cancel');

    await addToken(d, 'Player', '  Kira ');
    await seen(page, 'Added. Drag it into place.');
    if (size === 'phone') await tokens.waitFor({ state: 'hidden' });

    await addToken(d, 'Monster', 'Goblin boss', async () => {
      await tokens.getByRole('radio', { name: 'Goblin', exact: true }).check();
      assert.equal(await field(tokens, 'Label players see').inputValue(), '');
      await field(tokens, 'How many').fill('2');
    });
    assert.deepEqual(d.view().open.tokens.map((x) => [x.name, x.label, x.shown, x.art]), [
      ['Kira', 'Kira', true, 'fighter'], ['Goblin boss 1', '', false, 'goblin'], ['Goblin boss 2', '', false, 'goblin'],
    ]);
    await tab(page, 'Tokens');
    await tokens.getByRole('button', { name: 'Goblin boss 1, Medium, Hidden from players' }).waitFor();
    await checkLayout(page, tokens);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: a token's details apply at once, names only on Save`, async (t) => {
    const d = await dm(t, options);
    const { page, tokens } = d;
    await addToken(d, 'Monster', 'Ogre');
    await tab(page, 'Tokens');
    await press(tokens, /^Ogre/);
    await checkLayout(page, tokens);
    await tokens.getByRole('checkbox', { name: 'Prone' }).check();
    await tokens.getByRole('checkbox', { name: 'Blinded' }).check();
    await press(tokens, 'Shown to players');
    await until(() => d.view().open.tokens[0]?.shown === true, 'the token to be shown');
    assert.deepEqual(d.view().open.tokens[0]?.conditions, ['blinded', 'prone']);

    await field(tokens, 'Label players see').fill('Big one');
    await tokens.getByRole('combobox', { name: 'Size' }).selectOption('large');
    // A view that comes in must not touch what is being typed.
    await tokens.getByRole('checkbox', { name: 'Prone' }).uncheck();
    await until(() => d.view().open.tokens[0]?.conditions.length === 1, 'the condition to go');
    assert.equal(await field(tokens, 'Label players see').inputValue(), 'Big one');
    assert.deepEqual([d.view().open.tokens[0]?.label, d.view().open.tokens[0]?.size], ['', 'medium']);
    await press(tokens, 'Save');
    await tokens.getByText('Saved.').waitFor();
    assert.deepEqual([d.view().open.tokens[0]?.label, d.view().open.tokens[0]?.size], ['Big one', 'large']);

    await press(tokens, 'Delete');
    await d.dialog.getByText('Delete Ogre?').waitFor();
    assert.equal(await focused(d.dialog.getByRole('button', { name: 'Keep' })), true);
    await page.keyboard.press('Escape');
    assert.equal(await focused(tokens.getByRole('button', { name: 'Delete' })), true);
    assert.equal(d.view().open.tokens.length, 1);
    await press(tokens, 'Delete');
    await press(d.dialog, 'Delete');
    await tokens.getByText('No tokens on this map.', { exact: false }).waitFor();
    assert.equal(await focused(tokens.getByRole('heading', { name: 'Tokens' })), true);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: the squares of an uploaded picture are matched`, async (t) => {
    const d = await dm(t, options);
    const { page, steps, maps } = d;
    await upload(d, GRIDDED);
    await steps.getByText('Does the picture have squares drawn on it?').waitFor();
    await maps.waitFor({ state: 'hidden' });
    await press(steps, 'Yes, match them');
    await steps.getByText('Put the box around 3 by 3 squares.').waitFor();
    await checkLayout(page, steps);

    const mark = (name: string): Locator => page.locator('svg').getByRole('button', { name });
    /** Dragged far to the top left, a mark stops at a known place. */
    const park = async (name: string): Promise<void> => {
      const place = async () => await mark(name).boundingBox() ?? assert.fail(`No ${name}`);
      // The view is set a moment after the step opens.
      let box = await place();
      for (let same = 0; same < 3; same += 1) {
        await page.waitForTimeout(50);
        const now = await place();
        if (now.x !== box.x || now.y !== box.y) same = -1;
        box = now;
      }
      // The handle is at the bottom, the cross at the top.
      assert.ok(box.height > 100, 'the handle is clear of the mark');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height - 25);
      await page.mouse.down();
      await page.mouse.move(-3000, -3000, { steps: 3 });
      await page.mouse.up();
    };
    await park('Top left mark');
    if (size === 'phone') {
      // With the pad only.
      await press(steps, 'Coarse');
      for (const name of ['Down right', 'Down right', 'Down', 'Down']) await press(steps, name);
      await press(steps, 'Coarse');
      for (const name of ['Down right', 'Right', 'Right']) await press(steps, name);
    } else {
      for (const key of ['Shift+ArrowRight', 'Shift+ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight',
        'Shift+ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowDown', 'ArrowDown']) {
        await mark('Top left mark').press(key);
      }
    }
    await park('Bottom right mark'); // 12 from the other
    for (const key of ['ArrowRight', 'ArrowDown']) {
      for (let i = 0; i < 19; i += 1) await mark('Bottom right mark').press(`Shift+${key}`);
      for (let i = 0; i < 8; i += 1) await mark('Bottom right mark').press(key);
    }
    await press(steps, 'Next');
    await steps.getByText('Put the mark where lines cross.').waitFor();
    await steps.getByText('26 across').waitFor();
    await steps.getByText('19 down').waitFor();
    await checkLayout(page, steps);
    await press(steps, 'One more across');
    await steps.getByText('The squares are not even. Check both marks.').waitFor();
    await press(steps, 'One fewer across');
    await press(steps, 'Next');
    await steps.getByText('28 x 21 squares').waitFor();
    assert.equal(await steps.getByRole('checkbox', { name: 'Draw grid lines at the table' }).isChecked(), false);
    await press(steps, 'Save');
    await maps.getByText('Grid saved.').waitFor();
    assert.deepEqual(d.view().open.play?.grid, { x0: -47, y0: -29, cellW: 70, cellH: 70, cols: 28, rows: 21 });
    assert.equal(d.view().open.play?.drawLines, false);
    await checkLayout(page, maps);
    assert.deepEqual(d.problems, []);
  });
}

test('what does not fit is refused in the page, next to its field', async (t) => {
  const d = await dm(t, LAPTOP);
  const { tokens, page } = d;
  await tab(page, 'Tokens');
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: 'Monster', exact: true }).check();
  await field(tokens, 'Private name').fill('Wolf');
  await field(tokens, 'How many').fill('21');
  await press(tokens, 'Add');
  await tokens.getByText('Enter a whole number from 1 to 20.').waitFor();
  await field(tokens, 'How many').fill('2');
  await field(tokens, 'Label players see').fill('Ten letter');
  await press(tokens, 'Add');
  await tokens.getByText('With numbers, the label can have at most 9 characters.').waitFor();
  assert.equal(await focused(field(tokens, 'Label players see')), true);
  assert.equal(d.wire.commands.some((c) => c.name === 'token.add'), false);

  await field(tokens, 'Label players see').fill('Wolf');
  d.wire.failNext('token.add', 'limit');
  await press(tokens, 'Add');
  await tokens.getByText('This map has 200 tokens. Delete some first.').waitFor();
  assert.equal(await field(tokens, 'Private name').inputValue(), 'Wolf');
  await press(tokens, 'Add');
  await until(() => d.view().open.tokens.length === 2, 'two wolves');
  assert.deepEqual(d.view().open.tokens.map((x) => x.label), ['Wolf 1', 'Wolf 2']);

  // With room on the map, the limit is the one of all players.
  await press(tokens, 'Add token');
  await tokens.getByRole('radio', { name: 'Player', exact: true }).check();
  await field(tokens, 'Name').fill('Tom');
  d.wire.failNext('token.add', 'limit');
  await press(tokens, 'Add');
  await tokens.getByText('There are 100 players. Delete some first.').waitFor();
});

test('a refused change is taken back, and typed text outlives a disconnect', async (t) => {
  const d = await dm(t, LAPTOP);
  const { tokens, page } = d;
  await addToken(d, 'Player', 'Tom');
  await press(tokens, /^Tom/);
  const prone = tokens.getByRole('checkbox', { name: 'Prone' });
  d.wire.failNext('token.condition', 'save-failed');
  await prone.click();
  await tokens.getByText('Changes cannot be saved.', { exact: false }).waitFor();
  assert.equal(await prone.isChecked(), false);
  d.wire.failNext('token.shown', 'stale');
  await press(tokens, 'Shown to players');
  await tokens.getByText('Not sent. Try again.').waitFor();
  assert.equal(await tokens.getByRole('button', { name: 'Shown to players' }).getAttribute('aria-pressed'), 'true');

  await field(tokens, 'Name').fill('Tomas');
  d.wire.down();
  await until(() => prone.isDisabled(), 'the controls to go off');
  await field(tokens, 'Name').press('End');
  await page.keyboard.type('z');
  d.wire.up();
  await until(() => prone.isEnabled(), 'the controls to come back', 20_000);
  assert.equal(await field(tokens, 'Name').inputValue(), 'Tomasz');
  await press(tokens, 'Save');
  await until(() => d.view().open.tokens[0]?.name === 'Tomasz', 'the new name');
});

test('a token or map deleted on another device closes what was open here', async (t) => {
  const d = await dm(t, LAPTOP);
  const other = await dm(t, LAPTOP, d.server);
  await addToken(d, 'Monster', 'Rat');
  await press(d.tokens, /^Rat/);
  await tab(other.page, 'Tokens');
  await press(other.tokens, /^Rat/);
  await press(other.tokens, 'Delete');
  await press(other.dialog, 'Delete');
  await d.tokens.getByText('This token was deleted.').waitFor();

  await upload(d, GRIDDED);
  await d.steps.getByText('Does the picture have squares drawn on it?').waitFor();
  await tab(other.page, 'Maps');
  await press(other.maps, 'More: Old mine');
  await press(other.maps, 'Delete: Old mine');
  await press(other.dialog, 'Delete');
  await d.maps.getByText('This map was deleted.').waitFor();
  await d.steps.waitFor({ state: 'hidden' });
});

test('players missing from a map are placed there, and one can be taken off', async (t) => {
  const d = await dm(t, PHONE);
  const { tokens, maps, page } = d;
  await addToken(d, 'Player', 'Kira');
  await addToken(d, 'Player', 'Tom');
  await addStarter(d, 'Cave');
  await press(maps, 'Open: Cave');
  await until(() => d.view().open.id !== d.view().tableView.mapId, 'the cave to open');
  await tab(page, 'Tokens');
  await tokens.getByText('Not on this map: Kira, Tom.').waitFor();
  await press(tokens, 'Place players here');
  await tokens.getByRole('button', { name: 'Kira, Medium, In a hidden area' }).click();
  await tokens.getByText('In a hidden area. Players will see it when the area is revealed.').waitFor();
  await press(tokens, 'Take off this map');
  await tokens.getByText('Not on this map: Kira.').waitFor();
  assert.equal(await focused(tokens.getByRole('heading', { name: 'Tokens' })), true);
});

test('the map list opens, shows, renames and deletes', async (t) => {
  const d = await dm(t, LAPTOP);
  const { maps, page, dialog } = d;
  await addStarter(d, 'Cave');
  assert.equal(d.view().open.id, d.view().tableView.mapId);
  await press(maps, 'More: Sample map');
  assert.equal(await maps.getByRole('button', { name: 'Delete: Sample map' }).isDisabled(), true);
  await seen(maps, 'Show another map at the table first.');
  assert.equal(await maps.getByRole('button', { name: 'Show at table: Sample map' }).isDisabled(), true);

  await press(maps, 'Open: Cave');
  await page.getByText('You are looking at "Cave". The table shows "Sample map".').waitFor();
  await press(maps, 'Show at table: Cave');
  await dialog.getByText('Show "Cave" at the table instead of "Sample map"? Nothing is revealed yet, so the table will be black.').waitFor();
  assert.equal(await focused(dialog.getByRole('button', { name: 'Not yet' })), true);
  await press(dialog, 'Not yet');
  assert.equal(await focused(maps.getByRole('button', { name: 'Show at table: Cave' })), true);
  await press(maps, 'Show at table: Cave');
  await press(dialog, 'Show');
  await maps.getByText('Everything on this map is hidden. Use Areas to reveal part of it.').waitFor();
  await press(maps, 'Show at table: Sample map');
  await dialog.getByText('880 of 880 squares are revealed.', { exact: false }).waitFor();
  await press(dialog, 'Show');
  await until(() => d.view().tableView.mapId !== d.view().open.id, 'the sample map at the table');

  await press(maps, 'More: Cave');
  await press(maps, 'Rename: Cave');
  await field(maps, 'Map name').fill(' ');
  await press(maps, 'Save');
  await maps.getByText('Enter a name.').waitFor();
  await field(maps, 'Map name').fill('Lair');
  await press(maps, 'Save');
  await press(maps, 'Delete: Lair');
  await dialog.getByText('Delete "Lair"? Its monsters and hidden areas are deleted too. This cannot be undone.').waitFor();
  await press(dialog, 'Delete');
  await maps.getByText('"Lair" deleted.').waitFor();
  assert.equal(await focused(maps.getByRole('heading', { name: 'Maps' })), true);
  assert.equal(d.view().maps.length, 1);
  await checkLayout(page, maps);
});

test('every reason to refuse an upload is explained', async (t) => {
  const d = await dm(t, PHONE);
  const { maps, page } = d;
  await tab(page, 'Maps');
  await press(maps, 'Add map');
  const png = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
  await choose(d, { name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('only some text here') });
  await maps.getByText('This file is not a PNG, JPEG or WebP picture.').waitFor();
  await choose(d, { name: 'big.png', mimeType: 'image/png', buffer: Buffer.concat([png, Buffer.alloc(41.5 * MB)]) });
  await maps.getByText('This file is 42 MB. The limit is 30 MB. Make it smaller and try again.').waitFor();
  assert.equal(await maps.getByRole('button', { name: 'Upload', exact: true }).isVisible(), false);

  const send = async (): Promise<void> => press(maps, 'Upload');
  await choose(d, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.concat([png, Buffer.alloc(500, 7)]) });
  await send();
  await maps.getByText('This picture could not be opened. Try saving it again as PNG or JPEG.').waitFor();
  await press(maps, 'Cancel');
  await choose(d, LONG);
  await send();
  await maps.getByText('This picture is 12001 x 10 pixels. The longest side can be 12000. Make it smaller and try again.').waitFor();

  const answers = [
    [422, { error: 'too-many-pixels', widthPx: 12000, heightPx: 12000 },
      'This picture has 144 million pixels. The limit is 100 million. Make it smaller and try again.'],
    [409, { error: 'limit' }, 'There are 100 maps. Delete one first.'],
    [0, {}, 'The upload stopped. Nothing was added. Try again.'],
  ] as const;
  for (const [status, body, text] of answers) {
    await page.route('**/api/maps?*', (route) => (status === 0 ? route.abort() : route.fulfill({ status, json: body })),
      { times: 1 });
    await send();
    await maps.getByText(text).waitFor();
  }
  assert.equal(await field(maps, 'Map name').inputValue(), 'long');
  assert.equal(d.view().maps.length, 1);
});

test('an upload shows its progress and can be cancelled', async (t) => {
  const d = await dm(t, LAPTOP);
  const { maps, page } = d;
  const network = await page.context().newCDPSession(page);
  await network.send('Network.enable');
  await network.send('Network.emulateNetworkConditions',
    { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 300_000 });
  const noise = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(3 * MB, 5)]);
  await tab(page, 'Maps');
  await press(maps, 'Add map');
  await choose(d, { name: 'Slow_one.png', mimeType: 'image/png', buffer: noise });
  assert.equal(await field(maps, 'Map name').inputValue(), 'Slow one');
  await press(maps, 'Upload');
  await maps.getByText(/^Uploading… [1-9]\d?%$/).waitFor();
  assert.ok(Number(await maps.getByRole('progressbar').getAttribute('value')) > 0);
  await press(maps, 'Cancel');
  await maps.getByRole('button', { name: 'Upload', exact: true }).waitFor();
  assert.equal(await field(maps, 'Map name').inputValue(), 'Slow one');
  assert.equal(d.view().maps.length, 1);
});

test('a size in the file name goes straight to Check, and Cancel leaves the grid unset', async (t) => {
  const d = await dm(t, PHONE);
  const { maps, steps, dialog } = d;
  await upload(d, SIZED);
  await steps.getByText('30 x 22 squares').waitFor();
  assert.equal(await steps.getByRole('checkbox', { name: 'Draw grid lines at the table' }).isChecked(), true);
  await press(steps, 'Cancel');
  await maps.getByText('Grid not set', { exact: true }).waitFor();
  assert.equal(await maps.getByRole('button', { name: 'Show at table: cave 30x22' }).isDisabled(), true);

  await press(maps, 'More: cave 30x22');
  await press(maps, 'Grid: cave 30x22');
  await press(steps, 'Back');
  const across = field(steps, 'Squares across');
  assert.equal(await across.inputValue(), '30');
  for (const wrong of ['', '0', '201', '7.5']) {
    await across.fill(wrong);
    await press(steps, 'Next');
    await steps.getByText('Enter a whole number from 1 to 200.').waitFor();
    assert.equal(await focused(across), true);
  }
  await across.fill('15');
  await steps.getByText('15 x 11 squares, 15 x 11 inches at the table.').waitFor();
  await press(steps, 'Next');

  // The steps outlive a lost connection and a failed save.
  d.wire.down();
  await until(() => steps.getByRole('button', { name: 'Save' }).isDisabled(), 'Save to go off');
  d.wire.up();
  await until(() => steps.getByRole('button', { name: 'Save' }).isEnabled(), 'Save to come back', 20_000);
  await seen(steps, '15 x 11 squares');
  d.wire.failNext('map.grid', 'save-failed');
  await press(steps, 'Save');
  await steps.getByText('Could not save. Your changes are still here. Try again.').waitFor();
  await press(steps, 'Save');
  await maps.getByText('Grid saved.').waitFor();
  assert.deepEqual([d.view().open.play?.grid.cols, d.view().open.play?.drawLines], [15, true]);

  // The sample map is revealed, so a new grid asks first.
  await press(maps, 'More: Sample map');
  await press(maps, 'Grid: Sample map');
  await steps.getByText('40 x 22 squares').waitFor();
  await press(steps, 'Back');
  await press(steps, 'No, or I know how many');
  await field(steps, 'Squares across').fill('20');
  await press(steps, 'Next');
  await press(steps, 'Save');
  await dialog.getByText('Change the grid? The whole map will be hidden again.').waitFor();
  await press(dialog, 'Keep');
  await press(steps, 'Save');
  await press(dialog, 'Change');
  await maps.getByText('Grid saved.').waitFor();
  assert.equal(d.view().maps.find((m) => m.name === 'Sample map')?.revealedCount, 0);
  assert.deepEqual(d.problems, []);
});

test('the edition is saved, and a backup brings a deleted token back', async (t) => {
  const d = await dm(t, LAPTOP);
  const { page, dialog } = d;
  const campaign = page.locator('#campaign');
  const backups = page.locator('#backups');
  await addToken(d, 'Player', 'Kira');
  await tab(page, 'Setup');
  await campaign.getByRole('radio', { name: '2014' }).check();
  await until(() => d.view().campaign.edition === '2014', 'the edition');
  await backups.getByText('No backups yet. One is made before every update.').waitFor();
  d.wire.failNext('backup.make', 'save-failed');
  await press(backups, 'Make backup now');
  await backups.getByText('Could not make a backup. Check the free disk space on the computer running the app.').waitFor();
  await press(backups, 'Make backup now');
  await backups.getByText('Backup made.').waitFor();
  await backups.getByText('Made by you').waitFor();

  await tab(page, 'Tokens');
  await press(d.tokens, /^Kira/);
  await press(d.tokens, 'Delete');
  await dialog.getByText('Delete Kira from every map?').waitFor();
  await press(dialog, 'Delete');
  await until(() => d.view().open.tokens.length === 0, 'the token to go');

  await tab(page, 'Setup');
  const restore = backups.getByRole('button', { name: /^Restore \d+ \w+, \d\d:\d\d$/ }).last();
  d.wire.failNext('backup.restore', 'save-failed');
  await restore.click();
  await dialog.getByText(/^Go back to \d+ \w+, \d\d:\d\d\? Maps, tokens, characters, hit points, notes, the fight, handouts, scenes, hidden areas and sound pack switches return to that time/).waitFor();
  assert.equal(await focused(dialog.getByRole('button', { name: 'Keep current' })), true);
  await press(dialog, 'Restore');
  await backups.getByText('Could not restore. Nothing was changed.').waitFor();
  d.wire.hold('backup.restore');
  await restore.click();
  await press(dialog, 'Restore');
  await backups.getByText('Restoring…').waitFor();
  d.wire.release();
  await backups.getByText('Backup restored.').waitFor();
  assert.equal(d.view().open.tokens[0]?.name, 'Kira');
  await backups.getByText('Before restore').waitFor();
  await checkLayout(page, page.locator('#setup'));
});

test('a locked table view turns off what would change it, and says why', async (t) => {
  const d = await dm(t, LAPTOP);
  await addStarter(d, 'Cave');
  // The lock belongs to the Table tool, so another device sets it by hand.
  await d.page.evaluate(() => new Promise<void>((resolve) => {
    const socket = new WebSocket(`${location.origin.replace('http', 'ws')}/ws?role=dm&client=lock-tester-0001`);
    socket.onmessage = (e) => {
      const message: unknown = JSON.parse(String(e.data));
      if (typeof message === 'object' && message && 't' in message && message.t === 'view') {
        socket.send(JSON.stringify({ t: 'cmd', id: 1, cmd: { name: 'table.lock', locked: true } }));
        socket.onmessage = null;
        setTimeout(() => {
          socket.close();
          resolve();
        }, 300);
      }
    };
  }));
  await until(() => d.view().tableView.locked, 'the lock');
  assert.equal(await d.maps.getByRole('button', { name: 'Show at table: Cave' }).isDisabled(), true);
  await d.maps.getByText('Show at table is off. Unlock the table view first.').waitFor();
  await press(d.maps, 'More: Sample map');
  assert.equal(await d.maps.getByRole('button', { name: 'Grid: Sample map' }).isDisabled(), true);
  assert.equal(await d.maps.getByRole('button', { name: 'Open: Cave' }).isEnabled(), true);
});

for (const [size, options] of SIZES) {
  test(`${size}: no field is under the Add button when it gets the focus`, async (t) => {
    const { page, tokens } = await dm(t, options);
    await tab(page, 'Tokens');
    await press(tokens, 'Add token');
    await tokens.getByRole('radio', { name: 'Monster', exact: true }).check();
    await press(tokens, 'Add');
    await tokens.getByText('Enter a name.').first().waitFor();
    await tokens.getByRole('radio', { name: 'Monster', exact: true }).focus();
    const covered: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const found = await tokens.evaluate((host) => {
        const at = document.activeElement;
        const footer = host.querySelector('.pn-footer');
        if (!at || !footer || !host.contains(at) || footer.contains(at)) return null;
        const over = at.getBoundingClientRect().bottom - footer.getBoundingClientRect().top;
        return over > 0 ? `${at.getAttribute('aria-label') ?? at.id}: ${over}` : '';
      });
      if (found === null) break;
      if (found) covered.push(found);
    }
    assert.deepEqual(covered, []);
  });
}

test('Add token starts empty again, in the form for the other kind too', async (t) => {
  const d = await dm(t, LAPTOP);
  const { tokens, page } = d;
  await tab(page, 'Tokens');
  await press(tokens, 'Add token');
  const kind = (name: string): Locator => tokens.getByRole('radio', { name, exact: true });
  await kind('Monster').check();
  await field(tokens, 'Private name').fill('Wolf');
  await kind('Player').check();
  await press(tokens, 'Cancel');
  await press(tokens, 'Add token');
  assert.equal(await kind('Player').isChecked(), true);
  await kind('Monster').check();
  assert.equal(await field(tokens, 'Private name').inputValue(), '');
});

test('names are limited in characters, and what was put in last is cut', async (t) => {
  const { page, tokens } = await dm(t, LAPTOP);
  await tab(page, 'Tokens');
  await press(tokens, 'Add token');
  const name = field(tokens, 'Name');
  await name.fill('🐉'.repeat(14));
  assert.equal(await name.inputValue(), '🐉'.repeat(12));
  await name.fill('Kira of Oaks');
  await name.press('Home');
  await page.keyboard.insertText('🐉');
  assert.equal(await name.inputValue(), 'Kira of Oaks');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText('🐉🐉');
  assert.equal(await name.inputValue(), '🐉ira of Oaks');
});

test('players who do not fit the map are named', async (t) => {
  const d = await dm(t, LAPTOP);
  const { tokens, page } = d;
  const must = async (cmd: Command): Promise<string> => {
    const result = await d.wire.inject(cmd);
    return result.ok ? result.id ?? '' : assert.fail(`${cmd.name}: ${result.error}`);
  };
  const mapId = d.view().open.id;
  for (const [text, size] of [['Tom', 'medium'], ['Kira', 'gargantuan']] as const) {
    await must({ name: 'token.add', mapId, kind: 'player', art: 'fighter', text, label: '', size, count: 1, near: { col: 5, row: 5 }, hp: null, rules: null, player: null });
  }
  const small = await must({ name: 'map.starter', starterId: 'cave' });
  await until(() => d.view().maps.some((m) => m.id === small), 'the cave');
  const cave = d.view().maps.find((m) => m.id === small) ?? assert.fail();
  const grid = numberGrid({ w: cave.widthPx, h: cave.heightPx }, 3) ?? assert.fail('No grid');
  await must({ name: 'map.grid', mapId: small, grid, drawLines: true });
  await tab(page, 'Maps');
  await press(d.maps, 'Open: Cave');
  await until(() => d.view().open.id === small, 'the cave to open');
  await tab(page, 'Tokens');
  await tokens.getByText('Not on this map: Tom, Kira.').waitFor();
  await press(tokens, 'Place players here');
  await tokens.getByText('Placed on this map: Tom. Too big for this map: Kira.').waitFor();
  await press(tokens, 'Place players here');
  await tokens.getByText('Too big for this map: Kira.', { exact: true }).waitFor();
});

test('a count of squares that was pressed past its limit comes back at once', async (t) => {
  const { page, maps, steps } = await dm(t, LAPTOP);
  await tab(page, 'Maps');
  await press(maps, 'More: Sample map');
  await press(maps, 'Grid: Sample map');
  await press(steps, 'Back');
  await press(steps, 'Yes, match them');
  await press(steps, 'Next');
  const down = steps.locator('.pn-count-value').last();
  await down.waitFor();
  const count = Number.parseInt(await down.innerText(), 10);
  for (let i = 0; i < count + 3; i += 1) await press(steps, 'One fewer down');
  assert.equal(await down.innerText(), '1 down');
  await press(steps, 'One more down');
  assert.equal(await down.innerText(), '2 down');
});

test('saving asks first when another device has changed the grid meanwhile', async (t) => {
  const d = await dm(t, LAPTOP);
  const { page, maps, steps, dialog } = d;
  const other = await startDmClient(t, d.server.url);
  await tab(page, 'Maps');
  await press(maps, 'More: Sample map');
  await press(maps, 'Grid: Sample map');
  await steps.getByText('40 x 22 squares').waitFor();
  const [map] = other.view().maps;
  const grid = numberGrid({ w: map?.widthPx ?? 0, h: map?.heightPx ?? 0 }, 20) ?? assert.fail('No grid');
  await other.must({ name: 'map.grid', mapId: map?.id ?? '', grid, drawLines: true });
  await other.areas('reveal');
  await until(() => (d.view().maps[0]?.revealedCount ?? 0) > 0 && d.view().open.play?.grid.cols === 20, 'the other grid');
  await press(steps, 'Save');
  await dialog.getByText('Change the grid? The whole map will be hidden again.').waitFor();
  await press(dialog, 'Keep');
  assert.equal(d.view().open.play?.grid.cols, 20);
});

test('a held Enter on Shown to players hides a token once', async (t) => {
  const d = await dm(t, LAPTOP);
  await addToken(d, 'Player', 'Kira');
  await press(d.tokens, /^Kira/);
  await d.tokens.getByRole('button', { name: 'Shown to players' }).focus();
  await d.page.keyboard.down('Enter');
  await until(() => d.view().open.tokens[0]?.shown === false, 'the token to be hidden');
  for (let i = 0; i < 4; i += 1) {
    await d.page.keyboard.down('Enter');
    await d.page.waitForTimeout(50);
  }
  await d.page.keyboard.up('Enter');
  assert.equal(d.wire.commands.filter((c) => c.name === 'token.shown').length, 1);
  assert.equal(d.view().open.tokens[0]?.shown, false);
});
