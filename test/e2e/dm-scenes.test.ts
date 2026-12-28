/** Scenes in the DM page, with the real server and table page (docs/design/phase-6-interface.md, Scenes). */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator } from 'playwright';
import type { SceneFields } from '../../src/shared/protocol.ts';
import { checkLayout } from './dm-info-fake.ts';
import type { DmClient } from './dm-client.ts';
import { button, field, isFocused, isOff, NARROW, openDm, press, room, seen, startFight } from './info-rig.ts';
import type { Dm, Room } from './info-rig.ts';
import { sleep, until } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true };
const SMALL = { ...NARROW, deviceScaleFactor: 1 };
/** Longer than the page takes a second press for a double tap. */
const later = (): Promise<void> => sleep(700);

const shots = process.env['SHOTS'];
async function shot(dm: Dm, name: string): Promise<void> {
  if (shots === undefined) return;
  await mkdir(shots, { recursive: true });
  await dm.page.screenshot({ path: join(shots, `${name}.png`) });
}

interface Stage extends Room { tavern: string; cave: string; scene(o?: Partial<SceneFields>): Promise<string> }
/** Kira and Tom stand in the tavern, which is at the table. The cave is ready. */
async function stage(t: TestContext): Promise<Stage> {
  const all = await room(t);
  const { client } = all;
  const tavern = await client.starterMap('forest-road');
  await client.areas('reveal');
  await client.addToken({ text: 'Kira', kind: 'player', at: { col: 5, row: 5 } });
  await client.addToken({ text: 'Tom', kind: 'player', at: { col: 6, row: 5 } });
  const cave = await client.starterMap('cave', false);
  await client.areas('reveal');
  await client.must({ name: 'map.open', mapId: tavern });
  return {
    ...all, tavern, cave,
    scene: (o = {}) => client.must({ name: 'scene.add', text: 'Ambush', mapId: cave, handoutId: null, sound: null, ...o }),
  };
}

const openScenes = async (dm: Dm): Promise<void> => {
  await dm.tab('Maps');
  await dm.maps.getByRole('radio', { name: 'Scenes' }).check();
  await dm.maps.getByRole('heading', { name: 'Scenes' }).waitFor();
};
const names = (dm: Dm): Promise<string[]> => dm.maps.locator('.sc .pn-map .pn-name').allTextContents();
const row = (dm: Dm, name: string): Locator => dm.maps.locator('.sc .pn-map').filter({ hasText: name });
const atTable = (client: DmClient): string => client.view().tableView.mapId;
const menu = (dm: Dm, name: string): Locator => dm.maps.getByRole('combobox', { name, exact: true });

async function playSomething({ client, server }: Room): Promise<{ music: string; rain: string }> {
  await client.waitFor((v) => v.sound.outputs.sounds.state === 'ready', 'the table to be able to play');
  const response = await fetch(`${server.url}/api/sounds`, { headers: { cookie: client.cookie } });
  const { sounds } = await response.json() as { sounds: { id: string; name: string; group: string }[] };
  const [music, rain] = ['music', 'ambience'].map((group) => sounds.find((s) => s.group === group) ?? assert.fail(`No ${group}`));
  assert.ok(music && rain);
  for (const { id } of [music, rain]) await client.must({ name: 'sound.play', soundId: id, at: Date.now() });
  await client.waitFor((v) => v.sound.music?.soundId === music.id && v.sound.ambience.length === 1, 'the sounds');
  return { music: music.name, rain: rain.name };
}

const VIEWS = [['laptop', LAPTOP], ['phone', PHONE], ['small', SMALL]] as const;

