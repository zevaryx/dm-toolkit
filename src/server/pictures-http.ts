/** PLACEHOLDER with the interface from the design. Replaced by the real file on merge. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STARTER_TOKENS } from '../shared/starters.ts';
import { staticFile } from './http.ts';
import type { StaticFile } from './http.ts';
import type { Images, PreparedPicture } from './images.ts';
import type { Tiles } from './tiles.ts';

export interface PictureRoutes {
  handle(req: IncomingMessage, res: ServerResponse, isDm: () => boolean): Promise<boolean>;
}
export async function loadArt(dir: string): Promise<Map<string, StaticFile>> {
  return new Map(await Promise.all(STARTER_TOKENS.map(async ({ id }) =>
    [`/art/${id}.svg`, staticFile('image/svg+xml', await readFile(join(dir, `${id}.svg`)))] as const)));
}
export function createPictureRoutes(_o: {
  dataDir: string; images: Images; tiles: Tiles;
  art: ReadonlyMap<string, StaticFile>;
  addMap(picture: PreparedPicture, name: string): { mapId: string };
  canAddMap(): boolean;
  isLivePicture(pictureId: string): boolean;
}): PictureRoutes {
  return { handle: () => Promise.resolve(false) };
}
