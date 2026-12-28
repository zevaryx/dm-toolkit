/**
 * The parts of phase 6 on one page, while another device changes, deletes, restores or imports what is on the
 * screen, and when this device signs out (docs/design/phase-6-interface.md).
 */
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Locator } from 'playwright';
import type { CharacterDetails } from '../../src/shared/character.ts';
import { paint } from '../server/pictures-helpers.ts';
import { wav } from '../server/sound-samples.ts';
import type { DmClient } from './dm-client.ts';
import { button, field, isOff, openDm, pace, PHONE, press, room, seen, token } from './info-rig.ts';
import type { Dm, Room } from './info-rig.ts';
import { CODE, sleep, tempDir, until } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
const NONE = { str: null, dex: null, con: null, int: null, wis: null, cha: null };
const DETAILS: CharacterDetails = { fullName: null, classLevel: 'Ranger 4', ac: 15, speed: '30 ft.', passive: 14, abilities: NONE };

interface Stage extends Room { tavern: string; cave: string; kira: string; goblin: string; scene: string }
/** Kira and a poisoned goblin with a stat block in the tavern, which is at the table. A scene in the cave. */
async function stage(t: TestContext): Promise<Stage> {
  const all = await room(t);
  const { client } = all;
  const tavern = await client.starterMap('temple');
  await client.areas('reveal');
  const kira = await client.addToken({ text: 'Kira', art: 'ranger', at: { col: 5, row: 5 }, hp: 31 });
  await client.must({ name: 'character.save', tokenId: kira, details: DETAILS, modifier: 3, hp: null });
  const goblin = await client.addToken({ text: 'Goblin', kind: 'monster', art: 'goblin', at: { col: 8, row: 5 }, hp: 10, conditions: ['poisoned'] });
  await client.must({ name: 'token.rules', tokenId: goblin, rules: { edition: '2024', id: 'm-goblin-warrior' } });
  const cave = await client.starterMap('cave', false);
  await client.areas('reveal');
  await client.must({ name: 'map.open', mapId: tavern });
  const scene = await client.must({ name: 'scene.add', text: 'Ambush', mapId: cave, handoutId: null, sound: null });
  return { ...all, tavern, cave, kira, goblin, scene };
}
const openToken = async (dm: Dm, name: string): Promise<void> => {
  await dm.tab('Tokens');
  await dm.tokens.getByRole('button', { name: new RegExp(`^${name},`) }).click();
};
const openScenes = async (dm: Dm): Promise<void> => {
  await dm.tab('Maps');
  await dm.maps.getByRole('radio', { name: 'Scenes' }).check();
};
async function openSceneForm(dm: Dm, name: string): Promise<void> {
  await openScenes(dm);
  if (await button(dm.maps, `Edit: ${name}`).count() === 0) await press(dm.maps, `More: ${name}`);
  await press(dm.maps, `Edit: ${name}`);
  await dm.maps.getByRole('heading', { name: 'Edit scene' }).waitFor();
}
const menu = (dm: Dm, name: string): Locator => dm.maps.getByRole('combobox', { name, exact: true });
const backup = async (client: DmClient): Promise<string> => client.must({ name: 'backup.make' });
const restore = (client: DmClient, backupId: string): Promise<string> => client.must({ name: 'backup.restore', backupId });
const sceneNow = (client: DmClient) => client.view().scenes.list[0];