for (const [size, options] of VIEWS) {
  test(`${size}: a scene is made from what is playing, started with one tap and undone`, async (t) => {
    const s = await stage(t);
    const { client } = s;
    const { music, rain } = await playSomething(s);
    await client.must({ name: 'handout.text', text: 'Letter', body: 'Meet at dawn' });
    const dm = await openDm(s.browser, s.server.url, options);
    await dm.tab('Maps');
    // Nobody has a scene, so the maps come first.
    await dm.maps.getByRole('heading', { name: 'Maps' }).waitFor();
    assert.deepEqual(await dm.maps.getByRole('radio').filter({ visible: true }).evaluateAll((all) => all.map((e) => e.parentElement?.textContent)),
      ['Scenes', 'Maps', 'Handouts']);
    await openScenes(dm);
    await seen(dm.maps, 'No scenes yet. A scene is a map and its sound, ready to start with one tap.');
    await seen(dm.maps, 'Players do not see scene names.');
    await shot(dm, `${size}-1-empty`);

    await press(dm.maps, 'Add scene');
    const name = field(dm.maps, 'Name');
    assert.equal(await name.inputValue(), 'Forest road');
    await seen(dm.maps, /^On the map: Kira and Tom\.$/);
    await menu(dm, 'Map').selectOption({ label: 'Cave' });
    assert.equal(await name.inputValue(), 'Cave', 'the name follows the map until one is typed');
    await seen(dm.maps, 'Nobody is on the map.');
    await seen(dm.maps, 'Players who are not on this map come along at Start.');
    await shot(dm, `${size}-2-form`);
    await name.fill('');
    await press(dm.maps, 'Save');
    await seen(dm.maps, 'Enter a name.');
    assert.equal(await isFocused(name), true);
    await name.fill('Ambush');

    await dm.maps.getByRole('radio', { name: 'Change it' }).check();
    await seen(dm.maps, 'No music and no ambience: Start makes it quiet.');
    await press(dm.maps, 'Use what is playing now');
    await until(async () => await menu(dm, 'Music').locator('option:checked').textContent() === music, 'the music');
    await button(dm.maps, `Remove ${rain} from this scene`).waitFor();
    await press(dm.maps, 'Music volume down');
    await menu(dm, 'Handout').selectOption({ label: 'Letter' });
    await seen(dm.maps, 'It covers the map until you take it down.');
    await checkLayout(dm.page, dm.maps);
    await button(dm.maps, `Remove ${rain} from this scene`).scrollIntoViewIfNeeded();
    await shot(dm, `${size}-3-sound`);
    // What was typed stays while the DM looks at the map.
    await press(dm.maps, 'Open map');
    await until(() => dm.view().open.id === s.cave, 'the cave to open');
    await dm.tab('Maps');
    assert.equal(await name.inputValue(), 'Ambush');
    await press(dm.maps, 'Save');
    await seen(dm.maps, '"Ambush" added.');
    await seen(dm.maps, 'Cave · 2 sounds · Handout');
    await checkLayout(dm.page, dm.maps);
    await shot(dm, `${size}-4-list`);
    const gap = async (): Promise<number> => {
      const [start, more] = [await button(dm.maps, 'Start: Ambush').boundingBox(), await button(dm.maps, 'More: Ambush').boundingBox()];
      assert.ok(start && more && start.height >= 48);
      return more.x - start.x - start.width;
    };
    assert.ok(await gap() >= 16, 'room between Start and More');

    // From the tavern, so that Undo has a map to bring back on this device too.
    await client.must({ name: 'sound.stopAll' });
    await dm.maps.getByRole('radio', { name: 'Maps' }).check();
    await press(dm.maps, 'Open: Forest road');
    await until(() => dm.view().open.id === s.tavern, 'the tavern to open');
    await openScenes(dm);
    await press(dm.maps, 'Start: Ambush');
    await seen(dm.message, '"Ambush" started. Kira and Tom came along.');
    assert.equal(atTable(client), s.cave);
    assert.equal(dm.view().open.id, s.cave);
    assert.deepEqual(dm.view().open.tokens.map((x) => x.name).sort(), ['Kira', 'Tom']);
    await client.waitFor((v) => v.sound.music?.name === music && v.sound.ambience[0]?.name === rain && v.handouts.up?.name === 'Letter', 'the sound and the handout');
    await shot(dm, `${size}-5-started`);
    if (size === 'laptop') assert.equal(await isFocused(button(dm.maps, 'Start: Ambush')), true);
    else {
      assert.equal(await dm.page.locator('#app').getAttribute('data-tab'), 'map');
      await until(() => isFocused(dm.page.locator('#map-focus')), 'the focus on the map');
    }

    await later();
    await openScenes(dm);
    await seen(dm.maps, /^Started "Ambush" at \d\d:\d\d\.$/);
    await seen(row(dm, 'Ambush'), 'Now');
    await checkLayout(dm.page, dm.maps);
    await shot(dm, `${size}-6-now`);
    await press(dm.maps, 'Undo');
    await until(() => atTable(client) === s.tavern && dm.view().open.id === s.tavern, 'the tavern');
    await client.waitFor((v) => v.sound.music === null && v.handouts.up === null, 'the silence from before');
    assert.equal(await isFocused(dm.maps.getByRole('heading', { name: 'Scenes' })), true);
    assert.equal(await button(dm.maps, 'Undo').count(), 0);
    await sleep(500);
    assert.equal(dm.view().open.id, s.tavern, 'the page does not go back to the other map');
    assert.deepEqual(dm.problems, []);
  });
}

