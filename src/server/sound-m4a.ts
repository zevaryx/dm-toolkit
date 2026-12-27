/** M4A: one AAC track. Only the boxes needed to play it stay; the others become empty `free` ones. */
import { agrees, MAX_PARTS, must, PIECE, SoundRefused } from './sound-bytes.ts';
import type { Patches, Reader } from './sound-bytes.ts';

const BOX_HEAD = 8;
const MAX_MOOV = 8 * 1024 * 1024;
const MAX_FTYP = 4096;
/** Encoders write one or two, to skip the silence at the start. */
const MAX_EDITS = 4;
/** From the start of a sample entry's content to the boxes inside it. */
const SOUND_ENTRY = 28;
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const AAC_LC = 2;
/** With spectral band replication, and with parametric stereo as well. */
const [AAC_SBR, AAC_PS] = [5, 29];

interface Box { type: string; at: number; body: number; end: number }

/** The box whose first bytes are at `i` in `b`. `at` and `end` are places in the file or buffer it is in. */
function readBox(b: Buffer, i: number, at: number, end: number): Box {
  const size = b.readUInt32BE(i);
  const type = b.toString('latin1', i + 4, i + 8);
  const isLong = size === 1;
  const length = isLong ? Number(b.readBigUInt64BE(i + 8)) : size === 0 ? end - at : size;
  const body = at + (isLong ? 2 : 1) * BOX_HEAD;
  must(at + length >= body && at + length <= end);
  return { type, at, body, end: at + length };
}

function freeHead(length: number): Buffer {
  const head = Buffer.alloc(BOX_HEAD);
  head.writeUInt32BE(length);
  head.write('free', 4, 'latin1');
  return head;
}

/** The boxes in the `moov` box, which is in memory and cleaned there. */
function createBoxes(moov: Buffer): {
  /** Keeps the boxes that are wanted, and empties everything else between `from` and `end`. */
  keep(from: number, end: number, isWanted: (box: Box) => boolean): Map<string, Box>;
  /** The first box of each of these types. */
  first(from: number, end: number, ...types: string[]): Map<string, Box>;
  list(from: number, end: number): Box[];
} {
  let count = 0;
  function list(from: number, end: number): Box[] {
    const boxes: Box[] = [];
    for (let at = from; end - at >= BOX_HEAD;) {
      const box = readBox(moov, at, at, end);
      count += 1;
      must(count <= MAX_PARTS);
      boxes.push(box);
      at = box.end;
    }
    return boxes;
  }
  function clear(from: number, to: number): void {
    moov.fill(0, from, to);
    if (to - from >= BOX_HEAD) freeHead(to - from).copy(moov, from);
  }
  function keep(from: number, end: number, isWanted: (box: Box) => boolean): Map<string, Box> {
    const kept = new Map<string, Box>();
    let done = from;
    for (const box of list(from, end)) {
      if (kept.has(box.type) || !isWanted(box)) continue;
      clear(done, box.at);
      done = box.end;
      kept.set(box.type, box);
    }
    clear(done, end);
    return kept;
  }
  return { keep, list, first: (from, end, ...types) => keep(from, end, ({ type }) => types.includes(type)) };
}

function need(boxes: Map<string, Box>, type: string): Box {
  const box = boxes.get(type);
  must(box !== undefined);
  return box;
}

/** Reads the decoder's own header: seconds per packet of the core codec. */
function packetSeconds(config: Buffer): number {
  let bit = 0;
  const bits = (n: number): number => {
    let value = 0;
    for (let i = 0; i < n; i += 1, bit += 1) value = value * 2 + ((config.readUInt8(bit >> 3) >> (7 - (bit & 7))) & 1);
    return value;
  };
  const readRate = (): number => {
    const index = bits(4);
    return index === 15 ? bits(24) : AAC_RATES[index] ?? 0;
  };
  let kind = bits(5);
  const rate = readRate();
  const channels = bits(4);
  if (kind === AAC_SBR || kind === AAC_PS) {
    readRate();
    kind = bits(5);
  }
  must(kind === AAC_LC && channels >= 1 && channels <= 7 && rate >= 7350 && rate <= 192_000);
  return (bits(1) ? 960 : 1024) / rate;
}

