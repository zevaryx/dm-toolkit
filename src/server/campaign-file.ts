/** The format of a campaign file: a header with the rows as JSON, then the pictures and sounds. */
import { createHash } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/parse.ts';
import { INFO_LIMITS, LIMITS, SOUND_LIMITS } from '../shared/protocol.ts';
import { MIGRATIONS } from './schema.ts';

export const MAGIC = 'DMTKCAMP';
/** Another number means that older apps cannot read the file. */
export const FORMAT = 1;
export const MAX_HEADER_BYTES = 32 * 1024 * 1024;
export const HASH_BYTES = 32;
/** The magic, the format and the length of the header. */
export const HEAD_BYTES = 16;
/** Files are read, hashed and written in pieces of this size. */
export const PIECE_BYTES = 1024 * 1024;

export interface FileHeader {
  /** The version of the database that the rows come from. */
  schema: number; madeAt: string;
  /** Per table the columns, then the rows in rowid order. BLOB as base64. */
  tables: Record<string, { columns: string[]; rows: (string | number | null)[][] }>;
  /** In the order in which their bytes follow. `id`: picture_id, or sound.ref. */
  files: { kind: 'map' | 'handout' | 'portrait' | 'sound'; id: string; bytes: number }[];
}
export type FileEntry = FileHeader['files'][number];
export type FileKind = FileEntry['kind'];
type Value = string | number | null;

/** The file cannot be used. The messages are fixed words, never something from the file. */
export class FileRefused extends Error {
  readonly code: 'not-ours' | 'damaged' | 'newer';
  constructor(code: FileRefused['code']) {
    super(`The campaign file was refused: ${code}`);
    this.code = code;
  }
}
const damaged = (): FileRefused => new FileRefused('damaged');
function must(ok: boolean): asserts ok {
  if (!ok) throw damaged();
}

/** Everything that belongs to a campaign. An older database has fewer of them. */
const TABLES = ['campaign', 'map', 'token', 'placement', 'character', 'note', 'handout', 'fight', 'fight_entry',
  'scene', 'sound', 'sound_pack'] as const;
type Table = (typeof TABLES)[number];
const TOKENS = 20_000;
/** More than these are refused before a row is stored. */
const MOST_ROWS: Record<Table, number> = {
  campaign: 1, map: LIMITS.maps, token: TOKENS, placement: LIMITS.maps * LIMITS.tokensOnMap, character: LIMITS.players,
  note: TOKENS + LIMITS.maps, handout: INFO_LIMITS.handouts, fight: 1, fight_entry: INFO_LIMITS.entries,
  scene: LIMITS.scenes, sound: SOUND_LIMITS.sounds, sound_pack: 100,
};
const MOST_BYTES: Record<FileKind, number> = {
  map: LIMITS.uploadBytes, handout: LIMITS.uploadBytes, portrait: LIMITS.uploadBytes, sound: SOUND_LIMITS.bytes,
};
/** The column that names the files of a kind. */
const NAMED_BY: Record<FileKind, readonly [Table, string]> = {
  map: ['map', 'picture_id'], handout: ['handout', 'picture_id'], portrait: ['token', 'portrait_id'], sound: ['sound', 'ref'],
};
/** Of any text in a row. More than the longest note and the squares of the largest map need. */
const MOST_TEXT = 20_000;
/** By `table.column`: the most characters. Kept as cleanName gives them. */
const NAMES: Readonly<Record<string, number>> = {
  'map.name': LIMITS.mapName, 'token.name': LIMITS.privateName, 'token.label': LIMITS.name,
  'handout.name': INFO_LIMITS.handoutName, 'fight_entry.name': INFO_LIMITS.line, 'scene.name': LIMITS.sceneName,
  'sound.name': SOUND_LIMITS.name, 'character.full_name': LIMITS.fullName,
  'character.class_level': LIMITS.classLevel, 'character.speed': LIMITS.speed,
};
const DATES: readonly string[] = ['created_at', 'updated_at'];
const ID = /^[A-Za-z0-9_-]{22}$/;
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/;

export const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v));
const isKind = (v: unknown): v is FileKind => typeof v === 'string' && Object.hasOwn(MOST_BYTES, v);
const isCount = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

// ---- Space

/** As for uploads: kept free, so that a full disk does not stop a Hide. */
const STAYS_FREE_BYTES = 500_000_000;
/** What may still be written to the disk with this folder. */
export async function freeBytes(dir: string): Promise<number> {
  const { bavail, bsize } = await statfs(dir);
  return Math.max(0, bavail * bsize - STAYS_FREE_BYTES);
}

// ---- Rows

interface Column { name: string; isBlob: boolean }

