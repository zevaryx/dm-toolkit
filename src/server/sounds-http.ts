/** Uploading sounds, the library for the DM pages, and the audio itself. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { cleanName, cleanTags } from '../shared/parse.ts';
import { SOUND_LIMITS } from '../shared/protocol.ts';
import type { SoundGroup, SoundInfo } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';
import { answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import { callerOf } from './network.ts';
import type { OpenSound, SoundFiles } from './sound-files.ts';
import { SOUND_HEAD_BYTES, sniff, SoundRefused } from './sound-format.ts';
import type { NewSound, SoundSource } from './sound-library.ts';
import { messageOf } from './store.ts';
import { UploadRefused } from './upload-http.ts';
import type { UploadKind, Uploads } from './upload-http.ts';

export interface SoundRoutesOptions {
  uploads: Uploads;
  files: Pick<SoundFiles, 'keep' | 'open' | 'remove'>;
  sounds: {
    library(): { library: string; sounds: SoundInfo[] };
    byAddress(address: string): SoundSource | null; byId(soundId: string): SoundSource | null;
  };
  /** Commits the new sound and returns its id. Throws SaveFailed or Refused. */
  addSound(sound: NewSound): string;
  log(line: string): void;
  /** For tests. */
  silenceMs?: number;
}

const SILENCE_MS = 30_000;
/** Answers with audio that run at once. Neither limit applies to the DM's own computer. */
const MAX_PER_ADDRESS = 16;
const MAX_IN_TOTAL = 128;
const FILE_PATH = /^\/api\/sounds\/([A-Za-z0-9_-]{22})\/file$/;
const AUDIO_PATH = /^\/sound\/([A-Za-z0-9_-]{22})$/;
const GROUPS: readonly SoundGroup[] = ['music', 'ambience', 'effect'];

/**
 * The part a Range header asks for, both ends included. Null for the whole file, which is also the
 * answer to anything unusual.
 */
export function parseRange(header: string | undefined, size: number): { from: number; to: number } | 'none' | null {
  const [, first = '', last = ''] = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '') ?? [];
  if (first === '' && last === '') return null;
  if (first === '') {
    const length = Math.min(Number(last), size);
    return length > 0 ? { from: size - length, to: size - 1 } : 'none';
  }
  const from = Number(first);
  if (last !== '' && Number(last) < from) return null;
  if (from >= size) return 'none';
  return { from, to: last === '' ? size - 1 : Math.min(Number(last), size - 1) };
}

type Details = Pick<NewSound, 'name' | 'group' | 'tags'>;

function readDetails(query: URLSearchParams): Details {
  const name = cleanName(query.get('name'), SOUND_LIMITS.name);
  if (name === null) throw new UploadRefused(400, 'bad-name');
  const group = GROUPS.find((g) => g === query.get('group'));
  const tags = cleanTags((query.get('tags') ?? '').split(',').filter((tag) => tag.trim() !== ''));
  if (!group || !tags) throw new UploadRefused(400, 'bad-request');
  return { name, group, tags };
}

function answerBusy(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader('Retry-After', '1');
  answerText(req, res, 503, 'Busy');
}

