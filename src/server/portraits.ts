/** The portraits of players, in memory, and the random addresses under which table and phones get them. */
import type { Images } from './images.ts';

export interface Portraits {
  /** Reads what is new, forgets what no player has. Call after the start, a change of portrait and a restore. */
  sync(pictureIds: readonly string[]): Promise<void>;
  /** 'portrait/<22 characters>', or null when missing or not read yet. */
  artFor(pictureId: string): string | null;
  state(pictureId: string): 'ok' | 'missing';
  /** Null for unknown and dead addresses alike. */
  get(address: string): Buffer | null;
  /** After a restore or an import: all addresses die. */
  forgetAll(): void;
}

// Stub: package P.
export function createPortraits(_o: { images: Pick<Images, 'read'>; log(line: string): void }): Portraits {
  return {
    sync: async () => undefined, artFor: () => null, state: () => 'missing', get: () => null,
    forgetAll: () => undefined,
  };
}
