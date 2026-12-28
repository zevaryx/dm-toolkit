import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../../src/server/app.ts';
import { deviceCookie } from '../../src/server/auth.ts';
import type { App, AppOptions } from '../../src/server/app.ts';
import { createNewPortraits } from '../../src/server/character-http.ts';
import type { SessionOptions } from '../../src/server/session.ts';
import type { PhoneRecord, PhonesFile } from '../../src/server/store.ts';
import type {
  Command, DmView, GameView, GuestView, Result, Role, ServerMessage, TableStatus, TableView, View,
} from '../../src/shared/protocol.ts';
import { STARTER_MAPS, STARTER_TOKENS } from '../../src/shared/starters.ts';
import { fakeImages } from './fake-images.ts';

export const CODE = '918273';
export const PHONE_KEY = 'KEYFGH23';
/** The table that may move tokens, unless a test says otherwise. */
export const TABLE_COOKIE = `dmtk-table=${'t'.repeat(43)}`;
export const TABLE_HASH = deviceCookie('table', false).read(TABLE_COOKIE)[0] ?? '';
/** For a session without an app. Nothing is saved. */
export const testPhones = (saved: Partial<PhonesFile> = {}): SessionOptions['phones'] => ({
  saved: { version: 1, table: TABLE_HASH, seen: false, phones: [], ...saved }, key: PHONE_KEY,
  store: { savePhonesNow: async (_file, commit) => commit(), savePhonesSoon: () => undefined },
  addresses: ['192.168.1.20'], port: () => 3000,
});
type Prep = Pick<SessionOptions, 'rules' | 'portraits' | 'newPortraits' | 'imports'>;
/** For a session without an app: no rules, no portraits, and no campaign file that waits. */
export const testPrep = (parts: Partial<Prep> = {}): Prep => ({
  rules: { index: async () => null, entry: async () => null },
  portraits: {
    sync: async () => undefined, artFor: () => null, state: () => 'missing', get: () => null, forgetAll: () => undefined,
  },
  newPortraits: createNewPortraits(),
  imports: { has: () => false, forget: async () => undefined, replace: async () => ({ ok: false, error: 'unknown-import' }) },
  ...parts,
});
export const SCREEN: TableStatus = {
  screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: null,
};

const cleanups = new WeakMap<TestContext, (() => unknown)[]>();

/**
 * Runs `job` after the test, last added first, so that an app is closed before its folder is deleted.
 * `t.after` runs in the order of adding, and one that fails skips the rest: an app then stays open and the run hangs.
 */
export function atEnd(t: TestContext, job: () => unknown): void {
  const known = cleanups.get(t);
  if (known) {
    known.push(job);
    return;
  }
  const jobs = [job];
  cleanups.set(t, jobs);
  t.after(async () => {
    const errors: unknown[] = [];
    for (const next of jobs.reverse()) {
      try {
        await next();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  });
}

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dmtk-'));
  atEnd(t, () => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Fake built pages and starter files, laid out as in the repository. */
export async function fakePages(root: string): Promise<{ webDir: string; assetsDir: string }> {
  const webDir = join(root, 'dist', 'web');
  const assetsDir = join(root, 'assets');
  await mkdir(webDir, { recursive: true });
  await mkdir(join(assetsDir, 'maps'), { recursive: true });
  await mkdir(join(assetsDir, 'tokens'), { recursive: true });
  for (const page of ['dm', 'table', 'phone', 'player']) {
    for (const type of ['html', 'js', 'css']) await writeFile(join(webDir, `${page}.${type}`), `${page} ${type}`);
  }
  await writeFile(join(webDir, 'build.txt'), 'build-1\n');
  for (const { id } of STARTER_MAPS) await writeFile(join(assetsDir, 'maps', `${id}.png`), 'fake png');
  for (const { id } of STARTER_TOKENS) await writeFile(join(assetsDir, 'tokens', `${id}.svg`), '<svg/>');
  return { webDir, assetsDir };
}

/** Lets the table with TABLE_COOKIE move tokens, unless the folder has a file already. */
export async function allowTable(dataDir: string, phones: PhoneRecord[] = []): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file: PhonesFile = { version: 1, table: TABLE_HASH, seen: false, phones };
  await writeFile(join(dataDir, 'phones.json'), JSON.stringify(file), { flag: 'wx' }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  });
}

export interface TestApp extends App { dir: string; dataDir: string; lines: string[] }

export async function startApp(
  t: TestContext, extra: Partial<AppOptions> = {}, dir?: string, { newTable = false } = {},
): Promise<TestApp> {
  const root = dir ?? (await tempDir(t));
  const pages = await fakePages(root);
  const lines: string[] = [];
  const dataDir = join(root, 'data');
  if (!newTable) await allowTable(dataDir);
  const app = await createApp({
    port: 0, host: '127.0.0.1', joinCode: CODE, phoneKey: PHONE_KEY, dataDir, images: fakeImages(dataDir), ...pages,
    log: (line) => lines.push(line), ...extra,
  });
  atEnd(t, () => app.close());
  return { ...app, dir: root, dataDir, lines };
}

export interface Reply { status: number; headers: IncomingHttpHeaders; body: string }

/** node:http instead of fetch, which does not allow setting Host or Origin. */
export async function http(
  port: number, method: string, path: string,
  o: { headers?: Record<string, string>; body?: string; from?: string } = {},
): Promise<Reply> {
  const req = request({
    host: '127.0.0.1', port, method, path, headers: o.headers, localAddress: o.from, agent: false,
  });
  req.end(o.body);
  const [res] = await once(req, 'response');
  res.setEncoding('utf8');
  let body = '';
  for await (const chunk of res) body += chunk;
  return { status: res.statusCode, headers: res.headers, body };
}

export function post(
  port: number, path: string, body: unknown, headers: Record<string, string> = {}, from?: string,
): Promise<Reply> {
  return http(port, 'POST', path, {
    headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body), from,
  });
}

