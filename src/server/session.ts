/** All live state and every rule about changing it. No network or file code. */
import {
  checkFit, DEFAULT_HEIGHT_IN, DEFAULT_WIDTH_IN, defaultCorners, mapOverflows, rescale, sameScreen, withCorner,
} from '../shared/fit.ts';
import { summarise } from '../shared/loadtest.ts';
import { COMMAND_ROLES } from '../shared/protocol.ts';
import type {
  Command, CornerIndex, Corners, DmActivity, DmView, ErrorCode, Fit, FitDraft, MapInfo, MoveInput,
  Point, Result, Role, Square, TableActivity, TableStatus, TestPhase, TestReason, TestResult,
  TestSample, View,
} from '../shared/protocol.ts';
import { parseYouTubeId } from '../shared/youtube.ts';
import type { StateFile } from './store.ts';
import { dmView, tableView } from './views.ts';

const TEST_START_MS = 20_000;
const TEST_RUN_MS = 120_000;
const LAST_SECOND = 119;
/** The sample for the last second is sent as that second ends, so it arrives after the 120 s. */
const LAST_SAMPLE_GRACE_MS = 3_000;

export interface Actor { kind: 'screen'; role: Role; connId: string } // phase 4+ may add a tracker
export interface MoveRequest { actor: Actor; input: MoveInput; tokenId: string; to: Square }
export interface ServerToken { id: string; name: string; col: number; row: number }
export interface SessionState {
  rev: number; map: MapInfo; tokens: ServerToken[]; fit: Fit | null; lastTest: TestResult | null;
}

/**
 * How fast screens must hear of a change. `now`: before the command's result. `soon`: may be
 * grouped with others, because a guest can cause many of them by joining, leaving or resizing.
 */
export type Urgency = 'now' | 'soon';

export interface Session {
  handle(actor: Actor, cmd: Command): Promise<Result>;
  dmJoined(connId: string): void;
  dmLeft(connId: string): void;
  /** `isSignedIn` tells whether the table's browser holds a valid DM credential. */
  tableJoined(connId: string, isSignedIn?: () => boolean): void;
  tableLeft(connId: string): void;
  viewFor(actor: Actor): View;
  onChange(listener: (urgency: Urgency) => void): void;
  /** Clears timers. */
  close(): void;
}

export interface SessionOptions {
  state: SessionState;
  joinCode: string;
  /** A function, because the port is known only once the server listens. */
  tableUrl(): string;
  /** Schedules a save of the current state. */
  saveSoon(): void;
  /**
   * Writes `file()` now. Runs `commit` once it is on disk, before any later write starts.
   * Rejects, without `commit`, if the write fails.
   */
  saveNow(file: () => StateFile, commit: () => void): Promise<void>;
}

interface Table { isSignedIn(): boolean; status: TableStatus | null }
interface ReadyTable { connId: string; isSignedIn(): boolean; status: TableStatus }
interface FitActivity { kind: 'fit'; draft: FitDraft; saving: boolean }
interface TestActivity {
  kind: 'test'; phase: TestPhase; videoId: string | null; tableId: string;
  endsAt: number; samples: Map<number, TestSample>; fps: number | null;
  timer: NodeJS.Timeout | null;
}
type Activity = { kind: 'play' } | FitActivity | TestActivity;

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

export function mayMoveToken(actor: Actor, _token: ServerToken): boolean {
  return actor.role === 'dm';
}

export function isOnMap(map: MapInfo, to: Square): boolean {
  return Number.isInteger(to.col) && Number.isInteger(to.row) &&
    to.col >= 0 && to.col < map.cols && to.row >= 0 && to.row < map.rows;
}

/** The only code that changes a token's position. */
export function applyMove(state: SessionState, req: MoveRequest): Result {
  const token = state.tokens.find((t) => t.id === req.tokenId);
  if (!token) return no('unknown-token');
  if (!mayMoveToken(req.actor, token)) return no('not-allowed');
  if (!isOnMap(state.map, req.to)) return no('off-map');
  token.col = req.to.col;
  token.row = req.to.row;
  state.rev += 1;
  return OK;
}

