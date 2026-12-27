/** Notes in the DM page, against a stand-in for their routes: nothing typed is lost. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import {
  checkLayout, field, focused, LAPTOP, NARROW, openDmWithFake, PHONE, press, tab,
} from './dm-info-fake.ts';
import type { Dm } from './dm-info-fake.ts';
import { until } from './real-helpers.ts';

const SIZES = [['laptop', LAPTOP], ['phone', PHONE]] as const;
const NAME = 'Sample map';

async function openMapNote(d: Dm): Promise<void> {
  await tab(d.page, 'Maps');
  const more = d.maps.getByRole('button', { name: `More: ${NAME}` });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await press(d.maps, `Note: ${NAME}`);
}
const box = (d: Dm) => d.sheet.getByRole('textbox', { name: `Note: ${NAME}` });
const place = (d: Dm): string => `map/${d.view().open.id}`;
const state = (d: Dm, text: string): Promise<void> => d.sheet.locator('.nt-state').getByText(text, { exact: true }).waitFor();
/** Whether the browser would warn before the page is closed. */
const warns = (page: Page): Promise<boolean> => page.evaluate(() => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
});

for (const [size, options] of SIZES) {
  test(`${size}: a map's note saves by itself and on Close, as text`, async (t) => {
    const d = await openDmWithFake(t, options);
    await openMapNote(d);
    assert.equal(await focused(d.sheet.getByRole('heading', { name: `Note: ${NAME}` })), true);
    await d.sheet.getByText('Only you see this.').waitFor();
    await box(d).pressSequentially('<img src=x> & "traps"', { delay: 5 });
    assert.equal(d.fake.posts.length, 0, 'nothing is sent while typing goes on');
    await state(d, 'Saved.');
    assert.deepEqual(d.fake.posts.map((p) => [p.text, p.base]), [['<img src=x> & "traps"', null]]);
    assert.equal(await warns(d.page), false);
    await checkLayout(d.page, d.sheet);

    await box(d).press('End');
    await d.page.keyboard.type('!');
    assert.equal(await warns(d.page), true);
    await press(d.sheet, 'Close');
    await until(() => d.fake.posts.length === 2, 'the save on Close', 900);
    await d.maps.getByText('has a note').waitFor({ state: 'attached' });
    assert.equal(await focused(d.maps.getByRole('button', { name: `Note: ${NAME}` })), true);
    await openMapNote(d);
    assert.equal(await box(d).inputValue(), '<img src=x> & "traps"!');
    assert.deepEqual(d.problems, []);
  });
}

test('saves go one at a time, each from the version before', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await openMapNote(d);
  d.fake.noteFault = 'hold';
  await box(d).fill('one');
  await until(() => d.fake.posts.length === 1, 'the first save');
  await box(d).fill('one two');
  await d.page.waitForTimeout(1500);
  assert.equal(d.fake.posts.length, 1);
  d.fake.release();
  await until(() => d.fake.posts.length === 2, 'the second save');
  await state(d, 'Saved.');
  assert.equal(d.fake.most, 1);
  assert.notEqual(d.fake.posts[1]?.base, null);
  assert.equal(d.fake.notes.get(place(d))?.text, 'one two');
});

test('a save that is on its way when the page is left is sent once more, so that it outlives the page', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await openMapNote(d);
  d.fake.noteFault = 'hold';
  await box(d).fill('Last words');
  await until(() => d.fake.posts.length === 1, 'the save');
  await d.page.evaluate(() => {
    for (let i = 0; i < 2; i += 1) window.dispatchEvent(new Event('pagehide'));
  });
  await until(() => d.fake.posts.length === 2, 'the copy');
  assert.deepEqual(d.fake.posts[1], d.fake.posts[0]);
  d.fake.release();
  await state(d, 'Saved.');
  assert.equal(d.fake.posts.length, 2);
  assert.equal(await d.sheet.getByText('This note was changed on another device.').isVisible(), false);
});

