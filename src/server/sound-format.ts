/**
 * Type and length of a sound file, and what must be overwritten so that it holds no titles. Proves
 * the container, the codec and the length, not that every frame decodes.
 */
import { createPatches, createReader, must, SoundRefused } from './sound-bytes.ts';
import type { Bytes, Patch, Patches, Reader } from './sound-bytes.ts';
import { readM4a } from './sound-m4a.ts';
import { readFrameHeader, readMp3 } from './sound-mp3.ts';
import { readOgg } from './sound-ogg.ts';
import { readWav } from './sound-wav.ts';

export { oggCrc } from './sound-ogg.ts';
export { SoundRefused } from './sound-bytes.ts';
export type { Bytes, Patch } from './sound-bytes.ts';

export const SOUND_FORMATS = ['mp3', 'm4a', 'ogg', 'wav'] as const;
export type SoundFormat = (typeof SOUND_FORMATS)[number];
export interface SoundFacts { format: SoundFormat; durationMs: number; patches: Patch[] }

/** Enough to tell the formats apart. */
export const SOUND_HEAD_BYTES = 12;
export const MAX_DURATION_MS = 24 * 60 * 60_000;

const READERS: Record<SoundFormat, (reader: Reader, patches: Patches) => Promise<number>> = {
  mp3: readMp3, m4a: readM4a, ogg: readOgg, wav: readWav,
};

/** By the first 12 bytes, never by name or by what the client says. */
export function sniff(head: Buffer): SoundFormat | null {
  const text = head.toString('latin1', 0, SOUND_HEAD_BYTES);
  if (text.startsWith('RIFF') && text.slice(8) === 'WAVE') return 'wav';
  if (text.startsWith('OggS')) return 'ogg';
  if (text.slice(4, 8) === 'ftyp') return 'm4a';
  return text.startsWith('ID3') || (head.length >= 4 && readFrameHeader(head, 0)) ? 'mp3' : null;
}

/** Rejects with SoundRefused, or with the reason of `signal`. */
export async function inspect(file: Bytes, signal: AbortSignal): Promise<SoundFacts> {
  const format = sniff(await file.read(0, SOUND_HEAD_BYTES));
  if (!format) throw new SoundRefused('not-a-sound');
  const patches = createPatches();
  try {
    const durationMs = Math.round(await READERS[format](createReader(file, signal), patches));
    must(durationMs >= 1 && durationMs <= MAX_DURATION_MS);
    return { format, durationMs, patches: patches.list };
  } catch (error) {
    // A size in the file that leads outside a buffer.
    if (error instanceof RangeError) throw new SoundRefused('damaged');
    throw error;
  }
}
