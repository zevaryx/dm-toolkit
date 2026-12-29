/** Checks a campaign file, keeps it until the DM decides, and puts it in place of the campaign. */
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { SOUND_LIMITS } from '../shared/protocol.ts';
import type { ErrorCode, ImportInfo, Result } from '../shared/protocol.ts';
import { fill, FileRefused, freeBytes, HASH_BYTES, insertRows, PIECE_BYTES, readHeader, readPieces } from './campaign-file.ts';
import type { FileHeader, FileKind, OpenedFile, PlacedFile } from './campaign-file.ts';
import { readHandouts } from './campaign-handouts.ts';
import type { HandoutRow } from './campaign-handouts.ts';
import { newId, readMaps, readPlayers } from './campaign.ts';
import type { MapRow, PlayerRow } from './campaign.ts';
import { BackupFailed, SaveFailed, StorageLost } from './db.ts';
import type { Db } from './db.ts';
import { renameHeld } from './files.ts';
import { ImageFailure } from './images.ts';
import type { Images, PictureUse, PreparedPicture } from './images.ts';
import { migrate, MIGRATIONS } from './schema.ts';
import type { SoundFiles } from './sound-files.ts';
import { SoundRefused } from './sound-format.ts';
import { addSound, copySounds, readSounds } from './sound-library.ts';
import type { SoundRow, SoundSource } from './sound-library.ts';
import { STARTER_SOUNDS } from './starter-sounds.ts';

export interface CampaignImports {
  /**
   * Checks an uploaded file and moves it to where it waits, in place of the one before. Throws
   * FileRefused. `deviceId`: the sign-in that sent it, for `has`.
   */
  take(path: string, signal: AbortSignal, deviceId?: string | null): Promise<ImportInfo>;
  /** Only for the device that sent it: every DM page learns the id once an import of it begins, and the file may wait on. */
  has(importId: string, deviceId?: string | null): boolean;
  /** Removes the waiting file, if it is this one. Stops an import of it that runs, unless it is too late. */
  forget(importId: string): Promise<void>;
  /**
   * Swaps the campaign. The caller has stopped all changes, and reads the new database afterwards.
   * `onStart` is called once there is room for it. `count` is the number of sounds left out. After 'no-space'
   * and 'backup-failed' the file waits on, for another try. Throws StorageLost; any other error counts as
   * 'import-failed'.
   */
  replace(importId: string, onPercent: (percent: number) => void, onStart?: () => void): Promise<Result>;
}

export interface CampaignImportsOptions {
  dataDir: string; db: Db; images: Pick<Images, 'prepare' | 'cut' | 'remove'>;
  soundFiles: Pick<SoundFiles, 'keep' | 'open' | 'remove'>; log(line: string): void;
  /** For tests: what may still be written to the disk. */
  free?(): Promise<number>;
  /** For tests. */
  checkMs?: number; keepMs?: number; replaceMs?: number;
}

const JOB_FILE = fileURLToPath(new URL('./campaign-file-job.ts', import.meta.url));
const CHECK_MS = 30_000;
const KEEP_MS = 60 * 60_000;
const REPLACE_MS = 30 * 60_000;
/** Less than this after a failure of the disk means that it is full. */
const ROOM_FOR_A_JOB = 100_000_000;
/** The rest is for the database. */
const FILES_PERCENT = 95;

/** Ends an import with this answer. */
class Stopped extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

interface WaitingFile { id: string; path: string; headerHash: string; deviceId: string | null }
/** Ids of files that were made for an import. */
interface Created { pictures: string[]; sounds: string[] }
type Counts = Omit<ImportInfo, 'importId' | 'madeAt'>;

/** The child has read a stranger's file, so its reply is not trusted either. */
function readReply(reply: unknown): Counts | FileRefused['code'] {
  if (typeof reply !== 'object' || reply === null || !('ok' in reply)) return 'damaged';
  const good = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1e6;
  if (reply.ok === true && 'maps' in reply && 'tokens' in reply && 'handouts' in reply && 'scenes' in reply) {
    const { maps, tokens, handouts, scenes } = reply;
    if (good(maps) && good(tokens) && good(handouts) && good(scenes)) return { maps, tokens, handouts, scenes };
  }
  const error = 'error' in reply ? reply.error : null;
  return error === 'not-ours' || error === 'newer' ? error : 'damaged';
}

