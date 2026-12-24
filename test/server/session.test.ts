import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { applyMove, createSession } from '../../src/server/session.ts';
import type { Actor, Session, SessionState } from '../../src/server/session.ts';
import type { StateFile } from '../../src/server/store.ts';
import { defaultCorners } from '../../src/shared/fit.ts';
import { COMMAND_ROLES } from '../../src/shared/protocol.ts';
import type {
  Command, DmView, ErrorCode, Fit, FitDraft, Result, TableStatus, TableView,
} from '../../src/shared/protocol.ts';

const DM: Actor = { kind: 'screen', role: 'dm', connId: 'd1' };
const TABLE: Actor = { kind: 'screen', role: 'table', connId: 't1' };
const VIDEO = 'https://youtu.be/M7lc1UVf-VE';
const FULL_HD: TableStatus = { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready' };

const savedFit = (): Fit => ({
  screen: { w: 1920, h: 1080 },
  corners: [{ x: 100, y: 60 }, { x: 1840, y: 70 }, { x: 1830, y: 1020 }, { x: 80, y: 1000 }],
  widthIn: 44, heightIn: 24, savedAt: '2026-01-02T03:04:05.000Z',
});

interface Rig {
  session: Session; state: SessionState; saves: number; changes: number;
  files: StateFile[]; diskFails: boolean; holdDisk: Promise<void> | null;
  dm(cmd: Command): Promise<Result>; table(cmd: Command): Promise<Result>;
  dmView(): DmView; tableView(): TableView; draft(): FitDraft;
}

function rig(fit: Fit | null = null): Rig {
  const state: SessionState = {
    rev: 0,
    map: { id: 'm', url: '/maps/m.png', widthPx: 2000, heightPx: 1100, cols: 40, rows: 22 },
    tokens: [{ id: 'a', name: 'Token', col: 1, row: 1 }],
    fit, lastTest: null,
  };
  const r: Rig = {
    state, saves: 0, changes: 0, files: [], diskFails: false, holdDisk: null,
    session: createSession({
      state, joinCode: '918273', tableUrl: () => 'http://192.168.1.20:3000/table',
      saveSoon: () => { r.saves += 1; },
      saveNow: async (file, commit) => {
        await r.holdDisk;
        if (r.diskFails) throw new Error('disk full');
        r.files.push(file());
        commit();
      },
    }),
    dm: (cmd) => r.session.handle(DM, cmd),
    table: (cmd) => r.session.handle(TABLE, cmd),
    dmView() {
      const view = r.session.viewFor(DM);
      assert.ok(view.role === 'dm');
      return view;
    },
    tableView() {
      const view = r.session.viewFor(TABLE);
      assert.ok(view.role === 'table');
      return view;
    },
    draft() {
      const { activity } = r.dmView();
      assert.ok(activity.kind === 'fit', 'fit is open');
      return activity.draft;
    },
  };
  r.session.onChange(() => { r.changes += 1; });
  r.session.dmJoined('d1');
  return r;
}

async function withTable(fit: Fit | null = null, status = FULL_HD): Promise<Rig> {
  const r = rig(fit);
  r.session.tableJoined('t1');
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
async function ok(result: Promise<Result>): Promise<void> {
  assert.deepEqual(await result, { ok: true });
}
async function fails(result: Promise<Result>, error: ErrorCode): Promise<void> {
  assert.deepEqual(await result, { ok: false, error });
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-06-01T12:00:00Z') });
});

// ---- Moves

test('a move changes the token, raises rev once, sends views and schedules a save', async () => {
  const r = rig();
  const { rev } = r.state;
  const before = r.changes;
  await ok(r.dm({ name: 'token.move', tokenId: 'a', to: { col: 39, row: 21 }, input: 'drag' }));
  assert.deepEqual(r.dmView().tokens, [{ id: 'a', name: 'Token', col: 39, row: 21 }]);
  assert.equal(r.state.rev, rev + 1);
  assert.equal(r.changes, before + 1);
  assert.equal(r.saves, 1);
});

test('refused moves change nothing', async () => {
  const r = rig();
  const { rev } = r.state;
  const move = (tokenId: string, col: number, row: number): Command =>
    ({ name: 'token.move', tokenId, to: { col, row }, input: 'tap' });
  await fails(r.dm(move('b', 1, 1)), 'unknown-token');
  for (const [col, row] of [[-1, 0], [40, 0], [0, 22], [0, -1], [1.5, 1], [1, 1e300]] as const) {
    await fails(r.dm(move('a', col, row)), 'off-map');
  }
  await fails(r.table(move('a', 2, 2)), 'not-allowed');
  const direct = applyMove(r.state, { actor: TABLE, input: 'drag', tokenId: 'a', to: { col: 2, row: 2 } });
  assert.deepEqual(direct, { ok: false, error: 'not-allowed' });
  assert.equal(r.state.rev, rev);
  assert.equal(r.saves, 0);
  assert.equal(r.state.tokens[0]?.col, 1);
});

// ---- Roles

const ANY: { [K in Command['name']]: Extract<Command, { name: K }> } = {
  'token.move': { name: 'token.move', tokenId: 'a', to: { col: 2, row: 2 }, input: 'drag' },
  'fit.open': { name: 'fit.open' }, 'fit.size': { name: 'fit.size', widthIn: 44, heightIn: 24 },
  'fit.step': { name: 'fit.step', step: 1 }, 'fit.select': { name: 'fit.select', corner: 1 },
  'fit.nudge': { name: 'fit.nudge', corner: 1, dx: 1, dy: 1 },
  'fit.corner': { name: 'fit.corner', corner: 1, to: { x: 5, y: 5 } },
  'fit.reset': { name: 'fit.reset' }, 'fit.rescale': { name: 'fit.rescale', acrossIn: 10, downIn: 10 },
  'fit.save': { name: 'fit.save' }, 'fit.cancel': { name: 'fit.cancel' },
  'test.start': { name: 'test.start', url: null }, 'test.stop': { name: 'test.stop' },
  'test.answer': { name: 'test.answer', smooth: true },
  'table.status': { name: 'table.status', status: FULL_HD },
  'test.running': { name: 'test.running' },
  'test.sample': { name: 'test.sample', sample: { second: 1, frames: 60, videoStalls: 0, soundOk: true } },
  'test.failed': { name: 'test.failed', reason: 'no-sound' },
};

test('every command from the wrong role is refused, in every activity', async () => {
  const play = await withTable();
  const fit = await atStep3();
  const load = await withTable();
  await ok(load.dm({ name: 'test.start', url: null }));
  for (const r of [play, fit, load]) {
    const before = JSON.stringify(r.dmView());
    for (const cmd of Object.values(ANY)) {
      const roles = COMMAND_ROLES[cmd.name];
      if (!roles.includes('dm')) await fails(r.dm(cmd), 'not-allowed');
      if (!roles.includes('table')) await fails(r.table(cmd), 'not-allowed');
    }
    assert.equal(JSON.stringify(r.dmView()), before);
  }
});

test('marked extra fields and DM facts never reach a table view', async () => {
  const mark = { secret: 'MARKED' };
  const plant = (fit: Fit): Fit => {
    const corners = fit.corners;
    for (const p of corners) Object.assign(p, mark);
    Object.assign(fit.screen, mark);
    return Object.assign(fit, mark);
  };
  const r = await withTable(plant(savedFit()));
  Object.assign(r.state, mark, { lastTest: { verdict: 'pass', reasons: [], ...mark } });
  Object.assign(r.state.map, mark);
  for (const token of r.state.tokens) Object.assign(token, mark);

  const seen = [JSON.stringify(r.tableView())];
  await ok(r.dm({ name: 'fit.open' }));
  seen.push(JSON.stringify(r.tableView()));
  await ok(r.dm({ name: 'fit.cancel' }));
  await ok(r.dm({ name: 'test.start', url: VIDEO }));
  seen.push(JSON.stringify(r.tableView()));
  for (const text of seen) {
    assert.ok(!/MARKED|secret|918273|joinCode|tableUrl|lastTest|otherDmCount/.test(text), text);
  }
  assert.ok(!JSON.stringify(r.dmView()).includes('MARKED'));
});

// ---- Table fit

test('fit needs exactly one table that has described its screen', async () => {
  const r = rig();
  await fails(r.dm({ name: 'fit.open' }), 'no-table');
  r.session.tableJoined('t1');
  await fails(r.dm({ name: 'fit.open' }), 'no-table');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  r.session.tableJoined('t2');
  await fails(r.dm({ name: 'fit.open' }), 'two-tables');
  assert.equal(r.dmView().tableCount, 2);
  assert.equal(r.dmView().table, null);
  r.session.tableLeft('t2');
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
  const { fit } = r.tableView();
  assert.equal(fit?.widthIn, 39.2);
  assert.equal(fit.savedAt, '2026-06-01T12:00:00.000Z');
  assert.deepEqual(r.files[0]?.fit, fit);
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
  r.session.dmJoined('d2');
  assert.equal(r.dmView().otherDmCount, 1);
  await ok(r.session.handle({ kind: 'screen', role: 'dm', connId: 'd2' }, { name: 'fit.open' }));
  assert.equal(r.draft().step, 3);
  r.session.dmLeft('d2');
  assert.equal(r.dmView().otherDmCount, 0);
});

test('the draft stays when the table leaves, and its controls wait', async () => {
  const r = await atStep3();
  r.session.tableLeft('t1');
  assert.equal(r.draft().step, 3);
  for (const cmd of [ANY['fit.step'], ANY['fit.rescale'], ANY['fit.save'], ANY['fit.open']]) {
    await fails(r.dm(cmd), 'no-table');
  }
  r.session.tableJoined('t9');
  await ok(r.session.handle({ ...TABLE, connId: 't9' }, { name: 'table.status', status: FULL_HD }));
  assert.equal(r.draft().step, 3);
  r.session.tableLeft('t9');
  await ok(r.dm({ name: 'fit.cancel' })); // works without a table
  assert.equal(r.dmView().activity.kind, 'play');
});

test('a second table blocks fit controls from everyone but keeps the draft', async () => {
  const r = await withTable();
  await ok(r.dm({ name: 'fit.open' }));
  await ok(r.dm({ name: 'fit.size', widthIn: 44, heightIn: 24 }));
  r.session.tableJoined('t2');
  await fails(r.dm({ name: 'fit.reset' }), 'two-tables');
  await fails(r.table({ name: 'fit.select', corner: 1 }), 'two-tables');
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, map: 'loading' } }));
  r.session.tableLeft('t2');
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
  for (const cmd of [ANY['fit.save'], ANY['fit.cancel'], ANY['fit.step']]) await fails(r.dm(cmd), 'busy');
  r.session.tableLeft('t1'); // leaving does not stop the save
  release();
  await ok(saving);
  assert.equal(r.dmView().fitState, 'done');
});

