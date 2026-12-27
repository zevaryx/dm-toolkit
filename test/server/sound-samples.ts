/** Sound files made byte by byte, so that a test can say exactly what is wrong with one. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inspect, oggCrc } from '../../src/server/sound-format.ts';
import type { SoundFacts } from '../../src/server/sound-format.ts';

/** In the titles of the files in the sounds folder, one second of tone each. */
export const MARKER = 'Zyxomma';
export const REAL = ['tone.mp3', 'tone.m4a', 'vorbis.ogg', 'opus.ogg', 'tone.wav'] as const;
export const realSound = (name: (typeof REAL)[number]): Promise<Buffer> =>
  readFile(fileURLToPath(new URL(`./sounds/${name}`, import.meta.url)));

export function check(file: Buffer, signal = new AbortController().signal): Promise<SoundFacts> {
  return inspect({ size: file.length, read: async (at, n) => Buffer.from(file.subarray(at, at + n)) }, signal);
}

export function patched(file: Buffer, { patches }: SoundFacts): Buffer {
  const copy = Buffer.from(file);
  for (const patch of patches) {
    if ('zero' in patch) copy.fill(0, patch.at, patch.at + patch.zero);
    else copy.set(patch.bytes, patch.at);
  }
  return copy;
}

const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const be32 = (n: number): Buffer => u32(n).swap32();

// ---- WAV

export function chunk(id: string, body: Buffer, length = body.length): Buffer {
  return Buffer.concat([Buffer.from(id), u32(length), body, Buffer.alloc(body.length % 2)]);
}
export function format(o: { tag?: number; channels?: number; rate?: number; bits?: number; byteRate?: number } = {}): Buffer {
  const { tag = 1, channels = 1, rate = 8000, bits = 8 } = o;
  const block = (channels * bits) / 8;
  return chunk('fmt ', Buffer.concat([
    u16(tag), u16(channels), u32(rate), u32(o.byteRate ?? rate * block), u16(block), u16(bits)]));
}
export function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length + 4), Buffer.from('WAVE'), body]);
}
/** 8000 bytes a second. `level` makes files differ. */
export const wav = (ms: number, level = 100): Buffer => riff(format(), chunk('data', Buffer.alloc(ms * 8, level)));

// ---- MP3

/** 417 bytes, 44100 Hz. */
export function mp3(frames: number, header = [0xff, 0xfb, 0x90, 0x00], length = 417): Buffer {
  const frame = Buffer.alloc(length, 0x55);
  frame.set(header);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}
export function id3(text: string, size = text.length): Buffer {
  return Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, ...[21, 14, 7, 0].map((n) => (size >> n) & 127)]), Buffer.from(text)]);
}

// ---- M4A

export const box = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([be32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};
const zeros = (n: number): Buffer => Buffer.alloc(n);
const table = (type: string, ...values: number[]): Buffer => box(type, zeros(4), ...values.map(be32));

export function sampleEntry(type = 'mp4a'): Buffer {
  const config = Buffer.from([5, 2, 0x12, 0x08]); // AAC LC, 44100 Hz, one channel
  const decoder = Buffer.concat([Buffer.from([4, 13 + config.length, 0x40, 0x15]), zeros(11), config]);
  const stream = Buffer.concat([Buffer.from([3, 3 + decoder.length, 0, 1, 0]), decoder]);
  return box(type, zeros(6), Buffer.from([0, 1]), zeros(20), box('esds', zeros(4), stream));
}

export interface M4aParts {
  packets?: number; duration?: number; entry?: Buffer; handler?: string; edits?: number; inMoov?: Buffer[]; before?: Buffer[];
}
/** Timescale 44100, packets of 1024 samples and 4 bytes. */
export function m4a(o: M4aParts = {}): Buffer {
  const { packets = 431, duration = 441_000, handler = 'soun' } = o;
  const track = box('trak',
    box('tkhd', zeros(84)),
    ...(o.edits === undefined ? [] : [box('edts', box('elst', zeros(4), be32(o.edits), zeros(12 * o.edits)))]),
    box('mdia',
      box('mdhd', zeros(4), be32(111), be32(222), be32(44_100), be32(duration), zeros(4)),
      box('hdlr', zeros(8), Buffer.from(handler), zeros(12), Buffer.from('Secret handler name\0')),
      box('minf', box('smhd', zeros(8)), box('dinf', table('dref', 1, 12, 0x75726c20, 1)),
        box('stbl', box('stsd', zeros(4), be32(1), o.entry ?? sampleEntry()), table('stts', 1, packets, 1024),
          table('stsc', 1, 1, packets, 1), table('stsz', 4, packets), table('stco', 1, 48)))));
  return Buffer.concat([
    box('ftyp', Buffer.from('M4A \0\0\0\0isom')), ...(o.before ?? []),
    box('moov', box('mvhd', zeros(100)), track, ...(o.inMoov ?? [])),
    box('mdat', Buffer.alloc(packets * 4, 7)),
  ]);
}

// ---- Ogg

export interface PageOptions { flags?: number; granule?: number; serial?: number }
/** One page with whole packets. */
export function page(packets: Buffer[], { flags = 0, granule = 0, serial = 9 }: PageOptions = {}): Buffer {
  const lacing = packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27);
  head.write('OggS');
  head.writeUInt8(flags, 5);
  head.writeBigInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt8(lacing.length, 26);
  const whole = Buffer.concat([head, Buffer.from(lacing), ...packets]);
  whole.writeUInt32LE(oggCrc(whole), 22);
  return whole;
}

export function vorbisHead(o: { block?: number; channels?: number } = {}): Buffer {
  return Buffer.concat([Buffer.from('\x01vorbis'), zeros(4), Buffer.from([o.channels ?? 1]), u32(48_000), zeros(12),
    Buffer.from([((o.block ?? 11) << 4) | 8, 1])]);
}
const vorbisComment = Buffer.from('\x03vorbis\x08\0\0\0somebody\x01\0\0\0\x09\0\0\0TITLE=Abc\x01');
/** Blocks of 2048 samples. The last granule is the length at 48000 Hz. */
export function vorbis(granule: number, packets: number, head = vorbisHead(), comment = vorbisComment): Buffer {
  const audio = Array.from({ length: packets }, () => Buffer.from([0]));
  const pages: Buffer[] = [];
  for (let i = 0; i < packets; i += 200) {
    pages.push(page(audio.slice(i, i + 200), { granule, flags: i + 200 >= packets ? 4 : 0 }));
  }
  return Buffer.concat([page([head], { flags: 2 }), page([comment, Buffer.from('\x05vorbis')]), ...pages]);
}
/** Packets of 20 ms, with 312 samples to skip. */
export function opus(granule: number, packets: number): Buffer {
  const head = Buffer.concat([Buffer.from('OpusHead\x01\x01'), u16(312), u32(48_000), zeros(3)]);
  const audio = Array.from({ length: packets }, () => Buffer.from([0x98, 0])); // 20 ms, one frame
  return Buffer.concat([
    page([head], { flags: 2 }), page([Buffer.from('OpusTags\x03\0\0\0Abc\0\0\0\0')]), page(audio, { granule, flags: 4 }),
  ]);
}
