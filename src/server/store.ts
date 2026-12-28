/** Loads and saves the small JSON files. */
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { checkFit } from '../shared/fit.ts';
import type { Corners, DeviceWord, Fit, Point, TestReason, TestResult } from '../shared/protocol.ts';
import { codeOf, flushFolder, renameHeld, whileHeld } from './files.ts';
import { readPassword } from './password.ts';
import type { PasswordFile } from './password.ts';

export interface StateFile {
  version: 1;
  /** From phase 1. Kept as it was; tokens now live in the database. */
  tokens: { id: string; col: number; row: number }[];
  fit: Fit | null; lastTest: TestResult | null;
  /** The table shows its words for both long sides. A file from before has no such field: true. */
  textBothSides: boolean;
}
export interface DevicesFile {
  version: 1; devices: { id: string; tokenHash: string; secure: boolean; expiresAt: string }[];
}
export interface PhonesFile {
  version: 1;
  /** Hash of the allowed table's cookie. */
  table: string | null;
  /** Players have seen one of the characters of this campaign. A file from before has no such field: false. */
  seen: boolean;
  phones: PhoneRecord[];
}
export interface PhoneRecord {
  id: string; tokenHash: string; secure: boolean; number: number; device: DeviceWord;
  tokenId: string;
  /** 180 days after the approval. */
  expiresAt: string;
}

/** A new password, and what must happen with it. */
export interface PasswordChange {
  password: PasswordFile;
  /** Holds only the sign-in of whoever sets the password. */
  devices: DevicesFile;
  /** The devices as they are, for when the password cannot be written. */
  devicesNow(): DevicesFile;
  /** Asked right before the password is written. Throws to stop the change. */
  check(): void;
  /** Runs after the writes, before any later one starts. */
  commit(): void;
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
  /** Null: no phones and no allowed table. */
  loadPhones(): Promise<PhonesFile | null>;
  /** As saveStateNow. */
  savePhonesNow(file: () => PhonesFile, commit: () => void): Promise<void>;
  /** As saveStateSoon. */
  savePhonesSoon(file: () => PhonesFile): void;
  /** Null: there is none. Throws if it cannot be read, since starting without it would remove the password quietly. */
  loadPassword(): Promise<PasswordFile | null>;
  /** Rejects if it cannot be written. */
  savePassword(file: PasswordFile): Promise<void>;
  /**
   * Writes the devices, then the password. Rejects if either fails, and then nothing has changed.
   * A crash in between only signs devices out.
   */
  changePassword(change: PasswordChange): Promise<void>;
  /** Writes whatever is still waiting. */
  flush(): Promise<void>;
}

const SAVE_DELAY_MS = 250;
const PASSWORD_FILE = 'password.json';

const DEVICE_WORDS = ['iPhone', 'iPad', 'Android', 'Mac or iPad', 'Computer'] as const satisfies readonly DeviceWord[];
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
    textBothSides: f.textBothSides === undefined ? true : flag(f.textBothSides),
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

function twoDigits(v: unknown): number {
  const n = num(v);
  if (!Number.isInteger(n) || n < 10 || n > 99) throw new Error('expected a number from 10 to 99');
  return n;
}

function readPhones(v: unknown): PhonesFile {
  const f = fields(v);
  return {
    version: version1(f.version),
    table: f.table === null ? null : text(f.table),
    seen: f.seen === undefined ? false : flag(f.seen),
    phones: list(f.phones).map((p) => {
      const { id, tokenHash, secure, number, device, tokenId, expiresAt } = fields(p);
      return {
        id: text(id), tokenHash: text(tokenHash), secure: flag(secure), number: twoDigits(number),
        device: device === null ? null : oneOf(DEVICE_WORDS, device), tokenId: text(tokenId), expiresAt: date(expiresAt),
      };
    }),
  };
}

// ---- Files