test('the message has Undo too, and a double tap starts once and undoes nothing', async (t) => {
  const s = await stage(t);
  await s.scene();
  await s.scene({ text: 'Chase', mapId: s.tavern });
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openScenes(dm);
  const startOf = async (name: string): Promise<void> => button(dm.maps, name).evaluate((e: HTMLElement) => e.click());
  await dm.page.evaluate(() => {
    const send = WebSocket.prototype.send;
    const all: string[] = [];
    Object.assign(window, { sentNames: all });
    WebSocket.prototype.send = function (data) {
      all.push(String(data));
      send.call(this, data);
    };
  });
  await startOf('Start: Ambush');
  await startOf('Start: Ambush');
  await startOf('Start: Chase');
  await seen(dm.message, /^"Ambush" started\./);
  await startOf('Start: Chase');
  await button(dm.message, 'Undo the start of Ambush').evaluate((e: HTMLElement) => e.click());
  await sleep(300);
  assert.equal(atTable(s.client), s.cave);
  const sent = await dm.page.evaluate(() => (window as unknown as { sentNames: string[] }).sentNames);
  assert.equal(sent.filter((x) => x.includes('"scene.')).length, 1);
  // The press that did not count leaves the message there.
  await later();
  await press(dm.message, 'Undo the start of Ambush');
  await seen(dm.message, 'The start of "Ambush" was undone.');
  await until(() => atTable(s.client) === s.tavern, 'the tavern');

  // A held Enter counts once.
  await later();
  await button(dm.maps, 'Start: Ambush').focus();
  await dm.page.keyboard.down('Enter');
  await seen(dm.message, /^"Ambush" started\./);
  await sleep(700);
  for (let i = 0; i < 5; i += 1) await dm.page.keyboard.down('Enter');
  await dm.page.keyboard.up('Enter');
  const all = await dm.page.evaluate(() => (window as unknown as { sentNames: string[] }).sentNames);
  assert.equal(all.filter((x) => x.includes('"scene.start"')).length, 2);
  assert.deepEqual(dm.problems, []);
});

