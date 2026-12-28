/**
 * A stand-in for the server, for the player's page: it serves the built page, its pictures and the tiles of
 * the sample map, and sends whatever view a test asks for. Commands are answered as the real server does,
 * unless a test says otherwise.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BrowserContextOptions, CDPSession, Page } from 'playwright';
import sharp from 'sharp';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { buildWeb } from '../../scripts/build.ts';
import { TILE_SQUARES } from '../../src/shared/protocol.ts';
import type {
  ClientMessage, Command, CommandName, ErrorCode, GameView, GuestView, PlayerMap, PlayerToken, Point, Result, ServerMessage,
} from '../../src/shared/protocol.ts';
import { emptySet, encodeSet, putSquare } from '../../src/shared/squares.ts';
import { openPage, startBrowser, tempDir, until } from './real-helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const KEY = 'K7QF2M9A';
export const PORTRAIT = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
export const NARROW = { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true };
export const LANDSCAPE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

const COLS = 40;
const ROWS = 22;
const TILE_PX = 50;

type Guest = Omit<GuestView, 'role' | 'rev' | 'stage'>;
type Playing = Omit<GameView, 'role' | 'rev' | 'stage'>;

/** What `POST /api/play` does. `none`: the connection is cut. */
export type PlayAnswer = { status: number; body?: unknown } | 'none';

export interface PhoneRig {
  url: string;
  commands: Command[];
  /** The keys that were sent. */
  keys: unknown[];
  playAnswer: PlayAnswer | null;
  /** Closes each new connection with this code. */
  refuse: number | null;
  /** Tiles get this status instead. */
  tileFault: number | null;
  /** How many tiles were asked for. */
  tiles: number;
  /** The connections there are now, and how many there have been. */
  open(): number;
  connections: number;
  guest: Guest;
  game: Playing;
  /** Sends the list, or the map. */
  toGuest(change?: Partial<Guest>): void;
  toGame(change?: Partial<Playing>): void;
  /** Changes one token and sends the view. */
  token(id: string, change: Partial<PlayerToken>): void;
  failNext(name: CommandName, error: ErrorCode): void;
  /** Commands of this name are not answered until `release`. */
  hold(name: CommandName): void;
  release(): void;
  close(code: number): void;
  /** Cuts the connection and refuses new ones until `up`. */
  down(): void;
  up(): void;
  /** Server time, for `mayAskAt`. */
  now(): number;
}

export const token = (id: string, label: string, col: number, row: number, more: Partial<PlayerToken> = {}): PlayerToken =>
  ({ id, label, kind: 'player', art: 'fighter', size: 'medium', conditions: [], col, row, bloodied: false, ...more });

/** All of the sample map, or only the squares for which `isLit`. */
export function sampleMap(key = 'map-1', isLit: (col: number, row: number) => boolean = () => true): PlayerMap {
  const set = emptySet(COLS, ROWS);
  const across = Math.ceil(COLS / TILE_SQUARES);
  const tiles = Array<string | null>(across * Math.ceil(ROWS / TILE_SQUARES)).fill(null);
  for (let row = 0; row < ROWS; row += 1) {
    for (let col = 0; col < COLS; col += 1) {
      if (!isLit(col, row)) continue;
      putSquare(set, COLS, { col, row }, true);
      const index = Math.floor(row / TILE_SQUARES) * across + Math.floor(col / TILE_SQUARES);
      tiles[index] = `${key}-${index}`;
    }
  }
  return { key, cols: COLS, rows: ROWS, tilePx: TILE_PX, tiles, revealed: encodeSet(set), gridLines: true };
}

export const PARTY = [
  { id: 'c-kira', name: 'Kira', art: 'fighter', taken: false },
  { id: 'c-tom', name: 'Tom', art: 'wizard', taken: true },
  { id: 'c-ash', name: 'Ash', art: 'ranger', taken: false },
];

export const TOKENS = [
  token('t-kira', 'Kira', 12, 8),
  token('t-tom', 'Tom', 10, 9, { art: 'wizard' }),
  token('t-gob', 'Goblin 2', 14, 6, { kind: 'monster', art: 'goblin', conditions: ['prone'], bloodied: true }),
  token('t-ogre', 'Ogre', 15, 9, { kind: 'monster', art: 'ogre', size: 'large' }),
];

/** One map picture is enough for all tests of a file. */
const cut = new Map<string, Promise<Buffer>>();
function tilePicture(id: string): Promise<Buffer> {
  const index = Number(/\d+$/.exec(id)?.[0]);
  const across = Math.ceil(COLS / TILE_SQUARES);
  const [left, top] = [(index % across) * TILE_SQUARES, Math.floor(index / across) * TILE_SQUARES];
  const made = cut.get(String(index)) ?? sharp(join(ROOT, 'assets/maps/sample.png')).extract({
    left: left * TILE_PX, top: top * TILE_PX,
    width: Math.min(TILE_SQUARES, COLS - left) * TILE_PX, height: Math.min(TILE_SQUARES, ROWS - top) * TILE_PX,
  }).webp().toBuffer();
  cut.set(String(index), made);
  return made;
}

