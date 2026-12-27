/** Keeps the files of uploaded sounds in data/sounds, and opens them and the starter sounds. */
import { chmod, mkdir, open, readdir, rm, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { newId } from './campaign.ts';
import { isGoodSource } from './campaign-check.ts';
import { SaveFailed } from './db.ts';
import { flushFolder, renameHeld } from './files.ts';
import { PIECE } from './sound-bytes.ts';
import { inspect, SoundRefused } from './sound-format.ts';
import type { Bytes, Patch, SoundFormat } from './sound-format.ts';
import type { SoundSource } from './sound-library.ts';

const FILE_NAME = /^[A-Za-z0-9_-]{22}$/;
const TYPES: Record<SoundFormat, string> = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
};

export interface OpenSound { file: FileHandle; size: number; type: string }
export interface SoundFiles {
  /** Checks, cleans and moves a finished upload. Rejects with SoundRefused or SaveFailed, leaving nothing. */
  keep(tmpFile: string, signal: AbortSignal): Promise<{ fileId: string; format: SoundFormat; durationMs: number }>;
  /** The caller closes the file. Null if it is missing or empty, or for a video. Rejects if it cannot be opened now. */
  open(source: SoundSource): Promise<OpenSound | null>;
  /** As of the last `look` or failed `open`. False for a video. */
  isMissing(source: SoundSource): boolean;
  /** Finds out again which files there are. */
  look(): Promise<void>;
  /** Called when `open` finds a file gone. */
  onMissing(listener: () => void): void;
  /** Only for an upload that was refused. */
  remove(fileId: string): Promise<void>;
  /** Rejects after doing what it can if some files could not be removed. */
  sweep(inUse: ReadonlySet<string>): Promise<void>;
}

/** Windows refuses to open a folder. */
const isGone = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'EISDIR');

async function write(file: FileHandle, patches: readonly Patch[]): Promise<void> {
  const zeros = Buffer.alloc(PIECE);
  for (const patch of patches) {
    if ('bytes' in patch) {
      await file.write(patch.bytes, 0, patch.bytes.length, patch.at);
      continue;
    }
    for (let done = 0; done < patch.zero; done += PIECE) {
      await file.write(zeros, 0, Math.min(PIECE, patch.zero - done), patch.at + done);
    }
  }
}

/** Checks a file and overwrites its titles. */
async function clean(path: string, signal: AbortSignal): Promise<{ format: SoundFormat; durationMs: number }> {
  const file = await open(path, 'r+');
  try {
    const bytes: Bytes = {
      size: (await file.stat()).size,
      async read(at, length) {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, at);
        return buffer.subarray(0, bytesRead);
      },
    };
    const { format, durationMs, patches } = await inspect(bytes, signal);
    await write(file, patches);
    await file.sync();
    return { format, durationMs };
  } finally {
    await file.close();
  }
}

/** `assetsDir` holds sounds/<starter id>.<format>. */
export function createSoundFiles(dataDir: string, assetsDir: string): SoundFiles {
  const home = join(dataDir, 'sounds');
  const starters = join(assetsDir, 'sounds');
  const listeners: (() => void)[] = [];
  const present = { file: new Set<string>(), starter: new Set<string>() };
  let last: Promise<unknown> = Promise.resolve();

  const nameOf = (source: Exclude<SoundSource, { kind: 'youtube' }>): string =>
    source.kind === 'file' ? source.fileId : `${source.starterId}.${source.format}`;

  async function keep(tmpFile: string, signal: AbortSignal): ReturnType<SoundFiles['keep']> {
    signal.throwIfAborted();
    const fileId = newId();
    const path = join(home, fileId);
    try {
      const facts = await clean(tmpFile, signal);
      signal.throwIfAborted();
      await mkdir(home, { recursive: true, mode: 0o700 });
      await chmod(tmpFile, 0o600);
      await renameHeld(tmpFile, path);
      try {
        await flushFolder(home);
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
      present.file.add(fileId);
      return { fileId, ...facts };
    } catch (error) {
      if (error instanceof SoundRefused || !(error instanceof Error && 'syscall' in error)) throw error;
      throw new SaveFailed('The sound could not be saved.', { cause: error });
    }
  }

  return {
    keep(tmpFile, signal) {
      const job = last.then(() => keep(tmpFile, signal)); // one at a time
      last = job.catch(() => undefined);
      return job;
    },
    async open(source) {
      if (source.kind === 'youtube' || !isGoodSource(source)) return null;
      const name = nameOf(source);
      let file: FileHandle | null = null;
      try {
        file = await open(join(source.kind === 'file' ? home : starters, name), 'r');
        const info = await file.stat();
        if (info.isFile() && info.size > 0) return { file, size: info.size, type: TYPES[source.format] };
        await file.close();
      } catch (error) {
        await file?.close();
        // Too many open files, for example, says nothing about this one.
        if (!isGone(error)) throw error;
      }
      if (present[source.kind].delete(name)) for (const listener of listeners) listener();
      return null;
    },
    isMissing: (source) => source.kind !== 'youtube' && !present[source.kind].has(nameOf(source)),
    async look() {
      for (const [kind, dir] of [['file', home], ['starter', starters]] as const) {
        const names = await readdir(dir).catch(() => []); // no folder, no files
        present[kind] = new Set(names);
      }
    },
    onMissing(listener) {
      listeners.push(listener);
    },
    async remove(fileId) {
      if (!FILE_NAME.test(fileId)) throw new Error('Not a sound id.');
      present.file.delete(fileId);
      await rm(join(home, fileId), { force: true });
    },
    async sweep(inUse) {
      const failures: unknown[] = [];
      for (const entry of await readdir(home, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isFile() || !FILE_NAME.test(entry.name) || inUse.has(entry.name)) continue;
        await unlink(join(home, entry.name)).catch((error: unknown) => failures.push(error));
      }
      if (failures.length > 0) throw new AggregateError(failures, 'Some old sounds could not be removed.');
    },
  };
}
