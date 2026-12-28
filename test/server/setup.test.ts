import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { createSetup, isSetupCommand } from '../../src/server/setup.ts';
import type { Setup, SetupCommand, SetupState } from '../../src/server/setup.ts';
import { defaultCorners } from '../../src/shared/fit.ts';
import type { ErrorCode, Fit, FitDraft, HandoutState, Result, TableStatus } from '../../src/shared/protocol.ts';

const VIDEO = 'https://youtu.be/M7lc1UVf-VE';
const FULL_HD: TableStatus = { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: null };

const savedFit = (): Fit => ({
  screen: { w: 1920, h: 1080 },
  corners: [{ x: 100, y: 60 }, { x: 1840, y: 70 }, { x: 1830, y: 1020 }, { x: 80, y: 1000 }],
  widthIn: 44, heightIn: 24, savedAt: '2026-01-02T03:04:05.000Z',
});

interface Rig {
  setup: Setup; state: SetupState; saves: number; changes: number;
  files: Fit[]; diskFails: boolean; holdDisk: Promise<void> | null;
  dm(cmd: SetupCommand): Promise<Result>; table(cmd: SetupCommand): Promise<Result>;
  dmView(): ReturnType<Setup['dmPart']>; draft(): FitDraft;
}

function rig(fit: Fit | null = null): Rig {
  const state: SetupState = { fit, lastTest: null, textBothSides: true };
  const r: Rig = {
    state, saves: 0, changes: 0, files: [], diskFails: false, holdDisk: null,
    setup: createSetup({
      state,
      saveSoon: () => { r.saves += 1; },
      saveNow: async (next, commit) => {
        await r.holdDisk;
        if (r.diskFails) throw new Error('disk full');
        if (next.fit) r.files.push(next.fit);
        commit();
      },
    }),
    dm: async (cmd) => r.setup.run('d1', cmd),
    table: async (cmd) => r.setup.run('t1', cmd),
    dmView: () => r.setup.dmPart(),
    draft() {
      const { activity } = r.dmView();
      assert.ok(activity.kind === 'fit', 'fit is open');
      return activity.draft;
    },
  };
  r.setup.onChange(() => { r.changes += 1; });
  return r;
}

async function withTable(fit: Fit | null = null, status = FULL_HD): Promise<Rig> {
  const r = rig(fit);
  r.setup.tableJoined('t1');
  await r.table({ name: 'table.status', status });
  return r;
}
async function atStep3(fit: Fit | null = null): Promise<Rig> {
  const r = await withTable(fit);
  await ok(r.dm({ name: 'fit.open' }));
  await ok(r.dm({ name: 'fit.size', widthIn: 44, heightIn: 24 }));
  await ok(r.dm({ name: 'fit.step', step: 3 }));
  return r;
}
async function ok(result: Result | Promise<Result>): Promise<void> {
  assert.deepEqual(await result, { ok: true });
}
async function fails(result: Result | Promise<Result>, error: ErrorCode): Promise<void> {
  assert.deepEqual(await result, { ok: false, error });
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-06-01T12:00:00Z') });
});

test('the way the words face is changed at any time, once it is on disk', async () => {
  const r = rig();
  const both = (): boolean => r.dmView().textBothSides;
  assert.equal(both(), true);
  await ok(r.dm({ name: 'table.text', bothSides: false }));
  assert.deepEqual([both(), r.setup.textBothSides, r.changes], [false, false, 1], 'without a table');
  r.diskFails = true;
  await fails(r.dm({ name: 'table.text', bothSides: true }), 'save-failed');
  assert.deepEqual([both(), r.changes], [false, 1]);
  r.diskFails = false;
  await ok(r.dm({ name: 'table.text', bothSides: true }));
  assert.equal(both(), true);

  // With a fit open, and a fit saved: neither touches the other.
  const fitting = await atStep3();
  await ok(fitting.dm({ name: 'table.text', bothSides: false }));
  assert.equal(fitting.draft().step, 3);
  await ok(fitting.dm({ name: 'fit.save' }));
  assert.deepEqual([fitting.dmView().textBothSides, fitting.state.fit?.widthIn], [false, 44]);
});

