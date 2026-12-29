/** The Sound tab in the real page, against a stand-in for the server's sound desk. */
import assert from 'node:assert/strict';
import { truncate, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BrowserContextOptions, Locator, Page } from 'playwright';
import type { PlayProblem, PlayState, SoundInfo } from '../../src/shared/protocol.ts';
import { fakeSound, MINUTE, SECOND, silent, sound } from './dm-sound-fake.ts';
import type { SoundFake } from './dm-sound-fake.ts';
import { fakeYouTube } from './helpers.ts';
import { joinAsDm, openPage, startBrowser, startServer, tempDir, until } from './real-helpers.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
const SIZES = [['laptop', LAPTOP], ['phone', PHONE]] as const;
const MB = 1024 * 1024;
const NOT_SENT = 'Not sent. Try again.';
const VIDEO = 'https://youtu.be/M7lc1UVf-VE';

const LIBRARY = (): SoundInfo[] => [
  sound('battle', 'Battle', { tags: ['fight'], durationMs: 4 * MINUTE }),
  sound('tavern', 'Tavern evening', { tags: ['tavern', 'calm'], durationMs: 125 * SECOND }),
  sound('storm', 'Storm at sea', { durationMs: null, videoId: 'M7lc1UVf-VE' }),
  sound('sirens', 'Sirens', { durationMs: null, videoId: 'M7lc1UVf-VA' }),
  sound('rain', 'Rain', { group: 'ambience' }),
  sound('wind', 'Wind', { group: 'ambience' }),
  sound('fireball', 'Fireball', { group: 'effect', durationMs: 2 * SECOND, quick: 0 }),
  sound('dragon', 'The ancient red dragon roars at us', { group: 'effect', durationMs: 3 * SECOND, quick: 2 }),
  sound('glass', 'Glass', { group: 'effect', durationMs: SECOND }),
];

interface Dm { page: Page; tab: Locator; fake: SoundFake; problems: string[]; dialog: Locator }

async function dm(
  t: TestContext, options: BrowserContextOptions = LAPTOP, sounds = LIBRARY(), prepare?: (fake: SoundFake, page: Page) => Promise<void> | void,
): Promise<Dm> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let made: SoundFake | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    await fakeYouTube(p);
    made = await fakeSound(p, sounds);
    await prepare?.(made, p);
  });
  await joinAsDm(page);
  await tabTo(page, 'Sound');
  return { page, problems, fake: made ?? assert.fail('No fake'), tab: page.locator('#sound'), dialog: page.getByRole('dialog') };
}

const tabTo = (page: Page, name: string): Promise<void> =>
  page.locator('#tabs').getByRole('button', { name, exact: true }).click();
const button = (inside: Locator, name: string | RegExp): Locator =>
  inside.getByRole('button', { name, exact: true }).filter({ visible: true });
const press = (inside: Locator, name: string | RegExp): Promise<void> => button(inside, name).click();
const field = (inside: Locator, name: string): Locator => inside.getByLabel(name, { exact: true }).filter({ visible: true });
const seen = (inside: Locator, text: string): Promise<void> =>
  inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);
const waitFocus = (what: Locator, name: string): Promise<number> => until(() => focused(what), `the focus on ${name}`);
const spoken = (page: Page): Promise<string> => page.locator('#live').innerText().then((s) => s.trim());
const heard = (page: Page, text: string): Promise<number> =>
  until(async () => (await page.locator('#live').textContent())?.trim() === text, `"${text}" to be announced`);
const group = (tab: Locator, name: string): Promise<void> => tab.getByRole('radio', { name, exact: true }).filter({ visible: true }).first().check();
const box = async (what: Locator) => await what.boundingBox() ?? assert.fail('Not on screen');
const heading = (tab: Locator, name: string): Locator => tab.getByRole('heading', { name, exact: true }).filter({ visible: true });

async function checkLayout(page: Page, inside: Locator): Promise<void> {
  const small = await inside.evaluate((host) => [...host.querySelectorAll('button, a, select, input:not([type=checkbox], [type=radio], [type=file]), label:has(input)')]
    .map((e) => ({ text: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box: b }) => b.width > 0 && (b.width < 43.9 || b.height < 43.9 || b.right > innerWidth + 0.5 || b.left < 0))
    .map(({ text, box: b }) => `${text} ${b.width} x ${b.height} at ${b.left}`));
  assert.deepEqual(small, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await inside.evaluate((host) => host.scrollWidth <= host.clientWidth), true, 'the panel scrolls sideways');
}

test('phone: six tabs, and the effects and the music row are in sight without scrolling', async (t) => {
  const nine = Array.from({ length: 9 }, (_, i) => sound(`e${i}`, `Effect number ${i}`, { group: 'effect', durationMs: SECOND, quick: i }));
  const { page, tab, fake, problems } = await dm(t, PHONE, [...LIBRARY().filter((s) => s.quick === null), ...nine]);
  assert.deepEqual(await page.locator('#tabs button:visible').allInnerTexts(), ['Map', 'Tokens', 'Initiative', 'Sound', 'Maps', 'Setup']);
  await tab.getByText('Battle', { exact: true }).waitFor({ state: 'attached' });
  fake.sound.music = { playId: 'p', soundId: 'battle', name: 'Battle', state: 'playing', why: null };
  fake.push();
  const row = await box(button(tab, 'Stop Battle').first());
  const tabs = await box(page.locator('#tabs'));
  assert.ok(row.y + row.height <= tabs.y, `the music row ends at ${row.y + row.height}, the tabs start at ${tabs.y}`);
  for (let i = 0; i < 9; i += 1) {
    const b = await box(button(tab, `Effect number ${i}, effect`));
    assert.ok(b.height >= 56 && b.width >= 100);
  }
  const stopAll = await box(button(tab, 'Stop all'));
  assert.ok(stopAll.height >= 48);
  assert.ok((await box(button(tab, 'Effect number 2, effect'))).y - (stopAll.y + stopAll.height) >= 16);
  await checkLayout(page, tab);

  // The first row stays while the rest scrolls, and coming back starts at the top.
  await tab.evaluate((e) => (e.scrollTop = 500));
  assert.equal((await box(button(tab, 'Stop all'))).y, stopAll.y);
  await tabTo(page, 'Map');
  await tabTo(page, 'Sound');
  assert.equal(await tab.evaluate((e) => e.scrollTop), 0);
  assert.deepEqual(problems, []);
});

test('quick effects: each tap plays, nothing moves, and an empty place is kept', async (t) => {
  const { page, tab, fake } = await dm(t);
  assert.deepEqual(await page.locator('#tabs button:visible').allInnerTexts(), ['Tokens', 'Initiative', 'Sound', 'Maps', 'Setup']);
  const fireball = button(tab, 'Fireball, effect');
  const dragon = button(tab, 'The ancient red dragon roars at us, effect');
  const everything = (): Promise<string> => tab.evaluate((host) => JSON.stringify(
    [...host.querySelectorAll('button, h3, h4, .snd-nothing')].filter((e) => getComputedStyle(e).visibility === 'visible' && !e.textContent?.includes('Stop effects'))
      .map((e) => { const r = e.getBoundingClientRect(); return [e.textContent, r.x, r.y, r.width, r.height]; })));
  await seen(tab, '4:00 · fight');
  const before = await everything();
  const first = await box(fireball);
  const second = await box(dragon);
  assert.ok(second.x > first.x + 1.5 * first.width, 'the empty place between them is kept');

  const said = await spoken(page);
  await fireball.click();
  await fireball.click();
  await button(tab, 'Stop effects').waitFor();
  assert.equal(await everything(), before);
  assert.deepEqual(fake.sent('sound.play').map((c) => c.soundId), ['fireball', 'fireball']);
  assert.equal(await fireball.locator('svg').evaluate((e) => getComputedStyle(e).visibility), 'visible');
  assert.equal(await dragon.locator('svg').evaluate((e) => getComputedStyle(e).visibility), 'hidden');
  assert.equal(await spoken(page), said, 'effects are not announced');

  // The time of the tap is on the server's clock.
  const [{ at } = { at: 0 }] = fake.sent('sound.play');
  assert.ok(Number.isFinite(at) && at > 0);

  await press(tab, 'Stop effects');
  await until(() => fake.sound.effects.length === 0, 'the effects to stop');
  await waitFocus(heading(tab, 'Effects'), 'Effects');

  // A held Enter counts once.
  await fireball.focus();
  await page.keyboard.down('Enter');
  for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  assert.equal(fake.sent('sound.play').length, 3);
});

