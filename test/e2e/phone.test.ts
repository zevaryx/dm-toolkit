/** The player's page before the map: joining, picking a character, waiting, and every answer. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import type { GuestView } from '../../src/shared/protocol.ts';
import { drawn, KEY, NARROW, openPhone, PARTY, startPhoneRig } from './phone-rig.ts';
import type { Phone, PhoneRig } from './phone-rig.ts';
import { sleep, until } from './real-helpers.ts';

const PICK = 'Who are you playing?';

async function joined(t: TestContext, options?: Parameters<typeof openPhone>[2]): Promise<{ rig: PhoneRig; phone: Phone; page: Page }> {
  const rig = await startPhoneRig(t);
  const phone = await openPhone(t, `${rig.url}#${KEY}`, options);
  await phone.sees(PICK);
  return { rig, phone, page: phone.page };
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('the script and the styles are for Safari 16.0', async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../../src/web/phone/main.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', charset: 'utf8',
  });
  const script = outputFiles[0]?.text ?? '';
  assert.ok(script.length > 10_000);
  for (const no of ['(?<=', '(?<!', 'randomUUID', 'wakeLock', 'navigator.clipboard', 'vibrate', 'serviceWorker', 'innerHTML']) {
    assert.ok(!script.includes(no), no);
  }
});

test('the first join: the key goes, a name is one tap, and an approval opens the map', async (t) => {
  const { rig, phone, page } = await joined(t);
  assert.deepEqual(rig.keys, [KEY]);
  assert.equal(new URL(page.url()).hash, '', 'the key is out of the address');
  assert.equal(await phone.focus(), 'title');
  await phone.sees('Not in the list? Ask the DM to add your character. It will appear here.');
  await phone.sees('On another phone');
  const names = await page.locator('#characters button').evaluateAll((all) => all.map((b) => [b.getAttribute('aria-label'), b.getBoundingClientRect().height >= 64]));
  assert.deepEqual(names, [['Play Kira', true], ['Play Tom, on another phone', true], ['Play Ash', true]]);

  await phone.press('Play Kira');
  await phone.sees('Waiting for the DM.');
  await phone.sees('You asked to play Kira. You are Phone 47.');
  assert.equal(await phone.focus(), 'title');
  await phone.waitSaid('You asked to play Kira. You are Phone 47.');
  await phone.press('Pick someone else');
  await phone.sees(PICK);
  await phone.press('Play Ash');
  await phone.sees('You asked to play Ash. You are Phone 47.');
  assert.deepEqual(rig.commands, [
    { name: 'player.ask', characterId: 'c-kira' }, { name: 'player.cancel' }, { name: 'player.ask', characterId: 'c-ash' },
  ]);

  rig.toGame();
  await drawn(page);
  await phone.bar('You are playing Kira.');
  await phone.waitSaid('You are playing Kira.');
  assert.equal(await phone.focus(), 'my-name');
  await phone.bar('Tap Move, then a square.');
  assert.deepEqual(phone.problems, []);
});

test('an approved phone needs no key and never sees the list', async (t) => {
  const rig = await startPhoneRig(t);
  rig.toGame();
  const phone = await openPhone(t, rig.url);
  await drawn(phone.page);
  assert.deepEqual(rig.keys, []);
  assert.equal(await phone.page.locator('#bar-text').textContent(), 'Tap Move, then a square.');
});

test('opened without a code, with an old one, and after a restart', async (t) => {
  const rig = await startPhoneRig(t);
  rig.refuse = 4401;
  const phone = await openPhone(t, rig.url);
  await phone.sees('Scan the code to join.');
  await phone.sees('Ask the DM to show it.');
  assert.equal(await phone.page.getByRole('button').filter({ visible: true }).count(), 0);
  const { connections } = rig;

  // The same tab is given the address from a code of last week.
  await phone.page.evaluate(() => (location.hash = '#OLDKEY22'));
  await phone.sees('This code is old or not right.');
  await phone.sees('Scan the code again.');
  assert.equal(rig.connections, connections, 'no connection without a good key');

  rig.refuse = null;
  await phone.page.evaluate((key) => (location.hash = `#${key}`), KEY);
  await phone.sees(PICK);
  rig.refuse = 4401;
  rig.close(4401);
  await phone.sees('The app was restarted.');
  await phone.sees('Scan the new code.');
});

test('blocked cookies: the key is sent again', async (t) => {
  const rig = await startPhoneRig(t);
  rig.refuse = 4401;
  const phone = await openPhone(t, `${rig.url}#${KEY}`);
  await phone.sees('This browser blocks cookies, so it cannot remember you.');
  await phone.sees('Allow cookies for this page, then try again.');
  rig.refuse = null;
  await phone.press('Try again');
  await phone.sees(PICK);
  assert.deepEqual(rig.keys, [KEY, KEY]);
});

test('too many pages: it tries again by itself, with the key and with the connection', async (t) => {
  const rig = await startPhoneRig(t);
  rig.playAnswer = { status: 503, body: { error: 'full' } };
  rig.refuse = 4429;
  const phone = await openPhone(t, `${rig.url}#${KEY}`);
  await phone.sees('Too many phones are connected.');
  await phone.sees('Ask the DM to close one.');
  rig.playAnswer = null;
  await until(() => rig.connections >= 2, 'the page to go on trying');
  await phone.sees('Too many phones are connected.');
  rig.refuse = null;
  await phone.sees(PICK);
});

test('too many wrong keys', async (t) => {
  const rig = await startPhoneRig(t);
  rig.playAnswer = { status: 429, body: { error: 'locked', retryAfterSec: 40 } };
  const phone = await openPhone(t, `${rig.url}#${KEY}`);
  await phone.sees('Too many tries.');
  rig.playAnswer = null;
  await phone.press('Try again');
  await phone.sees(PICK);
});

test('the app cannot be reached: a reason and a button after 5 s', async (t) => {
  const rig = await startPhoneRig(t);
  rig.playAnswer = 'none';
  const phone = await openPhone(t, `${rig.url}#${KEY}`);
  await phone.sees('Connecting…');
  await sleep(3500);
  await phone.sees('Connecting…');
  await phone.sees('Cannot reach the app.');
  await phone.sees('Check that your phone is on the same Wi-Fi as the DM.');
  rig.playAnswer = null;
  await phone.press('Try now');
  await phone.sees(PICK);
});

test('a second tab: only the newer one plays until the other is used', async (t) => {
  const { rig, phone } = await joined(t);
  const { connections } = rig;
  rig.close(4409);
  await phone.sees('The player page is open in another tab.');
  await sleep(1500);
  assert.equal(rig.connections, connections, 'it does not try by itself');
  await phone.press('Use this tab');
  await phone.sees(PICK);
});

test('refused: the seconds count down, and are read at the start and at the end only', async (t) => {
  const { rig, phone, page } = await joined(t);
  await phone.press('Play Kira');
  rig.toGuest({ asked: null, news: { id: 1, kind: 'refused', name: 'Kira' }, mayAskAt: rig.now() + 3000 });
  await phone.sees('The DM did not approve this.');
  await phone.sees('If that is a mistake, tell the DM. You can ask again in 3 seconds.');
  assert.equal(await button(page, 'Pick again').isDisabled(), true);
  await phone.sees('If that is a mistake, tell the DM. You can ask again in 1 second.');
  await phone.sees('If that is a mistake, tell the DM.');
  await phone.waitSaid('You can ask again now.');
  assert.equal((await phone.said()).match(/You can ask again in/g)?.length, 1);
  await phone.press('Pick again');
  await phone.sees(PICK);
  // The answer stays in the view until the next request, and does not come back.
  rig.toGuest({ characters: PARTY.slice(0, 2) });
  await until(async () => await page.locator('#characters li').count() === 2, 'the shorter list');
  await phone.sees(PICK);
});

test('removed, moved to another phone, and deleted: the map goes at once', async (t) => {
  const { rig, phone, page } = await joined(t);
  const cases: [NonNullable<GuestView['news']>['kind'], string, boolean][] = [
    ['removed', 'The DM removed this phone from Kira.', true],
    ['moved', 'Kira is now on another phone.', false],
    ['deleted', 'Your character was removed from the game.', false],
  ];
  for (const [i, [kind, words, waits]] of cases.entries()) {
    rig.toGame();
    await drawn(page);
    rig.toGuest({ asked: null, news: { id: 10 + i, kind, name: 'Kira' }, mayAskAt: waits ? rig.now() + 2000 : 0 });
    await phone.sees(words);
    assert.equal(await page.locator('#game').isVisible(), false);
    assert.equal(await page.locator('.token, #picture canvas').count(), 0, 'nothing of the map is left');
    if (kind === 'deleted') await phone.sees('Ask the DM.');
    assert.equal(await button(page, 'Pick again').isDisabled(), waits);
    await phone.press('Pick again');
    await phone.sees(PICK);
  }
});

test('given to someone else, or gone: a line above the list', async (t) => {
  const { rig, phone } = await joined(t);
  for (const [id, kind, words] of [
    [1, 'given', 'Kira was given to someone else.'], [2, 'gone', 'Kira cannot be picked now. Ask the DM.'],
  ] as const) {
    await phone.press('Play Kira');
    await phone.sees('Waiting for the DM.');
    rig.toGuest({ asked: null, news: { id, kind, name: 'Kira' } });
    await phone.sees(words);
    await phone.sees(PICK);
    await phone.waitSaid(words);
  }
});

test('refused requests, and the seconds of a private tab', async (t) => {
  const { rig, phone, page } = await joined(t);
  rig.failNext('player.ask', 'limit');
  await phone.press('Play Kira');
  await phone.sees('Too many phones are waiting.');
  await phone.sees('Try again in a minute.');
  await phone.press('Try again');
  await phone.sees('Waiting for the DM.');
  rig.failNext('player.cancel', 'busy');
  await phone.press('Pick someone else');
  await phone.sees('Not sent. Try again.');
  await phone.press('Pick someone else');
  await phone.sees(PICK);
  rig.failNext('player.ask', 'busy');
  await phone.press('Play Ash');
  await phone.sees('Not sent. Try again.');
  rig.failNext('player.ask', 'unknown-character');
  await phone.press('Play Ash');
  await phone.sees('Ash cannot be picked now. Ask the DM.');

  rig.toGuest({ asked: { name: 'Ash', phone: 47 } });
  rig.toGuest({ asked: null, mayAskAt: rig.now() + 2000 });
  await page.getByText(/^You can ask again in \d seconds?\.$/).waitFor();
  assert.equal(await button(page, 'Play Ash').isDisabled(), true);
  await until(() => button(page, 'Play Ash').isEnabled(), 'the list to be on again');
});

test('the list: loading, empty, and changing while it is open', async (t) => {
  const { rig, phone, page } = await joined(t);
  rig.toGuest({ characters: [] });
  await phone.sees('No characters yet.');
  await phone.sees('Ask the DM to add yours. It will appear here.');
  rig.toGuest({ characters: [PARTY[0]!, PARTY[2]!] });
  await phone.sees(PICK);

  // A row that comes above another one waits until the finger is up.
  const ash = await button(page, 'Play Ash').boundingBox();
  assert.ok(ash);
  const at = { x: ash.x + ash.width / 2, y: ash.y + ash.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  rig.toGuest({ characters: PARTY });
  await sleep(300);
  assert.equal(await page.locator('#characters li').count(), 2);
  rig.hold('player.ask');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(() => rig.commands.length > 0, 'the tap to count');
  assert.deepEqual(rig.commands, [{ name: 'player.ask', characterId: 'c-ash' }]);
  await until(async () => await page.locator('#characters li').count() === 3, 'the new row');
});

test('a view that is late says what it waits for', async (t) => {
  const rig = await startPhoneRig(t);
  const phone = await openPhone(t, rig.url, undefined, async (page) => {
    await page.routeWebSocket(/\/ws\?/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((data) => {
        if (!String(data).includes('"t":"view"')) return socket.send(data);
        setTimeout(() => socket.send(data), 1500);
      });
    });
  });
  await phone.sees('Loading characters…');
  await phone.sees(PICK);
});

test('offline with the list open: nothing can be pressed, and it comes back', async (t) => {
  const { rig, phone, page } = await joined(t);
  rig.down();
  await phone.sees('Reconnecting…');
  assert.equal(await button(page, 'Play Kira').isDisabled(), true);
  await phone.sees('Not connected. Check the Wi-Fi. If it still fails, scan the code again.');
  rig.up();
  await phone.press('Try now');
  await until(() => button(page, 'Play Kira').isEnabled(), 'the list');
  await phone.waitSaid('Connected.');
});

test('320 px wide with text at 200%: nothing is cut off, and targets are large', async (t) => {
  const { rig, phone, page } = await joined(t, NARROW);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  const check = async (): Promise<void> => {
    await sleep(100);
    const found = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth > innerWidth,
      small: [...document.querySelectorAll('button')].map((b) => ({ name: b.textContent, r: b.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.width < 44 || r.height < 44 || r.right > innerWidth)).map(({ name }) => name),
      font: getComputedStyle(document.body).fontSize,
    }));
    assert.deepEqual(found, { wide: false, small: [], font: '32px' });
  };
  await check();
  await phone.press('Play Kira');
  await phone.sees('Waiting for the DM.');
  await check();
  rig.toGuest({ asked: null, news: { id: 1, kind: 'removed', name: 'Bartholomew' }, mayAskAt: rig.now() + 30_000 });
  await phone.sees('The DM removed this phone from Bartholomew.');
  await check();
});
