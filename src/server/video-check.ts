/** Asks YouTube whether a video exists and may be played in other apps. */
import type { VideoCheck } from './sound-desk.ts';

const TIMEOUT_MS = 5000;

function toVerdict(status: number): VideoCheck {
  if (status === 200) return 'ok';
  if (status === 401) return 'no-embed';
  return status === 400 || status === 403 || status === 404 ? 'gone' : 'unknown';
}

export interface VideoChecker {
  /** One at a time. Never rejects. */
  check(videoId: string): Promise<VideoCheck>;
  /** Ends a check that is waiting for its answer. */
  close(): void;
}

/** `ask` is for tests. */
export function createVideoChecker(ask: typeof fetch = fetch): VideoChecker {
  const closing = new AbortController();
  let last: Promise<unknown> = Promise.resolve();

  async function check(videoId: string): Promise<VideoCheck> {
    const video = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    try {
      const reply = await ask(`https://www.youtube.com/oembed?format=json&url=${video}`, {
        redirect: 'manual', signal: AbortSignal.any([closing.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      await reply.body?.cancel();
      return toVerdict(reply.status);
    } catch {
      return 'unknown'; // no internet, or too slow
    }
  }

  return {
    check(videoId) {
      const job = last.then(() => check(videoId));
      last = job;
      return job;
    },
    close: () => closing.abort(),
  };
}