test('offline, the text stays, the page warns, and it is sent when the connection returns', async (t) => {
  const d = await openDmWithFake(t, PHONE);
  await openMapNote(d);
  d.fake.down();
  await box(d).fill('Said while away');
  await state(d, 'Not saved yet. Trying again.');
  assert.equal(await warns(d.page), true);
  await press(d.sheet, 'Close');
  await d.page.locator('#panels-note').getByText('Not saved yet. Trying again.', { exact: false }).waitFor();
  assert.equal(await warns(d.page), true);
  await openMapNote(d);
  assert.equal(await box(d).inputValue(), 'Said while away');
  await press(d.sheet, 'Close');
  d.fake.up_();
  await until(() => d.fake.notes.get(place(d))?.text === 'Said while away', 'the note to arrive', 20_000);
  await until(async () => !await warns(d.page), 'the warning to go');
});

test('an answer that was lost is not taken for another device', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await openMapNote(d);
  d.fake.noteFault = 'lost';
  await box(d).fill('first');
  await state(d, 'Not saved yet. Trying again.');
  await box(d).fill('first and more');
  await state(d, 'Saved.');
  assert.equal(await d.sheet.getByText('This note was changed on another device.').isVisible(), false);
  assert.equal(d.fake.notes.get(place(d))?.text, 'first and more');
});

test('a change on another device: an untouched note follows, and both changed asks', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await openMapNote(d);
  d.fake.write(place(d), 'From the tablet');
  await until(async () => await box(d).inputValue() === 'From the tablet', 'the new text');

  for (const answer of ['Use that one', 'Keep mine'] as const) {
    const theirs = `Theirs, before ${answer}`;
    await box(d).fill(`Mine, before ${answer}`);
    d.fake.write(place(d), theirs);
    await d.sheet.getByText('This note was changed on another device.').first().waitFor();
    assert.equal(await box(d).inputValue(), `Mine, before ${answer}`);
    assert.equal(d.fake.notes.get(place(d))?.text, theirs, 'nothing is written over it');
    assert.equal(await warns(d.page), true);
    await checkLayout(d.page, d.sheet);
    await press(d.sheet, answer);
    const wanted = answer === 'Keep mine' ? `Mine, before ${answer}` : theirs;
    await until(() => d.fake.notes.get(place(d))?.text === wanted, 'the chosen text');
    assert.equal(await box(d).inputValue(), wanted);
    assert.equal(await focused(box(d)), true);
  }
});

test('closing during a conflict says so, and the choice is still there', async (t) => {
  const d = await openDmWithFake(t, PHONE);
  await openMapNote(d);
  d.fake.write(place(d), 'Theirs');
  await until(async () => await box(d).inputValue() === 'Theirs', 'their text');
  d.fake.noteFault = 'hold';
  await box(d).fill('Mine');
  await until(() => d.fake.posts.length === 1, 'the save');
  await press(d.sheet, 'Close');
  d.fake.write(place(d), 'Theirs again');
  d.fake.release();
  await d.page.locator('#panels-note').getByText('Open the note to choose.', { exact: false }).waitFor();
  await openMapNote(d);
  assert.equal(await box(d).inputValue(), 'Mine');
  await d.sheet.getByRole('button', { name: 'Keep mine' }).waitFor();
});

for (const closed of [false, true]) {
  test(`a token deleted while its note is being typed keeps the text${closed ? ', after Close too' : ''}`, async (t) => {
    const d = await openDmWithFake(t, LAPTOP);
    await tab(d.page, 'Tokens');
    const tokens = d.page.locator('#tokens');
    await press(tokens, 'Add token');
    await tokens.getByRole('radio', { name: 'Monster', exact: true }).check();
    await field(tokens, 'Private name').fill('Rat');
    await press(tokens, 'Add');
    await until(() => d.view().open.tokens.length === 1, 'the rat');
    await press(tokens, /^Rat/);
    await press(tokens, 'Note No note');
    const note = d.sheet.getByRole('textbox', { name: 'Note: Rat' });
    const rat = `token/${d.view().open.tokens[0]?.id}`;
    await note.fill('Bites');
    d.fake.gone.add(rat);
    if (closed) await press(d.sheet, 'Close');
    else d.fake.push();
    await d.sheet.getByText('This token was deleted. Its note is deleted too.', { exact: false }).waitFor();
    assert.equal(await note.inputValue(), 'Bites');
    assert.equal(await note.getAttribute('readonly'), '');
    await press(d.sheet, 'Close');
    assert.equal(await warns(d.page), false);
  });
}