/** Replaces the file in one step, so a crash leaves either the old or the new content. */
export async function replaceFile(path: string, content: string): Promise<void> {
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
    await renameHeld(temporary, path);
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
  const phonesPath = join(dataDir, 'phones.json');
  const passwordPath = join(dataDir, PASSWORD_FILE);

  let queue: Promise<void> = Promise.resolve();
  /** What still has to reach the disk, because its last write failed. */
  let unsavedDevices: (() => DevicesFile) | null = null;

  /** One write at a time, for all files. */
  function enqueue(job: () => Promise<void>): Promise<void> {
    const result = queue.then(job);
    queue = result.catch(() => undefined); // each caller handles its own result
    return result;
  }

  async function write(path: string, file: () => StateFile | DevicesFile | PhonesFile | PasswordFile): Promise<void> {
    try {
      await replaceFile(path, `${JSON.stringify(file(), null, 2)}\n`);
    } catch (error) {
      log(`Could not save ${path}: ${messageOf(error)}`);
      throw error;
    }
  }

  async function putAside(path: string, error: unknown): Promise<null> {
    const bad = `${path}.bad`;
    await renameHeld(path, bad);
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

  /** A file that is saved a little later, or now if something waits for it. */
  function createSaver<T extends StateFile | PhonesFile>(path: string): {
    soon(file: () => T): void; now(file: () => T, commit: () => void): Promise<void>; flush(): Promise<void>;
  } {
    let timer: NodeJS.Timeout | null = null;
    /** Waits, or its last write failed. */
    let unsaved: (() => T) | null = null;
    function flush(): Promise<void> {
      if (timer) clearTimeout(timer);
      timer = null;
      return enqueue(async () => {
        const file = unsaved;
        if (!file) return;
        unsaved = null;
        try {
          await write(path, file);
        } catch {
          unsaved ??= file; // reported by write; tried again with the next change or by flush
        }
      });
    }
    return {
      soon(file) {
        unsaved = file;
        timer ??= setTimeout(() => void flush(), SAVE_DELAY_MS);
      },
      now: (file, commit) =>
        enqueue(async () => {
          await write(path, file);
          commit();
        }),
      flush,
    };
  }
  const state = createSaver<StateFile>(statePath);
  const phones = createSaver<PhonesFile>(phonesPath);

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

  async function loadPassword(): Promise<PasswordFile | null> {
    try {
      return readPassword(JSON.parse(await whileHeld(() => readFile(passwordPath, 'utf8'))));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return null;
      throw new Error('The saved password could not be read, so the app did not start. ' +
        'Run it once with --reset-password, then start again.', { cause: error });
    }
  }

  return {
    loadPassword,
    savePassword: (file) => enqueue(() => write(passwordPath, () => file)),
    changePassword: (change) =>
      enqueue(async () => {
        try {
          await write(devicesPath, () => change.devices);
          change.check();
          await write(passwordPath, () => change.password);
        } catch (error) {
          // Right after this job. If it fails too, `flush` tries again.
          unsavedDevices = change.devicesNow;
          void writeUnsavedDevices();
          throw error;
        }
        change.commit();
      }),
    loadState: () => load(statePath, readState),
    loadDevices: () => load(devicesPath, readDevices),
    loadPhones: () => load(phonesPath, readPhones),
    saveStateSoon: state.soon, saveStateNow: state.now,
    savePhonesSoon: phones.soon, savePhonesNow: phones.now,
    saveDevices(file) {
      unsavedDevices = file;
      return writeUnsavedDevices();
    },
    async flush() {
      await state.flush();
      await phones.flush();
      await writeUnsavedDevices();
    },
  };
}

/**
 * For the --reset-password flag, also for damaged files. False if there was no password. The caller
 * makes sure that the app does not run. The devices go first, so a crash in between leaves no
 * sign-in from before the reset.
 */
export async function removePasswordOffline(dataDir: string): Promise<boolean> {
  const path = join(dataDir, PASSWORD_FILE);
  if (!existsSync(path)) return false;
  for (const file of [join(dataDir, 'devices.json'), path]) {
    // The other name is left over from a crash during a save.
    for (const name of [`${file}.tmp`, file]) await whileHeld(() => rm(name, { recursive: true, force: true }));
    await flushFolder(dataDir);
  }
  return true;
}

export interface Welcome { isDue(): boolean; end(): Promise<void> }

/**
 * Whether to show the welcome, which only a new install gets. Call it before the campaign is made
 * and before the state is loaded, because both are how older data is known.
 */
export async function openWelcome(dataDir: string, isNewCampaign: boolean): Promise<Welcome> {
  const path = join(dataDir, 'first-run');
  if (isNewCampaign && !existsSync(join(dataDir, 'state.json'))) {
    await (await open(path, 'a', 0o600)).close();
  }
  let isDue = existsSync(path);
  return {
    isDue: () => isDue,
    async end() {
      await rm(path, { force: true });
      isDue = false;
    },
  };
}

/** For the --restore flag: with another campaign, what players have seen starts again. */
export async function forgetSeenOffline(dataDir: string, log: (line: string) => void): Promise<void> {
  const store = await openStore(dataDir, log);
  const file = await store.loadPhones();
  if (file?.seen) await store.savePhonesNow(() => ({ ...file, seen: false }), () => undefined);
}
