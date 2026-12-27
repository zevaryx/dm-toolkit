/** The small screens of src/web/dm/sheet.ts in the real page, with a content of the test's own. */
import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Page } from 'playwright';
import { buildWeb } from '../../scripts/build.ts';
import { joinAsDm, openPage, startBrowser, startServer, tempDir } from './real-helpers.ts';

const DM_FOLDER = fileURLToPath(new URL('../../src/web/dm', import.meta.url));
const LAPTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };

/** Stands in for note-sheet.ts. Every close is counted on the root element. */
const CONTENT = `
import { openSheet } from './sheet.ts';
import { h, pressButton } from './panel-ui.ts';
let closes = 0;
export function createNoteSheet() {
  const open = (title) => {
    const box = h('textarea', { 'aria-label': 'Text' });
    const sheet = openSheet({
      title,
      content: h('div', {}, box, pressButton('Rename', {}, () => sheet.setTitle('Note: Mine')),
        pressButton('Other', {}, () => open('Note: Other')), pressButton('Done', {}, () => sheet.close()),
        h('div', { id: 'tall' })),
      onClose: () => (document.documentElement.dataset.closes = String(++closes)),
    });
  };
  return { open: () => open('Note: Cave'), connected() {}, signedOut() {}, forget() {}, unsaved: () => false };
}`;

/** The page with that content, opened by the map's note button, which is shown for it. */
async function setUp(t: TestContext, options: typeof LAPTOP | typeof PHONE): Promise<{ page: Page; problems: string[] }> {
  const server = await startServer(t);
  const root = await tempDir(t, 'sheet');
  await cp(fileURLToPath(new URL('../../src', import.meta.url)), join(root, 'src'), { recursive: true });
  const buildId = await buildWeb(root); // the same as the server's, or the page would load itself again
  const { outputFiles: [script] } = await build({
    entryPoints: [join(DM_FOLDER, 'main.ts')], bundle: true, write: false, format: 'esm', target: 'es2022',
    define: { __BUILD__: JSON.stringify(buildId) },
    plugins: [{
      name: 'content',
      setup: (b) => b.onLoad({ filter: /[\\/]note-sheet\.ts$/ }, () => ({ contents: CONTENT, loader: 'js', resolveDir: DM_FOLDER })),
    }],
  });
  assert.ok(script);
  const opened = await openPage(await startBrowser(t), server.url, options, async (page) => {
    await page.route('**/web/dm.js', (route) => route.fulfill({ contentType: 'text/javascript', body: script.text }));
  });
  await joinAsDm(opened.page);
  await opened.page.locator('#viewport[data-picture="ready"]').waitFor();
  await opened.page.locator('#map-note').evaluate((b) => {
    b.removeAttribute('hidden');
    b.style.cssText = 'position: absolute; top: 12px; right: 12px; z-index: 3';
  });
  return opened;
}

const closes = (page: Page): Promise<number> => page.evaluate(() => Number(document.documentElement.dataset['closes'] ?? 0));
const focusedId = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id ?? '');
async function open(page: Page): Promise<void> {
  await page.locator('#map-note').press('Enter');
  await page.getByRole('heading', { name: 'Note: Cave' }).waitFor();
}

test('phone: a dialog from the bottom that keeps the focus and gives it back', async (t) => {
  const { page, problems } = await setUp(t, PHONE);
  const dialog = page.getByRole('dialog', { name: 'Note: Cave' });
  await open(page);
  await dialog.waitFor();
  assert.equal(await focusedId(page), 'sheet-title');
  const box = await dialog.boundingBox();
  assert.ok(box && box.x === 0 && box.width === 390 && Math.abs(box.y + box.height - 664) < 1, JSON.stringify(box));

  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press(key);
      // Between two rounds the focus may be with the browser itself.
      assert.ok(await page.evaluate(() => document.activeElement === document.body
        || document.querySelector('#sheet-dialog')?.contains(document.activeElement)), `${key} ${i}`);
    }
  }

  const areas = page.locator('#tools [data-tool="areas"]');
  await areas.dispatchEvent('click');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual([await focusedId(page), await closes(page)], ['map-note', 1]);
  assert.equal(await areas.getAttribute('aria-pressed'), 'true', 'that Esc was not for the map');

  await open(page);
  await page.touchscreen.tap(200, 20);
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual([await focusedId(page), await closes(page)], ['map-note', 2]);

  await open(page);
  await dialog.getByRole('button', { name: 'Close' }).tap();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual([await focusedId(page), await closes(page)], ['map-note', 3]);
  assert.deepEqual(problems, []);
});

