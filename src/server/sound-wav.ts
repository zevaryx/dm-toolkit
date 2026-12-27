/** WAV: keeps the format and the samples. Everything around them becomes empty JUNK chunks. */
import { MAX_PARTS, must } from './sound-bytes.ts';
import type { Patches, Reader } from './sound-bytes.ts';

const CHUNK_HEAD = 8;
const FIRST_CHUNK = 12;
const PLAIN = 16;
const EXTENSIBLE = 40;
const PCM = 1;
const FLOAT = 3;
/** The rest of the id of a format in an extensible header, after its number. */
const FORMAT_ID = Buffer.from('000000001000800000aa00389b71', 'hex');

interface Part { body: number; end: number }

/** Checks the format. Returns bytes per second, and how much of the chunk says anything. */
function readFormat(fmt: Buffer): { byteRate: number; used: number } {
  must(fmt.length >= PLAIN);
  const isExtensible = fmt.readUInt16LE(0) === 0xfffe;
  must(!isExtensible || (fmt.length >= EXTENSIBLE && fmt.subarray(26, EXTENSIBLE).equals(FORMAT_ID)));
  const format = fmt.readUInt16LE(isExtensible ? 24 : 0);
  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const byteRate = fmt.readUInt32LE(8);
  const bits = fmt.readUInt16LE(14);
  must(format === PCM ? [8, 16, 24, 32].includes(bits) : format === FLOAT && bits === 32);
  must(channels >= 1 && channels <= 8 && rate >= 8000 && rate <= 192_000);
  const block = (channels * bits) / 8;
  must(fmt.readUInt16LE(12) === block && byteRate === rate * block);
  return { byteRate, used: isExtensible ? EXTENSIBLE : PLAIN };
}

export async function readWav(reader: Reader, patches: Patches): Promise<number> {
  const { size } = reader;
  /** Hides what is between two parts that stay. */
  function clear(from: number, to: number): void {
    if (to - from < CHUNK_HEAD) return patches.zero(from, to - from);
    const head = Buffer.from('JUNK\0\0\0\0', 'latin1');
    head.writeUInt32LE(to - from - CHUNK_HEAD, 4);
    patches.put(from, head);
    patches.zero(from + CHUNK_HEAD, to - from - CHUNK_HEAD);
  }

  let fmt: Part | null = null;
  let data: Part | null = null;
  let parts = 0;
  for (let at = FIRST_CHUNK; !data && at + CHUNK_HEAD <= size;) {
    const head = await reader.bytes(at, CHUNK_HEAD);
    const body = at + CHUNK_HEAD;
    const id = head.toString('latin1', 0, 4);
    const length = head.readUInt32LE(4);
    if (id === 'fmt ' && !fmt) fmt = { body, end: body + length };
    else if (id === 'data') data = { body, end: body + length };
    at = body + length + (length % 2);
    parts += 1;
    must(parts <= MAX_PARTS);
  }
  must(fmt !== null && data !== null && fmt.end <= data.body - CHUNK_HEAD);
  const { byteRate, used } = readFormat(await reader.bytes(fmt.body, Math.min(EXTENSIBLE, fmt.end - fmt.body)));

  const end = Math.min(data.end, size);
  const durationMs = ((end - data.body) * 1000) / byteRate;
  must(end - data.body >= (data.end - data.body) * 0.9); // a little may be cut off

  const sizes = Buffer.alloc(4);
  sizes.writeUInt32LE(size - CHUNK_HEAD);
  patches.put(4, sizes);
  clear(FIRST_CHUNK, fmt.body - CHUNK_HEAD);
  const afterFormat = fmt.end + ((fmt.end - fmt.body) % 2);
  patches.zero(fmt.body + used, afterFormat - fmt.body - used);
  clear(afterFormat, data.body - CHUNK_HEAD);
  if (end !== data.end) {
    const kept = Buffer.alloc(4);
    kept.writeUInt32LE(end - data.body);
    patches.put(data.body - 4, kept);
  }
  const afterData = Math.min(size, end + ((end - data.body) % 2));
  patches.zero(end, afterData - end);
  clear(afterData, size);
  return durationMs;
}
