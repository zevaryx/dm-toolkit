/** Writes the campaign into a file while it is sent. */
import { createHash } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { LIMITS, SOUND_LIMITS } from '../shared/protocol.ts';
import type { CampaignFileInfo } from '../shared/protocol.ts';
import {
  fill, freeBytes, HASH_BYTES, HEAD_BYTES, isId, MAX_HEADER_BYTES, PIECE_BYTES, readTables, writeHeader,
} from './campaign-file.ts';
import type { FileEntry } from './campaign-file.ts';
import { deleteMap } from './campaign-maps.ts';
import { newId, readMaps, readPlayers, Refused } from './campaign.ts';
import { SaveFailed } from './db.ts';
import type { Db } from './db.ts';
import { codeOf } from './files.ts';
import { versionOf } from './schema.ts';
import type { SoundFiles } from './sound-files.ts';
import { readSounds } from './sound-library.ts';
import type { SoundRow, SoundSource } from './sound-library.ts';

/** No import would take the file. A campaign from before the limit may have more. */
export class TooManyPlayers extends Refused {
  constructor() {
    super('limit');
  }
}

export interface CampaignExport {
  /** Throws Refused('file-missing') if no map has its picture any more. */
  info(): Promise<Omit<CampaignFileInfo, 'needsPassword'>>;
  /**
   * The campaign as it is now. `body` has exactly `bytes` bytes, or fails. Throws Refused or
   * SaveFailed. 'limit': it is larger than a file can be, or TooManyPlayers.
   */
  open(): Promise<{ bytes: number; body: Readable }>;
}

export interface CampaignExportOptions {
  dataDir: string; db: Db; soundFiles: Pick<SoundFiles, 'open'>;
  /** For tests. */
  maxBytes?: number;
}

type Source = FileEntry & { open(): Promise<FileHandle | null> };
interface Plan {
  files: Source[]; sounds: number; players: number;
  /** Maps without a picture. */
  mapsLeftOut: string[];
  /** Where the table view goes if its map is one of them. */
  tableMapId: string;
  missingPictures: number;
}