// ---- Table fit

test('fit needs exactly one table that has described its screen', async () => {
  const r = rig();
  await fails(r.dm({ name: 'fit.open' }), 'no-table');
  r.setup.tableJoined('t1');
  await fails(r.dm({ name: 'fit.open' }), 'no-table');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  r.setup.tableJoined('t2');
  await fails(r.dm({ name: 'fit.open' }), 'two-tables');
  assert.equal(r.dmView().tableCount, 2);
  assert.equal(r.dmView().table, null);
  r.setup.tableLeft('t2');
  await ok(r.dm({ name: 'fit.open' }));
  assert.deepEqual(r.dmView().table, FULL_HD);
});

test('fit from the defaults to a saved fit', async () => {
  const r = await withTable();
  assert.equal(r.dmView().fitState, 'none');
  await fails(r.dm({ name: 'fit.size', widthIn: 44, heightIn: 24 }), 'wrong-step');
  await ok(r.dm({ name: 'fit.open' }));
  assert.equal(r.draft().step, 1);
  assert.deepEqual(r.draft().corners, defaultCorners({ w: 1920, h: 1080 }, 44, 24));

  await fails(r.dm({ name: 'fit.size', widthIn: 9.9, heightIn: 24 }), 'bad-size');
  await fails(r.dm({ name: 'fit.step', step: 2 }), 'wrong-step');
  await fails(r.table({ name: 'fit.nudge', corner: 0, dx: 1, dy: 0 }), 'wrong-step');
  await ok(r.dm({ name: 'fit.size', widthIn: 40, heightIn: 20 }));
  assert.equal(r.draft().step, 2);
  assert.deepEqual(r.draft().corners, defaultCorners({ w: 1920, h: 1080 }, 40, 20));

  await ok(r.table({ name: 'fit.select', corner: 2 }));
  assert.equal(r.draft().selected, 2);
  await ok(r.table({ name: 'fit.corner', corner: 0, to: { x: 150, y: 130.5 } }));
  await ok(r.dm({ name: 'fit.nudge', corner: 0, dx: 5, dy: -20 }));
  assert.deepEqual(r.draft().corners[0], { x: 155, y: 110.5 });
  assert.equal(r.draft().selected, 0);

  await fails(r.dm({ name: 'fit.save' }), 'wrong-step');
  await ok(r.dm({ name: 'fit.step', step: 3 }));
  await fails(r.table({ name: 'fit.nudge', corner: 0, dx: 1, dy: 0 }), 'wrong-step');
  await fails(r.dm({ name: 'fit.rescale', acrossIn: 7.9, downIn: 10 }), 'bad-size');
  await ok(r.dm({ name: 'fit.rescale', acrossIn: 9.8, downIn: 10 }));
  assert.equal(r.draft().widthIn, 39.2);
  assert.equal(r.state.fit, null, 'nothing is kept before Save');
  await ok(r.dm({ name: 'fit.save' }));

  assert.equal(r.dmView().activity.kind, 'play');
  assert.equal(r.dmView().fitState, 'done');
  const { fit } = r.setup;
  assert.equal(fit?.widthIn, 39.2);
  assert.equal(fit.savedAt, '2026-06-01T12:00:00.000Z');
  assert.deepEqual(r.files[0], fit);
});

