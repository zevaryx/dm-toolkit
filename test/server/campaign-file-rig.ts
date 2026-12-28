/** A campaign with one of everything and real pictures and sounds, and campaign files taken apart. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { createCampaignExport } from '../../src/server/campaign-export.ts';
import { makeFight } from '../../src/server/campaign-fight.ts';
import type { FileHeader } from '../../src/server/campaign-file.ts';
import { addHandout } from '../../src/server/campaign-handouts.ts';
import { createCampaignImports } from '../../src/server/campaign-import.ts';
import type { CampaignImports, CampaignImportsOptions } from '../../src/server/campaign-import.ts';
import { addMap, createCampaign } from '../../src/server/campaign-maps.ts';
import { saveNote } from '../../src/server/campaign-notes.ts';
import { newId, readState } from '../../src/server/campaign.ts';
import { openDb } from '../../src/server/db.ts';
import type { Db, RestoreStep } from '../../src/server/db.ts';
import { createImages } from '../../src/server/images.ts';
import type { Images, PictureUse } from '../../src/server/images.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import type { SoundFiles } from '../../src/server/sound-files.ts';
import { addSound } from '../../src/server/sound-library.ts';
import type { Grid } from '../../src/shared/protocol.ts';
import { atEnd, tempDir } from './helpers.ts';
import { paint } from './pictures-helpers.ts';
import { wav } from './sound-samples.ts';

export const NEVER = new AbortController().signal;
export const GRID: Grid = { x0: 0, y0: 0, cellW: 20, cellH: 20, cols: 10, rows: 6 };

export interface House {
  dataDir: string; db: Db; images: Images; soundFiles: SoundFiles; lines: string[];
  imports: CampaignImports;
  /** The campaign as a file. */
  export(): Promise<Buffer>;
  /** Puts a file where an upload would be, and has it checked. */
  take(file: Buffer): ReturnType<CampaignImports['take']>;
}

/** Opens the data folder in the way of the app. `fill` is for a new one. */
export async function openHouse(
  t: TestContext, dataDir: string, fill: (house: House) => Promise<void> = firstMap,
  extra: Partial<CampaignImportsOptions> & { onRestoreStep?(step: RestoreStep): void } = {},
): Promise<House> {
  const lines: string[] = [];
  const log = (line: string): void => void lines.push(line);
  const { db, isNew } = await openDb({ dataDir, log, onRestoreStep: extra.onRestoreStep });
  const images = createImages(dataDir);
  const soundFiles = createSoundFiles(dataDir, join(dataDir, '..', 'assets'));
  await soundFiles.look();
  const house: House = {
    dataDir, db, images, soundFiles, lines,
    imports: createCampaignImports({ dataDir, db, images, soundFiles, log, ...extra }),
    async export() {
      const { bytes, body } = await createCampaignExport({ dataDir, db, soundFiles }).open();
      const parts: Buffer[] = [];
      for await (const part of body) parts.push(part);
      const file = Buffer.concat(parts);
      assert.equal(file.length, bytes);
      return file;
    },
    async take(file) {
      const path = join(dataDir, 'tmp', `${newId()}.upload`);
      await writeFile(path, file);
      return house.imports.take(path, NEVER);
    },
  };
  atEnd(t, async () => {
    await images.close();
    if (db.sql.isOpen) db.close();
  });
  if (isNew) await fill(house);
  return house;
}

/** The same picture for the same number. */
export const picture = (seed: number, w = 200, h = 120): Promise<Buffer> =>
  paint(w, h, (x, y) => [(x * 7 + seed) % 256, (y * 5) % 256, (x + y + seed * 40) % 256]).png().toBuffer();

async function prepared(house: House, seed: number, use: PictureUse): ReturnType<Images['prepare']> {
  const path = join(house.dataDir, 'tmp', `${newId()}.png`);
  await writeFile(path, await picture(seed));
  return house.images.prepare(path, undefined, use);
}
async function sound(house: House, level: number): Promise<{ kind: 'file' } & Awaited<ReturnType<SoundFiles['keep']>>> {
  const path = join(house.dataDir, 'tmp', `${newId()}.wav`);
  await writeFile(path, wav(200, level));
  return { kind: 'file', ...(await house.soundFiles.keep(path, NEVER)) };
}

/** What a first start makes: one map, and here a player on it. */
export async function firstMap(house: House): Promise<void> {
  const own = await prepared(house, 9, 'map');
  const cut = { ...(await house.images.cut(own, GRID)), grid: GRID, drawLines: false };
  house.db.change((sql) => createCampaign(sql, {
    mapName: 'Own map', picture: own, cut, token: { at: { col: 1, row: 1 }, art: 'rogue' },
  }));
}

