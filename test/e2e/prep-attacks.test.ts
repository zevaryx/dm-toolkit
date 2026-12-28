/** Attacks on phase 6 through the pages: phones on their side, double taps, large text, and only the keyboard. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator, Page } from 'playwright';
import { button, field, LAPTOP, NARROW, openDm, PHONE, press, room, seen } from './info-rig.ts';
import type { Dm, Room } from './info-rig.ts';
import { sleep, until } from './real-helpers.ts';

const LANDSCAPE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true };

interface Stage extends Room { temple: string; cave: string }
/** Kira stands in the temple, which is at the table. The scene Ambush is in the cave, whose table view was prepared. */
async function stage(t: TestContext): Promise<Stage> {
  const all = await room(t);
  const { client } = all;
  const cave = await client.starterMap('cave');
  await client.areas('reveal');
  await client.must({ name: 'table.move', mapId: cave, centre: { x: 8, y: 7 }, follow: false });
  const temple = await client.starterMap('temple');
  await client.areas('reveal');
  await client.addToken({ text: 'Kira', at: { col: 5, row: 5 }, hp: 31 });
  await client.must({ name: 'scene.add', text: 'Ambush', mapId: cave, handoutId: null, sound: null });
  return { ...all, temple, cave };
}
const openScenes = async (dm: Dm): Promise<void> => {
  await dm.tab('Maps');
  await dm.maps.getByRole('radio', { name: 'Scenes' }).check();
};
const book = (page: Page): Locator => page.getByRole('button', { name: 'Rules', exact: true });
/** Two taps in the same place, as a finger does. */
async function doubleTap(page: Page, what: Locator): Promise<void> {
  await what.scrollIntoViewIfNeeded();
  const box = await what.boundingBox();
  assert.ok(box);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
}

test('a phone on its side: the book opens Rules from the map', async (t) => {
  const { server, browser } = await stage(t);
  const dm = await openDm(browser, server.url, LANDSCAPE);
  await dm.tab('Map');
  const covering = await book(dm.page).evaluate((e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    const there = document.elementFromPoint(left + width / 2, top + height / 2);
    return e.contains(there) ? '' : there?.closest('button')?.textContent?.trim() ?? 'something else';
  });
  assert.equal(covering, '', 'what lies over the book');
});

test('a double tap on Undo in the message opens nothing else', async (t) => {
  const { server, browser, client, temple } = await stage(t);
  const dm = await openDm(browser, server.url, PHONE);
  await openScenes(dm);
  await press(dm.maps, 'Start: Ambush');
  await seen(dm.message, '"Ambush" started. Kira came along.');
  await sleep(700); // the page takes a press before that for a double tap on Start
  await doubleTap(dm.page, button(dm.message, 'Undo the start of Ambush'));
  await until(() => client.view().tableView.mapId === temple, 'the temple');
  await seen(dm.message, 'The start of "Ambush" was undone.');
  assert.equal(await dm.sheet.isVisible(), false, 'Rules is open');
});

test('a double tap on Add to map leads to the form, and not to another tab', async (t) => {
  const { server, browser } = await stage(t);
  const dm = await openDm(browser, server.url, PHONE);
  await book(dm.page).click();
  await field(dm.sheet, 'Find by name').fill('wolf');
  await press(dm.sheet, /^Wolf, monster/);
  await seen(dm.sheet, 'Goes on "Ruined temple".');
  await doubleTap(dm.page, button(dm.sheet, 'Add to map'));
  await dm.sheet.waitFor({ state: 'hidden' });
  await sleep(300); // the second tap has done what it does
  assert.equal(await dm.page.locator('#app').getAttribute('data-tab'), 'tokens');
});

test('Export pressed while the size is still being read exports, or says why not', async (t) => {
  const { server, browser } = await stage(t);
  const dm = await openDm(browser, server.url, LAPTOP);
  await dm.page.route('**/api/campaign-file/info', async (route) => {
    await sleep(1500);
    await route.continue();
  });
  const asked = dm.page.waitForRequest('**/api/campaign-file/info');
  let downloads = 0;
  dm.page.on('download', () => (downloads += 1));
  await dm.tab('Setup');
  const section = dm.page.locator('#campaign-file');
  await section.scrollIntoViewIfNeeded();
  await asked;
  await press(section, 'Export campaign');
  await until(async () => downloads > 0 || await section.getByRole('alert').filter({ hasText: /\w/ }).count() > 0, 'a download, or words');
});