test('ambience is added with a button, up to six, and what is only chosen is not lost', async (t) => {
  const s = await stage(t);
  const response = await fetch(`${s.server.url}/api/sounds`, { headers: { cookie: s.client.cookie } });
  const { sounds } = await response.json() as { sounds: { id: string; name: string; group: string }[] };
  const rain = sounds.find(({ group }) => group === 'ambience') ?? assert.fail('no ambience');
  const dm = await openDm(s.browser, s.server.url, SMALL);
  await openScenes(dm);
  await press(dm.maps, 'Add scene');
  await dm.maps.getByRole('radio', { name: 'Change it' }).check();
  const [choose, add] = [menu(dm, 'Ambience'), button(dm.maps, 'Add this ambience')];
  await until(() => choose.isEnabled(), 'the sounds');
  assert.equal(await isOff(add), true);
  await choose.selectOption(rain.id);
  assert.equal(await button(dm.maps, `Remove ${rain.name} from this scene`).count(), 0, 'choosing adds nothing');
  // A change elsewhere leaves the choice.
  await s.client.addToken({ text: 'Ash', kind: 'player', at: { col: 2, row: 2 } });
  await until(() => dm.view().maps.some(({ players }) => players.includes('Ash')), 'the change');
  assert.equal(await choose.inputValue(), rain.id);

  await press(dm.maps, 'Save');
  await seen(dm.maps, `"${rain.name}" is chosen and not added. Press Add, or choose nothing there.`);
  assert.equal(await isFocused(add), true);
  await add.click();
  await button(dm.maps, `Remove ${rain.name} from this scene`).waitFor();
  await dm.page.locator('#live').getByText(`${rain.name} added.`).waitFor({ state: 'attached' });
  assert.deepEqual([await choose.inputValue(), await isFocused(add), await isOff(add)], ['', true, true]);
  assert.equal(await dm.maps.getByText('is chosen and not added').count(), 0);

  // Save is in view while the form is scrolled to its beginning, and covers no field with the focus.
  const inView = (): Promise<boolean> => button(dm.maps, 'Save').evaluate((e) => {
    const { bottom, top } = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(e.getBoundingClientRect().left + 9, (top + bottom) / 2));
  });
  await dm.maps.evaluate((e) => e.scrollTo(0, 0));
  assert.equal(await inView(), true);
  await menu(dm, 'Handout').focus();
  assert.equal(await inView(), true);
  const [low, top] = [await menu(dm, 'Handout').boundingBox(), await button(dm.maps, 'Save').boundingBox()];
  assert.ok(low && top && low.y + low.height <= top.y, 'the field is above Save');
  await checkLayout(dm.page, dm.maps);

  const others = sounds.filter(({ id, group }) => group === 'ambience' && id !== rain.id).slice(0, 5);
  for (const { id } of others) {
    await choose.selectOption(id);
    await add.click();
  }
  if (others.length === 5) {
    await seen(dm.maps, '6 is the most.');
    assert.deepEqual([await isOff(add), await isFocused(add), await choose.isDisabled()], [true, true, true]);
  }
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Forest road" added.');
  assert.equal(s.client.view().scenes.list[0]?.sound?.ambienceIds.length, 1 + others.length);
  assert.deepEqual(dm.problems, []);
});

test('what was wrong with a start stays in the list of the device that started it', async (t) => {
  const s = await stage(t);
  const dark = await s.client.starterMap('temple', false);
  await s.scene({ mapId: dark });
  const [dm, other] = [await openDm(s.browser, s.server.url, LAPTOP), await openDm(s.browser, s.server.url, LAPTOP)];
  const HIDDEN = 'Everything on this map is hidden. Use Areas to reveal part of it.';
  for (const one of [dm, other]) await openScenes(one);
  await press(dm.maps, 'Start: Ambush');
  await seen(dm.message, `"Ambush" started. Kira and Tom came along. ${HIDDEN}`);
  await seen(dm.maps, HIDDEN);
  await seen(other.maps, /^Started "Ambush" at/);
  assert.equal(await other.maps.getByText(HIDDEN).count(), 0);

  // The other device starts it too: the way back of the first still works, and leads to before.
  await press(other.maps, 'Start: Ambush');
  await seen(other.message, `"Ambush" started. ${HIDDEN}`);
  await later();
  await press(dm.maps, 'Undo');
  await until(() => atTable(s.client) === s.tavern, 'the tavern');
  await dm.maps.getByText(HIDDEN).waitFor({ state: 'hidden' });
  assert.deepEqual([dm.problems, other.problems], [[], []]);
});