export function toStateFile(state: SessionState, fit: Fit | null = state.fit): StateFile {
  return {
    version: 1,
    tokens: state.tokens.map(({ id, col, row }) => ({ id, col, row })),
    fit,
    lastTest: state.lastTest,
  };
}

function sameStatus(a: TableStatus, b: TableStatus): boolean {
  return a.screen.w === b.screen.w && a.screen.h === b.screen.h && a.screen.dpr === b.screen.dpr &&
    a.audioReady === b.audioReady && a.map === b.map;
}

/** True while the corners are where the app put them for this size. */
function hasDefaultCorners(d: FitDraft): boolean {
  const defaults = defaultCorners(d.screen, d.widthIn, d.heightIn);
  return d.corners.every((p, i) => p.x === defaults[i]?.x && p.y === defaults[i]?.y);
}

function moveCorner(draft: FitDraft, corner: CornerIndex, to: Point): Result {
  const corners = withCorner(draft.corners, corner, to);
  const verdict = checkFit({ ...draft, corners });
  // A draft that is already crossed (a very odd screen) may still be moved, or it could not be mended.
  const refuse = verdict === 'out-of-reach' || (verdict !== 'ok' && checkFit(draft) === 'ok');
  if (refuse) return no(verdict);
  draft.corners = corners;
  draft.selected = corner;
  return OK;
}

