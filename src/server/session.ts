/** Role check, dispatch, per-connection state and views. The database is the state. */
import { isGoodGrid } from '../shared/grid.ts';
import { COMMAND_ROLES, LIMITS } from '../shared/protocol.ts';
import type { Command, ErrorCode, Grid, Result, Role, SoundCommand, View } from '../shared/protocol.ts';
import { decodeSet } from '../shared/squares.ts';
import { STARTER_MAPS } from '../shared/starters.ts';
import { createAreaHistory } from './area-history.ts';
import * as maps from './campaign-maps.ts';
import * as tokens from './campaign-tokens.ts';
import { applyMove, fitsOnMap, readState, readTokens, Refused } from './campaign.ts';
import type { Actor, CampaignState, MapRow } from './campaign.ts';
import { SaveFailed, StorageLost } from './db.ts';
import type { Db } from './db.ts';
import { ImageFailure } from './images.ts';
import type { Images, PreparedPicture } from './images.ts';
import { createPresence } from './presence.ts';
import { isSetupCommand } from './setup.ts';
import type { Setup, SetupCommand, Urgency } from './setup.ts';
import { createSoundDesk } from './sound-desk.ts';
import type { SoundDesk, VideoCheck } from './sound-desk.ts';
import type { SoundFiles } from './sound-files.ts';
import type { NewSound } from './sound-library.ts';
import { messageOf } from './store.ts';
import { createTableFeed, tableMapOf } from './table-feed.ts';
import type { Tiles } from './tiles.ts';
import { dmView } from './views.ts';

export type { Actor } from './campaign.ts';
export type { Urgency } from './setup.ts';

/** The view lists the newest ones only. */
const BACKUPS_LISTED = 50;

export interface Session {
  handle(actor: Actor, cmd: Command): Promise<Result>;
  dmJoined(connId: string, clientId: string): void;
  dmLeft(connId: string): void;
  tableJoined(connId: string, clientId: string, address: string): void;
  tableLeft(connId: string): void;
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
  /** True for pictures of maps in the live database. */
  isLivePicture(pictureId: string): boolean;
  /** Call before an upload; the result ends it. Null while a backup is being restored. */
  beginUpload(): (() => void) | null;
  /** Clears timers, and waits for work that has started. */
  close(): Promise<void>;
}

export interface SessionOptions {
  db: Db;
  images: Pick<Images, 'prepare' | 'cut' | 'remove'>;
  tiles: Tiles;
  /** `look` has been called. */
  soundFiles: SoundFiles;
  checkVideo(videoId: string): Promise<VideoCheck>;
  /** The clock that clients are told, in ms. */
  now(): number;
  setup: Setup;
  joinCode: string;
  /** A function, because the port is known only once the server listens. */
  tableUrl(): string;
  /** The picture of a starter map. */
  starterFile(starterId: string): string;
  log(line: string): void;
  /** No database is open any more. The app must stop. */
  onStorageLost(error: Error): void;
}

type DmCommand = Exclude<Command, SetupCommand | SoundCommand>;
type Named<K extends DmCommand['name']> = Extract<DmCommand, { name: K }>;

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });
const isSoundCommand = (cmd: Command): cmd is SoundCommand => cmd.name.startsWith('sound.');