test('scenes are put in order, edited and deleted, and other questions name them', async (t) => {
  const s = await stage(t);
  await s.client.must({ name: 'handout.text', text: 'Letter', body: 'Hello' });
  const [letter] = await s.client.handouts();
  assert.ok(letter);
  for (const text of ['Ambush', 'Camp', 'Duel']) await s.scene({ text, handoutId: text === 'Camp' ? letter.id : null });
  const dm = await openDm(s.browser, s.server.url, PHONE);
  await dm.tab('Maps');
  // This DM has scenes, and this device remembers nothing yet.
  await dm.maps.getByRole('heading', { name: 'Scenes' }).waitFor();
  assert.deepEqual(await names(dm), ['Ambush', 'Camp', 'Duel']);
  await press(dm.maps, 'More: Duel');
  await checkLayout(dm.page, dm.maps);
  assert.equal(await isOff(button(dm.maps, 'Move Duel down')), true);
  await press(dm.maps, 'Move Duel up');
  await until(async () => (await names(dm)).join() === 'Ambush,Duel,Camp', 'Duel in the middle');
  assert.equal(await isFocused(button(dm.maps, 'Move Duel up')), true);
  await press(dm.maps, 'Move Duel up');
  await until(async () => (await names(dm)).join() === 'Duel,Ambush,Camp', 'Duel first');
  await until(() => isFocused(button(dm.maps, 'Move Duel down')), 'the focus on the button that still works');
  await dm.page.locator('#live').getByText('Duel is now 1 of 3.').waitFor({ state: 'attached' });
  await shot(dm, 'phone-7-more');

  await press(dm.maps, 'Edit: Duel');
  await menu(dm, 'Map').selectOption({ label: 'Forest road' });
  assert.equal(await field(dm.maps, 'Name').inputValue(), 'Duel', 'the name of a scene stays');
  await field(dm.maps, 'Name').fill('Duel at noon');
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Duel at noon" saved.');
  assert.equal(await isFocused(button(dm.maps, 'More: Duel at noon')), true);
  assert.equal(s.client.view().scenes.list[0]?.mapId, s.tavern);

  await press(dm.maps, 'Delete: Duel at noon');
  await seen(dm.dialog, 'Delete the scene "Duel at noon"? Its map, tokens and sounds stay.');
  assert.equal(await isFocused(button(dm.dialog, 'Keep')), true);
  await press(dm.dialog, 'Delete');
  await seen(dm.maps, '"Duel at noon" deleted.');
  assert.equal(await isFocused(dm.maps.getByRole('heading', { name: 'Scenes' })), true);

  await dm.maps.getByRole('radio', { name: 'Handouts' }).check();
  await press(dm.maps, 'Open Letter');
  await press(dm.maps, 'Delete');
  await seen(dm.dialog, 'Delete "Letter"? This cannot be undone. It is used in the scene "Camp".');
  await press(dm.dialog, 'Keep');
  await press(dm.maps, 'Handouts');
  await dm.maps.getByRole('radio', { name: 'Maps' }).check();
  await press(dm.maps, 'More: Cave');
  await press(dm.maps, 'Delete: Cave');
  await seen(dm.dialog, 'Delete "Cave"? Its monsters and hidden areas are deleted too. 2 scenes use it and will need another map. This cannot be undone.');
  await press(dm.dialog, 'Delete');
  await seen(dm.maps, '"Cave" deleted.');

  await openScenes(dm);
  await seen(row(dm, 'Camp'), 'Its map was deleted. Edit the scene to choose another.');
  assert.equal(await isOff(button(dm.maps, 'Start: Camp')), true);
  await checkLayout(dm.page, dm.maps);
  await shot(dm, 'phone-8-map-gone');
  await press(dm.maps, 'More: Camp');
  await press(dm.maps, 'Edit: Camp');
  await seen(dm.maps, 'Its map was deleted. Choose another.');
  await press(dm.maps, 'Save');
  await seen(dm.maps, 'Choose a map.');
  assert.equal(await isFocused(menu(dm, 'Map')), true);
  await menu(dm, 'Map').selectOption({ label: 'Forest road' });
  await press(dm.maps, 'Save');
  await seen(row(dm, 'Camp'), 'Forest road · Handout');

  // The choice is remembered, also with another one by default.
  await dm.maps.getByRole('radio', { name: 'Maps' }).check();
  await dm.page.reload();
  await dm.tab('Maps');
  await dm.maps.getByRole('heading', { name: 'Maps' }).waitFor();
  assert.deepEqual(dm.problems, []);
});

