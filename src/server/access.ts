/** Who may sign in, how, and what is in force: the join code, the password, the setup key, the local key. */
import { CONFIRM_MS } from '../shared/access.ts';
import type { AccessError, AccessRefusal, Install, SessionAnswer, SignInWay } from '../shared/access.ts';
import type { Auth, OnlyDevice, Tryer } from './auth.ts';
import { isHomeAddress } from './network.ts';
import { createHashQueue, isPassword, makePassword, scryptHash, toCheck, toSet } from './password.ts';
import type { Hasher, PasswordFile } from './password.ts';
import { isSameKey, newKey } from './running.ts';
import type { PasswordChange } from './store.ts';

/** With `cookie`, for Set-Cookie, it worked. `own`: the sign-in that asked, which has ended too. */
export type Outcome = { cookie: string; own: string | null } | AccessRefusal;

/** A wrong `current` password is not a sign-in that failed: /api/password and /api/confirm answer 403 to it. */
export const ACCESS_STATUS: Record<AccessError, number> = {
  'signed-out': 401, 'wrong-code': 401, 'wrong-key': 401, 'wrong-password': 401,
  'use-https': 403, 'other-way': 409, stale: 409, 'bad-password': 422, locked: 429, busy: 503, 'save-failed': 507,
};

/** Who asks, as http.ts knows it. */
export interface Asker extends Tryer {
  isPublic: boolean;
  /** The browser's side is HTTPS. */
  secure: boolean;
}

export interface AccessInfo {
  version: string; install: Install;
  /** Null if no home address is known. */
  home(): { dm: string; table: string } | null;
  isNew(): boolean;
}

export interface AccessOptions {
  auth: Auth;
  /** The saved password, whether or not it is in force. */
  saved?: PasswordFile | null;
  /** Such as https://dnd.example.com. Null: there is no public door. */
  publicUrl?: string | null;
  /** Default: scrypt. Tests take a quick one. */
  hash?: Hasher;
  /** In ms, and it never jumps. Tests give their own. */
  now?(): number;
  /** Default: refuses, for an app without storage. */
  save?(change: PasswordChange): Promise<void>;
  useLocalKey?(key: unknown): boolean;
  /** The password counts now. */
  onPassword?(): void;
  closeDevice?(id: string): void;
  info?: AccessInfo;
  /** A signed-in DM reached the app at this home address. */
  learnAddress?(address: string): void;
  log(line: string): void;
}

export interface Access {
  hasPassword(): boolean;
  /** The public door lets a DM in, and so plain HTTP at home no longer does. Can begin at any time. */
  publicOn(): boolean;
  /** The link for the first password. Null if it is not needed, or was used. */
  setupUrl(): string | null;
  session(o: { device: { id: string } | { reason: 'none' | 'expired' }; isPublic: boolean; dmAllowed: boolean; host: string }): SessionAnswer;
  /** `body` with a code, a password or a local key. */
  join(asker: Asker, body: object, remember: boolean): Promise<Outcome>;
  /** `signedInAs` is asked again after every wait. */
  change(asker: Asker, signedInAs: () => string | null, current: string | null, next: string): Promise<Outcome>;
  /**
   * The password once more, for the device that is signed in. Null: it is right, and counts for CONFIRM_MS, or
   * until the sign-in ends or the password changes.
   */
  confirm(asker: Asker, signedInAs: () => string | null, password: string): Promise<AccessRefusal | null>;
  /** There is a password, and this device has not given it again lately. */
  needsConfirm(deviceId: string): boolean;
  /** The first password for the public address. */
  setUp(asker: Asker, key: string, next: string): Promise<Outcome>;
}

/** From inside a change that is being saved: the sign-in ended meanwhile. */
class SignedOut extends Error {}

const refuse = (error: AccessError): AccessRefusal => ({ error });

const MAX_WRONG_LINES_PER_MINUTE = 30;

const NO_INFO: AccessInfo = { version: 'unknown', install: 'source', home: () => null, isNew: () => false };

