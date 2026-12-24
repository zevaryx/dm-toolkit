/** File steps that must survive a crash, or another program that holds the file for a moment. */
import { open, rename } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const HELD_FILE_WAITS_MS = [20, 50, 100, 200, 400];
/** Windows reports these while a virus scanner holds the file. */
const HELD_FILE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** Tries again for a short time while another program holds the file. */
export async function whileHeld<T>(job: () => Promise<T>): Promise<T> {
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

export function renameHeld(from: string, to: string): Promise<void> {
  return whileHeld(() => rename(from, to));
}

export async function flushFile(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Makes new names in a folder survive a power cut. Windows cannot open a folder for this. */
export async function flushFolder(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const folder = await open(path, 'r');
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}