export const RAIN = 60;
/** Two maps with a fight, notes and handouts, a character with a portrait, a stat block, and scenes with sounds. */
export async function busyCampaign(house: House): Promise<void> {
  const { db, images } = house;
  const inn = await prepared(house, 1, 'map');
  const cave = await prepared(house, 2, 'map');
  const innCut = { ...(await images.cut(inn, GRID)), grid: GRID, drawLines: true };
  const letter = await prepared(house, 3, 'handout');
  const portrait = await prepared(house, 4, 'portrait');
  const rain = await sound(house, RAIN);
  const unused = await sound(house, 70);
  db.change((sql) => {
    createCampaign(sql, { mapName: 'The inn', picture: inn, cut: innCut, token: { at: { col: 3, row: 2 }, art: 'fighter' } });
    addMap(sql, 'Cave', cave, null);
    const { campaign: { id, tableMapId: mapId }, players } = readState(sql, []);
    const playerId = players[0]?.id ?? '';
    const monster = sql.prepare(`INSERT INTO token (id, campaign_id, kind, name, label, art, size, shown, hp_max, hp_now, modifier,
      rules_edition, rules_id, conditions) VALUES (?, ?, 'monster', ?, 'Goblin', 'goblin', 'small', 0, 7, 5, 2, '2024', 'm-goblin-warrior', '["prone"]')`);
    for (const [n, name] of ['Goblin 1', 'Goblin 2'].entries()) {
      const monsterId = newId();
      monster.run(monsterId, id, name);
      sql.prepare('INSERT INTO placement (token_id, map_id, col, row) VALUES (?, ?, ?, 5)').run(monsterId, mapId, n);
      if (n === 0) saveNote(sql, { kind: 'token', id: monsterId }, 'Knows\nthe way.', null);
    }
    saveNote(sql, { kind: 'map', id: mapId }, 'A trap at the door', null);
    makeFight(sql, {
      name: 'fight.make', mapId, groups: [{ tokenIds: [playerId], score: 12, modifier: 3 }], lines: [{ text: 'Lair', score: 20 }],
    }, () => 10);
    const pictureId = addHandout(sql, { name: 'Letter', picture: letter });
    addHandout(sql, { name: 'Riddle', body: 'What walks on\nfour legs?' });
    sql.prepare('UPDATE token SET portrait_id = ? WHERE id = ?').run(portrait.pictureId, playerId);
    sql.prepare(`INSERT INTO character (token_id, updated_at, full_name, class_level, speed, ac, passive, str)
      VALUES (?, '2026-12-28T10:00:00.000Z', 'Kira of the Hill', 'Fighter 5', '30 ft.', 18, 13, 16)`).run(playerId);
    const rainId = addSound(sql, { name: 'Rain', group: 'ambience', tags: ['calm'], source: rain });
    const videoId = addSound(sql, { name: 'Tavern', group: 'music', tags: [], source: { kind: 'youtube', videoId: 'abcdefghijk', onTable: false } });
    addSound(sql, { name: 'Not in a scene', group: 'music', tags: [], source: unused });
    const scene = sql.prepare(`INSERT INTO scene (id, campaign_id, name, place, map_id, handout_id, music_id, ambience, music_volume, ambience_volume)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    scene.run(newId(), id, 'Ambush', 1, mapId, pictureId, videoId, JSON.stringify([rainId]), 50, 40);
    scene.run(newId(), id, 'Arrival', 0, mapId, null, null, '[]', null, null);
  });
}

export async function house(t: TestContext, fill?: typeof firstMap, extra?: Parameters<typeof openHouse>[3]): Promise<House> {
  return openHouse(t, join(await tempDir(t), 'data'), fill, extra);
}

// ---- Files taken apart, without the code under test

export interface Parts { header: FileHeader; files: Buffer[] }

export function unpackFile(file: Buffer): Parts {
  const length = file.readUInt32BE(12);
  const header = JSON.parse(file.toString('utf8', 16, 16 + length)) as FileHeader;
  let at = 16 + length + 32;
  const files = header.files.map(({ bytes }) => {
    const content = Buffer.from(file.subarray(at, at + bytes));
    at += bytes + 32;
    return content;
  });
  assert.equal(at, file.length);
  return { header, files };
}
const sha = (bytes: Buffer): Buffer => createHash('sha256').update(bytes).digest();
export function packHeader(json: Buffer, format = 1): Buffer {
  const head = Buffer.alloc(16);
  head.write('DMTKCAMP');
  head.writeUInt32BE(format, 8);
  head.writeUInt32BE(json.length, 12);
  return Buffer.concat([head, json, sha(json)]);
}
/** Every hash is right, whatever the content. */
export const packFile = ({ header, files }: { header: unknown; files: Buffer[] }): Buffer =>
  Buffer.concat([packHeader(Buffer.from(JSON.stringify(header))), ...files.flatMap((file) => [file, sha(file)])]);

type Table = Record<string, unknown>[];
/** The rows of the campaign by table, as objects. Those of the library only by name. */
export function contentOf(sql: DatabaseSync): Record<string, Table> {
  const tables = sql.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sound%' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [String(name), sql.prepare(`SELECT * FROM ${name}`).all()]));
}

/** Every file below the data folder that is not the database or a backup. */
export async function dataFiles(dataDir: string): Promise<string[]> {
  const names = await readdir(dataDir, { recursive: true, withFileTypes: true });
  return names.filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(dataDir.length + 1))
    .filter((name) => !name.startsWith('backups') && !name.startsWith('campaign.db')).sort();
}

export async function readAll(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}