test('a running fight asks, and a locked table view turns Start off', async (t) => {
  const s = await stage(t);
  await s.scene();
  await s.scene({ text: 'Stay', mapId: s.tavern });
  await startFight(s.client, { Kira: 12, Tom: 8 });
  const dm = await openDm(s.browser, s.server.url, PHONE);
  await openScenes(dm);
  await press(dm.maps, 'Start: Ambush');
  await seen(dm.dialog, 'A fight is running on "Forest road". Start "Ambush" anyway? The fight stays as it is.');
  assert.equal(await isFocused(button(dm.dialog, 'Not yet')), true);
  await shot(dm, 'phone-9-fight');
  await press(dm.dialog, 'Not yet');
  await later();
  assert.equal(atTable(s.client), s.tavern);
  assert.equal(await dm.message.isVisible(), false);

  await s.client.must({ name: 'table.lock', locked: true });
  await seen(dm.maps, 'Start is off for scenes on other maps. Unlock the table view first.');
  assert.equal(await isOff(button(dm.maps, 'Start: Ambush')), true);
  assert.equal(await isOff(button(dm.maps, 'Start: Stay')), false, 'its map is at the table already');
  await checkLayout(dm.page, dm.maps);
  await shot(dm, 'phone-10-locked');
  await button(dm.maps, 'Start: Ambush').click({ force: true });
  await press(dm.maps, 'Unlock table view');
  await until(async () => !(await isOff(button(dm.maps, 'Start: Ambush'))), 'Start to work');
  assert.equal(atTable(s.client), s.tavern);

  await press(dm.maps, 'Start: Ambush');
  await press(dm.dialog, 'Start');
  await seen(dm.message, '"Ambush" started. Kira and Tom came along.');
  assert.equal(atTable(s.client), s.cave);
  assert.equal(s.client.view().fight?.mapId, s.tavern);
  assert.deepEqual(dm.problems, []);
});

test('a black map and a late Undo say so', async (t) => {
  const s = await stage(t);
  await s.client.must({ name: 'map.open', mapId: s.cave });
  await s.client.areas('hide');
  await s.scene();
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openScenes(dm);
  await press(dm.maps, 'Start: Ambush');
  await seen(dm.message, '"Ambush" started. Kira and Tom came along. Everything on this map is hidden. Use Areas to reveal part of it.');
  await later();
  await s.client.must({ name: 'table.show', mapId: s.tavern });
  await dm.maps.getByText(/^Started/).waitFor({ state: 'hidden' });
  await press(dm.message, 'Undo the start of Ambush');
  await seen(dm.message, 'This can no longer be undone.');
  assert.deepEqual(dm.problems, []);
});

test('table fit turns Start off with its reason, and a start that was not sent says so', async (t) => {
  const s = await stage(t);
  await s.scene();
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openScenes(dm);
  const start = button(dm.maps, 'Start: Ambush');
  await dm.page.evaluate(() => {
    const { send } = WebSocket.prototype;
    WebSocket.prototype.send = function (data) {
      if (String(data).includes('"scene.start"')) this.close();
      else send.call(this, data);
    };
  });
  await start.click();
  await seen(row(dm, 'Ambush'), 'Not sent. Try again.');
  assert.equal(atTable(s.client), s.tavern);
  await s.client.must({ name: 'fit.open' });
  await until(() => dm.view().activity.kind === 'fit', 'table fit');
  assert.equal((await s.client.send({ name: 'scene.start', sceneId: s.client.view().scenes.list[0]?.id ?? '', leaveFight: null })).ok, false);
  await dm.maps.getByText('Finish table fit first.').first().waitFor({ state: 'attached' });
  assert.equal(await dm.maps.locator('.sc-start').getAttribute('aria-disabled'), 'true');
});