test('a tap that does not get through says so and is not kept', async (t) => {
  const { tab, fake } = await dm(t);
  const fireball = button(tab, 'Fireball, effect');
  fake.failNext('sound.play', 'late');
  await fireball.click();
  await seen(tab, NOT_SENT);
  fake.failNext('sound.play', 'no-output');
  await fireball.click();
  await seen(tab, 'The device that plays sound is not ready. Nothing can be heard.');
  fake.swallow('sound.play');
  const from = performance.now();
  await fireball.click();
  await seen(tab, NOT_SENT);
  assert.ok(performance.now() - from > 1900);
});

test('without quick effects the tab says how to make one', async (t) => {
  const { tab } = await dm(t, LAPTOP, []);
  await seen(tab, 'No quick effects. Open an effect in the library and turn on Quick effect.');
  await seen(tab, 'No music yet. Press Add sound or Sound packs.');
  await group(tab, 'Ambience');
  await seen(tab, 'No ambience yet. Press Add sound or Sound packs.');
  await group(tab, 'Effects');
  await seen(tab, 'No effects yet. Press Add sound or Sound packs.');
});

test('music and ambience are played from the library and stopped in Playing', async (t) => {
  const { page, tab, fake, problems } = await dm(t);
  await seen(tab, 'No music.');
  await seen(tab, 'No ambience.');
  const battle = button(tab, 'Play Battle, music, 4 minutes');
  const library = (): Promise<number> => tab.evaluate((e) => (e.querySelector('.snd-library')?.getBoundingClientRect().y ?? 0) + e.scrollTop);
  const before = await library();
  await battle.dblclick(); // the second tap within 0.6 s does not stop it
  await heard(page, 'Battle is playing.');
  assert.equal(fake.sent('sound.stop').length, 0);
  assert.equal(await library(), before, 'music starts without moving the page');
  await seen(tab, 'Playing');
  assert.equal(await tab.locator('.snd-row[data-on]').count(), 1);

  await press(tab, 'Play Tavern evening, music, 2 minutes');
  await heard(page, 'Tavern evening is playing.');
  await tab.locator('.snd-press[aria-label="Stop Tavern evening"]').waitFor();
  assert.equal(await button(tab, 'Stop Battle').count(), 0);

  await group(tab, 'Ambience');
  await press(tab, /^Play Rain/);
  await press(tab, /^Play Wind/);
  await until(() => fake.sound.ambience.length === 2, 'two loops');
  const playing = tab.locator('.snd-now');
  await press(playing, 'Stop Rain');
  await heard(page, 'Rain stopped.');
  await waitFocus(heading(playing, 'Ambience'), 'Ambience');

  await page.waitForTimeout(700);
  await tab.locator('.snd-press[aria-label="Stop Wind"]').click();
  await seen(tab, 'No ambience.');
  fake.failNext('sound.play', 'ambience-full');
  await press(tab, /^Play Rain/);
  await seen(tab, '6 ambience sounds are playing. Stop one first.');
  assert.deepEqual(problems, []);
});

test('Stop all keeps the focus, and Bring back is elsewhere', async (t) => {
  const { page, tab, fake } = await dm(t);
  await press(tab, /^Play Battle/);
  await button(tab.locator('.snd-now'), 'Stop Battle').waitFor();
  const stopAll = button(tab, 'Stop all');
  const place = await box(stopAll);
  await stopAll.click();
  await heard(page, 'All sound stopped.');
  assert.equal(await focused(stopAll), true);
  const back = button(tab, 'Bring back');
  const at = await box(back);
  assert.ok(at.y > place.y + place.height);
  assert.equal((await box(stopAll)).y, place.y);
  await back.click();
  await button(tab.locator('.snd-now'), 'Stop Battle').waitFor();
  await waitFocus(heading(tab, 'Playing'), 'Playing');
  await back.waitFor({ state: 'hidden' });

  // Nothing to bring back after effects alone.
  fake.sound.music = null;
  fake.push();
  await stopAll.click();
  await seen(tab, 'All sound stopped.');
  assert.equal(await back.count(), 0);
});

test('volumes step, repeat while held, and are said once', async (t) => {
  const { page, tab, fake } = await dm(t);
  const down = button(tab, 'Music volume down');
  const level = tab.getByRole('group', { name: 'Music volume' }).locator('.snd-level');
  await button(tab, 'Music volume up').click();
  await heard(page, 'Music 60%');
  assert.deepEqual(fake.sent('sound.volume').at(-1), { name: 'sound.volume', group: 'music', volume: 60 });

  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => said.push(document.getElementById('live')?.textContent ?? ''))
      .observe(document.getElementById('live')!, { childList: true, characterData: true, subtree: true });
  });
  const b = await box(down);
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.mouse.down();
  await page.waitForTimeout(1100);
  const soFar = fake.sent('sound.volume').length - 1;
  assert.ok(soFar >= 2 && soFar <= 4, `${soFar} steps in 1.1 s`);
  await until(async () => await level.innerText() === 'Off', 'the lowest level');
  await page.mouse.up();
  await heard(page, 'Music Off');
  assert.deepEqual(await page.evaluate(() => (window as unknown as { said: string[] }).said), ['Music Off']);
  assert.equal(await down.getAttribute('aria-disabled'), 'true');
  assert.equal(await focused(down), true, 'a button at its end keeps the focus');
  assert.equal(fake.sound.volumes.music, 0);

  fake.failNext('sound.volume', 'save-failed');
  await button(tab, 'Effects volume up').click();
  await tab.getByText('Changes cannot be saved.', { exact: false }).waitFor();
  await until(async () => await tab.getByRole('group', { name: 'Effects volume' }).locator('.snd-level').innerText() === '60%', 'the old level');
});

test('phone: a finger that scrolls from a volume button changes nothing', async (t) => {
  const { page, tab, fake } = await dm(t, PHONE);
  const b = await box(button(tab, 'Ambience volume up'));
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number): Promise<unknown> =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: b.x + 20, y }] });
  await touch('touchStart', b.y + 20);
  for (let i = 1; i <= 10; i += 1) await touch('touchMove', b.y + 20 - i * 15);
  await touch('touchEnd', 0);
  await until(async () => await tab.evaluate((e) => e.scrollTop) > 50, 'the panel to scroll');
  assert.equal(fake.sent('sound.volume').length, 0);
});

test('library: tags, search, and nothing found', async (t) => {
  const many = Array.from({ length: 12 }, (_, i) => sound(`x${i}`, `Song ${i + 1}`, { tags: i < 2 ? ['Calm'] : [] }));
  const { tab, fake } = await dm(t, LAPTOP, [...LIBRARY(), ...many]);
  const names = (): Promise<string[]> => tab.locator('.snd-row .pn-name').allInnerTexts();
  await seen(tab, 'Song 12');
  assert.deepEqual((await names()).slice(0, 4), ['Battle', 'Sirens', 'Song 1', 'Song 2']);
  assert.deepEqual(await field(tab, 'Tag').locator('option').allInnerTexts(), ['All tags', 'Calm', 'fight', 'tavern']);
  await field(tab, 'Tag').selectOption('Calm');
  assert.deepEqual(await names(), ['Song 1', 'Song 2', 'Tavern evening']);
  const search = field(tab, 'Find by name or tag');
  await search.fill('zzz');
  await seen(tab, 'No sounds match.');
  await press(tab, 'Clear search');
  assert.equal(await focused(search), true);
  assert.equal((await names()).length, 16);
  await search.fill('FIGHT');
  assert.deepEqual(await names(), ['Battle']);

  // A small group without tags has neither.
  await group(tab, 'Ambience');
  assert.equal(await search.count(), 0);
  assert.equal(await field(tab, 'Tag').count(), 0);
  // A list that comes in keeps what is there.
  const kept = await tab.locator('.snd-row').first().elementHandle();
  await button(tab, 'Edit Rain').focus();
  fake.sounds = [...fake.sounds, sound('birds', 'Birds', { group: 'ambience' })];
  fake.changed();
  await seen(tab, 'Birds');
  assert.equal(await focused(button(tab, 'Edit Rain')), true);
  assert.equal(await kept?.evaluate((e) => e.isConnected), true);
});