test('corners cannot leave the screen or cross, and stay as they were', async () => {
  const r = await withTable();
  await ok(r.dm({ name: 'fit.open' }));
  await ok(r.dm({ name: 'fit.size', widthIn: 44, heightIn: 24 }));
  const before = r.draft();
  await fails(r.table({ name: 'fit.corner', corner: 0, to: { x: -1, y: 60 } }), 'out-of-reach');
  await fails(r.table({ name: 'fit.corner', corner: 0, to: { x: 1900, y: 1070 } }), 'corners-cross');
  await fails(r.table({ name: 'fit.corner', corner: 0, to: { x: 1840, y: 60 } }), 'corners-cross');
  assert.deepEqual(r.draft(), before);
});

test('a new size keeps corners that somebody moved; reset brings the defaults back', async () => {
  const r = await withTable(savedFit());
  await ok(r.dm({ name: 'fit.open' }));
  assert.deepEqual(r.draft().corners, savedFit().corners, 'starts from the saved fit');
  await ok(r.dm({ name: 'fit.size', widthIn: 40, heightIn: 20 }));
  assert.deepEqual(r.draft().corners, savedFit().corners);
  await ok(r.dm({ name: 'fit.reset' }));
  assert.deepEqual(r.draft().corners, defaultCorners({ w: 1920, h: 1080 }, 40, 20));
  await ok(r.dm({ name: 'fit.cancel' }));
  assert.deepEqual(r.state.fit, savedFit());
});

test('a second DM joins the open draft', async () => {
  const r = await atStep3();
  await ok(r.dm({ name: 'fit.open' }));
  assert.equal(r.draft().step, 3);
});

test('the draft stays when the table leaves, and its controls wait', async () => {
  const r = await atStep3();
  r.setup.tableLeft('t1');
  assert.equal(r.draft().step, 3);
  for (const cmd of [{ name: 'fit.step', step: 1 }, { name: 'fit.rescale', acrossIn: 10, downIn: 10 }, { name: 'fit.save' }, { name: 'fit.open' }] as const) {
    await fails(r.dm(cmd), 'no-table');
  }
  r.setup.tableJoined('t9');
  await ok(r.setup.run('t9', { name: 'table.status', status: FULL_HD }));
  assert.equal(r.draft().step, 3);
  r.setup.tableLeft('t9');
  await ok(r.dm({ name: 'fit.cancel' })); // works without a table
  assert.equal(r.dmView().activity.kind, 'play');
});

test('a second table blocks fit controls from everyone but keeps the draft', async () => {
  const r = await withTable();
  await ok(r.dm({ name: 'fit.open' }));
  await ok(r.dm({ name: 'fit.size', widthIn: 44, heightIn: 24 }));
  r.setup.tableJoined('t2');
  await fails(r.dm({ name: 'fit.reset' }), 'two-tables');
  await fails(r.table({ name: 'fit.select', corner: 1 }), 'two-tables');
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, map: 'loading' } }));
  r.setup.tableLeft('t2');
  await ok(r.table({ name: 'fit.select', corner: 1 }));
});

test('a new screen size during a draft resets the corners and returns to step 2', async () => {
  const r = await atStep3(savedFit());
  const smaller: TableStatus = { ...FULL_HD, screen: { w: 1280, h: 720, dpr: 1 } };
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, screen: { w: 1919, h: 1080, dpr: 1 } } }));
  assert.equal(r.draft().step, 3, 'one pixel is not a change');
  await ok(r.table({ name: 'table.status', status: smaller }));
  assert.equal(r.draft().step, 2);
  assert.deepEqual(r.draft().screen, { w: 1280, h: 720 });
  assert.deepEqual(r.draft().corners, defaultCorners({ w: 1280, h: 720 }, 44, 24));
  assert.equal(r.dmView().fitState, 'screen-changed');
});

test('a failed save keeps the draft and the old fit, and can be tried again', async () => {
  const r = await atStep3(savedFit());
  await ok(r.dm({ name: 'fit.rescale', acrossIn: 9.8, downIn: 10 }));
  const draft = r.draft();
  r.diskFails = true;
  await fails(r.dm({ name: 'fit.save' }), 'save-failed');
  assert.deepEqual(r.draft(), draft);
  assert.deepEqual(r.state.fit, savedFit());
  r.diskFails = false;
  await ok(r.dm({ name: 'fit.save' }));
  assert.equal(r.state.fit?.widthIn, draft.widthIn);
});

