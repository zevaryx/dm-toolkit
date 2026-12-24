/** Uploads, the DM's pictures, the table's tiles and the token pictures. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanName } from '../shared/parse.ts';
import { LIMITS } from '../shared/protocol.ts';
import { STARTER_TOKENS } from '../shared/starters.ts';
import { Refused } from './campaign.ts';
import { SaveFailed } from './db.ts';
import { answer, answerJson, answerText, giveBodyTime, sendFile, splitUrl, staticFile } from './http.ts';
import type { StaticFile } from './http.ts';
import { HEAD_BYTES, ImageFailure, hasRoomFor, isPictureId, looksLikePicture, newPictureId } from './images.ts';
import type { Images, PreparedPicture } from './images.ts';
import { callerOf } from './network.ts';
import type { Tiles } from './tiles.ts';

export interface PictureRoutes {
  /** False if the path is not one of its own. */
  handle(req: IncomingMessage, res: ServerResponse, isDm: () => boolean): Promise<boolean>;
}
export interface PictureRoutesOptions {
  dataDir: string; images: Images; tiles: Tiles;
  /** From loadArt, by request path. */
  art: ReadonlyMap<string, StaticFile>;
  /** Commits the new map. Throws SaveFailed, or Refused('limit'). */
  addMap(picture: PreparedPicture, name: string): { mapId: string };
  /** False at the map limit. Asked before an upload is read; addMap still decides. */
  canAddMap(): boolean;
  /** Lets a restore know of the upload; the result ends it. Null while a restore runs. */
  beginUpload(): (() => void) | null;
  /** True if a map in the live database uses this picture. Others are not served. */
  isLivePicture(pictureId: string): boolean;
}

const UPLOAD_TIME_MS = 10 * 60_000;
const SILENCE_MS = 30_000;
const MAX_UPLOADS = 2;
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
      return [`/art/${id}.svg`, staticFile('image/svg+xml', await readFile(path))] as const;
    } catch (cause) {
      throw new Error(`Cannot read ${path}. A token picture is missing. Download the app again.`, { cause });
    }
  }));
  return new Map(files);
}

/** Refuses an upload. The status and body are fixed by the design. */
class UploadRefused extends Error {
  readonly status: number;
  readonly body: { error: string; widthPx?: number; heightPx?: number };
  constructor(status: number, error: string, size: { w: number; h: number } | null = null) {
    super(error);
    this.status = status;
    this.body = size ? { error, widthPx: size.w, heightPx: size.h } : { error };
  }
}

/** Null if the failure is not one a client can be told about. */
function toRefusal(error: unknown): UploadRefused | null {
  if (error instanceof UploadRefused) return error;
  if (error instanceof SaveFailed) return new UploadRefused(507, 'save-failed');
  if (error instanceof Refused) return new UploadRefused(error.code === 'busy' ? 503 : 409, error.code);
  if (!(error instanceof ImageFailure)) return null;
  switch (error.code) {
    case 'not-a-picture': return new UploadRefused(415, error.code);
    case 'damaged': return new UploadRefused(422, error.code);
    case 'too-many-pixels': return new UploadRefused(422, error.code, error.size);
    case 'save-failed': return new UploadRefused(507, error.code);
    case 'cancelled': return null;
  }
}

/** A disk error on our side, not a broken connection. */
async function onDisk<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch {
    throw new UploadRefused(507, 'save-failed');
  }
}

/** Streams the body into `file`. Stops at the size limit, and at the first bytes of another type. */
async function receive(req: IncomingMessage, file: FileHandle): Promise<void> {
  const silence = setTimeout(() => req.destroy(new Error('The upload stopped.')), SILENCE_MS);
  let head = Buffer.alloc(0);
  let size = 0;
  try {
    // Without destroyOnReturn: false, a refusal could not be answered.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Expected bytes.');
      silence.refresh();
      size += chunk.length;
      if (size > LIMITS.uploadBytes) throw new UploadRefused(413, 'too-large');
      if (head.length < HEAD_BYTES) {
        head = Buffer.concat([head, chunk.subarray(0, HEAD_BYTES)]);
        if (head.length >= HEAD_BYTES && !looksLikePicture(head)) throw new UploadRefused(415, 'not-a-picture');
      }
      await onDisk(file.writeFile(chunk));
    }
  } finally {
    clearTimeout(silence);
  }
  if (!looksLikePicture(head)) throw new UploadRefused(415, 'not-a-picture');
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

