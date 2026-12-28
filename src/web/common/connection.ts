/** Reconnecting WebSocket client shared by the pages. */
import { CLOSE, TIMING } from '../../shared/protocol.ts';
import type {
  ClientMessage, Command, Result, Role, ServerMessage, View,
} from '../../shared/protocol.ts';

export type ConnStatus =
  | { state: 'connecting' } | { state: 'connected' }
  | { state: 'lost'; since: number } // Date.now() of the last message heard
  | { state: 'signed-out' } | { state: 'replaced' }
  /** No room for another page. It goes on trying by itself. */
  | { state: 'full' };

export interface Connection {
  request(cmd: Command): Promise<Result | { ok: false; error: 'lost' }>;
  retryNow(): void;
  /** Connects again, also if all is well. For a new cookie, which the server reads only then. */
  reconnect(): void;
  close(): void;
  /** The server's clock, as in the `now` of its messages. */
  serverNow(): number;
}

export interface Socket {
  send(data: string): void;
  close(): void;
}

/** What the connection needs from the browser. Tests pass their own. */
export interface ConnectionEnv {
  openSocket(url: string, on: { message(data: unknown): void; close(code: number): void }): Socket;
  now(): number;
  /** A clock in ms that is not set or corrected while the page is open. */
  steadyNow(): number;
  /** Returns a function that cancels the timer. */
  after(ms: number, run: () => void): () => void;
  random(): number;
  /** Calls `wake` when the page may have been asleep or offline. Returns an unsubscribe. */
  onWake(wake: () => void): () => void;
  location: { protocol: string; host: string };
  /** The loaded page's build, if known. */
  build: string | undefined;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  reload(): void;
}

const RELOADED_KEY = 'dmtk-reloaded-build';
const CLIENT_KEY = 'dmtk-client';
/** The fastest of this many messages shows how far the two clocks are apart. */
const CLOCK_SAMPLES = 30;
const JITTER = 0.2;
/** A connection that lasts this long was a good one: the next loss is retried quickly again. */
const STABLE_MS = 5000;

function browserEnv(): ConnectionEnv {
  return {
    openSocket(url, on) {
      const ws = new WebSocket(url);
      ws.addEventListener('message', (e) => on.message(e.data));
      ws.addEventListener('close', (e) => on.close(e.code));
      return { send: (data) => ws.send(data), close: () => ws.close() };
    },
    now: () => Date.now(),
    steadyNow: () => performance.now(),
    after(ms, run) {
      const timer = window.setTimeout(run, ms);
      return () => window.clearTimeout(timer);
    },
    random: () => Math.random(),
    onWake(wake) {
      const visible = (): void => {
        if (document.visibilityState === 'visible') wake();
      };
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('pageshow', wake);
      window.addEventListener('online', wake);
      return () => {
        document.removeEventListener('visibilitychange', visible);
        window.removeEventListener('pageshow', wake);
        window.removeEventListener('online', wake);
      };
    },
    location: window.location,
    build: typeof __BUILD__ === 'string' ? __BUILD__ : undefined,
    storage: {
      getItem: (key) => window.sessionStorage.getItem(key),
      setItem: (key, value) => window.sessionStorage.setItem(key, value),
    },
    reload: () => window.location.reload(),
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * Checks the envelope only. The sender is our own server, on the same build
 * (a different build reloads the page), so view contents are trusted.
 */
function isServerMessage(v: unknown): v is ServerMessage {
  if (!isObject(v)) return false;
  switch (v.t) {
    case 'welcome': return typeof v.build === 'string';
    case 'view':
      return isObject(v.view) && typeof v.view.rev === 'number' && typeof v.now === 'number';
    case 'result': return typeof v.id === 'number' && isObject(v.result);
    case 'beat': return typeof v.now === 'number';
    case 'mouse': return typeof v.allowed === 'boolean';
    default: return false;
  }
}

function parseServerMessage(data: unknown): ServerMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const message: unknown = JSON.parse(data);
    return isServerMessage(message) ? message : null;
  } catch {
    return null; // ignored; if nothing else arrives the silence timer drops the socket
  }
}