/** The tables of a campaign that this database has, with their columns. */
function shapeOf(sql: DatabaseSync): Map<Table, Column[]> {
  const shape = new Map<Table, Column[]>();
  for (const table of TABLES) {
    const columns = sql.prepare(`PRAGMA table_info(${table})`).all()
      .map(({ name, type }) => ({ name: String(name), isBlob: type === 'BLOB' }));
    if (columns.length > 0) shape.set(table, columns);
  }
  return shape;
}

export function readTables(sql: DatabaseSync): FileHeader['tables'] {
  const tables: FileHeader['tables'] = {};
  for (const [table, columns] of shapeOf(sql)) {
    const order = table === 'placement' ? 'token_id, map_id' : 'rowid'; // it has no rowid
    tables[table] = {
      columns: columns.map(({ name }) => name),
      rows: sql.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all().map((row) => columns.map(({ name }): Value => {
        const value = row[name] ?? null;
        if (typeof value === 'bigint') throw new Error('A number is too large.');
        return value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value;
      })),
    };
  }
  return tables;
}

function fromBase64(value: Value): Uint8Array | null {
  if (value === null) return null;
  must(typeof value === 'string');
  const bytes = Buffer.from(value, 'base64');
  must(bytes.toString('base64') === value);
  return bytes;
}

/**
 * Puts the rows into an empty database of the header's version. Its own tables and columns are the
 * only ones allowed. What the values mean is for `checkRows`, after the newer versions are added.
 */
export function insertRows(sql: DatabaseSync, { tables }: FileHeader): void {
  const shape = shapeOf(sql);
  must(Object.keys(tables).length === shape.size);
  sql.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys = ON');
  try {
    for (const [table, known] of shape) {
      must(Object.hasOwn(tables, table));
      const { columns, rows } = tables[table] ?? { columns: [], rows: [] };
      must(columns.length === known.length && new Set(columns).size === columns.length);
      const isBlob = columns.map((name) => {
        const column = known.find((c) => c.name === name);
        must(column !== undefined);
        return column.isBlob;
      });
      must(rows.length <= MOST_ROWS[table]);
      const insert = sql.prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
      for (const row of rows) {
        insert.run(...row.map((value, i) => {
          must(typeof value !== 'string' || value.length <= MOST_TEXT);
          const name = columns[i] ?? '';
          if (isBlob[i]) return fromBase64(value);
          must(!DATES.includes(name) || isDate(value));
          const most = NAMES[`${table}.${name}`];
          if (most === undefined || value === null) return value;
          const clean = cleanName(value, most, table === 'token' && name === 'label' ? 0 : 1);
          must(clean !== null);
          return clean;
        }));
      }
    }
    must(Number(sql.prepare("SELECT count(*) AS n FROM token WHERE kind = 'player'").get()?.n) <= LIMITS.players);
    sql.exec('COMMIT');
  } catch (error) {
    if (sql.isTransaction) sql.exec('ROLLBACK');
    throw error;
  }
}

/** The values of one column, or none if the version of the file does not have it. */
function valuesOf({ tables }: FileHeader, table: Table, column: string): Value[] {
  if (!Object.hasOwn(tables, table)) return [];
  const { columns, rows } = tables[table] ?? { columns: [], rows: [] };
  const at = columns.indexOf(column);
  return at < 0 ? [] : rows.map((row) => row[at] ?? null);
}

// ---- The header

type Fields = Record<string, unknown>;
function fieldsOf(v: unknown, names: readonly string[]): Fields {
  must(typeof v === 'object' && v !== null && !Array.isArray(v));
  must(Object.keys(v).length === names.length && names.every((name) => Object.hasOwn(v, name)));
  return Object.fromEntries(Object.entries(v));
}

/** No text of ours has the character 0, and the database would end a text there. */
const isValue = (v: unknown): v is Value =>
  v === null || (typeof v === 'string' && !v.includes('\0')) || (typeof v === 'number' && Number.isFinite(v));

function toTables(v: unknown): FileHeader['tables'] {
  must(typeof v === 'object' && v !== null && !Array.isArray(v));
  const known: readonly string[] = TABLES;
  return Object.fromEntries(Object.entries(v).map(([table, content]: [string, unknown]) => {
    must(known.includes(table));
    const { columns, rows } = fieldsOf(content, ['columns', 'rows']);
    must(Array.isArray(columns) && columns.length <= 100 && Array.isArray(rows));
    const names = columns.map((name: unknown) => {
      must(typeof name === 'string');
      return name;
    });
    return [table, {
      columns: names,
      rows: rows.map((row: unknown) => {
        must(Array.isArray(row) && row.length === names.length && row.every(isValue));
        return row;
      }),
    }];
  }));
}

function toEntry(v: unknown): FileEntry {
  const { kind, id, bytes } = fieldsOf(v, ['kind', 'id', 'bytes']);
  must(isKind(kind) && isId(id) && isCount(bytes, 1, MOST_BYTES[kind]));
  return { kind, id, bytes };
}

