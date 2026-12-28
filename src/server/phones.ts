/** Who a phone is, what it asks for and which character it has. No timers, files or sockets. */
import { randomInt, timingSafeEqual } from 'node:crypto';
import { PHONE_LIMITS } from '../shared/protocol.ts';
import type { DeviceWord, DmPhones, GuestView, PlayerNews } from '../shared/protocol.ts';
import { deviceCookie } from './auth.ts';
import { newId, Refused } from './campaign.ts';
import type { PhoneRecord } from './store.ts';

const APPROVED_MS = 180 * 86_400_000;
/** Phones without a character that are remembered. With the approved ones they are fewer than there are numbers. */
const MAX_GUESTS = 64;
/** Of these, not connected and not waiting, from one address. The laptop is exempt. */
const MAX_IDLE_PER_ADDRESS = 8;
/** New requests of one phone, and from one address, before it must wait. */
const MAX_ASKS = 3;
const MAX_WRONG_KEYS = 5;
const WRONG_KEYS_MS = 60_000;
const LOCK_MS = 60_000;
/** Requests that were answered. All others that have ended were cancelled. */
const ANSWERED_KEPT = 200;
/** Without letters and digits that look alike. */
const KEY_LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const KEY_LENGTH = 8;

export interface Character { id: string; name: string; art: string; shown: boolean; known: boolean }
export interface PhonesOptions {
  saved: readonly PhoneRecord[]; key: string;
  /** Players have seen one of the characters, before the last restart. */
  seen: boolean;
  /** The clock that clients are told. */
  now(): number;
  /** All players, in the order of the Tokens tab. */
  characters(): readonly Character[];
}
export type AdmitResult =
  /** `cookie` is null if it has one already. */
  | { ok: true; cookie: string | null }
  | { ok: false; error: 'wrong-key' | 'full' }
  | { ok: false; error: 'locked'; retryAfterSec: number };
export interface Approval {
  /** For the file. Call when the write starts, so that two overlapping saves lose nothing. */
  records(): PhoneRecord[];
  /** Throws 'stale' if the character has gone. */
  commit(): void;
  /** The write failed: the request waits again. */
  giveUp(): void;
}
/** Refusals throw Refused. */
export interface Phones {
  admit(o: {
    cookies: string | undefined; secure: boolean; address: string; own: boolean; key: unknown;
    userAgent: string | undefined;
  }): AdmitResult;
  /** The phone's id. */
  check(cookies: string | undefined, secure: boolean): string | null;
  isKnown(phoneId: string): boolean;
  isApproved(phoneId: string): boolean;
  /** `own`: the DM's own computer. */
  joined(phoneId: string, address: string, own: boolean): void;
  left(phoneId: string): void;
  /** The private id of its character. The only source of it. */
  tokenOf(phoneId: string): string | null;
  ask(phoneId: string, characterId: string): void;
  cancel(phoneId: string): void;
  release(phoneId: string): void;
  /** Checks and holds the request. `replaces`: the phone that the DM saw with this character. */
  approve(requestId: string, replaces: string | null): Approval;
  refuse(requestId: string): void;
  remove(phoneId: string): void;
  /** Drops all guests and requests. Gives their ids. */
  newKey(key: string): string[];
  /** Call after every change of the campaign, and each minute. Drops what is out of date. True if anything changed. */
  tidy(): boolean;
  /** Another campaign is open: what players have seen starts again. */
  forgetSeen(): void;
  /** Players have seen one of the characters. For the file. */
  hasSeen(): boolean;
  guest(phoneId: string): Omit<GuestView, 'rev'>;
  dmPart(): Pick<DmPhones, 'waiting' | 'playing' | 'offered' | 'leftOut'>;
  records(): PhoneRecord[];
}

