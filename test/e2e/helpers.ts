/**
 * What the browser tests add to the real server (real-helpers.ts): faults that cannot be had from
 * it on demand, injected between a page's WebSocket and the server, and a stand-in for YouTube.
 */
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Page, WebSocketRoute } from 'playwright';
import type {
  ClientMessage, Command, CommandName, DmView, ErrorCode, Fit, Result, ServerMessage, Square,
  TestResult, TokenKind, TokenSize,
} from '../../src/shared/protocol.ts';
import type { Server } from './real-helpers.ts';

export interface Wire {
  /** Every command the page has tried to send. */
  readonly commands: Command[];
  /** The newest view the server has sent the page. */
  view(): DmView | null;
  /** The next command of this name gets this result and does not reach the server. */
  failNext(name: CommandName, error: ErrorCode): void;
  /** Commands of this name wait here until `release`. */
  hold(name: CommandName): void;
  release(): void;
  /** Sends a command of the test's own on the page's connection. It is not in `commands`. */
  inject(cmd: Command): Promise<Result>;
  /** Cuts the page's connection and refuses new ones until `up`. The page still loads. */
  down(): void;
  up(): void;
}

/** Call from `prepare`, before the page is loaded. */
export async function wire(page: Page): Promise<Wire> {
  const commands: Command[] = [];
  const failures = new Map<CommandName, ErrorCode>();
  const held = new Set<CommandName>();
  const open = new Set<() => void>();
  const answers = new Map<number, (result: Result) => void>();
  let toServer: ((data: string) => void) | null = null;
  let injectedId = 1_000_000;
  let waiting: (() => void)[] = [];
  let view: DmView | null = null;
  let isDown = false;

  await page.routeWebSocket(/\/ws\?/, (socket: WebSocketRoute) => {
    if (isDown) {
      void socket.close();
      return;
    }
    const server = socket.connectToServer();
    const cut = (): void => {
      open.delete(cut);
      void socket.close();
      void server.close();
    };
    open.add(cut);
    toServer = (data) => server.send(data);
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      const answer = message.t === 'result' ? answers.get(message.id) : undefined;
      if (answer && message.t === 'result') {
        answers.delete(message.id);
        answer(message.result);
        return;
      }
      if (message.t === 'view' && message.view.role === 'dm') view = message.view;
      socket.send(data);
    });
    socket.onMessage((data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      commands.push(cmd);
      const error = failures.get(cmd.name);
      if (error) {
        failures.delete(cmd.name);
        socket.send(JSON.stringify({ t: 'result', id, result: { ok: false, error } } satisfies ServerMessage));
      } else if (held.has(cmd.name)) {
        waiting.push(() => server.send(data));
      } else {
        server.send(data);
      }
    });
  });

  return {
    commands,
    view: () => view,
    failNext: (name, error) => void failures.set(name, error),
    hold: (name) => void held.add(name),
    release() {
      held.clear();
      const run = waiting;
      waiting = [];
      for (const next of run) next();
    },
    inject(cmd) {
      const id = injectedId++;
      return new Promise((resolve, reject) => {
        if (!toServer) {
          reject(new Error('The page is not connected'));
          return;
        }
        answers.set(id, resolve);
        toServer(JSON.stringify({ t: 'cmd', id, cmd } satisfies ClientMessage));
      });
    },
    down() {
      isDown = true;
      for (const cut of [...open]) cut();
    },
    up() {
      isDown = false;
    },
  };
}

/** Puts one token on the map the page has open, and returns its id. */
export async function addToken(net: Wire, o: {
  name: string; at: Square; kind?: TokenKind; size?: TokenSize; shown?: boolean;
}): Promise<string> {
  const mapId = net.view()?.open.id;
  if (mapId === undefined) throw new Error('The page has no view yet');
  const kind = o.kind ?? 'player';
  const send = async (cmd: Command): Promise<string> => {
    const result = await net.inject(cmd);
    if (!result.ok) throw new Error(`${cmd.name}: ${result.error}`);
    return result.id ?? '';
  };
  const id = await send({
    name: 'token.add', mapId, kind, art: kind === 'player' ? 'fighter' : 'goblin', text: o.name,
    label: kind === 'player' ? o.name : '', size: o.size ?? 'medium', count: 1, near: o.at,
  });
  await send({ name: 'token.move', mapId, tokenId: id, to: o.at, input: 'tap' });
  await send({ name: 'token.shown', tokenId: id, shown: o.shown ?? true });
  return id;
}

export interface Saved {
  token?: { col: number; row: number };
  fit?: Fit;
  lastTest?: TestResult;
}

/**
 * Restarts the server with this as its saved state from phase 1, which it takes over because the
 * campaign is removed: the sample map, revealed, with one player called Token. Signed-in devices stay
 * signed in.
 */
export async function restartWith(server: Server, saved: Saved): Promise<void> {
  await server.stop();
  for (const end of ['', '-wal', '-shm']) await rm(join(server.dataDir, `campaign.db${end}`), { force: true });
  await writeFile(join(server.dataDir, 'state.json'), JSON.stringify({
    version: 1,
    tokens: [{ id: 'token-1', ...(saved.token ?? { col: 19, row: 10 }) }],
    fit: saved.fit ?? null,
    lastTest: saved.lastTest ?? null,
  }));
  await server.start();
}

/** Shortens the server's two minute load test, so that it asks for the verdict after `ms`. */
export function shortServerTest(t: TestContext, ms: number): void {
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: (...args: unknown[]) => void, wait?: number, ...args: unknown[]) =>
    timer(run, wait === 120_000 ? ms : wait, ...args));
}

/** Lets a test move the table page's clock on, by setting `data-skew` on the root element. */
export async function skewableClock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    performance.now = () => real() + Number(document.documentElement.dataset['skew'] ?? 0);
  });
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
