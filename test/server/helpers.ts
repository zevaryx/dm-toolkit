import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../../src/server/app.ts';
import type { App, AppOptions } from '../../src/server/app.ts';
import type {
  Command, DmView, Result, Role, ServerMessage, TableStatus, TableView,
} from '../../src/shared/protocol.ts';

export const CODE = '918273';
export const SCREEN: TableStatus = {
  screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready',
};

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dmtk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Fake built pages and map, laid out as in the repository. */
export async function fakePages(root: string): Promise<{ webDir: string; mapFile: string }> {
  const webDir = join(root, 'dist', 'web');
  const mapDir = join(root, 'assets', 'maps');
  await mkdir(webDir, { recursive: true });
  await mkdir(mapDir, { recursive: true });
  for (const page of ['dm', 'table']) {
    for (const type of ['html', 'js', 'css']) await writeFile(join(webDir, `${page}.${type}`), `${page} ${type}`);
  }
  await writeFile(join(webDir, 'build.txt'), 'build-1\n');
  const mapFile = join(mapDir, 'sample.png');
  await writeFile(mapFile, 'fake png');
  return { webDir, mapFile };
}

export interface TestApp extends App { dir: string; dataDir: string; lines: string[] }

export async function startApp(
  t: TestContext, extra: Partial<AppOptions> = {}, dir?: string,
): Promise<TestApp> {
  const root = dir ?? (await tempDir(t));
  const pages = await fakePages(root);
  const lines: string[] = [];
  const dataDir = join(root, 'data');
  const app = await createApp({
    port: 0, host: '127.0.0.1', joinCode: CODE, dataDir, ...pages,
    log: (line) => lines.push(line), ...extra,
  });
  t.after(() => app.close());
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

let nextClient = 1;

export interface OpenOptions {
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
    if (o.cookie) headers.cookie = o.cookie;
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
  private lastView(): DmView | TableView | undefined {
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