interface Request {
  id: string; tokenId: string;
  /** As it was on the list. */
  name: string;
  /** Rises with each request. */
  place: number;
  /** An approval is being written. */
  held: boolean;
}
interface Phone {
  id: string; tokenHash: string; secure: boolean; device: DeviceWord;
  /** Given with the first request. */
  number: number | null;
  /** `name`: the last known one. */
  plays: { tokenId: string; expiresAt: number; name: string } | null;
  request: Request | null;
  news: PlayerNews | null; mayAskAt: number;
  /** When it made its latest requests. */
  asks: readonly number[];
  /** The newest one, also while it is away. */
  address: string | null; own: boolean;
  connected: boolean; awaySince: number;
}

export function newPhoneKey(): string {
  return Array.from({ length: KEY_LENGTH }, () => KEY_LETTERS[randomInt(KEY_LETTERS.length)]).join('');
}

function deviceOf(userAgent = ''): DeviceWord {
  if (/iPhone|iPod/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/Android/.test(userAgent)) return 'Android';
  if (/Macintosh/.test(userAgent)) return 'Mac or iPad'; // an iPad calls itself a Mac
  return /Windows|Linux|CrOS/.test(userAgent) ? 'Computer' : null;
}

export function createPhones(o: PhonesOptions): Phones {
  const phones = new Map<string, Phone>();
  /** The ids that phones are told, by token id. */
  const pickIds = new Map<string, string>();
  const answered = new Set<string>();
  const wrongKeys = new Map<string, { at: number[]; lockedUntil: number }>();
  /** Until when nobody at this address may ask. */
  const waits = new Map<string, number>();
  /** The latest requests from each address. */
  const asks = new Map<string, readonly number[]>();
  let key = o.key;
  let places = 0;
  /** Players have seen one of the characters. It stays true when that one is renamed or deleted, while there is another. */
  let hasSeen = o.seen;

  const all = (): Phone[] => [...phones.values()];
  const waiting = (): (Phone & { request: Request })[] =>
    all().filter((p): p is Phone & { request: Request } => p.request !== null)
      .sort((a, b) => a.request.place - b.request.place);
  const playerOf = (tokenId: string): Phone | undefined => all().find((p) => p.plays?.tokenId === tokenId);
  const characterOf = (tokenId: string): Character | undefined => o.characters().find((c) => c.id === tokenId);

  function find(phoneId: string): Phone {
    const phone = phones.get(phoneId);
    if (!phone) throw new Error('Unknown phone.');
    return phone;
  }

  /** Everyone before players have seen anybody. Afterwards the name of who waits in the dark is not given away. */
  function offered(): Character[] {
    const characters = o.characters();
    const onlyKnown = hasSeen || characters.some((c) => c.known);
    return characters.filter((c) => c.shown && (c.known || !onlyKnown));
  }

  function pickIdOf(tokenId: string): string {
    const id = pickIds.get(tokenId) ?? newId();
    pickIds.set(tokenId, id);
    return id;
  }

  function newNumber(): number {
    const taken = new Set(all().map((p) => p.number));
    const free = Array.from({ length: 90 }, (_, i) => i + 10).filter((n) => !taken.has(n));
    const number = free[randomInt(free.length)];
    if (number === undefined) throw new Error('No number is free.');
    return number;
  }

  function tell(phone: Phone, kind: PlayerNews['kind'], name: string): void {
    phone.news = { id: randomInt(1, 2 ** 31), kind, name };
  }

  /** The address counts too, or a private tab would get round the wait. */
  function makeWait(phone: Phone): void {
    const until = o.now() + PHONE_LIMITS.askAgainMs;
    phone.mayAskAt = until;
    if (phone.own || phone.address === null) return;
    waits.set(phone.address, until);
    for (const other of all()) if (!other.own && other.address === phone.address) other.mayAskAt = until;
  }

  const recent = (times: readonly number[] = []): number[] => times.filter((at) => o.now() - at < PHONE_LIMITS.askAgainMs);
  /** Someone who keeps asking must not keep the DM's list moving. */
  function countAsk(phone: Phone): void {
    phone.asks = [...recent(phone.asks), o.now()];
    const beside = phone.own || phone.address === null ? [] : [...recent(asks.get(phone.address)), o.now()];
    if (phone.address !== null && beside.length > 0) asks.set(phone.address, beside);
    if (Math.max(phone.asks.length, beside.length) >= MAX_ASKS) makeWait(phone);
  }

  function endRequest(phone: Phone, how: 'answered' | 'cancelled'): void {
    if (!phone.request) return;
    if (how === 'answered') answered.add(phone.request.id);
    for (const id of answered) {
      if (answered.size <= ANSWERED_KEPT) break;
      answered.delete(id);
    }
    phone.request = null;
  }

  /** The phone with this request, if it can still be answered. */
  function toAnswer(requestId: string): Phone & { request: Request } {
    const phone = waiting().find((p) => p.request.id === requestId);
    if (!phone) throw new Refused(answered.has(requestId) ? 'answered' : 'cancelled');
    if (phone.request.held) throw new Refused('answered');
    return phone;
  }

  const recordOf = (p: Phone, tokenId: string, expiresAt: number): PhoneRecord => ({
    id: p.id, tokenHash: p.tokenHash, secure: p.secure, number: p.number ?? newNumber(), device: p.device, tokenId,
    expiresAt: new Date(expiresAt).toISOString(),
  });
  const records = (): PhoneRecord[] => all().flatMap((p) => (p.plays ? [recordOf(p, p.plays.tokenId, p.plays.expiresAt)] : []));

  function check(cookies: string | undefined, secure: boolean): string | null {
    for (const hash of deviceCookie('player', secure).read(cookies)) {
      const phone = all().find((p) => p.tokenHash === hash && p.secure === secure);
      if (phone) return phone.id;
    }
    return null;
  }

  /** Seconds until this address may try a key again, or 0. */
  function lockedFor(address: string): number {
    const now = o.now();
    for (const [other, tries] of wrongKeys) {
      if (tries.lockedUntil <= now && tries.at.every((at) => now - at >= WRONG_KEYS_MS)) wrongKeys.delete(other);
    }
    return Math.max(0, Math.ceil(((wrongKeys.get(address)?.lockedUntil ?? 0) - now) / 1000));
  }
  function countWrongKey(address: string): void {
    const now = o.now();
    const at = [...(wrongKeys.get(address)?.at ?? []).filter((time) => now - time < WRONG_KEYS_MS), now];
    wrongKeys.set(address, at.length < MAX_WRONG_KEYS ? { at, lockedUntil: 0 } : { at: [], lockedUntil: now + LOCK_MS });
  }
  function isKey(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const [given, expected] = [Buffer.from(value), Buffer.from(key)];
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** False if every guest is connected or waiting. */
  function makeRoom(address: string, own: boolean): boolean {
    const guests = all().filter((p) => !p.plays);
    const idle = guests.filter((p) => !p.connected && !p.request).sort((a, b) => a.awaySince - b.awaySince);
    // One address must not push out the guests of others.
    const beside = own ? [] : idle.filter((p) => p.address === address);
    if (beside[0] && beside.length >= MAX_IDLE_PER_ADDRESS) return phones.delete(beside[0].id);
    if (guests.length < MAX_GUESTS) return true;
    return idle[0] !== undefined && phones.delete(idle[0].id);
  }

  function add(phone: Pick<Phone, 'id' | 'tokenHash' | 'secure' | 'device'> & Partial<Phone>): void {
    phones.set(phone.id, {
      number: null, plays: null, request: null, news: null, mayAskAt: 0, asks: [], address: null, own: false,
      connected: false, awaySince: o.now(), ...phone,
    });
  }

  for (const { id, tokenHash, secure, device, number, tokenId, expiresAt } of o.saved) {
    // The file may have been edited by hand.
    if (Date.parse(expiresAt) <= Date.now() || records().length >= PHONE_LIMITS.approved) continue;
    if (phones.has(id) || playerOf(tokenId) || all().some((p) => p.number === number)) continue;
    add({ id, tokenHash, secure, device, number, plays: { tokenId, expiresAt: Date.parse(expiresAt), name: '' } });
  }

  return {
    check, records,
    admit({ cookies, secure, address, own, key: given, userAgent }) {
      if (check(cookies, secure) !== null) return { ok: true, cookie: null };
      const retryAfterSec = lockedFor(address);
      if (retryAfterSec > 0) return { ok: false, error: 'locked', retryAfterSec };
      if (!isKey(given)) {
        // Without a key nobody has guessed.
        if (given !== null) countWrongKey(address);
        const locked = lockedFor(address);
        return locked > 0 ? { ok: false, error: 'locked', retryAfterSec: locked } : { ok: false, error: 'wrong-key' };
      }
      if (!makeRoom(address, own)) return { ok: false, error: 'full' };
      const { hash, header } = deviceCookie('player', secure).make();
      add({ id: newId(), tokenHash: hash, secure, device: deviceOf(userAgent), address, own });
      return { ok: true, cookie: header };
    },
    isKnown: (phoneId) => phones.has(phoneId),
    isApproved: (phoneId) => (phones.get(phoneId)?.plays ?? null) !== null,
    tokenOf: (phoneId) => phones.get(phoneId)?.plays?.tokenId ?? null,
    joined(phoneId, address, own) {
      const phone = find(phoneId);
      Object.assign(phone, { address, own, connected: true });
      if (!own) phone.mayAskAt = Math.max(phone.mayAskAt, waits.get(address) ?? 0);
    },
    left(phoneId) {
      const phone = phones.get(phoneId);
      if (phone) Object.assign(phone, { connected: false, awaySince: o.now() });
    },

    ask(phoneId, characterId) {
      const phone = find(phoneId);
      if (phone.plays) throw new Refused('not-allowed');
      const character = offered().find((c) => pickIds.get(c.id) === characterId);
      if (!character) throw new Refused('unknown-character');
      const now = o.now();
      const addressWait = phone.own ? 0 : waits.get(phone.address ?? '') ?? 0;
      if (Math.max(phone.mayAskAt, addressWait) > now) throw new Refused('wait');
      if (phone.request?.tokenId === character.id) return;
      if (phone.request?.held) throw new Refused('stale');
      const others = waiting().filter((p) => p !== phone);
      const beside = others.filter((p) => p.address === phone.address);
      // One that is away gives way, or closing a private tab would shut its player out.
      const givesWay = beside.filter((p) => !p.connected && !p.request.held);
      if (givesWay.length < beside.length || others.length - givesWay.length >= PHONE_LIMITS.waiting) {
        throw new Refused('limit');
      }
      for (const other of givesWay) endRequest(other, 'cancelled');
      phone.number ??= newNumber();
      phone.news = null;
      places += 1;
      phone.request = { id: newId(), tokenId: character.id, name: character.name, place: places, held: false };
      countAsk(phone);
    },
    cancel(phoneId) {
      const phone = find(phoneId);
      if (phone.request?.held) throw new Refused('stale');
      endRequest(phone, 'cancelled');
    },
    release(phoneId) {
      const phone = find(phoneId);
      if (!phone.plays) return;
      phone.plays = null;
      phone.news = null;
    },

    approve(requestId, replaces) {
      const phone = toAnswer(requestId);
      const { request } = phone;
      const { tokenId } = request;
      if ((playerOf(tokenId)?.id ?? null) !== replaces) throw new Refused('stale');
      const held = waiting().filter((p) => p.request.held);
      if (held.some((p) => p.request.tokenId === tokenId)) throw new Refused('stale');
      const more = held.filter((p) => !playerOf(p.request.tokenId)).length;
      if (replaces === null && records().length + more >= PHONE_LIMITS.approved) throw new Refused('limit');
      request.held = true;
      const expiresAt = Date.now() + APPROVED_MS;
      return {
        records: () => [...records().filter((r) => r.tokenId !== tokenId), recordOf(phone, tokenId, expiresAt)],
        commit() {
          const character = characterOf(tokenId);
          if (!character) {
            endRequest(phone, 'cancelled');
            tell(phone, 'gone', request.name);
            throw new Refused('stale');
          }
          const before = playerOf(tokenId);
          if (before) {
            before.plays = null;
            tell(before, 'moved', character.name);
          }
          endRequest(phone, 'answered');
          phone.news = null;
          phone.plays = { tokenId, expiresAt, name: character.name };
          for (const other of waiting().filter((p) => p.request.tokenId === tokenId)) {
            tell(other, 'given', other.request.name);
            endRequest(other, 'answered');
          }
        },
        giveUp() {
          request.held = false;
        },
      };
    },
    refuse(requestId) {
      const phone = toAnswer(requestId);
      tell(phone, 'refused', phone.request.name);
      endRequest(phone, 'answered');
      makeWait(phone);
    },
    remove(phoneId) {
      const phone = phones.get(phoneId);
      if (!phone?.plays) return;
      tell(phone, 'removed', phone.plays.name);
      phone.plays = null;
      makeWait(phone);
    },
    newKey(next) {
      key = next;
      // One that is just being approved stays: the DM has let it in.
      const dropped = all().filter((p) => !p.plays && !p.request?.held).map(({ id }) => id);
      for (const id of dropped) phones.delete(id);
      return dropped;
    },

    tidy() {
      const characters = new Map(o.characters().map((c) => [c.id, c]));
      const now = o.now();
      let changed = false;
      hasSeen = characters.size > 0 && (hasSeen || [...characters.values()].some((c) => c.known));
      for (const id of pickIds.keys()) if (!characters.has(id)) pickIds.delete(id);
      for (const [address, until] of waits) if (until <= now) waits.delete(address);
      for (const [address, times] of asks) if (recent(times).length === 0) asks.delete(address);
      for (const phone of phones.values()) {
        const { plays, request } = phone;
        const character = characters.get(plays?.tokenId ?? request?.tokenId ?? '');
        if (plays && character) plays.name = character.name;
        if (plays && (!character || plays.expiresAt <= Date.now())) {
          phone.plays = null;
          if (character) phone.news = null;
          else tell(phone, 'deleted', plays.name);
          changed = true;
        }
        // While it is held, commit looks for the character.
        if (!request || request.held) continue;
        const isGone = !character?.shown;
        if (!isGone && (phone.connected || now - phone.awaySince < PHONE_LIMITS.awayMs)) continue;
        endRequest(phone, 'cancelled');
        if (isGone) tell(phone, 'gone', request.name);
        changed = true;
      }
      return changed;
    },
    forgetSeen() {
      hasSeen = false;
    },
    hasSeen: () => hasSeen,

    guest(phoneId) {
      const { request, number, news, mayAskAt } = find(phoneId);
      return {
        role: 'player', stage: 'guest',
        characters: offered().map(({ id, name, art }) =>
          ({ id: pickIdOf(id), name, art, taken: playerOf(id) !== undefined })),
        asked: request && { name: request.name, phone: number ?? 0 },
        news: news && { id: news.id, kind: news.kind, name: news.name },
        mayAskAt,
      };
    },
    dmPart() {
      const list = offered();
      const byToken = new Map(all().flatMap((p) => (p.plays ? [[p.plays.tokenId, p]] : [])));
      return {
        waiting: waiting().map(({ request, number, device }) => {
          const { name, art } = characterOf(request.tokenId) ?? { name: request.name, art: '' };
          const current = byToken.get(request.tokenId);
          return {
            id: request.id, tokenId: request.tokenId, name, art, number: number ?? 0, device,
            current: current ? { id: current.id, number: current.number ?? 0 } : null,
          };
        }),
        playing: o.characters().flatMap(({ id: tokenId, name, art }) => {
          const phone = byToken.get(tokenId);
          if (!phone) return [];
          const { id, number, device, connected } = phone;
          return [{ id, tokenId, name, art, number: number ?? 0, device, connected }];
        }),
        offered: list.map(({ name }) => name),
        leftOut: o.characters().some((c) => c.shown && !list.includes(c)),
      };
    },
  };
}
