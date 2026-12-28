/** Sending a picture or a sound to the server. XMLHttpRequest, because fetch cannot report progress. */
import { cleanName } from '../../shared/parse.ts';
import { INFO_LIMITS, LIMITS, SOUND_LIMITS } from '../../shared/protocol.ts';
import type { SoundGroup } from '../../shared/protocol.ts';
import { BUSY, errorText, STORAGE_FAILED, tidy } from './panel-ui.ts';

const MB = 1024 * 1024;
const HEAD_BYTES = 12;
const NOT_A_PICTURE = 'This file is not a PNG, JPEG or WebP picture.';
const DAMAGED = 'This picture could not be opened. Try saving it again as PNG or JPEG.';
const STOPPED = 'The upload stopped. Nothing was added. Try again.';
const NOT_A_SOUND = 'This file is not an MP3, M4A, OGG or WAV sound.';
const DAMAGED_SOUND = 'This sound could not be opened. Try saving it again as MP3.';
export const SIGNED_OUT = 'This device needs to sign in again.';
export const TOO_MANY_SOUNDS = `There are ${SOUND_LIMITS.sounds} sounds. Delete some first.`;
export const TOO_MANY_MAPS = `There are ${LIMITS.maps} maps. Delete one first.`;
export const TOO_MANY_HANDOUTS = `There are ${INFO_LIMITS.handouts} handouts. Delete one first.`;
export const NO_NAME = 'Enter a name.';

type NotDone = { kind: 'cancelled' } | { kind: 'failed'; text: string };
export type UploadEnd = { kind: 'done'; mapId: string } | NotDone;
export interface Upload { end: Promise<UploadEnd>; cancel(): void }
export type HandoutUploadEnd = { kind: 'done'; id: string } | NotDone;
export interface HandoutUpload { end: Promise<HandoutUploadEnd>; cancel(): void }
export type PortraitUpload = HandoutUpload;
/** `lost`: the server gave no answer. `stopped`: it would refuse the next file too. */
export type SoundUploadEnd = { kind: 'done' } | { kind: 'lost' } | { kind: 'stopped'; text: string } | NotDone;
export interface SoundUpload { end: Promise<SoundUploadEnd>; cancel(): void }

// Rounded up, so that a file just over the limit never reads as exactly the limit.
const tooLarge = (bytes: number): string =>
  `This file is ${Math.ceil(bytes / MB)} MB. The limit is ${LIMITS.uploadBytes / MB} MB. Make it smaller and try again.`;

function tooManyPixels(w: number, h: number): string {
  return Math.max(w, h) > LIMITS.sidePx
    ? `This picture is ${w} x ${h} pixels. The longest side can be ${LIMITS.sidePx}. Make it smaller and try again.`
    : `This picture has ${Math.ceil((w * h) / 1e6)} million pixels. The limit is ${LIMITS.pixels / 1e6} million. Make it smaller and try again.`;
}

/** The file name without its ending, cut to what a map name can hold. */
export function nameFromFile(fileName: string, max: number = LIMITS.mapName, otherwise = 'Map'): string {
  const name = tidy(fileName.replace(/\.[a-z0-9]{1,5}$/i, '').replaceAll('_', ' '));
  return cleanName([...name].slice(0, max).join(''), max) ?? otherwise;
}

/** The first bytes, one character each. Null if the file cannot be read. */
async function readHead(file: File): Promise<string | null> {
  try {
    return String.fromCharCode(...new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
  } catch {
    return null;
  }
}

/** What is wrong with the file, as far as the page can tell before sending it. */
export async function checkFile(file: File): Promise<string | null> {
  const text = await readHead(file);
  if (text === null) return DAMAGED;
  const known = text.startsWith('\x89PNG\r\n\x1a\n') || text.startsWith('\xff\xd8\xff')
    || (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP');
  if (!known) return NOT_A_PICTURE;
  return file.size > LIMITS.uploadBytes ? tooLarge(file.size) : null;
}

const soundTooLarge = (bytes: number): string =>
  `This file is ${Math.ceil(bytes / MB)} MB. The limit is ${SOUND_LIMITS.bytes / MB} MB. Save it as MP3 and try again.`;

export async function checkSound(file: File): Promise<string | null> {
  const text = await readHead(file);
  if (text === null) return DAMAGED_SOUND;
  const known = text.startsWith('ID3') || /^\xff[\xe0-\xff]/.test(text) || text.startsWith('OggS')
    || text.slice(4, 8) === 'ftyp' || (text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE');
  if (!known) return NOT_A_SOUND;
  return file.size > SOUND_LIMITS.bytes ? soundTooLarge(file.size) : null;
}

/** Such as "2 minutes", or "75 seconds" where a rounded minute would mislead. */
export function lengthInWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const [count, unit] = seconds < 120 && seconds !== 60 ? [seconds, 'second'] : [Math.round(seconds / 60), 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}
export const effectTooLong = (ms: number): string =>
  `This sound is ${lengthInWords(ms)} long. An effect can be 1 minute at most. Choose Music or Ambience.`;

function readBody(text: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === 'object' && body !== null ? { ...body } : {};
  } catch {
    return {};
  }
}

function refusal(body: Record<string, unknown>, file: File, full: string): string {
  const { error, widthPx, heightPx } = body;
  switch (error) {
    case 'too-large': return tooLarge(file.size);
    case 'not-a-picture': return NOT_A_PICTURE;
    case 'damaged': return DAMAGED;
    case 'too-many-pixels':
      return typeof widthPx === 'number' && typeof heightPx === 'number'
        ? tooManyPixels(widthPx, heightPx) : DAMAGED;
    case 'limit': return full;
    case 'bad-name': return NO_NAME;
    case 'save-failed': return STORAGE_FAILED;
    case 'busy': return BUSY;
    case 'signed-out': return SIGNED_OUT;
    default: return STOPPED;
  }
}

export interface Reply { status: number; body: Record<string, unknown> }
export interface Sending { end: Promise<Reply | 'cancelled' | 'lost'>; cancel(): void }

/** `onProgress` gets a whole percentage, and `onSent` is called when only the server is still busy. */
export function sendFile(
  address: string, file: File, onProgress: (percent: number) => void, onSent: () => void,
): Sending {
  const request = new XMLHttpRequest();
  const end = new Promise<Reply | 'cancelled' | 'lost'>((resolve) => {
    request.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.floor((e.loaded / e.total) * 100));
    });
    request.upload.addEventListener('load', onSent);
    request.addEventListener('abort', () => resolve('cancelled'));
    request.addEventListener('error', () => resolve('lost'));
    request.addEventListener('load', () => resolve({ status: request.status, body: readBody(request.responseText) }));
  });
  request.open('POST', address);
  request.setRequestHeader('Content-Type', 'application/octet-stream');
  request.send(file);
  return { end, cancel: () => request.abort() };
}

