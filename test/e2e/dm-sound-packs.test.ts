/** Sound packs in the DM page: the screen that switches them, and what the library shows. The last tests have the real server. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, Locator, Page } from 'playwright';
import type { SoundInfo } from '../../src/shared/protocol.ts';
import { SOUND_PACKS } from '../../src/shared/sound-packs.ts';
import { checkLayout } from './dm-info-fake.ts';
import { fakeSound, SECOND, sound } from './dm-sound-fake.ts';
import type { SoundFake } from './dm-sound-fake.ts';
import { joinAsDm, openDm, openPage, openTable, startBrowser, startServer, until } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
const FULL = 'The library is full (500 sounds).';

const shots = process.env['SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (shots === undefined) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `packs-${name}.png`) });
}

const packSounds = (pack: string, names: readonly string[], more: Partial<SoundInfo> = {}): SoundInfo[] =>
  names.map((name) => sound(`${pack}-${name}`, name, { pack, durationMs: 12 * SECOND, ...more }));
const CATALOGUE = (): SoundInfo[] => [
  ...packSounds('basics', ['Battle', 'Quiet travel'], { tags: ['travel'] }),
  ...packSounds('basics', ['Roar', 'Thunder'], { group: 'effect' }),
  ...packSounds('space', ['Strange stars', 'Space battle'], { tags: ['stars'] }),
  ...packSounds('space', ['Ship hum'], { group: 'ambience', tags: ['ship'] }),
  ...packSounds('space', ['Airlock', 'Scanner'], { group: 'effect', tags: ['ship'] }),
  ...packSounds('table', ['Applause', 'Boing'], { group: 'effect' }),
];

interface Dm { page: Page; tab: Locator; fake: SoundFake; problems: string[] }
/** Basics and Table moments are on and complete, and there is one sound of the DM's own. */
async function dm(t: TestContext, options: BrowserContextOptions = LAPTOP, prepare?: (fake: SoundFake) => void): Promise<Dm> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let made: SoundFake | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    made = await fakeSound(p, [sound('own', 'My song', { tags: ['mine'] }), ...CATALOGUE().filter(({ pack }) => pack !== 'space')]);
    made.catalogue = CATALOGUE();
    for (const id of ['basics', 'table']) made.packsOn.add(id);
    prepare?.(made);
  });
  await joinAsDm(page);
  await page.locator('#tabs').getByRole('button', { name: 'Sound', exact: true }).click();
  return { page, problems, fake: made ?? assert.fail('No fake'), tab: page.locator('#sound') };
}

const button = (inside: Locator, name: string | RegExp): Locator => inside.getByRole('button', { name, exact: true }).filter({ visible: true });
const press = (inside: Locator, name: string | RegExp): Promise<void> => button(inside, name).click();
const field = (inside: Locator, name: string): Locator => inside.getByLabel(name, { exact: true }).filter({ visible: true });
const seen = (inside: Locator, text: string): Promise<void> => inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);
const waitFocus = (what: Locator, name: string): Promise<number> => until(() => focused(what), `the focus on ${name}`);
const heading = (inside: Locator, name: string): Locator => inside.getByRole('heading', { name, exact: true }).filter({ visible: true });
const group = (tab: Locator, name: string): Promise<void> => tab.getByRole('radio', { name, exact: true }).filter({ visible: true }).first().check();
const names = (tab: Locator): Promise<string[]> => tab.locator('.snd-row .pn-name').allInnerTexts();
const optionsOf = (select: Locator): Promise<string[]> => select.locator('option').allInnerTexts();
const isOn = async (what: Locator): Promise<boolean> => (await what.getAttribute('aria-pressed')) === 'true';
/** What a screen reader says after the name. */
const described = (what: Locator): Promise<string> => what.evaluate((e) => (e.getAttribute('aria-describedby') ?? '').split(' ')
  .map((id) => document.getElementById(id)?.textContent ?? '').filter(Boolean).join(' '));
const waitHint = (what: Locator, text: string): Promise<number> => until(async () => (await described(what)) === text, `"${text}"`);
const alertIn = (tab: Locator): Locator => tab.getByRole('alert').filter({ visible: true });

/** Everything the page announces, in order. */
async function listenTo(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    const live = document.getElementById('live');
    if (live) new MutationObserver(() => {
      const text = live.textContent?.trim() ?? '';
      if (text !== '' && text !== said.at(-1)) said.push(text);
    }).observe(live, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { said: string[] }).said);
}