/** Settles once the child is gone. It has no environment, little memory and little time. */
function checkInChild(path: string, ms: number, signal: AbortSignal): Promise<Counts> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const { SystemRoot } = process.env; // Windows programs do not start without it
    const child = fork(JOB_FILE, {
      execArgv: ['--max-old-space-size=256'], env: SystemRoot === undefined ? {} : { SystemRoot },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let reply: unknown = null;
    const kill = (): void => void child.kill('SIGKILL');
    const timer = setTimeout(kill, ms);
    const stopWaiting = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
    };
    signal.addEventListener('abort', kill, { once: true });
    child.on('message', (message) => {
      reply = message;
      kill();
    });
    child.on('error', (cause) => {
      if (child.pid !== undefined) return; // `exit` follows
      stopWaiting();
      reject(new Error('The check of a campaign file could not start.', { cause }));
    });
    child.on('exit', () => {
      stopWaiting();
      const read = readReply(reply); // none if it crashed, or was too slow
      if (signal.aborted) reject(signal.reason);
      else if (typeof read === 'string') reject(new FileRefused(read));
      else resolve(read);
    });
    child.send(path, (error) => {
      if (error) kill(); // `exit` reports it
    });
  });
}

/** What the files of the campaign became here. Each gets a new id, so nothing in the file names a path. */
interface NewFiles {
  maps: Map<string, { pictureId: string; grid: { gridId: string; tilePx: number } | null }>;
  handouts: Map<string, PreparedPicture>;
  portraits: Map<string, string>;
  /** By the sound's id in the file: the one in the library, a new one, or null for one that is left out. */
  sounds: Map<string, { have: string } | { add: SoundSource } | null>;
}

/** The file's own words, its paths and its messages never reach the terminal. */
function reasonFor(error: unknown): string {
  if (error instanceof ImageFailure) return 'a picture could not be used';
  if (error instanceof SoundRefused) return 'a sound could not be used';
  if (error instanceof FileRefused) return 'the file has changed';
  if (error instanceof SaveFailed || isDiskError(error)) return 'the disk did not take it';
  return 'the new campaign was refused';
}
const isDiskError = (error: unknown): boolean => error instanceof Error && 'syscall' in error;
const isDiskFailure = (error: unknown): boolean =>
  error instanceof SaveFailed || isDiskError(error) || (error instanceof ImageFailure && error.code === 'save-failed');

/** For sounds that have no file. */
function isSameSource(a: SoundSource, b: SoundSource): boolean {
  if (a.kind === 'starter') return b.kind === 'starter' && a.starterId === b.starterId;
  return a.kind === 'youtube' && b.kind === 'youtube' && a.videoId === b.videoId;
}

/** A built-in sound as this app has it, whatever the file says. One that this version does not have stays as it is. */
function asBuiltIn(source: Extract<SoundSource, { kind: 'starter' }>): SoundSource {
  const own = STARTER_SOUNDS.find(({ id }) => id === source.starterId);
  return own ? { ...source, format: own.format, durationMs: own.durationMs } : source;
}

type Rows = { maps: MapRow[]; handouts: HandoutRow[]; players: PlayerRow[]; sounds: SoundRow[] };
/** The rows that name files, as this version of the app sees them. The child has accepted them. */
function readRows(header: FileHeader): Rows {
  const sql = new DatabaseSync(':memory:');
  try {
    migrate(sql, MIGRATIONS.slice(0, header.schema));
    insertRows(sql, header);
    migrate(sql, MIGRATIONS);
    return { maps: readMaps(sql), handouts: readHandouts(sql), players: readPlayers(sql), sounds: readSounds(sql) };
  } finally {
    sql.close();
  }
}

