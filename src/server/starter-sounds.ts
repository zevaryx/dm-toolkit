/** The sounds a new library begins with. Each id names a file: assets/sounds/<id>.<format>. */
import type { SoundGroup } from '../shared/protocol.ts';
import type { SoundFormat } from './sound-format.ts';

export interface StarterSound {
  id: string; name: string; group: SoundGroup; tags: readonly string[];
  format: SoundFormat; durationMs: number;
  /** Its place among the quick effects, from 0. Only for effects. */
  quick: number | null;
}

export const STARTER_SOUNDS: readonly StarterSound[] = [
  { id: 'bell', name: 'Bell', group: 'effect', tags: ['town'], format: 'mp3', durationMs: 1593, quick: 0 },
  { id: 'wind', name: 'Wind', group: 'ambience', tags: ['weather'], format: 'mp3', durationMs: 4101, quick: null },
];
