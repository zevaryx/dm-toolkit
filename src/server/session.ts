/** Role check, dispatch, per-connection state and views. The database is the state. */
import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isGoodGrid } from '../shared/grid.ts';
import { COMMAND_ROLES, INFO_LIMITS, LIMITS } from '../shared/protocol.ts';
import type {
  Command, DmHandouts, DmView, ErrorCode, Grid, CommandOf, NotePlace, Result, Role, SoundCommand, View,
} from '../shared/protocol.ts';
import { decodeSet } from '../shared/squares.ts';
import { STARTER_MAPS } from '../shared/starters.ts';
import { createAreaHistory } from './area-history.ts';
import { addToFight, changeFight, endFight, keepTableTurn, makeFight } from './campaign-fight.ts';
import type { HandoutRow, NewHandout } from './campaign-handouts.ts';
import { changeTokens, createHpHistory, putBack } from './campaign-hp.ts';
import type { CampaignImports } from './campaign-import.ts';
import * as maps from './campaign-maps.ts';
import { readNote, saveNote } from './campaign-notes.ts';
import type { NoteText, SavedNote } from './campaign-notes.ts';
import * as tokens from './campaign-tokens.ts';
import { applyMove, fitsOnMap, newId, readPlayers, readState, readTokens, Refused, tableMapOf } from './campaign.ts';
import type { Actor, AddPart, CampaignState, CampaignStore, MapRow, PlayerRow } from './campaign.ts';
import type { NewPortraits } from './character-http.ts';
import { createCharacterDesk, readCharacters } from './characters.ts';
import { SaveFailed, StorageLost } from './db.ts';
import type { Db } from './db.ts';
import * as fights from './fight.ts';
import { createHandoutDesk, isHandoutCommand } from './handout-desk.ts';
import type { HandoutCommand } from './handout-desk.ts';
import { ImageFailure } from './images.ts';
import type { Images, PreparedPicture } from './images.ts';
import { createPhoneDesk, isPhoneCommand } from './phone-desk.ts';
import type { PhoneCommand, PhoneDesk, PhoneDeskOptions } from './phone-desk.ts';
import type { Portraits } from './portraits.ts';
import { createPresence } from './presence.ts';
import { rulesPart, setRules } from './rules.ts';
import type { Rules } from './rules.ts';
import { createSceneDesk } from './scene-desk.ts';
import * as scenes from './scenes.ts';
import { isSetupCommand } from './setup.ts';
import type { Setup, SetupCommand, Urgency } from './setup.ts';
import { createSoundDesk } from './sound-desk.ts';
import type { SoundDesk, VideoCheck } from './sound-desk.ts';
import type { SoundFiles } from './sound-files.ts';
import type { NewSound } from './sound-library.ts';
import { messageOf } from './store.ts';
import { createTableFeed } from './table-feed.ts';
import type { Tiles } from './tiles.ts';
import { coverOf, dmView } from './views.ts';

export type { Actor } from './campaign.ts';
export type { Urgency } from './setup.ts';

/** The view lists the newest ones only. */
const BACKUPS_LISTED = 50;
/** For this long after Next or Previous on one device, a press on another was meant for the turn before. */
const TURN_GAP_MS = 1000;

export interface Session {
  handle(actor: Actor, cmd: Command): Promise<Result>;
  dmJoined(connId: string, clientId: string): void;
  dmLeft(connId: string): void;
  /** `tableHash`: of the table's cookie. Returns the number of the screen. */
  tableJoined(connId: string, clientId: string, address: string, tableHash: string | null): number;
  tableLeft(connId: string): void;
  /** `own`: the DM's own computer. */
  playerJoined(connId: string, phoneId: string, address: string, own: boolean): void;
  playerLeft(connId: string, phoneId: string): void;
  /** For a player, `clientId` is the phone's id, never what the page sent. Its `rev` is 0: the connection counts. */
  viewFor(actor: Actor): View;
  onChange(listener: (urgency: Urgency) => void): void;
  /** Adds an uploaded picture. Throws SaveFailed or Refused. */
  addMap(picture: PreparedPicture, name: string): { mapId: string };
  /** False at the limit. */
  canAddMap(): boolean;
  /** Adds an uploaded sound and returns its id. Throws SaveFailed or Refused. */
  addSound(sound: NewSound): string;
  /** To read from. Changes go through `handle`. */
  readonly sounds: Pick<SoundDesk, 'library' | 'byAddress' | 'byId'>;
  /** Null: there is no such token or map. This and the next ones throw Refused('busy') during a restore. */
  note(at: NotePlace): NoteText | null;
  /** Throws SaveFailed, and Refused if there is no such token or map. */
  saveNote(at: NotePlace, text: string, base: string | null): SavedNote;
  /** Newest first. `list` changes with them. */
  handouts(): { list: string; rows: HandoutRow[] };
  /** Returns the id. Throws SaveFailed or Refused. */
  addHandout(handout: NewHandout): string;
  /** False at the limit. */
  canAddHandout(): boolean;
  /** Null for unknown and dead addresses alike. */
  handoutPicture(address: string): Buffer | null;
  /** True for pictures of maps, handouts and players in the live database. */
  isLivePicture(pictureId: string): boolean;
  /** Why no campaign file may be taken in now, or null. Ask before the upload begins, since that is a job too. */
  whyNoImport(): ErrorCode | null;
  /** Call before an upload; the result ends it. Null while a backup is being restored. */
  beginUpload(): (() => void) | null;
  readonly phones: Pick<PhoneDesk, 'admit' | 'check' | 'isKnown' | 'isApproved' | 'hasAsked'>;
  /** The table that may move tokens. */
  readonly tablePass: Pick<PhoneDesk['pass'], 'mayMove' | 'isAllowed'>;
  /** Clears timers, and waits for work that has started. */
  close(): Promise<void>;
}