test('a map larger than the light is reported', async () => {
  const r = await withTable();
  assert.equal(r.dmView().mapOverflows, false);
  r.state.map.cols = 60;
  assert.equal(r.dmView().mapOverflows, true);
});

// ---- Load test

const sample = (second: number, frames = 60, soundOk = true): Command =>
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
  let signedIn = true;
  r.session.tableJoined('t1', () => signedIn);
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, audioReady: false } }));
  await fails(r.dm({ name: 'test.start', url: null }), 'sound-locked');
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  await fails(r.dm({ name: 'test.start', url: VIDEO }), 'table-signed-in');
  await ok(r.dm({ name: 'fit.open' }));
  await fails(r.dm({ name: 'test.start', url: null }), 'busy');
  await ok(r.dm({ name: 'fit.cancel' }));
  await ok(r.dm({ name: 'test.start', url: null })); // no video, so the sign-in does not matter
  await fails(r.dm({ name: 'test.start', url: null }), 'busy');
  await fails(r.dm({ name: 'fit.open' }), 'busy');
  await ok(r.dm({ name: 'test.stop' }));
  signedIn = false;
  await ok(r.dm({ name: 'test.start', url: VIDEO }));
});

test('a complete load test passes', async () => {
  const r = await withTable();
  await ok(r.dm({ name: 'test.start', url: VIDEO }));
  assert.deepEqual(r.tableView().activity,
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
  r.session.tableLeft('t1');
  assert.deepEqual(r.state.lastTest?.reasons, ['table-disconnected']);
  assert.equal(r.dmView().activity.kind, 'play');
  const { rev } = r.state;
  mock.timers.tick(200_000);
  assert.equal(r.state.rev, rev);
});

test('a second table ends a running test but not the question after it', async () => {
  const running = await runningTest();
  running.session.tableJoined('t2');
  assert.deepEqual(running.state.lastTest?.reasons, ['second-table']);
  assert.equal(running.dmView().activity.kind, 'play');

  const asking = await runningTest();
  mock.timers.tick(120_000);
  mock.timers.tick(3_000);
  asking.session.tableJoined('t2');
  assert.equal(asking.state.lastTest, null);
  await ok(asking.dm({ name: 'test.answer', smooth: true }));
  assert.equal(asking.dmView().lastTest?.verdict, 'fail'); // no samples were sent
});

test('losing the table during the question keeps the finished test', async () => {
  const r = await runningTest();
  for (let s = 0; s < 120; s += 1) await ok(r.table(sample(s, 58)));
  mock.timers.tick(120_000);
  r.session.tableLeft('t1');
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
  r.session.onChange((urgency) => heard.push(urgency));
  r.session.tableJoined('t2');
  r.session.tableLeft('t2');
  await ok(r.table({ name: 'table.status', status: { ...FULL_HD, audioReady: false } }));
  r.session.dmJoined('d2');
  r.session.dmLeft('d2');
  assert.deepEqual(heard.splice(0), ['soon', 'soon', 'soon', 'soon', 'soon']);
  await ok(r.dm({ name: 'token.move', tokenId: 'a', to: { col: 2, row: 2 }, input: 'drag' }));
  await ok(r.dm({ name: 'fit.open' }));
  assert.deepEqual(heard, ['now', 'now']);
});

test('stop works at any time, and closing clears the timer', async () => {
  const r = await runningTest();
  await ok(r.dm({ name: 'test.stop' }));
  assert.deepEqual(r.state.lastTest?.reasons, ['stopped']);
  await ok(r.dm({ name: 'test.stop' })); // nothing to stop

  await ok(r.dm({ name: 'test.start', url: null }));
  r.session.close();
  const { rev } = r.state;
  mock.timers.tick(30_000);
  assert.equal(r.state.rev, rev);
});

test('repeated or hidden table status sends no views', async () => {
  const r = await withTable();
  const { changes } = r;
  await ok(r.table({ name: 'table.status', status: FULL_HD }));
  assert.equal(r.changes, changes);
  await fails(r.session.handle({ ...TABLE, connId: 'gone' }, ANY['table.status']), 'not-allowed');
});