/** Walks the nested descriptors of an `esds` box. Returns the decoder's header and where they end. */
function readDescriptors(moov: Buffer, esds: Box): { config: Buffer; end: number } {
  const open = (at: number, tag: number, within: number): { body: number; end: number } => {
    must(moov.readUInt8(at) === tag);
    let length = 0;
    for (let i = 1; i <= 4; i += 1) {
      const byte = moov.readUInt8(at + i);
      length = length * 128 + (byte & 127);
      if (byte < 128) {
        const body = at + i + 1;
        must(body + length <= within);
        return { body, end: body + length };
      }
    }
    throw new SoundRefused('damaged');
  };
  const stream = open(esds.body + 4, 3, esds.end);
  must((moov.readUInt8(stream.body + 2) & 0xe0) === 0);
  const decoder = open(stream.body + 3, 4, stream.end);
  must([0x40, 0x66, 0x67, 0x68].includes(moov.readUInt8(decoder.body)));
  const config = open(decoder.body + 13, 5, decoder.end);
  return { config: moov.subarray(config.body, config.end), end: stream.end };
}

/** Cleans `moov` in place and returns the length in ms. */
async function readMoov(moov: Buffer, dataBytes: number, reader: Reader): Promise<number> {
  const { keep, first, list } = createBoxes(moov);
  const u32 = (at: number): number => moov.readUInt32BE(at);
  const isLong = (box: Box): boolean => moov.readUInt8(box.body) === 1;
  /** Empties what follows the part of a box that means anything. */
  function trim(box: Box, used: number): void {
    must(box.body + used <= box.end);
    moov.fill(0, box.body + used, box.end);
  }
  /** A box that begins with its times of creation and change. */
  function trimTimes(box: Box, used: number): void {
    const long = isLong(box);
    trim(box, long ? used + 12 : used);
    moov.fill(0, box.body + 4, box.body + (long ? 20 : 12));
  }
  function trimTable(box: Box, countAt: number, each: number): void {
    trim(box, countAt + 4 + u32(box.body + countAt) * each);
  }
  const isSound = (track: Box): boolean => {
    const mdia = list(track.body, track.end).find(({ type }) => type === 'mdia');
    const hdlr = mdia && list(mdia.body, mdia.end).find(({ type }) => type === 'hdlr');
    return hdlr !== undefined && moov.toString('latin1', hdlr.body + 8, hdlr.body + 12) === 'soun';
  };

  must(!list(0, moov.length).some(({ type }) => type === 'mvex'));
  const top = keep(0, moov.length, (box) => box.type === 'mvhd' || (box.type === 'trak' && isSound(box)));
  trimTimes(need(top, 'mvhd'), 100);
  const track = need(top, 'trak');
  const inTrack = first(track.body, track.end, 'tkhd', 'edts', 'mdia');
  trimTimes(need(inTrack, 'tkhd'), 84);
  const edts = inTrack.get('edts');
  const elst = edts && first(edts.body, edts.end, 'elst').get('elst');
  if (elst) {
    must(u32(elst.body + 4) <= MAX_EDITS);
    trimTable(elst, 4, isLong(elst) ? 20 : 12);
  }

  const mdia = need(inTrack, 'mdia');
  const inMedia = first(mdia.body, mdia.end, 'mdhd', 'hdlr', 'minf');
  const mdhd = need(inMedia, 'mdhd');
  trimTimes(mdhd, 24);
  const timescale = u32(mdhd.body + (isLong(mdhd) ? 20 : 12));
  const duration = isLong(mdhd) ? Number(moov.readBigUInt64BE(mdhd.body + 24)) : u32(mdhd.body + 16);
  must(timescale > 0);
  const hdlr = need(inMedia, 'hdlr');
  trim(hdlr, 12); // its name follows

  const minf = need(inMedia, 'minf');
  const inInfo = first(minf.body, minf.end, 'smhd', 'dinf', 'stbl');
  const smhd = inInfo.get('smhd');
  if (smhd) trim(smhd, 8);
  const dinf = need(inInfo, 'dinf');
  const dref = need(first(dinf.body, dinf.end, 'dref'), 'dref');
  // "The data is in this file", in place of any address.
  trim(dref, 0);
  const place = Buffer.from('00000000000000010000000075726c2000000001', 'hex');
  must(dref.end - dref.body >= place.length);
  place.writeUInt32BE(dref.end - dref.body - 8, 8);
  place.copy(moov, dref.body);

  const stbl = need(inInfo, 'stbl');
  const tables = first(stbl.body, stbl.end, 'stsd', 'stts', 'stsc', 'stsz', 'stco', 'co64');
  trimTable(need(tables, 'stts'), 4, 8);
  trimTable(need(tables, 'stsc'), 4, 12);
  const [stco, co64] = [tables.get('stco'), tables.get('co64')];
  must(stco !== undefined || co64 !== undefined);
  if (stco) trimTable(stco, 4, 4);
  if (co64) trimTable(co64, 4, 8);

  const stsd = need(tables, 'stsd');
  const [entry] = list(stsd.body + 8, stsd.end);
  must(entry !== undefined && u32(stsd.body + 4) === 1 && entry.type === 'mp4a');
  must(moov.readUInt16BE(entry.body + 8) === 0);
  trim(stsd, entry.end - stsd.body);
  const esds = need(first(entry.body + SOUND_ENTRY, entry.end, 'esds'), 'esds');
  const { config, end } = readDescriptors(moov, esds);
  trim(esds, end - esds.body);

  const stsz = need(tables, 'stsz');
  const eachBytes = u32(stsz.body + 4);
  const count = u32(stsz.body + 8);
  let packets = count;
  let bytes = eachBytes * count;
  if (eachBytes === 0) {
    trimTable(stsz, 8, 4);
    packets = 0;
    for (let i = 0; i < count; i += 1) {
      if (i % (PIECE / 4) === 0) await reader.pause();
      const length = u32(stsz.body + 12 + i * 4);
      bytes += length;
      if (length > 0) packets += 1;
    }
  } else {
    trim(stsz, 12);
  }
  must(bytes <= dataBytes);
  const durationMs = (duration * 1000) / timescale;
  must(agrees(durationMs, packets * packetSeconds(config) * 1000));
  return durationMs;
}

