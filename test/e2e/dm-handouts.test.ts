/** Handouts in the DM page, against a stand-in for their routes. */
import assert from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { buildWeb } from '../../scripts/build.ts';
import {
  checkLayout, field, focused, LAPTOP, NARROW, openDmWithFake, PHONE, press, tab, textHandout,
} from './dm-info-fake.ts';
import type { Dm } from './dm-info-fake.ts';
import { tempDir, until } from './real-helpers.ts';

const SIZES = [['laptop', LAPTOP], ['phone', PHONE]] as const;
const PNG = { name: 'Old_map.png', mimeType: 'image/png', buffer: Buffer.from('\x89PNG\r\n\x1a\n and more', 'latin1') };
const LONG = 'Too long to read at the table. Shorten it or make two handouts.';

async function openHandouts(d: Dm): Promise<void> {
  await tab(d.page, 'Maps');
  await d.maps.getByRole('radio', { name: 'Handouts' }).check();
  await d.maps.getByRole('heading', { name: 'Handouts' }).waitFor();
}
const seen = (d: Dm, text: string): Promise<void> =>
  d.maps.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();

async function choosePicture(d: Dm, button = 'Choose a picture'): Promise<void> {
  const chooser = d.page.waitForEvent('filechooser');
  await press(d.maps, button);
  await (await chooser).setFiles(PNG);
}

for (const [size, options] of SIZES) {
  test(`${size}: a text handout is added, shown, changed, taken down and deleted`, async (t) => {
    const d = await openDmWithFake(t, options);
    await openHandouts(d);
    await seen(d, 'No handouts yet. Add a picture or a text to show at the table.');
    await seen(d, 'Players do not see handout names.');
    await press(d.maps, 'Add handout');
    await d.maps.getByRole('radio', { name: 'Text' }).check();
    await press(d.maps, 'Add');
    await seen(d, 'Enter a name.');
    await field(d.maps, 'Name').fill('Old letter');
    await press(d.maps, 'Add');
    await seen(d, 'Enter a text.');
    await field(d.maps, 'Text').fill('<b>Meet</b> at dawn.\nCome alone.');
    await checkLayout(d.page, d.maps);
    await press(d.maps, 'Add');
    await seen(d, 'Added. Players have not seen it.');
    await d.maps.getByRole('heading', { name: 'Old letter' }).waitFor();
    assert.equal(await d.maps.getByRole('radio', { name: 'Maps' }).isVisible(), false);
    // Twice, the upper one turned, and as text.
    assert.deepEqual(await d.maps.locator('.ho-words').allTextContents(),
      ['<b>Meet</b> at dawn.\nCome alone.', '<b>Meet</b> at dawn.\nCome alone.']);
    assert.equal(await d.maps.getByRole('button', { name: 'Turn' }).isVisible(), false);
    await checkLayout(d.page, d.maps);

    await press(d.maps, 'Show at table: Old letter');
    await d.bar.getByText('At the table: "Old letter". It covers the map.').waitFor();
    await seen(d, 'It is at the table. Saving changes it there.');
    await checkLayout(d.page, d.bar);
    await tab(d.page, 'Setup');
    await d.page.getByText('Table fit takes the handout down.').or(d.page.getByText('Connect the table display first.').first()).first().waitFor();
    await d.bar.waitFor();
    await tab(d.page, 'Maps');
    await field(d.maps, 'Name').fill('Letter');
    await press(d.maps, 'Save');
    await seen(d, 'Saved.');
    await d.bar.getByText('At the table: "Letter". It covers the map.').waitFor();

    await press(d.maps, 'Handouts');
    await seen(d, 'At the table');
    await d.page.waitForTimeout(600);
    await press(d.maps, 'Take down: Letter');
    await d.bar.waitFor({ state: 'hidden' });
    await press(d.maps, 'Open Letter');
    await d.page.waitForTimeout(600);
    await press(d.maps, 'Show at table: Letter');
    await d.bar.waitFor();
    await press(d.maps, 'Delete');
    await d.dialog.getByText('Delete "Letter"? This cannot be undone. It is at the table now and will be taken down.').waitFor();
    assert.equal(await focused(d.dialog.getByRole('button', { name: 'Keep' })), true);
    await press(d.dialog, 'Delete');
    await seen(d, '"Letter" deleted.');
    await d.bar.waitFor({ state: 'hidden' });
    assert.equal(await focused(d.maps.getByRole('heading', { name: 'Handouts' })), true);
    assert.deepEqual(d.problems, []);
  });

  test(`${size}: a picture is chosen, uploaded and turned`, async (t) => {
    const d = await openDmWithFake(t, options);
    await openHandouts(d);
    await press(d.maps, 'Add handout');
    await seen(d, 'PNG, JPEG or WebP, up to 30 MB.');
    assert.equal(await d.maps.getByRole('button', { name: 'Take a photo' }).isVisible(), size === 'phone');
    if (size === 'phone') {
      await choosePicture(d, 'Take a photo');
      assert.match(await field(d.maps, 'Name').inputValue(), /^Photo \d+ \w+, \d\d:\d\d$/);
      await press(d.maps, 'Cancel');
    }
    await choosePicture(d);
    assert.equal(await field(d.maps, 'Name').inputValue(), 'Old map');
    await checkLayout(d.page, d.maps);
    d.fake.uploadAnswer = (route) => route.fulfill({ status: 409, json: { error: 'limit' } });
    await press(d.maps, 'Add');
    await seen(d, 'There are 200 handouts. Delete one first.');
    d.fake.uploadAnswer = null;
    await press(d.maps, 'Add');
    await seen(d, 'Added. Players have not seen it.');
    await seen(d, 'Small writing may be hard to read at the table. Add it as a text instead.');
    const picture = d.maps.locator('.ho-stage img');
    await until(async () => await picture.evaluate((e) => e.style.transform) === 'rotate(0deg)', 'the picture');
    await press(d.maps, 'Turn');
    await press(d.maps, 'Turn');
    await until(() => d.fake.handouts[0]?.turn === 180, 'the half turn');
    await until(async () => await picture.evaluate((e) => e.style.transform) === 'rotate(180deg)', 'the preview');
    await checkLayout(d.page, d.maps);
    assert.deepEqual(d.problems, []);
  });
}