test('library: fetched only when it changes and is in sight; a failure can be tried again', async (t) => {
  let go = (): void => undefined;
  const { page, tab, fake } = await dm(t, LAPTOP, LIBRARY(), (f) => {
    f.listAnswer = async (route) => {
      await new Promise<void>((resolve) => (go = resolve));
      await route.fulfill({ status: 503, body: '' });
    };
  });
  await seen(tab, 'Loading sounds…');
  await until(() => fake.fetched === 1, 'the first fetch');
  fake.push();
  go();
  await seen(tab, 'The sounds did not load.');
  assert.equal(fake.fetched, 1);
  fake.listAnswer = null;
  await press(tab, 'Try again');
  await seen(tab, 'Battle');
  await tabTo(page, 'Maps');
  fake.changed();
  fake.push();
  await page.waitForTimeout(200);
  assert.equal(fake.fetched, 2);
  await tabTo(page, 'Sound');
  await until(() => fake.fetched === 3, 'the new list');
});

test('library: a list that came newer than the view does not hide a later change', async (t) => {
  const { page, tab, fake } = await dm(t);
  await seen(tab, 'Battle');
  const [first, second] = [fake.sounds, [...fake.sounds, sound('new', 'New song')]];
  // The list is ahead of the view that made the page ask.
  fake.listAnswer = (route) => route.fulfill({ json: { library: 'ahead', sounds: second } });
  fake.sound.library = 'asked';
  fake.push();
  await seen(tab, 'New song');
  const before = fake.fetched;
  fake.push();
  await page.waitForTimeout(200);
  assert.equal(fake.fetched, before, 'the view is only late');
  await tabTo(page, 'Maps');
  fake.sound.library = 'ahead';
  fake.push();
  await page.waitForTimeout(200);
  assert.equal(fake.fetched, before);
  // Another device puts everything back as it was.
  fake.listAnswer = (route) => route.fulfill({ json: { library: 'asked', sounds: first } });
  fake.sound.library = 'asked';
  fake.push();
  await tabTo(page, 'Sound');
  await tab.getByText('New song', { exact: true }).waitFor({ state: 'detached' });
});

test('a sound that could not be loaded says so and can be played again, from its row and from the library', async (t) => {
  const { page, tab, fake } = await dm(t);
  await group(tab, 'Ambience');
  await press(tab, /^Play Rain/);
  const row = tab.locator('.snd-playing');
  const fail = async (why: PlayProblem | null, text: string): Promise<void> => {
    await button(row, 'Stop Rain').waitFor();
    Object.assign(fake.sound.ambience[0] ?? assert.fail('Nothing plays'), { state: 'failed', why });
    fake.push();
    await seen(row, text);
  };
  await fail('missing', 'File missing. Delete this and upload it again.');
  assert.equal(await button(row, 'Try again').count(), 0);
  await fail('cannot-play', 'This device cannot play "Rain". Save it as MP3 and upload it again.');
  assert.equal(await button(row, 'Try again').count(), 0);
  await fail(null, '"Rain" could not be loaded. Try again.');
  await checkLayout(page, tab);

  await press(row, 'Try again');
  await until(() => fake.sent('sound.play').length === 2, 'the command');
  assert.equal(fake.sent('sound.play')[1]?.soundId, 'rain');
  await waitFocus(heading(tab, 'Ambience'), 'Ambience');
  await row.getByText('could not be loaded', { exact: false }).waitFor({ state: 'hidden' });

  await fail(null, '"Rain" could not be loaded. Try again.');
  await button(tab, /^Play Rain/).waitFor();
  await page.waitForTimeout(700); // or it would count as a double tap
  await press(tab, /^Play Rain/);
  await until(() => fake.sent('sound.play').length === 3, 'the command from the library');
  assert.equal(fake.sent('sound.stop').length, 0);
});

test('a missing file cannot be played, but a sound that plays can be stopped', async (t) => {
  const { tab, fake } = await dm(t, LAPTOP, [sound('lost', 'Lost song', { missing: true }),
    sound('gone', 'Gone', { group: 'effect', quick: 0, missing: true })]);
  await seen(tab, 'File missing. Delete this and upload it again.');
  assert.equal(await button(tab, /^Play Lost song/).isDisabled(), true);
  assert.equal(await button(tab, 'Gone, effect, file missing').isDisabled(), true);
  await button(tab, /^Play Lost song/).dispatchEvent('click');
  assert.equal(fake.sent('sound.play').length, 0);
});

for (const [size, options] of SIZES) {
  test(`${size}: a sound is edited`, async (t) => {
    const { page, tab, fake, dialog, problems } = await dm(t, options);
    await press(tab, 'Edit Tavern evening');
    await waitFocus(heading(tab, 'Tavern evening'), 'the heading');
    await checkLayout(page, tab);
    await field(tab, 'Name').fill('');
    await press(tab, 'Save');
    await seen(tab, 'Enter a name.');
    await field(tab, 'Name').fill('  Quiet inn ');
    await field(tab, 'Tags').fill('inn, Calm,, calm');
    // A list that comes in must not touch what is being typed.
    fake.sounds = fake.sounds.map((s) => (s.id === 'tavern' ? { ...s, volume: 80 } : s));
    fake.changed();
    await seen(tab, '80%');
    assert.equal(await field(tab, 'Name').inputValue(), '  Quiet inn ');
    await press(tab, 'Save');
    await seen(tab, 'Saved.');
    assert.deepEqual(fake.sent('sound.edit'), [{ name: 'sound.edit', soundId: 'tavern', text: 'Quiet inn', group: 'music', tags: ['inn', 'Calm'] }]);
    await field(tab, 'Tags').fill('one that is far too long for a tag');
    await press(tab, 'Save');
    await seen(tab, 'Use up to 10 tags of up to 20 characters.');
    assert.equal(await focused(field(tab, 'Tags')), true);

    await press(tab, 'Volume of this sound down');
    await until(() => fake.sent('sound.own').at(-1)?.volume === 70, 'the own volume');
    await press(tab, 'Loop');
    await button(tab, 'Loop').and(page.locator('[aria-pressed="false"]')).waitFor();
    assert.equal(await button(tab, 'Quick effect').count(), 0);

    await press(tab, 'Sound');
    await waitFocus(button(tab, 'Edit Quiet inn'), 'Edit');
    await press(tab, 'Edit Quiet inn');
    fake.sound.music = { playId: 'p1', soundId: 'tavern', name: 'Quiet inn', state: 'playing', why: null };
    fake.push();
    await group(tab, 'Ambience');
    await seen(tab, 'It is playing now and will stop.');
    await press(tab, 'Delete');
    await dialog.getByText('Delete "Quiet inn"? This cannot be undone. It is playing now and will stop.').waitFor();
    assert.equal(await focused(dialog.getByRole('button', { name: 'Keep' })), true);
    await page.keyboard.press('Escape');
    assert.equal(fake.sent('sound.delete').length, 0);
    await press(tab, 'Delete');
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await waitFocus(heading(tab, 'Library'), 'Library');
    await seen(tab, '"Quiet inn" deleted.');
    assert.deepEqual(problems, []);
  });
}

