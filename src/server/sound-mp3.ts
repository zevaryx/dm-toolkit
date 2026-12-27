/** MP3: walks every frame, and zeroes everything between them. */
import { agrees, MAX_PARTS, must, PIECE } from './sound-bytes.ts';
import type { Patches, Reader } from './sound-bytes.ts';

export interface Mp3Frame { version: 1 | 2; rate: number; samples: number; length: number; mono: boolean }

/** kbit/s for layer III, by version. */
const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;
const RATES = [44100, 48000, 32000];
const HEADER = 4;
/** More than two of the longest frames and a header. */
const CHAIN = 3000;
const ID3_HEAD = 10;
const APE_FOOT = 32;
const ID3V1 = 128;
const MAX_TAGS = 8;

/** Null unless a layer III frame of known length starts here. */
export function readFrameHeader(b: Buffer, at: number): Mp3Frame | null {
  if (at + HEADER > b.length) return null;
  const head = b.readUInt32BE(at);
  const id = (head >>> 19) & 3; // 0: version 2.5, 2: version 2, 3: version 1
  if (head >>> 21 !== 0x7ff || id === 1 || ((head >>> 17) & 3) !== 1 || (head & 3) === 2) return null;
  const version = id === 3 ? 1 : 2;
  const kbits = BITRATES[version][(head >>> 12) & 15];
  const base = RATES[(head >>> 10) & 3];
  if (!kbits || base === undefined) return null;
  const rate = base / (id === 3 ? 1 : id === 2 ? 2 : 4);
  const length = Math.floor(((version === 1 ? 144 : 72) * kbits * 1000) / rate) + ((head >>> 9) & 1);
  return { version, rate, samples: version === 1 ? 1152 : 576, length, mono: ((head >>> 6) & 3) === 3 };
}

const isSame = (a: Mp3Frame, b: Mp3Frame): boolean => a.version === b.version && a.rate === b.rate;

/** The first of `count` matching frames in a row. Null if there is none before `limit`. */
async function findFrame(
  reader: Reader, from: number, limit: number, end: number, count: number, like: Mp3Frame | null,
): Promise<number | null> {
  function isChain(piece: Buffer, start: number, pieceAt: number): boolean {
    let at = start;
    let first = like;
    for (let i = 0; i < count; i += 1) {
      // After an interruption, a last frame that ends with the sound is enough.
      if (i > 0 && like && pieceAt + at === end) return true;
      const frame = readFrameHeader(piece, at);
      if (!frame || (first && !isSame(first, frame))) return false;
      first = frame;
      at += frame.length;
    }
    return pieceAt + at <= end;
  }
  for (let at = from; at < limit;) {
    const piece = await reader.bytes(at, Math.min(PIECE, end - at));
    const isLast = at + piece.length === end;
    const searched = isLast ? piece.length : piece.length - CHAIN;
    for (let i = piece.indexOf(0xff); i >= 0 && i < searched && at + i < limit; i = piece.indexOf(0xff, i + 1)) {
      if (isChain(piece, i, at)) return at + i;
    }
    at += searched;
  }
  return null;
}

/** Where the tags at the start end. */
async function skipFrontTags(reader: Reader): Promise<number> {
  let at = 0;
  for (let i = 0; i < MAX_TAGS && at + ID3_HEAD <= reader.size; i += 1) {
    const head = await reader.bytes(at, ID3_HEAD);
    if (head.toString('latin1', 0, 3) !== 'ID3') break;
    const size = [6, 7, 8, 9].reduce((sum, n) => sum * 128 + (head.readUInt8(n) & 127), 0);
    at += ID3_HEAD + size + (head.readUInt8(5) & 16 ? ID3_HEAD : 0);
  }
  must(at < reader.size);
  return at;
}

/** Where the tags at the end begin. */
async function skipBackTags(reader: Reader, start: number): Promise<number> {
  let end = reader.size;
  for (let i = 0; i < MAX_TAGS; i += 1) {
    if (end - start >= ID3V1 && (await reader.bytes(end - ID3V1, 3)).toString('latin1') === 'TAG') {
      end -= ID3V1;
      continue;
    }
    if (end - start < APE_FOOT) break;
    const foot = await reader.bytes(end - APE_FOOT, APE_FOOT);
    if (foot.toString('latin1', 0, 8) !== 'APETAGEX') break;
    const length = foot.readUInt32LE(12) + (foot.readUInt32LE(20) >>> 31) * APE_FOOT;
    if (length < APE_FOOT || length > end - start) break;
    end -= length;
  }
  return end;
}

/** How many frames the first frame says there are. Null if it does not. */
async function declaredFrames(reader: Reader, at: number, frame: Mp3Frame): Promise<number | null> {
  const place = HEADER + (frame.version === 1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17);
  if (frame.length < place + 12) return null;
  const info = await reader.bytes(at + place, 12);
  const isInfo = ['Xing', 'Info'].includes(info.toString('latin1', 0, 4)) && (info.readUInt32BE(4) & 1) === 1;
  return isInfo ? info.readUInt32BE(8) : null;
}

export async function readMp3(reader: Reader, patches: Patches): Promise<number> {
  const front = await skipFrontTags(reader);
  const end = await skipBackTags(reader, front);
  const start = await findFrame(reader, front, Math.min(front + PIECE, end), end, 3, null);
  must(start !== null);
  const first = readFrameHeader(await reader.bytes(start, HEADER), 0);
  must(first !== null);

  if (start >= ID3_HEAD) {
    // One empty tag up to the first frame, so that a player need not search for it.
    const size = start - ID3_HEAD;
    patches.put(0, Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, ...[21, 14, 7, 0].map((n) => (size >> n) & 127)]));
    patches.zero(ID3_HEAD, size);
  } else {
    patches.zero(0, start);
  }

  const mayLose = (end - start) / 10;
  let frames = 0;
  let lost = 0;
  let gaps = 0;
  for (let at = start; at < end;) {
    const frame = at + HEADER <= end ? readFrameHeader(await reader.bytes(at, HEADER), 0) : null;
    if (frame && isSame(first, frame)) {
      if (at + frame.length > end) { // the last one is cut short
        patches.zero(at, end - at);
        break;
      }
      frames += 1;
      at += frame.length;
      continue;
    }
    const limit = Math.min(end, at + mayLose - lost + 1);
    const next = (await findFrame(reader, at, limit, end, 2, first)) ?? (limit === end ? end : null);
    must(next !== null);
    lost += next - at;
    gaps += 1;
    must(lost <= mayLose && gaps <= MAX_PARTS);
    patches.zero(at, next - at);
    at = next;
  }
  patches.zero(end, reader.size - end);

  const toMs = (count: number): number => (count * first.samples * 1000) / first.rate;
  const declared = await declaredFrames(reader, start, first);
  must(declared === null || agrees(toMs(declared), toMs(frames)));
  return toMs(frames);
}