export function createSoundRoutes(o: SoundRoutesOptions): Routes {
  /** Answers that run, by client address. */
  const running = new Map<string, number>();

  const upload: UploadKind<Details> = {
    maxBytes: SOUND_LIMITS.bytes, headBytes: SOUND_HEAD_BYTES, wrongType: 'not-a-sound',
    isRightType: (head) => sniff(head) !== null,
    check(query) {
      const details = readDetails(query);
      if (o.sounds.library().sounds.length >= SOUND_LIMITS.sounds) throw new UploadRefused(409, 'limit');
      return details;
    },
    async keep(path, details, signal, mayCommit) {
      const { fileId, format, durationMs } = await o.files.keep(path, signal);
      try {
        if (details.group === 'effect' && durationMs > SOUND_LIMITS.effectMs) {
          throw new UploadRefused(422, 'too-long', { durationMs });
        }
        mayCommit();
        return { soundId: o.addSound({ ...details, source: { kind: 'file', fileId, format, durationMs } }) };
      } catch (error) {
        // After any other error, SaveFailed too, the sound may exist or come back. The sweep decides.
        if (error instanceof Refused || error instanceof UploadRefused || signal.aborted) {
          await o.files.remove(fileId).catch(() => undefined); // the refusal matters more
        }
        throw error;
      }
    },
    toRefusal: (error) =>
      (error instanceof SoundRefused ? new UploadRefused(error.code === 'damaged' ? 422 : 415, error.code) : null),
  };

  /** Streams a file, or the part that was asked for. Closes the file on every way out. */
  async function send(
    req: IncomingMessage, res: ServerResponse, source: SoundSource | null, cacheControl: string,
  ): Promise<void> {
    let sound: OpenSound | null;
    try {
      sound = source && (await o.files.open(source));
    } catch (error) {
      o.log(`A sound could not be opened: ${messageOf(error)}`);
      return answerBusy(req, res);
    }
    if (!sound) return answerText(req, res, 404, 'Not found');
    const { file, size, type } = sound;
    try {
      if (res.destroyed) return;
      const isGet = req.method === 'GET';
      // We send no validators, so a condition on the range can never hold.
      const range = isGet && req.headers['if-range'] === undefined ? parseRange(req.headers.range, size) : null;
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (range === 'none') {
        res.setHeader('Content-Range', `bytes */${size}`);
        return answerText(req, res, 416, 'No such range');
      }
      const { from, to } = range ?? { from: 0, to: size - 1 };
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Length', to - from + 1);
      res.setHeader('Cache-Control', cacheControl);
      if (range) res.setHeader('Content-Range', `bytes ${from}-${to}/${size}`);
      res.writeHead(range ? 206 : 200);
      if (!isGet) return void res.end();
      // The socket's own timer: it starts again whenever bytes move.
      res.setTimeout(o.silenceMs ?? SILENCE_MS, () => res.destroy());
      await pipeline(file.createReadStream({ start: from, end: to, autoClose: false }), res);
    } catch (error) {
      if (!res.destroyed) throw error; // otherwise the client went away
    } finally {
      await file.close();
    }
  }

  /** Counts the answer before anything is looked up, so that being busy says nothing about an address. */
  async function sendInTurn(
    req: IncomingMessage, res: ServerResponse, find: () => SoundSource | null, cacheControl: string,
  ): Promise<void> {
    const caller = callerOf(req.socket);
    // Without a socket the answer waits for the one before it. It would never close if the client left,
    // and no browser asks like that.
    if (!caller || !res.socket) return void req.socket.destroy();
    const { address, own } = caller;
    if (own) return send(req, res, find(), cacheControl);
    const fromSame = running.get(address) ?? 0;
    const inTotal = [...running.values()].reduce((sum, n) => sum + n, 0);
    if (fromSame >= MAX_PER_ADDRESS || inTotal >= MAX_IN_TOTAL) {
      return answerBusy(req, res);
    }
    running.set(address, fromSame + 1);
    try {
      await send(req, res, find(), cacheControl);
    } finally {
      const left = (running.get(address) ?? 1) - 1;
      if (left > 0) running.set(address, left);
      else running.delete(address);
    }
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      const isLibrary = path === '/api/sounds';
      if (!isLibrary && !path.startsWith('/api/sounds/') && !path.startsWith('/sound/')) return false;
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      const soundId = FILE_PATH.exec(path)?.[1];
      const address = AUDIO_PATH.exec(path)?.[1];
      if (isLibrary && req.method === 'POST') {
        await o.uploads.take(req, res, isDm, upload);
      } else if (!isRead) {
        answerText(req, res, 405, 'Method not allowed');
      } else if (address !== undefined) {
        await sendInTurn(req, res, () => o.sounds.byAddress(address), 'private, max-age=86400, immutable');
      } else if (isLibrary && isDm()) {
        answerJson(req, res, 200, o.sounds.library());
      } else if (soundId !== undefined && isDm()) {
        await sendInTurn(req, res, () => o.sounds.byId(soundId), 'private, no-cache');
      } else {
        answerText(req, res, 404, 'Not found');
      }
      return true;
    },
  };
}