export function createAccess(o: AccessOptions): Access {
  const { auth, publicUrl = null, hash = scryptHash, now = () => performance.now(), info = NO_INFO } = o;
  let password = o.saved ?? null;
  /** One each, so that the internet cannot keep the home waiting. */
  const queues = { home: createHashQueue(), public: createHashQueue() };
  /** Until when a device counts as confirmed, by its id. */
  const confirmed = new Map<string, number>();
  let lastChange: Promise<unknown> = Promise.resolve();
  let linesSince = -Infinity;
  let lines = 0;

  /** With a public address, one that may have crossed the Wi-Fi unencrypted counts as none. */
  const inForce = (): PasswordFile | null => (publicUrl === null || password?.public ? password : null);
  const publicOn = (): boolean => publicUrl !== null && inForce() !== null;
  let setupKey = publicUrl !== null && !inForce() ? newKey() : null;

  /** Strangers can cause these at will on the public door. */
  function logWrong(address: string): void {
    const at = performance.now();
    if (at - linesSince >= 60_000) {
      linesSince = at;
      lines = 0;
    }
    lines += 1;
    if (lines <= MAX_WRONG_LINES_PER_MINUTE) o.log(`Wrong password from ${address}.`);
  }

  /** Changes run one after the other. */
  function inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = lastChange.then(job);
    lastChange = result.catch(() => undefined); // whoever asked handles it
    return result;
  }

  /** Checks a password that must be `file`. If it is right, `then` runs in the same turn. */
  async function check<T>(
    asker: Asker, file: PasswordFile, text: unknown, then: () => Promise<T>,
  ): Promise<{ value: T } | AccessRefusal> {
    const attempt = auth.beginTry(asker);
    if ('error' in attempt) return { error: attempt.error, retryAfterSec: attempt.retryAfterSec };
    const wrong = (): AccessRefusal => {
      logWrong(asker.address);
      const locked = attempt.wrong();
      return locked ? { error: locked.error, retryAfterSec: locked.retryAfterSec } : refuse('wrong-password');
    };
    const given = toCheck(text);
    if (given === null) return wrong();
    try {
      const turn = queues[asker.isPublic ? 'public' : 'home'](async () => {
        return (await isPassword(file, given, hash)) ? { value: await then() } : null;
      });
      if (!turn) {
        attempt.giveBack();
        return refuse('busy');
      }
      // Another device may have changed the password meanwhile.
      const result = await turn;
      if (!result || inForce() !== file) return wrong();
      attempt.right();
      return result;
    } catch (error) {
      attempt.giveBack();
      throw error;
    }
  }

  /** Saves the password, and only then ends every older sign-in. */
  async function put(
    next: PasswordFile, only: OnlyDevice, signedInAs: (() => string | null) | null,
  ): Promise<Outcome> {
    if (!o.save) throw new Error('There is no place to save a password.');
    const own = signedInAs?.() ?? null;
    const isWanted = (): boolean => signedInAs === null || signedInAs() !== null;
    let isKept = false;
    try {
      await o.save({
        password: next, devices: only.file, devicesNow: () => auth.toFile(),
        check() {
          if (!isWanted()) throw new SignedOut();
        },
        commit() {
          isKept = isWanted();
          password = next;
          confirmed.clear();
          setupKey = null;
          for (const id of only.commit(isKept)) if (id !== own) o.closeDevice?.(id);
          o.onPassword?.();
        },
      });
    } catch (error) {
      if (error instanceof SignedOut) return refuse('signed-out');
      return refuse('save-failed'); // the store has told the cause
    }
    return isKept ? { cookie: only.cookie, own } : refuse('signed-out');
  }

  return {
    hasPassword: () => inForce() !== null,
    publicOn,
    setupUrl: () => (setupKey === null ? null : `${publicUrl}/#setup=${setupKey}`),

    session({ device, isPublic, dmAllowed, host }) {
      if ('id' in device) {
        const name = host.replace(/:\d+$/, '');
        if (!isPublic && isHomeAddress(name)) o.learnAddress?.(name);
        return {
          signedIn: true, welcome: info.isNew(), hasPassword: inForce() !== null, publicUrl, isPublic,
          version: info.version, install: info.install, home: info.home(),
        };
      }
      const way: SignInWay = !dmAllowed ? 'https'
        : inForce() ? 'password'
        : isPublic ? 'setup'
        : 'code';
      return {
        signedIn: false, reason: device.reason, way, isPublic,
        // Without a password there, the public address is no other way in.
        publicUrl: way === 'https' && publicOn() ? publicUrl : null,
      };
    },

    async join(asker, body, remember) {
      const { isPublic, own, secure, address } = asker;
      const file = inForce();
      if ('password' in body) {
        if (!file) return refuse('other-way');
        const checked = await check(asker, file, body.password, async () => undefined);
        return 'error' in checked ? checked : { cookie: auth.signIn(remember, secure), own: null };
      }
      if (file || isPublic) return refuse('other-way');
      if ('key' in body) {
        // Only the browser that this computer opened has it.
        if (secure || !own || !o.useLocalKey?.(body.key)) return refuse('wrong-key');
        return { cookie: auth.signIn(remember, secure), own: null };
      }
      const result = auth.join({ ...asker, code: 'code' in body ? body.code : undefined, remember });
      if (result.ok) return { cookie: result.cookie, own: null };
      if (result.error === 'wrong-code') o.log(`Wrong join code from ${address}.`);
      const { ok: _, ...refusal } = result;
      return refusal;
    },

    change: (asker, signedInAs, current, next) =>
      inTurn(async () => {
        const id = signedInAs();
        if (id === null) return refuse('signed-out');
        const wanted = toSet(next);
        if (wanted === null) return refuse('bad-password');
        const file = inForce();
        if ((current === null) !== (file === null)) return refuse('stale');
        if (file === null && publicUrl !== null) return refuse('stale');
        const make = (): Promise<PasswordFile> => makePassword(wanted, publicUrl !== null, hash);
        const made = file ? await check(asker, file, current, make) : { value: await make() };
        if ('error' in made) return made;
        if (signedInAs() !== id) return refuse('signed-out');
        return put(made.value, auth.prepareOnly(asker.secure, id), signedInAs);
      }),

    async confirm(asker, signedInAs, text) {
      const id = signedInAs();
      if (id === null) return refuse('signed-out');
      const file = inForce();
      if (!file) return refuse('stale');
      const checked = await check(asker, file, text, async () => undefined);
      if ('error' in checked) return checked;
      // A change of password meanwhile has ended this sign-in too.
      if (signedInAs() !== id) return refuse('signed-out');
      for (const [old, until] of confirmed) if (until <= now() || !auth.isActive(old)) confirmed.delete(old);
      confirmed.set(id, now() + CONFIRM_MS);
      return null;
    },
    needsConfirm: (deviceId) => inForce() !== null && (confirmed.get(deviceId) ?? -Infinity) <= now(),

    setUp: (asker, key, next) =>
      inTurn(async () => {
        if (inForce()) return refuse('other-way');
        // Before any hashing, or strangers could keep the computer busy.
        if (setupKey === null || !isSameKey(key, setupKey)) return refuse('wrong-key');
        const wanted = toSet(next);
        if (wanted === null) return refuse('bad-password');
        if (password && (await isPassword(password, wanted, hash))) return refuse('bad-password');
        return put(await makePassword(wanted, true, hash), auth.prepareOnly(asker.secure, null), null);
      }),
  };
}
