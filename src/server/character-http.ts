/** Reading a character sheet, uploading a portrait, and the portraits that players see. */
import type { Routes } from './http.ts';
import type { Images } from './images.ts';
import type { Portraits } from './portraits.ts';
import type { Uploads } from './upload-http.ts';

/** Portraits that were uploaded and that no player has yet. Only these are accepted, once. */
export interface NewPortraits {
  add(pictureId: string): void;
  has(pictureId: string): boolean;
  /** A player has it now. */
  use(pictureId: string): void;
}

/** In memory only: the sweep at the next start removes those that nobody used. */
export function createNewPortraits(): NewPortraits {
  const ids = new Set<string>();
  return {
    add: (id) => void ids.add(id),
    has: (id) => ids.has(id),
    use: (id) => void ids.delete(id),
  };
}

export interface CharacterRoutesOptions {
  images: Images; uploads: Uploads; newPortraits: NewPortraits;
  portraits: Pick<Portraits, 'get'>;
}

// Stub: package P. An address that no routes know is answered with 404.
export function createCharacterRoutes(_o: CharacterRoutesOptions): Routes {
  return { handle: async () => false };
}
