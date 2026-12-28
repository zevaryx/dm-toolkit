/** Reading a character out of a PDF: good files, odd ones and hostile ones. */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import { PdfRefused, readFields } from '../../src/server/pdf.ts';
import { checkReply, readSheet, toDraft } from '../../src/server/sheet-reader.ts';
import { tempDir } from './helpers.ts';
import { hex, literal, packed, packedSheet, pdf, SHEET, sheetPdf, stream, utf16, widget } from './sheet-pdf.ts';

const DRAFT = {
  fullName: 'Mirabel Thornwick Ashgrove', classLevel: 'Bard 3, Fighter 2', ac: 15, speed: '30 ft.', passive: 13, maxHp: 38, initiative: 3,
  abilities: { str: 8, dex: 16, con: 14, int: 10, wis: 12, cha: 18 },
};
const EMPTY = {
  fullName: null, classLevel: null, ac: null, speed: null, passive: null, maxHp: null, initiative: null,
  abilities: { str: null, dex: null, con: null, int: null, wis: null, cha: null },
};
const draftOf = (file: Uint8Array): ReturnType<typeof toDraft> => toDraft(readFields(file));
const refused = (reason: PdfRefused['reason']) => (error: unknown): boolean => error instanceof PdfRefused && error.reason === reason;
const from = (changes: Record<string, string>): ReturnType<typeof toDraft> => toDraft(new Map(Object.entries({ ...SHEET, ...changes })));

test('a sheet, however the PDF writes its text', () => {
  assert.deepEqual(draftOf(sheetPdf()), DRAFT);
  assert.deepEqual(draftOf(sheetPdf({}, hex)), DRAFT, 'hex strings');
  assert.deepEqual(draftOf(sheetPdf({}, utf16)), DRAFT, 'UTF-16');
  assert.deepEqual(draftOf(packedSheet()), DRAFT, 'an object stream');
  assert.equal(draftOf(sheetPdf({ CharacterName: 'Zażółć Łąka' }, utf16))?.fullName, 'Zażółć Łąka');
  assert.equal(draftOf(sheetPdf({ CharacterName: 'Ana (the \\ Red)' }))?.fullName, 'Ana (the \\ Red)');
});

test('the text of a field', () => {
  const read = (value: string): string | undefined => readFields(pdf([widget('A', value)])).get('A');
  assert.equal(read('(a\\(b\\) (c) \\101\\7\\n\\q\\\nd)'), 'a(b) (c) A\x07\nqd');
  assert.equal(read('<4 1 4>'), 'A@');
  assert.equal(read('(\\222\\240)'), '\u2122\u20ac', 'PDFDocEncoding');
  assert.equal(read('<FEFF0041 00>'), 'A', 'half a letter');
  assert.equal(read('/Yes#20No'), 'Yes No');
  assert.equal(read('17'), '17');
  assert.equal(read('true'), '');
  assert.equal(read('% a note\n(b)'), 'b');
  assert.equal(read(`(${'x'.repeat(5000)})`)?.length, 2000);
});

test('names are trimmed, the first of two fields wins, and references are followed four times', () => {
  const linked = (id: number): string => `<</Subtype/Widget/T(A)/V ${id} 0 R>>`;
  assert.equal(readFields(pdf([linked(2), '3 0 R', '4 0 R', '(far)'])).get('A'), 'far');
  assert.equal(readFields(pdf([linked(2), '3 0 R', '4 0 R', '5 0 R', '6 0 R', '(too far)'])).get('A'), '');
  assert.equal(readFields(pdf([linked(9)])).get('A'), '');
  assert.deepEqual([...readFields(pdf([widget(' A ', '(1)'), widget('A', '(2)'), '<</T(B)/V(3)>>']))], [['A', '1']], 'B is no field');
  assert.equal(readFields(Buffer.concat([pdf([widget('A', '(old)')]), Buffer.from(`1 0 obj ${widget('A', '(new)')} endobj %%EOF`)])).get('A'), 'new');
});

test('the length of a stream may be wrong, or in another object', () => {
  const inside = 'q 1 0 obj <</Subtype/Widget/T(Hidden)/V(1)>> endobj';
  for (const length of ['3', '99999999', '7 0 R', '-1']) {
    const fields = readFields(pdf([`<</Length ${length}>>\nstream\n${inside}\nendstream`, widget('A', '(1)')]));
    assert.deepEqual([...fields.keys()], ['A'], length);
  }
});

test('the score is the number without a sign, in whichever field', () => {
  const str = (a: string, b: string): number | null | undefined => from({ STR: a, STRmod: b })?.abilities.str;
  for (const [a, b, score] of [
    ['-1', '8', 8], ['8', '-1', 8], ['+0', '10', 10], ['10', '+0', 10], ['\u22121', '9', 9], ['+5', '20', 20],
    ['15', '2', 15], ['2', '15', 15], ['10', '0', 10], // without signs: the one that follows from the other
    ['15', '3', null], ['+1', '+2', null], ['', '14', null], ['+2', '', null], ['+2', '31', null], ['+2', '0', null], ['+2', '14.5', null], ['--', '--', null],
  ] as const) assert.equal(str(a, b), score, `${a} | ${b}`);
});

