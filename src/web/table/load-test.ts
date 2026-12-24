/** Runs the load test the server asks for and reports one sample per second. */
import type { Command, TableActivity } from '../../shared/protocol.ts';
import { byId, el } from './dom.ts';
import { playTone, testMapUrl } from './test-media.ts';
import { createPlayer, scriptLoaded, YT_STATE } from './youtube-player.ts';

const SECONDS = 120;
/** The last sample goes slightly early, so it arrives before the server ends the test. */
const LAST_BUCKET_MS = 900;
const IGNORED_MS = 10_000;
const LOOP_GRACE_MS = 3000;
/** The server gives up after 20 s; this only stops the noise if the server is gone. */
const START_LIMIT_MS = 30_000;
const MARKER_PX = 80;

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
  running(endsInMs: number): void;
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function start(activity: TestActivity, deps: LoadTestDeps): Run {
  const layer = el('test-layer');
  const marker = el('marker');
  const video = el('video');
  const audio = deps.audio();
  const audioStart = audio?.currentTime ?? 0;
  const began = performance.now();

  let stopped = false;
  let announced = false;
  let startedAt: number | null = null;
  let bucket = 0;
  let frames = 0;
  let lastAudio = audioStart;
  let playing = false;
  let lastState = -1;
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

  let removePlayer: (() => void) | null = null;
  if (activity.videoId !== null) {
    video.hidden = false;
    removePlayer = createPlayer(video, activity.videoId, {
      onFailed: () => {
        if (!announced) deps.send({ name: 'test.failed', reason: 'video-not-loaded' });
      },
      onState: (state, player) => {
        const now = performance.now();
        if (state === YT_STATE.playing) playing = true;
        if (state === YT_STATE.ended) {
          loopedAt = now;
          player.seekTo(0, true);
          player.playVideo();
        }
        const counts = startedAt !== null && now - startedAt >= IGNORED_MS && now - loopedAt > LOOP_GRACE_MS;
        if (state === YT_STATE.buffering && lastState !== YT_STATE.buffering && counts) stalls += 1;
        lastState = state;
      },
    });
  }

  function sample(soundOk: boolean, count: number): void {
    deps.send({ name: 'test.sample', sample: { second: bucket, frames: count, videoStalls: stalls, soundOk } });
    fps = `${count} frames per second`;
    bucket += 1;
    frames = 0;
  }

  /** Closes every one-second bucket that has passed, so that a freeze shows as zeros. */
  function count(now: number, from: number): void {
    const elapsed = now - from;
    const current = Math.floor(elapsed / 1000);
    const lastDue = elapsed >= (SECONDS - 1) * 1000 + LAST_BUCKET_MS;
    if (bucket < Math.min(current, SECONDS) || (lastDue && bucket === SECONDS - 1)) {
      const audioNow = audio?.currentTime ?? 0;
      const soundOk = audioNow > lastAudio;
      lastAudio = audioNow;
      while (bucket < Math.min(current, SECONDS - 1)) sample(soundOk, frames);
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
    if (picture) {
      // A slow loop across the test map.
      const t = now / 1000;
      const x = (layer.clientWidth - MARKER_PX) * (0.5 + 0.48 * Math.sin(t * 0.9));
      const y = (layer.clientHeight - MARKER_PX) * (0.5 + 0.48 * Math.sin(t * 1.4));
      marker.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (!announced) {
      const soundPlaying = audio !== null && audio.currentTime > audioStart;
      if (picture && soundPlaying && (activity.videoId === null || playing)) {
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
    removePlayer?.();
    video.hidden = true;
    layer.hidden = true;
    picture?.remove();
    if (mapUrl) URL.revokeObjectURL(mapUrl);
    deps.show('', '');
  }

  request = window.requestAnimationFrame(frame);
  return {
    stop,
    // Only if this page did not start the clock itself.
    running(endsInMs) {
      if (startedAt !== null || announced) return;
      announced = true;
      startedAt = performance.now() - (SECONDS * 1000 - endsInMs);
      bucket = Math.floor((performance.now() - startedAt) / 1000);
    },
  };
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
        // YouTube's script stays in the page until a reload.
        if (scriptLoaded()) window.location.reload();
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
      if (activity.phase === 'running') run?.running(activity.endsInMs);
    },
  };
}
