/**
 * Sound with everything real: the server, the table page and the DM page, which is driven by its
 * buttons, mostly at phone size. An analyser listens to what each page sends to its loudspeaker.
 * Only YouTube is a stand-in. The tests that wait a lot run side by side; those that measure time
 * run alone at the end.
 */
import assert from 'node:assert/strict';
import { rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import { WebSocket } from 'ws';
import { STARTER_SOUNDS } from '../../src/server/starter-sounds.ts';
import { makeOlder } from '../server/old-campaign.ts';
import { FIRST_SOUNDS } from '../server/pack-helpers.ts';
import {
  HD, joinAsDm, openPage, pictureReady, sleep, startBrowser, startProxy, startServer, tempDir, until,
} from './real-helpers.ts';
import type { Server } from './real-helpers.ts';
import { cause, fakePlayer, loudness, playerFrame, routeYouTube, tone } from './sound-rig.ts';
import type { YouTube } from './sound-rig.ts';

const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
const LAPTOP = { viewport: { width: 1440, height: 900 } };
const NEEDS_TAP = 'document-user-activation-required';
const [LOW, MIDDLE, HIGH] = [400, 1000, 2500];
const HEARD = -62;
const SILENT = -75;
const FULL_SIZE = 50 * 1024 * 1024;
const VIDEO = 'https://youtu.be/M7lc1UVf-VE';

// The server's check of a link must not depend on the internet.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('https://www.youtube.com/oembed')) return realFetch(input, init);
  const status = url.includes('noembed') ? 401 : url.includes('private') ? 404 : 200;
  return Promise.resolve(new Response(null, { status }));
};

// ---- Listening

interface Ears { ear: AnalyserNode; quick: AnalyserNode; quietest: number; onset: number; tapped: number; watch: number }

/** Joins two analysers to the audio output: a slow one that tells pitches apart and a quick one for times. */
const addEars = async (page: Page): Promise<void> => void await page.addInitScript(() => {
  const connect: (this: AudioNode, to: AudioNode) => AudioNode = AudioNode.prototype.connect;
  const listening = function (this: AudioNode, to: AudioNode): AudioNode {
    if (to instanceof AudioDestinationNode) {
      // The load test joins its own tone to the output later on. The same analysers hear that too.
      const { ear: old, quick: oldQuick } = window as unknown as Partial<Ears>;
      if (old && oldQuick) {
        connect.call(this, old);
        connect.call(this, oldQuick);
        return connect.call(this, to);
      }
      const ear = new AnalyserNode(this.context, { fftSize: 8192, smoothingTimeConstant: 0 });
      const quick = new AnalyserNode(this.context, { fftSize: 512 });
      Object.assign(window, { ear, quick });
      connect.call(this, ear);
      connect.call(this, quick);
    }
    return connect.call(this, to);
  };
  Object.assign(AudioNode.prototype, { connect: listening });
  document.addEventListener('click', () => Object.assign(window, { tapped: Date.now() }), { capture: true });
});

/** False also while the page has made no sound at all yet. */
const isHeard = (page: Page, hertz: number): Promise<boolean> =>
  page.evaluate(() => 'ear' in window).then(async (has) => has && (await loudness(page, hertz)) > HEARD);
const isSilent = async (page: Page, hertz: number): Promise<boolean> =>
  !(await page.evaluate(() => 'ear' in window)) || (await loudness(page, hertz)) < SILENT;
const hear = (page: Page, hertz: number, ms = 6000): Promise<number> =>
  until(() => isHeard(page, hertz), `${hertz} Hz to be heard`, ms);
const hush = (page: Page, hertz: number, ms = 6000): Promise<number> =>
  until(() => isSilent(page, hertz), `${hertz} Hz to go silent`, ms);

/** From now on, remembers the lowest peak within any 10 ms of sound. */
const watchForGaps = (page: Page): Promise<void> => page.evaluate(() => {
  const w = window as unknown as Ears;
  const wave = new Float32Array(w.quick.fftSize);
  w.quietest = 1;
  w.watch = window.setInterval(() => {
    w.quick.getFloatTimeDomainData(wave);
    w.quietest = Math.min(w.quietest, Math.max(...wave.map(Math.abs)));
  }, 4);
});
const quietest = (page: Page): Promise<number> => page.evaluate(() => {
  const w = window as unknown as Ears;
  window.clearInterval(w.watch);
  return w.quietest;
});

/** Runs in the page: whether it makes any sound now. */
function loudNow(): boolean {
  const { quick } = window as unknown as Partial<Ears>;
  const wave = new Float32Array(quick?.fftSize ?? 1);
  quick?.getFloatTimeDomainData(wave);
  return Math.max(...wave) > 0.01;
}

// ---- The pages

const button = (inside: Page | Locator, name: string | RegExp): Locator =>
  inside.getByRole('button', { name, exact: true }).filter({ visible: true });
const press = (inside: Page | Locator, name: string | RegExp): Promise<void> => button(inside, name).first().click();
const seen = (inside: Page | Locator, text: string | RegExp, timeout = 6000): Promise<void> =>
  inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor({ timeout });
const tabTo = (page: Page, name: string): Promise<void> =>
  page.locator('#tabs').getByRole('button', { name, exact: true }).click();
const pick = (inside: Locator, legend: string, name: string): Promise<void> =>
  inside.getByRole('group', { name: legend, exact: true }).filter({ visible: true }).first()
    .getByRole('radio', { name, exact: true }).click();
const playingArea = (tab: Locator): Locator => tab.locator('.snd-now');

interface Dm { page: Page; tab: Locator; problems: string[] }

async function openDm(browser: Browser, url: string, options: BrowserContextOptions = PHONE, youtube: YouTube = 'plays'): Promise<Dm> {
  const { page, problems } = await openPage(browser, url, options, async (p) => {
    await routeYouTube(p, youtube);
    await addEars(p);
  });
  await joinAsDm(page);
  await tabTo(page, 'Sound');
  return { page, problems, tab: page.locator('#sound') };
}

async function openTable(
  browser: Browser, url: string, youtube: YouTube = 'plays', prepare?: (page: Page) => Promise<void>,
): Promise<{ page: Page; problems: string[] }> {
  const table = await openPage(browser, `${url}/table`, HD, async (page) => {
    await routeYouTube(page, youtube);
    await addEars(page);
    await prepare?.(page);
  });
  await pictureReady(table.page);
  await button(table.page, 'Start session').waitFor({ state: 'hidden' });
  return table;
}