test('the forms of the other fields', () => {
  for (const [name, value, key, wanted] of [
    ['Speed', '30 ft. (Walking)', 'speed', '30 ft.'], ['Speed', '30 ft. (Walking) / 60 ft. (Flying)', 'speed', '30 ft. (Walking) / 60 ft. (Flying)'],
    ['Speed', '30 ft. (Walking), 60 ft. (Flying)', 'speed', '30 ft. (Walking), 60 ft. (Flying)'], ['Speed', '25 ft.', 'speed', '25 ft.'],
    ['Speed', '--', 'speed', null], ['Speed', '', 'speed', null],
    ['CLASS  LEVEL', 'Wizard 5', 'classLevel', 'Wizard 5'], ['CLASS  LEVEL', 'x'.repeat(200), 'classLevel', 'x'.repeat(60)],
    ['CharacterName', ' Ann\r\nLee\u202e\u0000 ', 'fullName', 'Ann Lee'], ['CharacterName', ' ', 'fullName', null],
    ['AC', '0', 'ac', null], ['AC', '51', 'ac', null], ['AC', '50', 'ac', 50], ['AC', '1e1', 'ac', null], ['AC', '--', 'ac', null],
    ['MaxHP', '0', 'maxHp', null], ['MaxHP', '999', 'maxHp', 999], ['MaxHP', '1000', 'maxHp', null],
    ['Init', '-2', 'initiative', -2], ['Init', '+0', 'initiative', 0], ['Init', '\u22121', 'initiative', -1], ['Init', '+99', 'initiative', null],
  ] as const) assert.equal(from({ [name]: value })?.[key], wanted, `${name}: ${value}`);
});

test('what is not a character sheet', () => {
  assert.equal(toDraft(new Map()), null);
  assert.equal(toDraft(new Map([['CharacterName', 'Ann'], ['AC', '1'], ['Speed', '2'], ['Init', '3']])), null, 'too few fields');
  assert.equal(draftOf(sheetPdf({ CharacterName: undefined })), null);
  const names = Object.keys(SHEET);
  assert.deepEqual(toDraft(new Map(names.map((name) => [name, '']))), EMPTY, 'an empty sheet is one');
  assert.deepEqual(toDraft(new Map(Object.entries(SHEET).map(([name, value]) => [` ${name.toUpperCase()} `, value]))), DRAFT);
});

test('a damaged file, or none at all', () => {
  assert.throws(() => readFields(Buffer.from('PK\x03\x04')), refused('not-a-pdf'));
  assert.throws(() => readFields(Buffer.alloc(0)), refused('not-a-pdf'));
  const whole = sheetPdf();
  for (const part of [0.01, 0.2, 0.5, 0.8, 0.99]) {
    assert.throws(() => readFields(whole.subarray(0, Math.floor(whole.length * part))), refused('damaged'), `cut at ${part}`);
  }
  for (const [name, object] of Object.entries({
    'a list that does not end': '[1 2', 'a text that does not end': '(a', 'a hex text that does not end': '<41', 'other hex': '<4x>',
    'a value without a name': '<<(a) 1>>', 'a stray mark': '<</A }>>', 'a stream that does not end': '<<>>\nstream\nabc',
  })) assert.throws(() => readFields(pdf([object])), refused('damaged'), name);
  const xref = stream('/Type/XRef/Encrypt 5 0 R', Buffer.from('x'));
  assert.throws(() => readFields(pdf([widget('A', '(1)')], '/Root 1 0 R/Encrypt 5 0 R')), refused('damaged'), 'encrypted');
  assert.throws(() => readFields(pdf([xref])), refused('damaged'), 'encrypted, in a stream');
});

test('packed objects that are not as they should be', () => {
  const bytes = deflateSync(Buffer.from('1 0 (a)'));
  const text = (about: string): Buffer => pdf([stream(`/Type/ObjStm${about}`, bytes)]);
  assert.doesNotThrow(() => readFields(text('/N 1/First 4/Filter/FlateDecode')));
  assert.doesNotThrow(() => readFields(text('/N 1/First 4/Filter[/FlateDecode]')));
  for (const about of [
    '/N 1/First 4', '/N 1/First 4/Filter/LZWDecode', '/N 1/First 4/Filter[/FlateDecode/FlateDecode]', '/N 9/First 4/Filter/FlateDecode',
    '/N 1/First 4/Filter/FlateDecode/DecodeParms<</Predictor 12>>', '/First 4/Filter/FlateDecode', '/N 1/First 999/Filter/FlateDecode',
    '/N 1/First 0/Filter/FlateDecode', '/N -1/First 4/Filter/FlateDecode', '/N 1e9/First 4/Filter/FlateDecode',
  ]) assert.throws(() => readFields(text(about)), refused('damaged'), about);
  assert.throws(() => readFields(pdf([stream('/Type/ObjStm/N 1/First 4/Filter/FlateDecode', Buffer.from('no zlib'))])), refused('damaged'));
});