export function createSession(o: SessionOptions): Session {
  const { state } = o;
  const dms = new Set<string>();
  const tables = new Map<string, Table>();
  const listeners: ((urgency: Urgency) => void)[] = [];
  let activity: Activity = { kind: 'play' };

  function notify(urgency: Urgency): void {
    for (const listener of listeners) listener(urgency);
  }
  function changed(urgency: Urgency = 'now'): void {
    state.rev += 1;
    notify(urgency);
  }

  /** The one table to work with. A table that has not described its screen yet is not ready. */
  function readyTable(): ReadyTable | 'no-table' | 'two-tables' {
    if (tables.size > 1) return 'two-tables';
    for (const [connId, { isSignedIn, status }] of tables) {
      if (status) return { connId, isSignedIn, status };
    }
    return 'no-table';
  }

  // ---- Table fit

  function openFit(): Result {
    const table = readyTable();
    if (typeof table === 'string') return no(table);
    if (activity.kind === 'test') return no('busy');
    if (activity.kind === 'fit') return OK; // joins the open draft
    const { w, h } = table.status.screen;
    const saved = state.fit;
    const draft: FitDraft = saved && sameScreen(saved.screen, { w, h })
      ? {
          step: 1, screen: saved.screen, corners: saved.corners,
          widthIn: saved.widthIn, heightIn: saved.heightIn, selected: 0,
        }
      : {
          step: 1, screen: { w, h },
          corners: defaultCorners({ w, h }, DEFAULT_WIDTH_IN, DEFAULT_HEIGHT_IN),
          widthIn: DEFAULT_WIDTH_IN, heightIn: DEFAULT_HEIGHT_IN, selected: 0,
        };
    activity = { kind: 'fit', draft, saving: false };
    changed();
    return OK;
  }

  /** Runs `edit` on the open draft if it may be changed at this step, then sends the new views. */
  function editDraft(steps: readonly number[], edit: (draft: FitDraft) => Result): Result {
    const fit = openDraft(steps);
    if (typeof fit === 'string') return no(fit);
    const result = edit(fit.draft);
    if (result.ok) changed();
    return result;
  }

  function openDraft(steps: readonly number[]): FitActivity | ErrorCode {
    const table = readyTable();
    if (typeof table === 'string') return table;
    if (activity.kind === 'test') return 'busy';
    if (activity.kind !== 'fit') return 'wrong-step';
    if (activity.saving) return 'busy';
    return steps.includes(activity.draft.step) ? activity : 'wrong-step';
  }

  function setSize(d: FitDraft, widthIn: number, heightIn: number): Result {
    if (checkFit({ ...d, widthIn, heightIn }) === 'bad-size') return no('bad-size');
    const untouched = hasDefaultCorners(d);
    d.widthIn = widthIn;
    d.heightIn = heightIn;
    if (untouched) d.corners = defaultCorners(d.screen, widthIn, heightIn);
    d.step = 2;
    return OK;
  }

  function setStep(d: FitDraft, step: 1 | 2 | 3): Result {
    if (step > d.step) {
      // Step 1 is left with fit.size, so the only step forward here is 2 to 3.
      if (d.step !== 2) return no('wrong-step');
      const verdict = checkFit(d);
      if (verdict !== 'ok') return no(verdict);
    }
    d.step = step;
    return OK;
  }

  function rescaleDraft(d: FitDraft, acrossIn: number, downIn: number): Result {
    const size = rescale(d.widthIn, d.heightIn, acrossIn, downIn);
    if (!size || checkFit({ ...d, ...size }) === 'bad-size') return no('bad-size');
    d.widthIn = size.widthIn;
    d.heightIn = size.heightIn;
    return OK;
  }

  async function saveFit(): Promise<Result> {
    const open = openDraft([3]);
    if (typeof open === 'string') return no(open);
    const { draft } = open;
    const verdict = checkFit(draft);
    if (verdict !== 'ok') return no(verdict);
    const fit: Fit = {
      screen: draft.screen, corners: draft.corners,
      widthIn: draft.widthIn, heightIn: draft.heightIn, savedAt: new Date().toISOString(),
    };
    open.saving = true;
    try {
      await o.saveNow(() => toStateFile(state, fit), () => {
        state.fit = fit;
        activity = { kind: 'play' };
        changed();
      });
      return OK;
    } catch {
      // The store has already reported the cause in the terminal.
      open.saving = false;
      if (matchDraftToScreen()) changed();
      return no('save-failed');
    }
  }

  function cancelFit(): Result {
    if (activity.kind !== 'fit') return OK;
    if (activity.saving) return no('busy');
    activity = { kind: 'play' };
    changed();
    return OK;
  }

  /** Starts the corners again if the table's screen is no longer the draft's. True if it did. */
  function matchDraftToScreen(): boolean {
    if (activity.kind !== 'fit' || activity.saving) return false;
    const table = readyTable();
    if (typeof table === 'string') return false;
    const { draft } = activity;
    const { w, h } = table.status.screen;
    if (sameScreen(draft.screen, { w, h })) return false;
    draft.screen = { w, h };
    draft.corners = defaultCorners(draft.screen, draft.widthIn, draft.heightIn);
    if (draft.step === 3) draft.step = 2;
    return true;
  }

  // ---- Load test

  function setTimer(test: TestActivity, ms: number, run: () => void): void {
    if (test.timer) clearTimeout(test.timer);
    test.timer = setTimeout(run, ms);
  }

  function startTest(url: string | null): Result {
    const videoId = url === null ? null : parseYouTubeId(url);
    if (url !== null && videoId === null) return no('bad-link');
    const table = readyTable();
    if (typeof table === 'string') return no(table);
    if (!table.status.audioReady) return no('sound-locked');
    if (videoId !== null && table.isSignedIn()) return no('table-signed-in');
    if (activity.kind !== 'play') return no('busy');
    const test: TestActivity = {
      kind: 'test', phase: 'starting', videoId, tableId: table.connId,
      endsAt: Date.now() + TEST_START_MS, samples: new Map(), fps: null, timer: null,
    };
    activity = test;
    setTimer(test, TEST_START_MS, () => {
      endTest(test, unfinished(test, videoId === null ? 'no-sound' : 'video-not-loaded'));
      changed();
    });
    changed();
    return OK;
  }

  function unfinished(test: TestActivity, reason: TestReason): TestResult {
    const stalls = Array.from(test.samples.values(), (s) => s.videoStalls);
    return {
      verdict: 'not-finished', reasons: [reason], withVideo: test.videoId !== null,
      averageFps: null, lowestFps: null, videoStalls: Math.max(0, ...stalls),
      finishedAt: new Date().toISOString(),
    };
  }

  /** The caller sends the views. */
  function endTest(test: TestActivity, result: TestResult): void {
    if (test.timer) clearTimeout(test.timer);
    activity = { kind: 'play' };
    state.lastTest = result;
    o.saveSoon();
  }

  /** The running test, for a message from its table. */
  function testInPhase(...phases: TestPhase[]): TestActivity | ErrorCode {
    const table = readyTable();
    if (typeof table === 'string') return table;
    if (activity.kind !== 'test' || !phases.includes(activity.phase)) return 'wrong-step';
    return activity;
  }

  function askForVerdict(test: TestActivity): void {
    if (test.timer) clearTimeout(test.timer);
    test.phase = 'asking';
    changed();
  }

  function testRunning(): Result {
    const test = testInPhase('starting');
    if (typeof test === 'string') return no(test);
    test.phase = 'running';
    test.endsAt = Date.now() + TEST_RUN_MS;
    setTimer(test, TEST_RUN_MS, () => {
      if (test.samples.has(LAST_SECOND)) askForVerdict(test);
      else setTimer(test, LAST_SAMPLE_GRACE_MS, () => askForVerdict(test));
    });
    changed();
    return OK;
  }

  function addSample(sample: TestSample): Result {
    const test = testInPhase('running');
    if (typeof test === 'string') return no(test);
    if (test.samples.has(sample.second)) return OK; // the first one counts
    test.samples.set(sample.second, sample);
    test.fps = sample.frames;
    if (sample.second === LAST_SECOND && Date.now() >= test.endsAt) askForVerdict(test);
    else changed();
    return OK;
  }

  function testFailed(reason: 'video-not-loaded' | 'no-sound'): Result {
    const test = testInPhase('starting', 'running');
    if (typeof test === 'string') return no(test);
    if (reason === 'video-not-loaded' && test.videoId === null) return no('wrong-step');
    endTest(test, unfinished(test, reason));
    changed();
    return OK;
  }

  /** The measuring is over by now, so it does not matter which tables are connected. */
  function answerTest(smooth: boolean): Result {
    if (activity.kind !== 'test' || activity.phase !== 'asking') return no('wrong-step');
    const { samples, videoId } = activity;
    const result = summarise([...samples.values()], smooth, videoId !== null, new Date().toISOString());
    endTest(activity, result);
    changed();
    return OK;
  }

  function stopTest(): Result {
    if (activity.kind !== 'test') return OK;
    endTest(activity, unfinished(activity, 'stopped'));
    changed();
    return OK;
  }

  // ---- Table and views

  function setStatus(connId: string, status: TableStatus): Result {
    const table = tables.get(connId);
    if (!table) return no('not-allowed');
    if (table.status && sameStatus(table.status, status)) return OK;
    table.status = status;
    // With two tables no screen shows either status, so there is nothing to send.
    if (tables.size === 1) {
      matchDraftToScreen();
      changed('soon');
    }
    return OK;
  }

  function fitSummary(status: TableStatus | null): Pick<DmView, 'fitState' | 'mapOverflows'> {
    const { fit, map } = state;
    const usable = fit !== null && (!status || sameScreen(fit.screen, status.screen));
    // What the table draws with: the saved fit, or the defaults for its screen.
    let drawn = usable ? fit : null;
    if (!drawn && status) {
      const { w, h } = status.screen;
      drawn = {
        screen: { w, h }, corners: defaultCorners({ w, h }, DEFAULT_WIDTH_IN, DEFAULT_HEIGHT_IN),
        widthIn: DEFAULT_WIDTH_IN, heightIn: DEFAULT_HEIGHT_IN, savedAt: '',
      };
    }
    return {
      fitState: fit === null ? 'none' : usable ? 'done' : 'screen-changed',
      mapOverflows: drawn !== null && mapOverflows(drawn, map.cols, map.rows),
    };
  }

  function endsInMs(test: TestActivity): number {
    return test.phase === 'asking' ? 0 : Math.max(0, test.endsAt - Date.now());
  }

  function activityForTable(): TableActivity {
    if (activity.kind !== 'test') return activity;
    const { phase, videoId } = activity;
    return { kind: 'test', phase, videoId, endsInMs: endsInMs(activity) };
  }

  function activityForDm(): DmActivity {
    if (activity.kind !== 'test') return activity;
    const { phase, videoId, fps } = activity;
    return { kind: 'test', phase, withVideo: videoId !== null, endsInMs: endsInMs(activity), fps };
  }

  function viewForDm(): DmView {
    const [only] = tables.values();
    const status = tables.size === 1 && only ? only.status : null;
    return dmView(state, {
      joinCode: o.joinCode,
      tableUrl: o.tableUrl(),
      otherDmCount: Math.max(0, dms.size - 1),
      tableCount: tables.size,
      table: status,
      ...fitSummary(status),
      activity: activityForDm(),
    });
  }

  function run(actor: Actor, cmd: Command): Result | Promise<Result> {
    switch (cmd.name) {
      case 'token.move': {
        const result = applyMove(state, { actor, input: cmd.input, tokenId: cmd.tokenId, to: cmd.to });
        if (result.ok) {
          notify('now'); // applyMove has already raised rev
          o.saveSoon();
        }
        return result;
      }
      case 'fit.open': return openFit();
      case 'fit.size': return editDraft([1], (d) => setSize(d, cmd.widthIn, cmd.heightIn));
      case 'fit.step': return editDraft([1, 2, 3], (d) => setStep(d, cmd.step));
      case 'fit.select':
        return editDraft([2], (d) => {
          d.selected = cmd.corner;
          return OK;
        });
      case 'fit.nudge':
        return editDraft([2], (d) => {
          const { x, y } = d.corners[cmd.corner];
          return moveCorner(d, cmd.corner, { x: x + cmd.dx, y: y + cmd.dy });
        });
      case 'fit.corner': return editDraft([2], (d) => moveCorner(d, cmd.corner, cmd.to));
      case 'fit.reset':
        return editDraft([2], (d) => {
          d.corners = defaultCorners(d.screen, d.widthIn, d.heightIn);
          return OK;
        });
      case 'fit.rescale': return editDraft([3], (d) => rescaleDraft(d, cmd.acrossIn, cmd.downIn));
      case 'fit.save': return saveFit();
      case 'fit.cancel': return cancelFit();
      case 'test.start': return startTest(cmd.url);
      case 'test.stop': return stopTest();
      case 'test.answer': return answerTest(cmd.smooth);
      case 'table.status': return setStatus(actor.connId, cmd.status);
      case 'test.running': return testRunning();
      case 'test.sample': return addSample(cmd.sample);
      case 'test.failed': return testFailed(cmd.reason);
    }
  }

  return {
    async handle(actor, cmd) {
      return COMMAND_ROLES[cmd.name].includes(actor.role) ? run(actor, cmd) : no('not-allowed');
    },
    dmJoined(connId) {
      dms.add(connId);
      changed('soon');
    },
    dmLeft(connId) {
      if (dms.delete(connId)) changed('soon');
    },
    tableJoined(connId, isSignedIn = () => false) {
      tables.set(connId, { isSignedIn, status: null });
      // Samples are refused while two tables are open, which would look like a slow display.
      if (tables.size > 1 && activity.kind === 'test' && activity.phase !== 'asking') {
        endTest(activity, unfinished(activity, 'second-table'));
      }
      changed('soon');
    },
    tableLeft(connId) {
      if (!tables.delete(connId)) return;
      // In 'asking' every sample is in, and only the DM's answer is missing.
      if (activity.kind === 'test' && activity.phase !== 'asking' && activity.tableId === connId) {
        endTest(activity, unfinished(activity, 'table-disconnected'));
      }
      matchDraftToScreen(); // the other table may now be the only one
      changed('soon');
    },
    viewFor(actor) {
      return actor.role === 'dm' ? viewForDm() : tableView(state, activityForTable());
    },
    onChange(listener) {
      listeners.push(listener);
    },
    close() {
      if (activity.kind === 'test' && activity.timer) clearTimeout(activity.timer);
    },
  };
}