test('320 px with text at 200%: the choices in Maps and the conditions to read are on the screen', async (t) => {
  const { server, browser, client } = await stage(t);
  await client.must({ name: 'token.condition', tokenId: client.tokenId('Kira'), condition: 'incapacitated', on: true });
  const dm = await openDm(browser, server.url, NARROW);
  const cdp = await dm.page.context().newCDPSession(dm.page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  const cut = (inside: Locator, what: string): Promise<string[]> => inside.locator(what).filter({ visible: true }).evaluateAll((all) =>
    all.filter((e) => e.getBoundingClientRect().right > innerWidth).map((e) => `${e.textContent} ends at ${Math.round(e.getBoundingClientRect().right)}`));
  await openScenes(dm);
  const choices = await cut(dm.maps, '.pn-segments label');
  await dm.tab('Tokens');
  await press(dm.tokens, /^Kira,/);
  await button(dm.tokens, 'Read about Incapacitated').waitFor();
  assert.deepEqual([...choices, ...await cut(dm.tokens, 'button')], []);
});

test('a scene keeps its prepared table view when the table follows the phone that starts it', async (t) => {
  const { server, browser, client, cave } = await stage(t);
  const dm = await openDm(browser, server.url, PHONE);
  await dm.tab('Map');
  await dm.page.locator('button[data-tool=table]').click();
  await dm.page.getByRole('button', { name: /follow/i }).first().click();
  await until(() => dm.view().tableView.following === 'me', 'the table to follow');
  await openScenes(dm);
  await press(dm.maps, 'Start: Ambush');
  await until(() => client.view().tableView.mapId === cave && dm.view().open.id === cave, 'the cave');
  await sleep(1000); // longer than the page waits before it moves the table
  assert.deepEqual(client.view().tableView.centre, { x: 8, y: 7 });
});

test('only with the keyboard: a monster from the rules, then a scene that is started with a held Enter and undone', async (t) => {
  const { server, browser, client, temple, cave } = await stage(t);
  const dm = await openDm(browser, server.url, LAPTOP);
  const { keyboard } = dm.page;
  const to = async (what: Locator): Promise<void> => {
    for (let i = 0; i < 80; i += 1) {
      if (await what.evaluateAll((all) => all.some((e) => e === document.activeElement))) return;
      await keyboard.press('Tab');
    }
    assert.fail(`Tab does not lead to ${String(what)}`);
  };
  const enter = async (what: Locator): Promise<void> => {
    await to(what);
    await keyboard.press('Enter');
  };
  await enter(book(dm.page));
  await until(() => field(dm.sheet, 'Find by name').evaluate((e) => e === document.activeElement), 'the focus in the field');
  await keyboard.type('wolf');
  await button(dm.sheet, /^Wolf, monster/).waitFor();
  await enter(button(dm.sheet, /^Wolf, monster/));
  await seen(dm.sheet, 'Goes on "Ruined temple".');
  await enter(button(dm.sheet, 'Add to map'));
  await enter(button(dm.tokens, 'Add'));
  await until(() => client.view().open.tokens.length === 2 || dm.view().open.tokens.length === 2, 'the wolf');

  await enter(dm.page.locator('#tabs').getByRole('button', { name: 'Maps', exact: true }));
  await to(dm.maps.getByRole('radio').filter({ visible: true }));
  while (!await dm.maps.getByRole('radio', { name: 'Scenes' }).isChecked()) await keyboard.press('ArrowLeft');
  await to(button(dm.maps, 'Start: Ambush'));
  for (let i = 0; i < 25; i += 1) { // as a held key repeats
    await keyboard.down('Enter');
    await sleep(40);
  }
  await keyboard.up('Enter');
  await until(() => client.view().tableView.mapId === cave, 'the cave');
  await sleep(700);
  assert.equal(client.view().scenes.started?.undoMovesTable, true, 'it started once');
  await enter(button(dm.maps, 'Undo'));
  await until(() => client.view().tableView.mapId === temple, 'the temple');
  assert.deepEqual(dm.problems, []);
});
