/** Reading a character sheet, uploading a portrait, and the portraits that players see. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LIMITS } from '../shared/protocol.ts';
import { answer, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import { HEAD_BYTES, looksLikePicture } from './images.ts';
import type { Images, PortraitSquare } from './images.ts';
import { PDF_HEAD_BYTES, PdfRefused } from './pdf.ts';
import { pictureRefusal } from './pictures-http.ts';
import type { Portraits } from './portraits.ts';
import { readSheet } from './sheet-reader.ts';
import { UploadRefused } from './upload-http.ts';
import type { UploadKind, Uploads } from './upload-http.ts';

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

const READ = '/api/characters/read';
const UPLOAD = '/api/portraits';
const SHOWN = '/portrait/';
const FRACTION = /^[01](?:\.\d{1,20})?$/;
/** For what is lost when the page rounds. */
const SLACK = 1e-6;

/** Nothing of the PDF is kept, and its values go nowhere but into the answer. */
const sheet: UploadKind<null> = {
  maxBytes: LIMITS.pdfBytes, headBytes: PDF_HEAD_BYTES, wrongType: 'not-a-pdf',
  isRightType: (head) => head.toString('latin1').startsWith('%PDF-'),
  check: () => null,
  async keep(path, _details, signal, mayCommit) {
    const draft = await readSheet(path, signal);
    mayCommit();
    return { draft };
  },
  toRefusal: (error) =>
    (error instanceof PdfRefused ? new UploadRefused(error.reason === 'not-a-pdf' ? 415 : 422, error.reason) : null),
};

/** Null unless it can lie inside some picture. */
function toSquare(query: URLSearchParams): PortraitSquare | null {
  const read = (name: string): number => {
    const text = query.get(name) ?? '';
    return FRACTION.test(text) ? Number(text) : NaN;
  };
  const [x, y, side] = [read('x'), read('y'), read('side')];
  // `side` is a part of the shorter side, which is the width or the height.
  return side > 0 && Math.max(x, y, side) <= 1 && Math.min(x, y) + side <= 1 + SLACK ? { x, y, side } : null;
}

export function createCharacterRoutes(o: CharacterRoutesOptions): Routes {
  const portrait: UploadKind<PortraitSquare> = {
    maxBytes: LIMITS.uploadBytes, headBytes: HEAD_BYTES, wrongType: 'not-a-picture',
    isRightType: looksLikePicture, toRefusal: pictureRefusal,
    check(query) {
      const square = toSquare(query);
      if (!square) throw new UploadRefused(400, 'bad-size');
      return square;
    },
    async keep(path, square, signal, mayCommit) {
      const { pictureId } = await o.images.prepare(path, signal, 'portrait', square);
      try {
        mayCommit();
      } catch (error) {
        await o.images.remove(pictureId).catch(() => undefined); // the refusal matters more
        throw error;
      }
      o.newPortraits.add(pictureId);
      return { portraitId: pictureId };
    },
  };

  /** Like a handout: for anyone who was told the address. The answer to a wrong one is the same as to a dead one. */
  function sendShown(req: IncomingMessage, res: ServerResponse, address: string): void {
    const jpeg = o.portraits.get(address);
    if (!jpeg) return answerText(req, res, 404, 'Not found');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    answer(req, res, 200, 'image/jpeg', jpeg);
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      const isShown = path.startsWith(SHOWN);
      if (!isShown && path !== READ && path !== UPLOAD) return false;
      const allowed = isShown ? req.method === 'GET' || req.method === 'HEAD' : req.method === 'POST';
      if (!allowed) answerText(req, res, 405, 'Method not allowed');
      else if (isShown) sendShown(req, res, path.slice(SHOWN.length));
      else if (path === READ) await o.uploads.take(req, res, isDm, sheet);
      else await o.uploads.take(req, res, isDm, portrait);
      return true;
    },
  };
}
