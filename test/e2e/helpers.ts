/**
 * The app the browser tests run against. `startApp` has the shape of the design's `createApp`
 * (src/server/app.ts), so tests that only use the pages can switch to it by changing
 * `startApp`. Tests that reach into `app.fake` need the fake.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TestContext } from 'node:test';
import { chromium } from 'playwright';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { checkFit, defaultCorners, rescale } from '../../src/shared/fit.ts';
import { summarise } from '../../src/shared/loadtest.ts';
import { COMMAND_ROLES, TIMING } from '../../src/shared/protocol.ts';
import type {
  ClientMessage, Command, CommandName, DmActivity, DmView, ErrorCode, Fit, FitDraft, MapInfo,
  Result, Role, ServerMessage, TableActivity, TableStatus, TableView, TestPhase, TestResult,
  TestSample, TokenView,
} from '../../src/shared/protocol.ts';
import { parseYouTubeId } from '../../src/shared/youtube.ts';

const root = new URL('../../', import.meta.url);
const TEST_MS = 120_000;

interface TestState {
  phase: TestPhase; videoId: string | null; startedAt: number; samples: TestSample[];
}
interface Client { ws: WebSocket; role: Role; status: TableStatus | null }

export interface Fake {
  readonly commands: Command[];
  readonly state: {
    tokens: TokenView[]; fit: Fit | null; draft: FitDraft | null; test: TestState | null;
    lastTest: TestResult | null; mapOverflows: boolean;
  };
  /** Sends every screen its view again, after a test changed `state`. */
  broadcast(): void;
  /** The next command of this name gets this result instead of being applied. */
  failNext(name: CommandName, error: ErrorCode): void;
  /** Commands of this name are neither applied nor answered until `release`. */
  hold(name: CommandName): void;
  release(): void;
  /** Cuts every connection and refuses new ones until `up`. */
  down(): void;
  up(): void;
  /** Forgets every signed-in device. */
  expire(): void;
}

export interface TestApp {
  port: number;
  joinCode: string;
  url: string;
  fake: Fake;
  close(): Promise<void>;
}