test('phone: a drag that starts in the sheet does not close it, and a tall one scrolls', async (t) => {
  const { page } = await setUp(t, PHONE);
  const dialog = page.getByRole('dialog', { name: 'Note: Cave' });
  await open(page);
  const box = await dialog.boundingBox();
  assert.ok(box);
  await page.mouse.move(200, box.y + box.height - 8);
  await page.mouse.down();
  await page.mouse.move(200, 10);
  await page.mouse.up();
  assert.ok(await dialog.isVisible());
  assert.equal(await closes(page), 0);

  await page.locator('#tall').evaluate((e) => (e.style.height = '2000px'));
  const tall = await dialog.boundingBox();
  assert.ok(tall && tall.y >= 24 && Math.abs(tall.y + tall.height - 664) < 1, JSON.stringify(tall));
  await page.locator('.sheet-body').evaluate((e) => (e.scrollTop = 900));
  await page.getByRole('button', { name: 'Close' }).tap({ trial: true });
  assert.ok(await page.locator('.sheet-body').evaluate((e) => e.scrollTop === 900));
});

test('laptop: it takes the place of the panel until it is closed or a tab is chosen', async (t) => {
  const { page, problems } = await setUp(t, LAPTOP);
  const sheet = page.getByRole('region', { name: 'Note: Cave' });
  await open(page);
  await sheet.waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.ok(await page.locator('#tokens').isHidden());
  assert.deepEqual(await sheet.boundingBox(), await page.locator('#panel').boundingBox().then((b) => b && { ...b, x: b.x + 1, width: b.width - 1 }));

  // The map stays usable, and its Esc is its own.
  await page.locator('#tools [data-tool="measure"]').click();
  await page.keyboard.press('Escape');
  await page.locator('#tools [data-tool="move"][aria-pressed="true"]').waitFor();
  assert.ok(await sheet.isVisible());
  await page.getByRole('textbox', { name: 'Text' }).press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#tokens').isVisible());
  assert.deepEqual([await focusedId(page), await closes(page)], ['map-note', 1]);

  for (const tab of ['Tokens', 'Maps']) { // the one that is on, and another
    await open(page);
    await page.locator('#tabs').getByRole('button', { name: tab, exact: true }).click();
    await sheet.waitFor({ state: 'hidden' });
    assert.ok(await page.locator(`#${tab.toLowerCase()}`).isVisible());
    assert.equal(await focusedId(page), `tab-${tab.toLowerCase()}`);
  }
  assert.equal(await closes(page), 3);
  assert.deepEqual(problems, []);
});

test('one at a time: another one replaces it, and the focus still goes back to the first opener', async (t) => {
  const { page } = await setUp(t, PHONE);
  await open(page);
  await page.getByRole('button', { name: 'Rename' }).tap();
  await page.getByRole('dialog', { name: 'Note: Mine' }).waitFor();
  await page.getByRole('button', { name: 'Other' }).tap();
  await page.getByRole('dialog', { name: 'Note: Other' }).waitFor();
  assert.equal(await closes(page), 1);
  assert.equal(await page.getByRole('textbox', { name: 'Text' }).count(), 1);
  await page.getByRole('button', { name: 'Done' }).tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual([await focusedId(page), await closes(page)], ['map-note', 2]);

  await open(page);
  await page.locator('#map-note').evaluate((b) => b.remove());
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await focusedId(page), 'tab-map', 'what opened it is gone');
});

test('it moves with the width and keeps what was typed and the focus', async (t) => {
  const { page } = await setUp(t, LAPTOP);
  await open(page);
  const text = page.getByRole('textbox', { name: 'Text' });
  await text.fill('A trap');
  await page.setViewportSize({ width: 700, height: 800 });
  await page.getByRole('dialog', { name: 'Note: Cave' }).waitFor();
  assert.ok(await page.locator('#sheet').isHidden());
  await page.keyboard.type('!');
  await page.setViewportSize(LAPTOP.viewport);
  await page.getByRole('region', { name: 'Note: Cave' }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.keyboard.type('!');
  assert.equal(await text.inputValue(), 'A trap!!');
  assert.equal(await closes(page), 0);
});

for (const width of [320, 390, 1280]) {
  test(`six tabs stand on one row at ${width} px`, async (t) => {
    const { page } = await setUp(t, { viewport: { width, height: 700 } });
    await page.locator('#tab-fight').evaluate((b) => b.removeAttribute('hidden'));
    const tabs = await page.locator('#tabs button:visible').evaluateAll((all) => all.map((b) => {
      const { top, left, right, width: w, height } = b.getBoundingClientRect();
      return { text: b.textContent?.trim(), top, left, right, w, height, cut: b.scrollWidth > b.clientWidth };
    }));
    const names = ['Map', 'Tokens', 'Initiative', 'Sound', 'Maps', 'Setup'].slice(width < 900 ? 0 : 1);
    assert.deepEqual(tabs.map(({ text }) => text), names);
    for (const b of tabs) {
      assert.ok(b.top === tabs[0]?.top && b.left >= 0 && b.right <= width && b.w >= 44 && b.height >= 44 && !b.cut, JSON.stringify(tabs));
    }
    await page.locator('#tab-fight').click();
    assert.ok(await page.locator('#fight').isVisible());
  });
}