/** Each of them costs memory or time without the limits. */
const HOSTILE: Readonly<Record<string, () => Buffer>> = {
  'cut off': () => sheetPdf().subarray(0, 900),
  'endless nesting': () => pdf(['['.repeat(5_000_000)]),
  'nested dictionaries': () => pdf(['<</A'.repeat(1_000_000)]),
  'a reference to itself': () => pdf(['1 0 R', '3 0 R', '2 0 R', ...['A', 'B'].map((name, i) => widget(name, `${i + 1} 0 R`))]),
  'a stream that unpacks to 1 GB': () => {
    const about = '/Type/ObjStm/N 1/First 4/Filter/FlateDecode';
    return pdf([stream(about, deflateSync(Buffer.alloc(1024 ** 3), { level: 1 }))]);
  },
  '50,001 objects': () => pdf(Array.from({ length: 50_001 }, () => '1')),
  '50,001 packed objects': () => pdf([packed(Array.from({ length: 50_001 }, () => '1'))]),
  '5,001 fields': () => pdf(Array.from({ length: 5001 }, (_, i) => widget(`F${i}`, '(1)'))),
  encrypted: () => pdf([widget('CharacterName', '(x)')], '/Encrypt 5 0 R'),
  'streams without an end': () => pdf(['<<>>\nstream\n'.repeat(500_000)]),
  'digits only': () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(19_000_000, '1')]),
  'spaces after a number': () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 '.repeat(4_700_000))]),
  'half a megabyte of open brackets': () => pdf([`(${'('.repeat(500_000)}`]),
};

async function onDisk(t: TestContext, file: Buffer): Promise<string> {
  const path = join(await tempDir(t), 'sheet.pdf');
  await writeFile(path, file);
  return path;
}

test('hostile files are refused in time, and leave this process free', { timeout: 120_000 }, async (t) => {
  for (const [name, make] of Object.entries(HOSTILE)) {
    const path = await onDisk(t, make());
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 10);
    const from = performance.now();
    const result = await readSheet(path, new AbortController().signal).catch((error: unknown) => error);
    clearInterval(beat);
    assert.ok(result instanceof PdfRefused, name);
    assert.equal(result.reason, name === 'a reference to itself' ? 'not-a-character' : 'damaged', name);
    t.diagnostic(`${name}: ${Math.round(performance.now() - from)} ms`);
    assert.ok(performance.now() - from < 6000, `${name} took ${Math.round(performance.now() - from)} ms`);
    assert.ok(longest < 1000, `${name} held up this process for ${Math.round(longest)} ms`);
  }
});

test('the child process gives the same as reading here, one file after the other', async (t) => {
  const { signal } = new AbortController();
  const [good, other, none] = [await onDisk(t, sheetPdf()), await onDisk(t, pdf([widget('A', '(1)')])), await onDisk(t, Buffer.from('hello'))];
  const all = await Promise.allSettled([good, other, none, `${good}.gone`, good].map((path) => readSheet(path, signal)));
  assert.deepEqual(all.map((one) => (one.status === 'fulfilled' ? one.value : one.reason instanceof PdfRefused && one.reason.reason)),
    [DRAFT, 'not-a-character', 'not-a-pdf', 'damaged', DRAFT]);
});

test('reading stops when the DM goes away', async (t) => {
  const path = await onDisk(t, sheetPdf());
  const stop = new AbortController();
  const reading = readSheet(path, stop.signal);
  stop.abort(new Error('gone'));
  await assert.rejects(reading, /gone/);
  assert.deepEqual(await readSheet(path, new AbortController().signal), DRAFT);
});

test('the reply of the child process is checked field by field', () => {
  assert.deepEqual(checkReply({ ok: true, draft: { ...DRAFT, more: 1 }, more: 1 }), { ok: true, draft: DRAFT });
  assert.deepEqual(checkReply({ ok: true, draft: EMPTY }), { ok: true, draft: EMPTY });
  assert.deepEqual(checkReply({ ok: false, reason: 'damaged' }), { ok: false, reason: 'damaged' });
  for (const reply of [
    null, 'x', {}, { ok: 1, draft: DRAFT }, { ok: false }, { ok: false, reason: 'other' }, { ok: true },
    ...[{ ac: 51 }, { ac: '15' }, { ac: undefined }, { maxHp: 0 }, { maxHp: 1.5 }, { initiative: NaN }, { fullName: 5 }, { fullName: '' },
      { fullName: 'x'.repeat(500) }, { fullName: 'a\u0000b' }, { speed: 'x'.repeat(61) }, { classLevel: ['x'] }, { abilities: null },
      { abilities: { ...DRAFT.abilities, str: 31 } }, { abilities: { str: 8 } }].map((change) => ({ ok: true, draft: { ...DRAFT, ...change } })),
  ]) assert.equal(checkReply(reply), null, JSON.stringify(reply));
});
