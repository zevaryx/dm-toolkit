/** The DM's list of handouts, uploading a picture, and the picture that is up for the table. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { INFO_LIMITS } from '../shared/protocol.ts';
import type { HandoutInfo } from '../shared/protocol.ts';
import type { HandoutRow, NewHandout } from './campaign-handouts.ts';
import { Refused } from './campaign.ts';
import { answer, answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import type { Images } from './images.ts';
import { pictureUpload } from './pictures-http.ts';
import type { Uploads } from './upload-http.ts';

export interface HandoutRoutesOptions {
  images: Images; uploads: Uploads;
  /** Throws Refused('busy') during a restore. */
  handouts(): { list: string; rows: HandoutRow[] };
  /** Returns the id. Throws SaveFailed or Refused. */
  addHandout(handout: NewHandout): string;
  canAddHandout(): boolean;
  /** Null for unknown and dead addresses alike. */
  handoutPicture(address: string): Buffer | null;
}

const LIST = '/api/handouts';
const SHOWN = '/handout/';

export function createHandoutRoutes(o: HandoutRoutesOptions): Routes {
  const upload = pictureUpload({
    images: o.images, use: 'handout', nameLength: INFO_LIMITS.handoutName, canAdd: o.canAddHandout,
    add: (picture, name) => ({ handoutId: o.addHandout({ name, picture }) }),
  });

  async function toInfo({ id, name, turn, picture, text }: HandoutRow): Promise<HandoutInfo> {
    return {
      id, name, turn,
      picture: picture && {
        thumbUrl: `/pictures/${picture.pictureId}/thumb.jpg`,
        pictureUrl: `/pictures/${picture.pictureId}/picture.jpg`,
        widthPx: picture.widthPx, heightPx: picture.heightPx,
        missing: !(await o.images.has(picture.pictureId)),
      },
      text: text && { body: text.body, version: text.version },
    };
  }

  async function sendList(req: IncomingMessage, res: ServerResponse, isDm: () => boolean): Promise<void> {
    if (!isDm()) return answerText(req, res, 404, 'Not found');
    let all: ReturnType<HandoutRoutesOptions['handouts']>;
    try {
      all = o.handouts();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return answerJson(req, res, 503, { error: error.code });
    }
    answerJson(req, res, 200, { list: all.list, handouts: await Promise.all(all.rows.map(toInfo)) });
  }

  /** Like a tile: for anyone, and only while it is up. The answer to a wrong address is the same. */
  function sendShown(req: IncomingMessage, res: ServerResponse, address: string): void {
    const jpeg = o.handoutPicture(address);
    if (!jpeg) return answerText(req, res, 404, 'Not found');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    answer(req, res, 200, 'image/jpeg', jpeg);
  }

  return {
    async handle(req, res, isDm) {
      const { path } = splitUrl(req);
      const isList = path === LIST;
      if (!isList && !path.startsWith(SHOWN)) return false;
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      if (isList && req.method === 'POST') await o.uploads.take(req, res, isDm, upload);
      else if (!isRead) answerText(req, res, 405, 'Method not allowed');
      else if (isList) await sendList(req, res, isDm);
      else sendShown(req, res, path.slice(SHOWN.length));
      return true;
    },
  };
}
