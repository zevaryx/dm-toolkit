/** Table fit, the load test, and which way the table's words face. They belong to the projector, not to the campaign. */
import {
  checkFit, DEFAULT_HEIGHT_IN, DEFAULT_WIDTH_IN, defaultCorners, rescale, sameScreen, withCorner,
} from '../shared/fit.ts';
import { summarise } from '../shared/loadtest.ts';
import type {
  Command, CornerIndex, Corners, DmActivity, DmView, ErrorCode, Fit, FitDraft, HandoutState, Point,
  Result, Screen,
  ScreenCorner, TableActivity, TableStatus, TestPhase, TestReason, TestResult, TestSample,
} from '../shared/protocol.ts';
import { litArea, videoArea } from '../shared/table-view.ts';
import { parseYouTubeId } from '../shared/youtube.ts';

const TEST_START_MS = 20_000;
const TEST_RUN_MS = 120_000;
const LAST_SECOND = 119;
/** The sample for the last second is sent as that second ends, so it arrives after the 120 s. */
const LAST_SAMPLE_GRACE_MS = 3_000;

/**
 * How fast screens must hear of a change. `now`: before the command's result. `soon`: may be
 * grouped with others, because a guest can cause many of them by joining, leaving or resizing.
 */
export type Urgency = 'now' | 'soon';

type SetupName = Extract<Command['name'], `fit.${string}` | `test.${string}` | 'table.status' | 'table.text'>;
export type SetupCommand = Extract<Command, { name: SetupName }>;

export function isSetupCommand(cmd: Command): cmd is SetupCommand {
  return cmd.name.startsWith('fit.') || cmd.name.startsWith('test.') || cmd.name === 'table.status' || cmd.name === 'table.text';
}

export interface SetupState { fit: Fit | null; lastTest: TestResult | null; textBothSides: boolean }

export interface Setup {
  readonly fit: Fit | null;
  readonly textBothSides: boolean;
  /** True while fit or the load test is open. */
  readonly isOpen: boolean;
  run(connId: string, cmd: SetupCommand): Result | Promise<Result>;
  tableJoined(connId: string): void;
  tableLeft(connId: string): void;
  tableActivity(): TableActivity;
  /** The parts of the DM's view that come from here. `lit` is in inches from the table centre. */
  dmPart(): Pick<DmView, 'tableCount' | 'table' | 'fitState' | 'textBothSides' | 'activity' | 'lastTest'> & { lit: Corners | null };
  /** Where the video lies at the table. Null unless one table has told its screen. */
  videoArea(corner: ScreenCorner): Corners | null;
  /**
   * How the handout at this address is doing: `failed` if any table says so, else `loading` if any
   * is not there yet, else `shown`. Null without a table.
   */
  handoutState(address: string): HandoutState | null;
  /** Not called when only the state of a handout changes: compare handoutState. */
  onChange(listener: (urgency: Urgency) => void): void;
  /** Called when fit or the load test has opened, before the views of it are sent. */
  onOpen(listener: (kind: 'fit' | 'test') => void): void;
  /** Clears timers. */
  close(): void;
}

export interface SetupOptions {
  state: SetupState;
  /** Schedules a save of the current state. */
  saveSoon(): void;
  /**
   * Writes the state with this change now. Runs `commit` once it is on disk, before any later write
   * starts. Rejects, without `commit`, if the write fails.
   */
  saveNow(change: Partial<SetupState>, commit: () => void): Promise<void>;
}

interface Table { status: TableStatus | null }
interface ReadyTable { connId: string; status: TableStatus }
interface FitActivity { kind: 'fit'; draft: FitDraft; saving: boolean }
interface TestActivity {
  kind: 'test'; phase: TestPhase; videoId: string | null; tableId: string;
  endsAt: number; samples: Map<number, TestSample>; fps: number | null;
  timer: NodeJS.Timeout | null;
}
type Activity = { kind: 'play' } | FitActivity | TestActivity;

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

/** But for the handout, which has no part in what is here. */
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