export function createPictureRoutes(o: PictureRoutesOptions): PictureRoutes {
  const turns = createTurns(MAX_TILE_REQUESTS, MAX_WAITING_PER_CLIENT);
  let uploads = 0;

  /** Everything that can be refused before a file is made. */
  async function checkUpload(req: IncomingMessage, isDm: () => boolean): Promise<string> {
    if (!isDm()) throw new UploadRefused(401, 'signed-out');
    const name = cleanName(new URLSearchParams(splitUrl(req).query).get('name'), LIMITS.mapName);
    if (name === null) throw new UploadRefused(400, 'bad-name');
    if (!o.canAddMap()) throw new UploadRefused(409, 'limit');
    const declared = req.headers['content-length'];
    const bytes = declared === undefined ? LIMITS.uploadBytes : Number(declared);
    if (bytes > LIMITS.uploadBytes) throw new UploadRefused(413, 'too-large');
    if (!(await onDisk(hasRoomFor(o.dataDir, bytes)))) throw new UploadRefused(507, 'save-failed');
    return name;
  }

  async function removeQuietly(picture: PreparedPicture): Promise<void> {
    // Best effort: the refusal matters more, and the sweep at the next start removes the rest.
    await o.images.remove(picture.pictureId).catch(() => undefined);
  }

  /** Runs without `await` from the last sign-in check to the commit. */
  function commit(picture: PreparedPicture, name: string, signal: AbortSignal, isDm: () => boolean): string {
    if (signal.aborted) throw new ImageFailure('cancelled');
    if (!isDm()) throw new UploadRefused(401, 'signed-out');
    return o.addMap(picture, name).mapId;
  }

  async function takeUpload(
    req: IncomingMessage, name: string, signal: AbortSignal, isDm: () => boolean,
  ): Promise<string> {
    const tmpDir = join(o.dataDir, 'tmp');
    const path = join(tmpDir, `${newPictureId()}.upload`);
    try {
      await onDisk(mkdir(tmpDir, { recursive: true, mode: 0o700 }));
      const file = await onDisk(open(path, 'wx', 0o600));
      try {
        await receive(req, file);
      } finally {
        await file.close();
      }
      const picture = await o.images.prepare(path, signal);
      try {
        return commit(picture, name, signal, isDm);
      } catch (error) {
        // After any other error, SaveFailed too, the map may exist or come back. The sweep decides.
        if (error instanceof Refused || error instanceof UploadRefused || signal.aborted) await removeQuietly(picture);
        throw error;
      }
    } finally {
      await rm(path, { force: true });
    }
  }

  async function upload(req: IncomingMessage, res: ServerResponse, isDm: () => boolean): Promise<void> {
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    let end: (() => void) | null = null;
    try {
      const name = await checkUpload(req, isDm);
      if (uploads >= MAX_UPLOADS) throw new UploadRefused(503, 'busy');
      end = o.beginUpload();
      if (!end) throw new UploadRefused(503, 'busy');
      uploads += 1;
      giveBodyTime(req, UPLOAD_TIME_MS);
      const mapId = await takeUpload(req, name, gone.signal, isDm);
      answerJson(req, res, 200, { mapId });
    } catch (error) {
      if (gone.signal.aborted) return; // nobody is left to answer
      const refusal = toRefusal(error);
      if (!refusal) throw error;
      answerJson(req, res, refusal.status, refusal.body, { close: true });
    } finally {
      if (end) {
        uploads -= 1;
        end();
      }
    }
  }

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
        await upload(req, res, isDm);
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
