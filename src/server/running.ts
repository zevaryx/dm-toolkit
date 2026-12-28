/** What a running app leaves in the data folder for a second start, the local key, and opening the browser. */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { messageOf, replaceFile } from './store.ts';

interface RunningFile { version: 1; pid: number; port: number; key: string | null }

const PROBE_MS = 1000;
/** Some openers go on running as the browser itself. After this time one counts as working. */
const OPENER_MS = 3000;

export const newKey = (): string => randomBytes(32).toString('base64url');

/** Takes as long for a wrong key as for the right one. */
export function isSameKey(given: unknown, key: string): boolean {
  const [a, b] = [Buffer.from(typeof given === 'string' ? given : ''), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const pathIn = (dataDir: string): string => join(dataDir, 'running.json');
/** `localhost`, not a number, because the cookie belongs to the name that people type. */
const pageUrl = ({ port, key }: Pick<RunningFile, 'port' | 'key'>): string =>
  `http://localhost:${port}/${key === null ? '' : `#key=${key}`}`;

export interface Running {
  /** Once the app listens. */
  start(port: number): Promise<void>;
  /** True for the right key, which then stops working. There is none while there is a password. */
  use(key: unknown): boolean;
  /** The DM page on this computer, with the key if there is one. */
  url(): string;
  /** After the password was set: no key any more. */
  dropKey(): void;
  /** At a normal stop. */
  end(): Promise<void>;
}

export function createRunning(o: { dataDir: string; hasKey: boolean; log(line: string): void }): Running {
  let key = o.hasKey ? newKey() : null;
  let port: number | null = null;
  let queue: Promise<void> = Promise.resolve();

  /** The file only serves the shortcut, so the app goes on without it. */
  function write(): Promise<void> {
    queue = queue.then(async () => {
      if (port === null) return;
      const file: RunningFile = { version: 1, pid: process.pid, port, key };
      await replaceFile(pathIn(o.dataDir), `${JSON.stringify(file)}\n`);
    }).catch((error: unknown) => o.log(`Could not save ${pathIn(o.dataDir)}: ${messageOf(error)}`));
    return queue;
  }

  return {
    start(found) {
      port = found;
      return write();
    },
    use(given) {
      if (key === null || !isSameKey(given, key)) return false;
      key = newKey();
      void write();
      return true;
    },
    url: () => pageUrl({ port: port ?? 0, key }),
    dropKey() {
      key = null;
      void write();
    },
    async end() {
      port = null; // a write that still waits does nothing
      await queue;
      await rm(pathIn(o.dataDir), { force: true }).catch((error: unknown) => o.log(messageOf(error)));
    },
  };
}

function readRunning(v: unknown): Pick<RunningFile, 'port' | 'key'> | null {
  if (typeof v !== 'object' || v === null || !('port' in v) || !('key' in v)) return null;
  const { port, key } = v;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (key !== null && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key))) return null;
  return { port, key };
}

/** The address of the app that runs on this data. Null if it does not answer as this app. */
export async function findRunning(dataDir: string): Promise<string | null> {
  try {
    const running = readRunning(JSON.parse(await readFile(pathIn(dataDir), 'utf8')));
    if (!running) return null;
    const reply = await fetch(`http://127.0.0.1:${running.port}/api/session`,
      { redirect: 'error', signal: AbortSignal.timeout(PROBE_MS) });
    const body: unknown = await reply.json();
    const isApp = reply.ok && typeof body === 'object' && body !== null && 'signedIn' in body &&
      typeof body.signedIn === 'boolean';
    return isApp ? pageUrl(running) : null;
  } catch {
    return null; // no file, no answer, or another program: the normal start says what is wrong
  }
}

function openerFor(platform: NodeJS.Platform, url: string): [string, string[]] {
  switch (platform) {
    case 'win32': return ['rundll32', ['url.dll,FileProtocolHandler', url]];
    case 'darwin': return ['open', [url]];
    default: return ['xdg-open', [url]];
  }
}

/** Without a shell, so nothing in the address can be a command. False if it did not work. */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  return new Promise((resolve) => {
    const [command, args] = openerFor(platform, url);
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    const timer = setTimeout(() => resolve(true), OPENER_MS);
    const settle = (worked: boolean): void => {
      clearTimeout(timer);
      resolve(worked);
    };
    child.once('error', () => settle(false));
    child.once('exit', (code) => settle(code === 0));
    child.unref();
  });
}