/** Each file is named by one row, and each map has its picture. */
function checkNames(header: FileHeader): void {
  const { files } = header;
  must(new Set(files.map(({ id }) => id)).size === files.length);
  const sources = valuesOf(header, 'sound', 'source');
  for (const [kind, [table, column]] of Object.entries(NAMED_BY)) {
    const named = valuesOf(header, table, column)
      .filter((id, i) => id !== null && (table !== 'sound' || sources[i] === 'file'));
    const ids = new Set<Value>(files.filter((file) => file.kind === kind).map(({ id }) => id));
    must(new Set(named).size === named.length);
    must([...ids].every((id) => named.includes(id)));
    if (kind === 'map') must(named.length === ids.size);
  }
}

function toHeader(v: unknown): FileHeader {
  must(typeof v === 'object' && v !== null && 'schema' in v);
  // A newer app may write other fields too, so this comes before them.
  if (isCount(v.schema, MIGRATIONS.length + 1, Number.MAX_SAFE_INTEGER)) throw new FileRefused('newer');
  const { schema, madeAt, tables, files } = fieldsOf(v, ['schema', 'madeAt', 'tables', 'files']);
  must(isCount(schema, 1, MIGRATIONS.length) && isDate(madeAt));
  must(Array.isArray(files) && files.length <= 2 * LIMITS.maps + INFO_LIMITS.handouts + SOUND_LIMITS.sounds);
  const header = { schema, madeAt, tables: toTables(tables), files: files.map(toEntry) };
  checkNames(header);
  return header;
}

export const hashOf = (bytes: Uint8Array): Buffer => createHash('sha256').update(bytes).digest();

/** The bytes before the first file. */
export function writeHeader(header: FileHeader): Buffer {
  const json = Buffer.from(JSON.stringify(header));
  const head = Buffer.alloc(HEAD_BYTES);
  head.write(MAGIC, 'latin1');
  head.writeUInt32BE(FORMAT, 8);
  head.writeUInt32BE(json.length, 12);
  return Buffer.concat([head, json, hashOf(json)]);
}

/** Reads until `buffer` is full. A file that ends before is damaged. */
export async function fill(file: FileHandle, buffer: Buffer, position: number): Promise<void> {
  for (let done = 0; done < buffer.length;) {
    const { bytesRead } = await file.read(buffer, done, buffer.length - done, position + done);
    must(bytesRead > 0);
    done += bytesRead;
  }
}

/** Where a file lies in the container. Its SHA-256 follows it. */
export type PlacedFile = FileEntry & { at: number };
export interface OpenedFile { header: FileHeader; files: PlacedFile[]; headerHash: string }

/**
 * Reads and checks all but the values of the rows and the hashes of the files. Throws FileRefused. A
 * stranger's file is read like this in the child process first.
 */
export async function readHeader(file: FileHandle): Promise<OpenedFile> {
  const { size } = await file.stat();
  const head = Buffer.alloc(HEAD_BYTES);
  await fill(file, head.subarray(0, Math.min(size, HEAD_BYTES)), 0);
  if (head.toString('latin1', 0, MAGIC.length) !== MAGIC) throw new FileRefused('not-ours');
  const format = head.readUInt32BE(8);
  if (format > FORMAT) throw new FileRefused('newer');
  must(format === FORMAT);
  const length = head.readUInt32BE(12);
  let at = HEAD_BYTES + length + HASH_BYTES;
  must(length <= MAX_HEADER_BYTES && at <= size);
  const content = Buffer.alloc(length + HASH_BYTES);
  await fill(file, content, HEAD_BYTES);
  const json = content.subarray(0, length);
  const hash = content.subarray(length);
  must(hashOf(json).equals(hash));
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    throw damaged();
  }
  const header = toHeader(value);
  const files = header.files.map((entry) => {
    const placed = { ...entry, at };
    at += entry.bytes + HASH_BYTES;
    return placed;
  });
  must(at === size);
  return { header, files, headerHash: hash.toString('hex') };
}

/** Reads one file out of the container in pieces, and checks its hash at the end. The piece is reused. */
export async function readPieces(
  file: FileHandle, { at, bytes }: PlacedFile, signal: AbortSignal, use: (piece: Buffer) => Promise<unknown> | void,
): Promise<void> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(bytes, PIECE_BYTES));
  for (let done = 0; done < bytes; done += buffer.length) {
    signal.throwIfAborted();
    const piece = buffer.subarray(0, Math.min(buffer.length, bytes - done));
    await fill(file, piece, at + done);
    hash.update(piece);
    await use(piece);
  }
  const expected = Buffer.alloc(HASH_BYTES);
  await fill(file, expected, at + bytes);
  must(hash.digest().equals(expected));
}
