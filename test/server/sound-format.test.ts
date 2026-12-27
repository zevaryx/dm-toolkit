import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { inspect, oggCrc, SoundRefused, sniff } from '../../src/server/sound-format.ts';
import { readFrameHeader } from '../../src/server/sound-mp3.ts';
import {
  box, check, chunk, format, id3, m4a, MARKER, mp3, opus, page, patched, REAL, realSound, riff, sampleEntry, vorbis,
  vorbisHead,
} from './sound-samples.ts';

const lengthOf = async (file: Buffer): Promise<number> => (await check(file)).durationMs;
async function refused(file: Buffer, what: string, code = 'damaged'): Promise<void> {
  const started = performance.now();
  await assert.rejects(check(file), (error) => error instanceof SoundRefused && error.code === code, what);
  assert.ok(performance.now() - started < 1000, `${what} took too long`);
}

// ---- The vectors of the design

test('MP3 headers', () => {
  const read = (...bytes: number[]): unknown => {
    const frame = readFrameHeader(Buffer.from(bytes), 0);
    return frame && [frame.length, frame.samples, frame.rate];
  };
  assert.deepEqual(read(0xff, 0xfb, 0x90, 0), [417, 1152, 44100]);
  assert.deepEqual(read(0xff, 0xf3, 0x40, 0), [104, 576, 22050]);
  assert.equal(read(0xff, 0xfb, 0x00, 0), null, 'no bitrate');
  assert.equal(read(0xff, 0xfb, 0xf0, 0), null, 'bad bitrate');
  assert.equal(read(0xff, 0xfb, 0x9c, 0), null, 'bad rate');
  assert.equal(read(0xff, 0xfd, 0x90, 0), null, 'layer II');
  assert.equal(read(0xff, 0xf1, 0x50, 0x80), null, 'AAC on its own');
});

test('lengths', async () => {
  assert.equal(await lengthOf(mp3(1000)), 26_122);
  assert.equal(await lengthOf(riff(format({ channels: 2, rate: 44_100, bits: 16 }), chunk('data', Buffer.alloc(352_800)))), 2000);
  assert.equal(await lengthOf(m4a()), 10_000);
  assert.equal(await lengthOf(m4a({ edits: 4 })), 10_000);
  assert.equal(await lengthOf(vorbis(96_000, 95)), 2000);
  assert.equal(await lengthOf(opus(96_312, 101)), 2000);
  assert.equal(oggCrc(Buffer.from('123456789')), 0x89a1897f);
});

test('the first bytes tell the type', () => {
  const type = (text: string): unknown => sniff(Buffer.from(text, 'latin1'));
  assert.equal(type('RIFF\0\0\0\0WAVE'), 'wav');
  assert.equal(type('RIFF\0\0\0\0WEBP'), null);
  assert.equal(type('OggS\0\0\0\0\0\0\0\0'), 'ogg');
  assert.equal(type('\0\0\0\x20ftypM4A '), 'm4a');
  assert.equal(type('ID3\x04\0\0\0\0\0\0\0\0'), 'mp3');
  assert.equal(type('\xff\xfb\x90\0'), 'mp3');
  for (const other of ['', 'ID', '\xff', 'fLaC\0\0\0\x22', '<html>', '\x89PNG\r\n\x1a\n']) assert.equal(type(other), null, other);
});

// ---- Real files

test('a real file of each type loses its titles and nothing else', async () => {
  for (const name of REAL) {
    const file = await realSound(name);
    assert.ok(file.includes(MARKER), name);
    const facts = await check(file);
    assert.ok(facts.durationMs >= 990 && facts.durationMs <= 1120, `${name}: ${facts.durationMs}`);
    const clean = patched(file, facts);
    assert.equal(clean.length, file.length);
    for (const word of [MARKER, 'Lavf', 'title', 'TIT2', 'SoundHandler']) assert.ok(!clean.includes(word), `${word} in ${name}`);
    const again = await check(clean);
    assert.equal(again.durationMs, facts.durationMs, name);
    assert.deepEqual(patched(clean, again), clean, `${name} is already clean`);
  }
});

