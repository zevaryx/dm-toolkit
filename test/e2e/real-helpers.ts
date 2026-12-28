/**
 * Helpers for the tests against the real server: createApp, pages built by scripts/build.ts, real
 * Chromium. Each test file builds into its own temporary directory and uses its own data directory
 * and port, so the files can run alone or in parallel.
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect as tcpConnect, createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { buildWeb } from '../../scripts/build.ts';
import { createApp } from '../../src/server/app.ts';
import type { App } from '../../src/server/app.ts';
import { allowTable, PHONE_KEY, TABLE_COOKIE } from '../server/helpers.ts';
import { joinAsClient } from './dm-client.ts';
import type { DmClient } from './dm-client.ts';
import { openPhoneClient } from './phone-client.ts';
import type { PhoneClient } from './phone-client.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export { PHONE_KEY };
export const CODE = '482913';
export const HD = { viewport: { width: 1920, height: 1080 } };

export async function tempDir(t: TestContext, name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `dmtk-qa-${name}-`));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

export interface Server {
  readonly app: App;
  readonly url: string;
  port: number;
  dataDir: string;
  lines: string[];
  stop(): Promise<void>;
  start(): Promise<void>;
}

/**
 * The real server. `stop` then `start` is a restart on the same port and data directory. Pages of `openPage` may move
 * tokens at the table, unless `noTable`: then no table may until a DM allows one.
 */