test('the screen has every pack under its heading, and Back returns to its button', async (t) => {
  for (const [size, options] of [['laptop', LAPTOP], ['phone', PHONE]] as const) {
    const { page, tab, problems } = await dm(t, options);
    await seen(tab, 'My song');
    await checkLayout(page, tab);
    const [title, packs, add] = await Promise.all([heading(tab, 'Library'), button(tab, 'Sound packs'), button(tab, 'Add sound')]
      .map(async (what) => await what.boundingBox() ?? assert.fail('Not on screen')));
    assert.ok(title && packs && add);
    assert.deepEqual([packs.y, Math.round(packs.width)], [add.y, Math.round(add.width)], 'one row, equal widths');
    assert.ok(add.height < 50, 'its words on one line');
    assert.equal(packs.y >= title.y + title.height, size === 'laptop', 'below the heading only where they do not fit beside it');
    await shot(page, `${size}-library`);
    await press(tab, 'Sound packs');
    await waitFocus(heading(tab, 'Sound packs'), 'the title');
    await seen(tab, '7 of 500 sounds used. Packs that are off still count.');
    assert.deepEqual(await tab.getByRole('heading', { level: 3 }).filter({ visible: true }).allInnerTexts(),
      ['Other worlds', 'High fantasy', 'Modern and future', 'Any game']);
    const switches = tab.locator('.pn-switch').filter({ visible: true });
    assert.deepEqual(await switches.allInnerTexts(), SOUND_PACKS.map(({ name }) => name));
    assert.deepEqual([await isOn(button(tab, 'Basics')), await isOn(button(tab, 'Space and sci-fi'))], [true, false]);
    assert.equal(await described(button(tab, 'Space and sci-fi')), '5 sounds');
    for (const one of await switches.all()) assert.ok(((await one.boundingBox())?.height ?? 0) >= 48);
    await checkLayout(page, tab);
    await shot(page, `${size}-screen`);
    await press(tab, 'Sound');
    await waitFocus(button(tab, 'Sound packs'), 'Sound packs');
    assert.deepEqual(problems, []);
    if (size === 'laptop') continue;
    const [pack, tag] = [await field(tab, 'Pack').boundingBox(), await field(tab, 'Tag').boundingBox()];
    assert.ok(pack && tag && pack.y === tag.y && pack.x < tag.x, 'side by side where there is room');
    await shot(page, 'phone-filters');
  }
});

test('a pack is switched on and off with the keyboard: one command, the answer decides, and it is said once', async (t) => {
  const { page, tab, fake } = await dm(t);
  await press(tab, 'Sound packs');
  const space = button(tab, 'Space and sci-fi');
  const said = await listenTo(page);
  let answer: () => void = () => undefined;
  fake.hold('sound.pack', new Promise((resolve) => { answer = resolve; }));
  await space.focus();
  await page.keyboard.press('Space');
  await waitHint(space, 'Adding sounds…');
  for (const key of ['Enter', 'Space']) await page.keyboard.press(key);
  assert.deepEqual([await isOn(space), await focused(space)], [false, true]);
  answer();
  await until(() => isOn(space), 'the pack to be on');
  await waitHint(space, '5 sounds');
  assert.deepEqual(fake.sent('sound.pack'), [{ name: 'sound.pack', packId: 'space', on: true }]);
  assert.equal(await focused(space), true);
  await until(async () => (await said()).length > 0, 'the announcement');

  await page.keyboard.press('Enter');
  await until(async () => !(await isOn(space)), 'the pack to be off');
  await until(async () => (await said()).length > 1, 'the second announcement');
  assert.deepEqual(await said(), ['Space and sci-fi on. 5 sounds.', 'Space and sci-fi off.']);
  assert.equal(fake.sounds.filter(({ pack }) => pack === 'space').length, 5, 'nothing is deleted');

  // All deleted: on again adds nothing, and offers to put them back.
  fake.sounds = fake.sounds.filter(({ pack }) => pack !== 'space');
  fake.changed();
  await page.keyboard.press('Enter');
  await waitHint(space, '0 of 5 sounds in your library.');
  await button(tab, 'Put back 5 sounds in Space and sci-fi').waitFor();
  await page.keyboard.press('Enter');
  await until(async () => !(await isOn(space)), 'the pack to be off again');

  // Tab goes from pack to pack.
  await page.keyboard.press('Tab');
  assert.equal(await focused(button(tab, 'Gothic horror')), true);
});