test('a real file that is cut short or has a changed byte is refused, or as short as what is left', async () => {
  for (const name of ['tone.m4a', 'vorbis.ogg', 'opus.ogg', 'tone.wav'] as const) {
    const file = await realSound(name);
    await refused(file.subarray(0, file.length >> 1), name);
  }
  const ogg = await realSound('vorbis.ogg');
  ogg[ogg.length - 5] = (ogg.at(-5) ?? 0) ^ 1;
  await refused(ogg, 'a wrong checksum');
  const song = await realSound('tone.mp3');
  await refused(song.subarray(0, song.length >> 1), 'its first frame says how many there are');
  assert.equal(await lengthOf(mp3(100).subarray(0, 417 * 50 + 100)), Math.round((50 * 1152) / 44.1));
});

// ---- What is cleaned

test('MP3: everything outside the frames is emptied', async () => {
  const ape = Buffer.alloc(32);
  ape.write('APETAGEX');
  ape.writeUInt32LE(32 + 10, 12);
  const v1 = Buffer.alloc(128, 'TAG secret ');
  const tagged = Buffer.concat([
    id3('secret one'), id3('secret two'), Buffer.from('secret'), mp3(20), Buffer.from('secret gap'), mp3(20),
    Buffer.from('secret ape'), ape, v1,
  ]);
  const facts = await check(tagged);
  assert.equal(facts.durationMs, Math.round((40 * 1152) / 44.1));
  const clean = patched(tagged, facts);
  assert.ok(!clean.includes('secret') && !clean.includes('TAG') && !clean.includes('APE'));
  assert.equal(clean.subarray(0, 3).toString(), 'ID3', 'one empty tag, which leads to the first frame');
  const frames = 417 * 20;
  assert.deepEqual(clean.subarray(46, 46 + frames), mp3(20));
  assert.deepEqual(clean.subarray(56 + frames, 56 + 2 * frames), mp3(20));
});

test('MP3: a file that is mostly something else is damaged', async () => {
  await refused(Buffer.concat([mp3(20), Buffer.alloc(417 * 4), mp3(20)]).subarray(0, 417 * 30), 'over 10% unreadable');
  await refused(Buffer.concat([id3(''), randomBytes(70_000), mp3(50)]), 'no frame near the start');
  await refused(mp3(2), 'two frames');
  await refused(id3('x', 5000), 'a tag longer than the file');
  await refused(Buffer.concat([id3('x'), Buffer.alloc(200_000, 0xff)]), 'nothing but ones');
});

test('WAV: only the format and the samples stay, and trailing bytes go too', async () => {
  const samples = Buffer.alloc(8001, 99);
  const file = Buffer.concat([
    riff(chunk('LIST', Buffer.from('secret list')), format(), chunk('bext', Buffer.from('secret')), chunk('data', samples),
      chunk('id3 ', Buffer.from('secret id3'))),
    Buffer.from('secret after the end'),
  ]);
  const clean = patched(file, await check(file));
  assert.ok(!clean.includes('secret'));
  assert.ok(clean.includes(samples));
  assert.deepEqual([clean.toString('latin1', 12, 16), clean.readUInt32LE(4)], ['JUNK', file.length - 8]);
  const long = Buffer.concat([format().subarray(8), Buffer.from('secret')]);
  const more = riff(chunk('fmt ', long), chunk('data', samples));
  assert.ok(!patched(more, await check(more)).includes('secret'), 'more than the format needs');
});

test('WAV: formats, and lengths that do not fit', async () => {
  const data = chunk('data', Buffer.alloc(48_000));
  const ok = [
    format({ bits: 8 }), format({ bits: 16 }), format({ bits: 24 }), format({ bits: 32 }), format({ tag: 3, bits: 32 }),
    format({ channels: 8 }), format({ rate: 192_000 }),
    chunk('fmt ', Buffer.concat([Buffer.from([0xfe, 0xff]), format({ bits: 24, channels: 2 }).subarray(10),
      Buffer.from([22, 0, 24, 0, 3, 0, 0, 0, 1, 0]), Buffer.from('000000001000800000aa00389b71', 'hex')])),
  ];
  for (const fmt of ok) assert.ok((await lengthOf(riff(fmt, data))) > 0);
  const bad: [string, Buffer][] = [
    ['ADPCM', riff(format({ tag: 2, bits: 8 }), data)], ['64 bit', riff(format({ tag: 3, bits: 64 }), data)],
    ['no channel', riff(format({ channels: 0 }), data)], ['9 channels', riff(format({ channels: 9 }), data)],
    ['a slow rate', riff(format({ rate: 100 }), data)], ['another byte rate', riff(format({ byteRate: 1 }), data)],
    ['no format', riff(data)], ['the format last', riff(data, format())], ['no data', riff(format())],
    ['empty', riff(format(), chunk('data', Buffer.alloc(0)))],
    ['half of it', riff(format(), chunk('data', Buffer.alloc(8000), 16_000))],
    ['endless', riff(format(), chunk('data', Buffer.alloc(8000), 0xffffffff))],
  ];
  for (const [what, file] of bad) await refused(file, what);
  const cut = riff(format(), chunk('data', Buffer.alloc(7600), 8000));
  const facts = await check(cut);
  assert.equal(facts.durationMs, 950);
  assert.equal(patched(cut, facts).readUInt32LE(40), 7600, 'the file says how much is left');
});