export async function startServer(t: TestContext, { noTable = false } = {}): Promise<Server> {
  const root = await tempDir(t, 'root');
  await cp(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
  await buildWeb(root);
  const dataDir = await tempDir(t, 'data');
  if (!noTable) await allowTable(dataDir);
  await skipWelcome(dataDir);
  const lines: string[] = [];
  let app: App | null = null;
  const server: Server = {
    get app() {
      if (!app) throw new Error('The server is stopped');
      return app;
    },
    get url() {
      return `http://127.0.0.1:${server.port}`;
    },
    port: 0,
    dataDir,
    lines,
    async stop() {
      await app?.close();
      app = null;
    },
    async start() {
      app = await createApp({
        port: server.port, dataDir, host: '127.0.0.1', joinCode: CODE, phoneKey: PHONE_KEY,
        webDir: join(root, 'dist', 'web'), log: (line) => lines.push(line),
      });
      server.port = app.port;
    },
  };
  await server.start();
  t.after(() => server.stop());
  return server;
}

/**
 * Makes a new data folder look like one from an earlier version, which gets no welcome. That covers the map
 * and has tests of its own, in dm-access.test.ts.
 */
export async function skipWelcome(dataDir: string): Promise<void> {
  const path = join(dataDir, 'state.json');
  if (existsSync(path)) return;
  await mkdir(dataDir, { recursive: true });
  await writeFile(path, '{"version":1,"tokens":[],"fit":null,"lastTest":null}');
}

export async function startBrowser(t: TestContext, policy = 'no-user-gesture-required'): Promise<Browser> {
  const browser = await chromium.launch({ args: [`--autoplay-policy=${policy}`] });
  t.after(() => browser.close());
  return browser;
}

/** `newTable`: a browser without the cookie of the table that may move tokens. */
export type PageOptions = BrowserContextOptions & { newTable?: boolean };
export interface Opened { page: Page; problems: string[] }

export async function openPage(
  browser: Browser,
  url: string,
  { newTable = false, ...options }: PageOptions = {},
  prepare?: (page: Page) => Promise<void>,
): Promise<Opened> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  if (!newTable) {
    const [name = '', value = ''] = TABLE_COOKIE.split('=');
    await context.addCookies([{ name, value, domain: new URL(url).hostname, path: '/', httpOnly: true, sameSite: 'Strict' }]);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !/Failed to load resource|WebSocket connection/.test(text)) problems.push(text);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP: ${e.violatedDirective} ${e.blockedURI}`));
  });
  await prepare?.(page);
  await page.goto(url);
  return { page, problems };
}

/** Every tile in the light is drawn, with the newest table view. */
export async function pictureReady(page: Page): Promise<void> {
  await page.locator('#board[data-picture="ready"]').waitFor({ state: 'attached' });
}

/** The screen point, on an HD table with no fit, of the middle of a square of the 40 x 22 sample map at 1 inch. */
export const sampleSquare = (col: number, row: number): { x: number; y: number } =>
  ({ x: 160 + (col + 0.5) * 40, y: 100 + (row + 0.5) * 40 });

/** The mean brightness, 0 to 255, of the map picture in 12 x 12 canvas pixels around a screen point. 0 if there is no picture. */
export function brightnessAt(page: Page, { x, y }: { x: number; y: number }): Promise<number> {
  return page.evaluate((at) => {
    const canvas = document.querySelector<HTMLCanvasElement>('#picture canvas');
    if (!canvas) return 0;
    const box = canvas.getBoundingClientRect();
    const px = Math.round(((at.x - box.x) / box.width) * canvas.width);
    const py = Math.round(((at.y - box.y) / box.height) * canvas.height);
    const { data } = canvas.getContext('2d')!.getImageData(px - 6, py - 6, 12, 12);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
    return sum / (3 * 144);
  }, { x, y });
}

/** The DM without the DM page. Closed when the test ends. */
export async function startDmClient(t: TestContext, url: string): Promise<DmClient> {
  const dm = await joinAsClient(url, CODE);
  t.after(() => dm.close());
  return dm;
}

/** A phone without the page. Closed when the test ends. */
export async function startPhoneClient(t: TestContext, url: string, key: string | { cookie: string } = PHONE_KEY): Promise<PhoneClient> {
  const phone = await openPhoneClient(url, key);
  t.after(() => phone.close());
  return phone;
}

/** A table page that is connected, showing the map, with sound allowed. */
export async function openTable(
  browser: Browser, url: string, prepare?: (page: Page) => Promise<void>,
  options: PageOptions = HD,
): Promise<Opened> {
  const table = await openPage(browser, `${url}/table`, options, prepare);
  await pictureReady(table.page);
  await table.page.getByRole('button', { name: 'Start session' }).waitFor({ state: 'hidden' });
  return table;
}

export async function joinAsDm(page: Page): Promise<void> {
  await page.getByLabel('Join code').fill(CODE);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  // A new install has no tokens, so wait for the map.
  await page.locator('#viewport[data-picture="ready"]').waitFor();
}

export async function openDm(browser: Browser, url: string, options: BrowserContextOptions = {}): Promise<Opened> {
  const dm = await openPage(browser, url, options);
  await joinAsDm(dm.page);
  return dm;
}

export interface Proxy {
  port: number;
  url: string;
  /** Silently stops passing data in both directions. Nothing is closed; new connections hang. */
  block(): void;
  /**
   * Passes data again. `resend`: held bytes arrive late, as TCP retransmits after a short outage.
   * `discard`: connections that existed while blocked stay dead for ever.
   */
  unblock(mode: 'resend' | 'discard'): void;
}

export async function startProxy(t: TestContext, target: number, delayMs = 0): Promise<Proxy> {
  let blocked = false;
  interface Pair { sockets: [Socket, Socket]; held: (() => void)[]; dead: boolean }
  const pairs = new Set<Pair>();
  const server = createTcpServer((client) => {
    const upstream = tcpConnect(target, '127.0.0.1');
    const pair: Pair = { sockets: [client, upstream], held: [], dead: false };
    pairs.add(pair);
    const pass = (run: () => void): void => {
      const go = (): void => {
        if (pair.dead) return;
        if (blocked) pair.held.push(run);
        else run();
      };
      if (delayMs) setTimeout(go, delayMs);
      else go();
    };
    for (const [from, to] of [[client, upstream], [upstream, client]] as const) {
      from.setNoDelay(true);
      from.on('data', (chunk) => pass(() => void to.write(chunk)));
      from.on('end', () => pass(() => void to.end()));
      from.on('error', () => pass(() => void to.destroy()));
      from.on('close', () => pass(() => void to.destroy()));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    for (const pair of pairs) {
      pair.dead = true;
      for (const socket of pair.sockets) socket.destroy();
    }
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    block() {
      blocked = true;
    },
    unblock(mode) {
      blocked = false;
      for (const pair of pairs) {
        const held = pair.held.splice(0);
        if (mode === 'resend') for (const run of held) run();
        else if (held.length > 0) pair.dead = true;
      }
    },
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<number> {
  const from = performance.now();
  while (!(await check())) {
    if (performance.now() - from > ms) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await sleep(20);
  }
  return performance.now() - from;
}
