/** Sending a picture to the server. XMLHttpRequest, because fetch cannot report progress. */
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import { BUSY, STORAGE_FAILED, tidy } from './panel-ui.ts';

const MB = 1024 * 1024;
const HEAD_BYTES = 12;
const NOT_A_PICTURE = 'This file is not a PNG, JPEG or WebP picture.';
const DAMAGED = 'This picture could not be opened. Try saving it again as PNG or JPEG.';
const STOPPED = 'The upload stopped. Nothing was added. Try again.';
export const TOO_MANY_MAPS = `There are ${LIMITS.maps} maps. Delete one first.`;
export const NO_NAME = 'Enter a name.';

export type UploadEnd = { kind: 'done'; mapId: string } | { kind: 'cancelled' } | { kind: 'failed'; text: string };
export interface Upload { end: Promise<UploadEnd>; cancel(): void }

// Rounded up, so that a file just over the limit never reads as exactly the limit.
const tooLarge = (bytes: number): string =>
  `This file is ${Math.ceil(bytes / MB)} MB. The limit is ${LIMITS.uploadBytes / MB} MB. Make it smaller and try again.`;

function tooManyPixels(w: number, h: number): string {
  return Math.max(w, h) > LIMITS.sidePx
    ? `This picture is ${w} x ${h} pixels. The longest side can be ${LIMITS.sidePx}. Make it smaller and try again.`
    : `This picture has ${Math.ceil((w * h) / 1e6)} million pixels. The limit is ${LIMITS.pixels / 1e6} million. Make it smaller and try again.`;
}

/** The file name without its ending, cut to what a map name can hold. */
export function nameFromFile(fileName: string): string {
  const name = tidy(fileName.replace(/\.[a-z0-9]{1,5}$/i, '').replaceAll('_', ' '));
  return cleanName([...name].slice(0, LIMITS.mapName).join(''), LIMITS.mapName) ?? 'Map';
}

/** What is wrong with the file, as far as the page can tell before sending it. */
export async function checkFile(file: File): Promise<string | null> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  } catch {
    return DAMAGED;
  }
  const text = String.fromCharCode(...head);
  const known = text.startsWith('\x89PNG\r\n\x1a\n') || text.startsWith('\xff\xd8\xff')
    || (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP');
  if (!known) return NOT_A_PICTURE;
  return file.size > LIMITS.uploadBytes ? tooLarge(file.size) : null;
}

function readBody(text: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === 'object' && body !== null ? { ...body } : {};
  } catch {
    return {};
  }
}

function refusal(body: Record<string, unknown>, file: File): string {
  const { error, widthPx, heightPx } = body;
  switch (error) {
    case 'too-large': return tooLarge(file.size);
    case 'not-a-picture': return NOT_A_PICTURE;
    case 'damaged': return DAMAGED;
    case 'too-many-pixels':
      return typeof widthPx === 'number' && typeof heightPx === 'number'
        ? tooManyPixels(widthPx, heightPx) : DAMAGED;
    case 'limit': return TOO_MANY_MAPS;
    case 'bad-name': return NO_NAME;
    case 'save-failed': return STORAGE_FAILED;
    case 'busy': return BUSY;
    case 'signed-out': return 'This device needs the code again.';
    default: return STOPPED;
  }
}

/** `onProgress` gets a whole percentage, and `onSent` is called when only the server is still busy. */
export function startUpload(
  file: File, name: string, onProgress: (percent: number) => void, onSent: () => void,
): Upload {
  const request = new XMLHttpRequest();
  const end = new Promise<UploadEnd>((resolve) => {
    request.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.floor((e.loaded / e.total) * 100));
    });
    request.upload.addEventListener('load', onSent);
    request.addEventListener('abort', () => resolve({ kind: 'cancelled' }));
    request.addEventListener('error', () => resolve({ kind: 'failed', text: STOPPED }));
    request.addEventListener('load', () => {
      const body = readBody(request.responseText);
      const { mapId } = body;
      resolve(request.status === 200 && typeof mapId === 'string'
        ? { kind: 'done', mapId } : { kind: 'failed', text: refusal(body, file) });
    });
  });
  request.open('POST', `/api/maps?name=${encodeURIComponent(name)}`);
  request.setRequestHeader('Content-Type', 'application/octet-stream');
  request.send(file);
  return { end, cancel: () => request.abort() };
}
