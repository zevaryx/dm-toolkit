/** Join code, limits on wrong tries, signed-in devices, and the cookies of all kinds of screens. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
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
const MAX_COOKIES = 10;
const CODE = /^[0-9]{6}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

interface Credential { id: string; tokenHash: string; secure: boolean; expiresAt: number; remember: boolean }
interface Tries { wrongAt: number[]; lockedUntil: number }

export type JoinResult =
  | { ok: true; cookie: string }
  | { ok: false; error: 'wrong-code' }
  | { ok: false; error: 'locked'; retryAfterSec: number };

export interface JoinAttempt {
  address: string;
  /** True for the DM's own computer. */
  own: boolean;
  /** As received: anything that is not a 6-digit string is a wrong try. */
  code: unknown;
  remember: boolean;
  /** True if it came over HTTPS. */
  secure: boolean;
}

export interface Auth {
  /** Synchronous on purpose: no other try can run between the check and the count. */
  join(attempt: JoinAttempt): JoinResult;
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
  const total: Tries = { wrongAt: [], lockedUntil: 0 };

  function countWrong(tries: Tries, now: number, limit: number): void {
    tries.wrongAt = tries.wrongAt.filter((at) => now - at < WINDOW_MS);
    tries.wrongAt.push(now);
    if (tries.wrongAt.length >= limit) {
      tries.wrongAt = [];
      tries.lockedUntil = now + LOCK_MS;
    }
  }

  function forgetOldTries(now: number): void {
    for (const [address, { wrongAt, lockedUntil }] of byAddress) {
      if (lockedUntil <= now && wrongAt.every((at) => now - at >= WINDOW_MS)) byAddress.delete(address);
    }
  }

  function dropExpired(): void {
    const now = Date.now();
    for (const [hash, c] of byHash) if (c.expiresAt <= now) byHash.delete(hash);
  }

  function addCredential(remember: boolean, secure: boolean): string {
    dropExpired();
    const token = newToken();
    const tokenHash = hashOf(token);
    byHash.set(tokenHash, {
      id: randomBytes(16).toString('hex'), tokenHash, secure,
      expiresAt: Date.now() + CREDENTIAL_DAYS * DAY_MS, remember,
    });
    return setCookie(cookieName(secure), secure, token, remember ? (COOKIE_DAYS * DAY_MS) / 1000 : null);
  }

  return {
    join({ address, own, code, remember, secure }) {
      const now = Date.now();
      forgetOldTries(now);
      const tries = byAddress.get(address) ?? { wrongAt: [], lockedUntil: 0 };
      const lock = (): JoinResult | null => {
        // The lock on everyone spares the DM's own computer, so guests cannot shut the DM out.
        const until = Math.max(tries.lockedUntil, own ? 0 : total.lockedUntil);
        if (until <= now) return null;
        return { ok: false, error: 'locked', retryAfterSec: Math.ceil((until - now) / 1000) };
      };

      const locked = lock();
      if (locked) return locked;
      if (typeof code === 'string' && CODE.test(code) && timingSafeEqual(Buffer.from(code), expected)) {
        byAddress.delete(address);
        return { ok: true, cookie: addCredential(remember, secure) };
      }
      byAddress.set(address, tries);
      countWrong(tries, now, TRIES_PER_ADDRESS);
      countWrong(total, now, TRIES_IN_TOTAL + 1);
      return lock() ?? { ok: false, error: 'wrong-code' };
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
      return {
        version: 1,
        devices: [...byHash.values()].filter((c) => c.remember).map((c) => ({
          id: c.id, tokenHash: c.tokenHash, secure: c.secure,
          expiresAt: new Date(c.expiresAt).toISOString(),
        })),
      };
    },
  };
}