export interface SessionOptions {
  db: Db;
  images: Pick<Images, 'prepare' | 'cut' | 'remove' | 'read'>;
  tiles: Tiles;
  /** `look` has been called. */
  soundFiles: SoundFiles;
  rules: Rules;
  /** `sync` has been called. */
  portraits: Portraits;
  newPortraits: NewPortraits;
  imports: Pick<CampaignImports, 'has' | 'forget' | 'replace'>;
  checkVideo(videoId: string): Promise<VideoCheck>;
  /** The clock that clients are told, in ms. */
  now(): number;
  setup: Setup;
  phones: Pick<PhoneDeskOptions, 'saved' | 'key' | 'store' | 'addresses' | 'port'>;
  joinCode: string;
  /** A function, because the port is known only once the server listens. */
  tableUrl(): string;
  /** The picture of a starter map. */
  starterFile(starterId: string): string;
  /** 1 to 20. Tests give their own. */
  roll?(): number;
  log(line: string): void;
  /** No database is open any more. The app must stop. */
  onStorageLost(error: Error): void;
}

type DmCommand = Exclude<Command, SetupCommand | SoundCommand | HandoutCommand | PhoneCommand>;
type Named<K extends DmCommand['name']> = Extract<DmCommand, { name: K }>;

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });
const isSoundCommand = (cmd: Command): cmd is SoundCommand => cmd.name.startsWith('sound.');

