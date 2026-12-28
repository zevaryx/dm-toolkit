/** The form fields of a PDF from a stranger. Decodes nothing else, and follows no script or link. */
import { inflateSync } from 'node:zlib';
import { LIMITS } from '../shared/protocol.ts';

/** `not-a-character`: a good PDF, but of something else. */
export class PdfRefused extends Error {
  readonly reason: 'not-a-pdf' | 'damaged' | 'not-a-character';
  constructor(reason: PdfRefused['reason']) {
    super(`The PDF could not be read: ${reason}`);
    this.reason = reason;
  }
}

const HEADER = '%PDF-';
/** Of the first bytes. Enough to tell a PDF from anything else. */
export const PDF_HEAD_BYTES = HEADER.length;
const MAX_OBJECTS = 50_000;
const MAX_LEVELS = 16;
const MAX_REFERENCES = 4;
const MAX_FIELDS = 5000;
const MAX_VALUE = 2000;
const MAX_UNPACKED = 20 * 1024 * 1024;

type Value =
  | null | number
  | { kind: 'name' | 'text'; text: string }                    // one character for each byte
  | { kind: 'reference'; id: number }
  | Value[]
  | Map<string, Value>;

/** The numbers of an object, or the end of the file. Bounded, so that each byte is tried a fixed number of times. */
const OBJECT = /(?<![0-9])(\d{1,10})[\0\t\n\f\r ]{1,16}\d{1,5}[\0\t\n\f\r ]{1,16}obj(?![A-Za-z])|trailer/g;
const SPACE = /(?:[\0\t\n\f\r ]+|%[^\r\n]*)*/y;
/** Neither a space nor a delimiter. */
const WORD = /[^\0\t\n\f\r ()<>[\]{}/%]*/y;
const REFERENCE = /(\d{1,10})[\0\t\n\f\r ]{1,16}\d{1,5}[\0\t\n\f\r ]{1,16}R(?![^\0\t\n\f\r ()<>[\]{}/%])/y;
const NUMBER = /^[+-]?(?:\d{1,20}(?:\.\d{0,20})?|\.\d{1,20})$/;
const PLAIN_TEXT = /[^()\\]*/y;
const HEX_TEXT = /[0-9A-Fa-f\0\t\n\f\r ]*/y;
const STREAM = /stream(?:\r\n|\n|\r)/y;
const END_STREAM = 'endstream';
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

const damaged = (): PdfRefused => new PdfRefused('damaged');

/** Reads values from the text, going only forward. */
class Reader {
  at: number;
  readonly source: string;
  constructor(source: string, at = 0) {
    this.source = source;
    this.at = at;
  }

