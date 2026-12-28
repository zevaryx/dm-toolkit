/** Uploading maps, the DM's pictures, the table's tiles and the token pictures. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanName } from '../shared/parse.ts';
import { artUrl, LIMITS } from '../shared/protocol.ts';
import { STARTER_TOKENS } from '../shared/starters.ts';
import { Refused } from './campaign.ts';
import { answer, answerText, sendFile, splitUrl, staticFile } from './http.ts';
import type { Routes, StaticFile } from './http.ts';
import { HEAD_BYTES, ImageFailure, isPictureId, looksLikePicture } from './images.ts';
import type { Images, PictureUse, PreparedPicture } from './images.ts';
import { callerOf } from './network.ts';
import type { Tiles } from './tiles.ts';
import { UploadRefused } from './upload-http.ts';
import type { UploadKind, Uploads } from './upload-http.ts';

export interface PictureRoutesOptions {
  images: Images; tiles: Tiles; uploads: Uploads;
  /** From loadArt, by request path. */
  art: ReadonlyMap<string, StaticFile>;
  /** Commits the new map. Throws SaveFailed, or Refused('limit'). */
  addMap(picture: PreparedPicture, name: string): { mapId: string };
  /** False at the map limit. Asked before an upload is read; addMap still decides. */
  canAddMap(): boolean;
  /** True if a map or handout in the live database uses this picture. Others are not served. */
  isLivePicture(pictureId: string): boolean;
}

/** More than the 2 encodes that run at once, so clients that share a tile do not leave one idle. */
const MAX_TILE_REQUESTS = 4;
const MAX_WAITING_PER_CLIENT = 8;
const TILE_PATH = /^\/tiles\/([A-Za-z0-9_-]{22})$/;
const PICTURE_PATH = /^\/pictures\/([A-Za-z0-9_-]{22})\/(picture|thumb)\.jpg$/;

/** The token pictures, by request path. */
export async function loadArt(dir: string): Promise<Map<string, StaticFile>> {
  const files = await Promise.all(STARTER_TOKENS.map(async ({ id }) => {
    const path = join(dir, `${id}.svg`);
    try {
      return [artUrl(id), staticFile('image/svg+xml', await readFile(path))] as const;
    } catch (cause) {
      throw new Error(`Cannot read ${path}. A token picture is missing. Download the app again.`, { cause });
    }
  }));
  return new Map(files);
}

/** Null if the failure is not one a client can be told about. */
export function pictureRefusal(error: unknown): UploadRefused | null {
  if (!(error instanceof ImageFailure)) return null;
  switch (error.code) {
    case 'not-a-picture': return new UploadRefused(415, error.code);
    case 'damaged': return new UploadRefused(422, error.code);
    case 'too-many-pixels':
      return new UploadRefused(422, error.code, error.size ? { widthPx: error.size.w, heightPx: error.size.h } : {});
    case 'save-failed': return new UploadRefused(507, error.code);
    case 'cancelled': return null;
  }
}

/** A picture that becomes a map or a handout. The name is in the query. */
export function pictureUpload(o: {
  images: Images; use: PictureUse; nameLength: number;
  /** False at the limit. Asked before an upload is read; `add` still decides. */
  canAdd(): boolean;
  /** Commits it and returns the answer. */
  add(picture: PreparedPicture, name: string): object;
}): UploadKind<string> {
  return {
    maxBytes: LIMITS.uploadBytes, headBytes: HEAD_BYTES, wrongType: 'not-a-picture',
    isRightType: looksLikePicture, toRefusal: pictureRefusal,
    check(query) {
      const name = cleanName(query.get('name'), o.nameLength);
      if (name === null) throw new UploadRefused(400, 'bad-name');
      if (!o.canAdd()) throw new UploadRefused(409, 'limit');
      return name;
    },
    async keep(path, name, signal, mayCommit) {
      const picture = await o.images.prepare(path, signal, o.use);
      try {
        mayCommit();
        return o.add(picture, name);
      } catch (error) {
        // After any other error, SaveFailed too, it may exist or come back. The sweep decides.
        if (error instanceof Refused || error instanceof UploadRefused || signal.aborted) {
          await o.images.remove(picture.pictureId).catch(() => undefined); // the refusal matters more
        }
        throw error;
      }
    },
  };
}

