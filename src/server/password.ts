/** The DM's password: its file, hashing it, and a short queue so that hashing cannot use up the computer. */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { PASSWORD_LIMITS } from '../shared/access.ts';

export interface PasswordFile {
  /** Stands for the numbers in `scryptHash` too. */
  version: 1;
  /** Both in hex. */
  salt: string; hash: string;
  /** Set for the public address. One that is not may have crossed the Wi-Fi unencrypted. */
  public: boolean;
}

export type Hasher = (text: string, salt: Buffer) => Promise<Buffer>;

const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** Checks that wait while one runs. */
const MAX_WAITING = 4;

export const scryptHash: Hasher = (text, salt) =>
  new Promise((resolve, reject) => {
    const cost = { N: 65_536, r: 8, p: 2, maxmem: 128 * 1024 * 1024 };
    scrypt(text, salt, HASH_BYTES, cost, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** The same text for the same password, however a keyboard composes it. */
const normalised = (text: string): string => text.normalize('NFKC');
const lengthOf = (text: string): number => [...text].length;

/** Null if it cannot be a password of anyone, so that it is not worth a hash. */
export function toCheck(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const password = normalised(text);
  return lengthOf(password) > PASSWORD_LIMITS.max ? null : password;
}

/** Null if it may not become the password. */
export function toSet(text: string): string | null {
  const password = toCheck(text);
  return password === null || lengthOf(password) < PASSWORD_LIMITS.min ? null : password;
}

/** `password` from toSet. */
export async function makePassword(password: string, isPublic: boolean, hash: Hasher): Promise<PasswordFile> {
  const salt = randomBytes(SALT_BYTES);
  return { version: 1, salt: salt.toString('hex'), hash: (await hash(password, salt)).toString('hex'), public: isPublic };
}

/** `password` from toCheck or toSet. */
export async function isPassword(file: PasswordFile, password: string, hash: Hasher): Promise<boolean> {
  return timingSafeEqual(await hash(password, Buffer.from(file.salt, 'hex')), Buffer.from(file.hash, 'hex'));
}

function isHex(v: unknown, bytes: number): v is string {
  return typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v);
}

/** Throws if anything is not as it was written. */
export function readPassword(v: unknown): PasswordFile {
  if (typeof v !== 'object' || v === null || !('version' in v) || !('salt' in v) || !('hash' in v) || !('public' in v)) {
    throw new Error('expected a password file');
  }
  const { version, salt, hash, public: isPublic } = v;
  if (version !== 1 || !isHex(salt, SALT_BYTES) || !isHex(hash, HASH_BYTES) || typeof isPublic !== 'boolean') {
    throw new Error('unexpected value');
  }
  return { version, salt, hash, public: isPublic };
}

/** Runs one job at a time. Null if too many wait already. */
export function createHashQueue(): <T>(job: () => Promise<T>) => Promise<T> | null {
  let last: Promise<unknown> = Promise.resolve();
  let open = 0;
  return (job) => {
    if (open > MAX_WAITING) return null;
    open += 1;
    const result = last.then(job).finally(() => {
      open -= 1;
    });
    last = result.catch(() => undefined); // whoever asked handles it
    return result;
  };
}