test('edit: what effects and YouTube videos have and do not have', async (t) => {
  const { page, tab, fake } = await dm(t);
  await press(tab, 'Edit Storm at sea');
  assert.deepEqual(await tab.getByRole('radio').filter({ visible: true }).evaluateAll((all) => all.map((e) => e.parentElement?.textContent)), ['Music', 'Ambience']);
  const link = tab.getByRole('link', { name: 'Open on YouTube' });
  assert.equal(await link.getAttribute('href'), 'https://www.youtube.com/watch?v=M7lc1UVf-VE');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.equal(await button(tab, 'Listen on this device').count(), 0);
  await press(tab, 'Sound');

  await group(tab, 'Effects');
  await press(tab, 'Edit Glass');
  assert.equal(await button(tab, 'Loop').count(), 0);
  fake.failNext('sound.quick', 'quick-full');
  await press(tab, 'Quick effect');
  await seen(tab, 'There are 9 quick effects. Turn one off first.');
  await press(tab, 'Quick effect');
  await button(tab, 'Quick effect').and(page.locator('[aria-pressed="true"]')).waitFor();
  await press(tab, 'Sound');
  const [first, added, last] = await Promise.all(['Fireball', 'Glass', 'The ancient red dragon roars at us'].map((n) => box(button(tab, `${n}, effect`))));
  assert.ok(first && added && last && first.x < added.x && added.x < last.x, 'it takes the first free place');

  // A long sound cannot become an effect.
  await group(tab, 'Music');
  await press(tab, 'Edit Battle');
  await group(tab, 'Effects');
  fake.failNext('sound.edit', 'too-long');
  await press(tab, 'Save');
  await seen(tab, 'This sound is 4 minutes long. An effect can be 1 minute at most. Choose Music or Ambience.');

  // Deleted on another device.
  fake.sounds = fake.sounds.filter((s) => s.id !== 'battle');
  fake.changed();
  await seen(tab, 'This sound was deleted.');
  await waitFocus(heading(tab, 'Library'), 'Library');
});

test('Listen plays on this device only, and stops when the DM leaves', async (t) => {
  const seconds = 5;
  const wav = Buffer.alloc(44 + 8000 * seconds, 128);
  wav.write('RIFF', 0, 'latin1');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8, 'latin1');
  for (const [at, value] of [[16, 16], [24, 8000], [28, 8000]] as const) wav.writeUInt32LE(value, at);
  for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]] as const) wav.writeUInt16LE(value, at);
  wav.write('data', 36, 'latin1');
  wav.writeUInt32LE(8000 * seconds, 40);
  let works = true;
  let asked = 0;
  // The server's own policy is tested with the server.
  const { page, tab, fake } = await dm(t, { ...LAPTOP, bypassCSP: true }, LIBRARY(), async (_, p) => {
    await p.route('**/api/sounds/*/file', async (route) => {
      asked += 1;
      if (works) await route.fulfill({ contentType: 'audio/wav', body: wav });
      else await route.fulfill({ contentType: 'audio/wav', body: 'not a sound' });
    });
  });
  await press(tab, 'Edit Battle');
  await press(tab, 'Listen on this device');
  await button(tab, 'Stop listening').waitFor();
  await until(() => asked > 0, 'the file');
  await page.waitForTimeout(300);
  await press(tab, 'Stop listening');
  await press(tab, 'Listen on this device');
  await tabTo(page, 'Tokens');
  await tabTo(page, 'Sound');
  await button(tab, 'Listen on this device').waitFor();
  works = false;
  await press(tab, 'Listen on this device');
  await seen(tab, 'This device cannot play "Battle". Save it as MP3 and upload it again.');
  await button(tab, 'Listen on this device').waitFor();
  assert.equal(fake.sent('sound.play').length, 0);
});

interface FileData { name: string; mimeType: string; buffer: Buffer }
const mp3 = (name: string, bytes = 2000): FileData =>
  ({ name, mimeType: 'audio/mpeg', buffer: Buffer.concat([Buffer.from('ID3'), Buffer.alloc(bytes, 7)]) });

async function choose({ page, tab }: Dm, files: FileData[] | string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await press(tab, 'Upload files');
  await (await chooser).setFiles(files);
}

