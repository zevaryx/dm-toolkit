/** The small screen Note, for a token or a map. Not built yet: what opens it is hidden. */
import type { NotePlace } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';

export function createNoteSheet(ctx: DmContext): { open(at: NotePlace): void } {
  return { open() {} };
}