test('the draft cannot change while it is being saved', async () => {
  const r = await atStep3();
  let release = (): void => undefined;
  r.holdDisk = new Promise((resolve) => { release = resolve; });
  const saving = r.dm({ name: 'fit.save' });
  for (const cmd of [{ name: 'fit.save' }, { name: 'fit.cancel' }, { name: 'fit.step', step: 1 }] as const) await fails(r.dm(cmd), 'busy');
  r.setup.tableLeft('t1'); // leaving does not stop the save
  release();
  await ok(saving);
  assert.equal(r.dmView().fitState, 'done');
});

// ---- Load test

const sample = (second: number, frames = 60, soundOk = true): SetupCommand =>
  ({ name: 'test.sample', sample: { second, frames, videoStalls: 0, soundOk } });

async function runningTest(url: string | null = null): Promise<Rig> {
  const r = await withTable();
  await ok(r.dm({ name: 'test.start', url }));
  await ok(r.table({ name: 'test.running' }));
  return r;
}

test('what stops a load test from starting', async () => {
  const r = rig();
  await fails(r.dm({ name: 'test.start', url: 'https://example.com' }), 'bad-link');
  await fails(r.dm({ name: 'test.start', url: null }), 'no-table');
  r.setup.tableJoined('t1');
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, audioReady: false } }));
  await fails(r.dm({ name: 'test.start', url: null }), 'sound-locked');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  await ok(r.dm({ name: 'fit.open' }));
  await fails(r.dm({ name: 'test.start', url: null }), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
  await ok(r.dm({ name: 'test.start', url: null }));
  await fails(r.dm({ name: 'test.start', url: null }), 'busy');
  await fails(r.dm({ name: 'fit.open' }), 'busy');
  await ok(r.dm({ name: 'test.stop' }));
  await ok(r.dm({ name: 'test.start', url: VIDEO }));
});

test('a complete load test passes', async () => {
  const r = await withTable();
  await ok(r.dm({ name: 'test.start', url: VIDEO }));
  assert.deepEqual(r.setup.tableActivity(),
    { kind: 'test', phase: 'starting', videoId: 'M7lc1UVf-VE', endsInMs: 20_000 });
  await fails(r.table(sample(0)), 'wrong-step');
  await fails(r.dm({ name: 'test.answer', smooth: true }), 'wrong-step');
  mock.timers.tick(15_000);
  await ok(r.table({ name: 'test.running' }));
  await fails(r.table({ name: 'test.running' }), 'wrong-step');
  for (let s = 0; s < 119; s += 1) {
    mock.timers.tick(1000);
    await ok(r.table(sample(s, 58)));
    await ok(r.table(sample(s, 1))); // a repeat is not counted
  }
  assert.deepEqual(r.dmView().activity,
    { kind: 'test', phase: 'running', withVideo: true, endsInMs: 1000, fps: 58 });
  mock.timers.tick(1000);
  assert.equal(r.dmView().activity.kind, 'test');
  await ok(r.table(sample(119, 58))); // arrives just after the 120 s
  assert.deepEqual(r.dmView().activity,
    { kind: 'test', phase: 'asking', withVideo: true, endsInMs: 0, fps: 58 });
  await fails(r.table(sample(118)), 'wrong-step');
  await ok(r.dm({ name: 'test.answer', smooth: true }));
  assert.equal(r.dmView().activity.kind, 'play');
  assert.deepEqual(r.dmView().lastTest, {
    verdict: 'pass', reasons: [], withVideo: true, averageFps: 58, lowestFps: 58, videoStalls: 0,
    finishedAt: '2026-06-01T12:02:15.000Z',
  });
  assert.equal(r.saves, 1);
});