/** Play buttons are off until the output is ready. */
const ready = (tab: Locator): Promise<void> => tab.locator('.snd-press:not([aria-disabled])').first().waitFor();

interface Room { server: Server; browser: Browser; table: Page; dm: Page; tab: Locator; problems(): string[] }

async function room(t: TestContext, o: { dm?: BrowserContextOptions; youtube?: YouTube } = {}): Promise<Room> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const [table, dm] = await Promise.all([openTable(browser, server.url, o.youtube), openDm(browser, server.url, o.dm)]);
  await ready(dm.tab);
  return {
    server, browser, table: table.page, dm: dm.page, tab: dm.tab,
    problems: () => [...table.problems, ...dm.problems],
  };
}

type GroupName = 'Music' | 'Ambience' | 'Effects';
interface Upload { name: string; buffer: Buffer }
const wav = (name: string, hertz: number, seconds = 2): Upload => ({ name: `${name}.wav`, buffer: tone(hertz, seconds) });

async function choose(dm: Page, files: Upload[] | string): Promise<void> {
  const chooser = dm.waitForEvent('filechooser');
  await press(dm.locator('#sound'), 'Upload files');
  await (await chooser).setFiles(typeof files === 'string' ? files
    : files.map((f) => ({ name: f.name, mimeType: 'application/octet-stream', buffer: f.buffer })));
}

/** In the card for the chosen files, which appears once the page has looked into them. The YouTube form below has a Group too. */
const cardGroup = (tab: Locator, group: GroupName): Promise<void> => pick(tab.locator('form.pn-card'), 'Group', group);

/** Through the page, as the DM does it. Ends on the library with that group open. */
async function upload(dm: Page, group: GroupName, ...files: Upload[]): Promise<void> {
  const tab = dm.locator('#sound');
  await press(tab, 'Add sound');
  await choose(dm, files);
  await cardGroup(tab, group);
  await press(tab, 'Upload');
  await button(tab, 'Add sound').waitFor();
  for (const { name } of files) await row(tab, name.replace(/\.wav$/, '')).waitFor();
}

const row = (tab: Locator, name: string): Locator => tab.locator('.snd-row').filter({ has: tab.page().getByText(name, { exact: true }) });
const tapRow = (tab: Locator, name: string): Promise<void> => row(tab, name).locator('.snd-press').click();
const show = (tab: Locator, group: GroupName): Promise<void> => pick(tab, 'Group', group);

async function playsOn(tab: Locator, where: 'Table computer' | 'This device'): Promise<void> {
  await tab.locator('.snd-plays-on').click();
  await pick(tab, 'Sounds', where);
  await press(tab, 'Sound');
}

async function addVideo(
  tab: Locator, name: string, link = VIDEO, { onTable = true, group = 'Music' }: { onTable?: boolean; group?: 'Music' | 'Ambience' } = {},
): Promise<void> {
  await press(tab, 'Add sound');
  const form = tab.locator('form').filter({ has: tab.page().getByLabel('YouTube link') });
  await form.getByLabel('YouTube link').fill(link);
  await form.getByLabel('Name').fill(name);
  await pick(form, 'Group', group);
  await form.getByLabel('Show on the table').setChecked(onTable);
  await press(form, 'Add');
}

