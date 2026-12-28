/** A session on a real database in a temporary folder, with one DM and one table. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createCampaign } from '../../src/server/campaign-maps.ts';
import { openDb } from '../../src/server/db.ts';
import type { Db } from '../../src/server/db.ts';
import type { Actor, Session, SessionOptions, Urgency } from '../../src/server/session.ts';
import { createSession } from '../../src/server/session.ts';
import { createSetup } from '../../src/server/setup.ts';
import type { Setup } from '../../src/server/setup.ts';
import type { VideoCheck } from '../../src/server/sound-desk.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import { createTiles } from '../../src/server/tiles.ts';
import type {
  Command, DmToken, DmView, ErrorCode, Grid, Result, Square, TableStatus, TableView, TokenSize,
} from '../../src/shared/protocol.ts';
import { emptySet, encodeSet, putSquare } from '../../src/shared/squares.ts';
import { fakeImages } from './fake-images.ts';
import type { FakeImages } from './fake-images.ts';
import { TABLE_HASH, tempDir, testPhones, testPrep } from './helpers.ts';

export const DM: Actor = { kind: 'screen', role: 'dm', connId: 'd1', clientId: 'laptop' };
export const DM2: Actor = { kind: 'screen', role: 'dm', connId: 'd2', clientId: 'phone' };
export const TABLE: Actor = { kind: 'screen', role: 'table', connId: 't1', clientId: 'pi' };
/** A phone that has scanned the code: see `admit` of the rig. */
export const phoneActor = (id: string, connId = `p-${id}`): Actor => ({ kind: 'screen', role: 'player', connId, clientId: id });
export const FULL_HD: TableStatus = {
  screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: null,
};
export const SAMPLE_GRID: Grid = { x0: 0, y0: 0, cellW: 50, cellH: 50, cols: 40, rows: 22 };

export async function ok(result: Promise<Result>): Promise<string> {
  const value = await result;
  assert.ok(value.ok, JSON.stringify(value));
  return value.id ?? '';
}
export async function fails(result: Promise<Result>, error: ErrorCode): Promise<void> {
  assert.deepEqual(await result, { ok: false, error });
}

/** A square set as text, from corners of boxes. */
export function box(grid: Grid, from: Square, to: Square): string {
  const set = emptySet(grid.cols, grid.rows);
  for (let row = from.row; row <= to.row; row += 1) {
    for (let col = from.col; col <= to.col; col += 1) putSquare(set, grid.cols, { col, row }, true);
  }
  return encodeSet(set);
}

export interface CampaignRig {
  session: Session; setup: Setup; db: Db; images: FakeImages; dataDir: string; lines: string[];
  heard: Urgency[]; lost: Error[];
  /** What the dice show, one after the other. Then 10. */
  dice: number[];
  /** What the check of a YouTube link says. */
  video: { verdict: VideoCheck | Promise<VideoCheck> };
  dm(cmd: Command): Promise<Result>; dm2(cmd: Command): Promise<Result>;
  table(cmd: Command): Promise<Result>;
  view(actor?: Actor): DmView; tableView(): TableView;
  mapId(): string; gridId(): string;
  areas(action: 'reveal' | 'hide', from: Square, to: Square): Promise<Result>;
  /** Adds a token and returns it. */
  add(o?: { kind?: 'player' | 'monster'; name?: string; label?: string; size?: TokenSize; near?: Square; hp?: number }): Promise<DmToken>;
  token(id: string): DmToken;
  /** Runs `work` and expects that the table hears nothing. */
  quiet(work: () => Promise<unknown>): Promise<void>;
}

/** Makes the campaign of a first start in this folder. */
export async function firstCampaign(dataDir: string, token: Square | null = null): Promise<Db> {
  const { db, isNew } = await openDb({ dataDir, log: () => undefined });
  if (!isNew) return db;
  const images = fakeImages(dataDir);
  const picture = await images.prepare('sample.png');
  const cut = { ...(await images.cut(picture, SAMPLE_GRID)), grid: SAMPLE_GRID, drawLines: false };
  db.change((sql) => createCampaign(sql, {
    mapName: 'Sample map', picture, cut, token: token && { at: token, art: 'fighter' },
  }));
  return db;
}

export async function campaignRig(
  t: TestContext, dir?: string, phones: Partial<SessionOptions['phones']> = {},
  prep: Parameters<typeof testPrep>[0] = {},
): Promise<CampaignRig> {
  const dataDir = dir ?? join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir);
  const images = fakeImages(dataDir);
  const lines: string[] = [];
  const heard: Urgency[] = [];
  const lost: Error[] = [];
  const setup = createSetup({
    state: { fit: null, lastTest: null, textBothSides: true },
    saveSoon: () => undefined,
    saveNow: (_change, commit) => Promise.resolve(commit()),
  });
  const soundFiles = createSoundFiles(dataDir, join(dataDir, '..', 'assets'));
  await soundFiles.look();
  const video: CampaignRig['video'] = { verdict: 'ok' };
  const dice: number[] = [];
  const session = createSession({
    roll: () => dice.shift() ?? 10,
    db, images, setup, soundFiles, checkVideo: async () => video.verdict, now: () => Math.round(performance.now()), tiles: createTiles(images), joinCode: '918273',
    phones: { ...testPhones(), ...phones }, ...testPrep(prep),
    tableUrl: () => 'http://192.168.1.20:3000/table',
    starterFile: (id) => `${id}.png`, log: (line) => lines.push(line),
    onStorageLost: (error) => lost.push(error),
  });
  session.onChange((urgency) => heard.push(urgency));
  session.dmJoined(DM.connId, DM.clientId);
  session.tableJoined(TABLE.connId, TABLE.clientId, '192.168.1.30', TABLE_HASH);
  await session.handle(TABLE, { name: 'table.status', status: FULL_HD });
  t.after(async () => {
    await session.close();
    db.close();
  });
  const r: CampaignRig = {
    session, setup, db, images, dataDir, lines, heard, lost, video, dice,
    dm: (cmd) => session.handle(DM, cmd),
    dm2: (cmd) => session.handle(DM2, cmd),
    table: (cmd) => session.handle(TABLE, cmd),
    view(actor = DM) {
      const view = session.viewFor(actor);
      assert.ok(view.role === 'dm');
      return view;
    },
    tableView() {
      const view = session.viewFor(TABLE);
      assert.ok(view.role === 'table');
      return view;
    },
    mapId: () => r.view().open.id,
    gridId: () => r.view().open.play?.gridId ?? '',
    areas(action, from, to) {
      const { play } = r.view().open;
      assert.ok(play);
      return r.dm({ name: 'areas.set', gridId: play.gridId, action, squares: box(play.grid, from, to) });
    },
    async add(o = {}) {
      const id = await ok(r.dm({
        name: 'token.add', mapId: r.mapId(), kind: o.kind ?? 'player', art: 'goblin',
        text: o.name ?? 'Kira', label: o.label ?? '', size: o.size ?? 'medium', count: 1,
        near: o.near ?? { col: 5, row: 5 }, hp: o.hp ?? null, rules: null, player: null,
      }));
      return r.token(id);
    },
    token(id) {
      const token = r.view().open.tokens.find((x) => x.id === id);
      assert.ok(token, 'the token is on the open map');
      return token;
    },
    async quiet(work) {
      const before = JSON.stringify(r.tableView());
      await work();
      assert.equal(JSON.stringify(r.tableView()), before, 'the table hears nothing');
    },
  };
  return r;
}
