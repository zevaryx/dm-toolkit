/** What plays, where it is heard, and the library in memory. Only volumes and sounds are saved. */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SOUND_LIMITS } from '../shared/protocol.ts';
import type {
  Corners, DmSound, ErrorCode, ItemStatus, OutItem, OutputState, PackState, PlayingRow, PlayState, Result, SceneSound,
  ScreenCorner, SoundCommand, SoundGroup, SoundInfo, SoundOut, SoundStatus,
} from '../shared/protocol.ts';
import { SOUND_PACKS } from '../shared/sound-packs.ts';
import { parseYouTubeId } from '../shared/youtube.ts';
import { newId, Refused } from './campaign.ts';
import type { Actor } from './campaign.ts';
import { SaveFailed } from './db.ts';
import type { Db } from './db.ts';
import type { Urgency } from './setup.ts';
import type { SoundFiles } from './sound-files.ts';
import * as library from './sound-library.ts';
import type { Added, NewSound, SoundRow, SoundSettings, SoundSource } from './sound-library.ts';
import { STARTER_SOUNDS } from './starter-sounds.ts';
import { silentOut } from './views.ts';

/** An effect that reached the output late still plays to its end. */
const EFFECT_GRACE_MS = 2500;
/** The table that plays keeps its place this long while it is away. */
const TABLE_AWAY_MS = 60_000;
/** Another page that is open on the same computer waits this long, since the first may only be reconnecting. */
const SAME_ADDRESS_MS = 3000;

/** Where something is heard: the client id of a DM device. Null: the table. */
type Place = string | null;
export type VideoCheck = 'ok' | 'no-embed' | 'gone' | 'unknown';

/** A sound with its position in ms. */
export interface PlayingSound { soundId: string; group: SoundGroup; from: number }
/** What plays, but for effects. */
export interface Mix {
  music: PlayingSound | null; ambience: PlayingSound[]; volumes: { music: number; ambience: number };
}

export interface SoundDesk {
  /** Throws Refused or SaveFailed. */
  run(actor: Actor, cmd: SoundCommand): Result | Promise<Result>;
  /**
   * These two do not call the listeners, because the caller sends new views anyway. A table needs its
   * IP `address`, which is never put in a view.
   */
  joined(actor: Actor, address?: string): void;
  left(connId: string): void;
  /** Silent if this device is not an output. */
  outFor(actor: Actor): SoundOut;
  /** The table that plays: its client id, also while it is away, and what it hears. */
  tableOut(): { clientId: string | null; out: SoundOut };
  /** True for the one table that may play. */
  isTableOutput(connId: string): boolean;
  dmPart(actor: Actor): DmSound;
  library(): { library: string; sounds: SoundInfo[] };
  /** For uploads. Throws Refused or SaveFailed. */
  add(sound: NewSound): string;
  snapshot(): Mix;
  /**
   * Plays this instead of what plays now. A sound that is in both goes on, and effects are left alone. If the
   * output is not ready or the volumes cannot be saved, nothing changes. `missing`: sounds that were left out.
   * Does not call the listeners, because the caller sends new views anyway.
   */
  mix(actor: Actor, wanted: SceneSound | Mix): { sound: 'changed' | ErrorCode; missing: number };
  /** `fit` ends a video at the table. `test` and `restore` end everything, with nothing to bring back. */
  interrupt(by: 'fit' | 'test' | 'restore'): void;
  /** After a restore. All addresses die. */
  reload(): void;
  byAddress(address: string): SoundSource | null;
  byId(soundId: string): SoundSource | null;
  onChange(listener: (urgency: Urgency) => void): void;
  /** Clears timers. */
  close(): void;
}

export interface SoundDeskOptions {
  db: Db; files: SoundFiles;
  /** The clock that clients are told, in ms. */
  now(): number;
  checkVideo(videoId: string): Promise<VideoCheck>;
  /** True during the load test and a restore. */
  isBusy(): boolean;
  /** Where the video lies at the table. Null if that is not known. */
  videoArea(corner: ScreenCorner): Corners | null;
}

interface Device {
  connId: string; clientId: string; role: Actor['role']; address: string | undefined;
  /** Its browser allows sound. */
  ready: boolean;
}
interface Play {
  playId: string; soundId: string; group: SoundGroup;
  state: PlayState; why: ItemStatus['why'];
  /** The position was `from` at the time `at`. */
  from: number; at: number;
  /** The output has begun to play it. */
  begun: boolean;
  timer: NodeJS.Timeout | null;
}
interface Effect { playId: string; soundId: string; at: number; sounding: boolean; timer: NodeJS.Timeout | null }

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