test('deleted sounds are put back, and the focus goes to the switch', async (t) => {
  const { page, tab, fake } = await dm(t, LAPTOP, (f) => {
    f.packsOn.add('space');
    f.sounds.push(...f.catalogue.filter(({ name }) => ['Strange stars', 'Ship hum', 'Scanner'].includes(name)));
  });
  await press(tab, 'Sound packs');
  const space = button(tab, 'Space and sci-fi');
  assert.equal(await described(space), '3 of 5 sounds in your library.');
  const putBack = button(tab, 'Put back 2 sounds in Space and sci-fi');
  assert.equal(await putBack.innerText(), 'Put back 2 sounds');
  const said = await listenTo(page);
  await putBack.focus();
  await page.keyboard.press('Enter');
  await waitFocus(space, 'the switch');
  await waitHint(space, '2 sounds put back.');
  assert.equal(await button(tab, /^Put back/).count(), 0);
  await until(async () => (await said()).includes('2 sounds put back.'), 'the announcement');

  // One is deleted on another device: what was said before is no longer true.
  fake.sounds = fake.sounds.filter(({ name }) => name !== 'Scanner');
  fake.changed();
  await waitHint(space, '4 of 5 sounds in your library.');
  const one = button(tab, 'Put back 1 sound in Space and sci-fi');
  await one.focus();
  // Another device puts it back.
  fake.sounds = [...fake.sounds, ...fake.catalogue.filter(({ name }) => name === 'Scanner')];
  fake.changed();
  await waitFocus(space, 'the switch, as the button has gone');
  await waitHint(space, '5 sounds');
});

test('a full library: a part is added, or none and the pack stays off', async (t) => {
  const { tab, fake } = await dm(t, LAPTOP, (f) => { f.room = f.sounds.length; });
  await press(tab, 'Sound packs');
  const space = button(tab, 'Space and sci-fi');
  await space.click();
  await alertIn(tab).getByText(`Not added. ${FULL} Delete some first. Sounds in packs that are off count too.`, { exact: true }).waitFor();
  assert.deepEqual([await isOn(space), await focused(space)], [false, true]);

  fake.room += 2;
  await space.click();
  const part = `Added 2 of 5 sounds. ${FULL} Delete some, then put back the rest.`;
  await alertIn(tab).getByText(part, { exact: true }).waitFor();
  assert.equal(await isOn(space), true);
  assert.equal(await described(space), part);
  const putBack = button(tab, 'Put back 3 sounds in Space and sci-fi');
  await putBack.click();
  await alertIn(tab).getByText(`No room. ${FULL}`, { exact: true }).waitFor();
  assert.equal(await focused(putBack), true);
  fake.room += 1;
  await putBack.click();
  await waitHint(space, `1 sound put back. 2 did not fit. ${FULL}`);

  // Opened again, it says how it is.
  await press(tab, 'Sound');
  await press(tab, 'Sound packs');
  assert.equal(await described(space), '3 of 5 sounds in your library.');
});

test('hints name missing files and quick effects that stay, and other failures are said', async (t) => {
  const { page, tab, fake } = await dm(t, LAPTOP, (f) => {
    f.filesMissing.set('basics', 1).set('horror', 2);
    f.sounds = f.sounds.map((s) => (s.pack === 'basics' && s.group === 'effect' ? { ...s, quick: s.name === 'Roar' ? 0 : 1 } : s));
  });
  await press(tab, 'Sound packs');
  const basics = button(tab, 'Basics');
  assert.equal(await described(basics), '4 sounds. 1 file is missing. Update or reinstall the app.');
  assert.equal(await described(button(tab, 'Gothic horror')), '0 sounds. 2 files are missing. Update or reinstall the app.');
  fake.filesMissing.clear();
  await basics.click();
  await waitHint(basics, '4 sounds. 2 sounds stay in Quick effects. To remove one, switch this pack on and edit it.');
  await press(tab, 'Sound');
  await button(tab, 'Roar, effect').click();
  await until(() => fake.sent('sound.play').length === 1, 'the quick effect of a pack that is off');
  await press(tab, 'Sound packs');

  fake.failNext('sound.pack', 'save-failed');
  await basics.click();
  await alertIn(tab).getByText(/^Changes cannot be saved\./).waitFor();
  assert.equal(await isOn(basics), false);

  // The answer never comes.
  fake.swallow('sound.pack');
  await basics.click();
  await until(() => fake.sent('sound.pack').length === 3, 'the command');
  fake.down();
  await alertIn(tab).getByText('The connection was lost. Check this pack before you try again.', { exact: true }).waitFor();
  await until(() => basics.isDisabled(), 'the switches to be off');
  assert.equal(await focused(basics), true);
  await basics.dispatchEvent('click');
  fake.up();
  await until(async () => !(await basics.isDisabled()), 'the connection');
  assert.equal(await alertIn(tab).count(), 1, 'the DM can still read it');
  assert.equal(fake.sent('sound.pack').length, 3);

  fake.patch = (view) => (view.activity = { kind: 'test', phase: 'running', withVideo: true, endsInMs: 60_000, fps: 60 });
  fake.push();
  await page.locator('#tabs').getByRole('button', { name: 'Sound', exact: true }).click();
  await seen(tab, 'Not available during the load test.');
  assert.equal(await basics.isDisabled(), true);
  assert.equal(await page.locator('#sound .pn-switch[aria-disabled="true"]').filter({ visible: true }).count(), SOUND_PACKS.length);
});

