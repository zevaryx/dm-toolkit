/** Trades the key in the code for the cookie by which the app knows this phone. */
const TIMEOUT_MS = 4000;
const LOCKED_SEC = 60;

export type JoinAnswer =
  | { state: 'accepted' }
  | { state: 'wrong-key' }
  | { state: 'full' }
  | { state: 'locked'; seconds: number }
  | { state: 'unreachable' };

/** From the address that the code opened, or null. */
export function keyInAddress(): string | null {
  const key = window.location.hash.slice(1);
  return key === '' ? null : key;
}

/** Keeps the key out of the history and out of sight. */
export function forgetKey(): void {
  window.history.replaceState(null, '', window.location.pathname);
}

async function field(response: Response, name: string): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' && body !== null ? Object.entries(body).find(([key]) => key === name)?.[1] : undefined;
}

export async function sendKey(key: string): Promise<JoinAnswer> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const response = await fetch('/api/play', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }), signal: stop.signal,
    });
    if (response.ok) return { state: 'accepted' };
    if (response.status === 429) {
      const seconds = await field(response, 'retryAfterSec');
      return { state: 'locked', seconds: typeof seconds === 'number' ? seconds : LOCKED_SEC };
    }
    if (response.status === 503 && await field(response, 'error') === 'full') return { state: 'full' };
    // A key that is too long or garbled is refused with other codes than a wrong one.
    return { state: response.status < 500 ? 'wrong-key' : 'unreachable' };
  } catch {
    return { state: 'unreachable' };
  } finally {
    window.clearTimeout(timer);
  }
}