test('a note that does not load is not written over', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  d.fake.write(place(d), 'Kept');
  d.fake.noteFault = 'offline';
  await openMapNote(d);
  await state(d, 'The note did not load. Trying again.');
  assert.equal(await box(d).getAttribute('readonly'), '');
  d.fake.noteFault = null;
  await until(async () => await box(d).inputValue() === 'Kept', 'the text');
  assert.equal(d.fake.posts.length, 0);
});

test('a full note says so, and the screen fits a narrow phone with large text', async (t) => {
  const d = await openDmWithFake(t, NARROW);
  await openMapNote(d);
  await box(d).fill(`${'a'.repeat(4999)}\u{1f409}b`);
  await d.sheet.getByText('This note is full. 5,000 characters is the most.').waitFor();
  assert.equal([...await box(d).inputValue()].length, 5000);
  await checkLayout(d.page, d.sheet);
  await d.page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
  await box(d).scrollIntoViewIfNeeded();
  await checkLayout(d.page, d.sheet);
});

test('a keyboard that composes: what is cut at the end leaves the draft too, and a text too long is not sent again', async (t) => {
  const d = await openDmWithFake(t, PHONE);
  await openMapNote(d);
  const full = 'This note is full. 5,000 characters is the most.';
  // As such a keyboard does it: no input event comes after the end.
  await box(d).evaluate((e: HTMLTextAreaElement) => {
    e.focus();
    e.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    e.value = 'a'.repeat(5003);
    e.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
  });
  await d.sheet.getByText(full).filter({ visible: true }).first().waitFor();
  await d.page.waitForTimeout(4500);
  assert.deepEqual(d.fake.posts.map((p) => p.text.length), [5003], 'sent once');
  assert.equal(await d.sheet.getByText('Not saved yet. Trying again.').isVisible(), false);
  assert.equal(await warns(d.page), true);
  await box(d).evaluate((e) => e.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await state(d, 'Saved.');
  assert.equal((await box(d).inputValue()).length, 5000);
  assert.deepEqual(d.fake.posts.map((p) => p.text.length), [5003, 5000]);
  assert.equal(await d.sheet.getByText(full).filter({ visible: true }).count(), 1);
});

test('a map with a note says that it is deleted too, and that the fight on it ends', async (t) => {
  const d = await openDmWithFake(t, LAPTOP);
  await tab(d.page, 'Maps');
  await press(d.maps, 'Add map');
  await press(d.maps, 'Add Cave');
  await d.maps.getByRole('button', { name: 'More: Cave' }).waitFor();
  const cave = d.view().maps.find((m) => m.name === 'Cave')?.id ?? assert.fail('No cave');
  const patch = d.fake.patch;
  d.fake.patch = (view) => {
    patch?.(view);
    view.fight = { id: 'fight', mapId: cave, round: 1, turnId: null, entries: [], shownId: null };
  };
  d.fake.write(`map/${cave}`, 'Wet');
  await press(d.maps, 'More: Cave');
  await press(d.maps, 'Delete: Cave');
  await d.dialog.getByText('Delete "Cave"? Its monsters and hidden areas are deleted too. The fight on it ends. '
    + 'Its note is deleted too. This cannot be undone.').waitFor();
});

test('a save that is answered while the page is hidden is followed at once by what was typed since', async (t) => {
  const d = await openDmWithFake(t, PHONE);
  await openMapNote(d);
  d.fake.noteFault = 'hold';
  await box(d).fill('one');
  await until(() => d.fake.posts.length === 1, 'the first save');
  await box(d).fill('one two');
  await d.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(() => d.fake.posts.length === 2, 'the copy of the one on its way');
  d.fake.release();
  // Well within the pause of 1 s after typing, which a killed page would not see the end of.
  await until(() => d.fake.posts.some((p) => p.text === 'one two'), 'the newer text', 600);
  await until(() => d.fake.notes.get(place(d))?.text === 'one two', 'the newer text to be kept');
});