test('the bar says where the handout is, on every tab', async (t) => {
  const d = await openDmWithFake(t, PHONE);
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all')];
  d.fake.up = { id: 'a', name: 'Old letter', state: 'waiting' };
  d.fake.push();
  for (const name of ['Map', 'Tokens', 'Sound', 'Maps', 'Setup']) {
    await tab(d.page, name);
    await d.bar.getByText('"Old letter" will show when the table connects.').waitFor();
  }
  d.fake.up = { id: 'a', name: 'Old letter', state: 'failed' };
  d.fake.push();
  await d.bar.getByText('"Old letter" did not load at the table.').waitFor();
  await checkLayout(d.page, d.bar);
  await press(d.bar, 'Try again');
  await d.bar.getByText('At the table: "Old letter". It covers the map.').waitFor();
  assert.deepEqual(d.fake.commands.map((c) => c.name).filter((n) => n.startsWith('handout')), ['handout.show']);
  await d.page.waitForTimeout(600);
  await press(d.bar, 'Take down: Old letter');
  await d.bar.waitFor({ state: 'hidden' });
  assert.equal(await focused(d.page.locator('#tabs [aria-current]')), true);
});

test('offline, buttons are off and typed text stays; a failed list can be tried again', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  let answers = false;
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all')];
  d.fake.listAnswer = (route) => (answers ? route.fulfill({ json: { list: 'x', handouts: d.fake.handouts } })
    : route.fulfill({ status: 503, json: { error: 'busy' } }));
  await openHandouts(d);
  await seen(d, 'The handouts did not load.');
  answers = true;
  await press(d.maps, 'Try again');
  await press(d.maps, 'Open Old letter');
  await field(d.maps, 'Text').fill('Dear nobody');
  d.fake.down();
  await until(() => d.maps.getByRole('button', { name: 'Show at table: Old letter' }).isDisabled(), 'the button to go off');
  assert.equal(await d.maps.getByRole('button', { name: 'Save' }).isDisabled(), true);
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Dear nobody');
});

test('a text changed on another device is never written over unseen', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all')];
  await openHandouts(d);
  await press(d.maps, 'Open Old letter');
  await field(d.maps, 'Text').fill('Mine');
  d.fake.handouts = [{ ...textHandout('a', 'New name', 'Theirs'), text: { body: 'Theirs', version: 'other' } }];
  d.fake.changed();
  await seen(d, 'This handout was changed on another device.');
  assert.equal(await field(d.maps, 'Name').inputValue(), 'New name');
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Mine');
  assert.equal(await d.maps.getByRole('button', { name: 'Save' }).isDisabled(), true);
  await press(d.maps, 'Keep mine');
  await until(() => d.fake.handouts[0]?.text?.body === 'Mine', 'mine to be saved');
});

