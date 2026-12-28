/** Join code, limits on wrong tries, signed-in devices, and the cookies of all kinds of screens. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { limitKey } from './network.ts';
import type { DevicesFile } from './store.ts';

const DAY_MS = 86_400_000;
const CREDENTIAL_DAYS = 180;
/** Longer than the credential, so an old cookie still arrives and reads as "expired". */
const COOKIE_DAYS = 400;
const WINDOW_MS = 60_000;
const LOCK_MS = 60_000;
const TRIES_PER_ADDRESS = 5;
/** Locks joining for everyone when more than this many wrong tries come in one window. */
const TRIES_IN_TOTAL = 30;
/** How often addresses without recent tries are forgotten. */
const TIDY_MS = 1000;
const MAX_COOKIES = 10;
const CODE = /^[0-9]{6}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

interface Credential { id: string; tokenHash: string; secure: boolean; expiresAt: number; remember: boolean }
/** One object for each try, so that a single one can be taken back. */
interface Tries { wrong: { at: number }[]; lockedUntil: number }

export type JoinResult =
  | { ok: true; cookie: string }
  | { ok: false; error: 'wrong-code' }
  | { ok: false; error: 'locked'; retryAfterSec: number };

export interface Tryer {
  address: string;
  /** True for the DM's own computer. */
  own: boolean;
  /** Through the public address. Its tries are counted apart from those at home. */
  isPublic?: boolean;
}
export interface JoinAttempt extends Tryer {
  /** As received: anything that is not a 6-digit string is a wrong try. */
  code: unknown;
  remember: boolean;
  /** True if it came over HTTPS. */
  secure: boolean;
}

type Locked = { ok: false; error: 'locked'; retryAfterSec: number };

/** It counts as wrong from its start, so tries that run side by side cannot get round the limit. */
export interface Try {
  /** Forgets the wrong tries of this address. */
  right(): void;
  /** What to answer: with the last one that is allowed, the lock has begun. */
  wrong(): Locked | null;
  /** It was not checked after all. */
  giveBack(): void;
}

/** A sign-in that is to replace all others. */
export interface OnlyDevice {
  file: DevicesFile; cookie: string;
  /** Ends all others and returns their ids. With `false` this one does not count either. */
  commit(isWanted: boolean): string[];
}

export interface Auth {
  /** Synchronous on purpose: no other try can run between the check and the count. */
  join(attempt: JoinAttempt): JoinResult;
  /** For a password, which takes a while to check. */
  beginTry(who: Tryer): Try | Locked;
  /** Returns the cookie. The caller has checked who it is. */
  signIn(remember: boolean, secure: boolean): string;
  /** `like`: remembered as that one is, or simply remembered. */
  prepareOnly(secure: boolean, like: string | null): OnlyDevice;
  /** Credential id for a request's cookies, or why there is none. */
  check(cookies: string | undefined, secure: boolean): { id: string } | { reason: 'none' | 'expired' };
  isActive(id: string): boolean;
  remove(id: string): void;
  /** The remembered devices, for the disk. */
  toFile(): DevicesFile;
}

export function newJoinCode(): string {
  return String(randomInt(1_000_000)).padStart(6, '0');
}

/** Different names, because cookies ignore ports and would overwrite each other. */
function cookieName(secure: boolean, kind: '' | '-player' | '-table' = ''): string {
  return `${secure ? '__Host-' : ''}dmtk${kind}`;
}

function setCookie(name: string, secure: boolean, value: string, maxAgeSec: number | null): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (secure) parts.push('Secure');
  if (maxAgeSec !== null) parts.push(`Max-Age=${maxAgeSec}`);
  return parts.join('; ');
}

export function clearedCookie(secure: boolean): string {
  return setCookie(cookieName(secure), secure, '', 0);
}

/** Another port of this host can set cookies with the same name, so there may be several. */
function readCookies(header: string | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of header?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) values.push(part.slice(at + 1).trim());
    if (values.length === MAX_COOKIES) break;
  }
  return values;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const newToken = (): string => randomBytes(32).toString('base64url');

/** The cookies that a phone and a table are known by. Neither is ever looked up among the DM's devices. */
export function deviceCookie(kind: 'player' | 'table', secure: boolean): {
  /** Hashes of the well-formed values. */
  read(header: string | undefined): string[];
  /** `header`: for Set-Cookie. */
  make(): { hash: string; header: string };
} {
  const name = cookieName(secure, `-${kind}`);
  return {
    read: (header) => readCookies(header, name).filter((token) => TOKEN.test(token)).map(hashOf),
    make() {
      const token = newToken();
      return { hash: hashOf(token), header: setCookie(name, secure, token, (COOKIE_DAYS * DAY_MS) / 1000) };
    },
  };
}

