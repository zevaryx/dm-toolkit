/** Reads a character out of the PDF that D&D Beyond exports, in a worker thread. */
import type { CharacterDraft } from '../shared/character.ts';
import { PdfRefused } from './pdf.ts';

// Stub: package P.

/** Null: not such a sheet. */
export function toDraft(_fields: Map<string, string>): CharacterDraft | null {
  return null;
}

/** Runs `readFields` and `toDraft` in a worker thread, one at a time. Rejects with PdfRefused. */
export async function readSheet(_path: string, _signal: AbortSignal): Promise<CharacterDraft> {
  throw new PdfRefused('damaged');
}
