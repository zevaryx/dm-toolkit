/** Receives one file as the body of a request, for maps and sounds alike. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, open, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { newId, Refused } from './campaign.ts';
import { SaveFailed } from './db.ts';
import { answerJson, giveBodyTime, splitUrl } from './http.ts';
import { hasRoomFor } from './images.ts';

const UPLOAD_TIME_MS = 10 * 60_000;
const SILENCE_MS = 30_000;
const MAX_UPLOADS = 2;

/** Refuses an upload. The status and body are fixed by the design. */
export class UploadRefused extends Error {
  readonly status: number;
  readonly body: Record<string, string | number>;
  constructor(status: number, error: string, details: Record<string, number> = {}) {
    super(error);
    this.status = status;
    this.body = { error, ...details };
  }
}

export interface UploadKind<T> {
  maxBytes: number;
  /** How many of the first bytes `isRightType` needs. */
  headBytes: number;
  isRightType(head: Buffer): boolean;
  /** The error for a file of another type. */
  wrongType: string;
  /** Checks the query before the body is read. Throws UploadRefused. */
  check(query: URLSearchParams): T;
  /**
   * Keeps the finished file, which is removed afterwards if it is still there, and returns the
   * answer. Calls `mayCommit` right before the commit, without an `await` in between.
   */
  keep(path: string, details: T, signal: AbortSignal, mayCommit: () => void): Promise<object>;
  /** Null if the failure is not one a client can be told about. */
  toRefusal(error: unknown): UploadRefused | null;
}
export interface Uploads {
  take<T>(req: IncomingMessage, res: ServerResponse, isDm: () => boolean, kind: UploadKind<T>): Promise<void>;
}

function toRefusal(error: unknown, kind: Pick<UploadKind<unknown>, 'toRefusal'>): UploadRefused | null {
  if (error instanceof UploadRefused) return error;
  if (error instanceof SaveFailed) return new UploadRefused(507, 'save-failed');
  if (error instanceof Refused) return new UploadRefused(error.code === 'busy' ? 503 : 409, error.code);
  return kind.toRefusal(error);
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
async function receive<T>(req: IncomingMessage, file: FileHandle, kind: UploadKind<T>): Promise<void> {
  const silence = setTimeout(() => req.destroy(new Error('The upload stopped.')), SILENCE_MS);
  let head = Buffer.alloc(0);
  let size = 0;
  try {
    // Without destroyOnReturn: false, a refusal could not be answered.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Expected bytes.');
      silence.refresh();
      size += chunk.length;
      if (size > kind.maxBytes) throw new UploadRefused(413, 'too-large');
      if (head.length < kind.headBytes) {
        head = Buffer.concat([head, chunk.subarray(0, kind.headBytes)]);
        if (head.length >= kind.headBytes && !kind.isRightType(head)) throw new UploadRefused(415, kind.wrongType);
      }
      await onDisk(file.writeFile(chunk));
    }
  } finally {
    clearTimeout(silence);
  }
  if (!kind.isRightType(head)) throw new UploadRefused(415, kind.wrongType);
}

/** `beginUpload` lets a restore know of the upload; its result ends it. Null while a restore runs. */
export function createUploads(o: { dataDir: string; beginUpload(): (() => void) | null }): Uploads {
  let uploads = 0;

  /** Everything that can be refused before a file is made. */
  async function check<T>(req: IncomingMessage, isDm: () => boolean, kind: UploadKind<T>): Promise<T> {
    if (!isDm()) throw new UploadRefused(401, 'signed-out');
    const details = kind.check(new URLSearchParams(splitUrl(req).query));
    const declared = req.headers['content-length'];
    const bytes = declared === undefined ? kind.maxBytes : Number(declared);
    if (bytes > kind.maxBytes) throw new UploadRefused(413, 'too-large');
    if (!(await onDisk(hasRoomFor(o.dataDir, bytes)))) throw new UploadRefused(507, 'save-failed');
    return details;
  }

  async function receiveAndKeep<T>(
    req: IncomingMessage, details: T, signal: AbortSignal, isDm: () => boolean, kind: UploadKind<T>,
  ): Promise<object> {
    const tmpDir = join(o.dataDir, 'tmp');
    const path = join(tmpDir, `${newId()}.upload`);
    try {
      await onDisk(mkdir(tmpDir, { recursive: true, mode: 0o700 }));
      const file = await onDisk(open(path, 'wx', 0o600));
      try {
        await receive(req, file, kind);
      } finally {
        await file.close();
      }
      return await kind.keep(path, details, signal, () => {
        signal.throwIfAborted();
        if (!isDm()) throw new UploadRefused(401, 'signed-out');
      });
    } finally {
      await rm(path, { force: true });
    }
  }

  return {
    async take(req, res, isDm, kind) {
      const gone = new AbortController();
      res.once('close', () => gone.abort());
      let end: (() => void) | null = null;
      try {
        const details = await check(req, isDm, kind);
        if (uploads >= MAX_UPLOADS) throw new UploadRefused(503, 'busy');
        end = o.beginUpload();
        if (!end) throw new UploadRefused(503, 'busy');
        uploads += 1;
        giveBodyTime(req, UPLOAD_TIME_MS);
        answerJson(req, res, 200, await receiveAndKeep(req, details, gone.signal, isDm, kind));
      } catch (error) {
        if (gone.signal.aborted) return; // nobody is left to answer
        const refusal = toRefusal(error, kind);
        if (!refusal) throw error;
        answerJson(req, res, refusal.status, refusal.body, { close: true });
      } finally {
        if (end) {
          uploads -= 1;
          end();
        }
      }
    },
  };
}
