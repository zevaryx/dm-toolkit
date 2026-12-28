/** The sound of the table page and its YouTube player, against a stand-in server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import type { ScreenCorner } from '../../src/shared/protocol.ts';
import { sampleSquare, sleep, until } from './real-helpers.ts';
import {
  cause, fakePlayer, loudness, openSoundTable, outItem, outVideo, playerFrame, startFakeServer, tone,
} from './sound-rig.ts';
import type { FakeServer } from './sound-rig.ts';

const player = (page: Page) => page.locator('#youtube iframe');
const video = (server: FakeServer) => server.status()?.video ?? null;
const videoIs = (server: FakeServer, state: string, why: string | null = null) =>
  until(() => video(server)?.state === state && video(server)?.why === why, `${state} ${why ?? ''}`);

test('music, a long loop and an effect are heard together, and each volume changes only its own', async (t) => {
  const server = await startFakeServer(t, { low: tone(400, 2), middle: tone(1000, 62), high: tone(2500, 2) });
  const { page, problems } = await openSoundTable(t, server);
  const sound = {
    music: outItem('low'), ambience: [outItem('middle', { durationMs: 62_000, atMs: 59_000 })],
    effects: [{ playId: 'e', url: '/sound/high', volume: 100, ageMs: 0 }],
  };
  server.show(sound);
  await until(async () => (await loudness(page, 2500)) > -50, 'the effect', 2000);
  for (const hertz of [400, 1000]) await until(async () => (await loudness(page, hertz)) > -50, `${hertz} Hz`);
  await until(() => server.status()?.items.every((i) => i.state === 'playing') === true, 'the status');
  assert.deepEqual(server.status()?.items.map((i) => i.playId), ['low', 'middle']);
  await until(async () => (await loudness(page, 2500)) < -80, 'the end of the effect', 4000);

  // The long loop started 3 s before its end, so it has begun again meanwhile.
  await sleep(2000);
  const [low, middle] = [await loudness(page, 400), await loudness(page, 1000)];
  assert.ok(middle > -50, `${middle} dB after the loop`);
  server.show({ ...sound, volumes: { music: 50, ambience: 100, effect: 100 } });
  await sleep(500);
  const change = (await loudness(page, 400)) - low;
  assert.ok(Math.abs(change + 12) < 1.5, `${change} dB`); // half is a quarter of the level
  assert.ok(Math.abs((await loudness(page, 1000)) - middle) < 1.5);

  server.show({ music: sound.music });
  await until(async () => (await loudness(page, 1000)) < -80, 'the end of the ambience', 3000);
  assert.ok((await loudness(page, 400)) > -50);
  assert.deepEqual(problems, []);
});

test('after a reload the table is the same device and goes on with what plays', async (t) => {
  const server = await startFakeServer(t, { low: tone(400, 2) });
  const { page } = await openSoundTable(t, server);
  server.show({ music: outItem('low'), effects: [{ playId: 'e', url: '/sound/low', volume: 100, ageMs: 2500 }] });
  await until(async () => (await loudness(page, 400)) > -50, 'the music');
  server.commands.length = 0;
  await page.reload();
  await until(() => server.status()?.items[0]?.state === 'playing', 'the music again');
  assert.equal(server.clients.length, 2);
  assert.equal(server.clients[0], server.clients[1]);
});

test('a short loss leaves the sound alone, and the status is reported again', async (t) => {
  const server = await startFakeServer(t, { low: tone(400, 2) });
  const { page } = await openSoundTable(t, server);
  server.show({ music: outItem('low') });
  await until(() => server.status()?.items[0]?.state === 'playing', 'the music');
  await sleep(3000);
  server.down();
  server.commands.length = 0;
  await page.locator('#lost').waitFor();
  assert.ok((await loudness(page, 400)) > -50);
  server.up();
  await until(() => server.status()?.items[0]?.state === 'playing', 'the status');
  assert.ok((await loudness(page, 400)) > -50);
});

test('the video starts silent, rises, follows its volume, and goes after a fade', async (t) => {
  const server = await startFakeServer(t);
  const { page, problems } = await openSoundTable(t, server);
  assert.ok(await page.locator('#youtube').isHidden());
  const volumes = { music: 50, ambience: 100, effect: 100 };
  server.show({ volumes, video: outVideo('v', { atMs: 12_700, volume: 80 }) });
  const frame = await playerFrame(page);
  assert.deepEqual((await fakePlayer(frame)).calls[0], ['new', 'M7lc1UVf-VE', 12]);
  await videoIs(server, 'playing');
  assert.ok((await fakePlayer(frame)).volume < 20);
  await until(async () => (await fakePlayer(frame)).volume === 40, 'the volume', 4000);
  assert.ok((await fakePlayer(frame)).calls.some(([name]) => name === 'unmute'));
  server.show({ volumes: { ...volumes, music: 100 }, video: outVideo('v', { volume: 80 }) });
  await until(async () => (await fakePlayer(frame)).volume === 80, 'the new volume', 1000);

  const box = await player(page).boundingBox();
  assert.deepEqual(box, { x: 1920 - 16 - 356, y: 1080 - 16 - 200, width: 356, height: 200 });
  server.show({});
  await sleep(500);
  assert.ok(await player(page).isVisible(), 'still fading');
  assert.equal(await page.locator('body').getAttribute('data-video'), 'bottom-right');
  await player(page).waitFor({ state: 'detached' });
  assert.ok(await page.locator('#youtube').isHidden());
  assert.equal(await page.locator('body').getAttribute('data-video'), null);
  assert.equal(video(server), null);
  assert.deepEqual(problems, []);
});

test('moving the video keeps its player, and nothing covers it in any corner, also while reconnecting', async (t) => {
  const server = await startFakeServer(t);
  const { page } = await openSoundTable(t, server);
  server.show({ video: outVideo('v') });
  const frame = await playerFrame(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left'] satisfies ScreenCorner[]) {
    server.up();
    server.show({ video: outVideo('v', { corner }) });
    await page.locator('#lost').waitFor({ state: 'hidden' });
    await page.locator(`body[data-video="${corner}"]`).waitFor();
    server.down();
    await page.locator('#lost').waitFor();
    const box = await player(page).boundingBox();
    assert.ok(box);
    assert.equal(box.x, corner.endsWith('left') ? 16 : 1280 - 16 - 356);
    assert.equal(box.y, corner.startsWith('top') ? 16 : 720 - 16 - 200);
    for (const id of ['#lost-top', '#lost-bottom']) {
      const text = await page.locator(id).boundingBox();
      assert.ok(text);
      const isClear = text.x >= box.x + box.width || text.x + text.width <= box.x
        || text.y >= box.y + box.height || text.y + text.height <= box.y;
      assert.ok(isClear, `${id} with the video ${corner}`);
    }
    const isOnTop = await player(page).evaluate((f) => {
      const r = f.getBoundingClientRect();
      return [0.01, 0.5, 0.99].every((x) => [0.01, 0.5, 0.99].every((y) =>
        document.elementFromPoint(r.x + r.width * x, r.y + r.height * y) === f));
    });
    assert.ok(isOnTop, corner);
  }
  assert.equal((await fakePlayer(frame)).calls.filter(([name]) => name === 'new').length, 1);
  assert.equal(await playerFrame(page), frame);
});

test('every state of the player is reported, and a loop starts again', async (t) => {
  const server = await startFakeServer(t);
  const { page } = await openSoundTable(t, server, 'waits');
  server.show({ video: outVideo('v') });
  let frame = await playerFrame(page);
  await videoIs(server, 'starting');
  await cause(frame, 'onAutoplayBlocked');
  await videoIs(server, 'blocked');
  await cause(frame, 'onStateChange', 3);
  await cause(frame, 'onStateChange', 1, 5);
  await videoIs(server, 'playing');
  assert.ok((video(server)?.atMs ?? 0) >= 5000);
  await cause(frame, 'onStateChange', 2, 30.5);
  await videoIs(server, 'paused');
  assert.equal(video(server)?.atMs, 30_500);

  // Continue: a new play of the same video goes on in the same player.
  server.show({ video: outVideo('v2', { atMs: 30_500 }) });
  await until(() => video(server)?.playId === 'v2', 'the new play');
  await until(async () => (await fakePlayer(frame)).calls.at(-1)?.[0] === 'play', 'play');
  assert.ok(!(await fakePlayer(frame)).calls.some(([name]) => name === 'load'));
  await cause(frame, 'onStateChange', 1, 30.5);
  await videoIs(server, 'playing');

  await cause(frame, 'onStateChange', 0, 60);
  assert.deepEqual((await fakePlayer(frame)).calls.slice(-2), [['seek', 0], ['play']]);
  await sleep(200);
  assert.equal(video(server)?.ended, false);

  // The loop is turned off without a new start.
  server.show({ video: outVideo('v2', { loop: false }) });
  await cause(frame, 'onStateChange', 1, 1);
  await sleep(200);
  const before = (await fakePlayer(frame)).calls.length;
  await cause(frame, 'onStateChange', 0, 60);
  await until(() => video(server)?.ended === true, 'the end');
  assert.equal((await fakePlayer(frame)).calls.length, before);

  for (const [code, why] of [[2, 'gone'], [100, 'gone'], [101, 'no-embed'], [150, 'no-embed'], [5, 'player-error'], [153, 'player-error']] as const) {
    server.show({ video: outVideo(`e${code}`) });
    await until(async () => (await player(page).count()) === 1 && video(server)?.playId === `e${code}`, 'a new player');
    frame = await playerFrame(page);
    await cause(frame, 'onError', code);
    await videoIs(server, 'failed', why);
    await player(page).waitFor({ state: 'detached' });
  }
});

test('a new video waits for the old one to go, so two never run at once', async (t) => {
  const server = await startFakeServer(t);
  const { page } = await openSoundTable(t, server);
  await page.evaluate(() => {
    const seen = { most: 0 };
    Object.assign(window, { seen });
    new MutationObserver(() => {
      seen.most = Math.max(seen.most, document.querySelectorAll('iframe').length);
    }).observe(document.body, { subtree: true, childList: true });
  });
  server.show({ video: outVideo('one') });
  await videoIs(server, 'playing');
  server.show({ video: outVideo('two', { videoId: 'aqz-KE-bpKQ' }) });
  await until(() => video(server)?.playId === 'two' && video(server)?.state === 'playing', 'the second video');
  assert.equal((await fakePlayer(await playerFrame(page))).calls[0]?.[1], 'aqz-KE-bpKQ');
  assert.equal(await page.evaluate(() => (window as unknown as { seen: { most: number } }).seen.most), 1);
});

test('no internet, no player page and a player that does nothing are told apart', async (t) => {
  await t.test('no internet', async (t) => {
    const server = await startFakeServer(t);
    await openSoundTable(t, server, 'unreachable');
    server.show({ video: outVideo('v') });
    await videoIs(server, 'failed', 'no-internet');
  });
  await t.test('no player page', async (t) => {
    const server = await startFakeServer(t);
    const { page } = await openSoundTable(t, server, 'plays', (p) => p.clock.install());
    await server.closePlayer();
    server.show({ video: outVideo('v') });
    await player(page).waitFor();
    await sleep(500);
    assert.equal(video(server)?.state, 'starting');
    await page.clock.fastForward(10_000);
    await videoIs(server, 'failed', 'no-player');
    assert.equal(await player(page).count(), 0);
  });
  await t.test('not started, then stuck, and well again', async (t) => {
    const server = await startFakeServer(t);
    const { page } = await openSoundTable(t, server, 'waits', (p) => p.clock.install());
    server.show({ video: outVideo('v') });
    const frame = await playerFrame(page);
    await page.clock.fastForward(15_000);
    await videoIs(server, 'failed', 'not-started');
    await cause(frame, 'onStateChange', 1);
    await videoIs(server, 'playing');
    await cause(frame, 'onStateChange', 3);
    await sleep(300);
    assert.equal(video(server)?.state, 'playing');
    await page.clock.fastForward(10_000);
    await videoIs(server, 'failed', 'stuck');
    await cause(frame, 'onStateChange', 1);
    await videoIs(server, 'playing');
  });
});

test('a video goes silent a minute after the server was last heard, and rises again on return', async (t) => {
  const server = await startFakeServer(t);
  const { page } = await openSoundTable(t, server, 'plays', (p) => p.clock.install());
  server.show({ video: outVideo('v') });
  const frame = await playerFrame(page);
  const volume = async () => (await fakePlayer(frame)).volume;
  await until(async () => (await volume()) === 100, 'the volume');
  server.down();
  await page.locator('#lost').waitFor();
  await page.clock.fastForward(40_000);
  await sleep(500);
  assert.equal(await volume(), 100);
  await page.clock.fastForward(20_000);
  await until(async () => (await volume()) === 0, 'silence');
  server.up();
  await until(async () => (await volume()) === 100, 'the volume again');
  assert.equal((await fakePlayer(frame)).calls.filter(([name]) => name === 'new').length, 1);

  // Stopped while it was silent: it goes at once.
  server.down();
  await page.locator('#lost').waitFor();
  await page.clock.fastForward(60_000);
  await until(async () => (await volume()) === 0, 'silence');
  server.show({});
  server.up();
  await player(page).waitFor({ state: 'detached' });
});

test('messages from any other window or origin are ignored on both sides', async (t) => {
  const server = await startFakeServer(t);
  const { page } = await openSoundTable(t, server, 'waits');
  server.show({ video: outVideo('v') });
  const frame = await playerFrame(page);
  await videoIs(server, 'starting');

  // To the table page: from itself, and from another frame with the player's origin.
  await page.evaluate(() => window.postMessage({ t: 'error', code: 100 }, '*'));
  await page.evaluate((origin) => new Promise<void>((resolve) => {
    const other = document.createElement('iframe');
    other.id = 'other';
    other.onload = () => resolve();
    other.src = `${origin}/player`;
    document.body.append(other);
  }), new URL(frame.url()).origin);
  const other = page.frames().find((f) => f !== frame && new URL(f.url()).pathname === '/player');
  assert.ok(other);
  await other.evaluate(() => window.parent.postMessage({ t: 'error', code: 100 }, '*'));

  // To the player: from itself and from the other frame, which are not the page that frames it.
  const load = { t: 'load', videoId: 'aqz-KE-bpKQ', atSec: 0, loop: false };
  await frame.evaluate((m) => window.postMessage(m, '*'), load);
  await other.evaluate((m) => window.parent.frames[0]?.postMessage(m, '*'), load);
  await sleep(300);
  assert.equal(video(server)?.state, 'starting');
  const { calls } = await fakePlayer(frame);
  assert.ok(!calls.some(([name]) => name === 'load'), JSON.stringify(calls));
});

test('a token is not put down under the video, by mouse or by touch', async (t) => {
  const server = await startFakeServer(t);
  server.tokens = [{
    id: 'thora', kind: 'player', label: 'Thora', art: 'fighter', size: 'medium', conditions: [], col: 20, row: 15, movable: true, bloodied: false,
  }];
  const { page } = await openSoundTable(t, server);
  server.show({ video: outVideo('v') });
  await player(page).waitFor();
  const moves = () => server.commands.flatMap((c) => (c.name === 'token.move' ? [c.to] : []));
  const held = () => page.locator('.token.held').count();
  const from = sampleSquare(20, 15);

  // A touch keeps sending its events to where it began, also from above the video.
  await page.evaluate(({ x, y }) => {
    const send = (type: string, clientX: number, clientY: number): void => {
      document.body.dispatchEvent(new PointerEvent(type, { pointerId: 7, bubbles: true, clientX, clientY }));
    };
    send('pointerdown', x, y);
    send('pointermove', 1500, 850);
    send('pointermove', 1600, 900);
    send('pointerup', 1600, 900);
  }, from);
  await until(async () => (await held()) === 0, 'the token to go back');
  assert.deepEqual(moves(), []);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(1500, 850, { steps: 4 });
  await page.mouse.move(1600, 900, { steps: 4 });
  await page.mouse.up();
  await sleep(200);
  assert.equal(await held(), 1);
  assert.deepEqual(moves(), []);
  const to = sampleSquare(10, 10);
  await page.mouse.click(to.x, to.y);
  await until(() => moves().length > 0, 'the move');
  assert.deepEqual(moves(), [{ col: 10, row: 10 }]);
});

test('the load test plays its video in the same kind of frame, and reports a video that fails', async (t) => {
  const server = await startFakeServer(t);
  const { page, problems } = await openSoundTable(t, server);
  server.show({ video: outVideo('v') });
  await player(page).waitFor();
  await videoIs(server, 'playing');
  const testing = { kind: 'test', phase: 'starting', videoId: 'aqz-KE-bpKQ', endsInMs: 120_000 } as const;
  server.show({}, testing);
  await until(() => server.commands.some((c) => c.name === 'test.running'), 'test.running');
  const box = await page.locator('#test-video iframe').boundingBox();
  assert.deepEqual([box?.width, box?.height], [480, 270]);
  assert.equal((await fakePlayer(await playerFrame(page))).volume, 50);
  await until(() => server.commands.some((c) => c.name === 'test.sample'), 'a sample');
  server.show({});
  await until(async () => (await page.locator('iframe').count()) === 0, 'the player to go');

  await page.unroute('https://www.youtube.com/**');
  await page.route('https://www.youtube.com/**', (route) => route.abort());
  server.show({}, testing);
  await until(() => server.commands.some((c) => c.name === 'test.failed' && c.reason === 'video-not-loaded'), 'the failure');
  // The player may say it more than once.
  const frame = page.frames().find((f) => f.url().endsWith('/player')) ?? assert.fail('No player');
  await frame.evaluate(() => {
    for (let i = 0; i < 3; i += 1) window.parent.postMessage({ t: 'error', code: 5 }, '*');
  });
  await page.waitForTimeout(300);
  assert.equal(server.commands.filter((c) => c.name === 'test.failed').length, 1);
  assert.deepEqual(problems, []);
});