test('missing samples end the run on time and count as no picture', async () => {
  const r = await runningTest();
  mock.timers.tick(120_000);
  mock.timers.tick(3_000);
  assert.ok(r.dmView().activity.kind === 'test');
  await ok(r.dm({ name: 'test.answer', smooth: false }));
  assert.deepEqual(r.state.lastTest?.reasons, ['slow-picture', 'stutter-reported']);
});

test('a test that does not start in 20 s is not finished', async () => {
  for (const [url, reason] of [[VIDEO, 'video-not-loaded'], [null, 'no-sound']] as const) {
    const r = await withTable();
    await ok(r.dm({ name: 'test.start', url }));
    mock.timers.tick(19_999);
    assert.equal(r.dmView().activity.kind, 'test');
    mock.timers.tick(1);
    assert.equal(r.dmView().activity.kind, 'play');
    assert.equal(r.state.lastTest?.verdict, 'not-finished');
    assert.deepEqual(r.state.lastTest?.reasons, [reason]);
  }
});

test('the table reports a failure', async () => {
  const r = await runningTest();
  await fails(r.table({ name: 'test.failed', reason: 'video-not-loaded' }), 'wrong-step'); // no video
  await ok(r.table({ name: 'test.failed', reason: 'no-sound' }));
  assert.deepEqual(r.state.lastTest?.reasons, ['no-sound']);
  await fails(r.table({ name: 'test.failed', reason: 'no-sound' }), 'wrong-step');
});

test('losing the table ends the test, and its old timer does nothing', async () => {
  const r = await runningTest();
  r.setup.tableLeft('t1');
  assert.deepEqual(r.state.lastTest?.reasons, ['table-disconnected']);
  assert.equal(r.dmView().activity.kind, 'play');
  const { changes } = r;
  mock.timers.tick(200_000);
  assert.equal(r.changes, changes);
});

test('a second table ends a running test but not the question after it', async () => {
  const running = await runningTest();
  running.setup.tableJoined('t2');
  assert.deepEqual(running.state.lastTest?.reasons, ['second-table']);
  assert.equal(running.dmView().activity.kind, 'play');

  const asking = await runningTest();
  mock.timers.tick(120_000);
  mock.timers.tick(3_000);
  asking.setup.tableJoined('t2');
  assert.equal(asking.state.lastTest, null);
  await ok(asking.dm({ name: 'test.answer', smooth: true }));
  assert.equal(asking.dmView().lastTest?.verdict, 'fail'); // no samples were sent
});

test('losing the table during the question keeps the finished test', async () => {
  const r = await runningTest();
  for (let s = 0; s < 120; s += 1) await ok(r.table(sample(s, 58)));
  mock.timers.tick(120_000);
  r.setup.tableLeft('t1');
  assert.equal(r.state.lastTest, null);
  const { activity } = r.dmView();
  assert.ok(activity.kind === 'test' && activity.phase === 'asking');
  await ok(r.dm({ name: 'test.answer', smooth: true })); // with no table at all
  assert.deepEqual([r.dmView().lastTest?.verdict, r.dmView().lastTest?.averageFps], ['pass', 58]);
  await fails(r.dm({ name: 'test.answer', smooth: true }), 'wrong-step');
});

test('only what guests can cause at will may wait before it is sent', async () => {
  const r = await withTable();
  const heard: string[] = [];
  r.setup.onChange((urgency) => heard.push(urgency));
  r.setup.tableJoined('t2');
  r.setup.tableLeft('t2');
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, audioReady: false } }));
  assert.deepEqual(heard.splice(0), ['soon', 'soon', 'soon']);
  await ok(r.dm({ name: 'fit.open' }));
  assert.deepEqual(heard, ['now']);
});