for (const [size, options] of [['laptop', LAPTOP], ['phone', PHONE]] as const) {
  test(`${size}: Character leads back to Hit points with the number that was typed`, async (t) => {
    const s = await stage(t);
    const dm = await openDm(s.browser, s.server.url, options);
    await openToken(dm, 'Kira');
    await press(dm.tokens, /^Hit points/);
    await field(dm.sheet, 'Number').fill('7');
    await press(dm.sheet, 'Character: Kira');
    await seen(dm.sheet, 'Ranger 4');
    await pace();
    await press(dm.sheet, 'Edit');
    assert.equal(await button(dm.sheet, 'Hit points').count(), 0, 'Cancel comes first while something is typed');
    await press(dm.sheet, 'Cancel');
    await press(dm.sheet, 'Hit points');
    assert.equal(await field(dm.sheet, 'Number').inputValue(), '7');
    await pace();
    await press(dm.sheet, 'Damage');
    await until(() => token(dm, 'Kira').hp?.now === 24, 'the damage');
    // From the details there is no way back to another screen.
    await press(dm.tokens, /^Character/);
    await seen(dm.sheet, 'Ranger 4');
    assert.equal(await button(dm.sheet, 'Hit points').count(), 0);

    // A stat block has one button to Hit points, wherever it was opened from.
    await press(dm.sheet, 'Close');
    await press(dm.tokens, 'Tokens');
    await pace();
    await openToken(dm, 'Goblin');
    await press(dm.tokens, /^Hit points/);
    await field(dm.sheet, 'Number').fill('4');
    await press(dm.sheet, /^Stat block/);
    await seen(dm.sheet, 'Goblin has 10 of 10 hit points.');
    assert.equal(await button(dm.sheet, 'Hit points').count(), 1);
    await pace();
    await press(dm.sheet, 'Hit points');
    assert.equal(await field(dm.sheet, 'Number').inputValue(), '4');
    assert.deepEqual(dm.problems, []);
  });
}

test('while the table view is locked, Undo of a scene is off and says why, in the list and in the message', async (t) => {
  const s = await stage(t);
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openScenes(dm);
  await press(dm.maps, 'Start: Ambush');
  await dm.message.getByText(/^"Ambush" started\./).waitFor();
  const inMessage = button(dm.message, 'Undo the start of Ambush');
  const inList = button(dm.maps, 'Undo');
  assert.deepEqual([await isOff(inMessage), await isOff(inList)], [false, false]);
  await s.client.must({ name: 'table.lock', locked: true });
  await seen(dm.maps, 'Start is off for scenes on other maps, and so is Undo. Unlock the table view first.');
  await dm.message.getByText(/^"Ambush" started\..* Unlock the table view first\.$/).waitFor();
  assert.deepEqual([await isOff(inMessage), await isOff(inList)], [true, true]);
  await sleep(700);
  await inMessage.click({ force: true });
  await inList.click({ force: true });
  await sleep(200);
  assert.equal(s.client.view().tableView.mapId, s.cave);
  assert.ok(await dm.message.isVisible(), 'the message stays');
  await s.client.must({ name: 'table.lock', locked: false });
  await until(async () => !(await isOff(inMessage)) && !(await isOff(inList)), 'Undo to be on again');
  await inMessage.click();
  await until(() => s.client.view().tableView.mapId === s.tavern, 'the map from before');

  // A scene on the map that is there already moves nothing, so its Undo needs no table view.
  await s.client.must({ name: 'scene.edit', sceneId: s.scene, text: 'Ambush', mapId: s.tavern, handoutId: null, sound: null });
  await s.client.must({ name: 'table.lock', locked: true });
  await sleep(700);
  await press(dm.maps, 'Start: Ambush');
  await inList.waitFor();
  assert.equal(await isOff(inList), false);
  await seen(dm.maps, 'Start is off for scenes on other maps. Unlock the table view first.');
  await sleep(700);
  await inList.click();
  await until(() => s.client.view().scenes.started === null, 'the Undo');
  assert.deepEqual(dm.problems, []);
});

test('a scene in the form follows another device, unless something was typed; a deleted one can be added again', async (t) => {
  const s = await stage(t);
  const { client } = s;
  const old = await backup(client);
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openSceneForm(dm, 'Ambush');
  const name = field(dm.maps, 'Name');
  const edit = (text: string, mapId: string): Promise<string> =>
    client.must({ name: 'scene.edit', sceneId: s.scene, text, mapId, handoutId: null, sound: null });
  await edit('Night ambush', s.tavern);
  await until(async () => await name.inputValue() === 'Night ambush', 'the new name');
  assert.equal(await menu(dm, 'Map').inputValue(), s.tavern);
  await restore(client, old);
  await until(async () => await name.inputValue() === 'Ambush', 'the name from the backup');

  await name.fill('Trap');
  await edit('Night ambush', s.tavern);
  await seen(dm.maps, 'This scene was changed on another device. Save replaces that.');
  assert.equal(await name.inputValue(), 'Trap');
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Trap" saved.');
  assert.deepEqual([sceneNow(client)?.id, sceneNow(client)?.name, sceneNow(client)?.mapId], [s.scene, 'Trap', s.cave]);

  await openSceneForm(dm, 'Trap');
  await name.fill('Trap door');
  await client.must({ name: 'map.delete', mapId: s.cave });
  await seen(dm.maps, 'This map was deleted. Choose another.');
  assert.equal(await dm.maps.getByText('changed on another device').isVisible(), false);
  await client.must({ name: 'scene.delete', sceneId: s.scene });
  await seen(dm.maps, 'This scene was deleted. Save adds it again.');
  await press(dm.maps, 'Save');
  await seen(dm.maps, 'Choose a map.');
  await menu(dm, 'Map').selectOption(s.tavern);
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Trap door" added.');
  assert.deepEqual(client.view().scenes.list.map((x) => [x.name, x.mapId]), [['Trap door', s.tavern]]);
  assert.deepEqual(dm.problems, []);
});