test('the Pack filter joins the others, is remembered, and falls back to all packs', async (t) => {
  const { page, tab, fake } = await dm(t);
  const pack = field(tab, 'Pack');
  await seen(tab, 'My song');
  assert.deepEqual(await names(tab), ['Battle', 'My song', 'Quiet travel']);
  assert.deepEqual(await optionsOf(pack), ['All packs', 'Basics', 'Table moments', 'Your sounds']);
  assert.deepEqual(await optionsOf(field(tab, 'Tag')), ['All tags', 'mine', 'travel']);

  await field(tab, 'Tag').selectOption('mine');
  await pack.selectOption('Basics');
  assert.deepEqual(await names(tab), ['Battle', 'Quiet travel']);
  assert.deepEqual([await field(tab, 'Tag').inputValue(), await optionsOf(field(tab, 'Tag'))], ['', ['All tags', 'travel']]);
  await pack.selectOption('Your sounds');
  assert.deepEqual(await names(tab), ['My song']);

  // It stays with another group, and says what is empty.
  await pack.selectOption('Table moments');
  await seen(tab, 'No music in Table moments.');
  await group(tab, 'Effects');
  assert.deepEqual(await names(tab), ['Applause', 'Boing']);
  await group(tab, 'Ambience');
  await seen(tab, 'No ambience in Table moments.');
  await shot(page, 'empty');
  await press(tab, 'Show all packs');
  await waitFocus(pack, 'Pack');
  await seen(tab, 'No ambience yet. Press Add sound or Sound packs.');
  assert.equal(await button(tab, 'Show all packs').count(), 0);

  await pack.selectOption('Table moments');
  await page.reload();
  await page.locator('#tabs').getByRole('button', { name: 'Sound', exact: true }).click();
  await until(async () => (await pack.inputValue()) === 'table', 'the pack to be remembered');

  // Switched off on another device.
  fake.packsOn.delete('table');
  fake.changed();
  await until(async () => (await pack.inputValue()) === '', 'all packs');
  assert.deepEqual(await optionsOf(pack), ['All packs', 'Basics', 'Your sounds']);
  fake.packsOn.clear();
  fake.changed();
  await pack.waitFor({ state: 'hidden' });
  assert.deepEqual(await names(tab), ['My song'], 'only the sounds of no pack are left');
});

test('a row that another device takes away gives the focus to the heading', async (t) => {
  const { tab, fake } = await dm(t);
  await seen(tab, 'Battle');
  await button(tab, 'Edit Battle').focus();
  fake.packsOn.delete('basics');
  fake.changed();
  await waitFocus(heading(tab, 'Library'), 'Library');
});

test('a pack sound says where it is from, how it comes back, and what helps if its file is missing', async (t) => {
  const { page, tab } = await dm(t, LAPTOP, (f) => {
    f.sounds = f.sounds.map((s) => (s.name === 'Boing' ? { ...s, missing: true } : s));
  });
  await press(tab, 'Edit Battle');
  await seen(tab, '0:12 · Basics');
  await press(tab, 'Delete');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Delete "Battle"? You can put it back from Sound packs. Your changes to it will be lost.', { exact: true }).waitFor();
  await press(dialog, 'Keep');
  await press(tab, 'Sound');
  await press(tab, 'Edit My song');
  await seen(tab, '2:00');
  await press(tab, 'Delete');
  await dialog.getByText('Delete "My song"? This cannot be undone.', { exact: true }).waitFor();
  await press(dialog, 'Keep');
  await press(tab, 'Sound');
  await group(tab, 'Effects');
  await seen(tab, 'File missing. Update or reinstall the app.');
  await press(tab, 'Edit Boing');
  await seen(tab, 'File missing. Update or reinstall the app.');
});