/** The cookie to send back, from a reply's Set-Cookie. */
export function cookieOf(reply: Reply): string {
  return reply.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
}

export async function join6(port: number, remember = true): Promise<string> {
  return cookieOf(await post(port, '/api/join', { code: CODE, remember }));
}

export async function until<T>(get: () => T | undefined | false | null, what: string): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const value = get();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Scans the code. Gives the cookie of the phone. */
export async function scan(port: number, from?: string, key = PHONE_KEY): Promise<string> {
  const reply = await post(port, '/api/play', { key }, {}, from);
  if (reply.status !== 200) throw new Error(`The key was refused: ${reply.status} ${reply.body}`);
  return cookieOf(reply);
}

let nextClient = 1;

export interface OpenOptions {
  /** Default for a table: the one that may move tokens. Empty: none. */
  cookie?: string; client?: string; origin?: string | null; host?: string; from?: string; path?: string;
}

/** A raw client: records everything it receives, and how it ended. */
export class Client {
  readonly ws: WebSocket;
  readonly raw: string[] = [];
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;
  refusedWith: number | null = null;
  private nextId = 1;

  constructor(port: number, role: Role, o: OpenOptions = {}) {
    const client = o.client ?? `client-${nextClient++}`;
    const headers: Record<string, string> = {};
    if (o.origin !== null) headers.origin = o.origin ?? `http://127.0.0.1:${port}`;
    const cookie = o.cookie ?? (role === 'table' ? TABLE_COOKIE : '');
    if (cookie) headers.cookie = cookie;
    if (o.host) headers.host = o.host;
    this.ws = new WebSocket(
      `ws://127.0.0.1:${port}${o.path ?? `/ws?role=${role}&client=${client}`}`,
      { headers, localAddress: o.from },
    );
    this.ws.on('message', (data) => {
      this.raw.push(data.toString());
      this.messages.push(JSON.parse(data.toString()));
    });
    this.ws.on('close', (code) => (this.closeCode = code));
    this.ws.on('unexpected-response', (_req, res) => {
      this.refusedWith = res.statusCode ?? 0;
      res.resume();
      this.ws.terminate();
    });
    this.ws.on('error', () => undefined);
  }

  /** Resolves with the result; checks nothing about views. */
  async send(cmd: Command | { name: string }): Promise<Result> {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ t: 'cmd', id, cmd }));
    const found = await until(() => this.messages.find((m) => m.t === 'result' && m.id === id), `result ${id}`);
    if (found.t !== 'result') throw new Error('not a result');
    return found.result;
  }

  get dm(): DmView {
    const view = this.lastView();
    if (view?.role !== 'dm') throw new Error('no DM view yet');
    return view;
  }
  get table(): TableView {
    const view = this.lastView();
    if (view?.role !== 'table') throw new Error('no table view yet');
    return view;
  }
  get guest(): GuestView {
    const view = this.lastView();
    if (view?.role !== 'player' || view.stage !== 'guest') throw new Error('not a guest');
    return view;
  }
  get game(): GameView {
    const view = this.lastView();
    if (view?.role !== 'player' || view.stage !== 'playing') throw new Error('not playing');
    return view;
  }
  private lastView(): View | undefined {
    const last = this.messages.findLast((m) => m.t === 'view');
    return last?.t === 'view' ? last.view : undefined;
  }

  ready(): Promise<unknown> {
    return until(() => this.messages.some((m) => m.t === 'view'), 'the first view');
  }
  closed(): Promise<number> {
    return until(() => this.closeCode !== null && { code: this.closeCode }, 'a close').then((c) => c.code);
  }
  refused(): Promise<number> {
    return until(() => this.refusedWith, 'a refusal');
  }
}

export async function openDm(port: number, cookie: string, o: OpenOptions = {}): Promise<Client> {
  const client = new Client(port, 'dm', { ...o, cookie });
  await client.ready();
  return client;
}

/** A table that has already described its screen. */
export async function openTable(port: number, o: OpenOptions = {}): Promise<Client> {
  const client = new Client(port, 'table', o);
  await client.ready();
  await client.send({ name: 'table.status', status: SCREEN });
  return client;
}

/** A phone that has scanned the code, or comes back with its cookie. */
export async function openPhone(port: number, o: OpenOptions = {}): Promise<Client & { cookie: string }> {
  const cookie = o.cookie ?? (await scan(port, o.from));
  const client = Object.assign(new Client(port, 'player', { ...o, cookie }), { cookie });
  await client.ready();
  return client;
}

/** The phone asks, and the DM says yes. */
export async function play(dm: Client, phone: Client, name: string): Promise<void> {
  const row = await until(() => phone.guest.characters.find((c) => c.name === name), `${name} on the list`);
  const asked = await phone.send({ name: 'player.ask', characterId: row.id });
  if (!asked.ok) throw new Error(`asking: ${asked.error}`);
  const number = phone.guest.asked?.phone;
  const request = await until(() => dm.dm.phones.waiting.find((w) => w.number === number), 'the request');
  const approved = await dm.send({ name: 'phone.approve', requestId: request.id, replaces: request.current?.id ?? null });
  if (!approved.ok) throw new Error(`approving: ${approved.error}`);
}
