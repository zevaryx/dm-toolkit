/** The packs as a new library has them, whatever sounds they have today. */
import { SOUND_PACKS } from '../../src/shared/sound-packs.ts';
import { STARTER_SOUNDS } from '../../src/server/starter-sounds.ts';
import type { StarterSound } from '../../src/server/starter-sounds.ts';

export const inPack = (packId: string): StarterSound[] => STARTER_SOUNDS.filter(({ pack }) => pack === packId);
export const FIRST_ON: readonly string[] = SOUND_PACKS.filter(({ on }) => on).map(({ id }) => id);
/** In the order in which they are added. */
export const FIRST_SOUNDS: readonly StarterSound[] = FIRST_ON.flatMap(inPack);