/** Fills the new database: the rows of the file with the new ids, and this app's own library of sounds, with the packs on that the file has on. */
function writeCampaign(next: DatabaseSync, live: DatabaseSync, header: FileHeader, made: NewFiles): void {
  migrate(next, MIGRATIONS.slice(0, header.schema));
  insertRows(next, header);
  migrate(next, MIGRATIONS);
  const sounds = new Map(readSounds(next).map((sound) => [sound.id, sound]));
  const ids = new Map<string, string>();
  copySounds(live, next, () => {
    for (const [id, now] of made.sounds) {
      const sound = sounds.get(id);
      if (!now || !sound) ids.set(id, newId());
      else ids.set(id, 'have' in now ? now.have : addAgain(next, { ...sound, source: now.add }));
    }
  });
  next.exec('BEGIN IMMEDIATE');
  try {
    // Nothing reads these without a grid, so nothing has checked them.
    next.exec(`UPDATE map SET tile_px = NULL, x0 = NULL, y0 = NULL, cell_w = NULL, cell_h = NULL, cols = NULL, rows = NULL,
      revealed = NULL, centre_x = NULL, centre_y = NULL WHERE grid_id IS NULL`);
    // JSON may be padded, so it is written anew.
    for (const { id, conditions } of next.prepare('SELECT id, conditions FROM token').all()) {
      next.prepare('UPDATE token SET conditions = ? WHERE id = ?').run(JSON.stringify(JSON.parse(String(conditions))), String(id));
    }
    const setMap = next.prepare('UPDATE map SET picture_id = ?, grid_id = ?, tile_px = ? WHERE id = ?');
    for (const { id } of readMaps(next)) {
      const files = made.maps.get(id);
      if (!files) throw new Error('A map has no picture.');
      setMap.run(files.pictureId, files.grid?.gridId ?? null, files.grid?.tilePx ?? null, id);
    }
    for (const { id, picture } of readHandouts(next)) {
      const now = made.handouts.get(id);
      if (now) {
        next.prepare('UPDATE handout SET picture_id = ?, width_px = ?, height_px = ? WHERE id = ?')
          .run(now.pictureId, now.widthPx, now.heightPx, id);
      } else if (picture) next.prepare('UPDATE handout SET picture_id = ? WHERE id = ?').run(newId(), id);
    }
    for (const { id, portraitId } of readPlayers(next)) {
      if (portraitId === null) continue;
      next.prepare('UPDATE token SET portrait_id = ? WHERE id = ?').run(made.portraits.get(id) ?? newId(), id);
    }
    const nowOf = (id: unknown): string => ids.get(String(id)) ?? newId(); // not in the file: missing here too
    for (const { id, music_id: music, ambience } of next.prepare('SELECT id, music_id, ambience FROM scene').all()) {
      const list: unknown = JSON.parse(String(ambience));
      next.prepare('UPDATE scene SET music_id = ?, ambience = ? WHERE id = ?').run(
        music === null ? null : nowOf(music),
        JSON.stringify([...new Set(Array.isArray(list) ? list.map(nowOf) : [])]), String(id));
    }
    next.exec('COMMIT');
  } catch (error) {
    if (next.isTransaction) next.exec('ROLLBACK');
    throw error;
  }
}

/** A sound of the file in this library. Its place among the quick effects is this DM's own choice. */
function addAgain(sql: DatabaseSync, sound: SoundRow): string {
  const id = addSound(sql, sound);
  sql.prepare('UPDATE sound SET volume = ?, loop = ? WHERE id = ?')
    .run(sound.volume, Number(sound.loop || sound.group === 'ambience'), id);
  return id;
}