describe('sound at the table', { concurrency: 4 }, () => {
  test('music, ambience and an effect are heard together, each volume changes its own, and a crossfade, Stop, Stop all and Bring back work', async (t) => {
    const { table, dm, tab, problems } = await room(t);
    await upload(dm, 'Ambience', wav('Middle', MIDDLE));
    await upload(dm, 'Effects', wav('High', HIGH, 20));
    await upload(dm, 'Music', wav('Low', LOW), wav('Other', 700));
    await tapRow(tab, 'Low');
    await show(tab, 'Ambience');
    await tapRow(tab, 'Middle');
    await show(tab, 'Effects');
    await tapRow(tab, 'High');
    await Promise.all([LOW, MIDDLE, HIGH].map((hertz) => hear(table, hertz)));
    await sleep(3200); // the end of the fades
    const all = (): Promise<number[]> => Promise.all([LOW, MIDDLE, HIGH].map((hertz) => loudness(table, hertz)));

    for (const [i, name] of (['Music', 'Ambience', 'Effects'] as const).entries()) {
      const before = await all();
      const level = dm.getByRole('group', { name: `${name} volume` }).locator('.snd-level');
      const old = parseInt(await level.innerText(), 10);
      await press(tab, `${name} volume down`);
      await press(tab, `${name} volume down`);
      await until(async () => (await level.innerText()) === `${old - 20}%`, 'the new level');
      await sleep(600);
      const after = await all();
      after.forEach((now, k) => {
        const expected = k === i ? 40 * Math.log10((old - 20) / old) : 0;
        const change = now - (before[k] ?? 0);
        assert.ok(Math.abs(change - expected) < 1.5, `${name}: tone ${k} changed by ${change.toFixed(1)} dB, not ${expected.toFixed(1)}`);
      });
    }

    // A crossfade: both are heard for a while, and never neither.
    await show(tab, 'Music');
    await press(playingArea(tab), 'Stop Middle');
    await press(tab, 'Stop effects');
    await Promise.all([hush(table, MIDDLE), hush(table, HIGH)]);
    await watchForGaps(table);
    await tapRow(tab, 'Other');
    await until(async () => (await isHeard(table, LOW)) && (await isHeard(table, 700)), 'both pieces at once', 3000);
    await hush(table, LOW);
    assert.ok((await quietest(table)) > 0.005, 'a gap in the crossfade');
    assert.ok(await isHeard(table, 700));
    assert.equal(await button(playingArea(tab), /^Stop Low/).count(), 0);

    await show(tab, 'Ambience');
    await tapRow(tab, 'Middle');
    await hear(table, MIDDLE);
    await press(tab, 'Stop all');
    await Promise.all([hush(table, 700, 2500), hush(table, MIDDLE, 2500)]);
    await seen(tab, 'All sound stopped.');
    await seen(tab, 'No music.');
    await press(tab, 'Bring back');
    await Promise.all([hear(table, 700), hear(table, MIDDLE)]);
    assert.equal(await isHeard(table, HIGH), false, 'effects do not come back');
    await button(playingArea(tab), 'Stop Other').waitFor();
    assert.deepEqual(problems(), []);
  });

  test('when the DM page closes the sound goes on, and a new DM page shows and stops it', async (t) => {
    const { server, browser, table, dm, tab } = await room(t);
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    await sleep(3000);
    await watchForGaps(table);
    await dm.context().close();
    await sleep(3000);
    assert.ok((await quietest(table)) > 0.01, 'the sound was interrupted');
    const next = await openDm(browser, server.url);
    await button(playingArea(next.tab), 'Stop Low').click();
    await hush(table, LOW, 2500);
  });

  test('a table without the server for 15 s plays on without a gap', async (t) => {
    const server = await startServer(t);
    const proxy = await startProxy(t, server.port);
    const browser = await startBrowser(t);
    const [table, { page: dm, tab }] = await Promise.all([openTable(browser, proxy.url), openDm(browser, server.url)]);
    await ready(tab);
    await upload(dm, 'Ambience', wav('Middle', MIDDLE));
    await upload(dm, 'Music', wav('Long', LOW, 62)); // long enough to play from an <audio> element
    await tapRow(tab, 'Long');
    await show(tab, 'Ambience');
    await tapRow(tab, 'Middle');
    await Promise.all([hear(table.page, LOW), hear(table.page, MIDDLE)]);
    await sleep(3000);
    const before = await loudness(table.page, LOW);
    await watchForGaps(table.page);
    proxy.block();
    await seen(playingArea(tab), 'Waiting for the table computer', 10_000);
    await seen(tab, 'The table computer is not connected. Nothing can be heard.');
    await sleep(9000);
    proxy.unblock('discard');
    await until(async () => (await playingArea(tab).getByText('Waiting for the table computer').filter({ visible: true }).count()) === 0,
      'the table to be back', 15_000);
    await sleep(1000);
    const lowest = await quietest(table.page);
    t.diagnostic(`lowest peak in 10 ms: ${lowest.toFixed(3)}`);
    assert.ok(lowest > 0.01, 'a gap');
    assert.ok(Math.abs((await loudness(table.page, LOW)) - before) < 1.5, 'the music is as loud as before');
    assert.ok(await isHeard(table.page, MIDDLE));
    assert.deepEqual(table.problems, []);
  });

  test('a table without the server falls silent after 60 s, and on return only what was not stopped comes back', async (t) => {
    const server = await startServer(t);
    const proxy = await startProxy(t, server.port);
    const browser = await startBrowser(t);
    // The page's clock jumps on by 52 s during the loss, so that 60 s have passed after 8 s.
    const table = await openTable(browser, proxy.url, 'plays', async (page) => void await page.addInitScript(() => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + Number(document.documentElement?.dataset['skew'] ?? 0);
    }));
    const { page: dm, tab } = await openDm(browser, server.url);
    await ready(tab);
    await upload(dm, 'Ambience', wav('Middle', MIDDLE));
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await show(tab, 'Ambience');
    await tapRow(tab, 'Middle');
    await Promise.all([hear(table.page, LOW), hear(table.page, MIDDLE)]);
    proxy.block();
    const from = performance.now();
    await table.page.evaluate(() => void (document.documentElement.dataset['skew'] = '52000'));
    await seen(playingArea(tab), 'Waiting for the table computer', 10_000);
    assert.ok(await isHeard(table.page, LOW), 'still playing before 60 s');
    await press(playingArea(tab), 'Stop Middle');
    await Promise.all([hush(table.page, LOW, 10_000), hush(table.page, MIDDLE, 10_000)]);
    const silentAfter = performance.now() - from + 52_000;
    t.diagnostic(`silent after ${(silentAfter / 1000).toFixed(1)} s on the page's clock`);
    assert.ok(silentAfter > 59_000 && silentAfter < 66_000);
    proxy.unblock('discard');
    await hear(table.page, LOW, 15_000);
    await sleep(3000);
    assert.ok(await isSilent(table.page, MIDDLE), 'the ambience was stopped meanwhile');
  });

  test('sound moves to the laptop and back, and after a reload there Turn on sound brings it back', async (t) => {
    const server = await startServer(t);
    const browser = await startBrowser(t);
    const strict = await startBrowser(t, NEEDS_TAP);
    const [table, laptop, phone] = await Promise.all([
      openTable(browser, server.url), openDm(strict, server.url, LAPTOP), openDm(browser, server.url),
    ]);
    const { page, tab } = laptop;
    await ready(tab);
    await upload(page, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table.page, LOW);

    await playsOn(tab, 'This device');
    await hear(page, LOW);
    await hush(table.page, LOW);
    await seen(tab, 'Plays on: This device');
    await seen(phone.tab, 'Plays on: Another DM device');

    await page.reload();
    await seen(page, 'Sound is off on this device until you tap.');
    await seen(phone.tab, 'The DM device that plays sound needs a tap. Open the app there and press Turn on sound.');
    await press(page, 'Turn on sound');
    await hear(page, LOW);
    await page.locator('#notice-sound').waitFor({ state: 'hidden' });
    assert.ok(await isSilent(table.page, LOW));

    await tabTo(page, 'Sound');
    await playsOn(tab, 'Table computer');
    await hear(table.page, LOW);
    await hush(page, LOW);
    await seen(tab, 'Plays on: Table computer');

    // The phone takes over, the laptop is told, and the phone goes away.
    await playsOn(phone.tab, 'This device');
    await hear(phone.page, LOW);
    await playsOn(tab, 'This device');
    await hear(page, LOW);
    await hush(phone.page, LOW);
    await seen(phone.tab, 'Sound now plays on another device.');
    await page.context().close();
    await seen(phone.tab, 'The DM device that plays sound is not connected.', 10_000);
    await press(phone.tab, 'Play on the table computer');
    await hear(table.page, LOW);
    assert.deepEqual([...table.problems, ...laptop.problems, ...phone.problems], []);
  });

  test('two DM pages at once: one piece of music stays, a seventh ambience is refused, and both pages agree', async (t) => {
    const { server, browser, table, dm, tab } = await room(t);
    const loops = [900, 1100, 1300, 1500, 1700, 1900, 2100];
    await upload(dm, 'Ambience', ...loops.map((hertz) => wav(`Loop ${hertz}`, hertz)));
    await upload(dm, 'Music', wav('Low', LOW), wav('Other', 700));
    const other = await openDm(browser, server.url, LAPTOP);
    await ready(other.tab);
    for (let i = 0; i < 3; i += 1) {
      await Promise.all([tapRow(tab, 'Low'), tapRow(other.tab, 'Other')]);
      await sleep(700);
      const stops = (at: Locator): Promise<string[]> => playingArea(at).getByRole('button', { name: /^Stop (Low|Other)$/ })
        .evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? ''));
      const [mine, theirs] = [await stops(tab), await stops(other.tab)];
      assert.equal(mine.length, 1, `${mine.join()} play`);
      assert.deepEqual(mine, theirs);
      const [on, off] = mine[0] === 'Stop Low' ? [LOW, 700] : [700, LOW];
      await hear(table, on);
      await hush(table, off, 8000);
      await press(playingArea(tab), mine[0] ?? '');
      await hush(table, on);
    }
    await show(tab, 'Ambience');
    await show(other.tab, 'Ambience');
    await Promise.all([
      (async () => { for (const hertz of [900, 1100, 1300]) await tapRow(tab, `Loop ${hertz}`); })(),
      (async () => { for (const hertz of [1500, 1700, 1900]) await tapRow(other.tab, `Loop ${hertz}`); })(),
    ]);
    for (const hertz of loops.slice(0, 6)) await hear(table, hertz);
    await tapRow(tab, 'Loop 2100');
    await seen(tab, '6 ambience sounds are playing. Stop one first.');
    await Promise.all([press(tab, 'Stop all'), press(other.tab, 'Stop all')]);
    await Promise.all(loops.map((hertz) => hush(table, hertz, 2500)));
    await seen(other.tab, 'All sound stopped.');
  });

  test('deleting or regrouping a playing sound stops it, and a renamed one plays on', async (t) => {
    const { table, dm, tab, problems } = await room(t);
    await upload(dm, 'Ambience', wav('Middle', MIDDLE));
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await show(tab, 'Ambience');
    await tapRow(tab, 'Middle');
    await Promise.all([hear(table, LOW), hear(table, MIDDLE)]);

    await press(tab, 'Edit Middle');
    await tab.getByLabel('Name', { exact: true }).filter({ visible: true }).fill('Renamed');
    await press(tab, 'Save');
    await seen(tab, 'Saved.');
    await sleep(1200);
    assert.ok(await isHeard(table, MIDDLE), 'a new name does not stop it');
    await pick(tab, 'Group', 'Effects');
    await seen(tab, 'It is playing now and will stop.');
    await press(tab, 'Save');
    await hush(table, MIDDLE, 2500);
    assert.ok(await isHeard(table, LOW));
    await press(tab, 'Sound');

    await show(tab, 'Music');
    await press(tab, 'Edit Low');
    await press(tab, 'Delete');
    const dialog = dm.getByRole('dialog');
    await dialog.getByText('Delete "Low"? This cannot be undone. It is playing now and will stop.').waitFor();
    await press(dialog, 'Keep');
    assert.ok(await isHeard(table, LOW));
    await press(tab, 'Delete');
    await press(dialog, 'Delete');
    await hush(table, LOW, 2500);
    await seen(tab, 'No music.');
    assert.equal(await row(tab, 'Low').count(), 0);
    assert.deepEqual(problems(), []);
  });

  test('table fit leaves music on, the load test stops all sound and locks the controls, a restore stops sound and keeps the library', async (t) => {
    const { table, dm, tab, problems } = await room(t, { dm: LAPTOP });
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    await tabTo(dm, 'Setup');
    await press(dm, 'Table fit');
    await press(dm, 'Next');
    await dm.getByRole('heading', { name: /^Step 2/ }).waitFor();
    assert.ok(await isHeard(table, LOW), 'music during table fit');
    await press(dm, 'Next');
    await press(dm, 'Save');
    await button(dm, 'Table fit').waitFor();
    assert.ok(await isHeard(table, LOW), 'music after table fit');

    await seen(dm, /The test stops all sound first\./);
    await dm.getByLabel('Include YouTube video').uncheck();
    await press(dm, 'Start test');
    await table.getByText(/Load test \d:\d\d left/).first().waitFor();
    await tabTo(dm, 'Sound');
    await seen(tab, 'Not available during the load test.');
    await seen(tab, 'No music.');
    assert.equal(await button(tab, 'Stop all').getAttribute('aria-disabled'), 'true');
    await tabTo(dm, 'Setup');
    await press(dm, 'Stop test');
    await pictureReady(table);
    await tabTo(dm, 'Sound');
    await ready(tab);
    await tapRow(tab, 'Low');
    await hear(table, LOW);

    await tabTo(dm, 'Setup');
    await press(dm, 'Make backup now');
    await press(dm, /^Restore/);
    const dialog = dm.getByRole('dialog');
    await dialog.getByText(/Sound stops\./).waitFor();
    await press(dialog, /^Restore/);
    await hush(table, LOW);
    await tabTo(dm, 'Sound');
    await ready(tab);
    await seen(tab, 'No music.');
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    assert.deepEqual(problems(), []);
  });

  test('a table page that reloads goes on with the music, and does not repeat an old effect', async (t) => {
    const { table, dm, tab } = await room(t);
    await upload(dm, 'Effects', wav('High', HIGH, 20));
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await show(tab, 'Effects');
    await tapRow(tab, 'High');
    await Promise.all([hear(table, LOW), hear(table, HIGH)]);
    await sleep(2200);
    await table.reload();
    await hear(table, LOW);
    await sleep(500);
    assert.ok(await isSilent(table, HIGH));
    await seen(tab, 'Plays on: Table computer');
    assert.equal(await tab.locator('.snd-warning').isVisible(), false);
  });

  test('two tables: only the first plays, and the DM is told', async (t) => {
    const { server, browser, table, dm, tab } = await room(t);
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    const second = await openTable(browser, server.url);
    await seen(tab, 'Two table displays are open. Close one.');
    await sleep(1500);
    assert.ok(await isSilent(second.page, LOW), 'the second table is silent');
    assert.ok(await isHeard(table, LOW));
    await second.page.context().close();
    await tab.locator('.snd-warning').waitFor({ state: 'hidden' });
    assert.ok(await isHeard(table, LOW));
  });

  test('when the table browser was closed and opened again on the same computer, it is heard at once, with nothing to press', async (t) => {
    const { server, browser, table, dm, tab } = await room(t);
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    await table.context().close();
    const again = await openTable(browser, server.url);
    // Security rule 5: only a table from another address has to wait. All pages here share one.
    await hear(again.page, LOW, 5000);
    await tab.locator('.snd-warning').waitFor({ state: 'hidden' });
    await button(playingArea(tab), 'Stop Low').waitFor();
  });

  test('a table that needs a tap says so to the DM, and plays after Start session', async (t) => {
    const server = await startServer(t);
    const [strict, browser] = await Promise.all([startBrowser(t, NEEDS_TAP), startBrowser(t)]);
    const { page: table } = await openPage(strict, `${server.url}/table`, HD, addEars);
    const { tab } = await openDm(browser, server.url);
    await seen(tab, 'Sound is blocked at the table. Press Start session there.');
    assert.equal(await row(tab, 'Battle').locator('.snd-press').getAttribute('aria-disabled'), 'true');
    await press(table, 'Start session');
    await ready(tab);
    await tapRow(tab, 'Battle');
    await until(() => table.evaluate(loudNow), 'music', 6000);
  });

  test('an effect that is held up for 3 s on its way is never heard', async (t) => {
    const server = await startServer(t);
    const [toDm, toTable] = [await startProxy(t, server.port), await startProxy(t, server.port)];
    const browser = await startBrowser(t);
    const [{ page: table }, { page: dm, tab }] = await Promise.all([openTable(browser, toTable.url), openDm(browser, toDm.url)]);
    await ready(tab);
    await upload(dm, 'Effects', wav('High', HIGH, 20));
    for (const [where, proxy] of [['phone', toDm], ['table', toTable]] as const) {
      proxy.block();
      await tapRow(tab, 'High');
      if (where === 'phone') await seen(tab, 'Not sent. Try again.');
      await sleep(where === 'phone' ? 1000 : 3000);
      proxy.unblock('resend');
      for (let i = 0; i < 15; i += 1) {
        assert.ok(await isSilent(table, HIGH), `held up at the ${where}, but heard`);
        await sleep(100);
      }
    }
    // Once more without a delay, so that the silence above means something.
    await ready(tab);
    await tapRow(tab, 'High');
    await hear(table, HIGH, 2000);
  });

  test('music without Loop ends by itself, a restart of the app ends everything, and a lost file is named', async (t) => {
    const { server, table, dm, tab } = await room(t);
    await upload(dm, 'Music', wav('Low', LOW), wav('Once', 700, 5));
    await press(tab, 'Edit Once');
    await press(tab, 'Loop');
    await press(tab, 'Sound');
    await tapRow(tab, 'Once');
    await hear(table, 700);
    await seen(tab, 'No music.', 9000);
    await hush(table, 700, 3000);

    await tapRow(tab, 'Low');
    await hear(table, LOW);
    await server.stop();
    await rm(join(server.dataDir, 'sounds'), { recursive: true });
    await server.start();
    await hush(table, LOW, 10_000);
    await ready(tab);
    await seen(tab, 'No music.');
    await seen(row(tab, 'Low'), 'File missing. Delete this and upload it again.');
    assert.equal(await row(tab, 'Low').locator('.snd-press').getAttribute('aria-disabled'), 'true');
  });

  test('YouTube at the table: music plays on until the video does, it moves, and failures say what to do', async (t) => {
    const { server, browser, table, dm, tab } = await room(t, { youtube: 'waits' });
    await addVideo(tab, 'No', 'https://youtu.be/noembed0000');
    await seen(tab, 'YouTube does not allow this video in other apps. Choose another video.');
    await tab.getByLabel('YouTube link').fill('https://youtu.be/private0000');
    await press(tab, 'Add');
    await seen(tab, 'This video is private or was removed.');
    await tab.getByLabel('YouTube link').fill('https://example.com/watch');
    await press(tab, 'Add');
    await seen(tab, 'That is not a YouTube video link.');
    await tab.getByLabel('YouTube link').fill(VIDEO);
    await press(tab, 'Add');
    await row(tab, 'No').waitFor();
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
    await sleep(3000);

    await tapRow(tab, 'No');
    await seen(tab, 'Starting YouTube…');
    await seen(tab, 'YouTube may show an ad. Skip it on the video itself.');
    const frame = await playerFrame(table);
    await cause(frame, 'onReady');
    await sleep(1000);
    assert.ok(await isHeard(table, LOW), 'the old music plays until the video does');
    await cause(frame, 'onStateChange', 1);
    await hush(table, LOW);
    await until(async () => (await fakePlayer(frame)).volume === 50, 'the volume of the video');
    assert.equal(await button(playingArea(tab), 'Stop Low').count(), 0);

    await seen(tab, 'Video: bottom right');
    await press(tab, 'Move video');
    await seen(tab, 'Video: bottom left');
    await table.locator('body[data-video="bottom-left"]').waitFor();
    assert.equal((await playerFrame(table)), frame, 'the player stays');

    await cause(frame, 'onStateChange', 2, 30);
    await seen(tab, 'Paused at the player.');
    await press(tab, 'Continue');
    await until(async () => (await fakePlayer(frame)).calls.some(([name]) => name === 'play'), 'the video to go on');
    await cause(frame, 'onStateChange', 1, 30);
    await until(async () => (await tab.getByText('Starting YouTube…').filter({ visible: true }).count()) === 0, 'the video');

    const laptop = await openDm(browser, server.url, LAPTOP);
    await cause(frame, 'onError', 150);
    for (const at of [tab, laptop.tab]) await seen(at, 'YouTube does not allow this video in other apps. Choose another video.');
    await seen(tab, 'Or untick Show on the table to play it on your laptop.');
    await playingArea(laptop.tab).getByLabel('Show on the table').click();
    const own = await playerFrame(laptop.page);
    await until(async () => (await fakePlayer(own)).volume === 50, 'the volume on the laptop');
    const box = await laptop.page.locator('#youtube iframe').boundingBox();
    assert.deepEqual([box?.width, box?.height], [320, 200]);
    assert.equal(await table.locator('#youtube iframe').count(), 0, 'gone from the table');
    await press(tab, 'Stop all');
    await laptop.page.locator('#youtube iframe').waitFor({ state: 'detached' });
  });

  test('a video plays on the laptop when the phone presses play, the table shows nothing, and the box moves it', async (t) => {
    const server = await startServer(t);
    const browser = await startBrowser(t);
    const strict = await startBrowser(t, NEEDS_TAP);
    const views: string[] = [];
    const [table, phone] = await Promise.all([
      openTable(browser, server.url, 'plays', async (page) => {
        page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
          if (String(payload).includes('"t":"view"')) views.push(String(payload));
        }));
      }),
      openDm(browser, server.url),
    ]);
    const { tab } = phone;
    const frames = (page: Page): Promise<number> => page.locator('#youtube iframe').count();
    await addVideo(tab, 'Storm', VIDEO, { onTable: false });
    await tapRow(tab, 'Storm');
    await seen(tab, 'Open this app on your laptop to play YouTube, or tick Show on the table.');
    assert.equal(await tab.locator('.snd-warning').isVisible(), false);

    const laptop = await openDm(strict, server.url, LAPTOP);
    const untouched = async (): Promise<void> => {
      await laptop.page.reload();
      await laptop.page.locator('#viewport[data-picture="ready"]').waitFor();
    };
    await untouched();
    await sleep(700); // it has said that it has room, and a second tap counts again
    assert.equal(await laptop.page.locator('#notice-sound').isVisible(), false, 'nobody asks for a tap yet');
    const before = views.length;
    await tapRow(tab, 'Storm');
    await seen(tab, 'YouTube needs a tap on your laptop. Open the app there and press Turn on sound.');
    await seen(laptop.page, 'YouTube is off on this device until you tap.');
    await press(laptop.page, 'Turn on sound');
    await laptop.page.locator('#notice-sound').waitFor({ state: 'hidden' });
    await sleep(700);
    await tapRow(tab, 'Storm');
    await until(async () => (await fakePlayer(await playerFrame(laptop.page))).volume === 50, 'the video on the laptop');
    await press(playingArea(tab), 'Music volume up');
    await until(async () => (await fakePlayer(await playerFrame(laptop.page))).volume === 60, 'a louder video');
    await sleep(500);
    assert.deepEqual([await frames(table.page), views.length], [0, before], 'the table is told nothing at all');

    const player = await playerFrame(laptop.page);
    await cause(player, 'onStateChange', 2, 42);
    await seen(tab, 'Paused at the player.');
    await cause(player, 'onStateChange', 1, 42);
    await tab.getByText('Paused at the player.').waitFor({ state: 'hidden' });
    await playingArea(tab).getByLabel('Show on the table').click();
    const shown = await playerFrame(table.page);
    await laptop.page.locator('#youtube iframe').waitFor({ state: 'detached' });
    const start = (await fakePlayer(shown)).calls.find(([name]) => name === 'new')?.[2];
    assert.ok(typeof start === 'number' && start >= 41 && start <= 47, `it goes on near the same place, at ${start}`);
    await seen(tab, 'Video: bottom right');
    await seen(row(tab, 'Storm'), 'YouTube · shown on the table');

    // Back, by the laptop itself, which has been loaded anew and needs no other tap than this one.
    await laptop.page.reload();
    await tabTo(laptop.page, 'Sound');
    await playingArea(laptop.tab).getByLabel('Show on the table').click();
    await playerFrame(laptop.page);
    await table.page.locator('#youtube iframe').waitFor({ state: 'detached' });
    await press(playingArea(laptop.tab), 'Stop Storm');
    await laptop.page.locator('#youtube iframe').waitFor({ state: 'detached' });
    await sleep(700);
    await laptop.page.reload();
    await tabTo(laptop.page, 'Sound');
    await tapRow(laptop.tab, 'Storm');
    await playerFrame(laptop.page);
    await until(async () => (await tab.getByText('Starting YouTube…').filter({ visible: true }).count()) === 0, 'the video');
    assert.deepEqual([...table.problems, ...laptop.problems, ...phone.problems], []);
  });

  test('a laptop page that was only clicked on the map, or had a key pressed, plays what the phone starts', async (t) => {
    const server = await startServer(t);
    const [browser, strict] = [await startBrowser(t), await startBrowser(t, NEEDS_TAP)];
    const [laptop, { tab }] = await Promise.all([openDm(strict, server.url, LAPTOP), openDm(browser, server.url)]);
    const { page } = laptop;
    await addVideo(tab, 'Storm', VIDEO, { onTable: false });
    const presses = [
      () => page.locator('#viewport').click({ position: { x: 300, y: 300 } }),
      () => page.keyboard.press('Tab'),
    ];
    for (const act of presses) {
      await page.reload();
      await page.locator('#viewport[data-picture="ready"]').waitFor();
      for (const key of ['Escape', 'Shift']) await page.keyboard.press(key);
      await sleep(700);
      assert.equal(await page.evaluate(() => 'ear' in window), false, 'those keys are no press');
      await act();
      await page.waitForFunction(() => 'ear' in window);
      await sleep(700);
      await tapRow(tab, 'Storm');
      await until(async () => (await fakePlayer(await playerFrame(page))).volume === 50, 'the video on the laptop');
      assert.equal(await page.locator('#notice-sound').isVisible(), false);
      await press(playingArea(tab), 'Stop Storm');
      await page.locator('#youtube iframe').waitFor({ state: 'detached' });
    }
    // The browser may take it back later. The next press allows it again.
    const state = (): Promise<string> => page.evaluate(() => (window as unknown as Ears).ear.context.state);
    await page.evaluate(() => (window as unknown as { ear: { context: AudioContext } }).ear.context.suspend());
    assert.equal(await state(), 'suspended');
    await page.locator('#viewport').click({ position: { x: 300, y: 300 } });
    await until(async () => (await state()) === 'running', 'sound again');
    assert.deepEqual(laptop.problems, []);
  });

  test('without internet at the table the DM reads why, and other sounds still work', async (t) => {
    const { table, dm, tab } = await room(t, { youtube: 'unreachable' });
    await addVideo(tab, 'Storm');
    await tapRow(tab, 'Storm');
    await seen(tab, 'Cannot reach YouTube. Check the internet on the device that plays it. Your other sounds still work.');
    await button(tab, 'Try again').waitFor();
    await upload(dm, 'Music', wav('Low', LOW));
    await tapRow(tab, 'Low');
    await hear(table, LOW);
  });

  test('the page on the player port cannot act as the DM', async (t) => {
    const { server, table, dm, tab } = await room(t);
    await addVideo(tab, 'Storm');
    await tapRow(tab, 'Storm');
    const frame = await playerFrame(table);
    const tried = await frame.evaluate(async (main) => {
      const post = await fetch(`${main}/api/signout`, { method: 'POST', body: '{}' }).then(() => 'sent', () => 'refused');
      const socket = await new Promise((resolve) => {
        try {
          const ws = new WebSocket(`${main.replace('http', 'ws')}/ws?role=dm&client=aaaaaaaaaaaaaaaa`);
          ws.onopen = () => resolve('open');
          ws.onerror = () => resolve('refused');
        } catch {
          resolve('refused');
        }
      });
      const picture = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve('loaded');
        img.onerror = () => resolve('refused');
        img.src = `${main}/art/fighter.svg`;
      });
      return [post, socket, picture];
    }, server.url);
    assert.deepEqual(tried, ['refused', 'refused', 'refused']);

    // The same with a DM's cookie and none of the browser's own checks.
    const cookie = (await dm.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    const origin = `http://127.0.0.1:${server.port + 1}`;
    const reply = await fetch(`${server.url}/api/sounds?name=x&group=music&tags=`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/octet-stream' }, body: new Uint8Array(tone(LOW, 1)),
    });
    assert.equal(reply.status, 403);
    const code = await new Promise((resolve) => {
      const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws?role=dm&client=aaaaaaaaaaaaaaaa`, { headers: { origin, cookie } });
      ws.on('open', () => resolve('open'));
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.on('error', () => resolve('error'));
    });
    assert.notEqual(code, 'open');
    for (const path of ['/', '/table', '/api/sounds', '/api/session', '/ws']) {
      assert.equal((await fetch(`${origin}${path}`, { headers: { cookie } })).status, 404, path);
    }
    const files = await fetch(`${server.url}/api/sounds`, { headers: { cookie } });
    assert.equal(files.headers.get('access-control-allow-origin'), null);
  });

  test('the first packs come with a first start and an update from version 1, the others when they are switched on, and all decode', async (t) => {
    const server = await startServer(t);
    await server.stop();
    const db = new DatabaseSync(join(server.dataDir, 'campaign.db'));
    const count = db.prepare('SELECT count(*) AS n FROM sound').get()?.['n'];
    db.close();
    assert.equal(count, FIRST_SOUNDS.length, 'after the first start');
    await makeOlder(server.dataDir, 1);
    await server.start();
    assert.ok(server.lines.some((line) => /before-update/.test(line)), server.lines.join('\n'));

    const browser = await startBrowser(t);
    const [table, { page, tab }] = await Promise.all([openTable(browser, server.url), openDm(browser, server.url)]);
    await ready(tab);
    assert.equal(await tab.locator('.snd-quick:visible').count(), 6);
    await tab.getByText('Battle', { exact: true }).filter({ visible: true }).waitFor();
    await press(tab, 'Sound packs');
    const off = tab.locator('.pn-switch[aria-pressed="false"]').filter({ visible: true });
    for (let left = await off.count(); left > 0; left -= 1) {
      await off.first().click();
      await until(async () => (await off.count()) === left - 1, 'the pack to be on');
    }
    await press(tab, 'Sound');
    const bad = await page.evaluate(async () => {
      const { sounds } = await (await fetch('/api/sounds')).json() as { sounds: { id: string; name: string; durationMs: number }[] };
      const context = new OfflineAudioContext(2, 1, 44_100);
      const wrong: string[] = [];
      for (const { id, name, durationMs } of sounds) {
        try {
          const file = await (await fetch(`/api/sounds/${id}/file`)).arrayBuffer();
          const { duration } = await context.decodeAudioData(file);
          if (Math.abs(duration * 1000 - durationMs) > 200) wrong.push(`${name}: ${duration} s, not ${durationMs} ms`);
        } catch (error) {
          wrong.push(`${name}: ${String(error)}`);
        }
      }
      return { wrong, count: sounds.length };
    });
    assert.deepEqual(bad, { wrong: [], count: STARTER_SOUNDS.length });
    await press(tab, 'Fireball, effect');
    await until(() => table.page.evaluate(loudNow), 'a starter effect', 2000);
  });

  test('wrong files are refused with the reason, and odd and long names survive', async (t) => {
    const { table, dm, tab, problems } = await room(t);
    await press(tab, 'Add sound');
    const whole = tone(LOW, 2);
    const refused = async (name: string, buffer: Buffer, text: string, group: GroupName = 'Music'): Promise<void> => {
      await choose(dm, [{ name, buffer }]);
      await button(tab, 'Upload').or(tab.getByText(text, { exact: true })).filter({ visible: true }).first().waitFor();
      if (await button(tab, 'Upload').isVisible()) {
        await cardGroup(tab, group);
        await press(tab, 'Upload');
      }
      await seen(tab, text);
      if (await button(tab, 'Upload').isVisible()) await tab.locator('form.pn-card').getByRole('button', { name: 'Cancel' }).first().click();
    };
    const notSound = 'This file is not an MP3, M4A, OGG or WAV sound.';
    const damaged = 'This sound could not be opened. Try saving it again as MP3.';
    await refused('notes.mp3', Buffer.from('Session notes, not a sound at all'), notSound);
    await refused('empty.mp3', Buffer.alloc(0), notSound);
    await refused('cut.wav', whole.subarray(0, whole.length / 2), damaged);
    await refused('head.mp3', Buffer.from('ID3'), damaged);
    await refused('long.wav', tone(HIGH, 75), 'This sound is 75 seconds long. An effect can be 1 minute at most. Choose Music or Ambience.', 'Effects');
    const big = join(await tempDir(t, 'big'), 'big.wav');
    await writeFile(big, whole);
    await truncate(big, FULL_SIZE + 1);
    await choose(dm, big);
    await seen(tab, 'This file is 51 MB. The limit is 50 MB. Save it as MP3 and try again.');

    const odd = ['<img src=x onerror=alert(1)>', '100% & more #1? a=b+c', '👩‍🚀 Rakéta 龍', 'مطر', `${'Very long name '.repeat(12)}end`];
    await choose(dm, [...odd.map((name, i) => ({ name: `${name}.wav`, buffer: tone(600 + i * 200, 2) })),
      { name: 'notes.txt', buffer: Buffer.from('no') }]);
    await cardGroup(tab, 'Music');
    await press(tab, 'Upload');
    await seen(tab, '5 sounds added. 1 was not:', 15_000);
    await seen(tab, 'notes.txt');
    await press(tab, 'Sound');
    await show(tab, 'Music');
    for (const name of odd.slice(0, 4)) await row(tab, name).waitFor();
    const long = row(tab, 'Very long name Very long name Very long').or(row(tab, 'Very long name Very long name Very long n'));
    assert.equal(await long.count(), 1);
    assert.equal(await tab.evaluate((e) => e.scrollWidth <= e.clientWidth), true, 'the tab scrolls sideways');
    await tapRow(tab, odd[0] ?? '');
    await hear(table, 600);
    await until(async () => (await playingArea(tab).innerText()).includes('<img src=x'), 'its name');
    await long.locator('.snd-press').click();
    await hear(table, 1400);
    assert.equal(await tab.evaluate((e) => e.scrollWidth <= e.clientWidth), true, 'a long name that plays');
    assert.deepEqual(problems(), []);
  });

  test('cancelling an upload of six files from another tab and back keeps those already done', async (t) => {
    const { dm, tab } = await room(t);
    await dm.route('**/api/sounds?*', async (route) => {
      await sleep(600);
      await route.continue();
    });
    await press(tab, 'Add sound');
    await choose(dm, Array.from({ length: 6 }, (_, i) => wav(`Many ${i}`, 500)));
    await press(tab, 'Upload');
    await seen(tab, 'Keep this phone unlocked until the upload ends.');
    await tabTo(dm, 'Map');
    await tab.locator('.pn-progress-text').filter({ hasText: /^Uploading 3 of 6/ }).waitFor({ state: 'attached' });
    await tabTo(dm, 'Sound');
    await button(tab, 'Cancel').last().click();
    await seen(tab, 'Upload cancelled. 2 sounds were added.');
    await press(tab, 'Sound');
    await row(tab, 'Many 1').waitFor();
    assert.equal(await tab.locator('.snd-row').filter({ hasText: 'Many' }).count(), 2);
  });

  test('switching quickly between pieces that are still loading ends with the last one only', async (t) => {
    const { table, dm, tab, problems } = await room(t);
    const tones = [LOW, 700, MIDDLE, 1600, HIGH];
    await upload(dm, 'Music', ...tones.map((hertz, i) => wav(`Piece ${hertz}`, hertz, i % 2 ? 62 : 2)));
    await tapRow(tab, `Piece ${LOW}`);
    await hear(table, LOW);
    await table.route('**/sound/*', async (route) => {
      await sleep(800);
      await route.continue();
    });
    await sleep(3000);
    await watchForGaps(table);
    for (const hertz of [700, MIDDLE, 1600, HIGH]) await tapRow(tab, `Piece ${hertz}`);
    await sleep(600); // a second tap on a row within 0.6 s is ignored by design
    for (const hertz of [700, MIDDLE]) await tapRow(tab, `Piece ${hertz}`);
    await hear(table, MIDDLE);
    await sleep(3500);
    assert.ok((await quietest(table)) > 0.005, 'silence while switching');
    for (const hertz of tones) assert.equal(await isHeard(table, hertz), hertz === MIDDLE, `${hertz} Hz`);
    await button(playingArea(tab), `Stop Piece ${MIDDLE}`).waitFor();

    // Stopped while it loads: it never starts.
    await tapRow(tab, `Piece ${HIGH}`);
    await press(playingArea(tab), `Stop Piece ${HIGH}`);
    await hush(table, MIDDLE);
    await sleep(1500);
    assert.ok(await isSilent(table, HIGH));
    assert.deepEqual(problems(), []);
  });

  test('forty quick taps on an effect all count, and Stop all ends them', async (t) => {
    const { table, dm, tab, problems } = await room(t);
    await upload(dm, 'Effects', wav('High', HIGH, 10));
    await press(tab, 'Edit High');
    await tab.getByRole('button', { name: 'Quick effect' }).or(tab.getByRole('switch', { name: 'Quick effect' })).click();
    await press(tab, 'Sound');
    const quick = button(tab, 'High, effect');
    await quick.waitFor();
    await quick.evaluate(async (b: HTMLElement) => {
      for (let i = 0; i < 40; i += 1) {
        b.click();
        await new Promise((resolve) => setTimeout(resolve, 50)); // 20 taps a second, with several fingers
      }
    });
    await hear(table, HIGH);
    assert.equal(await dm.locator('#status-text').innerText(), 'Connected');
    assert.equal(await tab.getByText('Not sent. Try again.').filter({ visible: true }).count(), 0);
    await press(tab, 'Stop all');
    await hush(table, HIGH, 2500);
    await sleep(500);
    assert.ok(await isSilent(table, HIGH));
    assert.deepEqual(problems(), []);
  });
});

// ---- Alone, because they measure

/** Three effects that have never played, then again and again. */
async function measure(t: TestContext, delayMs: number): Promise<void> {
  const server = await startServer(t);
  const url = delayMs ? (await startProxy(t, server.port, delayMs)).url : server.url;
  const browser = await startBrowser(t);
  const [{ page: table }, { page: dm, tab }] = await Promise.all([openTable(browser, url), openDm(browser, url)]);
  await ready(tab);
  // 100 KB, like a usual effect: a short tone and then nothing.
  const names = ['One', 'Two', 'Three'];
  await upload(dm, 'Effects', ...names.map((name) => {
    const buffer = tone(HIGH, 3);
    buffer.fill(0, 44 + 16_000 * 2 * 0.25);
    return { name: `${name}.wav`, buffer };
  }));
  const times: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    const onset = table.evaluate(() => new Promise<number>((resolve, reject) => {
      const { quick } = window as unknown as Ears;
      const wave = new Float32Array(quick.fftSize);
      const from = Date.now();
      const timer = window.setInterval(() => {
        quick.getFloatTimeDomainData(wave);
        if (Math.max(...wave) < 0.01 && Date.now() - from < 5000) return;
        window.clearInterval(timer);
        if (Date.now() - from < 5000) resolve(Date.now());
        else reject(new Error('The effect was never heard'));
      }, 2);
    }));
    await tapRow(tab, names[i % 3] ?? '');
    const heardAt = await onset;
    times.push(heardAt - await dm.evaluate(() => (window as unknown as Ears).tapped));
    await sleep(400 + (i % 3) * 30);
  }
  t.diagnostic(`first plays ${times.slice(0, 3).join(', ')} ms, later ${times.slice(3).join(', ')} ms`);
  const slowest = Math.max(...times);
  assert.ok(slowest < 250, `the slowest took ${slowest} ms`);
}

test('an effect is heard within 250 ms of the tap', (t) => measure(t, 0));
test('it is heard within 250 ms with 40 ms delay each way', (t) => measure(t, 40));