function isViewFor<R extends Role>(view: View, role: R): view is Extract<View, { role: R }> {
  return view.role === role;
}

/** crypto.randomUUID does not exist on plain HTTP. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** This tab's id for one role. It survives a reload, so the server knows the device again. */
function clientId(role: Role, storage: ConnectionEnv['storage'], fresh = false): string {
  const key = `${CLIENT_KEY}-${role}`;
  const made = randomId();
  try {
    const kept = fresh ? null : storage.getItem(key);
    if (kept !== null) return kept;
    storage.setItem(key, made);
  } catch {
    // Storage is blocked: the id lasts until the page is closed.
  }
  return made;
}

export function connect<R extends Role>(
  o: {
    role: R;
    /** `lateMs`: how much longer this view was on its way than the fastest recent message. */
    onView(view: Extract<View, { role: R }>, lateMs: number): void;
    onStatus(status: ConnStatus): void;
    /** The server's sign of life when it has nothing to say. */
    onBeat?(): void;
    /** After each welcome, for a table: its number. */
    onScreen?(number: number): void;
    /** For a table: whether it may move tokens. After onScreen, and when it changes. */
    onMouse?(allowed: boolean): void;
  },
  env: ConnectionEnv = browserEnv(),
): Connection {
  const scheme = env.location.protocol === 'https:' ? 'wss:' : 'ws:';
  let client = clientId(o.role, env.storage);
  const pending = new Map<number, (r: Result | { ok: false; error: 'lost' }) => void>();

  let state: ConnStatus['state'] = 'connecting';
  let socket: Socket | null = null;
  let welcomed = false;
  let closed = false;
  let attempts = 0;
  let attemptStarted = 0;
  let welcomedAt = 0;
  let lastHeard = env.now();
  let lastRev = -1;
  let nextId = 1;
  /** This page's clock minus the server's, for the newest messages, and the smallest of them. */
  let clockGaps: number[] = [];
  let clockOffset = 0;
  let cancelRetry: (() => void) | null = null;
  let cancelDeadline: (() => void) | null = null;

  function setStatus(status: ConnStatus): void {
    state = status.state;
    o.onStatus(status);
  }

  /** Forgets the current socket and timers. Late events from that socket are ignored. */
  function drop(): void {
    cancelRetry?.();
    cancelDeadline?.();
    cancelRetry = cancelDeadline = null;
    const old = socket;
    socket = null;
    welcomed = false;
    old?.close();
    for (const resolve of pending.values()) resolve({ ok: false, error: 'lost' });
    pending.clear();
  }

  function scheduleRetry(): void {
    const waits = TIMING.retryMs;
    const base = waits[Math.min(attempts, waits.length - 1)] ?? waits[0];
    attempts += 1;
    const wait = base * (1 - JITTER + 2 * JITTER * env.random());
    cancelRetry = env.after(wait, open);
  }

  function reportLost(): void {
    // Reported once per loss, not once per failed retry.
    if (state !== 'lost') setStatus({ state: 'lost', since: lastHeard });
  }

  function fail(isFull = false): void {
    // Not reset on welcome: a server that drops us at once must not be hammered.
    if (welcomed && env.now() - welcomedAt >= STABLE_MS) attempts = 0;
    drop();
    scheduleRetry(); // before the callback, so the page may call retryNow() or close() in it
    if (!isFull) reportLost();
    else if (state !== 'full') setStatus({ state: 'full' });
  }

  function setDeadline(ms: number): void {
    cancelDeadline?.();
    cancelDeadline = env.after(ms, () => fail());
  }

  function open(): void {
    drop();
    attemptStarted = env.now();
    const url = `${scheme}//${env.location.host}/ws?role=${o.role}&client=${client}`;
    const mine: Socket = env.openSocket(url, {
      message: (data) => {
        if (socket === mine) receive(data);
      },
      close: (code) => {
        if (socket !== mine) return;
        if (code === CLOSE.signedOut || code === CLOSE.replaced) {
          drop();
          // A duplicated tab took this id. A table retries by itself, so with the same id the two
          // would push each other out for ever.
          if (code === CLOSE.replaced && o.role === 'table') client = clientId(o.role, env.storage, true);
          setStatus({ state: code === CLOSE.signedOut ? 'signed-out' : 'replaced' });
        } else {
          fail(code === CLOSE.full);
        }
      },
    });
    socket = mine;
    setDeadline(TIMING.connectTimeoutMs);
  }

  /** True if this build was not reloaded for before, and a reload has now been asked for. */
  function reloadFor(build: string): boolean {
    if (env.build === undefined || build === env.build) return false;
    try {
      if (env.storage.getItem(RELOADED_KEY) === build) return false;
      env.storage.setItem(RELOADED_KEY, build);
    } catch {
      return false; // storage is blocked: without a record a reload could loop for ever
    }
    env.reload();
    return true;
  }

  /** Learns from a message's `now` and returns how late the message is. */
  function lateness(serverTime: number): number {
    const gap = env.steadyNow() - serverTime;
    clockGaps = [...clockGaps, gap].slice(-CLOCK_SAMPLES);
    clockOffset = Math.min(...clockGaps);
    return gap - clockOffset;
  }

  function receive(data: unknown): void {
    const message = parseServerMessage(data);
    if (!message) return;
    lastHeard = env.now();
    if (message.t === 'welcome') {
      if (reloadFor(message.build)) {
        shutDown();
        return;
      }
      welcomed = true;
      welcomedAt = env.now();
      lastRev = -1;
      clockGaps = [];
      setDeadline(TIMING.clientDeadMs);
      setStatus({ state: 'connected' });
      if (message.screen !== null) o.onScreen?.(message.screen);
      return;
    }
    if (!welcomed) return;
    setDeadline(TIMING.clientDeadMs);
    if (message.t === 'view') {
      const lateMs = lateness(message.now);
      const { view } = message;
      if (view.rev < lastRev || !isViewFor(view, o.role)) return;
      lastRev = view.rev;
      o.onView(view, lateMs);
    } else if (message.t === 'result') {
      pending.get(message.id)?.(message.result);
      pending.delete(message.id);
    } else if (message.t === 'mouse') {
      o.onMouse?.(message.allowed);
    } else {
      lateness(message.now);
      o.onBeat?.();
    }
  }

  function wake(): void {
    if (state === 'signed-out' || state === 'replaced') return;
    const now = env.now();
    if (now - lastHeard < TIMING.wakeStaleMs) return;
    // Wake events arrive in bunches: leave an attempt that has only just started.
    if (socket && !welcomed && now - attemptStarted < TIMING.wakeStaleMs) return;
    const wasConnected = welcomed;
    attempts = 0;
    open();
    if (wasConnected) reportLost();
  }

  function shutDown(): void {
    closed = true;
    stopWake();
    drop();
  }

  const stopWake = env.onWake(wake);
  o.onStatus({ state: 'connecting' });
  open();

  return {
    request(cmd) {
      const current = socket;
      if (!current || !welcomed) return Promise.resolve({ ok: false, error: 'lost' });
      const message: ClientMessage = { t: 'cmd', id: nextId++, cmd };
      return new Promise((resolve) => {
        pending.set(message.id, resolve);
        current.send(JSON.stringify(message));
      });
    },
    retryNow() {
      if (closed || welcomed) return;
      attempts = 0;
      const stopped = state === 'signed-out' || state === 'replaced';
      open();
      if (stopped) setStatus({ state: 'connecting' });
    },
    reconnect() {
      if (closed) return;
      attempts = 0;
      open();
    },
    close() {
      if (!closed) shutDown();
    },
    serverNow: () => env.steadyNow() - clockOffset,
  };
}