export function startUpload(
  file: File, name: string, onProgress: (percent: number) => void, onSent: () => void,
): Upload {
  const sending = sendFile(`/api/maps?name=${encodeURIComponent(name)}`, file, onProgress, onSent);
  const end = sending.end.then((reply): UploadEnd => {
    if (reply === 'cancelled') return { kind: 'cancelled' };
    if (reply === 'lost') return { kind: 'failed', text: STOPPED };
    const { mapId } = reply.body;
    return reply.status === 200 && typeof mapId === 'string'
      ? { kind: 'done', mapId } : { kind: 'failed', text: refusal(reply.body, file, TOO_MANY_MAPS) };
  });
  return { end, cancel: sending.cancel };
}

export function startHandoutUpload(
  file: File, name: string, onProgress: (percent: number) => void, onSent: () => void,
): HandoutUpload {
  const sending = sendFile(`/api/handouts?name=${encodeURIComponent(name)}`, file, onProgress, onSent);
  const end = sending.end.then((reply): HandoutUploadEnd => {
    if (reply === 'cancelled') return { kind: 'cancelled' };
    if (reply === 'lost') return { kind: 'failed', text: STOPPED };
    const { handoutId } = reply.body;
    return reply.status === 200 && typeof handoutId === 'string'
      ? { kind: 'done', id: handoutId } : { kind: 'failed', text: refusal(reply.body, file, TOO_MANY_HANDOUTS) };
  });
  return { end, cancel: sending.cancel };
}

/** `square`: as in PortraitSquare on the server. */
export function startPortraitUpload(
  file: File, square: { x: number; y: number; side: number }, onProgress: (percent: number) => void, onSent: () => void,
): PortraitUpload {
  const query = Object.entries(square).map(([name, part]) => `${name}=${part.toFixed(8)}`).join('&');
  const sending = sendFile(`/api/portraits?${query}`, file, onProgress, onSent);
  const end = sending.end.then((reply): HandoutUploadEnd => {
    if (reply === 'cancelled') return { kind: 'cancelled' };
    if (reply === 'lost') return { kind: 'failed', text: STOPPED };
    const { portraitId } = reply.body;
    return reply.status === 200 && typeof portraitId === 'string'
      ? { kind: 'done', id: portraitId } : { kind: 'failed', text: refusal(reply.body, file, STOPPED) };
  });
  return { end, cancel: sending.cancel };
}

function soundEnd({ status, body }: Reply, file: File): SoundUploadEnd {
  if (status === 200 && typeof body['soundId'] === 'string') return { kind: 'done' };
  const { error, durationMs } = body;
  switch (error) {
    case 'too-large': return { kind: 'failed', text: soundTooLarge(file.size) };
    case 'not-a-sound': return { kind: 'failed', text: NOT_A_SOUND };
    case 'damaged': return { kind: 'failed', text: DAMAGED_SOUND };
    case 'too-long':
      return { kind: 'failed', text: typeof durationMs === 'number' ? effectTooLong(durationMs) : errorText('too-long') };
    case 'bad-name': return { kind: 'failed', text: NO_NAME };
    case 'limit': return { kind: 'stopped', text: TOO_MANY_SOUNDS };
    case 'save-failed': return { kind: 'stopped', text: STORAGE_FAILED };
    case 'busy': return { kind: 'stopped', text: BUSY };
    case 'signed-out': return { kind: 'stopped', text: SIGNED_OUT };
    default: return { kind: 'lost' };
  }
}

export function startSoundUpload(
  file: File, about: { name: string; group: SoundGroup; tags: string[] },
  onProgress: (percent: number) => void, onSent: () => void,
): SoundUpload {
  const query = [`name=${encodeURIComponent(about.name)}`, `group=${about.group}`,
    `tags=${encodeURIComponent(about.tags.join(','))}`].join('&');
  const sending = sendFile(`/api/sounds?${query}`, file, onProgress, onSent);
  const end = sending.end.then((reply): SoundUploadEnd =>
    (reply === 'cancelled' || reply === 'lost' ? { kind: reply } : soundEnd(reply, file)));
  return { end, cancel: sending.cancel };
}