test('M4A: only the boxes that play stay', async () => {
  const secret = Buffer.from('secret');
  const file = m4a({
    before: [box('free', secret), box('uuid', secret), box('skip', secret)],
    inMoov: [box('udta', box('meta', secret)), box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('text'), secret))),
      box('iods', secret)],
  });
  const facts = await check(file);
  const clean = patched(file, facts);
  assert.equal(facts.durationMs, 10_000);
  for (const word of ['secret', 'Secret', 'udta', 'uuid', 'skip']) assert.ok(!clean.includes(word), word);
  assert.equal(await lengthOf(clean), 10_000);
  const at = clean.indexOf('mdhd');
  assert.equal(clean.readBigUInt64BE(at + 8), 0n, 'the time it was made');
});

test('M4A: other codecs, protected and odd files are damaged', async () => {
  const bad: [string, Buffer][] = [
    ['ALAC', m4a({ entry: sampleEntry('alac') })], ['protected', m4a({ entry: sampleEntry('drms') })],
    ['encrypted', m4a({ entry: sampleEntry('enca') })], ['no sound', m4a({ handler: 'vide' })],
    ['fragmented', Buffer.concat([m4a(), box('moof')])], ['made for fragments', m4a({ inMoov: [box('mvex')] })],
    ['two moov', Buffer.concat([m4a(), m4a()])], ['no moov', box('ftyp', Buffer.alloc(8))],
    ['a length that is too long', m4a({ duration: 44_100 * 60 })], ['too short', m4a({ duration: 44_100 })],
    ['more edits than a sound needs', m4a({ edits: 5 })],
    ['cut in the data', m4a().subarray(0, -200)],
  ];
  for (const [what, file] of bad) await refused(file, what);
  const short = m4a();
  short.writeUInt32BE(9000, short.indexOf('stsz') + 8); // more bytes than there are
  await refused(short, 'sizes that lead outside the data');
});

test('Ogg: one stream, whole pages, and an empty comment', async () => {
  const file = vorbis(96_000, 95);
  const clean = patched(file, await check(file));
  assert.ok(!clean.includes('Abc') && !clean.includes('somebody'));
  const end = Buffer.concat([file, Buffer.from('TAG secret')]);
  assert.ok(!patched(end, await check(end)).includes('secret'), 'after the last page');
  const other = page([vorbisHead()], { flags: 2, serial: 10 });
  const first = page([vorbisHead()], { flags: 2 });
  const bad: [string, Buffer][] = [
    ['a second stream beside it', Buffer.concat([first, other, file.subarray(first.length)])],
    ['a second stream after it', Buffer.concat([file, vorbis(96_000, 95)])],
    ['noise between pages', Buffer.concat([first, Buffer.from('noise'), file.subarray(first.length)])],
    ['only headers', file.subarray(0, first.length + page([Buffer.alloc(41), Buffer.alloc(7)]).length)],
    ['another codec', page([Buffer.from('\x7fFLAC\x01\0\0\x01')], { flags: 2 })],
    ['many channels', vorbis(96_000, 95, vorbisHead({ channels: 200 }))],
    ['too long for its packets', vorbis(48_000 * 60, 95)], ['Opus of another length', opus(48_000 * 10, 101)],
    ['a huge comment', vorbis(96_000, 95, vorbisHead(), Buffer.alloc(60_000, 1))],
    ['negative', vorbis(-5, 95)],
  ];
  for (const [what, bytes] of bad) await refused(bytes, what);
});

