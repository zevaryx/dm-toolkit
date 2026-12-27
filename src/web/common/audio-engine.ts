/**
 * Makes the sound of files: music, ambience and effects. It is given the whole state each time and
 * brings what is heard in line with it.
 */
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { ItemStatus, OutItem, SoundGroup, SoundOut, Volumes } from '../../shared/protocol.ts';
import { gainOf, playBuffer, playFile } from './audio-voices.ts';
import type { Voice } from './audio-voices.ts';
import { createEffectStore } from './effect-store.ts';
import type { EffectStore } from './effect-store.ts';
import { createElementPool } from './element-pool.ts';
import type { ElementPool } from './element-pool.ts';
import { createFader } from './fader.ts';
import type { Fader } from './fader.ts';

export { gainOf } from './audio-voices.ts';
export { loopPoints } from './loop-points.ts';

/** In seconds. */
export const FADE = { music: 3, ambience: 1, leave: 1, volume: 0.2, away: 3 } as const;
/** An output that cannot hear the server falls silent, because nobody could stop it. */
export const SILENT_AFTER_MS = 60_000;
const UNLOCK_MS = 500;
/** Longer sounds play from an <audio> element, since decoded they would fill the memory. */
const DECODED_UP_TO_MS = 60_000;
const DOWNLOADS = 2;
const RETRY_MS = 3000;
const RETRIES = 3;
/** The old music plays on while the new one loads, but no longer than this. */
const OLD_MUSIC_MS = 10_000;
/** For what was stopped while this output was silent. */
const CUT_S = 0.05;

/** What the engine needs from the browser. Tests pass their own. */
export interface AudioEnv {
  context(): AudioContext;
  element(): HTMLAudioElement;
  /** Rejects with `FileRefused` if the server answers with an error. */
  fetch(url: string, signal: AbortSignal): Promise<ArrayBuffer>;
  objectUrl(bytes: ArrayBuffer): string;
  freeUrl(url: string): void;
  /** Returns a function that cancels the timer. */
  after(ms: number, run: () => void): () => void;
  now(): number;
}

export class FileRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`The sound was refused with status ${status}`);
    this.status = status;
  }
}

export interface Engine {
  unlock(): Promise<boolean>;
  ready(): boolean;
  /** Null: silence. `videoTakesOver`: a video has replaced the music. */
  update(out: SoundOut | null, lateMs: number, videoTakesOver: boolean): void;
  /** The server was last heard this long ago. Null: it is back, and an update follows. */
  lost(sinceMs: number | null): void;
  items(): ItemStatus[];
  audio(): AudioContext | null;
}

export function browserEnv(): AudioEnv {
  return {
    context() {
      // Lets an iPhone play with its silent switch on.
      const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
      if (audioSession) audioSession.type = 'playback';
      return new AudioContext();
    },
    element: () => new Audio(),
    async fetch(url, signal) {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new FileRefused(response.status);
      return response.arrayBuffer();
    },
    objectUrl: (bytes) => URL.createObjectURL(new Blob([bytes])),
    freeUrl: (url) => URL.revokeObjectURL(url),
    after(ms, run) {
      const timer = window.setTimeout(run, ms);
      return () => window.clearTimeout(timer);
    },
    now: () => performance.now(),
  };
}

/** One piece of music or one ambience sound. */
interface Item {
  readonly group: 'music' | 'ambience';
  out: OutItem;
  /** When `out.atMs` was true. */
  atTime: number;
  state: 'starting' | 'playing' | 'blocked' | 'failed';
  why: ItemStatus['why'];
  voice: Voice | null;
  /** Set once it has begun to load. */
  load: AbortController | null;
  retries: number;
  /** The browser would not play it without a tap. */
  wasRefused: boolean;
  /** Waiting to be fetched again, or given up after too many tries. */
  isUnreachable: boolean;
  cancelRetry: (() => void) | null;
}

interface Graph {
  context: AudioContext;
  master: Fader;
  groups: Record<SoundGroup, { node: GainNode; fader: Fader }>;
  pool: ElementPool;
  effects: EffectStore;
}

