/** The child process of sheet-reader.ts. It reads one PDF from a stranger and is then killed. */
import { readFile, stat } from 'node:fs/promises';
import { LIMITS } from '../shared/protocol.ts';
import { PdfRefused, readFields } from './pdf.ts';
import { toDraft } from './sheet-reader.ts';
import type { SheetReply } from './sheet-reader.ts';

async function read(path: string): Promise<SheetReply> {
  if ((await stat(path)).size > LIMITS.pdfBytes) return { ok: false, reason: 'damaged' };
  const draft = toDraft(readFields(await readFile(path)));
  return draft ? { ok: true, draft } : { ok: false, reason: 'not-a-character' };
}

// The app is gone. A normal exit would wait for the reading.
process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
process.once('message', (path) => {
  void read(String(path))
    .catch((error: unknown): SheetReply => ({ ok: false, reason: error instanceof PdfRefused ? error.reason : 'damaged' }))
    .then((reply) => process.send?.(reply));
});
