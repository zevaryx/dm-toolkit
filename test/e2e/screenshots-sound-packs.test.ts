/**
 * Pictures of the sound packs in the real app, on a new install, for looking at by eye:
 * SHOTS=/some/dir node --disable-warning=ExperimentalWarning --test test/e2e/screenshots-sound-packs.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Locator, Page } from 'playwright';
import type { SoundInfo } from '../../src/shared/protocol.ts';
import { openDm, openTable, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';

const dir = process.env['SHOTS'];
const DEVICES = {
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
};

/** Scrolls what holds `what` so that it is at the top, under the sticky first row. */
const toTop = (what: Locator): Promise<void> => what.evaluate((e) => e.scrollIntoView({ block: 'start' }));

/** Scrolls on by most of a screen. False at the end. */
const scrollOn = (inside: Locator): Promise<boolean> => inside.evaluate((start) => {
  let box: Element = start;
  while (box.parentElement && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) {
    box = box.parentElement;
  }
  const own = /auto|scroll/.test(getComputedStyle(box).overflowY);
  const scroller = own ? box : document.scrollingElement!;
  const before = scroller.scrollTop;
  scroller.scrollBy(0, (own ? box.clientHeight : window.innerHeight) - 130);
  return scroller.scrollTop > before;
});

for (const [device, options] of Object.entries(DEVICES)) {
  test(`screenshots of the sound packs, ${device}`, { skip: dir ? false : 'set SHOTS to a directory', timeout: 120_000 }, async (t) => {
    await mkdir(dir ?? '', { recursive: true });
    const server = await startServer(t);
    const browser = await startBrowser(t);
    const dm = await startDmClient(t, server.url);
    await dm.starterMap('cave');
    await openTable(browser, server.url);
    const { page, problems } = await openDm(browser, server.url, options);
    const tab = page.locator('#sound');
    const shot = async (name: string): Promise<void> => {
      await page.waitForTimeout(500); // moves and transitions
      await page.screenshot({ path: join(dir ?? '', `${name}-${device}.png`) });
    };
    const press = (inside: Page | Locator, name: string): Promise<void> =>
      inside.getByRole('button', { name, exact: true }).filter({ visible: true }).first().click();
    const packs = tab.getByRole('heading', { name: 'Sound packs', exact: true });
    const space = tab.getByRole('button', { name: 'Space and sci-fi', exact: true });

    await press(page.locator('#tabs'), 'Sound');
    await tab.getByText('Battle', { exact: true }).filter({ visible: true }).waitFor();
    const library = tab.locator('.snd-library');
    await toTop(library);
    await shot('01-library');

    await press(tab, 'Sound packs');
    await packs.waitFor();
    await shot('02-sound-packs-top');
    for (let part = 0; await scrollOn(packs); part += 1) await shot(`03-sound-packs-rest${part ? `-${part + 1}` : ''}`);

    await space.click();
    await until(async () => (await space.getAttribute('aria-pressed')) === 'true', 'space to be on');
    await shot('04-space-on');

    await press(tab, 'Sound');
    await tab.getByLabel('Pack', { exact: true }).selectOption({ label: 'Space and sci-fi' });
    await toTop(library);
    await shot('05-library-space');

    const { sounds } = await (await fetch(`${server.url}/api/sounds`, { headers: { cookie: dm.cookie } })).json() as { sounds: SoundInfo[] };
    for (const sound of sounds.filter(({ pack }) => pack === 'space').slice(0, 2)) await dm.must({ name: 'sound.delete', soundId: sound.id });
    await press(tab, 'Sound packs');
    const back = tab.getByRole('button', { name: 'Put back 2 sounds in Space and sci-fi', exact: true });
    await back.waitFor();
    await toTop(space);
    await shot('06-put-back');

    await back.click();
    await back.waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    assert.equal(await space.evaluate((e) => e.parentElement!.querySelector('.pn-hint')!.textContent), '2 sounds put back.');
    assert.equal(await space.evaluate((e) => e === document.activeElement), true, 'focus on the switch');
    assert.deepEqual(problems, []);
  });
}