export function createSession(o: SessionOptions): Session {
  const { db, images, setup } = o;
  const listeners: ((urgency: Urgency) => void)[] = [];
  const feed = createTableFeed(o.tiles);
  const history = createAreaHistory();
  const presence = createPresence(() => changed('soon'));
  const running = new Set<Promise<unknown>>();
  let backups = db.backups();
  let rev = 0;
  /** Uploads, image jobs and backups. A restore waits for none of them: it is refused. */
  let jobs = 0;
  let restoring = false;
  let state: CampaignState = db.change((sql) => readState(sql, []));
  const desk = createSoundDesk({
    db, files: o.soundFiles, now: o.now, checkVideo: o.checkVideo,
    isBusy: () => restoring || setup.tableActivity().kind === 'test', videoArea: setup.videoArea,
  });

  /**
   * Every change goes through here. The new state is read in the same transaction, so a change is
   * either saved and known, or neither.
   */
  const store: Pick<Db, 'change'> & { wrote: boolean } = {
    wrote: false,
    change(work) {
      const written = db.change((sql) => {
        const count = (): unknown => sql.prepare('SELECT total_changes() AS n').get()?.n;
        const before = count();
        const result = work(sql);
        return { result, wrote: count() !== before, state: readState(sql, presence.openMaps()) };
      });
      state = written.state;
      store.wrote = written.wrote;
      return written.result;
    },
  };

  const mapById = (id: string): MapRow | undefined => state.maps.find((map) => map.id === id);

  function updateTable(): void {
    feed.update({
      state, measure: presence.measureOn(state.campaign.tableMapId),
      fit: setup.fit, activity: setup.tableActivity(), sounding: desk.tableOut(),
    });
  }
  function changed(urgency: Urgency = 'now'): void {
    rev += 1;
    updateTable();
    for (const listener of listeners) listener(urgency);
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
    history.clear();
    presence.follow(null);
    presence.dropMeasure();
    store.change(() => undefined); // reads the state
    desk.reload();
    presence.leaveMissing((mapId) => mapById(mapId) !== undefined, state.campaign.tableMapId);
    feed.forget();
  }

  /** `restoring` stays on, so nothing more is written before the app stops. */
  function lost(error: Error): Result {
    o.onStorageLost(error);
    return no('save-failed');
  }

  async function restore(id: string): Promise<Result> {
    if (state.campaign.tableLocked) return no('table-locked');
    if (jobs > 0 || setup.isOpen) return no('busy');
    if (!db.backups().some((b) => b.id === id)) return no('stale');
    restoring = true;
    desk.interrupt('restore');
    const before = db.sql;
    let result = OK;
    try {
      await db.restore(id);
      o.log('Backup restored.');
    } catch (error) {
      if (error instanceof StorageLost) return lost(error);
      o.log(`Could not restore the backup: ${reasonOf(error)}`);
      result = no('save-failed');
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
    backups = db.backups();
    changed();
    return result;
  }

  // ---- Commands

  /** A move by a table names the token by its public id, and never says which map it means. */
  function move(actor: Actor, cmd: Named<'token.move'>): Result {
    const isDm = actor.role === 'dm';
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

  function run(actor: Actor, cmd: DmCommand): Result | Promise<Result> {
    switch (cmd.name) {
      case 'token.move': return move(actor, cmd);
      case 'map.open': return open(actor, cmd.mapId);
      case 'map.starter': return addStarter(cmd.starterId);
      case 'map.rename': return save((sql) => maps.renameMap(sql, cmd.mapId, cmd.text));
      case 'map.grid': return setGrid(cmd);
      case 'map.delete': return deleteMap(cmd.mapId);
      case 'token.add': {
        openMap(actor, cmd.mapId);
        const [id] = store.change((sql) => tokens.addTokens(sql, cmd));
        changed();
        return id === undefined ? OK : { ok: true, id };
      }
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
      case 'campaign.bloodied':
      case 'fight.make': case 'fight.add': case 'fight.start': case 'fight.next': case 'fight.previous':
      case 'fight.score': case 'fight.move': case 'fight.out': case 'fight.end':
      case 'hp.change': case 'hp.undo':
      case 'handout.text': case 'handout.edit': case 'handout.turn': case 'handout.show':
      case 'handout.hide': case 'handout.delete':
        return no('not-allowed'); // not built yet
      case 'backup.make': return makeBackup();
      case 'backup.restore': return restore(cmd.backupId);
    }
  }

  function runSetup(actor: Actor, cmd: SetupCommand): Result | Promise<Result> {
    const opens = cmd.name === 'fit.open' || cmd.name === 'test.start';
    if (opens && state.campaign.tableLocked) return no('table-locked');
    return setup.run(actor.connId, cmd);
  }

  function runSound(actor: Actor, cmd: SoundCommand): Result | Promise<Result> {
    // The only one that waits, for an answer from the internet. A restore must not begin meanwhile.
    return cmd.name === 'sound.youtube' ? withJob(async () => desk.run(actor, cmd)) : desk.run(actor, cmd);
  }

  async function handle(actor: Actor, cmd: Command): Promise<Result> {
    if (!COMMAND_ROLES[cmd.name].includes(actor.role)) return no('not-allowed');
    // The table says this once, and a restore does not touch it.
    if (restoring && cmd.name !== 'table.status' && cmd.name !== 'sound.status') return no('busy');
    try {
      if (isSoundCommand(cmd)) return await runSound(actor, cmd);
      return await (isSetupCommand(cmd) ? runSetup(actor, cmd) : run(actor, cmd));
    } catch (error) {
      if (error instanceof Refused) return no(error.code);
      if (error instanceof ImageFailure) return no(error.code === 'cancelled' ? 'busy' : error.code);
      if (!(error instanceof SaveFailed)) throw error;
      changed(); // the DM pages show that saving fails
      return no('save-failed');
    }
  }

  const screen = (role: Role, connId: string, clientId: string): Actor => ({ kind: 'screen', role, connId, clientId });

  setup.onChange(changed);
  setup.onOpen(desk.interrupt);
  desk.onChange(changed);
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
    tableJoined(connId, clientId, address) {
      desk.joined(screen('table', connId, clientId), address);
      setup.tableJoined(connId);
    },
    tableLeft(connId) {
      desk.left(connId);
      setup.tableLeft(connId);
    },
    viewFor(actor) {
      if (actor.role !== 'dm') {
        return feed.view(setup.tableActivity(), desk.isTableOutput(actor.connId) ? desk.outFor(actor) : null);
      }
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
      });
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
    isLivePicture: (id) => state.maps.some(({ picture }) => picture.pictureId === id),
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
      while (running.size > 0) await Promise.all(running);
    },
  };
}

/** The cause says more than the wrapper around it. */
function reasonOf(error: unknown): string {
  return messageOf(error instanceof Error && error.cause !== undefined ? error.cause : error);
}