export function createSoundDesk(o: SoundDeskOptions): SoundDesk {
  const { db, files, now } = o;
  const listeners: ((urgency: Urgency) => void)[] = [];
  /** By connection, in the order in which they came. */
  const devices = new Map<string, Device>();
  /** All but YouTube. */
  let soundsOn: Place = null;
  /** The DM device that plays the videos which are not on the table. Empty until there is one. */
  let laptop = '';
  /** The DM devices whose pages are wide enough for the YouTube player, by client id. Still known after a reload. */
  const wide = new Set<string>();
  /** The table that plays, or the last one that did. */
  let table: Pick<Device, 'clientId' | 'address'> | null = null;
  /** Runs while that table is away and its place is kept. */
  let tableAway: NodeJS.Timeout | null = null;
  let handover: NodeJS.Timeout | null = null;

  let rows = new Map<string, SoundRow>();
  let settings: SoundSettings = db.change(library.readSettings);
  let info: { library: string; sounds: SoundInfo[] } = { library: '', sounds: [] };
  /** By id, whether it is on. */
  let packs = new Map<string, library.PackSwitch>();
  let packStates: PackState[] = [];
  const addresses = new Map<string, string>();
  const byAddress = new Map<string, string>();

  let music: Play | null = null;
  let ambience: Play[] = [];
  let video: Play | null = null;
  let effects: Effect[] = [];
  let stopped = false;
  let kept: PlayingSound[] = [];
  /** False while one step changes several things, and the caller sends the views. */
  let telling = true;
  /** What the table was last told, so that changes made for another device do not show. */
  let tableVolumes = settings.volumes;

  function changed(urgency: Urgency = 'now'): void {
    for (const play of playing()) if (isAtTable(play)) tellVolume(play.group);
    if (telling) for (const listener of listeners) listener(urgency);
  }
  function tellVolume(group: SoundGroup): void {
    tableVolumes = { ...tableVolumes, [group]: settings.volumes[group] };
  }

  // ---- The library

  /** Runs one transaction, and reads the new state in it. */
  function save<T>(work: (sql: DatabaseSync) => T): T {
    const done = db.change((sql) => ({
      result: work(sql), sounds: library.readSounds(sql), settings: library.readSettings(sql), packs: library.readPacks(sql),
    }));
    rows = new Map(done.sounds.map((row) => [row.id, row]));
    settings = done.settings;
    packs = done.packs;
    describe();
    return done.result;
  }

  function describe(): void {
    const sounds = [...rows.values()].map(({ id, name, group, tags, source, volume, loop, quick }): SoundInfo => ({
      id, name, group, tags: [...tags],
      durationMs: source.kind === 'youtube' ? null : source.durationMs,
      videoId: source.kind === 'youtube' ? source.videoId : null,
      onTable: source.kind === 'youtube' && source.onTable,
      volume, loop, quick, missing: files.isMissing(source), pack: library.packOf(source),
    }));
    packStates = SOUND_PACKS.map(describePack);
    const hash = createHash('sha256').update(JSON.stringify([sounds, packStates])).digest('base64url').slice(0, 22);
    info = { library: hash, sounds };
  }

  function describePack({ id, on }: { id: string; on: boolean }): PackState {
    const all = STARTER_SOUNDS.filter(({ pack }) => pack === id);
    const own = [...rows.values()].filter(({ source }) => library.packOf(source) === id);
    return {
      id, on: packs.get(id)?.on ?? on, total: all.length, filled: packs.get(id)?.filled ?? false,
      // An import may have added one twice, in two groups.
      inLibrary: new Set(own.map(({ source }) => (source.kind === 'starter' ? source.starterId : ''))).size,
      filesMissing: all.filter(({ id: starterId, format, durationMs }) =>
        files.isMissing({ kind: 'starter', starterId, format, durationMs })).length,
      quickCount: own.filter(({ quick }) => quick !== null).length,
    };
  }

  function load(): void {
    save(() => undefined);
    if (SOUND_PACKS.every(({ id }) => packs.has(id))) return;
    try {
      save(library.settlePacks);
    } catch (error) {
      if (!(error instanceof SaveFailed)) throw error; // the next start tries again
    }
  }

  function addressOf(soundId: string): string {
    let address = addresses.get(soundId);
    if (address === undefined) {
      address = newId();
      addresses.set(soundId, address);
      byAddress.set(address, soundId);
    }
    return `/sound/${address}`;
  }

  function rowOf(soundId: string): SoundRow {
    const row = rows.get(soundId);
    if (!row) throw new Refused('unknown-sound');
    return row;
  }
  const lengthOf = ({ source }: SoundRow): number | null =>
    (source.kind === 'youtube' ? null : source.durationMs);
  const isVideo = ({ source }: SoundRow): boolean => source.kind === 'youtube';
  const loops = ({ group, loop }: SoundRow): boolean => group === 'ambience' || (group === 'music' && loop);

  // ---- Outputs

  function placeOf({ source }: SoundRow): Place {
    if (source.kind !== 'youtube') return soundsOn;
    return source.onTable ? null : laptop;
  }
  const isAtTable = (play: Play): boolean => placeOf(rowOf(play.soundId)) === null;
  const laptopPlays = (): boolean => video !== null && !isAtTable(video);

  function deviceFor(place: Place): Device | undefined {
    const clientId = place ?? table?.clientId;
    return [...devices.values()].findLast((d) => d.role === (place === null ? 'table' : 'dm') && d.clientId === clientId);
  }
  function stateOf(place: Place): OutputState {
    const device = deviceFor(place);
    if (!device) return 'away';
    return device.ready ? 'ready' : 'blocked';
  }
  const tableIsHere = (): boolean =>
    [...devices.values()].some((d) => d.role === 'table' && d.clientId === table?.clientId);

  function stopWaiting(): void {
    if (tableAway) clearTimeout(tableAway);
    tableAway = null;
    if (handover) clearTimeout(handover);
    handover = null;
  }
  function setTable(next: Device): void {
    stopWaiting();
    if (next.clientId !== table?.clientId) startAgain(playing().filter(isAtTable));
    table = next;
  }
  /** Gives the place to the table that is connected longest, or else to the next one that comes. */
  function chooseTable(): void {
    stopWaiting();
    const next = [...devices.values()].find((d) => d.role === 'table');
    if (next) setTable(next);
  }

  /** Another device takes over these. */
  function startAgain(plays: Play[]): void {
    for (const play of plays) {
      moveTo(play, positionOf(play));
      play.state = 'starting';
      play.why = null;
      play.begun = false;
    }
  }

  function setOutput(actor: Actor, to: 'table' | 'here'): Result {
    const next = to === 'here' ? actor.clientId : null;
    const needsTable = next === null && table !== null && !tableIsHere();
    if (soundsOn === next && !needsTable) return OK;
    if (needsTable) chooseTable();
    if (soundsOn !== next) {
      startAgain(playing().filter((play) => play !== video));
      soundsOn = next;
      if (next === null) tellVolume('effect'); // the others follow when they play there
    }
    changed();
    return OK;
  }

  /**
   * The DM device for videos: the one in the DM's hands, else the one that has them, else the newest.
   * `isThere`: the laptop has this video already, and keeps it if its page was made narrow since.
   */
  function findLaptop(connId?: string, isThere = false): Device | undefined {
    const able = [...devices.values()].filter((d) =>
      d.role === 'dm' && (wide.has(d.clientId) || (isThere && d.clientId === laptop)));
    return able.find((d) => d.connId === connId) ?? able.findLast((d) => d.clientId === laptop)
      ?? able.findLast((d) => d.ready) ?? able.at(-1);
  }
  function setLaptop({ clientId }: Device): void {
    if (clientId === laptop) return;
    if (video && laptopPlays()) startAgain([video]);
    laptop = clientId;
  }
  /** Before a video waits for a laptop: a page that is narrow by now must not get it. */
  function leaveNarrowLaptop(): void {
    if (!wide.has(laptop)) laptop = '';
  }
  /** Before this video starts there, once nothing else is in its way. Why it cannot, or null. */
  function takeLaptop(row: SoundRow, actor: Actor): ErrorCode | null {
    const next = findLaptop(actor.connId, laptopPlays() && video?.soundId === row.id);
    if (!next) return 'no-laptop';
    // One that needs a tap says so once it is chosen, but it takes no video from another.
    if (next.ready || !laptopPlays()) setLaptop(next);
    if (next.ready) return null;
    // Only the laptop shows the button for that tap.
    if (next.clientId !== laptop) return 'no-laptop';
    changed();
    return 'laptop-blocked';
  }
  /** Why this cannot be heard now, or null. Takes the laptop for a video, so it is the last check. */
  function problemWith(row: SoundRow, actor: Actor): ErrorCode | null {
    const place = placeOf(row);
    if (isVideo(row) && place !== null) return takeLaptop(row, actor);
    return stateOf(place) === 'ready' ? null : 'no-output';
  }

  function playVideosHere(actor: Actor): Result {
    const device = devices.get(actor.connId);
    if (!device || !wide.has(device.clientId)) return no('no-laptop');
    setLaptop(device);
    changed();
    return OK;
  }

  // ---- What plays

  function positionOf(play: Play): number {
    const row = rowOf(play.soundId);
    const length = lengthOf(row);
    if (length === null && play.state !== 'playing') return play.from;
    const position = Math.max(0, play.from + now() - play.at);
    if (length === null) return position;
    return loops(row) ? position % length : Math.min(position, length);
  }

  /** Sets the position, and when the play ends by itself. */
  function moveTo(play: Play, position: number): void {
    play.from = position;
    play.at = now();
    if (play.timer) clearTimeout(play.timer);
    play.timer = null;
    const row = rowOf(play.soundId);
    const length = lengthOf(row);
    if (length === null || loops(row)) return;
    play.timer = setTimeout(() => {
      end(play);
      changed('soon');
    }, length - position);
  }

  function start(row: SoundRow, from = 0): Play {
    const play: Play = {
      playId: newId(), soundId: row.id, group: row.group, state: 'starting', why: null,
      from, at: now(), begun: false, timer: null,
    };
    moveTo(play, from);
    if (isVideo(row)) {
      if (video) end(video);
      video = play;
    } else if (row.group === 'music') {
      if (music) end(music);
      music = play;
    } else {
      ambience.push(play);
    }
    return play;
  }

  function end(play: Play): void {
    if (play.timer) clearTimeout(play.timer);
    if (music === play) music = null;
    if (video === play) video = null;
    ambience = ambience.filter((other) => other !== play);
  }
  function endEffects(which: (effect: Effect) => boolean = () => true): void {
    for (const effect of effects) if (which(effect) && effect.timer) clearTimeout(effect.timer);
    effects = effects.filter((effect) => !which(effect));
  }
  const playing = (): Play[] => [music, video, ...ambience].filter((play) => play !== null);
  function endSound(soundId: string): void {
    for (const play of playing()) if (play.soundId === soundId) end(play);
    endEffects((effect) => effect.soundId === soundId);
  }
  function endAll(): void {
    playing().forEach(end);
    endEffects();
  }

  function playEffect(row: SoundRow, at: number): void {
    const [oldest] = effects;
    if (effects.length >= SOUND_LIMITS.effects) endEffects((effect) => effect === oldest);
    const effect: Effect = { playId: newId(), soundId: row.id, at, sounding: true, timer: null };
    effect.timer = setTimeout(() => {
      effect.sounding = false;
      effect.timer = setTimeout(() => {
        endEffects((other) => other === effect);
        changed('soon');
      }, EFFECT_GRACE_MS);
      changed('soon');
    }, Math.max(0, at + (lengthOf(row) ?? 0) - now()));
    effects.push(effect);
  }

  function play(actor: Actor, soundId: string, at: number): Result {
    const row = rowOf(soundId);
    if (now() - at > SOUND_LIMITS.lateMs) return no('late');
    if (row.group !== 'effect' && playing().some((p) => p.soundId === soundId && p.state !== 'failed')) return OK;
    if (files.isMissing(row.source)) return no('file-missing');
    // What this one takes the place of does not count.
    const others = playing().filter((p) => p.group === 'ambience' && p.soundId !== soundId &&
      !(isVideo(row) && p === video));
    if (row.group === 'ambience' && others.length >= SOUND_LIMITS.ambience) return no('ambience-full');
    const problem = problemWith(row, actor);
    if (problem) return no(problem);
    if (row.group === 'effect') {
      playEffect(row, Math.min(at, now()));
    } else {
      endSound(soundId); // one that failed
      // Music from a file takes over from a video. A video waits until it really plays.
      if (row.group === 'music' && !isVideo(row) && video?.group === 'music') end(video);
      start(row);
      kept = [];
      stopped = false;
    }
    changed();
    return OK;
  }

  function stopAll(): Result {
    const plays = playing();
    if (plays.length === 0 && effects.length === 0) return OK;
    if (plays.length > 0) {
      kept = plays.map(asKept);
    }
    endAll();
    stopped = true;
    changed();
    return OK;
  }

  /** What Bring back would start. Leaves out sounds that were deleted or changed since. */
  const keptRows = (): { row: SoundRow; from: number }[] => kept.flatMap(({ soundId, group, from }) => {
    const row = rows.get(soundId);
    return row?.group === group && !files.isMissing(row.source) ? [{ row, from }] : [];
  });

  function bringBack(actor: Actor): Result {
    const back = keptRows();
    if (back.length === 0) return no('stale');
    const problems = back.map(({ row }) => problemWith(row, actor));
    const [problem] = problems;
    if (problem && !problems.includes(null)) return no(problem);
    leaveNarrowLaptop();
    for (const { row, from } of back) start(row, from);
    kept = [];
    stopped = false;
    changed();
    return OK;
  }

  const asKept = (play: Play): PlayingSound => ({ soundId: play.soundId, group: play.group, from: positionOf(play) });

  function snapshot(): Mix {
    const film = video?.group === 'music' ? video : null;
    // While a video has not begun, the music before it is what is heard.
    const now = film?.state === 'playing' ? film : music ?? film;
    return {
      music: now && asKept(now),
      ambience: playing().filter(({ group }) => group === 'ambience').map(asKept),
      volumes: { music: settings.volumes.music, ambience: settings.volumes.ambience },
    };
  }

  function mix(actor: Actor, wanted: SceneSound | Mix): ReturnType<SoundDesk['mix']> {
    telling = false;
    try {
      return changeTo(actor, 'volumes' in wanted ? wanted : asMix(wanted));
    } finally {
      telling = true;
    }
  }
  const asMix = ({ musicId, ambienceIds, musicVolume, ambienceVolume }: SceneSound): Mix => ({
    music: musicId === null ? null : { soundId: musicId, group: 'music', from: 0 },
    ambience: ambienceIds.map((soundId) => ({ soundId, group: 'ambience', from: 0 })),
    volumes: { music: musicVolume, ambience: ambienceVolume },
  });

  function changeTo(actor: Actor, next: Mix): ReturnType<SoundDesk['mix']> {
    const wanted = [...(next.music ? [next.music] : []), ...next.ambience];
    const goesOn = (soundId: string): boolean => playing().some((p) => p.soundId === soundId && p.state !== 'failed');
    const found = wanted.flatMap(({ soundId, group, from }) => {
      const row = rows.get(soundId);
      return row?.group === group && (goesOn(soundId) || !files.isMissing(row.source)) ? [{ row, from }] : [];
    });
    const missing = wanted.length - found.length;
    if (found.filter(({ row }) => isVideo(row)).length > 1) return { sound: 'two-videos', missing };
    const isNew = found.filter(({ row }) => !goesOn(row.id));
    // The video last, since asking for it takes the laptop.
    for (const { row } of isNew.toSorted((a, b) => Number(isVideo(a.row)) - Number(isVideo(b.row)))) {
      const problem = problemWith(row, actor);
      if (problem) return { sound: problem, missing };
    }
    const groups = ['music', 'ambience'] as const;
    if (groups.some((group) => settings.volumes[group] !== next.volumes[group])) {
      try {
        save((sql) => groups.forEach((group) => library.setGroupVolume(sql, group, next.volumes[group])));
      } catch (error) {
        if (!(error instanceof SaveFailed)) throw error;
        return { sound: 'save-failed', missing };
      }
    }
    const stays = new Set(found.filter(({ row }) => goesOn(row.id)).map(({ row }) => row.id));
    // The music before a video plays until the video does, as after a tap on it.
    const waitsForVideo = found.some(({ row }) => row.group === 'music' && isVideo(row) &&
      !(video?.soundId === row.id && video.state === 'playing'));
    for (const play of playing()) {
      if (!stays.has(play.soundId) && !(play === music && waitsForVideo)) end(play);
    }
    for (const { row, from } of isNew) start(row, from);
    kept = [];
    stopped = false;
    for (const group of groups) tellVolumeOf(group);
    changed();
    return { sound: 'changed', missing };
  }

  function playVideoAgain(actor: Actor): Result {
    if (!video) return no('unknown-sound');
    const row = rowOf(video.soundId);
    const problem = problemWith(row, actor);
    if (problem) return no(problem);
    start(row, positionOf(video));
    changed();
    return OK;
  }

  // ---- Reports of the devices

  function setState(play: Play, { state, why }: ItemStatus): boolean {
    const isNew = play.state !== state || play.why !== why;
    if (!play.begun && !isVideo(rowOf(play.soundId))) {
      // After a wait for a tap, the output begins where the sound has got to by then.
      if (play.state === 'blocked' && state !== 'blocked') moveTo(play, positionOf(play));
      // Loading took a while, and the sound began only now.
      if (state === 'playing') moveTo(play, play.from);
    }
    if (state === 'playing') play.begun = true;
    play.state = state;
    play.why = why;
    return isNew;
  }

  function report(actor: Actor, status: SoundStatus): Result {
    const device = devices.get(actor.connId);
    if (!device) return OK;
    let isNew = device.ready !== status.ready;
    device.ready = status.ready; // also of a device that may be chosen later
    if (device.role === 'dm') {
      isNew ||= wide.has(device.clientId) !== status.hasRoom;
      if (status.hasRoom) wide.add(device.clientId);
      else wide.delete(device.clientId);
    } else {
      isNew &&= deviceFor(null) === device;
    }
    if (deviceFor(soundsOn) === device) {
      for (const item of status.items) {
        const play = [music, ...ambience].find((p) => p?.playId === item.playId);
        if (play && setState(play, item)) isNew = true;
      }
    }
    if (video && video.playId === status.video?.playId && deviceFor(placeOf(rowOf(video.soundId))) === device) {
      video.from = status.video.atMs;
      video.at = now();
      if (setState(video, status.video)) isNew = true;
      if (status.video.ended) {
        end(video);
        isNew = true;
      } else if (video.group === 'music' && status.video.state === 'playing' && music) {
        end(music);
        isNew = true;
      }
    }
    if (isNew) changed('soon');
    return OK;
  }

  // ---- Changes to the library

  function saved(work: (sql: DatabaseSync) => void): Result {
    save(work);
    changed();
    return OK;
  }

  function setVolume(group: SoundGroup, volume: number): Result {
    save((sql) => library.setGroupVolume(sql, group, volume));
    tellVolumeOf(group);
    changed();
    return OK;
  }
  /** The table must not notice that a video plays on the laptop. It is told when it next plays this group. */
  function tellVolumeOf(group: SoundGroup): void {
    if (soundsOn === null && !(video?.group === group && laptopPlays())) tellVolume(group);
  }

  function setOnTable(actor: Actor, soundId: string, on: boolean): Result {
    const { source } = rowOf(soundId);
    const isMoving = video?.soundId === soundId && source.kind === 'youtube' && source.onTable !== on;
    const next = isMoving && !on ? findLaptop(actor.connId) : undefined;
    save((sql) => library.setOnTable(sql, soundId, on));
    if (video && isMoving) {
      startAgain([video]);
      // Without a laptop it waits for one: players must not go on seeing it.
      if (next) laptop = next.clientId;
      else if (!on) leaveNarrowLaptop();
    }
    changed();
    return OK;
  }

  function edit(cmd: Extract<SoundCommand, { name: 'sound.edit' }>): Result {
    const { group } = rowOf(cmd.soundId);
    save((sql) => library.editSound(sql, cmd.soundId, { name: cmd.text, group: cmd.group, tags: cmd.tags }));
    if (group !== cmd.group) endSound(cmd.soundId);
    changed();
    return OK;
  }

  function setLoop(soundId: string, loop: boolean): Result {
    const plays = playing().filter((p) => p.soundId === soundId).map((p) => ({ p, position: positionOf(p) }));
    save((sql) => library.setLoop(sql, soundId, loop));
    for (const { p, position } of plays) moveTo(p, position);
    changed();
    return OK;
  }

  function remove(soundId: string): Result {
    save((sql) => library.deleteSound(sql, soundId));
    endSound(soundId);
    byAddress.delete(addresses.get(soundId) ?? '');
    addresses.delete(soundId);
    changed();
    return OK;
  }

  /** Adds and switches in one step, so a second device that asks for the same changes nothing more. */
  function changePacks(work: (sql: DatabaseSync) => Added): Result {
    const before = info.library;
    const { added, notAdded } = save(work);
    if (info.library !== before) changed();
    return added === 0 && notAdded > 0 ? no('limit') : { ok: true, added, notAdded };
  }
  const isOn = (packId: string): boolean => packStates.some(({ id, on }) => id === packId && on);

  function switchPack(packId: string, on: boolean): Result {
    if (!SOUND_PACKS.some(({ id }) => id === packId)) return no('not-allowed');
    return changePacks((sql) => library.switchPack(sql, packId, on));
  }

  /** Null: into all packs that are on. */
  function putBack(packId: string | null): Result {
    if (packId !== null && !isOn(packId)) return no('not-allowed');
    const wanted = packId === null ? SOUND_PACKS.map(({ id }) => id).filter(isOn) : [packId];
    return changePacks((sql) => library.putBack(sql, wanted));
  }

  async function addVideo(
    { url, text, group, tags, onTable }: Extract<SoundCommand, { name: 'sound.youtube' }>,
  ): Promise<Result> {
    const videoId = parseYouTubeId(url);
    if (videoId === null) return no('bad-link');
    if (rows.size >= SOUND_LIMITS.sounds) return no('limit');
    const verdict = await o.checkVideo(videoId);
    if (verdict === 'no-embed') return no('video-no-embed');
    if (verdict === 'gone') return no('video-gone');
    if (o.isBusy()) return no('busy');
    const id = add({ name: text, group, tags, source: { kind: 'youtube', videoId, onTable } });
    return verdict === 'ok' ? { ok: true, id } : { ok: true, id, unchecked: true };
  }

  function add(sound: NewSound): string {
    const id = save((sql) => library.addSound(sql, sound));
    changed();
    return id;
  }

  function run(actor: Actor, cmd: SoundCommand): Result | Promise<Result> {
    if (cmd.name === 'sound.status') return report(actor, cmd.status);
    if (o.isBusy()) return no('busy');
    switch (cmd.name) {
      case 'sound.play': return play(actor, cmd.soundId, cmd.at);
      case 'sound.stop': {
        const found = playing().find((p) => p.playId === cmd.playId);
        if (!found) return OK;
        end(found);
        changed();
        return OK;
      }
      case 'sound.stopEffects':
        if (effects.length === 0) return OK;
        endEffects();
        changed();
        return OK;
      case 'sound.stopAll': return stopAll();
      case 'sound.back': return bringBack(actor);
      case 'sound.again': return playVideoAgain(actor);
      case 'sound.output': return setOutput(actor, cmd.to);
      case 'sound.laptop': return playVideosHere(actor);
      case 'sound.volume': return setVolume(cmd.group, cmd.volume);
      case 'sound.corner': return saved((sql) => library.setCorner(sql, cmd.corner));
      case 'sound.edit': return edit(cmd);
      case 'sound.own': return saved((sql) => library.setOwnVolume(sql, cmd.soundId, cmd.volume));
      case 'sound.loop': return setLoop(cmd.soundId, cmd.loop);
      case 'sound.quick': return saved((sql) => library.setQuick(sql, cmd.soundId, cmd.on));
      case 'sound.onTable': return setOnTable(actor, cmd.soundId, cmd.on);
      case 'sound.delete': return remove(cmd.soundId);
      case 'sound.pack': return switchPack(cmd.packId, cmd.on);
      case 'sound.putBack': return putBack(cmd.packId);
      case 'sound.youtube': return addVideo(cmd);
    }
  }

  // ---- Views

  function outItem(play: Play): OutItem {
    const row = rowOf(play.soundId);
    return {
      playId: play.playId, url: addressOf(row.id), volume: row.volume, loop: loops(row),
      durationMs: lengthOf(row) ?? 0, atMs: Math.round(positionOf(play)),
    };
  }

  function outVideo(play: Play): SoundOut['video'] {
    const row = rowOf(play.soundId);
    const { source, group, volume } = row;
    if (source.kind !== 'youtube' || group === 'effect') return null; // no effect is a video
    return {
      playId: play.playId, videoId: source.videoId, group, volume, loop: loops(row),
      atMs: Math.round(positionOf(play)), corner: settings.corner,
    };
  }

  function out(role: Actor['role'], hasSounds: boolean, hasVideo: boolean): SoundOut {
    const quick = [...rows.values()].filter((row) => row.quick !== null && !files.isMissing(row.source));
    return {
      volumes: { ...(role === 'table' ? tableVolumes : settings.volumes) },
      music: hasSounds && music ? outItem(music) : null,
      ambience: hasSounds ? ambience.map(outItem) : [],
      effects: !hasSounds ? [] : effects.map(({ playId, soundId, at }) => ({
        playId, url: addressOf(soundId), volume: rowOf(soundId).volume, ageMs: Math.round(Math.max(0, now() - at)),
      })),
      video: hasVideo && video ? outVideo(video) : null,
      warm: hasSounds && role === 'dm' ? quick.map((row) => addressOf(row.id)) : [],
    };
  }

  const tableOut: SoundDesk['tableOut'] = () =>
    ({ clientId: table?.clientId ?? null, out: out('table', soundsOn === null, !laptopPlays()) });
  function isTableOutput(connId: string): boolean {
    const device = devices.get(connId);
    return device?.role === 'table' && device.clientId === table?.clientId;
  }

  function playingRow(play: Play): PlayingRow {
    const row = rowOf(play.soundId);
    const output = stateOf(placeOf(row));
    const state = output === 'away' ? 'waiting' : output === 'blocked' ? 'blocked' : play.state;
    return {
      playId: play.playId, soundId: row.id, name: row.name, state, why: output === 'ready' ? play.why : null,
    };
  }

  function videoRow(play: Play): DmSound['video'] {
    if (play.group === 'effect') return null;
    const { corner } = settings;
    const onTable = isAtTable(play);
    return {
      ...playingRow(play), group: play.group, onTable, corner, area: onTable ? o.videoArea(corner) : null,
    };
  }

  function outputsFor({ clientId }: Actor): DmSound['outputs'] {
    const plays = laptopPlays() ? deviceFor(laptop) : findLaptop();
    return {
      sounds: {
        where: soundsOn === null ? 'table' : soundsOn === clientId ? 'here' : 'other', state: stateOf(soundsOn),
      },
      table: stateOf(null),
      laptop: {
        where: !plays ? 'none' : plays.clientId === clientId ? 'here' : 'other', ready: plays?.ready ?? false,
      },
    };
  }

  /** Null if this DM device is not an output. */
  function dmOut({ connId }: Actor): SoundOut | null {
    const [sounds, videos] = [deviceFor(soundsOn)?.connId === connId, deviceFor(laptop)?.connId === connId];
    return sounds || videos ? out('dm', sounds, videos && laptopPlays()) : null;
  }
  function outFor(actor: Actor): SoundOut {
    if (actor.role === 'table') return isTableOutput(actor.connId) ? tableOut().out : silentOut();
    return dmOut(actor) ?? silentOut();
  }

  load();
  files.onMissing(() => {
    describe();
    changed('soon');
  });

  return {
    run, outFor, tableOut, isTableOutput, add, snapshot, mix,
    joined({ connId, clientId, role }, address) {
      const isFree = !tableIsHere() && tableAway === null;
      const device: Device = { connId, clientId, role, address, ready: false };
      devices.set(connId, device);
      if (role !== 'table') return;
      const isBack = clientId === table?.clientId;
      // A restarted table computer has a new client id, but the same address.
      if (isBack || isFree || (!tableIsHere() && address === table?.address)) setTable(device);
    },
    left(connId) {
      const device = devices.get(connId);
      devices.delete(connId);
      if (device?.role !== 'table' || device.clientId !== table?.clientId || tableIsHere()) return;
      handover = setTimeout(() => {
        const restarted = [...devices.values()].find((d) => d.role === 'table' && d.address === device.address);
        if (!restarted) return;
        setTable(restarted);
        changed('soon');
      }, SAME_ADDRESS_MS);
      tableAway = setTimeout(() => {
        chooseTable();
        changed('soon');
      }, TABLE_AWAY_MS);
    },
    dmPart(actor) {
      const quick = [...rows.values()].flatMap(({ id, name, source, quick: place }) =>
        (place === null ? [] : [{ place, id, name, missing: files.isMissing(source) }]));
      return {
        library: info.library, quick: quick.sort((a, b) => a.place - b.place),
        volumes: { ...settings.volumes },
        music: music && playingRow(music), ambience: ambience.map(playingRow),
        video: video && videoRow(video),
        effects: [...new Set(effects.filter((e) => e.sounding).map((e) => e.soundId))],
        stopped, canBringBack: keptRows().length > 0,
        packs: packStates, librarySize: rows.size,
        outputs: outputsFor(actor), out: dmOut(actor),
      };
    },
    library: () => info,
    interrupt(by) {
      if (by === 'fit') {
        if (!video || !isAtTable(video)) return;
        end(video);
      } else {
        endAll();
        kept = [];
        stopped = false;
      }
      changed();
    },
    reload() {
      endAll();
      kept = [];
      stopped = false;
      addresses.clear();
      byAddress.clear();
      load();
    },
    byAddress: (address) => rows.get(byAddress.get(address) ?? '')?.source ?? null,
    byId: (soundId) => rows.get(soundId)?.source ?? null,
    onChange(listener) {
      listeners.push(listener);
    },
    close() {
      endAll();
      stopWaiting();
    },
  };
}