export async function startPhoneRig(t: TestContext): Promise<PhoneRig> {
  const root = await tempDir(t, 'phone');
  await cp(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
  const build = await buildWeb(root);
  const files = new Map([
    ['/play', ['text/html; charset=utf-8', 'phone.html']],
    ['/web/phone.js', ['text/javascript; charset=utf-8', 'phone.js']],
    ['/web/phone.css', ['text/css; charset=utf-8', 'phone.css']],
  ] as const);
  const commands: Command[] = [];
  const failures = new Map<CommandName, ErrorCode>();
  const held = new Set<CommandName>();
  let waiting: (() => void)[] = [];
  const open = new Set<WebSocket>();
  let isDown = false;
  let stage: 'guest' | 'playing' = 'guest';
  let rev = 0;
  // Ahead of the page's own clock, as a server that has run for a while is.
  const now = (): number => Math.round(performance.now()) + 5_000_000;

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (isDown) {
      req.socket.destroy();
      return;
    }
    const path = (req.url ?? '').split('?')[0] ?? '';
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:",
      `connect-src 'self' ws://${req.headers.host}`, "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '));
    if (path === '/api/play') {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const { key } = JSON.parse(body) as { key: unknown };
      rig.keys.push(key);
      const answer = rig.playAnswer ?? (key === KEY ? { status: 200 } : { status: 401, body: { error: 'wrong-key' } });
      if (answer === 'none') req.socket.destroy();
      else res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body ?? {}));
      return;
    }
    if (path.startsWith('/tiles/')) {
      rig.tiles += 1;
      if (rig.tileFault) res.writeHead(rig.tileFault).end();
      else res.writeHead(200, { 'content-type': 'image/webp' }).end(await tilePicture(path));
      return;
    }
    if (/^\/art\/[a-z]+\.svg$/.test(path)) {
      res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(await readFile(join(ROOT, 'assets/tokens', path.slice(5))));
      return;
    }
    const file = files.get(path as '/play');
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': file[0] }).end(await readFile(join(root, 'dist', 'web', file[1])));
  }
  const server = createServer((req, res) => {
    serve(req, res).catch((error: unknown) => {
      console.error(error);
      res.destroy();
    });
  });

  const say = (ws: WebSocket, message: ServerMessage): void => ws.send(JSON.stringify(message));
  function push(to: Iterable<WebSocket> = open): void {
    const view = stage === 'guest' ? { role: 'player', rev: rev++, stage, ...rig.guest } as const
      : { role: 'player', rev: rev++, stage, ...rig.game } as const;
    for (const ws of to) say(ws, { t: 'view', view, now: now() });
  }

  function run(cmd: Command): Result {
    switch (cmd.name) {
      case 'player.ask': {
        const row = rig.guest.characters.find(({ id }) => id === cmd.characterId);
        if (!row) return { ok: false, error: 'unknown-character' };
        rig.toGuest({ asked: { name: row.name, phone: 47 }, news: null });
        return { ok: true };
      }
      case 'player.cancel':
        rig.toGuest({ asked: null });
        return { ok: true };
      case 'player.release':
        rig.toGuest({ asked: null, news: null });
        return { ok: true };
      case 'player.move': {
        const { me, map, tokens } = rig.game;
        const own = tokens.find(({ id }) => id === me.tokenId);
        if (!own || !map || !rig.game.playersMayMove) return { ok: false, error: map ? 'moves-off' : 'cannot-move' };
        if (map.key !== cmd.key || own.col !== cmd.from.col || own.row !== cmd.from.row) return { ok: false, error: 'stale' };
        rig.token(own.id, cmd.to);
        return { ok: true };
      }
      default: return { ok: false, error: 'not-allowed' };
    }
  }

  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (ws) => {
    if (isDown) return ws.terminate();
    rig.connections += 1;
    if (rig.refuse) return ws.close(rig.refuse);
    open.add(ws);
    ws.on('close', () => open.delete(ws));
    ws.on('message', (data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      commands.push(cmd);
      const answer = (): void => {
        const error = failures.get(cmd.name);
        failures.delete(cmd.name);
        say(ws, { t: 'result', id, result: error ? { ok: false, error } : run(cmd) });
      };
      if (held.has(cmd.name)) waiting.push(answer);
      else answer();
    });
    say(ws, { t: 'welcome', role: 'player', build, screen: null });
    push([ws]);
  });
  const beats = setInterval(() => {
    for (const ws of open) say(ws, { t: 'beat', now: now() });
  }, 1000);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    clearInterval(beats);
    for (const ws of open) ws.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const rig: PhoneRig = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/play`,
    commands, keys: [], playAnswer: null, refuse: null, tileFault: null, tiles: 0, connections: 0,
    open: () => open.size,
    guest: { characters: PARTY, asked: null, news: null, mayAskAt: 0 },
    game: {
      me: { name: 'Kira', art: 'fighter', tokenId: 't-kira' }, cover: null, map: sampleMap(), tokens: TOKENS,
      turn: null, playersMayMove: true,
    },
    toGuest(change = {}) {
      stage = 'guest';
      rig.guest = { ...rig.guest, ...change };
      push();
    },
    toGame(change = {}) {
      stage = 'playing';
      rig.game = { ...rig.game, ...change };
      push();
    },
    token(id, change) {
      rig.toGame({ tokens: rig.game.tokens.map((x) => (x.id === id ? { ...x, ...change } : x)) });
    },
    failNext: (name, error) => void failures.set(name, error),
    hold: (name) => void held.add(name),
    release() {
      held.clear();
      for (const answer of waiting) answer();
      waiting = [];
    },
    close(code) {
      for (const ws of open) ws.close(code);
    },
    down() {
      isDown = true;
      for (const ws of open) ws.terminate();
    },
    up() {
      isDown = false;
    },
    now,
  };
  return rig;
}

export interface Phone {
  page: Page; problems: string[];
  /** What the page has announced, joined by " | ". */
  said(): Promise<string>;
  waitSaid(text: string): Promise<void>;
  /** Shows exactly this text somewhere. */
  sees(text: string): Promise<void>;
  press(name: string): Promise<void>;
  /** The words in the action bar. */
  bar(text: string): Promise<void>;
  focus(): Promise<string>;
}

export async function openPhone(
  t: TestContext, url: string, options: BrowserContextOptions = PORTRAIT, prepare?: (page: Page) => Promise<void>,
): Promise<Phone> {
  const browser = await startBrowser(t);
  const { page, problems } = await openPage(browser, url, options, async (p) => {
    await p.addInitScript(() => {
      const said: string[] = [];
      Object.assign(window, { said });
      document.addEventListener('DOMContentLoaded', () => {
        const live = document.getElementById('live');
        if (live) new MutationObserver(() => said.push(live.textContent ?? '')).observe(live, { childList: true, characterData: true, subtree: true });
      });
    });
    await prepare?.(p);
  });
  const phone: Phone = {
    page, problems,
    said: () => page.evaluate(() => (window as unknown as { said: string[] }).said.join(' | ')),
    waitSaid: async (text) => void await until(async () => (await phone.said()).includes(text), `"${text}" to be announced`),
    sees: (text) => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor(),
    press: (name) => page.getByRole('button', { name, exact: true }).click(),
    bar: async (text) => void await until(async () => await page.locator('#bar-text').textContent() === text, `"${text}" in the bar`),
    focus: () => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('aria-label') || ''),
  };
  return phone;
}

/** A phone that plays Kira, with the map drawn. */
export async function openPlaying(
  t: TestContext, rig: PhoneRig, options: BrowserContextOptions = PORTRAIT, prepare?: (page: Page) => Promise<void>,
): Promise<Phone> {
  rig.toGame();
  const phone = await openPhone(t, rig.url, options, prepare);
  await drawn(phone.page);
  return phone;
}

export const drawn = (page: Page): Promise<void> => page.locator('#viewport[data-picture="ready"]').waitFor();

export interface Box { x: number; y: number; width: number; height: number }
export const boxOf = (page: Page, selector: string): Promise<Box> => page.locator(selector).evaluate((e) => {
  const { x, y, width, height } = e.getBoundingClientRect();
  return { x, y, width, height };
});

/** The screen point of a square's middle, and the side of a square, from a token that is one square large. */
export async function grid(page: Page, name = 'Kira'): Promise<{ side: number; at(col: number, row: number): Point }> {
  const selector = `.token[data-label="${name}"]`;
  const own = page.locator(selector);
  const { x, y, width } = await boxOf(page, selector);
  const [col, row] = [Number(await own.getAttribute('data-col')), Number(await own.getAttribute('data-row'))];
  return { side: width, at: (c, r) => ({ x: x + (c - col + 0.5) * width, y: y + (r - row + 0.5) * width }) };
}

export type Finger = { x: number; y: number };
/** Real touches. Each list holds the fingers that are down. */
export async function touch(page: Page, ...steps: Finger[][]): Promise<void> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  let before = 0;
  for (const points of steps) {
    const type = points.length > before ? 'touchStart' : points.length < before ? 'touchEnd' : 'touchMove';
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(({ x, y }, id) => ({ x, y, id })) });
    before = points.length;
  }
  await cdp.detach();
}

/** A finger that moves from one point to the other and lets go. */
export function swipe(page: Page, from: Point, to: Point): Promise<void> {
  const step = (part: number): Finger[] => [{ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }];
  return touch(page, step(0), step(0.2), step(0.5), step(0.8), step(1), []);
}
