/** What a page and the framed YouTube player say to each other. Both sides check what they get. */

export type ToPlayer =
  | { t: 'load'; videoId: string; atSec: number; loop: boolean }   // the same video: goes on, with this `loop`
  | { t: 'volume'; to: number; ms: number };                       // 0..100, stepped inside the frame
export type FromPlayer =
  | { t: 'ready' } | { t: 'no-script' } | { t: 'blocked' } | { t: 'error'; code: number }
  | { t: 'state'; state: 'playing' | 'paused' | 'buffering' | 'ended' | 'looped'; atSec: number };

/** The server closes the connection of a page that reports a later place. */
const MAX_SECONDS = 1e9;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

type Fields = Record<string, unknown>;

function isFields(v: unknown): v is Fields {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/** A finite number, 0 or more. */
function isAmount(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

export function parseToPlayer(v: unknown): ToPlayer | null {
  if (!isFields(v)) return null;
  switch (v.t) {
    case 'load': {
      const { videoId, atSec, loop } = v;
      return typeof videoId === 'string' && VIDEO_ID.test(videoId) && isAmount(atSec) &&
        typeof loop === 'boolean'
        ? { t: 'load', videoId, atSec, loop }
        : null;
    }
    case 'volume': {
      const { to, ms } = v;
      return isAmount(to) && to <= 100 && isAmount(ms) ? { t: 'volume', to, ms } : null;
    }
    default: return null;
  }
}

export function parseFromPlayer(v: unknown): FromPlayer | null {
  if (!isFields(v)) return null;
  switch (v.t) {
    case 'ready': return { t: 'ready' };
    case 'no-script': return { t: 'no-script' };
    case 'blocked': return { t: 'blocked' };
    case 'error':
      return typeof v.code === 'number' && Number.isInteger(v.code) ? { t: 'error', code: v.code } : null;
    case 'state': {
      const { state, atSec } = v;
      if (state !== 'playing' && state !== 'paused' && state !== 'buffering' && state !== 'ended' &&
        state !== 'looped') return null;
      return isAmount(atSec) && atSec <= MAX_SECONDS ? { t: 'state', state, atSec } : null;
    }
    default: return null;
  }
}
