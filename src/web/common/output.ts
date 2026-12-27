/** Makes the sound of an output device, and reports what has become of it. */
import type { SoundOut, SoundStatus } from '../../shared/protocol.ts';
import { browserEnv, createEngine, FADE, SILENT_AFTER_MS } from './audio-engine.ts';
import { createVideoFrame } from './video-frame.ts';

/** Changes that come together are reported together. */
const REPORT_AFTER_MS = 50;

export interface Output {
  /** Call inside a tap. Resolves to whether sound is allowed, within 500 ms. */
  unlock(): Promise<boolean>;
  ready(): boolean;
  update(out: SoundOut | null, lateMs: number): void;    // null: not an output any more
  /**
   * Time since the server was last heard; null: back. Call it for every connection that ends, since
   * the status is reported again only after a loss.
   */
  lost(sinceMs: number | null): void;
  audio(): AudioContext | null;                          // for the load test
}

/**
 * `onChange`: `ready()` or `videoHost.hidden` has changed. The host is hidden while it is empty.
 * `room`: when the page is wide enough for the player. Without it, always.
 */
export function createOutput({ videoHost, send, onChange, room }: {
  videoHost: HTMLElement; send(status: SoundStatus): void; onChange(): void; room?: MediaQueryList;
}): Output {
  const env = browserEnv();
  let out: SoundOut | null = null;
  let sent = '';
  let seen = '';
  let cancelReport: (() => void) | null = null;
  /** Nothing can be reported: there is no connection, or no view has come yet. */
  let isLost = true;
  let cancelSilence: (() => void) | null = null;

  function status(): SoundStatus {
    return { ready: engine.ready(), hasRoom: room?.matches ?? true, items: engine.items(), video: video.status() };
  }

  function report(): void {
    cancelReport?.();
    cancelReport = null;
    if (isLost) return;
    const next = status();
    // A video's place moves on by itself. The server counts it on from the last report.
    const key = JSON.stringify({ ...next, video: next.video && { ...next.video, atMs: 0 } });
    if (key === sent) return;
    sent = key;
    send(next);
  }

  function changed(): void {
    cancelReport ??= env.after(REPORT_AFTER_MS, report);
    const now = `${engine.ready()} ${videoHost.hidden}`;
    if (now === seen) return;
    seen = now;
    video.allow(engine.ready());
    onChange();
  }

  const engine = createEngine(env, changed);
  const video = createVideoFrame({
    host: videoHost, after: env.after, now: env.now,
    onChange: changed,
    onMoved: () => { sent = ''; },
  });

  room?.addEventListener('change', changed);

  return {
    async unlock() {
      const allowed = await engine.unlock();
      report(); // before the command that the tap was for
      return allowed;
    },
    ready: () => engine.ready(),
    audio: () => engine.audio(),
    update(next, lateMs) {
      const before = out;
      out = next;
      if (isLost) sent = ''; // what was sent meanwhile did not arrive
      isLost = false;
      cancelSilence?.();
      cancelSilence = null;
      const isMusicVideo = next?.video?.group === 'music';
      const wasMusicVideo = before?.video?.group === 'music';
      engine.update(next, lateMs, isMusicVideo);
      const leaveS = wasMusicVideo && next?.music && !next.video ? FADE.music : FADE.leave;
      video.update(next?.video ?? null, next?.volumes ?? { music: 0, ambience: 0, effect: 0 }, leaveS * 1000);
      video.silence(false);
      changed();
    },
    lost(sinceMs) {
      engine.lost(sinceMs);
      cancelSilence?.();
      cancelSilence = null;
      if (sinceMs === null) return;
      isLost = true;
      cancelSilence = env.after(Math.max(0, SILENT_AFTER_MS - sinceMs), () => video.silence(true));
    },
  };
}