export function createSetup(o: SetupOptions): Setup {
  const { state } = o;
  const tables = new Map<string, Table>();
  const listeners: ((urgency: Urgency) => void)[] = [];
  const openListeners: ((kind: 'fit' | 'test') => void)[] = [];
  let activity: Activity = { kind: 'play' };

  function changed(urgency: Urgency = 'now'): void {
    for (const listener of listeners) listener(urgency);
  }

  function opened(kind: 'fit' | 'test'): void {
    for (const listener of openListeners) listener(kind);
    changed();
  }

  /** The one table to work with. A table that has not described its screen yet is not ready. */
  function readyTable(): ReadyTable | 'no-table' | 'two-tables' {
    if (tables.size > 1) return 'two-tables';
    for (const [connId, { status }] of tables) {
      if (status) return { connId, status };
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
    opened('fit');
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
      await o.saveNow({ fit }, () => {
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

  // ---- Which way the words face

  /** At any time, and also if it is so already: another change may still be on its way to the disk. */
  async function setText(textBothSides: boolean): Promise<Result> {
    try {
      await o.saveNow({ textBothSides }, () => {
        state.textBothSides = textBothSides;
        changed();
      });
      return OK;
    } catch {
      return no('save-failed'); // the store has already reported the cause in the terminal
    }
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
    opened('test');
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

  // ---- Table

  function setStatus(connId: string, status: TableStatus): Result {
    const table = tables.get(connId);
    if (!table) return no('not-allowed');
    const isSame = table.status !== null && sameStatus(table.status, status);
    table.status = status;
    if (isSame) return OK;
    // With two tables no screen shows either status, so there is nothing to send.
    if (tables.size === 1) {
      matchDraftToScreen();
      changed('soon');
    }
    return OK;
  }

  /** What the table draws with: the saved fit, or the defaults for its screen. */
  function drawnFit(screen: Screen | null): Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'> | null {
    const { fit } = state;
    if (fit && (!screen || sameScreen(fit.screen, screen))) return fit;
    if (!screen) return null;
    const { w, h } = screen;
    return {
      screen: { w, h }, corners: defaultCorners({ w, h }, DEFAULT_WIDTH_IN, DEFAULT_HEIGHT_IN),
      widthIn: DEFAULT_WIDTH_IN, heightIn: DEFAULT_HEIGHT_IN,
    };
  }

  function endsInMs(test: TestActivity): number {
    return test.phase === 'asking' ? 0 : Math.max(0, test.endsAt - Date.now());
  }

  function dmActivity(): DmActivity {
    if (activity.kind !== 'test') return activity;
    const { phase, videoId, fps } = activity;
    return { kind: 'test', phase, withVideo: videoId !== null, endsInMs: endsInMs(activity), fps };
  }

  function run(connId: string, cmd: SetupCommand): Result | Promise<Result> {
    switch (cmd.name) {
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
      case 'table.text': return setText(cmd.bothSides);
      case 'table.status': return setStatus(connId, cmd.status);
      case 'test.running': return testRunning();
      case 'test.sample': return addSample(cmd.sample);
      case 'test.failed': return testFailed(cmd.reason);
    }
  }

  return {
    get fit() {
      return state.fit;
    },
    get textBothSides() {
      return state.textBothSides;
    },
    get isOpen() {
      return activity.kind !== 'play';
    },
    run,
    tableJoined(connId) {
      tables.set(connId, { status: null });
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
    tableActivity() {
      if (activity.kind !== 'test') return activity;
      const { phase, videoId } = activity;
      return { kind: 'test', phase, videoId, endsInMs: endsInMs(activity) };
    },
    dmPart() {
      const { fit, lastTest } = state;
      const [only] = tables.values();
      const table = tables.size === 1 && only ? only.status : null;
      const usable = fit !== null && (!table || sameScreen(fit.screen, table.screen));
      const drawn = drawnFit(table?.screen ?? null);
      return {
        tableCount: tables.size, table, activity: dmActivity(), lastTest,
        fitState: fit === null ? 'none' : usable ? 'done' : 'screen-changed',
        textBothSides: state.textBothSides, lit: drawn && litArea(drawn),
      };
    },
    handoutState(address) {
      if (tables.size === 0) return null;
      const states = [...tables.values()].map(({ status }) =>
        (status?.handout?.id === address ? status.handout.state : 'loading'));
      return states.includes('failed') ? 'failed' : states.includes('loading') ? 'loading' : 'shown';
    },
    videoArea(corner) {
      const [only] = tables.values();
      const screen = tables.size === 1 ? only?.status?.screen : null;
      const drawn = screen && drawnFit(screen);
      return drawn ? videoArea(drawn, screen.dpr, corner) : null;
    },
    onChange(listener) {
      listeners.push(listener);
    },
    onOpen(listener) {
      openListeners.push(listener);
    },
    close() {
      if (activity.kind === 'test' && activity.timer) clearTimeout(activity.timer);
    },
  };
}