  /** What `pattern`, which is sticky, matches here. Goes past it. */
  match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source);
    if (found) this.at = pattern.lastIndex;
    return found;
  }

  value(level = 0): Value {
    if (level > MAX_LEVELS) throw damaged();
    this.match(SPACE);
    const { source, at } = this;
    switch (source[at]) {
      case undefined: throw damaged();
      case '/': return this.name();
      case '(': return this.literal();
      case '[': {
        this.at += 1;
        const items: Value[] = [];
        while (!this.ends(']')) items.push(this.value(level + 1));
        return items;
      }
      case '<':
        if (source[at + 1] !== '<') return this.hex();
        this.at += 2;
        return this.dictionary(level);
      default: return this.word();
    }
  }

  /** Goes past the end of a list or dictionary, if it is here. */
  private ends(mark: string): boolean {
    this.match(SPACE);
    if (!this.source.startsWith(mark, this.at)) return false;
    this.at += mark.length;
    return true;
  }

  private dictionary(level: number): Map<string, Value> {
    const entries = new Map<string, Value>();
    while (!this.ends('>>')) {
      if (this.source[this.at] !== '/') throw damaged();
      const { text } = this.name();
      entries.set(text, this.value(level + 1));
    }
    return entries;
  }

  private name(): { kind: 'name'; text: string } {
    this.at += 1;
    const text = this.match(WORD)?.[0] ?? '';
    const decoded = text.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return { kind: 'name', text: decoded };
  }

  private word(): Value {
    const reference = this.match(REFERENCE);
    if (reference) return { kind: 'reference', id: Number(reference[1]) };
    const text = this.match(WORD)?.[0] ?? '';
    if (text === '') throw damaged(); // a delimiter that begins nothing
    return NUMBER.test(text) ? Number(text) : null; // `true`, `null` and the like say nothing here
  }

  private literal(): Value {
    this.at += 1;
    const parts: string[] = [];
    let open = 1;
    for (;;) {
      parts.push(this.match(PLAIN_TEXT)?.[0] ?? '');
      const mark = this.source[this.at];
      if (mark === undefined) throw damaged();
      this.at += 1;
      if (mark === '\\') parts.push(this.escape());
      else {
        open += mark === '(' ? 1 : -1;
        if (open === 0) return { kind: 'text', text: parts.join('') };
        parts.push(mark);
      }
    }
  }

  private escape(): string {
    const octal = this.match(/[0-7]{1,3}/y);
    if (octal) return String.fromCharCode(parseInt(octal[0], 8) & 0xff);
    if (this.match(/\r\n|\r|\n/y)) return ''; // the text goes on in the next line
    const letter = this.source[this.at] ?? '';
    this.at += 1;
    return ESCAPES[letter] ?? letter;
  }

  private hex(): Value {
    this.at += 1;
    const digits = (this.match(HEX_TEXT)?.[0] ?? '').replace(/[^0-9A-Fa-f]/g, '');
    if (this.source[this.at] !== '>') throw damaged();
    this.at += 1;
    return { kind: 'text', text: Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex').toString('latin1') };
  }
}

const isName = (value: Value | undefined, text: string): boolean =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'name' && value.text === text;

/** The objects by number. Of two with one number, the later one is the newer. */
class Objects {
  private readonly known = new Map<number, Value>();
  private count = 0;
  private unpacked = 0;

  add(id: number, value: Value): void {
    this.count += 1;
    if (this.count > MAX_OBJECTS) throw damaged();
    this.known.set(id, value);
  }
  all(): Iterable<Value> {
    return this.known.values();
  }
  /** Follows references. Null where they lead nowhere, or too far. */
  resolve(value: Value | undefined): Value {
    let found = value ?? null;
    for (let i = 0; i <= MAX_REFERENCES; i += 1) {
      if (found === null || typeof found !== 'object' || !('kind' in found) || found.kind !== 'reference') return found;
      found = this.known.get(found.id) ?? null;
    }
    return null;
  }

  /** The objects in an object stream. */
  unpack(about: Map<string, Value>, packed: Uint8Array): void {
    const filter = about.get('Filter');
    const only = Array.isArray(filter) && filter.length === 1 ? filter[0] : filter;
    if (!isName(only, 'FlateDecode') || (about.get('DecodeParms') ?? null) !== null) throw damaged();
    const [count, first] = [about.get('N'), about.get('First')];
    if (typeof count !== 'number' || typeof first !== 'number' || !(count >= 0 && count <= MAX_OBJECTS)) throw damaged();
    const reader = new Reader(this.inflate(packed));
    const places: { id: number; at: number }[] = [];
    for (let i = 0; i < count; i += 1) {
      const [id, offset] = [reader.value(), reader.value()];
      if (typeof id !== 'number' || typeof offset !== 'number') throw damaged();
      places.push({ id, at: first + offset });
    }
    for (const { id, at } of places) {
      if (!(at >= reader.at)) throw damaged(); // or many could name one large object
      reader.at = at;
      this.add(id, reader.value());
    }
  }

  private inflate(packed: Uint8Array): string {
    const left = MAX_UNPACKED - this.unpacked;
    if (left <= 0) throw damaged();
    let bytes: Buffer;
    try {
      bytes = inflateSync(packed, { maxOutputLength: left });
    } catch {
      throw damaged();
    }
    this.unpacked += bytes.length;
    return bytes.toString('latin1');
  }
}

