/**
 * A stand-in for the sound part of the server: it plays nothing, but answers every sound command, puts
 * its state into the DM's views and serves the library. All else goes to the real server.
 */
import type { Page, Route, WebSocketRoute } from 'playwright';
import type {
  ClientMessage, Command, CommandName, DmSound, DmView, ErrorCode, PlayingRow, Result, ServerMessage, SoundInfo, SoundOut,
} from '../../src/shared/protocol.ts';
import { SOUND_PACKS } from '../../src/shared/sound-packs.ts';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;

export function sound(id: string, name: string, more: Partial<SoundInfo> = {}): SoundInfo {
  return {
    id, name, group: 'music', tags: [], durationMs: 2 * MINUTE, videoId: null, onTable: false, volume: 100, loop: true, quick: null,
    missing: false, pack: null, ...more,
  };
}

export const silent = (): SoundOut =>
  ({ volumes: { music: 50, ambience: 40, effect: 60 }, music: null, ambience: [], effects: [], video: null, warm: [] });

export interface SoundFake {
  /** Change these, then `push`. */
  sounds: SoundInfo[];
  sound: DmSound;
  /** The built-in sounds, each with its pack. */
  catalogue: SoundInfo[];
  /** Which packs are on. `push` puts them into the view. */
  readonly packsOn: Set<string>;
  /** Those that were on before, besides the ones that are on. */
  readonly packsFilled: Set<string>;
  /** By pack, how many files are missing. */
  readonly filesMissing: Map<string, number>;
  /** How many sounds the library takes. */
  room: number;
  /** Anything else in the view that a test needs different. */
  patch: ((view: DmView) => void) | null;
  readonly commands: Command[];
  /** Uploads as they came: the query and the size. */
  readonly uploads: { name: string | null; group: string | null; tags: string | null; bytes: number }[];
  /** The answers to the next uploads. After them, every upload is taken. */
  readonly answers: ((route: Route) => Promise<void>)[];
  listAnswer: ((route: Route) => Promise<void>) | null;
  /** How many times the library was fetched. */
  fetched: number;
  push(): void;
  /** The library has changed: a new version, and a view that says so. */
  changed(): void;
  failNext(name: CommandName, error: ErrorCode): void;
  /** Commands of this name are never answered. */
  swallow(name: CommandName): void;
  /** The next command of this name waits for this. */
  hold(name: CommandName, until: Promise<void>): void;
  down(): void;
  up(): void;
  sent<N extends CommandName>(name: N): Extract<Command, { name: N }>[];
}

const row = (s: SoundInfo, playId: string): PlayingRow =>
  ({ playId, soundId: s.id, name: s.name, state: 'playing', why: null });

