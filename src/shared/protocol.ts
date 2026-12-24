export type Role = 'dm' | 'table'; // phase 5 adds 'player'
export interface Point { x: number; y: number }
/** Integers from 0; shown to people as +1. */
export interface Square { col: number; row: number }
/** Mark 1 is top left, then clockwise. */
export type Corners = [Point, Point, Point, Point];
export type CornerIndex = 0 | 1 | 2 | 3;

export interface MapInfo {
  id: string;
  /** Opaque: clients never build one. */
  url: string;
  widthPx: number; heightPx: number; cols: number; rows: number;
}
export interface TokenView { id: string; name: string; col: number; row: number }

/** Projector (device) pixels: round(innerWidth * devicePixelRatio), same for height. */
export interface Screen { w: number; h: number; dpr: number }
export interface Fit {
  screen: { w: number; h: number };
  /** Projector pixels. */
  corners: Corners;
  /** True size of the marked rectangle. */
  widthIn: number; heightIn: number;
  /** ISO 8601. */
  savedAt: string;
}
export interface FitDraft {
  step: 1 | 2 | 3; screen: { w: number; h: number };
  corners: Corners; widthIn: number; heightIn: number;
  selected: CornerIndex;
}

export type TestPhase = 'starting' | 'running' | 'asking';
export type TestReason =
  | 'slow-picture' | 'video-stalls' | 'stutter-reported' // fail
  | 'video-not-loaded' | 'no-sound' | 'table-disconnected' | 'second-table' | 'stopped'; // not finished
export interface TestResult {
  verdict: 'pass' | 'fail' | 'not-finished'; reasons: TestReason[];
  withVideo: boolean;
  averageFps: number | null; lowestFps: number | null;
  videoStalls: number; finishedAt: string;
}
export interface TestSample {
  /** 0..119 since the test entered 'running'. */
  second: number;
  frames: number;
  /** Running total, first 10 s excluded. */
  videoStalls: number;
  soundOk: boolean;
}

export type TableActivity =
  | { kind: 'play' }
  | { kind: 'fit'; draft: FitDraft }
  /** videoId is null when the test runs without YouTube. */
  | { kind: 'test'; phase: TestPhase; videoId: string | null; endsInMs: number };
export type DmActivity =
  | { kind: 'play' }
  | { kind: 'fit'; draft: FitDraft }
  | { kind: 'test'; phase: TestPhase; withVideo: boolean; endsInMs: number; fps: number | null };

export interface TableView {
  role: 'table'; rev: number; map: MapInfo; tokens: TokenView[];
  fit: Fit | null; activity: TableActivity;
}
export interface TableStatus {
  screen: Screen; audioReady: boolean; map: 'loading' | 'ready' | 'failed';
}
export interface DmView {
  role: 'dm'; rev: number; map: MapInfo; tokens: TokenView[];
  joinCode: string; tableUrl: string;
  /** Not counting this connection. */
  otherDmCount: number;
  tableCount: number;
  /** Only when tableCount is 1. */
  table: TableStatus | null;
  fitState: 'none' | 'done' | 'screen-changed';
  mapOverflows: boolean;
  activity: DmActivity; lastTest: TestResult | null;
}
export type View = DmView | TableView;

export type MoveInput = 'drag' | 'tap' | 'keys' | 'pad'; // later: 'camera'

export type Command =
  | { name: 'token.move'; tokenId: string; to: Square; input: MoveInput }
  | { name: 'fit.open' }
  | { name: 'fit.size'; widthIn: number; heightIn: number } // step 1 to 2
  | { name: 'fit.step'; step: 1 | 2 | 3 }
  | { name: 'fit.select'; corner: CornerIndex }
  | { name: 'fit.nudge'; corner: CornerIndex; dx: number; dy: number } // integers, -20..20
  | { name: 'fit.corner'; corner: CornerIndex; to: Point }
  | { name: 'fit.reset' }
  | { name: 'fit.rescale'; acrossIn: number; downIn: number } // measured length of 10 squares
  | { name: 'fit.save' }
  | { name: 'fit.cancel' }
  | { name: 'test.start'; url: string | null } // null: without YouTube
  | { name: 'test.stop' }
  | { name: 'test.answer'; smooth: boolean }
  | { name: 'table.status'; status: TableStatus }
  | { name: 'test.running' } // sound, and the video if included, are playing
  | { name: 'test.sample'; sample: TestSample }
  | { name: 'test.failed'; reason: 'video-not-loaded' | 'no-sound' };
export type CommandName = Command['name'];

/** The only role table. A connection's role comes from the server, never from a message. */
export const COMMAND_ROLES: Record<CommandName, readonly Role[]> = {
  'token.move': ['dm'],
  'fit.open': ['dm'], 'fit.size': ['dm'], 'fit.step': ['dm'],
  'fit.select': ['dm', 'table'], 'fit.nudge': ['dm', 'table'], 'fit.corner': ['dm', 'table'],
  'fit.reset': ['dm'], 'fit.rescale': ['dm'], 'fit.save': ['dm'], 'fit.cancel': ['dm'],
  'test.start': ['dm'], 'test.stop': ['dm'], 'test.answer': ['dm'],
  'table.status': ['table'], 'test.running': ['table'],
  'test.sample': ['table'], 'test.failed': ['table'],
};

export type ErrorCode =
  | 'not-allowed' | 'unknown-token' | 'off-map'
  | 'no-table' | 'two-tables' | 'busy' | 'wrong-step'
  | 'bad-size' | 'corners-cross' | 'out-of-reach' | 'bad-link'
  | 'sound-locked' | 'table-signed-in' | 'save-failed';
export type Result = { ok: true } | { ok: false; error: ErrorCode };

export interface ClientMessage { t: 'cmd'; id: number; cmd: Command }
export type ServerMessage =
  | { t: 'welcome'; role: Role; build: string }
  | { t: 'view'; view: View }
  | { t: 'result'; id: number; result: Result }
  | { t: 'beat' };

export const CLOSE = { badMessage: 4400, signedOut: 4401, replaced: 4409 } as const;
export const TIMING = {
  beatMs: 2000, clientDeadMs: 5000, serverDeadMs: 6000,
  connectTimeoutMs: 4000, retryMs: [250, 500, 1000, 2000, 3000], wakeStaleMs: 2500,
} as const;