test('Ogg: a short Vorbis file that could decode to minutes is refused', async () => {
  // 2 s declared; 12,000 packets of up to 1024 samples are up to 256 s.
  await refused(vorbis(96_000, 12_000), 'a trap for the memory of the browser');
  assert.equal(await lengthOf(vorbis(48_000 * 100, 12_000)), 100_000, 'a long one is never decoded in one piece');
});

// ---- Hostile files

test('hostile and random files are refused quickly', { timeout: 30_000 }, async () => {
  const many = (one: Buffer, count: number): Buffer => Buffer.concat(Array.from({ length: count }, () => one));
  const ftyp = box('ftyp', Buffer.alloc(8));
  const long = Buffer.alloc(16);
  long.writeUInt32BE(1);
  long.write('free', 4);
  long.writeBigUInt64BE(0xffff_ffff_ffff_fff0n, 8);
  const loop = Buffer.alloc(16);
  loop.writeUInt32BE(1);
  loop.write('free', 4);
  const cases: [string, Buffer][] = [
    ['100,000 boxes', Buffer.concat([ftyp, many(box('free'), 100_000)])],
    ['100,000 boxes inside', Buffer.concat([ftyp, box('moov', many(box('trak'), 100_000))])],
    ['a box of size 0 in moov', Buffer.concat([ftyp, box('moov', Buffer.from('\0\0\0\0trak'))])],
    ['a box smaller than its head', Buffer.concat([ftyp, Buffer.from('\0\0\0\x04free')])],
    ['a huge box', Buffer.concat([ftyp, long])], ['a long box of size 0', Buffer.concat([ftyp, loop])],
    ['a huge moov', Buffer.concat([ftyp, box('moov', Buffer.alloc(9 * 1024 * 1024))])],
    ['100,000 chunks', riff(format(), many(chunk('junk', Buffer.alloc(0)), 100_000))],
    ['chunks of the largest size', riff(chunk('LIST', Buffer.alloc(0), 0xffffffff))],
    ['100,000 pages', Buffer.concat([page([vorbisHead()], { flags: 2 }), many(page([]), 100_000)])],
    ['50 MB of ones', Buffer.concat([id3(''), Buffer.alloc(50_000_000, 0xff)])],
    ['frames that lead nowhere', Buffer.concat([mp3(3), many(Buffer.from([0xff, 0xfb, 0x90, 0]), 1_000_000)])],
  ];
  for (const [what, file] of cases) await refused(file, what);
  for (const head of ['RIFF\0\0\0\0WAVE', 'OggS', '\0\0\0\x20ftyp', 'ID3']) {
    for (let i = 0; i < 25; i += 1) await refused(Buffer.concat([Buffer.from(head, 'latin1'), randomBytes(20_000)]), `random ${head}`);
  }
  await refused(randomBytes(12).fill(1), 'random', 'not-a-sound');
  await refused(Buffer.alloc(0), 'empty', 'not-a-sound');
});

test('changed bytes in real files never cause any other error', { timeout: 60_000 }, async () => {
  let seed = 1;
  const next = (below: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % below;
  };
  for (const name of REAL) {
    const file = await realSound(name);
    for (let i = 0; i < 300; i += 1) {
      const copy = Buffer.from(file);
      for (let n = 0; n < 1 + next(4); n += 1) copy[next(copy.length)] = next(256);
      await check(copy).catch((error: unknown) => {
        assert.ok(error instanceof SoundRefused, `${name}, round ${i}: ${String(error)}`);
      });
    }
  }
});

test('a check lets other work run, and can be stopped', async () => {
  const large = mp3(100_000);
  let turns = 0;
  const timer = setInterval(() => { turns += 1; }, 1);
  await check(large);
  clearInterval(timer);
  assert.ok(turns > 3, `${turns}`);
  const gone = new AbortController();
  const job = check(large, gone.signal);
  setImmediate(() => gone.abort());
  await assert.rejects(job, { name: 'AbortError' });
  let most = 0;
  await inspect({
    size: large.length,
    read: async (at, n) => {
      most = Math.max(most, n);
      return Buffer.from(large.subarray(at, at + n));
    },
  }, new AbortController().signal);
  assert.equal(most, 64 * 1024);
});
