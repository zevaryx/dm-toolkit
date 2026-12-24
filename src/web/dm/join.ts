/** The join screen and the two sign-in requests. */
import { announce, button, byId, el, input, setText } from './dom.ts';

const UNREACHABLE = 'Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.';
const EXPIRED = 'This device needs the code again.';
const RETRY_MS = 3000;

export type SessionState = 'signed-in' | 'none' | 'expired' | 'unreachable';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {};
}

export async function readSession(): Promise<SessionState> {
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    if (!response.ok) return 'unreachable';
    const body = record(await response.json());
    if (body['signedIn'] === true) return 'signed-in';
    return body['reason'] === 'expired' ? 'expired' : 'none';
  } catch {
    return 'unreachable';
  }
}

export interface JoinScreen {
  show(state: Exclude<SessionState, 'signed-in'>): void;
}

export function createJoin(onJoined: () => void): JoinScreen {
  const code = input('code');
  const submit = button('join-button');
  const error = el('join-error');
  let countdown = 0;
  let retry = 0;
  let busy = false;

  function hide(): void {
    window.clearTimeout(retry);
    el('join').hidden = true;
    onJoined();
  }

  function lockOut(seconds: number): void {
    let left = Math.max(1, Math.ceil(seconds));
    submit.disabled = true;
    // The visible number is not live: it is announced once at the start and once at the end.
    error.removeAttribute('role');
    const show = (): void => setText(error, `Too many tries. Wait ${left} seconds.`);
    show();
    setText(el('join-live'), error.textContent ?? '');
    window.clearInterval(countdown);
    countdown = window.setInterval(() => {
      left -= 1;
      if (left > 0) {
        show();
        return;
      }
      window.clearInterval(countdown);
      error.setAttribute('role', 'alert');
      setText(error, '');
      submit.disabled = false;
      setText(el('join-live'), 'You can try again.');
    }, 1000);
  }

  async function join(value: string): Promise<void> {
    busy = true;
    submit.disabled = true;
    submit.textContent = 'Joining…';
    setText(error, '');
    let lockedFor: number | null = null;
    let joined = false;
    try {
      const response = await fetch('/api/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: value, remember: input('remember').checked }),
      });
      if (response.ok) joined = true;
      else if (response.status === 401) setText(error, 'That code is not right. Check the app window and try again.');
      else if (response.status === 429) {
        const wait = record(await response.json())['retryAfterSec'];
        lockedFor = typeof wait === 'number' ? wait : 60;
      } else setText(error, UNREACHABLE);
    } catch {
      setText(error, UNREACHABLE);
    }
    busy = false;
    submit.textContent = 'Join';
    submit.disabled = false;
    if (joined) {
      code.value = '';
      announce('Joined.');
      hide();
      return;
    }
    code.focus();
    code.select();
    if (lockedFor !== null) lockOut(lockedFor);
  }

  byId('join-form', HTMLFormElement).addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy || submit.disabled) return;
    const value = code.value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) {
      setText(error, 'Enter all 6 digits.');
      code.focus();
      return;
    }
    void join(value);
  });

  /** Keeps asking while the app cannot be reached. */
  async function recheck(): Promise<void> {
    const state = await readSession();
    if (el('join').hidden) return;
    if (state === 'signed-in') hide();
    else if (state === 'unreachable') retry = window.setTimeout(() => void recheck(), RETRY_MS);
    else if (error.textContent === UNREACHABLE) setText(error, state === 'expired' ? EXPIRED : '');
  }

  return {
    show(state) {
      window.clearTimeout(retry);
      el('join').hidden = false;
      setText(error, state === 'expired' ? EXPIRED : state === 'unreachable' ? UNREACHABLE : '');
      if (state === 'unreachable') retry = window.setTimeout(() => void recheck(), RETRY_MS);
      code.focus();
    },
  };
}
