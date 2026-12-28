/** Runs the load test the server asks for and reports one sample per second. */
import type { Command, TableActivity } from '../../shared/protocol.ts';
import { byId, el } from '../common/dom.ts';
import { createPlayerFrame } from '../common/player-frame.ts';
import type { PlayerFrame } from '../common/player-frame.ts';
import type { FromPlayer } from '../common/video-messages.ts';
import { playTone, testMapUrl } from './test-media.ts';

const SECONDS = 120;
/** The last sample goes slightly early, so it arrives before the server ends the test. */
const LAST_BUCKET_MS = 900;
const IGNORED_MS = 10_000;
const LOOP_GRACE_MS = 3000;
/** The server gives up after 20 s; this only stops the noise if the server is gone. */
const START_LIMIT_MS = 30_000;
const MARKER_PX = 80;
const VIDEO_VOLUME = 50;

type TestActivity = Extract<TableActivity, { kind: 'test' }>;

export interface LoadTestDeps {
  send(cmd: Command): void;
  audio(): AudioContext | null;
  /** The large texts: time left and frame rate. Empty strings hide them. */
  show(time: string, fps: string): void;
}

export interface LoadTest {
  update(activity: TableActivity): void;
}

interface Run {
  stop(): void;
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function start(activity: TestActivity, deps: LoadTestDeps): Run {
  const layer = el('test-layer');
  const marker = el('marker');
  const video = el('test-video');
  const { videoId } = activity;
  const audio = deps.audio();
  const audioStart = audio?.currentTime ?? 0;
  const began = performance.now();

  let stopped = false;
  let announced = false;
  let hasFailed = false;
  let startedAt: number | null = null;
  let bucket = 0;
  let frames = 0;
  let lastAudio = audioStart;
  let playing = false;
  let isBuffering = false;
  let loopedAt = -LOOP_GRACE_MS;
  let stalls = 0;
  let fps = '';
  let request = 0;
  let mapUrl = '';
  let picture: HTMLImageElement | null = null;

  layer.hidden = false;
  const stopTone = audio ? playTone(audio) : null;

  void testMapUrl().then((url) => {
    if (stopped) {
      URL.revokeObjectURL(url);
      return;
    }
    mapUrl = url;
    picture = document.createElement('img');
    picture.alt = 'Test map';
    picture.src = url;
    layer.prepend(picture);
  }).catch((error: unknown) => console.error(error)); // the server's start timeout reports it

  let player: PlayerFrame | null = null;

  function onPlayer(message: FromPlayer): void {
    if (message.t === 'ready' && videoId !== null) {
      player?.send({ t: 'load', videoId, atSec: 0, loop: true });
      player?.send({ t: 'volume', to: VIDEO_VOLUME, ms: 0 });
      return;
    }
    if (message.t !== 'state') {
      if (announced || hasFailed) return;
      hasFailed = true;
      deps.send({ name: 'test.failed', reason: 'video-not-loaded' });
      return;
    }
    const now = performance.now();
    if (message.state === 'playing') playing = true;
    if (message.state === 'looped') loopedAt = now;
    const counts = startedAt !== null && now - startedAt >= IGNORED_MS && now - loopedAt > LOOP_GRACE_MS;
    if (message.state === 'buffering' && !isBuffering && counts) stalls += 1;
    isBuffering = message.state === 'buffering';
  }

  function sample(soundOk: boolean, count: number): void {
    deps.send({ name: 'test.sample', sample: { second: bucket, frames: count, videoStalls: stalls, soundOk } });
    fps = `${count} frames per second`;
    bucket += 1;
    frames = 0;
  }

  /**
   * Closes the one-second buckets that have passed. After a freeze only the first is sent: the server
   * counts a second without a sample as 0 frames, and a burst would break its message limit.
   */
  function count(now: number, from: number): void {
    const elapsed = now - from;
    const current = Math.floor(elapsed / 1000);
    const lastDue = elapsed >= (SECONDS - 1) * 1000 + LAST_BUCKET_MS;
    if (bucket < Math.min(current, SECONDS) || (lastDue && bucket === SECONDS - 1)) {
      const audioNow = audio?.currentTime ?? 0;
      const soundOk = audioNow > lastAudio;
      lastAudio = audioNow;
      const open = Math.min(current, SECONDS - 1);
      if (bucket < open) {
        sample(soundOk, frames);
        bucket = open;
      }
      if (lastDue && bucket === SECONDS - 1) {
        const share = Math.min(1, (elapsed - (SECONDS - 1) * 1000) / 1000);
        sample(soundOk, Math.round(frames / share));
      }
    }
    if (bucket < SECONDS) frames += 1;
  }

  function frame(): void {
    if (stopped) return;
    const now = performance.now();
    // Two players never run at once: one that played before the test may still be fading out.
    if (videoId !== null && !player && el('youtube').hidden) {
      video.hidden = false;
      player = createPlayerFrame(video, onPlayer);
    }
    if (picture) {
      // A slow loop across the test map.
      const t = now / 1000;
      const x = (layer.clientWidth - MARKER_PX) * (0.5 + 0.48 * Math.sin(t * 0.9));
      const y = (layer.clientHeight - MARKER_PX) * (0.5 + 0.48 * Math.sin(t * 1.4));
      marker.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (!announced) {
      const soundPlaying = audio !== null && audio.currentTime > audioStart;
      if (picture && soundPlaying && (videoId === null || playing)) {
        announced = true;
        startedAt = now;
        lastAudio = audio.currentTime;
        deps.send({ name: 'test.running' });
      } else if (now - began > START_LIMIT_MS) {
        stop();
        return;
      }
    }
    if (startedAt !== null) {
      count(now, startedAt);
      const left = startedAt + SECONDS * 1000 - now;
      deps.show(`Load test ${clock(left)} left`, fps);
      if (left < -2000) {
        stop();
        return;
      }
    }
    request = window.requestAnimationFrame(frame);
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    window.cancelAnimationFrame(request);
    stopTone?.();
    player?.remove();
    video.hidden = true;
    layer.hidden = true;
    picture?.remove();
    if (mapUrl) URL.revokeObjectURL(mapUrl);
    deps.show('', '');
  }

  request = window.requestAnimationFrame(frame);
  return { stop };
}

export function createLoadTest(deps: LoadTestDeps): LoadTest {
  let run: Run | null = null;
  let seen = false;
  return {
    update(activity) {
      if (activity.kind !== 'test') {
        run?.stop();
        run = null;
        seen = false;
        return;
      }
      if (activity.phase === 'asking') {
        run?.stop();
        seen = true;
        return;
      }
      if (!seen) {
        seen = true;
        run = start(activity, deps);
      }
    },
  };
}
