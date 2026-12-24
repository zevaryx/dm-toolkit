/** Loads and saves the two small JSON files. */
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkFit } from '../shared/fit.ts';
import type { Corners, Fit, Point, TestReason, TestResult } from '../shared/protocol.ts';

export interface StateFile {
  version: 1;
  /** From phase 1. Kept as it was; tokens now live in the database. */
  tokens: { id: string; col: number; row: number }[];
  fit: Fit | null; lastTest: TestResult | null;
}
export interface DevicesFile {
  version: 1; devices: { id: string; tokenHash: string; secure: boolean; expiresAt: string }[];
}

export interface Store {
  /** Null if there is no usable file. */
  loadState(): Promise<StateFile | null>;
  loadDevices(): Promise<DevicesFile | null>;
  /** Saves a little later, so a burst of changes makes one write. `file` is read at that time. */
  saveStateSoon(file: () => StateFile): void;
  /** Rejects if the write fails. `commit` runs after it, before any later write starts. */
  saveStateNow(file: () => StateFile, commit: () => void): Promise<void>;
  /** Never rejects: a failure is reported in the terminal and tried again by `flush`. */
  saveDevices(file: () => DevicesFile): Promise<void>;
  /** Writes whatever is still waiting. */
  flush(): Promise<void>;
}

const SAVE_DELAY_MS = 250;
const HELD_FILE_WAITS_MS = [20, 50, 100, 200, 400];
/** Windows reports these while a virus scanner holds the file. */
const HELD_FILE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

const VERDICTS = ['pass', 'fail', 'not-finished'] as const;
/** A record, so that a reason missing here is a compile error and not an unreadable file later. */
const REASONS: Record<TestReason, true> = {
  'slow-picture': true, 'video-stalls': true, 'stutter-reported': true,
  'video-not-loaded': true, 'no-sound': true, 'table-disconnected': true,
  'second-table': true, 'stopped': true,
};

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

// ---- Reading: the files may have been edited by hand or cut short

type Fields = Record<string, unknown>;

function fields(v: unknown): Fields {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('expected an object');
  return Object.fromEntries(Object.entries(v));
}
function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Error('expected a list');
  return v;
}
function num(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('expected a number');
  return v;
}
function text(v: unknown): string {
  if (typeof v !== 'string') throw new Error('expected text');
  return v;
}
function flag(v: unknown): boolean {
  if (typeof v !== 'boolean') throw new Error('expected true or false');
  return v;
}
function date(v: unknown): string {
  const s = text(v);
  if (Number.isNaN(Date.parse(s))) throw new Error('expected a date');
  return s;
}
function oneOf<T extends string>(allowed: readonly T[], v: unknown): T {
  const found = allowed.find((a) => a === v);
  if (found === undefined) throw new Error('unexpected value');
  return found;
}
function isReason(v: string): v is TestReason {
  return Object.hasOwn(REASONS, v);
}
function reason(v: unknown): TestReason {
  const s = text(v);
  if (!isReason(s)) throw new Error('unexpected value');
  return s;
}
function version1(v: unknown): 1 {
  if (v !== 1) throw new Error('unknown version');
  return v;
}

function readCorners(v: unknown): Corners {
  const points = list(v).map((p): Point => {
    const { x, y } = fields(p);
    return { x: num(x), y: num(y) };
  });
  const [a, b, c, d] = points;
  if (!a || !b || !c || !d || points.length !== 4) throw new Error('expected 4 corners');
  return [a, b, c, d];
}

function readFit(v: unknown): Fit {
  const f = fields(v);
  const screen = fields(f.screen);
  const fit: Fit = {
    screen: { w: num(screen.w), h: num(screen.h) },
    corners: readCorners(f.corners),
    widthIn: num(f.widthIn), heightIn: num(f.heightIn), savedAt: date(f.savedAt),
  };
  if (checkFit(fit) !== 'ok') throw new Error('the table fit is not usable');
  return fit;
}

function readTest(v: unknown): TestResult {
  const r = fields(v);
  return {
    verdict: oneOf(VERDICTS, r.verdict),
    reasons: list(r.reasons).map(reason),
    withVideo: flag(r.withVideo),
    averageFps: r.averageFps === null ? null : num(r.averageFps),
    lowestFps: r.lowestFps === null ? null : num(r.lowestFps),
    videoStalls: num(r.videoStalls),
    finishedAt: date(r.finishedAt),
  };
}