export function createCampaignImports(o: CampaignImportsOptions): CampaignImports {
  const { dataDir, db, images, soundFiles } = o;
  const free = o.free ?? (() => freeBytes(dataDir));
  const tmp = (end: string): string => join(dataDir, 'tmp', `${newId()}.${end}`);
  let waiting: (WaitingFile & { timer: NodeJS.Timeout }) | null = null;
  let running: { id: string; stop: AbortController } | null = null;

  function wait(file: WaitingFile): void {
    const timer = setTimeout(() => void drop().catch(() => undefined), o.keepMs ?? KEEP_MS).unref();
    waiting = { ...file, timer };
  }
  async function drop(): Promise<void> {
    const file = waiting;
    waiting = null;
    if (!file) return;
    clearTimeout(file.timer);
    await rm(file.path, { force: true });
  }

  // ---- One file after the other

  /** The hash of a file of the library. Null if it has another size, or cannot be read. */
  async function hashSound(source: SoundSource, size: number, signal: AbortSignal): Promise<Buffer | null> {
    const sound = await soundFiles.open(source).catch(() => null);
    if (!sound) return null;
    try {
      if (sound.size !== size) return null;
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(PIECE_BYTES);
      for (;;) {
        signal.throwIfAborted();
        const { bytesRead } = await sound.file.read(buffer, 0, buffer.length);
        if (bytesRead === 0) return hash.digest();
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      await sound.file.close();
    }
  }

  async function unpack(
    file: FileHandle, { header, files }: OpenedFile, signal: AbortSignal, created: Created,
    onPercent: (percent: number) => void,
  ): Promise<NewFiles> {
    const made: NewFiles = { maps: new Map(), handouts: new Map(), portraits: new Map(), sounds: new Map() };
    const rows = readRows(header);
    const total = files.reduce((sum, { bytes }) => sum + bytes, 0);
    let done = 0;
    const by = (kind: FileKind): Map<string, PlacedFile> =>
      new Map(files.filter((entry) => entry.kind === kind).map((entry) => [entry.id, entry]));

    /** Copies one file out by its place, and treats it as an upload. */
    async function use<T>(entry: PlacedFile, work: (path: string) => Promise<T>): Promise<T> {
      const path = tmp('part');
      try {
        const out = await open(path, 'wx', 0o600);
        try {
          await readPieces(file, entry, signal, (piece) => out.writeFile(piece));
        } finally {
          await out.close();
        }
        const result = await work(path);
        done += entry.bytes;
        onPercent(Math.floor((FILES_PERCENT * done) / total));
        return result;
      } finally {
        await rm(path, { force: true });
      }
    }
    async function prepare(entry: PlacedFile, kind: PictureUse): Promise<PreparedPicture> {
      const picture = await use(entry, (path) => images.prepare(path, signal, kind));
      created.pictures.push(picture.pictureId);
      return picture;
    }

    const maps = by('map');
    for (const { id, picture: { pictureId, widthPx, heightPx }, play } of rows.maps) {
      const entry = maps.get(pictureId);
      if (!entry) throw new FileRefused('damaged');
      const picture = await prepare(entry, 'map');
      if (picture.widthPx !== widthPx || picture.heightPx !== heightPx) throw new Error('A map has another size.');
      const grid = play && (await images.cut(picture, play.grid));
      signal.throwIfAborted();
      made.maps.set(id, { pictureId: picture.pictureId, grid });
    }
    const handouts = by('handout');
    for (const { id, picture } of rows.handouts) {
      const entry = picture && handouts.get(picture.pictureId);
      if (entry) made.handouts.set(id, await prepare(entry, 'handout'));
    }
    const portraits = by('portrait');
    for (const { id, portraitId } of rows.players) {
      const entry = portraitId === null ? undefined : portraits.get(portraitId);
      // It is square already, so all of it is kept.
      if (entry) made.portraits.set(id, (await prepare(entry, 'portrait')).pictureId);
    }

    const library = readSounds(db.sql);
    /** The library's sound with the same bytes and in the same group. The container's hash was checked before. */
    async function findSame(entry: PlacedFile, group: string): Promise<string | null> {
      const expected = Buffer.alloc(HASH_BYTES);
      await fill(file, expected, entry.at + entry.bytes);
      for (const { id, group: ownGroup, source } of library) {
        if (source.kind !== 'file' || ownGroup !== group) continue;
        if ((await hashSound(source, entry.bytes, signal))?.equals(expected)) return id;
      }
      return null;
    }
    let room = SOUND_LIMITS.sounds - library.length;
    const sounds = by('sound');
    for (const { id, group, source } of rows.sounds) {
      const entry = source.kind === 'file' ? sounds.get(source.fileId) : undefined;
      const have = source.kind === 'file' ? entry && (await findSame(entry, group))
        : library.find((own) => own.group === group && isSameSource(own.source, source))?.id;
      if (have) {
        made.sounds.set(id, { have });
        continue;
      }
      if (room <= 0) {
        made.sounds.set(id, null);
        continue;
      }
      room -= 1;
      if (source.kind === 'starter') made.sounds.set(id, { add: asBuiltIn(source) });
      else if (source.kind === 'youtube') made.sounds.set(id, { add: source });
      else if (!entry) made.sounds.set(id, { add: { ...source, fileId: newId() } });
      else {
        const { fileId, format, durationMs } = await use(entry, (path) => soundFiles.keep(path, signal));
        created.sounds.push(fileId);
        made.sounds.set(id, { add: { kind: 'file', fileId, format, durationMs } });
      }
    }
    return made;
  }

  /** Removes the new files after a failure. Only the campaign of the file can name them, so none of it stays. */
  async function removeUnused(created: Created): Promise<void> {
    if (readMaps(db.sql).some(({ picture }) => created.pictures.includes(picture.pictureId))) return; // it is in place
    for (const id of created.pictures) await images.remove(id).catch(() => undefined);
    for (const id of created.sounds) await soundFiles.remove(id).catch(() => undefined);
  }

  async function run(
    { path, headerHash }: WaitingFile, signal: AbortSignal, onPercent: (percent: number) => void, onStart: () => void,
  ): Promise<Result> {
    const created: Created = { pictures: [], sounds: [] };
    const file = await open(path, 'r');
    try {
      const { page_count: pages } = db.sql.prepare('PRAGMA page_count').get() ?? {};
      const { page_size: pageSize } = db.sql.prepare('PRAGMA page_size').get() ?? {};
      if ((await free()) < (await file.stat()).size + 2 * Number(pages) * Number(pageSize)) throw new Stopped('no-space');
      const opened = await readHeader(file);
      if (opened.headerHash !== headerHash) throw new FileRefused('damaged');
      signal.throwIfAborted();
      onStart();
      const made = await unpack(file, opened, signal, created, onPercent);
      await db.replaceWith('before-import', (next, live) => writeCampaign(next, live, opened.header, made),
        () => signal.throwIfAborted());
      onPercent(100);
      return { ok: true, count: [...made.sounds.values()].filter((sound) => sound === null).length };
    } catch (error) {
      if (error instanceof StorageLost) throw error; // nothing may be removed now
      await removeUnused(created).catch(() => undefined); // the sweep does it later
      throw error;
    } finally {
      await file.close();
    }
  }

  return {
    async take(path, signal, deviceId = null) {
      await drop();
      const counts = await checkInChild(path, o.checkMs ?? CHECK_MS, signal);
      const file = await open(path, 'r');
      let opened: OpenedFile;
      try {
        opened = await readHeader(file);
        for (const entry of opened.files) await readPieces(file, entry, signal, () => undefined);
      } finally {
        await file.close();
      }
      const id = newId();
      const kept = tmp('import');
      await renameHeld(path, kept);
      wait({ id, path: kept, headerHash: opened.headerHash, deviceId });
      return { importId: id, madeAt: opened.header.madeAt, ...counts };
    },
    has: (importId, deviceId = null) => waiting?.id === importId && waiting.deviceId === deviceId,
    async forget(importId) {
      if (running?.id === importId) running.stop.abort();
      if (waiting?.id === importId) await drop().catch(() => undefined); // removed at the next start if not now
    },
    async replace(importId, onPercent, onStart = () => undefined) {
      const file = waiting;
      if (!file || file.id !== importId) return { ok: false, error: 'unknown-import' };
      waiting = null;
      clearTimeout(file.timer);
      const stop = new AbortController();
      running = { id: importId, stop };
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(o.replaceMs ?? REPLACE_MS)]);
      let last = 0;
      let mayTryAgain = false;
      const refuse = (error: ErrorCode): Result => {
        mayTryAgain = error === 'no-space' || error === 'backup-failed';
        return { ok: false, error };
      };
      try {
        const result = await run(file, signal, (percent) => {
          if (percent !== last) onPercent(percent);
          last = percent;
        }, onStart);
        o.log('Campaign imported.');
        return result;
      } catch (error) {
        if (error instanceof StorageLost) throw error;
        if (error instanceof Stopped) return refuse(error.code);
        if (error instanceof BackupFailed) return refuse('backup-failed');
        o.log(`Could not import the campaign: ${signal.aborted ? 'it was stopped' : reasonFor(error)}.`);
        const isFull = isDiskFailure(error) && (await free().catch(() => 0)) < ROOM_FOR_A_JOB;
        return refuse(isFull ? 'no-space' : 'import-failed');
      } finally {
        running = null;
        if (mayTryAgain && !stop.signal.aborted && !waiting) wait(file);
        else await rm(file.path, { force: true }).catch(() => undefined); // removed at the next start if not now
      }
    },
  };
}