export async function readM4a(reader: Reader, patches: Patches): Promise<number> {
  const { size } = reader;
  let moov: Box | null = null;
  let dataBytes = 0;
  let parts = 0;
  /** Where the boxes that go away began. */
  let done = 0;
  function clear(from: number, to: number): void {
    if (to - from < BOX_HEAD) return patches.zero(from, to - from);
    patches.put(from, freeHead(to - from));
    patches.zero(from + BOX_HEAD, to - from - BOX_HEAD);
  }

  for (let at = 0; size - at >= BOX_HEAD;) {
    const box = readBox(await reader.bytes(at, Math.min(2 * BOX_HEAD, size - at)), 0, at, size);
    parts += 1;
    must(parts <= MAX_PARTS && box.type !== 'moof');
    if (box.type === 'ftyp' && at === 0) {
      const length = box.end - box.body;
      must(length >= 8 && length <= MAX_FTYP);
      const brands = Buffer.alloc(length);
      brands.write('M4A ', 'latin1');
      for (let i = 8; i + 4 <= length; i += 4) brands.write(i === 8 ? 'mp42' : 'isom', i, 'latin1');
      patches.put(box.body, brands);
    } else if (box.type === 'moov') {
      must(moov === null && box.end - box.body <= MAX_MOOV);
      moov = box;
    } else if (box.type === 'mdat') {
      dataBytes += box.end - box.body;
    } else {
      at = box.end;
      continue;
    }
    clear(done, box.at);
    done = box.end;
    at = box.end;
  }
  clear(done, size);
  must(moov !== null);
  const inside = await reader.part(moov.body, moov.end - moov.body);
  const durationMs = await readMoov(inside, dataBytes, reader);
  patches.put(moov.body, inside);
  return durationMs;
}
