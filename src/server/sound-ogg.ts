/** Ogg with one Vorbis or Opus stream: empties the comment packet and checks every page. */
import { SOUND_LIMITS } from '../shared/protocol.ts';
import { agrees, MAX_PARTS, must } from './sound-bytes.ts';
import type { Patches, Reader } from './sound-bytes.ts';

const PAGE_HEAD = 27;
const CRC_AT = 22;
const NO_CRC = new Uint8Array(4);
const NO_GRANULE = 0xffff_ffff_ffff_ffffn;
const [CONTINUED, FIRST, LAST] = [1, 2, 4];
const MAX_COMMENTS = 1024 * 1024;
const OPUS_RATE = 48_000;
/** A short Vorbis file that could decode to more than this is a trap for the browser's memory. */
const MAX_DECODED_MS = 4 * 60_000;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n << 24;
  for (let bit = 0; bit < 8; bit += 1) value = value < 0 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});

/** Of a page whose checksum field is zero. `before` is the result for the bytes in front of these. */
export function oggCrc(page: Uint8Array, before = 0): number {
  let crc = before;
  for (const byte of page) crc = (crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ byte) & 255] ?? 0);
  return crc >>> 0;
}

interface Codec {
  rate: number;
  /** Samples to leave out at the start. */
  skip: number;
  comment: string;
  /** Packets before the first with audio. */
  headers: number;
  /** The most samples a packet can hold, from its first two bytes. */
  samplesIn(packet: Buffer): number;
  /** True if samplesIn is exact. */
  isExact: boolean;
}

function opusSamples(packet: Buffer): number {
  const [toc, count = 0] = packet;
  if (toc === undefined) return 0;
  const config = toc >> 3;
  const [sizes, i] = config < 12 ? [[480, 960, 1920, 2880], config & 3]
    : config < 16 ? [[480, 960], config & 1] : [[120, 240, 480, 960], config & 3];
  const frames = [1, 2, 2, count & 63][toc & 3] ?? 0;
  return (sizes[i] ?? 0) * frames;
}

function readCodec(packet: Buffer): Codec {
  if (packet.toString('latin1', 0, 8) === 'OpusHead') {
    const channels = packet.readUInt8(9);
    must(channels >= 1 && channels <= 8);
    return {
      rate: OPUS_RATE, skip: packet.readUInt16LE(10), comment: 'OpusTags', headers: 2,
      samplesIn: opusSamples, isExact: true,
    };
  }
  must(packet.toString('latin1', 0, 7) === '\x01vorbis');
  const channels = packet.readUInt8(11);
  const rate = packet.readUInt32LE(12);
  const block = 2 ** (packet.readUInt8(28) >> 4);
  must(channels >= 1 && channels <= 8 && rate >= 8000 && rate <= 192_000 && block >= 64 && block <= 8192);
  return { rate, skip: 0, comment: '\x03vorbis', headers: 3, samplesIn: () => block / 2, isExact: false };
}

/** No vendor and no comments. Vorbis ends with a 1; in Opus that place is padding. */
function emptyComment({ comment, isExact }: Codec): Buffer {
  const empty = Buffer.alloc(16);
  empty.write(comment, 'latin1');
  if (!isExact) empty.writeUInt8(1, 15);
  return empty;
}

export async function readOgg(reader: Reader, patches: Patches): Promise<number> {
  const { size } = reader;
  let codec: Codec | null = null;
  let serial = 0;
  let granule = 0n;
  let samples = 0;
  let packet = 0;
  /** Bytes so far of a packet that goes on. Null between packets. */
  let open: number | null = null;
  let commentPages = 0;
  let isOver = false;

  for (let at = 0; at < size;) {
    if (isOver && (size - at < 4 || (await reader.bytes(at, 4)).toString('latin1') !== 'OggS')) {
      patches.zero(at, size - at);
      break;
    }
    const segments = (await reader.bytes(at, PAGE_HEAD)).readUInt8(26);
    const lacing = Buffer.from((await reader.bytes(at, PAGE_HEAD + segments)).subarray(PAGE_HEAD));
    const head = PAGE_HEAD + segments;
    const page = await reader.bytes(at, lacing.reduce((sum, n) => sum + n, head));
    must(page.toString('latin1', 0, 5) === 'OggS\0');
    const crc = oggCrc(page.subarray(CRC_AT + 4), oggCrc(NO_CRC, oggCrc(page.subarray(0, CRC_AT))));
    must(crc === page.readUInt32LE(CRC_AT));
    const flags = page.readUInt8(5);
    // One stream only: another could carry anything.
    must((at === 0) === ((flags & FIRST) !== 0) && (at === 0 || page.readUInt32LE(14) === serial));
    must(((flags & CONTINUED) !== 0) === (open !== null) && !isOver);

    let clean: Buffer | null = null;
    let from = head;
    for (const length of lacing) {
      const before: number = open ?? 0;
      const part = page.subarray(from, from + length);
      if (packet === 0) {
        must(length < 255 && !codec);
        codec = readCodec(part);
      } else if (packet === 1) {
        must(codec !== null && before + length <= MAX_COMMENTS);
        const magic = Buffer.from(codec.comment, 'latin1');
        if (before === 0) must(part.subarray(0, magic.length).equals(magic));
        clean ??= Buffer.from(page);
        clean.fill(0, from, from + length);
        if (before === 0) {
          must(length >= 16);
          emptyComment(codec).copy(clean, from);
        }
      } else if (codec && packet >= codec.headers && open === null) {
        samples += codec.samplesIn(part);
      }
      from += length;
      if (length === 255) {
        open = before + length;
      } else {
        open = null;
        packet += 1;
      }
    }
    if (clean) {
      commentPages += 1;
      must(commentPages <= MAX_PARTS);
      clean.fill(0, CRC_AT, CRC_AT + 4);
      clean.writeUInt32LE(oggCrc(clean), CRC_AT);
      patches.put(at, clean);
    }
    if (at === 0) {
      must(packet === 1 && open === null);
      serial = page.readUInt32LE(14);
    }
    const position = page.readBigUInt64LE(6);
    if (position !== NO_GRANULE) granule = position;
    isOver = (flags & LAST) !== 0;
    at += page.length;
  }

  must(codec !== null && packet > codec.headers);
  const { rate, skip, isExact } = codec;
  const durationMs = ((Number(granule) - skip) * 1000) / rate;
  const mostMs = (samples * 1000) / rate;
  must(isExact ? agrees(durationMs, mostMs) : durationMs <= mostMs || agrees(durationMs, mostMs));
  must(isExact || durationMs > SOUND_LIMITS.effectMs || mostMs <= MAX_DECODED_MS);
  return durationMs;
}