test('stop works at any time, and closing clears the timer', async () => {
  const r = await runningTest();
  await ok(r.dm({ name: 'test.stop' }));
  assert.deepEqual(r.state.lastTest?.reasons, ['stopped']);
  await ok(r.dm({ name: 'test.stop' })); // nothing to stop

  await ok(r.dm({ name: 'test.start', url: null }));
  r.setup.close();
  const { changes } = r;
  mock.timers.tick(30_000);
  assert.equal(r.changes, changes);
});

test('repeated or hidden table status sends no views', async () => {
  const r = await withTable();
  const { changes } = r;
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  assert.equal(r.changes, changes);
  await fails(r.setup.run('gone', { name: 'table.status', status: FULL_HD }), 'not-allowed');
});

test('the light is known from a table or a saved fit, and only from those', async () => {
  const r = rig();
  assert.equal(r.dmView().lit, null);
  r.setup.tableJoined('t1');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  const lit = r.dmView().lit?.map(({ x, y }) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  assert.deepEqual(lit, [[-24, -13.5], [24, -13.5], [24, 13.5], [-24, 13.5]]);
  assert.ok(rig(savedFit()).dmView().lit);
});

test('the place of the video is known while one table shows its screen', async () => {
  const r = rig();
  assert.equal(r.setup.videoArea('top-left'), null);
  r.setup.tableJoined('t1');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  const area = r.setup.videoArea('bottom-right')?.map(({ x, y }) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  assert.deepEqual(area, [[14.7, 8.1], [23.6, 8.1], [23.6, 13.1], [14.7, 13.1]]);
  r.setup.tableJoined('t2');
  assert.equal(r.setup.videoArea('bottom-right'), null);
});

test('opening fit or the load test is told before the views are sent, and only if it was accepted', async () => {
  const r = await withTable();
  const heard: string[] = [];
  r.setup.onOpen((kind) => heard.push(kind));
  r.setup.onChange(() => heard.push('views'));
  await fails(r.dm({ name: 'test.start', url: 'nothing' }), 'bad-link');
  assert.deepEqual(heard, []);
  await ok(r.dm({ name: 'fit.open' }));
  await ok(r.dm({ name: 'fit.open' })); // joins the open one
  await ok(r.dm({ name: 'fit.cancel' }));
  await ok(r.dm({ name: 'test.start', url: null }));
  assert.deepEqual(heard, ['fit', 'views', 'views', 'test', 'views']);
});

test('the state of a handout: failed at any table, then loading, then shown; and it sends no views', async () => {
  const r = rig();
  const say = (connId: string, state: HandoutState, id = 'here'): unknown =>
    r.setup.run(connId, { name: 'table.status', status: { ...FULL_HD, handout: { id, state } } });
  assert.equal(r.setup.handoutState('here'), null, 'no table');
  r.setup.tableJoined('t1');
  assert.equal(r.setup.handoutState('here'), 'loading', 'it has said nothing yet');
  say('t1', 'shown');
  const before = r.changes;
  for (const state of ['failed', 'loading', 'shown'] as const) {
    say('t1', state);
    assert.equal(r.setup.handoutState('here'), state);
  }
  assert.equal(r.changes, before);
  assert.equal(r.setup.handoutState('another'), 'loading');
  r.setup.tableJoined('t2');
  assert.equal(r.setup.handoutState('here'), 'loading');
  say('t2', 'failed');
  assert.equal(r.setup.handoutState('here'), 'failed');
  say('t2', 'shown');
  assert.equal(r.setup.handoutState('here'), 'shown');
});

test('only fit, test and status commands belong here', () => {
  assert.ok(isSetupCommand({ name: 'fit.open' }) && isSetupCommand({ name: 'test.stop' }));
  assert.ok(isSetupCommand({ name: 'table.status', status: FULL_HD }) && isSetupCommand({ name: 'table.text', bothSides: true }));
  assert.ok(!isSetupCommand({ name: 'table.lock', locked: true }));
});
