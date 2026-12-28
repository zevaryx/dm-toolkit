/** Sending the campaign as a file, and taking one in. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { LIMITS } from '../shared/protocol.ts';
import type { CampaignFileInfo, ErrorCode } from '../shared/protocol.ts';
import type { Access } from './access.ts';
import type { Auth } from './auth.ts';
import { TooManyPlayers } from './campaign-export.ts';
import type { CampaignExport } from './campaign-export.ts';
import { FileRefused, freeBytes, HEAD_BYTES, MAGIC } from './campaign-file.ts';
import type { CampaignImports } from './campaign-import.ts';
import { Refused } from './campaign.ts';
import { SaveFailed } from './db.ts';
import { answerJson, answerText, splitUrl } from './http.ts';
import type { Routes } from './http.ts';
import { UploadRefused } from './upload-http.ts';
import type { UploadKind, Uploads } from './upload-http.ts';

export interface CampaignFileRoutesOptions {
  auth: Pick<Auth, 'check'>; access: Pick<Access, 'needsConfirm'>;
  dataDir: string; uploads: Uploads;
  campaignExport: CampaignExport; imports: Pick<CampaignImports, 'take' | 'forget'>;
  /** An export is a job too, so that no restore starts during it. Null while one runs. */
  beginJob(): (() => void) | null;
  /** Why no file may be taken in now, or null. */
  whyNoImport(): ErrorCode | null;
  /** For tests: what may still be written to the disk. */
  free?(): Promise<number>;
  /** For tests. */
  silenceMs?: number; signedInMs?: number;
}

const HOME = '/api/campaign-file';
const SILENCE_MS = 30_000;
/** How often an export looks whether its device is still signed in. */
const SIGNED_IN_MS = 1000;
/** The upload, and what is unpacked from it. */
const ROOM_FACTOR = 2;

const twoDigits = (n: number): string => String(n).padStart(2, '0');
function fileName(now = new Date()): string {
  return `campaign-${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}.dmtoolkit`;
}

export function createCampaignFileRoutes(o: CampaignFileRoutesOptions): Routes {
  const free = o.free ?? (() => freeBytes(o.dataDir));
  let exporting = false;
  let taking = false;

  const uploadBy = (deviceId: string): UploadKind<null> => ({
    maxBytes: LIMITS.campaignFileBytes, headBytes: HEAD_BYTES, wrongType: 'not-ours',
    isRightType: (head) => head.toString('latin1', 0, MAGIC.length) === MAGIC,
    check: () => null,
    async keep(path, _details, signal, mayCommit) {
      const info = await o.imports.take(path, signal, deviceId);
      try {
        mayCommit();
      } catch (error) {
        await o.imports.forget(info.importId);
        throw error;
      }
      return info;
    },
    toRefusal: (error) =>
      (error instanceof FileRefused ? new UploadRefused(error.code === 'not-ours' ? 415 : 422, error.code) : null),
  });

  const deviceOf = (req: IncomingMessage, secure: boolean, isDm: () => boolean): string | null => {
    const device = isDm() ? o.auth.check(req.headers.cookie, secure) : null;
    return device && 'id' in device ? device.id : null;
  };

  async function takeIn(req: IncomingMessage, res: ServerResponse, isDm: () => boolean, secure: boolean): Promise<void> {
    const deviceId = deviceOf(req, secure, isDm);
    if (deviceId === null) return answerJson(req, res, 401, { error: 'signed-out' }, { close: true });
    // Only at the start: an upload may take longer than a confirmation lasts.
    if (o.access.needsConfirm(deviceId)) return answerJson(req, res, 403, { error: 'confirm-password' }, { close: true });
    const why = taking ? 'busy' : o.whyNoImport();
    if (why) return answerJson(req, res, 409, { error: why }, { close: true });
    taking = true;
    try {
      const needBytes = ROOM_FACTOR * Number(req.headers['content-length'] ?? LIMITS.campaignFileBytes);
      const left = await free();
      if (left < needBytes && needBytes <= ROOM_FACTOR * LIMITS.campaignFileBytes) {
        return answerJson(req, res, 507, { error: 'no-space', needBytes, freeBytes: left }, { close: true });
      }
      await o.uploads.take(req, res, isDm, uploadBy(deviceId));
    } finally {
      taking = false;
    }
  }

  async function sendInfo(req: IncomingMessage, res: ServerResponse, deviceId: string): Promise<void> {
    const end = o.beginJob();
    if (!end) return answerJson(req, res, 503, { error: 'busy' });
    end(); // only the start needs the database
    try {
      const info: CampaignFileInfo = { ...(await o.campaignExport.info()), needsPassword: o.access.needsConfirm(deviceId) };
      answerJson(req, res, 200, info);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      answerJson(req, res, 409, { error: error.code });
    }
  }

  /** A form asks for this, so a refusal takes the place of the page. The page asks for `info` first. */
  async function sendFile(req: IncomingMessage, res: ServerResponse, isDm: () => boolean, secure: boolean): Promise<void> {
    const refuse = (status: number, words: string): void => answerText(req, res, status, `${words} Go back and try again.`);
    const deviceId = deviceOf(req, secure, isDm);
    if (deviceId === null) return refuse(401, 'This device needs to sign in again.');
    if (o.access.needsConfirm(deviceId)) return refuse(403, 'The app needs your password again before an export.');
    const end = exporting ? null : o.beginJob();
    if (!end) return refuse(409, 'The app is busy.');
    exporting = true;
    // Nothing else ends an answer that has begun when its device signs out.
    const watch = setInterval(() => {
      if (!isDm()) res.destroy();
    }, o.signedInMs ?? SIGNED_IN_MS).unref();
    try {
      const { bytes, body } = await o.campaignExport.open();
      if (res.destroyed) return void body.destroy();
      if (!isDm()) { // signed out while the campaign was read
        body.destroy();
        return refuse(401, 'This device needs to sign in again.');
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', bytes);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName()}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setTimeout(o.silenceMs ?? SILENCE_MS, () => res.destroy());
      await pipeline(body, res);
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        if (!res.destroyed) throw error; // cuts the connection, so that the browser says that it failed
        return;
      }
      if (error instanceof SaveFailed) return refuse(507, 'The file could not be made. Free some disk space on the computer running the app.');
      if (!(error instanceof Refused)) throw error;
      if (error instanceof TooManyPlayers) return refuse(413, `A file can hold ${LIMITS.players} players. Delete some first.`);
      if (error.code === 'limit') return refuse(413, 'The campaign is too large for a file. Delete maps you no longer need.');
      refuse(409, 'No map has its picture any more.');
    } finally {
      clearInterval(watch);
      exporting = false;
      end();
    }
  }

  return {
    async handle(req, res, isDm, secure) {
      const { path } = splitUrl(req);
      if (path !== HOME && !path.startsWith(`${HOME}/`)) return false;
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      const isExport = path === `${HOME}/export`;
      if (path === HOME && req.method === 'POST') await takeIn(req, res, isDm, secure);
      else if (isExport && req.method === 'POST') await sendFile(req, res, isDm, secure);
      else if (!isRead || (isExport && isDm())) answerText(req, res, 405, 'Method not allowed');
      else {
        const deviceId = path === `${HOME}/info` ? deviceOf(req, secure, isDm) : null;
        if (deviceId === null) answerText(req, res, 404, 'Not found');
        else await sendInfo(req, res, deviceId);
      }
      return true;
    },
  };
}