/** Lets a few requests run at once, one client after the other. */
function createTurns(maxRunning: number, maxWaiting: number): {
  /** Null if this client has too many waiting. Resolves to false if `res` closed before its turn. */
  enter(client: string, res: ServerResponse): Promise<boolean> | null;
  leave(): void;
} {
  /** In the order in which clients get their next turn. */
  const waiting = new Map<string, Set<() => void>>();
  let running = 0;

  function startNext(): void {
    for (const [client, queue] of waiting) {
      if (running >= maxRunning) return;
      const [first] = queue;
      waiting.delete(client);
      if (!first) continue;
      queue.delete(first);
      if (queue.size > 0) waiting.set(client, queue); // to the back; this loop reaches it again
      running += 1;
      first();
    }
  }

  return {
    enter(client, res) {
      const queue = waiting.get(client) ?? new Set();
      if (queue.size >= maxWaiting) return null;
      return new Promise((resolve) => {
        const start = (): void => {
          res.off('close', giveUp);
          resolve(true);
        };
        const giveUp = (): void => {
          queue.delete(start);
          if (queue.size === 0 && waiting.get(client) === queue) waiting.delete(client);
          resolve(false);
        };
        res.once('close', giveUp);
        queue.add(start);
        waiting.set(client, queue);
        startNext();
      });
    },
    leave() {
      running -= 1;
      startNext();
    },
  };
}

export function createPictureRoutes(o: PictureRoutesOptions): Routes {
  const turns = createTurns(MAX_TILE_REQUESTS, MAX_WAITING_PER_CLIENT);

  const upload = pictureUpload({
    images: o.images, use: 'map', nameLength: LIMITS.mapName, canAdd: o.canAddMap,
    add: (picture, name) => ({ mapId: o.addMap(picture, name).mapId }),
  });

  async function sendTile(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const client = callerOf(req.socket)?.address;
    if (client === undefined) return void res.destroy();
    const turn = turns.enter(client, res);
    if (!turn) {
      res.setHeader('Retry-After', '1');
      return answerText(req, res, 503, 'Busy');
    }
    if (!(await turn)) return;
    try {
      const tile = await o.tiles.get(TILE_PATH.exec(path)?.[1] ?? '');
      // No `await` from here on: the address was alive a moment ago.
      if (!tile) return answerText(req, res, 404, 'Not found');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Cache-Control', 'no-store');
      answer(req, res, 200, 'image/jpeg', tile);
    } finally {
      turns.leave();
    }
  }

  async function sendPicture(
    req: IncomingMessage, res: ServerResponse, path: string, isDm: () => boolean,
  ): Promise<void> {
    const [, id = '', name] = PICTURE_PATH.exec(path) ?? [];
    const notFound = (): void => answerText(req, res, 404, 'Not found');
    if (!isDm() || !isPictureId(id) || !o.isLivePicture(id)) return notFound();
    const etag = `"${id}-${name}"`; // the files never change
    const cached = req.headers['if-none-match'] === etag;
    const file = name === 'thumb' ? 'thumb.jpg' : 'picture.jpg';
    const body = cached ? null : await o.images.read(id, file);
    if (!cached && !body) return notFound();
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (body) answer(req, res, 200, 'image/jpeg', body);
    else res.writeHead(304).end();
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      const isUpload = path === '/api/maps';
      if (!isUpload && !/^\/(tiles|pictures|art)\//.test(path)) return false;
      const allowed = isUpload ? req.method === 'POST' : req.method === 'GET' || req.method === 'HEAD';
      if (!allowed) {
        answerText(req, res, 405, 'Method not allowed');
      } else if (isUpload) {
        await o.uploads.take(req, res, isDm, upload);
      } else if (path.startsWith('/tiles/')) {
        await sendTile(req, res, path);
      } else if (path.startsWith('/pictures/')) {
        await sendPicture(req, res, path, isDm);
      } else {
        const file = o.art.get(path);
        if (file) {
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
          sendFile(req, res, file);
        } else {
          answerText(req, res, 404, 'Not found');
        }
      }
      return true;
    },
  };
}