export async function startApp(): Promise<TestApp> {
  const joinCode = '482913';
  const build = await readFile(new URL('dist/web/build.txt', root), 'utf8');
  const files: Record<string, [string, string]> = {
    '/': ['dist/web/dm.html', 'text/html; charset=utf-8'],
    '/table': ['dist/web/table.html', 'text/html; charset=utf-8'],
    '/web/dm.js': ['dist/web/dm.js', 'text/javascript'],
    '/web/dm.css': ['dist/web/dm.css', 'text/css'],
    '/web/table.js': ['dist/web/table.js', 'text/javascript'],
    '/web/table.css': ['dist/web/table.css', 'text/css'],
    '/maps/sample.png': ['assets/maps/sample.png', 'image/png'],
  };
  const map: MapInfo = { id: 'sample', url: '/maps/sample.png', widthPx: 2000, heightPx: 1100, cols: 40, rows: 22 };

  const state: Fake['state'] = {
    tokens: [{ id: 't1', name: 'Token', col: 11, row: 6 }],
    fit: null, draft: null, test: null, lastTest: null, mapOverflows: false,
  };
  const commands: Command[] = [];
  const failures = new Map<CommandName, ErrorCode>();
  const held = new Set<CommandName>();
  let waiting: (() => void)[] = [];
  const clients = new Set<Client>();
  const credentials = new Set<string>();
  let isDown = false;
  let rev = 0;
  let moved = false;

  const tables = (): Client[] => [...clients].filter((c) => c.role === 'table');
  const signedIn = (req: IncomingMessage): boolean =>
    credentials.has(/(?:^|; )dmtk=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '');

  function send(client: Client, message: ServerMessage): void {
    client.ws.send(JSON.stringify(message));
  }

  function activity(): { dm: DmActivity; table: TableActivity } {
    if (state.draft) {
      const fit = { kind: 'fit', draft: state.draft } as const;
      return { dm: fit, table: fit };
    }
    const t = state.test;
    if (t) {
      const endsInMs = t.phase === 'running' ? Math.max(0, t.startedAt + TEST_MS - Date.now()) : TEST_MS;
      return {
        dm: {
          kind: 'test', phase: t.phase, withVideo: t.videoId !== null, endsInMs,
          fps: t.samples.at(-1)?.frames ?? null,
        },
        table: { kind: 'test', phase: t.phase, videoId: t.videoId, endsInMs },
      };
    }
    return { dm: { kind: 'play' }, table: { kind: 'play' } };
  }

  function view(client: Client): DmView | TableView {
    const common = { rev, map, tokens: state.tokens };
    if (client.role === 'table') {
      return { role: 'table', ...common, fit: state.fit, activity: activity().table };
    }
    const [table, ...rest] = tables();
    const status = table && rest.length === 0 ? table.status : null;
    const changed = state.fit && status
      && (Math.abs(state.fit.screen.w - status.screen.w) > 1 || Math.abs(state.fit.screen.h - status.screen.h) > 1);
    return {
      role: 'dm', ...common, joinCode,
      tableUrl: `http://192.168.1.20:3000/table`,
      otherDmCount: [...clients].filter((c) => c.role === 'dm').length - 1,
      tableCount: tables().length, table: status,
      fitState: !state.fit ? 'none' : changed ? 'screen-changed' : 'done',
      mapOverflows: state.mapOverflows, activity: activity().dm, lastTest: state.lastTest,
    };
  }

  function broadcast(): void {
    rev += 1;
    for (const client of clients) send(client, { t: 'view', view: view(client) });
  }

  function finish(result: TestResult): void {
    state.test = null;
    state.lastTest = result;
  }
  const unfinished = (reason: 'stopped' | 'no-sound' | 'video-not-loaded' | 'table-disconnected'): TestResult => ({
    verdict: 'not-finished', reasons: [reason], withVideo: state.test?.videoId !== null,
    averageFps: null, lowestFps: null, videoStalls: 0, finishedAt: new Date().toISOString(),
  });

  function setCorner(draft: FitDraft, corner: 0 | 1 | 2 | 3, x: number, y: number): Result {
    const corners: FitDraft['corners'] = [...draft.corners];
    corners[corner] = { x, y };
    const check = checkFit({ ...draft, corners });
    if (check !== 'ok') return { ok: false, error: check };
    state.draft = { ...draft, corners, selected: corner };
    moved = true;
    return { ok: true };
  }

  function apply(client: Client, cmd: Command): Result {
    const ok: Result = { ok: true };
    const no = (error: ErrorCode): Result => ({ ok: false, error });
    const { draft, test } = state;
    const screen = tables()[0]?.status?.screen;
    switch (cmd.name) {
      case 'token.move': {
        const token = state.tokens.find((t) => t.id === cmd.tokenId);
        if (!token) return no('unknown-token');
        const { col, row } = cmd.to;
        if (col < 0 || row < 0 || col >= map.cols || row >= map.rows) return no('off-map');
        state.tokens = state.tokens.map((t) => (t === token ? { ...t, col, row } : t));
        return ok;
      }
      case 'table.status':
        client.status = cmd.status;
        return ok;
      case 'fit.open': {
        if (test) return no('busy');
        if (tables().length !== 1) return no(tables().length ? 'two-tables' : 'no-table');
        if (draft) return ok;
        const size = screen ?? { w: 1920, h: 1080 };
        const saved = state.fit;
        moved = saved !== null;
        state.draft = {
          step: 1, selected: 0, screen: { w: size.w, h: size.h },
          widthIn: saved?.widthIn ?? 44, heightIn: saved?.heightIn ?? 24,
          corners: saved?.corners ?? defaultCorners(size, 44, 24),
        };
        return ok;
      }
      case 'fit.cancel':
        state.draft = null;
        return ok;
      case 'test.start': {
        if (draft || test) return no('busy');
        const videoId = cmd.url === null ? null : parseYouTubeId(cmd.url);
        if (cmd.url !== null && !videoId) return no('bad-link');
        if (!tables()[0]?.status?.audioReady) return no('sound-locked');
        state.test = { phase: 'starting', videoId, startedAt: 0, samples: [] };
        return ok;
      }
      case 'test.stop':
        if (test) finish(unfinished('stopped'));
        return ok;
      case 'test.running':
        if (test?.phase !== 'starting') return no('wrong-step');
        state.test = { ...test, phase: 'running', startedAt: Date.now() };
        return ok;
      case 'test.sample':
        if (test?.phase !== 'running') return no('wrong-step');
        test.samples.push(cmd.sample);
        if (cmd.sample.second === 119) state.test = { ...test, phase: 'asking' };
        return ok;
      case 'test.failed':
        if (test?.phase !== 'starting') return no('wrong-step');
        finish(unfinished(cmd.reason));
        return ok;
      case 'test.answer':
        if (test?.phase !== 'asking') return no('wrong-step');
        finish(summarise(test.samples, cmd.smooth, test.videoId !== null, new Date().toISOString()));
        return ok;
      default:
        break;
    }
    if (!draft) return no('wrong-step');
    switch (cmd.name) {
      case 'fit.size': {
        const corners = moved ? draft.corners : defaultCorners(draft.screen, cmd.widthIn, cmd.heightIn);
        state.draft = { ...draft, widthIn: cmd.widthIn, heightIn: cmd.heightIn, corners, step: 2 };
        return ok;
      }
      case 'fit.step':
        state.draft = { ...draft, step: cmd.step };
        return ok;
      case 'fit.select':
        state.draft = { ...draft, selected: cmd.corner };
        return ok;
      case 'fit.nudge': {
        const from = draft.corners[cmd.corner];
        return setCorner(draft, cmd.corner, from.x + cmd.dx, from.y + cmd.dy);
      }
      case 'fit.corner':
        return setCorner(draft, cmd.corner, cmd.to.x, cmd.to.y);
      case 'fit.reset':
        moved = false;
        state.draft = { ...draft, corners: defaultCorners(draft.screen, draft.widthIn, draft.heightIn) };
        return ok;
      case 'fit.rescale': {
        const size = rescale(draft.widthIn, draft.heightIn, cmd.acrossIn, cmd.downIn);
        if (!size) return no('bad-size');
        state.draft = { ...draft, ...size };
        return ok;
      }
      case 'fit.save':
        state.fit = {
          screen: draft.screen, corners: draft.corners, widthIn: draft.widthIn,
          heightIn: draft.heightIn, savedAt: new Date().toISOString(),
        };
        state.draft = null;
        return ok;
      default:
        return no('not-allowed');
    }
  }

  function handle(client: Client, { id, cmd }: ClientMessage): void {
    commands.push(cmd);
    if (held.has(cmd.name)) {
      waiting.push(() => handle(client, { t: 'cmd', id, cmd }));
      return;
    }
    const failure = failures.get(cmd.name);
    failures.delete(cmd.name);
    const result: Result = failure ? { ok: false, error: failure }
      : COMMAND_ROLES[cmd.name].includes(client.role) ? apply(client, cmd)
      : { ok: false, error: 'not-allowed' };
    broadcast();
    send(client, { t: 'result', id, result });
  }

  function respond(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
  }

  async function request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/session') {
      const reason = /(?:^|; )dmtk=/.test(req.headers.cookie ?? '') ? 'expired' : 'none';
      respond(res, 200, signedIn(req) ? { signedIn: true } : { signedIn: false, reason });
    } else if (path === '/api/join' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += String(chunk);
      const { code } = JSON.parse(text) as { code: string };
      if (code === '000000') respond(res, 429, { error: 'locked', retryAfterSec: 2 });
      else if (code !== joinCode) respond(res, 401, { error: 'wrong-code' });
      else {
        const credential = `c${credentials.size + 1}-${Date.now()}`;
        credentials.add(credential);
        respond(res, 200, { ok: true }, { 'set-cookie': `dmtk=${credential}; HttpOnly; SameSite=Strict; Path=/` });
      }
    } else if (path === '/api/signout' && req.method === 'POST') {
      for (const client of clients) if (client.role === 'dm') client.ws.close(4401);
      credentials.clear();
      respond(res, 200, { ok: true }, { 'set-cookie': 'dmtk=; Max-Age=0; Path=/' });
    } else {
      const file = files[path];
      if (!file) {
        res.writeHead(404).end();
        return;
      }
      const youtube = path === '/table' ? ' https://www.youtube.com' : '';
      res.writeHead(200, {
        'content-type': file[1],
        'content-security-policy': `default-src 'self'; script-src 'self'${youtube}; img-src 'self' blob:; `
          + `${youtube ? `frame-src${youtube}; ` : ''}frame-ancestors 'none'`,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'cache-control': 'no-store',
      }).end(await readFile(new URL(file[0], root)));
    }
  }

  const server = createServer((req, res) => {
    request(req, res).catch((error: unknown) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (isDown) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const role: Role = new URL(req.url ?? '/', 'http://localhost').searchParams.get('role') === 'table' ? 'table' : 'dm';
      if (role === 'dm' && !signedIn(req)) {
        ws.close(4401);
        return;
      }
      const client: Client = { ws, role, status: null };
      clients.add(client);
      ws.on('error', () => ws.terminate());
      ws.on('message', (data) => handle(client, JSON.parse(String(data)) as ClientMessage));
      ws.on('close', () => {
        clients.delete(client);
        if (role === 'table' && state.test) finish(unfinished('table-disconnected'));
        broadcast();
      });
      send(client, { t: 'welcome', role, build });
      broadcast();
    });
  });
  const beat = setInterval(() => {
    for (const client of clients) send(client, { t: 'beat' });
  }, TIMING.beatMs);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');

  const cut = (): void => {
    for (const client of clients) client.ws.terminate();
  };
  return {
    port: address.port,
    joinCode,
    url: `http://127.0.0.1:${address.port}`,
    fake: {
      commands, state, broadcast,
      failNext: (name, error) => void failures.set(name, error),
      hold: (name) => void held.add(name),
      release() {
        held.clear();
        const run = waiting;
        waiting = [];
        for (const next of run) next();
      },
      down() {
        isDown = true;
        cut();
      },
      up() {
        isDown = false;
      },
      expire() {
        credentials.clear();
        cut();
      },
    },
    async close() {
      clearInterval(beat);
      cut();
      sockets.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export interface Screen {
  page: Page;
  /** Console errors, page errors and Content-Security-Policy violations seen so far. */
  problems: string[];
}

/** A browser with sound blocked until a press, as on a normal desktop. */
export async function startBrowser(t: TestContext): Promise<Browser> {
  const browser = await chromium.launch({ args: ['--autoplay-policy=document-user-activation-required'] });
  t.after(() => browser.close());
  return browser;
}

export async function openPage(
  browser: Browser,
  url: string,
  options: BrowserContextOptions = {},
  prepare?: (page: Page) => Promise<void>,
): Promise<Screen> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    const text = message.text();
    // Refused joins and cut connections are what some tests are about.
    if (message.type() === 'error' && !/Failed to load resource|WebSocket connection/.test(text)) {
      problems.push(text);
    }
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP: ${e.violatedDirective} ${e.blockedURI}`));
  });
  await prepare?.(page);
  await page.goto(url);
  return { page, problems };
}

export async function joinAsDm(page: Page, app: { joinCode: string }): Promise<void> {
  await page.getByLabel('Join code').fill(app.joinCode);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: /^Token, column/ }).waitFor();
}

/** Polls until `check` is true. */
export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Stands in for YouTube's player script, so the tests need no internet. */
export async function fakeYouTube(page: Page): Promise<void> {
  await page.route('https://www.youtube.com/**', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `window.YT = { Player: class {
      constructor(host, options) {
        const frame = document.createElement('iframe');
        frame.title = 'YouTube video player';
        host.replaceWith(frame);
        setTimeout(() => { options.events.onReady({ target: this }); options.events.onStateChange({ target: this, data: 1 }); }, 50);
      }
      playVideo() {} seekTo() {} destroy() {}
    } };
    window.onYouTubeIframeAPIReady();`,
  }));
}