test('signing out asks for a scene or a player that is half filled in, and an ended sign-in keeps them', async (t) => {
  const s = await stage(t);
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  const question = 'Sign out this device? The scene or player that is not saved yet will be lost.';
  const leave = async (): Promise<void> => {
    await dm.tab('Setup');
    await press(dm.setup, 'Sign out this device');
  };
  await openScenes(dm);
  await press(dm.maps, 'Add scene');
  await field(dm.maps, 'Name').fill('Half a scene');
  await leave();
  await seen(dm.dialog, question);
  await press(dm.dialog, 'Stay signed in');

  // The sign-in ends without being asked for here.
  await dm.page.evaluate(() => fetch('/api/signout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await dm.page.getByLabel('Join code').fill(CODE);
  await dm.page.getByRole('button', { name: 'Join', exact: true }).click();
  await dm.page.locator('#viewport[data-picture="ready"]').waitFor();
  await dm.tab('Maps');
  assert.equal(await field(dm.maps, 'Name').inputValue(), 'Half a scene');
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Half a scene" added.');

  await dm.tab('Tokens');
  await press(dm.tokens, 'Add token');
  await field(dm.tokens, 'Name').fill('Bryn');
  await leave();
  await seen(dm.dialog, question);
  await press(dm.dialog, 'Stay signed in');
  await dm.tab('Tokens');
  await press(dm.tokens, 'Cancel');
  await leave();
  await dm.page.getByLabel('Join code').waitFor();
  assert.deepEqual(dm.problems, []);
});

test('details that are being typed keep what another device or a restore changed beside them', async (t) => {
  const s = await stage(t);
  const { client, kira } = s;
  const old = await backup(client);
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  const openEdit = async (): Promise<void> => {
    await openToken(dm, 'Kira');
    await press(dm.tokens, /^Character/);
    await pace();
    await press(dm.sheet, 'Edit');
  };
  await openEdit();
  await field(dm.sheet, 'Speed').fill('35 ft.');
  const saved = (o: Partial<CharacterDetails>, max: number, was: number): Promise<string> =>
    client.must({ name: 'character.save', tokenId: kira, details: { ...DETAILS, ...o }, modifier: 4, hp: { seen: was, max } });
  await saved({ classLevel: 'Ranger 5', speed: '40 ft.' }, 38, 31);
  await until(async () => await field(dm.sheet, 'Class and level').inputValue() === 'Ranger 5', 'the new level');
  assert.equal(await field(dm.sheet, 'Speed').inputValue(), '35 ft.');
  await press(dm.sheet, 'Save');
  await seen(dm.sheet, 'Saved.');
  const now = client.view().characters[0];
  assert.deepEqual([now?.classLevel, now?.speed, now?.modifier, client.view().open.tokens[0]?.hp?.max], ['Ranger 5', '35 ft.', 4, 38]);

  // A maximum that was typed for another one is not saved.
  await press(dm.sheet, 'Edit');
  await field(dm.sheet, 'Maximum hit points').fill('44');
  await restore(client, old);
  await until(async () => await field(dm.sheet, 'Class and level').inputValue() === 'Ranger 4', 'the level from the backup');
  await press(dm.sheet, 'Save');
  await seen(dm.sheet, 'The maximum hit points were changed on another device. Look at them, then try again.');
  assert.equal(await field(dm.sheet, 'Maximum hit points').inputValue(), '31');
  await press(dm.sheet, 'Save');
  await seen(dm.sheet, 'Saved.');
  assert.equal(client.view().open.tokens[0]?.hp?.max, 31);

  await press(dm.sheet, 'Edit');
  await field(dm.sheet, 'Speed').fill('5 ft.');
  await client.must({ name: 'token.delete', tokenId: kira });
  await seen(dm.message, 'This token was deleted.');
  assert.equal(await dm.sheet.isVisible(), false);
  assert.deepEqual(dm.problems, []);
});

test('the text of a condition stays when its token is deleted, and the way back ends', async (t) => {
  const s = await stage(t);
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openToken(dm, 'Goblin');
  await press(dm.tokens, /^Hit points/);
  await press(dm.sheet, 'Read about Poisoned');
  await dm.sheet.getByRole('heading', { name: 'Poisoned' }).waitFor();
  await s.client.must({ name: 'token.delete', tokenId: s.goblin });
  await pace();
  assert.ok(await dm.sheet.getByRole('heading', { name: 'Poisoned' }).isVisible());
  await press(dm.sheet, 'Hit points');
  await seen(dm.message, 'This token was deleted.');
  assert.equal(await dm.sheet.isVisible(), false);
  assert.deepEqual(dm.problems, []);
});

test('an import on another device closes what is gone and saves nothing to the new campaign', async (t) => {
  const s = await stage(t);
  const { client } = s;
  const post = async (path: string, body: Uint8Array<ArrayBuffer> | string = ''): Promise<Response> => {
    const reply = await fetch(`${client.url}${path}`, { method: 'POST', headers: { origin: client.url, cookie: client.cookie }, body });
    assert.equal(reply.status, 200, path);
    return reply;
  };
  /** The campaign as it is now, less Kira, the cave and the scene; with `extra` in it. */
  const file = async (extra: string): Promise<Uint8Array<ArrayBuffer>> => {
    const kept = await backup(client);
    for (const { id, name } of client.view().open.tokens) if (name !== extra) await client.must({ name: 'token.delete', tokenId: id });
    await client.must({ name: 'scene.delete', sceneId: s.scene });
    await client.must({ name: 'map.delete', mapId: s.cave });
    const bytes = new Uint8Array(await (await post('/api/campaign-file/export')).arrayBuffer());
    await restore(client, kept);
    await client.must({ name: 'map.open', mapId: s.tavern });
    return bytes;
  };
  const other = await file('Goblin');
  const home = await backup(client);
  const swap = async (): Promise<void> => {
    const { importId } = await (await post('/api/campaign-file', other)).json() as { importId: string };
    await client.must({ name: 'campaign.import', importId });
  };
  const again = async (dm: Dm): Promise<void> => {
    await restore(client, home);
    await until(() => dm.view().scenes.list.length === 1, 'the campaign from before');
  };

  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openToken(dm, 'Kira');
  await press(dm.tokens, /^Character/);
  await pace();
  await press(dm.sheet, 'Edit');
  await field(dm.sheet, 'Speed').fill('5 ft.');
  await swap();
  await dm.sheet.waitFor({ state: 'hidden' });
  await again(dm);
  assert.equal(client.view().characters[0]?.speed, '30 ft.');

  await openSceneForm(dm, 'Ambush');
  await field(dm.maps, 'Name').fill('Trap');
  await swap();
  await seen(dm.maps, 'This scene was deleted. Save adds it again.');
  await press(dm.maps, 'Save');
  await seen(dm.maps, 'Choose a map.');
  assert.deepEqual(client.view().scenes.list, []);
  await press(dm.maps, 'Cancel');
  await again(dm);

  // The stat block of a token that both campaigns have goes on, and that of another one closes.
  await openToken(dm, 'Goblin');
  await press(dm.tokens, /^Stat block/);
  await dm.sheet.getByRole('heading', { name: 'Goblin Warrior' }).waitFor();
  await swap();
  await until(() => dm.view().scenes.list.length === 0, 'the other campaign');
  assert.ok(await dm.sheet.getByRole('heading', { name: 'Goblin Warrior' }).isVisible());
  await client.must({ name: 'token.delete', tokenId: s.goblin });
  await dm.sheet.waitFor({ state: 'hidden' });
  await again(dm);

  // A form for a new player is for whatever campaign is there when Add is pressed.
  await dm.tab('Tokens');
  await press(dm.tokens, 'Add token');
  await field(dm.tokens, 'Name').fill('Bryn');
  await swap();
  await until(() => dm.view().scenes.list.length === 0, 'the other campaign');
  assert.equal(await field(dm.tokens, 'Name').inputValue(), 'Bryn');
  await press(dm.tokens, 'Add');
  await until(() => client.view().open.tokens.some((x) => x.name === 'Bryn'), 'Bryn');
  assert.deepEqual(dm.problems, []);
});

test('after an import, a missing portrait and a missing sound are named', async (t) => {
  const s = await stage(t);
  const { client, server } = s;
  const send = async (path: string, body: Uint8Array<ArrayBuffer> | string = ''): Promise<Response> => {
    const reply = await fetch(`${client.url}${path}`, { method: 'POST', headers: { origin: client.url, cookie: client.cookie }, body });
    assert.equal(reply.status, 200, path);
    return reply;
  };
  const photo = await paint(200, 200, (x, y) => [x, y, 90]).png().toBuffer();
  const { portraitId } = await (await send('/api/portraits?x=0&y=0&side=1', new Uint8Array(photo))).json() as { portraitId: string };
  await client.must({ name: 'token.portrait', tokenId: s.kira, portraitId, art: 'ranger' });
  const { soundId } = await (await send('/api/sounds?name=Drips&group=ambience&tags=', new Uint8Array(wav(400)))).json() as { soundId: string };
  await client.must({
    name: 'scene.edit', sceneId: s.scene, text: 'Ambush', mapId: s.cave, handoutId: null,
    sound: { musicId: null, ambienceIds: [soundId], musicVolume: 50, ambienceVolume: 40 },
  });
  await rm(join(server.dataDir, 'pictures', portraitId), { recursive: true });
  await rm(join(server.dataDir, 'sounds'), { recursive: true });
  const path = join(await tempDir(t, 'file'), 'x.dmtoolkit');
  await writeFile(path, new Uint8Array(await (await send('/api/campaign-file/export')).arrayBuffer()));

  const to = await room(t);
  const dm = await openDm(to.browser, to.server.url, LAPTOP);
  await dm.tab('Setup');
  const chooser = dm.page.waitForEvent('filechooser');
  await press(dm.setup, 'Import campaign');
  await (await chooser).setFiles(path);
  await press(dm.dialog, 'Replace');
  await seen(dm.setup, 'Campaign imported. To go back, restore the backup "Before import".');
  await openToken(dm, 'Kira');
  await seen(dm.tokens, 'Portrait missing. Choose it again.');
  await openScenes(dm);
  await to.client.waitFor((v) => v.sound.outputs.sounds.state === 'ready', 'the table to be able to play');
  await press(dm.maps, 'Start: Ambush');
  await dm.message.getByText('"Ambush" started. Kira came along. "Drips" is missing and was left out.').waitFor();
  assert.deepEqual(dm.problems, []);
});

test('a scene keeps its handout and sounds while the lists of the form are old or do not load', async (t) => {
  const s = await stage(t);
  const { client } = s;
  await client.must({ name: 'handout.text', text: 'Map of the cave', body: 'Turn left.' });
  const handoutId = (await client.handouts())[0]?.id ?? '';
  const upload = async (name: string, level: number): Promise<string> => {
    const reply = await fetch(`${client.url}/api/sounds?name=${name}&group=ambience&tags=`, {
      method: 'POST', headers: { origin: client.url, cookie: client.cookie }, body: new Uint8Array(wav(400, level)),
    });
    return (await reply.json() as { soundId: string }).soundId;
  };
  const rain = await upload('Rain', 40);
  const edit = (ambienceIds: string[]): Promise<string> => client.must({
    name: 'scene.edit', sceneId: s.scene, text: 'Ambush', mapId: s.cave, handoutId,
    sound: { musicId: null, ambienceIds, musicVolume: 50, ambienceVolume: 40 },
  });
  await edit([rain]);
  const old = await backup(client);
  await client.must({ name: 'handout.delete', handoutId });

  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  await openSceneForm(dm, 'Ambush');
  await until(async () => await menu(dm, 'Handout').isEnabled(), 'the list of handouts');
  await press(dm.maps, 'Cancel');
  await dm.tab('Tokens');
  await restore(client, old);
  await edit([rain, await upload('Wind', 50)]);
  await until(() => dm.view().scenes.list[0]?.sound?.ambienceIds.length === 2, 'the scene');
  const before = sceneNow(client);
  assert.equal(before?.handoutId, handoutId);

  // First the lists do not come at all, then they do.
  let isBroken = true;
  for (const path of ['**/api/handouts', '**/api/sounds']) await dm.page.route(path, (route) => (isBroken ? route.fulfill({ status: 503 }) : route.continue()));
  await openSceneForm(dm, 'Ambush');
  await seen(dm.maps, 'The handouts did not load.');
  await field(dm.maps, 'Name').fill('Trap');
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Trap" saved.');
  assert.deepEqual(sceneNow(client), { ...before, name: 'Trap' });
  isBroken = false;
  await openSceneForm(dm, 'Trap');
  await press(dm.maps.locator('.pn-warning', { hasText: 'The handouts did not load.' }), 'Try again');
  await press(dm.maps.locator('.pn-warning', { hasText: 'The sounds did not load.' }), 'Try again');
  await until(async () => await menu(dm, 'Handout').inputValue() === handoutId, 'the handout in the form');
  await seen(dm.maps, 'Wind');
  // With a list that is up to date, what was deleted goes.
  await client.must({ name: 'handout.delete', handoutId });
  await until(async () => await menu(dm, 'Handout').isEnabled() && await menu(dm, 'Handout').inputValue() === '', 'no handout');
  await press(dm.maps, 'Save');
  await seen(dm.maps, '"Trap" saved.');
  assert.deepEqual(sceneNow(client), { ...before, name: 'Trap', handoutId: null });
  assert.deepEqual(dm.problems.filter((x) => !x.includes('503')), []);
});

test('a map of the campaign from before a restore was not deleted, and a map that was deleted is', async (t) => {
  const s = await stage(t);
  const { client } = s;
  const old = await backup(client);
  const temple = await client.starterMap('forest-road', false);
  const both = [await openDm(s.browser, s.server.url, LAPTOP), await openDm(s.browser, s.server.url, PHONE)];
  const openMap = async (dm: Dm, name: string): Promise<void> => {
    await dm.tab('Maps');
    await dm.maps.getByRole('radio', { name: 'Maps' }).check();
    await press(dm.maps, new RegExp(`^Open:? ${name}`));
    await until(() => dm.view().open.id === client.view().maps.find((m) => m.name === name)?.id, name);
  };
  for (const dm of both) await openMap(dm, 'Forest road');
  const notice = (dm: Dm): Locator => dm.page.locator('#notice-map');
  await restore(client, old);
  for (const dm of both) {
    await until(() => !dm.view().maps.some((m) => m.id === temple) && dm.view().open.id === s.tavern, 'the campaign from before');
    await sleep(300);
    assert.equal(await notice(dm).isVisible(), false);
  }
  const [dm] = both;
  assert.ok(dm);
  await openMap(dm, 'Cave');
  await client.must({ name: 'map.delete', mapId: s.cave });
  await notice(dm).getByText('This map was deleted.').waitFor();
  assert.deepEqual(both.flatMap(({ problems }) => problems), []);
});

test('details typed from the fight list, with another map open, keep the initiative', async (t) => {
  const s = await stage(t);
  const { client } = s;
  const tom = await client.addToken({ text: 'Tom', art: 'paladin', at: { col: 6, row: 6 } });
  await client.must({ name: 'fight.make', mapId: s.tavern, groups: [{ tokenIds: [tom], score: 12, modifier: 3 }], lines: [] });
  await client.must({ name: 'fight.start', fightId: client.view().fight?.id ?? '' });
  await client.must({ name: 'map.open', mapId: s.cave });
  await client.must({ name: 'table.show', mapId: s.cave });
  const dm = await openDm(s.browser, s.server.url, LAPTOP);
  assert.equal(dm.view().open.id, s.cave);
  await dm.tab('Initiative');
  await dm.fight.getByRole('button', { name: /^Tom/ }).click();
  await press(dm.sheet, 'Character: Tom');
  await pace();
  await press(dm.sheet, 'Type them');
  assert.equal(await field(dm.sheet, 'Initiative').inputValue(), '+3');
  await field(dm.sheet, 'Armor class').fill('18');
  await press(dm.sheet, 'Save');
  await seen(dm.sheet, 'Saved.');
  const now = client.view().characters.find(({ tokenId }) => tokenId === tom);
  assert.deepEqual([now?.ac, now?.modifier], [18, 3]);
  assert.deepEqual(dm.problems, []);
});