/** Null if there is no such file with something in it. */
async function openFile(path: string): Promise<FileHandle | null> {
  let file: FileHandle;
  try {
    file = await open(path, 'r');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
  const info = await file.stat();
  if (info.isFile() && info.size > 0) return file;
  await file.close();
  return null;
}

/** The sounds that scenes name and the library has. */
function soundsInScenes(sql: DatabaseSync): SoundRow[] {
  const used = new Set(sql.prepare(`SELECT music_id AS id FROM scene UNION
    SELECT value FROM scene, json_each(scene.ambience)`).all().map(({ id }) => id));
  return readSounds(sql).filter(({ id }) => used.has(id));
}

export function createCampaignExport(o: CampaignExportOptions): CampaignExport {
  const maxBytes = o.maxBytes ?? LIMITS.campaignFileBytes;

  async function find(
    kind: FileEntry['kind'], id: string, max: number, openIt: () => Promise<FileHandle | null>,
  ): Promise<Source | null> {
    if (!isId(id)) return null;
    const file = await openIt();
    if (!file) return null;
    try {
      const bytes = (await file.stat()).size;
      return bytes <= max ? { kind, id, bytes, open: openIt } : null;
    } finally {
      await file.close();
    }
  }
  async function findPicture(kind: FileEntry['kind'], id: string, names: readonly string[]): Promise<Source | null> {
    for (const name of names) {
      const path = join(o.dataDir, 'pictures', id, name);
      const found = await find(kind, id, LIMITS.uploadBytes, () => openFile(path));
      if (found) return found;
    }
    return null;
  }
  const findSound = (source: SoundSource & { kind: 'file' }): Promise<Source | null> =>
    find('sound', source.fileId, SOUND_LIMITS.bytes, async () => (await o.soundFiles.open(source))?.file ?? null);

  /** Which files belong to the campaign in this database, and which of them are there. */
  async function plan(sql: DatabaseSync): Promise<Plan> {
    // All rows first: the live database may be another one after an `await`.
    const maps = readMaps(sql);
    const { table_map_id: atTable } = sql.prepare('SELECT table_map_id FROM campaign').get() ?? {};
    const handouts = sql.prepare('SELECT picture_id AS id FROM handout WHERE picture_id IS NOT NULL ORDER BY rowid').all();
    const players = readPlayers(sql);
    const portraits = new Set(players.flatMap(({ portraitId }) => portraitId ?? []));
    const sounds = soundsInScenes(sql);

    const files: Source[] = [];
    const add = (source: Source | null): boolean => {
      if (source) files.push(source);
      return source !== null;
    };
    const kept: typeof maps = [];
    const mapsLeftOut: string[] = [];
    for (const map of maps) {
      if (add(await findPicture('map', map.picture.pictureId, ['original', 'picture.jpg']))) kept.push(map);
      else mapsLeftOut.push(map.id);
    }
    const withGrid = kept.filter(({ play }) => play !== null);
    const atTableNext = withGrid.find(({ id }) => id === atTable) ?? withGrid[0];
    if (!atTableNext) throw new Refused('file-missing');
    let missingPictures = 0;
    // picture.jpg of a handout has nothing of the photo but the picture.
    for (const { id } of handouts) if (!add(await findPicture('handout', String(id), ['picture.jpg']))) missingPictures += 1;
    for (const id of portraits) if (!add(await findPicture('portrait', id, ['picture.jpg']))) missingPictures += 1;
    for (const { source } of sounds) if (source.kind === 'file') add(await findSound(source));
    return { files, sounds: sounds.length, players: players.length, mapsLeftOut, tableMapId: atTableNext.id, missingPictures };
  }
  const sizeOf = (headerBytes: number, files: readonly FileEntry[]): number =>
    files.reduce((sum, { bytes }) => sum + bytes + HASH_BYTES, headerBytes);

  async function* write(header: Buffer, files: readonly Source[]): AsyncGenerator<Buffer> {
    yield header;
    for (const { bytes, open: openIt } of files) {
      const file = await openIt();
      if (!file) throw new Error('A file of the campaign is gone.');
      try {
        if ((await file.stat()).size !== bytes) throw new Error('A file of the campaign has changed.');
        const hash = createHash('sha256');
        for (let at = 0; at < bytes; at += PIECE_BYTES) {
          const piece = Buffer.allocUnsafe(Math.min(PIECE_BYTES, bytes - at)); // a new one, as the last may still wait
          await fill(file, piece, at);
          hash.update(piece);
          yield piece;
        }
        yield hash.digest();
      } finally {
        await file.close();
      }
    }
  }

  /** The campaign without what does not go along, in a private file that is removed again. */
  async function readCopy(): Promise<{ header: Buffer; files: Source[] }> {
    if (readPlayers(o.db.sql).length > LIMITS.players) throw new TooManyPlayers();
    const path = join(o.dataDir, 'tmp', `${newId()}.export`);
    try {
      await (await open(path, 'wx', 0o600)).close(); // SQLite writes into an empty file
      o.db.sql.prepare('VACUUM INTO ?').run(path);
      const madeAt = new Date().toISOString();
      const sql = new DatabaseSync(path);
      try {
        sql.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; PRAGMA foreign_keys = ON');
        const { files, mapsLeftOut, tableMapId } = await plan(sql);
        const used = new Set(soundsInScenes(sql).map(({ id }) => id));
        sql.exec('BEGIN');
        sql.prepare('UPDATE campaign SET table_map_id = ?').run(tableMapId);
        for (const id of mapsLeftOut) deleteMap(sql, id);
        for (const { id } of readSounds(sql)) if (!used.has(id)) sql.prepare('DELETE FROM sound WHERE id = ?').run(id);
        sql.exec('COMMIT');
        const header = writeHeader({
          schema: versionOf(sql), madeAt, tables: readTables(sql),
          files: files.map(({ kind, id, bytes }) => ({ kind, id, bytes })),
        });
        return { header, files };
      } finally {
        sql.close();
      }
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new SaveFailed('The campaign could not be read for a file.', { cause: error });
    } finally {
      await rm(path, { force: true });
    }
  }

  return {
    async info() {
      const { page_count: pages } = o.db.sql.prepare('PRAGMA page_count').get() ?? {};
      const { page_size: size } = o.db.sql.prepare('PRAGMA page_size').get() ?? {};
      const { files, sounds, players, mapsLeftOut, missingPictures } = await plan(o.db.sql);
      return {
        bytes: sizeOf(Number(pages) * Number(size), files), sounds, players, missingPictures, mapsLeftOut: mapsLeftOut.length,
        freeBytes: await freeBytes(o.dataDir),
      };
    },
    async open() {
      const { header, files } = await readCopy();
      const bytes = sizeOf(header.length, files);
      if (bytes > maxBytes || header.length > HEAD_BYTES + MAX_HEADER_BYTES + HASH_BYTES) throw new Refused('limit');
      return { bytes, body: Readable.from(write(header, files), { objectMode: false, highWaterMark: PIECE_BYTES }) };
    },
  };
}