test('with the real server: a pack is filled, shown, hidden, and its sounds stay in a scene that has them', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const { page, problems } = await openPage(browser, server.url, LAPTOP);
  await joinAsDm(page);
  const [tab, maps] = [page.locator('#sound'), page.locator('#maps')];
  const tabTo = (name: string): Promise<void> => page.locator('#tabs').getByRole('button', { name, exact: true }).click();
  await tabTo('Sound');
  await press(tab, 'Sound packs');
  const space = button(tab, 'Space and sci-fi');
  const total = Number.parseInt(await described(space), 10);
  assert.ok(total > 0);
  await space.click();
  await until(() => isOn(space), 'the pack to be on');
  await waitHint(space, `${total} sounds`);
  await shot(page, 'real-screen');
  await press(tab, 'Sound');
  await field(tab, 'Pack').selectOption('Space and sci-fi');
  await group(tab, 'Ambience');
  await seen(tab, 'Ship hum');
  await shot(page, 'real-library');

  // A scene with one of them.
  await tabTo('Maps');
  await maps.getByRole('radio', { name: 'Scenes' }).check();
  await maps.getByRole('button', { name: /^Add scene/ }).first().click();
  await maps.getByRole('radio', { name: 'Change it' }).check();
  const ambience = maps.getByRole('combobox', { name: 'Ambience', exact: true });
  await until(() => ambience.isEnabled(), 'the sounds');
  await ambience.selectOption('Ship hum');
  await button(maps, 'Add this ambience').click();
  await press(maps, 'Save');
  await tabTo('Sound');
  await press(tab, 'Sound packs');
  await space.click();
  await until(async () => !(await isOn(space)), 'the pack to be off');
  await press(tab, 'Sound');
  await until(async () => (await names(tab)).includes('Rain') && !(await names(tab)).includes('Ship hum'), 'the library without it');

  await tabTo('Maps');
  await maps.getByRole('button', { name: /^More: / }).click();
  await maps.getByRole('button', { name: /^Edit/ }).filter({ visible: true }).first().click();
  await seen(maps, 'Ship hum');
  const others = await optionsOf(ambience);
  assert.ok(others.includes('Rain') && !others.includes('Ship engine') && !others.includes('Ship hum'));
  await button(maps, 'Remove Ship hum from this scene').click();
  assert.ok((await optionsOf(ambience)).includes('Ship hum'), 'it can be chosen again');
  assert.deepEqual(problems, []);

  for (const script of ['table', 'phone']) {
    const text = await (await fetch(`${server.url}/web/${script}.js`)).text();
    assert.ok(text.length > 1000 && !SOUND_PACKS.some(({ name }) => name.length > 8 && text.includes(name)), `${script} has no pack names`);
  }
});

test('with the real server: a pack that goes off keeps its music playing and its quick effects, and fast taps count once', async (t) => {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  await openTable(browser, server.url);
  const { page, problems } = await openDm(browser, server.url);
  await page.locator('#tabs').getByRole('button', { name: 'Sound', exact: true }).click();
  const tab = page.locator('#sound');
  await tab.getByRole('button', { name: /^Play Battle,/ }).click();
  await tab.getByRole('button', { name: 'Stop Battle', exact: true }).first().waitFor();
  const quick = await tab.locator('.snd-quick:visible').count();
  assert.equal(quick, 6);

  await tab.getByRole('button', { name: 'Sound packs', exact: true }).click();
  const basics = tab.getByRole('button', { name: 'Basics', exact: true });
  await basics.evaluate((e: HTMLElement) => { for (let i = 0; i < 6; i += 1) e.click(); });
  await until(async () => (await basics.getAttribute('aria-pressed')) === 'false', 'Basics to be off');
  await tab.getByText('6 sounds stay in Quick effects.', { exact: false }).waitFor();
  assert.equal(await basics.getAttribute('aria-pressed'), 'false');

  await tab.getByRole('button', { name: 'Sound', exact: true }).click();
  assert.equal(await tab.locator('.snd-library').getByRole('button', { name: /^(Play|Stop) Battle/ }).count(), 0, 'gone from the library');
  await tab.locator('.snd-now').getByText('Battle', { exact: true }).waitFor();
  assert.equal(await tab.locator('.snd-quick:visible').count(), quick);
  assert.deepEqual(problems, []);
});