/** Goes past the stream that belongs to `about`, if one is here, and returns its bytes as a range. */
function passStream(reader: Reader, about: Map<string, Value>): { from: number; to: number } | null {
  reader.match(SPACE);
  if (!reader.match(STREAM)) return null;
  const from = reader.at;
  const length = about.get('Length');
  let to = typeof length === 'number' && Number.isInteger(length) && length >= 0 ? from + length : -1;
  const isEnd = (at: number): boolean => /^[\r\n]{0,2}endstream/.test(reader.source.slice(at, at + 2 + END_STREAM.length));
  // The length may be wrong, or in another object. Then the search begins once, at the start.
  if (to < 0 || !isEnd(to)) to = reader.source.indexOf(END_STREAM, from);
  if (to < 0) throw damaged();
  reader.at = reader.source.indexOf(END_STREAM, to) + END_STREAM.length;
  return { from, to };
}

function readObjects(file: Uint8Array): Objects {
  const source = Buffer.from(file.buffer, file.byteOffset, file.byteLength).toString('latin1');
  if (!source.startsWith(HEADER)) throw new PdfRefused('not-a-pdf');
  const objects = new Objects();
  const packed: { about: Map<string, Value>; from: number; to: number }[] = [];
  const reader = new Reader(source);
  for (;;) {
    OBJECT.lastIndex = reader.at;
    const found = OBJECT.exec(source);
    if (!found) break;
    reader.at = OBJECT.lastIndex;
    const value = reader.value();
    const about = value instanceof Map ? value : null;
    if (found[1] === undefined) {
      if (about?.has('Encrypt')) throw damaged();
      continue;
    }
    objects.add(Number(found[1]), value);
    const stream = about && passStream(reader, about);
    if (!about || !stream) continue;
    if (isName(about.get('Type'), 'XRef') && about.has('Encrypt')) throw damaged();
    if (isName(about.get('Type'), 'ObjStm')) packed.push({ about, ...stream });
  }
  if (source.indexOf('%%EOF', reader.at) < 0) throw damaged(); // cut off
  for (const { about, from, to } of packed) objects.unpack(about, file.subarray(from, to));
  return objects;
}

/** Where PDFDocEncoding is not Latin-1: 0x18 to 0x1f, and 0x80 to 0xa0. */
const LOW = '\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc';
const HIGH = '\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c\u201d\u2018'
  + '\u2019\u201a\u2122\ufb01\ufb02\u0141\u0152\u0160\u0178\u017d\u0131\u0142\u0153\u0161\u017e\ufffd\u20ac';

function decode(bytes: string): string {
  if (bytes.startsWith('\xfe\xff')) {
    const pairs = Buffer.from(bytes.slice(2, 2 + 2 * MAX_VALUE), 'latin1');
    return pairs.subarray(0, pairs.length - (pairs.length % 2)).swap16().toString('utf16le');
  }
  return bytes.slice(0, MAX_VALUE).replace(/[\x18-\x1f\x80-\xa0]/g, (c) => {
    const code = c.charCodeAt(0);
    return (code < 0x20 ? LOW[code - 0x18] : HIGH[code - 0x80]) ?? '';
  });
}

function toText(value: Value): string {
  if (typeof value === 'number') return String(value);
  if (value === null || !('kind' in value) || value.kind === 'reference') return '';
  return decode(value.text);
}

/** Field name, trimmed, to its value. The first field of a name wins. Throws PdfRefused. */
export function readFields(file: Uint8Array): Map<string, string> {
  if (file.length > LIMITS.pdfBytes) throw damaged();
  const objects = readObjects(file);
  const fields = new Map<string, string>();
  let count = 0;
  for (const value of objects.all()) {
    if (!(value instanceof Map) || !value.has('T')) continue;
    if (!isName(objects.resolve(value.get('Subtype')), 'Widget') && !value.has('FT')) continue;
    count += 1;
    if (count > MAX_FIELDS) throw damaged();
    const name = toText(objects.resolve(value.get('T'))).trim();
    if (name !== '' && !fields.has(name)) fields.set(name, toText(objects.resolve(value.get('V'))));
  }
  return fields;
}