/** Call before the page is loaded. */
export async function fakeSound(page: Page, sounds: SoundInfo[] = []): Promise<SoundFake> {
  const failures = new Map<CommandName, ErrorCode>();
  const swallowed = new Set<CommandName>();
  const held = new Map<CommandName, Promise<void>>();
  const open = new Set<() => void>();
  let latest: Extract<ServerMessage, { t: 'view' }> | null = null;
  let toPage: ((message: ServerMessage) => void) | null = null;
  let isDown = false;
  let nextId = 1;
  let back: Pick<DmSound, 'music' | 'ambience' | 'video'> | null = null;

  const fake: SoundFake = {
    sounds,
    sound: {
      library: 'v1', quick: [], volumes: { music: 50, ambience: 40, effect: 60 }, music: null, ambience: [], video: null,
      effects: [], stopped: false, canBringBack: false, packs: [], librarySize: 0,
      outputs: { sounds: { where: 'table', state: 'ready' }, table: 'ready', laptop: { where: 'other', ready: true } }, out: null,
    },
    catalogue: [], packsOn: new Set(), packsFilled: new Set(), filesMissing: new Map(), room: 500, patch: null, commands: [], uploads: [], answers: [], listAnswer: null, fetched: 0,
    push() {
      if (!latest || latest.view.role !== 'dm') return;
      fake.sound.quick = fake.sounds.filter((s) => s.quick !== null)
        .map((s) => ({ place: s.quick ?? 0, id: s.id, name: s.name, missing: s.missing }));
      fake.sound.librarySize = fake.sounds.length;
      fake.sound.packs = SOUND_PACKS.map(({ id }) => {
        const own = fake.sounds.filter(({ pack }) => pack === id);
        return {
          id, on: fake.packsOn.has(id), filled: fake.packsOn.has(id) || fake.packsFilled.has(id), total: fake.catalogue.filter(({ pack }) => pack === id).length, inLibrary: own.length,
          filesMissing: fake.filesMissing.get(id) ?? 0, quickCount: own.filter(({ quick }) => quick !== null).length,
        };
      });
      const message = structuredClone(latest);
      if (message.view.role !== 'dm') return;
      message.view.sound = structuredClone(fake.sound);
      fake.patch?.(message.view);
      toPage?.(message);
    },
    changed() {
      fake.sound.library = `v${(nextId += 1)}`;
      fake.push();
    },
    failNext: (name, error) => void failures.set(name, error),
    swallow: (name) => void swallowed.add(name),
    hold: (name, until) => void held.set(name, until),
    down() {
      isDown = true;
      for (const cut of [...open]) cut();
    },
    up() {
      isDown = false;
    },
    sent: <N extends CommandName>(name: N) =>
      fake.commands.filter((c): c is Extract<Command, { name: N }> => c.name === name),
  };

  const stopSound = (id: string): void => {
    const now = fake.sound;
    if (now.music?.soundId === id) now.music = null;
    if (now.video?.soundId === id) now.video = null;
    now.ambience = now.ambience.filter((r) => r.soundId !== id);
    now.effects = now.effects.filter((e) => e !== id);
  };

  function play(id: string): Result {
    const now = fake.sound;
    const wanted = fake.sounds.find((s) => s.id === id);
    if (!wanted) return { ok: false, error: 'unknown-sound' };
    if (wanted.group !== 'effect') now.stopped = now.canBringBack = false;
    if ([now.music, now.video, ...now.ambience].some((r) => r?.soundId === id && r.state === 'failed')) stopSound(id);
    const playing = row(wanted, `play-${(nextId += 1)}`);
    if (wanted.videoId !== null && wanted.group !== 'effect') {
      now.video = { ...playing, state: 'starting', group: wanted.group, onTable: wanted.onTable, corner: 'bottom-right', area: null };
    } else if (wanted.group === 'music') now.music = playing;
    else if (wanted.group === 'effect') now.effects = [...now.effects.filter((e) => e !== id), id];
    else if (now.ambience.length >= 6) return { ok: false, error: 'ambience-full' };
    else now.ambience = [...now.ambience, playing];
    return { ok: true };
  }

  /** As the server does it: all that fit, or 'limit'. */
  function fillPacks(packIds: readonly string[]): Result {
    const missing = fake.catalogue.filter(({ id, pack }) => packIds.includes(pack ?? '') && !fake.sounds.some((s) => s.id === id));
    const added = missing.slice(0, Math.max(0, fake.room - fake.sounds.length));
    if (added.length === 0 && missing.length > 0) return { ok: false, error: 'limit' };
    fake.sounds = [...fake.sounds, ...added];
    fake.sound.library = `v${(nextId += 1)}`;
    return { ok: true, added: added.length, notAdded: missing.length - added.length };
  }

  function run(cmd: Command): Result {
    const now = fake.sound;
    const edit = (id: string, change: Partial<SoundInfo>): Result => {
      fake.sounds = fake.sounds.map((s) => (s.id === id ? { ...s, ...change } : s));
      now.library = `v${(nextId += 1)}`;
      return { ok: true };
    };
    switch (cmd.name) {
      case 'sound.play': return play(cmd.soundId);
      case 'sound.stop':
        for (const r of [now.music, now.video, ...now.ambience]) if (r?.playId === cmd.playId) stopSound(r.soundId);
        return { ok: true };
      case 'sound.stopEffects':
        now.effects = [];
        return { ok: true };
      case 'sound.stopAll':
        back = { music: now.music, ambience: now.ambience, video: now.video };
        Object.assign(now, { music: null, ambience: [], video: null, effects: [], stopped: true });
        now.canBringBack = back.music !== null || back.ambience.length > 0 || back.video !== null;
        return { ok: true };
      case 'sound.back':
        Object.assign(now, back, { stopped: false, canBringBack: false });
        return { ok: true };
      case 'sound.volume':
        now.volumes[cmd.group] = cmd.volume;
        return { ok: true };
      case 'sound.output':
        now.outputs.sounds = { where: cmd.to, state: 'ready' };
        now.out = cmd.to === 'here' ? silent() : null;
        return { ok: true };
      case 'sound.laptop':
        now.outputs.laptop = { where: 'here', ready: true };
        now.out = silent();
        return { ok: true };
      case 'sound.onTable':
        if (now.video?.soundId === cmd.soundId) Object.assign(now.video, { onTable: cmd.on, state: 'starting', why: null });
        return edit(cmd.soundId, { onTable: cmd.on });
      case 'sound.again':
        if (now.video) Object.assign(now.video, { state: 'starting', why: null });
        return { ok: true };
      case 'sound.corner':
        if (now.video) now.video.corner = cmd.corner;
        return { ok: true };
      case 'sound.edit':
        if (fake.sounds.find((s) => s.id === cmd.soundId)?.group !== cmd.group) stopSound(cmd.soundId);
        return edit(cmd.soundId, { name: cmd.text, group: cmd.group, tags: cmd.tags });
      case 'sound.own': return edit(cmd.soundId, { volume: cmd.volume });
      case 'sound.loop': return edit(cmd.soundId, { loop: cmd.loop });
      case 'sound.quick': {
        const used = new Set(fake.sounds.map((s) => s.quick));
        const free = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((place) => !used.has(place));
        if (cmd.on && free === undefined) return { ok: false, error: 'quick-full' };
        return edit(cmd.soundId, { quick: cmd.on ? free ?? null : null });
      }
      case 'sound.delete':
        stopSound(cmd.soundId);
        fake.sounds = fake.sounds.filter((s) => s.id !== cmd.soundId);
        now.library = `v${(nextId += 1)}`;
        return { ok: true };
      case 'sound.youtube': {
        const id = `video-${(nextId += 1)}`;
        fake.sounds = [...fake.sounds, sound(id, cmd.text, { group: cmd.group, tags: cmd.tags, durationMs: null, videoId: 'M7lc1UVf-VE', onTable: cmd.onTable })];
        now.library = `v${(nextId += 1)}`;
        return { ok: true, id };
      }
      case 'sound.pack': {
        now.library = `v${(nextId += 1)}`;
        if (fake.packsOn.has(cmd.packId)) fake.packsFilled.add(cmd.packId);
        const result: Result = cmd.on && !fake.packsFilled.has(cmd.packId) ? fillPacks([cmd.packId]) : { ok: true, added: 0, notAdded: 0 };
        if (cmd.on && result.ok) fake.packsOn.add(cmd.packId);
        if (!cmd.on) fake.packsOn.delete(cmd.packId);
        return result;
      }
      case 'sound.putBack': return fillPacks(cmd.packId === null ? [...fake.packsOn] : [cmd.packId]);
      default: return { ok: true };
    }
  }

  await page.routeWebSocket(/\/ws\?/, (socket: WebSocketRoute) => {
    if (isDown) {
      void socket.close();
      return;
    }
    const server = socket.connectToServer();
    const cut = (): void => {
      open.delete(cut);
      void socket.close();
      void server.close();
    };
    open.add(cut);
    toPage = (message) => socket.send(JSON.stringify(message));
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.t !== 'view') {
        socket.send(data);
        return;
      }
      latest = message;
      fake.push();
    });
    socket.onMessage(async (data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      fake.commands.push(cmd);
      if (swallowed.has(cmd.name)) return;
      const wait = held.get(cmd.name);
      held.delete(cmd.name);
      if (wait) await wait;
      const error = failures.get(cmd.name);
      if (!error && !cmd.name.startsWith('sound.')) {
        server.send(data);
        return;
      }
      failures.delete(cmd.name);
      const result: Result = error ? { ok: false, error } : run(cmd);
      // As the real server does: the view first, then the answer.
      if (result.ok) fake.push();
      toPage?.({ t: 'result', id, result });
    });
  });

  await page.route('**/api/sounds', async (route) => {
    fake.fetched += 1;
    if (fake.listAnswer) await fake.listAnswer(route);
    else await route.fulfill({ json: { library: fake.sound.library, sounds: fake.sounds } });
  });
  await page.route('**/api/sounds?*', async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const answer = fake.answers.shift();
    fake.uploads.push({
      name: query.get('name'), group: query.get('group'), tags: query.get('tags'),
      bytes: route.request().postDataBuffer()?.length ?? 0,
    });
    if (answer) {
      await answer(route);
      return;
    }
    const id = `file-${(nextId += 1)}`;
    const group = query.get('group');
    fake.sounds = [...fake.sounds, sound(id, query.get('name') ?? '', {
      group: group === 'effect' || group === 'ambience' ? group : 'music', tags: (query.get('tags') ?? '').split(',').filter(Boolean),
    })];
    fake.changed();
    await route.fulfill({ json: { soundId: id } });
  });
  return fake;
}