function readState(v: unknown): StateFile {
  const f = fields(v);
  return {
    version: version1(f.version),
    tokens: list(f.tokens).map((t) => {
      const { id, col, row } = fields(t);
      return { id: text(id), col: num(col), row: num(row) };
    }),
    fit: f.fit === null ? null : readFit(f.fit),
    lastTest: f.lastTest === null ? null : readTest(f.lastTest),
  };
}

function readDevices(v: unknown): DevicesFile {
  const f = fields(v);
  return {
    version: version1(f.version),
    devices: list(f.devices).map((d) => {
      const { id, tokenHash, secure, expiresAt } = fields(d);
      return {
        id: text(id), tokenHash: text(tokenHash), secure: flag(secure), expiresAt: date(expiresAt),
      };
    }),
  };
}

// ---- Files

/** Tries again for a short time while another program holds the file. */
async function whileHeld<T>(job: () => Promise<T>): Promise<T> {
  for (const wait of HELD_FILE_WAITS_MS) {
    try {
      return await job();
    } catch (error) {
      if (!HELD_FILE_CODES.has(codeOf(error) ?? '')) throw error;
      await sleep(wait);
    }
  }
  return job();
}

/** Replaces the file in one step, so a crash leaves either the old or the new content. */
async function replaceFile(path: string, content: string): Promise<void> {
  const temporary = `${path}.tmp`;
  try {
    await rm(temporary, { force: true });
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await whileHeld(() => rename(temporary, path));
  } catch (error) {
    // Best effort: the write error is the one worth reporting.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function openStore(dataDir: string, log: (line: string) => void): Promise<Store> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const statePath = join(dataDir, 'state.json');
  const devicesPath = join(dataDir, 'devices.json');

  let queue: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | null = null;
  /** What still has to reach the disk, because it is waiting or its last write failed. */
  let unsavedState: (() => StateFile) | null = null;
  let unsavedDevices: (() => DevicesFile) | null = null;

  /** One write at a time, for both files. */
  function enqueue(job: () => Promise<void>): Promise<void> {
    const result = queue.then(job);
    queue = result.catch(() => undefined); // each caller handles its own result
    return result;
  }

  async function write(path: string, file: () => StateFile | DevicesFile): Promise<void> {
    try {
      await replaceFile(path, `${JSON.stringify(file(), null, 2)}\n`);
    } catch (error) {
      log(`Could not save ${path}: ${messageOf(error)}`);
      throw error;
    }
  }

  async function putAside(path: string, error: unknown): Promise<null> {
    const bad = `${path}.bad`;
    await whileHeld(() => rename(path, bad));
    log(`Could not read ${path}: ${messageOf(error)}. It is now ${bad}, and the app starts without it.`);
    return null;
  }

  async function load<T>(path: string, read: (v: unknown) => T): Promise<T | null> {
    let content: string;
    try {
      content = await whileHeld(() => readFile(path, 'utf8'));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return null;
      if (codeOf(error) === 'EISDIR') return putAside(path, error); // a folder holds no saved data
      // The data may be good, so starting without it, and later saving over it, would lose it.
      throw new Error(
        `Cannot read ${path}: ${messageOf(error)}. The file was not changed. ` +
        'Close any program that is using it, check that you are allowed to read it, then start the app again.',
        { cause: error },
      );
    }
    try {
      return read(JSON.parse(content));
    } catch (error) {
      return putAside(path, error);
    }
  }

  function writeUnsavedState(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    return enqueue(async () => {
      const file = unsavedState;
      if (!file) return;
      unsavedState = null;
      try {
        await write(statePath, file);
      } catch {
        unsavedState ??= file; // reported by write; tried again with the next change or by flush
      }
    });
  }

  function writeUnsavedDevices(): Promise<void> {
    return enqueue(async () => {
      const file = unsavedDevices;
      if (!file) return;
      unsavedDevices = null;
      try {
        await write(devicesPath, file);
      } catch {
        unsavedDevices ??= file; // as above
      }
    });
  }

  return {
    loadState: () => load(statePath, readState),
    loadDevices: () => load(devicesPath, readDevices),
    saveStateSoon(file) {
      unsavedState = file;
      timer ??= setTimeout(() => void writeUnsavedState(), SAVE_DELAY_MS);
    },
    saveStateNow: (file, commit) =>
      enqueue(async () => {
        await write(statePath, file);
        commit();
      }),
    saveDevices(file) {
      unsavedDevices = file;
      return writeUnsavedDevices();
    },
    async flush() {
      await writeUnsavedState();
      await writeUnsavedDevices();
    },
  };
}