const GROUPS: readonly SoundGroup[] = ['music', 'ambience', 'effect'];

function makeGraph(env: AudioEnv, volumes: Volumes | null): Graph {
  const context = env.context();
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  limiter.connect(context.destination);
  const master = context.createGain();
  master.connect(limiter);
  const group = (name: SoundGroup): Graph['groups'][SoundGroup] => {
    const node = context.createGain();
    node.connect(master);
    return { node, fader: createFader(node.gain, context, gainOf(volumes?.[name] ?? 0)) };
  };
  return {
    context,
    master: createFader(master.gain, context, 1),
    groups: { music: group('music'), ambience: group('ambience'), effect: group('effect') },
    pool: createElementPool(env, context),
    effects: createEffectStore(async (url, signal) => context.decodeAudioData(await env.fetch(url, signal))),
  };
}

export function createEngine(env: AudioEnv, onChange: () => void): Engine {
  let graph: Graph | null = null;
  /** Null until the first state is known. */
  let volumes: Volumes | null = null;
  let warm: readonly string[] = [];
  let music: Item | null = null;
  /** The music before, which is heard until the new one is. */
  let oldMusic: Item | null = null;
  let cancelOldMusic: (() => void) | null = null;
  const ambience = new Map<string, Item>();
  /** Every effect of the newest state. Null: not heard, or no longer. */
  const effects = new Map<string, Voice | null>();
  const queue: Item[] = [];
  let downloads = 0;
  /** When the server was last heard, while it cannot be. */
  let heardAt: number | null = null;
  let wasReady = false;

  const isReady = (): boolean => graph?.context.state === 'running';
  const items = (): Item[] => [...(music ? [music] : []), ...ambience.values()];

  const isAllowed = (): boolean => isReady() && items().every(({ state }) => state !== 'blocked');

  function setState(item: Item, state: Item['state'], why: Item['why'] = null): void {
    if (item.state === state && item.why === why) return;
    item.state = state;
    item.why = why;
    onChange();
  }

  function fail(item: Item, why: Item['why']): void {
    item.voice?.leave(0);
    item.voice = null;
    setState(item, 'failed', why);
  }

  function leaveOldMusic(seconds: number): void {
    cancelOldMusic?.();
    cancelOldMusic = null;
    if (oldMusic) end(oldMusic, seconds);
    oldMusic = null;
  }

  function stopLoading(item: Item): void {
    item.load?.abort();
    item.cancelRetry?.();
    item.cancelRetry = null;
    const waiting = queue.indexOf(item);
    if (waiting >= 0) queue.splice(waiting, 1);
  }

  function end(item: Item, seconds: number): void {
    stopLoading(item);
    item.voice?.leave(seconds);
    item.voice = null;
  }

  // ---- Loading

  function enqueue(item: Item): void {
    stopLoading(item);
    item.load = new AbortController();
    if (item.group === 'music') queue.unshift(item);
    else queue.push(item);
    fetchNext();
  }

  function fetchNext(): void {
    while (downloads < DOWNLOADS) {
      const item = queue.shift();
      if (!item?.load) return;
      downloads += 1;
      void fetchItem(item, item.load.signal);
    }
  }

  async function fetchItem(item: Item, signal: AbortSignal): Promise<void> {
    let bytes: ArrayBuffer;
    try {
      bytes = await env.fetch(item.out.url, signal);
    } catch (error) {
      if (!signal.aborted) couldNotFetch(item, error);
      return;
    } finally {
      downloads -= 1;
      fetchNext();
    }
    if (!signal.aborted) await begin(item, bytes, signal);
  }

  function couldNotFetch(item: Item, error: unknown): void {
    if (error instanceof FileRefused && (error.status === 404 || error.status === 410)) {
      return fail(item, 'missing');
    }
    item.isUnreachable = true;
    if (item.retries >= RETRIES) return fail(item, null);
    item.retries += 1;
    item.cancelRetry = env.after(RETRY_MS, () => enqueue(item));
  }

  async function begin(item: Item, bytes: ArrayBuffer, signal: AbortSignal): Promise<void> {
    if (!graph || signal !== item.load?.signal) return;
    item.isUnreachable = false;
    const { context, groups, pool } = graph;
    let buffer: AudioBuffer | null = null;
    if (item.out.durationMs <= DECODED_UP_TO_MS) {
      try {
        buffer = await context.decodeAudioData(bytes);
      } catch {
        if (!signal.aborted) fail(item, 'cannot-play');
        return;
      }
      if (signal.aborted) return;
    }
    const { durationMs, atMs, loop, volume } = item.out;
    const settings = {
      context, to: groups[item.group].node, volume, loop,
      at: (loop ? atMs % durationMs : atMs) / 1000,
      fadeIn: item.group === 'music' ? FADE.music : FADE.ambience,
    };
    if (buffer) {
      item.voice = playBuffer(buffer, settings);
      return isPlaying(item);
    }
    const url = env.objectUrl(bytes);
    item.voice = playFile({
      ...settings, pool, url, durationS: durationMs / 1000, overlap: item.group === 'ambience',
      after: env.after,
      onPlaying: () => isPlaying(item),
      onFailed(why) {
        if (signal.aborted || item.state === 'failed') return;
        if (why === 'cannot-play' || item.wasRefused) return fail(item, 'cannot-play');
        // A tap may help: `unlock` starts it again.
        item.wasRefused = true;
        item.voice?.leave(0);
        item.voice = null;
        item.load = null;
        setState(item, 'blocked');
      },
      onGone: () => env.freeUrl(url),
    });
    if (item.voice) return;
    env.freeUrl(url);
    fail(item, 'cannot-play');
  }

  function isPlaying(item: Item): void {
    if (item === music) leaveOldMusic(FADE.music);
    setState(item, 'playing');
  }

  /** Starts everything that is wanted and has not begun. `inTap`: also what the browser refused. */
  function beginAll(inTap = false): void {
    if (!isReady()) return;
    for (const item of items()) {
      if (item.load || (item.state === 'blocked' && !inTap)) continue;
      item.out = { ...item.out, atMs: item.out.atMs + env.now() - item.atTime };
      item.atTime = env.now();
      setState(item, 'starting');
      enqueue(item);
    }
    graph?.effects.warm(warm);
  }

  // ---- Bringing the sound in line with the state

  function makeItem(group: Item['group'], out: OutItem, lateMs: number): Item {
    return {
      group, out: { ...out, atMs: out.atMs + lateMs }, atTime: env.now(), state: 'starting', why: null,
      voice: null, load: null, retries: 0, wasRefused: false, isUnreachable: false, cancelRetry: null,
    };
  }

  function change(item: Item, out: OutItem, lateMs: number): void {
    const before = item.out;
    if (!item.load) {
      item.out = { ...out, atMs: out.atMs + lateMs };
      item.atTime = env.now();
      return;
    }
    item.out = { ...out, atMs: before.atMs };
    if (before.volume !== out.volume) item.voice?.volume(out.volume);
    if (before.loop !== out.loop) item.voice?.loop(out.loop);
  }

  function updateMusic(out: OutItem | null, lateMs: number, leave: number): void {
    if (music && music.out.playId === out?.playId) return change(music, out, lateMs);
    if (!out) {
      if (music) end(music, leave);
      music = null;
      leaveOldMusic(leave);
      return;
    }
    if (music?.voice) {
      leaveOldMusic(FADE.music);
      oldMusic = music;
      music.load?.abort();
      cancelOldMusic = env.after(OLD_MUSIC_MS, () => leaveOldMusic(FADE.music));
    } else if (music) {
      end(music, 0);
    }
    music = makeItem('music', out, lateMs);
  }

  function updateAmbience(out: readonly OutItem[], lateMs: number, leave: number): void {
    for (const [playId, item] of ambience) {
      if (out.some((o) => o.playId === playId)) continue;
      end(item, leave);
      ambience.delete(playId);
    }
    for (const o of out) {
      const item = ambience.get(o.playId);
      if (item) change(item, o, lateMs);
      else ambience.set(o.playId, makeItem('ambience', o, lateMs));
    }
  }

  function updateEffects(out: SoundOut['effects'], lateMs: number, leave: number): void {
    for (const [playId, voice] of effects) {
      if (out.some((e) => e.playId === playId)) continue;
      voice?.leave(leave);
      effects.delete(playId);
    }
    for (const { playId, url, volume, ageMs } of out) {
      if (effects.has(playId)) continue;
      effects.set(playId, null);
      const deadline = env.now() + SOUND_LIMITS.lateMs - ageMs - lateMs;
      if (graph && isReady() && env.now() <= deadline) void playEffect(graph, playId, url, volume, deadline);
    }
  }

  async function playEffect(g: Graph, playId: string, url: string, volume: number, deadline: number): Promise<void> {
    let sound = g.effects.get(url);
    if (!sound) {
      try {
        sound = await g.effects.load(url);
      } catch {
        return; // by the time it could be fetched again it would be too late
      }
      if (env.now() > deadline || !effects.has(playId) || !isReady()) return;
    }
    effects.set(playId, playBuffer(sound, {
      context: g.context, to: g.groups.effect.node, volume, loop: false, at: 0, fadeIn: 0,
    }));
  }

  function setVolumes(next: Volumes): void {
    for (const group of GROUPS) {
      if (next[group] === volumes?.[group]) continue;
      graph?.groups[group].fader.to(gainOf(next[group]), volumes ? FADE.volume : 0);
    }
    volumes = next;
  }

  // ---- Losing the server

  function scheduleSilence(): void {
    if (heardAt === null) return;
    graph?.master.to(0, FADE.away, Math.max(0, heardAt + SILENT_AFTER_MS - env.now()) / 1000);
  }

  function tryAgain(): void {
    graph?.effects.restart();
    for (const item of items()) {
      if (!item.isUnreachable) continue;
      item.isUnreachable = false;
      item.retries = 0;
      setState(item, 'starting');
      enqueue(item);
    }
  }

  function readyChanged(): void {
    if (wasReady === isReady()) return;
    wasReady = isReady();
    beginAll();
    onChange();
  }

  return {
    ready: isAllowed,
    audio: () => graph?.context ?? null,
    items: () => items().map(({ out, state, why }) => (isReady() || state === 'failed'
      ? { playId: out.playId, state, why }
      : { playId: out.playId, state: 'blocked', why: null })),

    async unlock() {
      if (!graph) {
        graph = makeGraph(env, volumes);
        graph.context.addEventListener('statechange', readyChanged);
        scheduleSilence();
      }
      const { context, pool } = graph;
      pool.prime();
      if (!isReady()) {
        // While sound is blocked, resume() stays pending until a tap.
        let cancel = (): void => undefined;
        await Promise.race([
          context.resume().catch((error: unknown) => console.error(error)),
          new Promise<void>((resolve) => { cancel = env.after(UNLOCK_MS, resolve); }),
        ]);
        cancel();
      }
      readyChanged();
      beginAll(true);
      return isAllowed();
    },

    update(out, lateMs, videoTakesOver) {
      const isBack = heardAt !== null;
      const wasSilenced = graph !== null && graph.master.now() < 1;
      const leave = wasSilenced ? CUT_S : FADE.leave;
      if (out) setVolumes(out.volumes);
      warm = out?.warm ?? [];
      updateMusic(out?.music ?? null, lateMs, videoTakesOver && !wasSilenced ? FADE.music : leave);
      updateAmbience(out?.ambience ?? [], lateMs, leave);
      updateEffects(out?.effects ?? [], lateMs, leave);
      heardAt = null;
      if (isBack) {
        graph?.master.to(1, wasSilenced ? FADE.away : 0);
        tryAgain();
      }
      beginAll();
      onChange();
    },

    lost(sinceMs) {
      if (sinceMs === null) {
        // If it has already gone quiet, the update that follows brings the sound back.
        if (graph?.master.now() === 1) graph.master.to(1, 0);
        return;
      }
      heardAt = env.now() - sinceMs;
      scheduleSilence();
    },
  };
}