test('what was typed for one handout is still there after another was opened, and the page warns', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all'), textHandout('b', 'Map text', 'Go north')];
  const warns = (): Promise<boolean> => d.page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  const open = async (name: string): Promise<void> => {
    await press(d.maps, 'Handouts');
    await press(d.maps, `Open ${name}`);
  };
  await openHandouts(d);
  await press(d.maps, 'Open Old letter');
  assert.equal(await warns(), false);
  await field(d.maps, 'Name').fill('Letter');
  await field(d.maps, 'Text').fill('Dear nobody');
  await open('Map text');
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Go north');
  assert.equal(await warns(), true);
  await field(d.maps, 'Text').fill('Go south');
  await open('Old letter');
  assert.deepEqual([await field(d.maps, 'Name').inputValue(), await field(d.maps, 'Text').inputValue()], ['Letter', 'Dear nobody']);
  await press(d.maps, 'Save');
  await seen(d, 'Saved.');
  assert.equal(await warns(), true, 'the other one is not saved yet');

  // Changed elsewhere meanwhile: it asks when it is opened again.
  d.fake.handouts = d.fake.handouts.map((x) => (x.id === 'b' ? { ...x, text: { body: 'Go east', version: 'other' } } : x));
  d.fake.changed();
  await open('Map text');
  await seen(d, 'This handout was changed on another device.');
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Go south');
  await press(d.maps, 'Keep mine');
  await until(() => d.fake.handouts[1]?.text?.body === 'Go south', 'mine to be saved');
  await until(async () => !await warns(), 'the warning to go');

  // Deleted elsewhere: nothing can be done about its text any more, so it does not warn for ever.
  await field(d.maps, 'Text').fill('Go west');
  await open('Letter');
  assert.equal(await warns(), true);
  d.fake.handouts = d.fake.handouts.filter((x) => x.id !== 'b');
  d.fake.changed();
  await until(async () => !await warns(), 'the warning to go');
  assert.deepEqual(d.problems, []);
});

test('a save whose answer comes after another handout was opened leaves nothing unsaved', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all'), textHandout('b', 'Map text', 'Go north')];
  await openHandouts(d);
  await press(d.maps, 'Open Old letter');
  await field(d.maps, 'Text').fill('Dear nobody');
  // Both presses in one step of the page, so before any answer.
  await d.maps.evaluate((host) => {
    const press = (name: string): void => [...host.querySelectorAll('button')]
      .find((b) => b.getClientRects().length > 0 && (b.getAttribute('aria-label') ?? b.textContent) === name)?.click();
    for (const name of ['Save', 'Handouts', 'Open Map text']) press(name);
  });
  await until(() => d.fake.handouts[0]?.text?.body === 'Dear nobody', 'the save');
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Go north');
  await until(() => d.page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), 'no warning');
  await press(d.maps, 'Handouts');
  await press(d.maps, 'Open Old letter');
  assert.equal(await field(d.maps, 'Text').inputValue(), 'Dear nobody');
  assert.equal(await d.maps.getByText('This handout was changed on another device.').isVisible(), false);
});

test('a handout list that never comes is given up, and can be tried again', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.listAnswer = () => new Promise(() => undefined);
  await openHandouts(d);
  await seen(d, 'Loading handouts…');
  await d.maps.getByText('The handouts did not load.').filter({ visible: true }).waitFor({ timeout: 15_000 });
  d.fake.listAnswer = null;
  await press(d.maps, 'Try again');
  await seen(d, 'No handouts yet. Add a picture or a text to show at the table.');
});

test('the choice is remembered; fit, the load test and a missing picture stop showing', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.handouts = [textHandout('a', 'Old letter', 'Dear all'), {
    id: 'b', name: 'Lost', turn: 0, text: null,
    picture: { thumbUrl: '/none', pictureUrl: '/none', widthPx: 10, heightPx: 10, missing: true },
  }];
  await openHandouts(d);
  await seen(d, 'Picture missing. Delete this and add it again.');
  assert.equal(await d.maps.getByRole('button', { name: 'Show at table: Lost' }).isDisabled(), true);
  const patch = d.fake.patch;
  d.fake.patch = (view) => {
    patch?.(view);
    view.activity = { kind: 'test', phase: 'running', withVideo: false, endsInMs: 60_000, fps: null };
  };
  d.fake.push();
  // The test brings Setup to the front.
  await d.page.locator('#test-run').waitFor();
  await tab(d.page, 'Maps');
  await seen(d, 'Not available during the load test.');
  assert.equal(await d.maps.getByRole('button', { name: 'Show at table: Old letter' }).isDisabled(), true);
  await d.page.reload();
  await tab(d.page, 'Maps');
  await d.maps.getByRole('heading', { name: 'Handouts' }).waitFor();
});