export function createAuth(joinCode: string, saved: DevicesFile | null): Auth {
  if (!CODE.test(joinCode)) throw new Error('The join code must be 6 digits.');
  const expected = Buffer.from(joinCode);
  const byHash = new Map<string, Credential>();
  for (const d of saved?.devices ?? []) {
    byHash.set(d.tokenHash, {
      id: d.id, tokenHash: d.tokenHash, secure: d.secure,
      expiresAt: Date.parse(d.expiresAt), remember: true,
    });
  }

  const byAddress = new Map<string, Tries>();
  const total: Tries = { wrong: [], lockedUntil: 0 };
  let tidiedAt = 0;

  /** Returns how to take it back. */
  function countWrong(tries: Tries, now: number, limit: number): () => void {
    if (tries.lockedUntil > now) return () => undefined;
    // A lock that is over starts a new count.
    tries.wrong = tries.lockedUntil > 0 ? [] : tries.wrong.filter(({ at }) => now - at < WINDOW_MS);
    const one = { at: now };
    tries.wrong.push(one);
    tries.lockedUntil = tries.wrong.length >= limit ? now + LOCK_MS : 0;
    return () => {
      if (!tries.wrong.includes(one)) return;
      tries.wrong = tries.wrong.filter((other) => other !== one);
      tries.lockedUntil = 0; // the lock needed every one of them
    };
  }

  function forgetOldTries(now: number): void {
    if (Math.abs(now - tidiedAt) < TIDY_MS) return;
    tidiedAt = now;
    for (const [key, { wrong, lockedUntil }] of byAddress) {
      if (lockedUntil <= now && wrong.every(({ at }) => now - at >= WINDOW_MS)) byAddress.delete(key);
    }
  }

  function beginTry({ address, own, isPublic = false }: Tryer): Try | Locked {
    const now = Date.now();
    forgetOldTries(now);
    const key = `${isPublic ? 'public ' : ''}${limitKey(address)}`;
    const tries = byAddress.get(key) ?? { wrong: [], lockedUntil: 0 };
    const lock = (): Locked | null => {
      // The lock on everyone spares the DM's own computer, so guests cannot shut the DM out. On the
      // public door there is none, or strangers could.
      const until = Math.max(tries.lockedUntil, own || isPublic ? 0 : total.lockedUntil);
      if (until <= now) return null;
      return { ok: false, error: 'locked', retryAfterSec: Math.ceil((until - now) / 1000) };
    };
    const locked = lock();
    if (locked) return locked;
    byAddress.set(key, tries);
    const uncount = countWrong(tries, now, TRIES_PER_ADDRESS);
    const uncountTotal = isPublic ? (): void => undefined : countWrong(total, now, TRIES_IN_TOTAL + 1);
    return {
      right() {
        uncountTotal();
        if (byAddress.get(key) === tries) byAddress.delete(key);
      },
      wrong: lock,
      giveBack() {
        uncount();
        uncountTotal();
      },
    };
  }

  function dropExpired(): void {
    const now = Date.now();
    for (const [hash, c] of byHash) if (c.expiresAt <= now) byHash.delete(hash);
  }

  function newCredential(remember: boolean, secure: boolean): { credential: Credential; cookie: string } {
    const token = newToken();
    const credential = {
      id: randomBytes(16).toString('hex'), tokenHash: hashOf(token), secure,
      expiresAt: Date.now() + CREDENTIAL_DAYS * DAY_MS, remember,
    };
    const maxAge = remember ? (COOKIE_DAYS * DAY_MS) / 1000 : null;
    return { credential, cookie: setCookie(cookieName(secure), secure, token, maxAge) };
  }

  function signIn(remember: boolean, secure: boolean): string {
    dropExpired();
    const { credential, cookie } = newCredential(remember, secure);
    byHash.set(credential.tokenHash, credential);
    return cookie;
  }

  const fileOf = (credentials: Credential[]): DevicesFile => ({
    version: 1,
    devices: credentials.filter((c) => c.remember).map((c) => ({
      id: c.id, tokenHash: c.tokenHash, secure: c.secure,
      expiresAt: new Date(c.expiresAt).toISOString(),
    })),
  });

  return {
    join({ code, remember, secure, ...who }) {
      const attempt = beginTry(who);
      if ('error' in attempt) return attempt;
      if (typeof code === 'string' && CODE.test(code) && timingSafeEqual(Buffer.from(code), expected)) {
        attempt.right();
        return { ok: true, cookie: signIn(remember, secure) };
      }
      return attempt.wrong() ?? { ok: false, error: 'wrong-code' };
    },
    beginTry, signIn,
    prepareOnly(secure, like) {
      const remember = like === null || [...byHash.values()].some((c) => c.id === like && c.remember);
      const { credential, cookie } = newCredential(remember, secure);
      return {
        file: fileOf([credential]), cookie,
        commit(isWanted) {
          const ended = [...byHash.values()].map((c) => c.id);
          byHash.clear();
          if (isWanted) byHash.set(credential.tokenHash, credential);
          return ended;
        },
      };
    },
    check(cookies, secure) {
      const tokens = readCookies(cookies, cookieName(secure));
      if (tokens.length === 0) return { reason: 'none' };
      const now = Date.now();
      for (const token of tokens) {
        const found = TOKEN.test(token) ? byHash.get(hashOf(token)) : undefined;
        if (found && found.secure === secure && found.expiresAt > now) return { id: found.id };
      }
      return { reason: 'expired' };
    },
    isActive(id) {
      const now = Date.now();
      return [...byHash.values()].some((c) => c.id === id && c.expiresAt > now);
    },
    remove(id) {
      for (const [hash, c] of byHash) if (c.id === id) byHash.delete(hash);
    },
    toFile() {
      dropExpired();
      return fileOf([...byHash.values()]);
    },
  };
}