test('phone: one file is added with its own name', async (t) => {
  const big = join(await tempDir(t, 'sounds'), 'big.mp3');
  await writeFile(big, 'ID3');
  await truncate(big, 51.5 * MB);
  const d = await dm(t, PHONE);
  const { page, tab, fake, problems } = d;
  await group(tab, 'Ambience');
  await press(tab, 'Add sound');
  await waitFocus(heading(tab, 'Add sound'), 'the heading');
  await checkLayout(page, tab);
  await choose(d, [{ name: 'notes.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('only some text here') }]);
  await seen(tab, 'This file is not an MP3, M4A, OGG or WAV sound.');
  await choose(d, big);
  await seen(tab, 'This file is 52 MB. The limit is 50 MB. Save it as MP3 and try again.');
  await choose(d, [mp3('Dark_forest.mp3')]);
  const card = tab.locator('.pn-card');
  assert.equal(await field(card, 'Name').inputValue(), 'Dark forest');
  assert.equal(await card.getByRole('radio', { name: 'Ambience' }).isChecked(), true);
  await checkLayout(page, tab);
  await field(card, 'Tags').fill('woods, night');

  let go = (): void => undefined;
  fake.answers.push(async (route) => {
    await new Promise<void>((resolve) => (go = resolve));
    await route.fulfill({ status: 422, json: { error: 'too-long', durationMs: 4 * MINUTE } });
  });
  await press(card, 'Upload');
  await seen(card, 'Keep this phone unlocked until the upload ends.');
  await seen(card, 'Uploading… 0%');
  go();
  await seen(tab, 'This sound is 4 minutes long. An effect can be 1 minute at most. Choose Music or Ambience.');
  await press(card, 'Upload');
  await seen(tab, '1 sound added.');
  await waitFocus(heading(tab, 'Library'), 'Library');
  await seen(tab, 'Dark forest');
  assert.deepEqual(fake.uploads.at(-1), { name: 'Dark forest', group: 'ambience', tags: 'woods,night', bytes: 2003 });
  assert.deepEqual(problems, []);
});

test('several files: progress, those refused by name, and the DM may go elsewhere', async (t) => {
  const d = await dm(t);
  const { page, tab, fake } = d;
  await press(tab, 'Add sound');
  await choose(d, [mp3('One.mp3'), mp3('Two.mp3'), mp3('Three.mp3'), { name: 'four.txt', mimeType: 'text/plain', buffer: Buffer.from('some words that make no sound') }]);
  const card = tab.locator('.pn-card');
  await seen(card, '3 files');
  await seen(card, 'Names come from the file names. You can change them later.');
  assert.equal(await field(card, 'Name').count(), 0);
  let go = (): void => undefined;
  const wait = new Promise<void>((resolve) => (go = resolve));
  fake.answers.push(async (route) => {
    await wait;
    await route.fulfill({ status: 422, json: { error: 'damaged' } });
  });
  await press(card, 'Upload');
  await until(() => fake.uploads.length === 1, 'the first upload');
  await tabTo(page, 'Tokens');
  go();
  await page.locator('#panels-note').getByText('2 sounds added. 2 were not.').waitFor();
  await tabTo(page, 'Sound');
  await seen(tab, '2 sounds added. 2 were not:');
  assert.deepEqual(await tab.locator('.snd-refused li').allInnerTexts(), [
    'four.txt\nThis file is not an MP3, M4A, OGG or WAV sound.',
    'One.mp3\nThis sound could not be opened. Try saving it again as MP3.',
  ]);
  assert.deepEqual(fake.uploads.map((u) => u.name), ['One', 'Two', 'Three']);
});

test('an upload shows how far it is, and then that the sound is checked', async (t) => {
  const d = await dm(t);
  const { page, tab, fake } = d;
  let answer = (): void => undefined;
  // A real receiver, because a request answered by the test reports no progress.
  const receiver = createServer((request, response) => {
    request.resume().on('end', () => (answer = () => void response.end('{"soundId":"new"}')));
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  t.after(() => receiver.close());
  const address = receiver.address();
  assert.ok(address && typeof address === 'object');
  fake.answers.push((route) => route.continue({ url: `http://127.0.0.1:${address.port}/` }));
  const network = await page.context().newCDPSession(page);
  await network.send('Network.enable');
  await network.send('Network.emulateNetworkConditions',
    { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 1_000_000 });
  await press(tab, 'Add sound');
  await choose(d, [mp3('March.mp3', 2 * MB)]);
  await press(tab, 'Upload');
  await tab.getByText(/^Uploading… [1-9]\d?%$/).waitFor();
  assert.equal(await tab.getByText('Keep this phone unlocked', { exact: false }).isVisible(), false);
  await seen(tab, 'Checking the sound…');
  answer();
  await seen(tab, '1 sound added.');
});

test('several files: cancelled, and a connection lost halfway', async (t) => {
  const d = await dm(t);
  const { tab, fake } = d;
  const never = (): Promise<void> => new Promise(() => undefined);
  const take = async (route: Parameters<SoundFake['answers'][number]>[0]): Promise<void> => route.fulfill({ json: { soundId: 'new' } });
  await press(tab, 'Add sound');
  await choose(d, [mp3('One.mp3'), mp3('Two.mp3'), mp3('Three.mp3')]);
  const card = tab.locator('.pn-card');
  fake.answers.push(take, never);
  await press(card, 'Upload');
  await until(() => fake.uploads.length === 2, 'the second upload');
  await press(card, 'Cancel');
  await seen(tab, 'Upload cancelled. 1 sound was added.');
  await waitFocus(button(tab, 'Upload files'), 'Upload files');

  await choose(d, [mp3('One.mp3'), mp3('Two.mp3'), mp3('Three.mp3'), mp3('Four.mp3')]);
  fake.answers.push(take, take, (route) => route.abort());
  await press(card, 'Upload');
  await seen(tab, 'The upload stopped. 2 sounds were added. Try again with the rest.');
  await seen(card, '2 files');
  fake.answers.push((route) => route.fulfill({ status: 507, json: { error: 'save-failed' } }));
  await press(card, 'Upload');
  await seen(tab, 'Changes cannot be saved. Free some disk space on the computer running the app, then try again.');
  fake.answers.push((route) => route.fulfill({ status: 409, json: { error: 'limit' } }));
  await press(card, 'Upload');
  await seen(tab, 'There are 500 sounds. Delete some first.');
  await press(card, 'Upload');
  await seen(tab, '2 sounds added.');
});

test('a YouTube link is checked, and missing pack sounds are put back', async (t) => {
  const { tab, fake, page } = await dm(t, LAPTOP, LIBRARY(), (f) => {
    f.catalogue = Array.from({ length: 5 }, (_, i) => sound(`p${i}`, `Pack sound ${i}`, { pack: 'table', group: 'effect' }));
    f.catalogue.push(sound('off', 'Of a pack that is off', { pack: 'space' }));
    f.packsOn.add('table');
  });
  await press(tab, 'Add sound');
  await press(tab, 'Add');
  await seen(tab, 'That is not a YouTube video link.');
  assert.equal(await focused(field(tab, 'YouTube link')), true);
  await field(tab, 'YouTube link').fill(VIDEO);
  await press(tab, 'Add');
  await seen(tab, 'Enter a name.');
  await field(tab, 'Name').fill('Harbour');
  await field(tab, 'Tags').fill('sea');
  for (const [error, text] of [
    ['video-no-embed', 'YouTube does not allow this video in other apps. Choose another video.'],
    ['video-gone', 'This video is private or was removed.'],
    ['limit', 'There are 500 sounds. Delete some first.'],
  ] as const) {
    fake.failNext('sound.youtube', error);
    await press(tab, 'Add');
    await seen(tab, text);
  }
  const onTable = field(tab, 'Show on the table');
  assert.equal(await onTable.isChecked(), false);
  await onTable.check();
  const size = fake.sounds.length;
  const outcome = tab.getByText('put back.', { exact: false }).filter({ visible: true });
  await heading(tab, 'Pack sounds').waitFor();
  fake.room = size;
  await press(tab, 'Put back 5 missing sounds');
  await tab.getByRole('alert').getByText('No room. The library is full (500 sounds).', { exact: true }).waitFor();
  fake.room = size + 3;
  await press(tab, 'Put back 5 missing sounds');
  await seen(tab, '3 sounds put back. 2 did not fit. The library is full (500 sounds).');
  assert.equal(await focused(button(tab, 'Put back 2 missing sounds')), true);
  fake.room = 500;
  await press(tab, 'Put back 2 missing sounds');
  await seen(tab, '2 sounds put back.');
  await heard(page, '2 sounds put back.');
  await waitFocus(outcome, 'what was put back');
  assert.deepEqual(fake.sent('sound.putBack').map((c) => c.packId), [null, null, null]);
  assert.equal(await button(tab, /^Put back/).count(), 0);
  await group(tab, 'Ambience');
  await press(tab, 'Add');
  await seen(tab, 'Harbour');
  assert.deepEqual(fake.sent('sound.youtube').at(-1), { name: 'sound.youtube', url: VIDEO, text: 'Harbour', group: 'ambience', tags: ['sea'], onTable: true });
  await seen(tab, 'sea · YouTube · shown on the table');
  await waitFocus(heading(tab, 'Library'), 'Library');
  await press(tab, 'Add sound');
  assert.equal(await onTable.isChecked(), false, 'the next one starts unticked');
});

test('Plays on: this device, another device, and back', async (t) => {
  const { page, tab, fake } = await dm(t);
  await press(tab, 'Plays on: Table computer');
  await waitFocus(heading(tab, 'Plays on'), 'the heading');
  const sounds = tab.getByRole('group', { name: 'Sounds', exact: true });
  await seen(tab, 'Videos play on your laptop. Tick Show on the table for a video to play it there instead.');
  await seen(tab, 'Now: another DM device.');
  await press(tab, 'Play YouTube on this device');
  await seen(tab, 'Now: this device.');
  assert.equal(fake.sent('sound.laptop').length, 1);
  await waitFocus(heading(tab, 'YouTube'), 'YouTube');
  await button(tab, 'Play YouTube on this device').waitFor({ state: 'hidden' });
  await press(tab, 'Sound');
  await waitFocus(button(tab, 'Plays on: Table computer'), 'Plays on');

  await press(tab, /^Play Storm/);
  fake.sound.outputs = { sounds: { where: 'other', state: 'ready' }, table: 'ready', laptop: { where: 'other', ready: true } };
  fake.sound.out = null;
  fake.push();
  await seen(tab, 'YouTube now plays on another device.');
  await press(tab, 'Plays on: Another DM device');
  await seen(sounds.locator('..'), 'Now: another DM device.');
  assert.equal(await tab.getByRole('radio', { checked: true }).filter({ visible: true }).count(), 0);
  fake.failNext('sound.output', 'busy');
  await sounds.getByRole('radio', { name: 'This device' }).click();
  await seen(tab, 'The app is busy. Try again in a moment.');
  assert.equal(await sounds.getByRole('radio', { name: 'This device' }).isChecked(), false);
  await sounds.getByRole('radio', { name: 'Table computer' }).check();
  await until(() => fake.sound.outputs.sounds.where === 'table', 'the table');

  // The table that played is away. Another one takes its place at once when the DM chooses the table again.
  const chosen = fake.sent('sound.output').length;
  await sounds.getByRole('radio', { name: 'Table computer' }).click();
  await until(() => fake.sent('sound.output').length > chosen, 'the command');
  assert.deepEqual(fake.sent('sound.output').slice(chosen), [{ name: 'sound.output', to: 'table' }]);
  await sounds.getByRole('radio', { name: 'Table computer' }).press('Space');
  await until(() => fake.sent('sound.output').length === chosen + 2, 'the command by keyboard');
  await sounds.getByRole('radio', { name: 'Table computer' }).press('ArrowRight');
  await until(() => fake.sound.outputs.sounds.where === 'here', 'this device by keyboard');
  assert.equal(fake.sent('sound.output').length, chosen + 3, 'one command for each press');
  await until(() => sounds.getByRole('radio', { name: 'This device' }).isChecked(), 'the choice');
  await page.setViewportSize({ width: 700, height: 800 });
  fake.sound.outputs.laptop = { where: 'none', ready: false };
  fake.push();
  await seen(tab, 'Now: no laptop is open.');
  assert.equal(await button(tab, 'Play YouTube on this device').count(), 0);
  await seen(tab, 'Sound on this phone stops when it locks. The table computer keeps playing.');
});

test('one warning names why nothing can be heard, and only starting is off', async (t) => {
  const { page, tab, fake } = await dm(t);
  const table = (state: 'ready' | 'blocked' | 'away') => ({ where: 'table', state }) as const;
  const other = (state: 'ready' | 'blocked' | 'away') => ({ where: 'other', state }) as const;
  fake.sound.music = { playId: 'p', soundId: 'battle', name: 'Battle', state: 'waiting', why: null };
  const cases = [
    [table('away'), 'away', false, 'The table computer is not connected. Nothing can be heard.', true],
    [table('blocked'), 'blocked', false, 'Sound is blocked at the table. Press Start session there.', true],
    [other('blocked'), 'ready', false, 'The DM device that plays sound needs a tap. Open the app there and press Turn on sound.', true],
    [other('ready'), 'away', true, 'The table computer is not connected. YouTube cannot be heard.', false],
    [other('ready'), 'blocked', true, 'YouTube is blocked at the table. Press Start session there.', false],
    [other('away'), 'ready', false, 'The DM device that plays sound is not connected.', true],
  ] as const;
  for (const [sounds, atTable, showsVideo, text, soundsOff] of cases) {
    fake.sound.outputs = { sounds, table: atTable, laptop: { where: 'none', ready: false } };
    fake.sound.video = showsVideo ? {
      playId: 'v', soundId: 'sirens', name: 'Sirens', state: 'waiting', why: null, group: 'music', onTable: true, corner: 'bottom-right', area: null,
    } : null;
    fake.push();
    await seen(tab, text);
    assert.equal(await tab.locator('.snd-warning').filter({ visible: true }).count(), 1);
    assert.equal(await button(tab, 'Fireball, effect').isDisabled(), soundsOff, text);
    assert.equal(await button(tab, /^Play Tavern/).isDisabled(), soundsOff, text);
    assert.equal(await button(tab, /^Play Storm/).isDisabled(), false, 'a video answers what is missing');
    for (const name of ['Stop all', 'Music volume up']) assert.equal(await button(tab, name).isDisabled(), false);
    assert.equal(await button(tab.locator('.snd-now'), 'Stop Battle').isDisabled(), false);
  }
  await seen(tab, 'Waiting for the DM device');
  await press(tab, 'Play on the table computer');
  await until(() => fake.sound.outputs.sounds.where === 'table', 'sounds at the table');
  await tab.locator('.snd-warning').waitFor({ state: 'hidden' });
  await waitFocus(button(tab, 'Stop all'), 'Stop all');

  const laptop = { where: 'none', ready: false } as const;
  fake.sound.outputs = { sounds: table('away'), table: 'away', laptop };
  fake.push();
  await seen(tab, 'Waiting for the table computer');
  await press(tab.locator('.snd-warning'), 'Plays on');
  await waitFocus(heading(tab, 'Plays on'), 'the heading');
  await press(tab, 'Sound');
  fake.sound.outputs = { sounds: table('ready'), table: 'ready', laptop };
  fake.patch = (view) => (view.tableCount = 2);
  fake.push();
  await seen(tab, 'Two table displays are open. Close one.');
  assert.equal(await button(tab, 'Fireball, effect').isDisabled(), false);
  assert.equal(await page.getByText('Turn on sound').isVisible(), false);
  fake.patch = null;
  fake.push();
  await tab.locator('.snd-warning').waitFor({ state: 'hidden' }); // no laptop is no reason for a warning
});

test('a video that cannot play says what is missing when it is pressed', async (t) => {
  const { tab, fake } = await dm(t, PHONE, [...LIBRARY(), sound('film', 'Film', { durationMs: null, videoId: 'M7lc1UVf-VE', onTable: true })]);
  for (const [error, text] of [
    ['no-laptop', 'Open this app on your laptop to play YouTube, or tick Show on the table.'],
    ['laptop-blocked', 'YouTube needs a tap on your laptop. Open the app there and press Turn on sound.'],
  ] as const) {
    fake.failNext('sound.play', error);
    await press(tab, /^Play Storm/);
    await seen(tab, text);
    await tab.page().waitForTimeout(650); // a second tap sooner is ignored
  }
  for (const [state, text] of [
    ['away', 'The table computer is not connected. YouTube cannot be heard.'],
    ['blocked', 'YouTube is blocked at the table. Press Start session there.'],
  ] as const) {
    fake.sound.outputs = { sounds: { where: 'here', state: 'ready' }, table: state, laptop: { where: 'none', ready: false } };
    fake.failNext('sound.play', 'no-output');
    fake.push();
    await press(tab, /^Play Film, music, YouTube, shown on the table/);
    await seen(tab, text);
    await tab.page().waitForTimeout(650);
  }
});

test('Show on the table: in Edit and in the playing row, at once, and undone if it is refused', async (t) => {
  const { page, tab, fake } = await dm(t, PHONE);
  await press(tab, 'Edit Battle');
  assert.equal(await field(tab, 'Show on the table').count(), 0, 'only for videos');
  await press(tab, 'Sound');
  await press(tab, 'Edit Storm at sea');
  const box = field(tab, 'Show on the table');
  await seen(tab, 'Players can then see the video and its title.');
  await checkLayout(page, tab);
  await box.click();
  await until(() => fake.sounds.find((s) => s.id === 'storm')?.onTable === true, 'the change');
  assert.deepEqual(fake.sent('sound.onTable'), [{ name: 'sound.onTable', soundId: 'storm', on: true }]);
  assert.equal(await box.isChecked(), true);
  fake.failNext('sound.onTable', 'busy');
  await box.click();
  await seen(tab, 'The app is busy. Try again in a moment.');
  await until(() => box.isChecked(), 'the tick to come back');
  await press(tab, 'Sound');

  await press(tab, /^Play Storm at sea/);
  const row = tab.locator('.snd-playing');
  await seen(row, 'Video: bottom right');
  const tick = row.getByRole('checkbox', { name: 'Show on the table' });
  assert.equal(await tick.isChecked(), true);
  await tick.press('Space');
  await until(() => fake.sound.video?.onTable === false, 'the video on the laptop');
  await button(row, 'Move video').waitFor({ state: 'hidden' });
  assert.equal(await tick.isChecked(), false);
  fake.down();
  await page.locator('#status-text').getByText('Reconnecting…').waitFor();
  await tick.dispatchEvent('click');
  assert.equal(await tick.isChecked(), false, 'off without a connection');
});

test('a device that plays asks for a tap after a reload, on every tab', async (t) => {
  const { page, tab, fake } = await dm(t);
  await tabTo(page, 'Maps');
  fake.sound.outputs = { sounds: { where: 'here', state: 'blocked' }, table: 'ready', laptop: { where: 'here', ready: false } };
  fake.sound.out = silent();
  fake.push();
  const banner = page.locator('#notice-sound');
  await banner.waitFor({ state: 'hidden' }); // it has been clicked
  await page.reload();
  await seen(banner, 'Sound is off on this device until you tap.');
  await press(banner, 'Turn on sound');
  await banner.waitFor({ state: 'hidden' });
  await waitFocus(page.locator('#tab-tokens'), 'the tab');
  await tabTo(page, 'Sound');
  assert.equal(await tab.locator('.snd-warning').isVisible(), false);
});

test('without a connection everything is off, nothing is sent, and the focus stays', async (t) => {
  const { page, tab, fake } = await dm(t);
  await seen(tab, 'Battle');
  const volume = button(tab, 'Music volume up');
  await volume.focus();
  fake.down();
  await page.locator('#status-text').getByText('Reconnecting…').waitFor();
  for (const name of ['Stop all', 'Fireball, effect', 'Music volume up', /^Play Battle/, 'Sound packs', 'Add sound']) {
    assert.equal(await button(tab, name).isDisabled(), true, String(name));
  }
  const before = fake.commands.length;
  await page.keyboard.press('Enter');
  await button(tab, 'Fireball, effect').dispatchEvent('click');
  assert.equal(await focused(volume), true);
  fake.up();
  await page.locator('#status-text').getByText('Connected', { exact: true }).waitFor();
  assert.equal(await focused(volume), true);
  assert.equal(await button(tab, 'Stop all').isDisabled(), false);
  assert.equal(fake.commands.slice(before).filter((c) => c.name.startsWith('sound.') && c.name !== 'sound.status').length, 0);
});

for (const [size, options] of SIZES) {
  test(`${size}: what can go wrong with a video, and what helps`, async (t) => {
    const { page, tab, fake } = await dm(t, options, LIBRARY().map((s) => (s.id === 'storm' ? { ...s, onTable: true } : s)));
    await press(tab, /^Play Storm at sea/);
    const row = tab.locator('.snd-playing');
    await seen(row, 'Starting YouTube…');
    await seen(row, 'YouTube may show an ad. Skip it on the video itself.');
    const set = (state: PlayState, why: PlayProblem | null = null): void => {
      Object.assign(fake.sound.video ?? {}, { state, why });
      fake.push();
    };
    const port = Number(new URL(page.url()).port) + 1;
    const failures = [
      ['not-started', 'The video did not start.', true],
      ['stuck', 'The video has stopped to load.', true],
      ['no-internet', 'Cannot reach YouTube. Check the internet on the device that plays it. Your other sounds still work.', true],
      ['no-player', `The video player could not load. Allow port ${port} in the firewall of the computer running the app.`, true],
      ['no-embed', 'YouTube does not allow this video in other apps. Choose another video.', false],
      ['gone', 'This video is private or was removed.', false],
    ] as const;
    for (const [why, text, canTry] of failures) {
      set('failed', why);
      await seen(row, text);
      assert.equal(await button(row, 'Try again').count(), canTry ? 1 : 0, why);
      assert.equal(await button(row, 'Play YouTube on this device').count(), 0);
      await seen(row, 'Or untick Show on the table to play it on your laptop.');
      await checkLayout(page, tab);
    }
    set('blocked');
    await seen(row, 'Press play on the video, on the screen where it plays.');
    set('paused');
    await seen(row, 'Paused at the player.');
    await press(row, 'Continue');
    await until(() => fake.sent('sound.again').length === 1, 'the command');
    await waitFocus(button(row, 'Stop Storm at sea'), 'Stop');
    set('playing');
    await heard(page, 'Storm at sea is playing.');

    await seen(row, 'Video: bottom right');
    const frame = await row.elementHandle();
    await press(row, 'Move video');
    await seen(row, 'Video: bottom left');
    assert.deepEqual(fake.sent('sound.corner'), [{ name: 'sound.corner', corner: 'bottom-left' }]);
    assert.equal(await frame?.evaluate((e) => e.isConnected), true);

    await press(tab, /^Play Sirens/);
    await seen(tab, '"Storm at sea" stopped. Only one YouTube video can play at a time.');
    assert.equal(await row.getByText('YouTube may show an ad.', { exact: false }).isVisible(), false);
    assert.equal(await button(row, 'Move video').count(), 0, 'only at the table');
    set('waiting');
    await seen(row, 'Waiting for your laptop');
    fake.sound.outputs.laptop.ready = false;
    set('blocked');
    await seen(row, 'YouTube needs a tap on your laptop. Open the app there and press Turn on sound.');
    set('failed', 'stuck');
    assert.equal(await row.getByText('Or untick', { exact: false }).isVisible(), false);
    assert.equal(await button(row, 'Play YouTube on this device').count(), size === 'laptop' ? 1 : 0);
    if (size === 'laptop') {
      await press(row, 'Play YouTube on this device');
      await until(() => fake.sound.outputs.laptop.where === 'here', 'the laptop');
      await button(row, 'Play YouTube on this device').waitFor({ state: 'hidden' });
      await waitFocus(button(row, 'Stop Sirens'), 'Stop');
    }
  });
}

test('a video that starts leaves the old music in its row until it plays', async (t) => {
  const { page, tab, fake } = await dm(t);
  await press(tab, /^Play Battle/);
  await press(tab, /^Play Storm/);
  await seen(tab, 'Starting YouTube…');
  assert.equal(await tab.locator('.snd-playing').count(), 2);
  assert.ok(fake.sound.video);
  fake.sound.music = null;
  fake.sound.video.state = 'playing';
  fake.push();
  await heard(page, 'Storm at sea is playing.');
});

/** YouTube plays here, and the click on the tab has allowed it. No video yet. */
async function youtubeHere({ page, fake }: Dm): Promise<void> {
  fake.sound.outputs = { sounds: { where: 'table', state: 'ready' }, table: 'ready', laptop: { where: 'here', ready: true } };
  fake.sound.out = silent();
  fake.push();
  await until(() => fake.sent('sound.status').at(-1)?.status.ready === true, 'sound to be allowed');
  await page.locator('#notice-sound').waitFor({ state: 'hidden' });
}
/** As the server does. The page makes the frame, and the real player page on the next port answers. */
async function startVideo({ page, fake }: Dm): Promise<Locator> {
  const playId = 'v';
  fake.sound.video = {
    playId, soundId: 'storm', name: 'Storm at sea', state: 'starting', why: null, group: 'music', onTable: false, corner: 'bottom-right', area: null,
  };
  fake.sound.out = { ...silent(), video: { playId, videoId: 'M7lc1UVf-VE', group: 'music', volume: 100, loop: true, atMs: 0, corner: 'bottom-right' } };
  fake.push();
  await until(() => fake.sent('sound.status').at(-1)?.status.video?.state === 'playing', 'the video to play');
  const frame = page.locator('#youtube iframe');
  assert.equal(await frame.getAttribute('src'), `http://127.0.0.1:${Number(new URL(page.url()).port) + 1}/player`);
  return frame;
}
/** Counts the loads of every frame, from before there is one. */
const countLoads = async (_: SoundFake, page: Page): Promise<void> => void await page.addInitScript(() => {
  Object.assign(window, { loads: 0 });
  document.addEventListener('load', (e) => {
    if (e.target instanceof HTMLIFrameElement) Object.assign(window, { loads: (window as unknown as { loads: number }).loads + 1 });
  }, true);
});
const loads = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { loads: number }).loads);
/** Nothing of the page is in front of the video. */
const covered = (page: Page): Promise<string[]> => page.evaluate(() => {
  const r = document.querySelector('#youtube iframe')!.getBoundingClientRect();
  const over = new Set<string>();
  for (let x = r.left + 2; x < r.right; x += 20) {
    for (let y = r.top + 2; y < r.bottom; y += 20) {
      const top = document.elementFromPoint(x, y);
      if (top?.tagName !== 'IFRAME' && top?.tagName !== 'DIALOG') over.add(top?.outerHTML.slice(0, 80) ?? 'nothing');
    }
  }
  return [...over];
});
const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;

test('laptop: the video has its own corner on every tab, and is never taken out of the page', async (t) => {
  const d = await dm(t, LAPTOP, LIBRARY(), countLoads);
  const { page, tab, fake, dialog, problems } = d;
  await youtubeHere(d);
  assert.equal(await page.locator('#youtube').isVisible(), false);
  const full = await box(page.locator('#panel'));
  const frame = await startVideo(d);
  await until(async () => await loads(page) === 1, 'the player page to load');
  const element = await frame.elementHandle();
  await until(async () => (await box(page.locator('#panel'))).height === full.height - 200, 'a shorter panel');
  for (const name of ['Tokens', 'Maps', 'Setup', 'Sound']) {
    await tabTo(page, name);
    assert.deepEqual(await box(frame), { x: 1120, y: 700, width: 320, height: 200 });
    assert.deepEqual(await covered(page), []);
  }
  await tab.evaluate((e) => (e.scrollTop = 1e6));
  const last = await box(tab.locator('.snd-row').last());
  assert.ok(last.y + last.height <= 700, 'the end of the list can be reached');

  await page.setViewportSize({ width: 920, height: 560 });
  await press(tab, 'Edit Battle');
  await press(tab, 'Delete');
  assert.equal(apart(await box(dialog), await box(frame)), true, 'the dialog is beside the video');
  await dialog.getByRole('button', { name: 'Keep' }).click();

  await page.setViewportSize({ width: 700, height: 600 });
  const [strip, header, panel] = await Promise.all([box(frame), box(page.locator('header')), box(page.locator('#panel'))]);
  assert.equal(strip.y, header.y + header.height);
  assert.ok(strip.width === 320 && strip.height === 200 && panel.y >= strip.y + 200);
  assert.equal(await page.locator('#app').evaluate((e) => e.scrollHeight > e.clientHeight), true, 'the page scrolls');
  assert.deepEqual(await covered(page), []);
  await press(tab, 'Delete');
  assert.equal(apart(await box(dialog), await box(frame)), true, 'the dialog is under the video');
  await dialog.getByRole('button', { name: 'Keep' }).click();
  assert.equal(await loads(page), 1, 'the frame has never loaded again');
  assert.equal(await element?.evaluate((e) => e.isConnected), true, 'it is the same frame');

  await page.setViewportSize({ width: 1440, height: 900 });
  fake.sound.video = null;
  fake.sound.out = silent();
  fake.push();
  await frame.waitFor({ state: 'detached' });
  assert.equal((await box(page.locator('#panel'))).height, full.height);
  assert.deepEqual(problems, []);
});

test('the video stays in place during the grid steps and table fit', async (t) => {
  const d = await dm(t);
  const { page, fake } = d;
  await youtubeHere(d);
  await startVideo(d);
  const place = await box(page.locator('#youtube iframe'));
  await tabTo(page, 'Maps');
  const maps = page.locator('#maps');
  await maps.getByRole('button', { name: /^More/ }).first().click();
  await maps.getByRole('button', { name: /^Grid/ }).first().click();
  await page.locator('#grid-steps').waitFor();
  assert.deepEqual(await box(page.locator('#youtube iframe')), place);
  assert.deepEqual(await covered(page), []);
  assert.equal(apart(await box(page.locator('#grid-steps')), place), true);
  await page.locator('#grid-steps').getByRole('button', { name: 'Cancel' }).first().click();

  fake.patch = (view) => {
    view.activity = { kind: 'fit', draft: {
      step: 2, screen: { w: 1920, h: 1080 }, widthIn: 40, heightIn: 24, selected: 0,
      corners: [{ x: 0, y: 0 }, { x: 1900, y: 0 }, { x: 1900, y: 1000 }, { x: 0, y: 1000 }],
    } };
  };
  fake.push();
  const fit = page.locator('#fit');
  await fit.waitFor();
  assert.deepEqual(await box(page.locator('#youtube iframe')), place);
  await page.setViewportSize({ width: 920, height: 700 });
  assert.equal(apart(await box(fit), await box(page.locator('#youtube iframe'))), true);
  assert.deepEqual(await covered(page), []);
});

test('the map shows which squares the video covers at the table', async (t) => {
  const { page, fake } = await dm(t);
  const label = page.locator('#video-label');
  assert.equal(await label.isVisible(), false);
  fake.patch = (view) => (view.tableView.lit = [{ x: -10, y: -6 }, { x: 10, y: -6 }, { x: 10, y: 6 }, { x: -10, y: 6 }]);
  fake.sound.video = {
    playId: 'v', soundId: 'storm', name: 'Storm at sea', state: 'playing', why: null, group: 'music', onTable: true, corner: 'bottom-right',
    area: [{ x: 5, y: 3 }, { x: 9, y: 3 }, { x: 9, y: 5 }, { x: 5, y: 5 }],
  };
  fake.push();
  await label.getByText('Video').waitFor();
  const points = await page.locator('#frame .video-light').getAttribute('points');
  const frame = await page.locator('#frame .frame-light').getAttribute('points');
  const read = (text: string | null): number[][] => (text ?? '').split(' ').map((p) => p.split(',').map(Number));
  const [[left = 0, top = 0] = [], , [right = 0, bottom = 0] = []] = read(points);
  const [[frameLeft = 0, frameTop = 0] = []] = read(frame);
  assert.deepEqual([left - frameLeft, top - frameTop, right - left, bottom - top], [15, 9, 4, 2]);
  const outline = await box(page.locator('#frame .video-light'));
  assert.equal(apart(await box(label), outline), false);
  fake.sound.video.area = null;
  fake.push();
  await label.waitFor({ state: 'hidden' });
});

test('Setup says what stops the sound, and the load test turns the controls off', async (t) => {
  const { page, tab, fake } = await dm(t);
  await tabTo(page, 'Setup');
  await page.locator('#test-about').getByText('The test stops all sound first.', { exact: false }).waitFor();
  fake.patch = (view) => (view.tableCount = 1);
  fake.push();
  await page.locator('#fit-why').getByText('').waitFor({ state: 'hidden' });
  fake.sound.video = { playId: 'v', soundId: 'storm', name: 'Storm at sea', state: 'playing', why: null, group: 'music', onTable: true, corner: 'top-left', area: null };
  fake.push();
  await page.locator('#fit-why').getByText('Table fit stops the video at the table.').waitFor();

  await page.locator('#backups').getByRole('button', { name: 'Make backup now' }).click();
  await page.locator('#backups').getByRole('button', { name: /^Restore / }).click();
  await page.getByRole('dialog').getByText('Sound stops.', { exact: false }).waitFor();
  await page.keyboard.press('Escape');

  await tabTo(page, 'Sound');
  fake.patch = (view) => (view.activity = { kind: 'test', phase: 'running', withVideo: true, endsInMs: 60_000, fps: 60 });
  fake.push();
  await tabTo(page, 'Sound');
  await seen(tab, 'Not available during the load test.');
  for (const name of ['Stop all', 'Fireball, effect', 'Music volume up']) assert.equal(await button(tab, name).isDisabled(), true);
});

test('Tab goes through the panel in the order of the design, then to the video', async (t) => {
  const d = await dm(t);
  const { page, tab } = d;
  await seen(tab, 'Battle');
  await youtubeHere(d);
  await startVideo(d);
  await button(tab, 'Stop all').focus();
  const names: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const name = await page.evaluate(() => {
      const e = document.activeElement;
      return e?.tagName === 'IFRAME' ? 'video' : e?.getAttribute('aria-label') ?? e?.textContent?.trim() ?? '';
    });
    names.push(name);
    if (name === 'video') break;
    await page.keyboard.press('Tab');
  }
  const order = ['Stop all', 'Fireball, effect', 'Music volume down', 'Effects volume up', 'Plays on: Table computer', 'Sound packs', 'Add sound', 'Play Battle, music, 4 minutes', 'Edit Battle', 'video'];
  assert.deepEqual(names.filter((n) => order.includes(n)), order);
});

test('text at twice the size fits a phone', async (t) => {
  const { page, tab } = await dm(t, PHONE);
  await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
  await seen(tab, 'Battle');
  await checkLayout(page, tab);
  const cut = await tab.evaluate((host) => [...host.querySelectorAll<HTMLElement>('button, h2, h3, h4, label')]
    .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
  assert.deepEqual(cut, []);
  for (const open of ['Edit Battle', 'Add sound', 'Sound packs', 'Plays on: Table computer']) {
    await press(tab, open);
    await checkLayout(page, tab);
    await press(tab, 'Sound');
  }
});