test('showing a map behind a handout says that the handout still covers it', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await tab(d.page, 'Maps');
  await press(d.maps, 'Add map');
  await press(d.maps, 'Add Cave');
  d.fake.up = { id: 'a', name: 'Old letter', state: 'shown' };
  d.fake.push();
  await press(d.maps, 'Show at table: Cave');
  await press(d.dialog, 'Show');
  await d.maps.getByText('The handout still covers it.', { exact: false }).waitFor();
});

/** The pages with a text measure that finds anything over 100 characters too long. */
async function smallRoom(t: TestContext): Promise<(page: Page) => Promise<void>> {
  const root = await tempDir(t, 'fit');
  await cp(fileURLToPath(new URL('../../src', import.meta.url)), join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'web', 'common', 'fit-text.ts'),
    'export function fitText(_host: HTMLElement, text: string): number { return text.length > 100 ? 8 : 60; }\n');
  const mine = await buildWeb(root);
  return async (page) => {
    await page.route('**/web/dm.js', async (route) => {
      const served = await (await route.fetch()).text();
      const theirs = /[0-9a-f]{16}/.exec(served)?.[0] ?? mine;
      const body = (await readFile(join(root, 'dist', 'web', 'dm.js'), 'utf8')).replaceAll(mine, theirs);
      await route.fulfill({ contentType: 'text/javascript', body });
    });
  };
}

test('a text that is too long to read cannot be added or saved, on a narrow phone', async (t) => {
  const d = await openDmWithFake(t, NARROW, await smallRoom(t));
  await openHandouts(d);
  await press(d.maps, 'Add handout');
  await d.maps.getByRole('radio', { name: 'Text' }).check();
  await field(d.maps, 'Name').fill('Long');
  await field(d.maps, 'Text').fill('word '.repeat(40));
  await seen(d, LONG);
  assert.equal(await d.maps.getByRole('button', { name: 'Add', exact: true }).isDisabled(), true);
  await field(d.maps, 'Text').fill('Short');
  assert.equal(await d.maps.getByText(LONG).isVisible(), false);
  await press(d.maps, 'Add');
  await seen(d, 'Added. Players have not seen it.');
  await field(d.maps, 'Text').fill('word '.repeat(40));
  await seen(d, LONG);
  assert.equal(await d.maps.getByRole('button', { name: 'Save' }).isDisabled(), true);
  await d.page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
  await checkLayout(d.page, d.maps);
});

test('the preview and "Too long" go by how the words lie at the table', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  let bothSides = true;
  const { patch } = d.fake;
  d.fake.patch = (view) => {
    view.textBothSides = bothSides;
    patch?.(view);
  };
  const turnTo = (next: boolean): void => {
    bothSides = next;
    d.fake.push();
  };
  // Twenty lines: too many for half the screen, but not for all of it.
  const body = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n');
  await openHandouts(d);
  await press(d.maps, 'Add handout');
  await d.maps.getByRole('radio', { name: 'Text' }).check();
  await field(d.maps, 'Name').fill('List');
  await field(d.maps, 'Text').fill(body);
  await seen(d, LONG);
  turnTo(false);
  await d.maps.getByText(LONG).waitFor({ state: 'hidden' });
  await press(d.maps, 'Add');
  await seen(d, 'Added. Players have not seen it.');

  const words = d.maps.locator('.ho-words');
  await until(async () => (await words.count()) === 1, 'the words once');
  assert.equal(await d.maps.locator('.ho-turned').count(), 0);
  assert.deepEqual(await words.allTextContents(), [body]);
  const heightOnce = (await words.boundingBox())!.height;
  await checkLayout(d.page, d.maps);
  // Live, with the page open: twice, and now it cannot be saved.
  turnTo(true);
  await until(async () => (await words.count()) === 2, 'the words twice');
  assert.equal(await d.maps.locator('.ho-turned').count(), 1);
  assert.ok((await words.first().boundingBox())!.height < heightOnce * 0.6);
  await seen(d, LONG);
  assert.equal(await d.maps.getByRole('button', { name: 'Save' }).isDisabled(), true);
  turnTo(false);
  await d.maps.getByText(LONG).waitFor({ state: 'hidden' });
  assert.deepEqual(d.problems, []);
});