export function createSession(o: SessionOptions): Session {
  const { db, images, setup, rules, portraits, imports, roll = () => randomInt(1, 21) } = o;
  const listeners: ((urgency: Urgency) => void)[] = [];
  const feed = createTableFeed(o.tiles);
  const history = createAreaHistory();
  const hpHistory = createHpHistory();
  /** Connected tables. What is visible counts as seen only while there is one. */
  const tables = new Set<string>();
  /** Phone ids by connection. */
  const players = new Map<string, string>();
  /** Somebody could see the map at the last change of the campaign. */
  let wasSeen = false;
  const presence = createPresence(() => changed('soon'));
  const running = new Set<Promise<unknown>>();
  let backups = db.backups();
  let rev = 0;
  /** Uploads, image jobs and backups. A restore waits for none of them: it is refused. */
  let jobs = 0;
  let restoring = false;
  let campaignKey = newId();
  /** Set while a campaign file takes the place of the campaign. */
  let importing: DmView['importing'] = null;
  /** The last step by Next or Previous. */
  let lastStep: { clientId: string; at: number } | null = null;
  let state: CampaignState = db.change((sql) => readState(sql, []));
  const readExtras = (sql: DatabaseSync) => ({ characters: readCharacters(sql), scenes: scenes.readScenes(sql) });
  /** For the DM only, so they are not in the state. Read with it. */
  let extras = db.change(readExtras);
  const desk = createSoundDesk({
    db, files: o.soundFiles, now: o.now, checkVideo: o.checkVideo,
    isBusy: () => restoring || setup.tableActivity().kind === 'test', videoArea: setup.videoArea,
  });

  /**
   * Every change goes through here. The new state is read in the same transaction, so a change is
   * either saved and known, or neither. The turn that players see is kept there too.
   */
  const store: CampaignStore & { wrote: boolean } = {
    wrote: false,
    change(work, { covered } = { covered: false }) {
      const written = db.change((sql) => {
        const count = (): unknown => sql.prepare('SELECT total_changes() AS n').get()?.n;
        const before = count();
        const result = work(sql);
        const next = keepTableTurn(sql, readState(sql, presence.openMaps()), isSeen(covered));
        return { result, wrote: count() !== before, state: next, extras: readExtras(sql) };
      });
      state = written.state;
      extras = written.extras;
      wasSeen = isSeen(covered);
      store.wrote = written.wrote;
      return written.result;
    },
  };

  const handouts = createHandoutDesk({
    db: store, images, withJob, changed: () => changed(), isBusy: () => setup.isOpen, log: o.log,
    code: () => phones.code(),
  });
  const phones = createPhoneDesk({
    ...o.phones, now: o.now, withJob,
    characters: () => state.players.map(({ id, name, art, shown, known, portraitId }) =>
      ({ id, name, art: artOf({ art, portraitId }), shown, known })),
    codeChanged: handouts.refreshCode, log: o.log,
  });

  const characterDesk = createCharacterDesk({
    store, portraits, newPortraits: o.newPortraits, state: () => state, openMap: (actor) => openMap(actor),
    forgetHpChange: (tokenId) => hpHistory.drop([tokenId]), withJob, changed: () => changed(),
  });
  const sceneDesk = createSceneDesk({
    store, handouts, sound: desk, presence, state: () => state, scenes: () => extras.scenes,
    isBusy: () => restoring || setup.isOpen, changed: () => changed(),
  });

  /** What players get. The DM's view names the picture itself. */
  function artOf({ art, portraitId }: Pick<PlayerRow, 'art' | 'portraitId'>): string {
    return (portraitId !== null && portraits.artFor(portraitId)) || art;
  }

  const cover = (): ReturnType<typeof coverOf> => coverOf(setup.tableActivity(), handouts.up()?.view ?? null);
  /** A table always counts, a phone only while it shows the map. */
  function isSeen(covered = false): boolean {
    if (tables.size > 0) return true;
    return !covered && players.size > 0 && cover() === null && [...players.values()].some(phones.isApproved);
  }

  const mapById = (id: string): MapRow | undefined => state.maps.find((map) => map.id === id);

  function updateTable(): void {
    feed.update({
      state, measure: presence.measureOn(state.campaign.tableMapId),
      fit: setup.fit, activity: setup.tableActivity(), textBothSides: setup.textBothSides, sounding: desk.tableOut(),
      handout: handouts.up()?.view ?? null, artOf,
    });
  }
  /** For what only the DM pages show. */
  function tell(urgency: Urgency): void {
    rev += 1;
    for (const listener of listeners) listener(urgency);
  }
  function changed(urgency: Urgency = 'now'): void {
    if (!restoring) {
      phones.tidy();
      if (!wasSeen && isSeen()) { // a phone was approved, or what covered the map has gone
        look();
        phones.tidy(); // who is known by this counts, even if it is deleted next
      }
      characterDesk.look();
      sceneDesk.look();
    }
    updateTable();
    tell(urgency);
  }

  /** Runs one transaction and sends the views. */
  function save(work: Parameters<typeof db.change>[0]): Result {
    store.change(work);
    if (store.wrote) changed();
    return OK;
  }

  /** The map this DM has open. `mapId` is what the sender believes that is. */
  function openMap(actor: Actor, mapId?: string): string {
    const open = presence.openMapOf(actor.connId);
    if (open === null || (mapId !== undefined && mapId !== open)) throw new Refused('stale');
    return open;
  }

  // ---- Maps

  async function withJob<T>(work: () => Promise<T>): Promise<T> {
    jobs += 1;
    try {
      return await work();
    } finally {
      jobs -= 1;
    }
  }

  async function removeQuietly(pictureId: string, gridId?: string): Promise<void> {
    // Best effort: the refusal matters more, and the sweep at the next start removes the rest.
    await images.remove(pictureId, gridId).catch(() => undefined);
  }

  /** Runs a commit that names new files. Removes them if it was refused. */
  async function orRemove(commit: () => Result, pictureId: string, gridId?: string): Promise<Result> {
    try {
      return commit();
    } catch (error) {
      // After any other error, SaveFailed too, the change may be saved or replayed. The sweep decides.
      if (error instanceof Refused) await removeQuietly(pictureId, gridId);
      throw error;
    }
  }

  function addStarter(starterId: string): Promise<Result> {
    const starter = STARTER_MAPS.find((m) => m.id === starterId);
    if (!starter) throw new Refused('unknown-map');
    store.change(maps.roomForMap);
    return withJob(async () => {
      const picture = await images.prepare(o.starterFile(starter.id));
      const { cols, rows, name } = starter;
      const grid: Grid = {
        x0: 0, y0: 0, cellW: picture.widthPx / cols, cellH: picture.heightPx / rows, cols, rows,
      };
      const tiles = await images.cut(picture, grid).catch(async (error: unknown) => {
        await removeQuietly(picture.pictureId);
        throw error;
      });
      return orRemove(() => {
        const id = store.change((sql) =>
          maps.addMap(sql, name, picture, { ...tiles, grid, drawLines: false }));
        changed();
        return { ok: true, id };
      }, picture.pictureId);
    });
  }

  function setGrid({ mapId, grid, drawLines }: Named<'map.grid'>): Result | Promise<Result> {
    const { picture, play, tokens: onMap } = store.change((sql) =>
      ({ ...maps.mapForGrid(sql, mapId), tokens: readTokens(sql, mapId) }));
    if (!isGoodGrid({ w: picture.widthPx, h: picture.heightPx }, grid)) return no('bad-grid');
    if (play && maps.isSameGrid(play.grid, grid)) {
      return save((sql) => maps.setGridLines(sql, mapId, drawLines));
    }
    // Checked again by changeGrid, because tokens may be added or grow meanwhile.
    if (!onMap.every(({ size }) => maps.isRoomFor(grid, size))) return no('bad-grid');
    return withJob(async () => {
      const cut = { ...(await images.cut(picture, grid)), grid, drawLines };
      return orRemove(() => {
        store.change((sql) => maps.changeGrid(sql, mapId, play?.gridId ?? null, cut));
        history.forget(mapId);
        presence.dropMeasure(mapId);
        changed();
        return OK;
      }, picture.pictureId, cut.gridId);
    });
  }

  function open(actor: Actor, mapId: string): Result {
    const before = openMap(actor);
    if (!mapById(mapId)) return no('unknown-map');
    if (before === mapId) return OK;
    presence.open(actor.connId, mapId);
    try {
      store.change(() => undefined); // reads the tokens of the map
    } catch (error) {
      presence.open(actor.connId, before);
      throw error;
    }
    changed();
    return OK;
  }

  function deleteMap(mapId: string): Result {
    store.change((sql) => maps.deleteMap(sql, mapId));
    history.forget(mapId);
    presence.dropMeasure(mapId);
    presence.leaveMissing((id) => mapById(id) !== undefined, state.campaign.tableMapId);
    changed();
    return OK;
  }

  // ---- Tokens

  function addTokens(actor: Actor, cmd: Named<'token.add'>): Result | Promise<Result> {
    openMap(actor, cmd.mapId);
    const add = (part: AddPart | null): Result => {
      const [id] = store.change((sql) => {
        const ids = tokens.addTokens(sql, cmd);
        part?.write(sql, ids);
        return ids;
      });
      part?.saved();
      changed();
      return id === undefined ? OK : { ok: true, id };
    };
    const { rules: ref, player } = cmd;
    if (ref) return withJob(async () => add(await rulesPart(rules, ref)));
    if (player) return withJob(async () => add(await characterDesk.addPart(player)));
    return add(null);
  }

  function setStatBlock(actor: Actor, cmd: Named<'token.rules'>): Promise<Result> {
    const mapId = openMap(actor);
    return withJob(async () => {
      if (!(await rules.entry(cmd.rules))) return no('unknown-rules');
      const count = store.change((sql) => setRules(sql, mapId, cmd.tokenId, cmd.rules));
      if (store.wrote) changed();
      return { ok: true, count };
    });
  }

  function addScene(cmd: Named<'scene.add'>): Result {
    const id = store.change((sql) => scenes.addScene(sql, cmd));
    changed();
    return { ok: true, id };
  }

  // ---- Areas

  function setAreas(actor: Actor, cmd: Named<'areas.set'>): Result {
    const mapId = openMap(actor);
    const play = mapById(mapId)?.play;
    if (!play) return no('no-grid');
    if (play.gridId !== cmd.gridId) return no('stale');
    const chosen = decodeSet(cmd.squares, play.grid.cols, play.grid.rows);
    if (!chosen) return no('stale');
    const flips = store.change((sql) => maps.setAreas(sql, mapId, cmd.gridId, cmd.action, chosen));
    if (!flips) return OK;
    history.add(mapId, cmd.action, flips);
    changed();
    return OK;
  }

  function undoAreas(actor: Actor, { gridId, changeId }: Named<'areas.undo'>): Result {
    const mapId = openMap(actor);
    const last = history.last(mapId);
    if (!last || last.id !== changeId) return no('stale');
    store.change((sql) => maps.undoAreas(sql, mapId, gridId, last.flips));
    history.removeLast(mapId);
    changed();
    return OK;
  }

  // ---- The fight and hit points

  function addFighters(actor: Actor, cmd: Named<'fight.add'>): Result {
    const { fight } = state;
    // Only the tokens of the open map are in the view. Lines have nothing to do with a map.
    if (cmd.groups.length > 0 && fight?.id === cmd.fightId) openMap(actor, fight.mapId);
    return save((sql) => addToFight(sql, cmd, roll));
  }

  function startFight(sql: DatabaseSync, fightId: string): void {
    changeFight(sql, (fight) => {
      if (fight.id !== fightId) throw new Refused('stale');
      return fights.start(fight);
    });
  }

  function stepTurn(actor: Actor, step: (fight: fights.Fight) => fights.Fight): Result {
    const result = save((sql) => changeFight(sql, (fight) => {
      if (lastStep && lastStep.clientId !== actor.clientId && o.now() - lastStep.at <= TURN_GAP_MS) {
        throw new Refused('stale');
      }
      return step(fight);
    }));
    lastStep = { clientId: actor.clientId, at: o.now() };
    return result;
  }

  function changeHitPoints(cmd: Named<'hp.change'>): Result {
    const id = hpHistory.add(store.change((sql) => changeTokens(sql, cmd)));
    changed();
    return { ok: true, id };
  }

  function undoHitPoints(changeId: string): Result {
    const steps = hpHistory.toUndo(changeId);
    const count = store.change((sql) => putBack(sql, steps));
    hpHistory.drop(steps.map(({ tokenId }) => tokenId));
    changed();
    return { ok: true, count };
  }

  // ---- Table view and measuring

  function moveTable(actor: Actor, { mapId, centre, follow }: Named<'table.move'>): Result {
    return save((sql) => {
      maps.unlocked(sql);
      if (follow && !presence.isFollowed(actor.clientId)) throw new Refused('stale');
      maps.centreTable(sql, mapId, centre);
    });
  }

  function follow(actor: Actor, { on, centre }: Named<'table.follow'>): Result {
    if (on) {
      store.change((sql) => {
        const { tableMapId } = maps.unlocked(sql);
        if (!centre) return;
        if (openMap(actor) !== tableMapId) throw new Refused('stale');
        maps.centreTable(sql, tableMapId, centre);
      });
      presence.follow(actor.clientId);
    } else {
      if (!presence.isFollowed(actor.clientId)) return OK; // another device keeps its follow
      presence.follow(null);
    }
    changed();
    return OK;
  }

  function lock(locked: boolean): Result {
    if (setup.isOpen) return no('busy');
    store.change((sql) => maps.lockTable(sql, locked));
    if (locked) presence.follow(null);
    changed();
    return OK;
  }

  function measure(actor: Actor, { mapId, from, to }: Named<'measure.show'>): Result {
    const play = mapById(openMap(actor, mapId))?.play;
    if (!play) return no('no-grid');
    if (![from, to].every((at) => fitsOnMap(play.grid, at, 'medium'))) return no('off-map');
    presence.measure({ mapId, connId: actor.connId, from, to });
    changed();
    return OK;
  }

  // ---- Backups

  function makeBackup(): Promise<Result> {
    return withJob(async () => {
      try {
        const { id } = await db.backup('made-by-you');
        return { ok: true, id };
      } catch (error) {
        o.log(`Could not make a backup: ${reasonOf(error)}`);
        return no('save-failed');
      } finally {
        backups = db.backups();
        changed();
      }
    });
  }

  /** Forgets what belonged to the database before, and reads the one that is open now. */
  async function startOver(): Promise<void> {
    await o.soundFiles.look();
    portraits.forgetAll();
    await portraits.sync(readPlayers(db.sql).flatMap(({ portraitId }) => portraitId ?? []));
    // No `await` from here on, so that no view mixes the old and the new.
    history.clear();
    hpHistory.clear();
    lastStep = null;
    presence.follow(null);
    presence.dropMeasure();
    phones.forgetSeen();
    sceneDesk.forget();
    handouts.reload(); // reads the state too
    desk.reload();
    presence.leaveMissing((mapId) => mapById(mapId) !== undefined, state.campaign.tableMapId);
    feed.forget();
    campaignKey = newId();
  }

  /** `restoring` stays on, so nothing more is written before the app stops. */
  function lost(error: Error): Result {
    o.onStorageLost(error);
    return no('save-failed');
  }

  const whyNoSwap = (): ErrorCode | null =>
    (state.campaign.tableLocked ? 'table-locked' : jobs > 0 || setup.isOpen ? 'busy' : null);

  async function restore(id: string): Promise<Result> {
    const why = whyNoSwap();
    if (why) return no(why);
    if (!db.backups().some((b) => b.id === id)) return no('stale');
    return swapCampaign(async (begin) => {
      begin();
      await db.restore(id);
      o.log('Backup restored.');
      return OK;
    }, (error) => {
      o.log(`Could not restore the backup: ${reasonOf(error)}`);
      return no('save-failed');
    });
  }

  async function importCampaign({ deviceId }: Actor, importId: string): Promise<Result> {
    const why = whyNoSwap();
    if (why) return no(why);
    if (!imports.has(importId, deviceId)) return no('unknown-import');
    importing = { importId, percent: 0, cancelled: false };
    tell('now');
    return swapCampaign((begin) => imports.replace(importId, (percent) => {
      if (importing) importing = { ...importing, percent };
      tell('soon');
    }, begin), (error) => {
      o.log(`Could not import the campaign: ${reasonOf(error)}`);
      return no('import-failed');
    });
  }

  /**
   * Runs `work`, which may put another database in place. All changes are refused meanwhile. It calls `begin`
   * once nothing is in the way any more, and only then the handout and the sound end.
   */
  async function swapCampaign(
    work: (begin: () => void) => Promise<Result>, failed: (error: unknown) => Result,
  ): Promise<Result> {
    restoring = true;
    const begin = (): void => {
      if (handouts.takeDown()) changed();
      desk.interrupt('restore');
    };
    const before = db.sql;
    let result: Result;
    try {
      result = await work(begin);
    } catch (error) {
      if (error instanceof StorageLost) return lost(error);
      result = failed(error);
    }
    if (db.sql !== before) {
      try {
        await startOver();
      } catch (error) {
        return lost(new StorageLost(
          'The saved campaign could not be read after a restore. Nothing was deleted. Start the app again.',
          { cause: error },
        ));
      }
    }
    restoring = false;
    importing = null; // not before, so that no view says it is over and still has the old campaign's key
    backups = db.backups();
    changed();
    return result;
  }

  // ---- Commands

  /** A move by a table names the token by its public id, and never says which map it means. */
  function move(actor: Actor, cmd: Named<'token.move'>): Result {
    const isDm = actor.role === 'dm';
    if (!isDm && !phones.pass.mayMove(actor.connId)) return no('mouse-off');
    if (isDm && cmd.mapId === undefined) return no('stale');
    const tableMapId = state.campaign.tableMapId;
    const mapId = isDm ? openMap(actor, cmd.mapId) : tableMapId;
    // An id that is not known, or a map that was named, fails in applyMove like any other refusal.
    const tokenId = isDm ? cmd.tokenId
      : (cmd.mapId === undefined ? feed.tokenIdOf(cmd.tokenId) : null) ?? '';
    const result = applyMove(store, { actor, input: cmd.input, tokenId, to: cmd.to, mapId });
    if (result.ok && store.wrote) changed();
    return result;
  }

  /** The token is always the phone's own. */
  function movePlayer(actor: Actor, { key, from, to, input }: Named<'player.move'>): Result {
    const tokenId = phones.tokenOf(actor.clientId);
    if (tokenId === null) return no('not-allowed');
    if (cover() !== null) return no('cannot-move');
    if (key !== feed.mapKey()) return no('stale');
    const result = applyMove(store, { actor, input, tokenId, from, to, mapId: state.campaign.tableMapId });
    if (result.ok && store.wrote) changed();
    return result;
  }

  function run(actor: Actor, cmd: DmCommand): Result | Promise<Result> {
    switch (cmd.name) {
      case 'token.move': return move(actor, cmd);
      case 'map.open': return open(actor, cmd.mapId);
      case 'map.starter': return addStarter(cmd.starterId);
      case 'map.rename': return save((sql) => maps.renameMap(sql, cmd.mapId, cmd.text));
      case 'map.grid': return setGrid(cmd);
      case 'map.delete': return deleteMap(cmd.mapId);
      case 'token.add': return addTokens(actor, cmd);
      case 'token.rules': return setStatBlock(actor, cmd);
      case 'token.portrait':
      case 'character.save': return characterDesk.run(actor, cmd);
      case 'token.edit': return save((sql) => tokens.editToken(sql, openMap(actor), cmd));
      case 'token.shown':
        return save((sql) => tokens.showToken(sql, openMap(actor), cmd.tokenId, cmd.shown));
      case 'token.condition':
        return save((sql) =>
          tokens.setCondition(sql, openMap(actor), cmd.tokenId, cmd.condition, cmd.on));
      case 'token.place':
        return save((sql) => tokens.placePlayers(sql, openMap(actor, cmd.mapId), cmd.near));
      case 'token.takeOff':
        return save((sql) => tokens.takeOff(sql, openMap(actor, cmd.mapId), cmd.tokenId));
      case 'token.delete': return save((sql) => tokens.deleteToken(sql, openMap(actor), cmd.tokenId));
      case 'areas.set': return setAreas(actor, cmd);
      case 'areas.undo': return undoAreas(actor, cmd);
      case 'table.show': return save((sql) => maps.showMap(sql, cmd.mapId));
      case 'table.move': return moveTable(actor, cmd);
      case 'table.scale': return save((sql) => maps.scaleTable(sql, cmd.mapId, cmd.scale));
      case 'table.follow': return follow(actor, cmd);
      case 'table.lock': return lock(cmd.locked);
      case 'measure.show': return measure(actor, cmd);
      case 'measure.clear':
        if (presence.dropMeasure()) changed();
        return OK;
      case 'campaign.edition': return save((sql) => maps.setEdition(sql, cmd.edition));
      case 'campaign.moves': return save((sql) => maps.setPlayersMove(sql, cmd.allowed));
      case 'campaign.bloodied': return save((sql) => maps.setShowBloodied(sql, cmd.shown));
      case 'fight.make':
        openMap(actor, cmd.mapId);
        return save((sql) => makeFight(sql, cmd, roll));
      case 'fight.add': return addFighters(actor, cmd);
      case 'fight.start': return save((sql) => startFight(sql, cmd.fightId));
      case 'fight.next': return stepTurn(actor, (f) => fights.next(f, cmd.seen));
      case 'fight.previous': return stepTurn(actor, (f) => fights.previous(f, cmd.seen));
      case 'fight.score': return save((sql) => changeFight(sql, (f) => fights.setScore(f, cmd.entryId, cmd.score)));
      case 'fight.move': return save((sql) => changeFight(sql, (f) => fights.moveBefore(f, cmd.entryId, cmd.beforeId)));
      case 'fight.out': return save((sql) => changeFight(sql, (f) => fights.setOut(f, cmd.entryId, cmd.out)));
      case 'fight.end': return save((sql) => endFight(sql, cmd.fightId));
      case 'hp.change': return changeHitPoints(cmd);
      case 'hp.undo': return undoHitPoints(cmd.changeId);
      case 'scene.add': return addScene(cmd);
      case 'scene.edit': return save((sql) => scenes.editScene(sql, cmd));
      case 'scene.move': return save((sql) => scenes.moveScene(sql, cmd));
      case 'scene.delete': return save((sql) => scenes.deleteScene(sql, cmd.sceneId));
      case 'scene.start': return sceneDesk.start(actor, cmd.sceneId, cmd.leaveFight);
      case 'scene.undo': return sceneDesk.undo(actor, cmd.startId);
      case 'campaign.import': return importCampaign(actor, cmd.importId);
      case 'campaign.import-forget':
        if (importing?.importId === cmd.importId) {
          importing = { ...importing, cancelled: true };
          tell('now');
        }
        return imports.forget(cmd.importId).then(() => OK);
      case 'backup.make': return makeBackup();
      case 'backup.restore': return restore(cmd.backupId);
      case 'player.move': return movePlayer(actor, cmd);
    }
  }

  function runSetup(actor: Actor, cmd: SetupCommand): Result | Promise<Result> {
    const opens = cmd.name === 'fit.open' || cmd.name === 'test.start';
    if (opens && state.campaign.tableLocked) return no('table-locked');
    return cmd.name === 'table.status' ? setStatus(actor, cmd) : setup.run(actor.connId, cmd);
  }

  /**
   * What a table says of a handout other than the one that is up is dropped. A change of the rest
   * is told to the DM pages, never to the tables, since any device on the network can cause it.
   */
  function setStatus(actor: Actor, { name, status }: CommandOf<'table.status'>): Result | Promise<Result> {
    const address = handouts.up()?.view.id ?? null;
    const stateNow = (): unknown => address !== null && setup.handoutState(address);
    const before = stateNow();
    const handout = address !== null && status.handout?.id === address ? status.handout : null;
    const result = setup.run(actor.connId, { name, status: { ...status, handout } });
    if (stateNow() !== before) tell('soon');
    return result;
  }

  function runSound(actor: Actor, cmd: SoundCommand): Result | Promise<Result> {
    // The only one that waits, for an answer from the internet. A restore must not begin meanwhile.
    return cmd.name === 'sound.youtube' ? withJob(async () => desk.run(actor, cmd)) : desk.run(actor, cmd);
  }

  async function handle(actor: Actor, cmd: Command): Promise<Result> {
    if (!COMMAND_ROLES[cmd.name].includes(actor.role)) return no('not-allowed');
    // The table says this once, and a restore does not touch it. The last one can stop an import.
    if (restoring && cmd.name !== 'table.status' && cmd.name !== 'sound.status'
      && cmd.name !== 'campaign.import-forget') return no('busy');
    try {
      if (isSoundCommand(cmd)) return await runSound(actor, cmd);
      if (isHandoutCommand(cmd)) return await handouts.run(cmd);
      if (isPhoneCommand(cmd)) return await phones.run(actor, cmd);
      return await (isSetupCommand(cmd) ? runSetup(actor, cmd) : run(actor, cmd));
    } catch (error) {
      if (error instanceof Refused) return no(error.code);
      if (error instanceof ImageFailure) return no(error.code === 'cancelled' ? 'busy' : error.code);
      if (!(error instanceof SaveFailed)) throw error;
      changed(); // the DM pages show that saving fails
      return no('save-failed');
    }
  }

  /** The players in sight are known from now on. */
  function look(): void {
    if (restoring) return; // the end of the restore does this
    try {
      store.change(() => undefined);
    } catch (error) {
      if (!(error instanceof SaveFailed)) throw error; // the screen is welcome all the same
    }
  }

  function dmHandouts(): DmHandouts {
    const up = handouts.up();
    return {
      list: handouts.all().list,
      up: up && { id: up.id, name: up.name, state: setup.handoutState(up.view.id) ?? 'waiting' },
    };
  }

  function viewForDm(actor: Actor): View {
    const tableMap = tableMapOf(state);
    const open = mapById(presence.openMapOf(actor.connId) ?? '') ?? tableMap;
    return dmView({
      rev, state, open, tableMap,
      lastAreaChange: history.last(open.id),
      following: presence.followingFor(actor.clientId),
      measure: presence.measureOn(tableMap.id),
      backups: backups.slice(0, BACKUPS_LISTED), storageFailed: db.storageFailed,
      joinCode: o.joinCode, tableUrl: o.tableUrl(),
      otherDmCount: Math.max(0, presence.count() - 1),
      ...setup.dmPart(), sound: desk.dmPart(actor),
      lastHpChange: hpHistory.last, handouts: dmHandouts(),
      phones: phones.dmPart(), tables: phones.tables(),
      portraitState: portraits.state, characters: extras.characters, importing, campaignKey,
      scenes: { list: scenes.dmScenes(extras.scenes, desk.library().sounds), started: sceneDesk.started() },
    });
  }

  function notDuringRestore(): void {
    if (restoring) throw new Refused('busy');
  }

  const screen = (role: Role, connId: string, clientId: string): Actor => ({ kind: 'screen', role, connId, clientId });

  setup.onChange(changed);
  setup.onOpen(desk.interrupt);
  setup.onOpen(handouts.takeDown);
  desk.onChange(changed);
  phones.onChange(changed);
  phones.tidy(); // the campaign may be another one than when they were saved
  updateTable();

  return {
    handle(actor, cmd) {
      const result = handle(actor, cmd);
      const settled = result.catch(() => undefined).finally(() => running.delete(settled));
      running.add(settled);
      return result;
    },
    dmJoined(connId, clientId) {
      presence.join(connId, clientId, state.campaign.tableMapId);
      desk.joined(screen('dm', connId, clientId));
      changed('soon');
    },
    dmLeft(connId) {
      desk.left(connId);
      if (presence.leave(connId)) changed('soon');
    },
    tableJoined(connId, clientId, address, tableHash) {
      tables.add(connId);
      look(); // before its first view
      const { number } = phones.pass.joined(connId, tableHash);
      desk.joined(screen('table', connId, clientId), address);
      setup.tableJoined(connId);
      return number;
    },
    tableLeft(connId) {
      tables.delete(connId);
      desk.left(connId);
      phones.pass.left(connId);
      setup.tableLeft(connId);
    },
    playerJoined(connId, phoneId, address, own) {
      phones.joined(phoneId, address, own);
      players.set(connId, phoneId);
      changed('soon');
    },
    playerLeft(connId, phoneId) {
      players.delete(connId);
      phones.left(phoneId);
      tell('soon');
    },
    viewFor(actor) {
      switch (actor.role) {
        case 'dm': return viewForDm(actor);
        case 'table':
          return feed.view(setup.tableActivity(), desk.isTableOutput(actor.connId) ? desk.outFor(actor) : null);
        case 'player': {
          const own = state.players.find(({ id }) => id === phones.tokenOf(actor.clientId));
          if (!own) return { ...phones.guest(actor.clientId), rev: 0 };
          return { ...feed.player({ tokenId: own.id, name: own.name, art: artOf(own) }), rev: 0 };
        }
      }
    },
    onChange(listener) {
      listeners.push(listener);
    },
    addMap(picture, name) {
      if (restoring) throw new Refused('busy');
      try {
        return { mapId: store.change((sql) => maps.addMap(sql, name, picture, null)) };
      } finally {
        changed(); // also after a failure, which the DM pages show
      }
    },
    canAddMap: () => state.maps.length < LIMITS.maps,
    addSound(sound) {
      if (restoring) throw new Refused('busy');
      try {
        return desk.add(sound);
      } catch (error) {
        changed(); // the DM pages show that saving fails
        throw error;
      }
    },
    sounds: desk,
    note(at) {
      notDuringRestore();
      return db.change((sql) => readNote(sql, at));
    },
    saveNote(at, text, base) {
      notDuringRestore();
      try {
        const saved = store.change((sql) => saveNote(sql, at, text, base));
        if (store.wrote) changed();
        return saved;
      } catch (error) {
        if (error instanceof SaveFailed) changed(); // the DM pages show that saving fails
        throw error;
      }
    },
    handouts() {
      notDuringRestore();
      return handouts.all();
    },
    addHandout(handout) {
      notDuringRestore();
      try {
        return handouts.add(handout);
      } finally {
        changed(); // also after a failure, which the DM pages show
      }
    },
    canAddHandout: () => handouts.all().rows.length < INFO_LIMITS.handouts,
    handoutPicture: handouts.picture,
    phones, tablePass: phones.pass,
    isLivePicture: (id) => state.maps.some(({ picture }) => picture.pictureId === id) ||
      state.players.some(({ portraitId }) => portraitId === id) ||
      handouts.all().rows.some(({ picture }) => picture?.pictureId === id),
    whyNoImport: () => (restoring ? 'busy' : whyNoSwap()),
    beginUpload() {
      if (restoring) return null;
      jobs += 1;
      let open = true;
      return () => {
        if (open) jobs -= 1;
        open = false;
      };
    },
    async close() {
      setup.close();
      presence.close();
      desk.close();
      phones.close();
      while (running.size > 0) await Promise.all(running);
    },
  };
}

/** The cause says more than the wrapper around it. */
function reasonOf(error: unknown): string {
  return messageOf(error instanceof Error && error.cause !== undefined ? error.cause : error);
}
