/**
 * A small stand-in for the server, for what only the output device does: it serves the built table
 * page and the player page, and sends whatever sound state a test asks for.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Frame, Page } from 'playwright';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { buildWeb } from '../../scripts/build.ts';
import { originAt } from '../../src/shared/player-origin.ts';
import type {
  ClientMessage, Command, OutItem, OutVideo, ServerMessage, SoundOut, SoundStatus, TableActivity, TableToken,
  TableView,
} from '../../src/shared/protocol.ts';
import { HD, openPage, startBrowser, tempDir, until } from './real-helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const YOUTUBE = 'https://www.youtube.com';

export interface FakeServer {
  url: string;
  commands: Command[];
  /** The `client` of every connection. */
  clients: string[];
  /** The newest status of the page. */
  status(): SoundStatus | null;
  show(sound: Partial<SoundOut>, activity?: TableActivity): void;
  tokens: TableToken[];
  /** Cuts the connection and refuses new ones until `up`. */
  down(): void;
  up(): void;
  /** Stops answering on the player's port. */
  closePlayer(): Promise<void>;
}

/** A tone as a WAV file with one channel. */
export function tone(hertz: number, seconds: number): Buffer {
  const rate = 16_000;
  const samples = rate * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * hertz * i) / rate)), 44 + i * 2);
  }
  return wav;
}

const SILENT: SoundOut = {
  volumes: { music: 100, ambience: 100, effect: 100 }, music: null, ambience: [], effects: [], video: null, warm: [],
};

async function listen(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', resolve);
  });
}

/** `sounds`: the files by the last part of their address. */
export async function startFakeServer(t: TestContext, sounds: Record<string, Buffer> = {}): Promise<FakeServer> {
  const root = await tempDir(t, 'sound');
  await cp(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
  const build = await buildWeb(root);
  const page = (name: string): Promise<Buffer> => readFile(join(root, 'dist', 'web', name));
  const files = new Map<string, [string, Buffer]>();
  for (const name of ['table', 'player']) {
    files.set(`/${name}`, ['text/html; charset=utf-8', await page(`${name}.html`)]);
    files.set(`/web/${name}.js`, ['text/javascript; charset=utf-8', await page(`${name}.js`)]);
    files.set(`/web/${name}.css`, ['text/css; charset=utf-8', await page(`${name}.css`)]);
  }
  for (const [name, bytes] of Object.entries(sounds)) files.set(`/sound/${name}`, ['audio/wav', bytes]);

  const answer = (csp: (host: string) => string, isMine: (path: string) => boolean) =>
    (req: IncomingMessage, res: ServerResponse): void => {
      const path = req.url ?? '';
      const file = isMine(path) ? files.get(path) : undefined;
      res.setHeader('Content-Security-Policy', csp(req.headers.host ?? ''));
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      if (file) res.setHeader('Content-Type', file[0]);
      res.writeHead(file ? 200 : 404).end(file?.[1]);
    };
  const isPlayer = (path: string): boolean => path.includes('player');
  const main = createServer(answer((host) => [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:",
    "media-src 'self' blob:", `connect-src 'self' ws://${host}`, `frame-src ${originAt('http:', host, 1)}`,
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '), (path) => !isPlayer(path)));
  const player = createServer(answer((host) => [
    "default-src 'none'", `script-src 'self' ${YOUTUBE}`, "style-src 'self'", `frame-src ${YOUTUBE}`,
    "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
    `frame-ancestors ${originAt('http:', host, -1)}`,
  ].join('; '), isPlayer));

  let port = 0;
  for (;;) {
    await listen(main, 0);
    ({ port } = main.address() as AddressInfo);
    try {
      await listen(player, port + 1);
      break;
    } catch {
      await new Promise((resolve) => main.close(resolve)); // the next port is in use
    }
  }

  const commands: Command[] = [];
  const clients: string[] = [];
  const open = new Set<WebSocket>();
  let isDown = false;
  let rev = 0;
  let sound = SILENT;
  let activity: TableActivity = { kind: 'play' };
  const now = (): number => Math.round(performance.now());

  const view = (): TableView => ({
    role: 'table', rev: rev++, tokens: rig.tokens, measure: null, playersMayMove: true, textBothSides: true, fit: null, activity, sound,
    turn: null, handout: null,
    map: {
      key: 'map', cols: 40, rows: 22, tilePx: 64, tiles: Array<null>(15).fill(null),
      revealed: '', centre: { x: 20, y: 11 }, scale: 1, gridLines: false,
    },
  });
  const say = (ws: WebSocket, message: ServerMessage): void => ws.send(JSON.stringify(message));
  const sockets = new WebSocketServer({ server: main });
  sockets.on('connection', (ws, req) => {
    if (isDown) return ws.terminate();
    open.add(ws);
    clients.push(new URL(req.url ?? '', 'http://x').searchParams.get('client') ?? '');
    ws.on('close', () => open.delete(ws));
    ws.on('message', (data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      commands.push(cmd);
      say(ws, { t: 'result', id, result: { ok: true } });
    });
    say(ws, { t: 'welcome', role: 'table', build, screen: null });
    say(ws, { t: 'view', view: view(), now: now() });
  });
  const beats = setInterval(() => {
    for (const ws of open) say(ws, { t: 'beat', now: now() });
  }, 1000);

  const cut = (): void => {
    for (const ws of open) ws.terminate();
  };
  const stop = async (server: Server): Promise<void> => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  t.after(async () => {
    clearInterval(beats);
    cut();
    await Promise.all([stop(main), stop(player)]);
  });

  const rig: FakeServer = {
    url: `http://localhost:${port}`, commands, clients, tokens: [],
    status: () => commands.flatMap((c) => (c.name === 'sound.status' ? [c.status] : [])).at(-1) ?? null,
    show(next, nextActivity = { kind: 'play' }) {
      sound = { ...SILENT, ...next };
      activity = nextActivity;
      for (const ws of open) say(ws, { t: 'view', view: view(), now: now() });
    },
    down() {
      isDown = true;
      cut();
    },
    up() {
      isDown = false;
    },
    closePlayer: () => stop(player),
  };
  return rig;
}

export type YouTube = 'plays' | 'waits' | 'unreachable';

/**
 * Stands in for YouTube's script. `waits`: nothing happens until a test calls `event`. The calls a
 * page makes are kept, and the test can cause every event.
 */
export async function routeYouTube(page: Page, mode: YouTube): Promise<void> {
  await page.route(`${YOUTUBE}/**`, (route) => (mode === 'unreachable'
    ? route.abort('internetdisconnected')
    : route.fulfill({
      contentType: 'text/javascript',
      body: `window.fake = { calls: [], volume: 100, time: 0, state: -1 };
      window.YT = { Player: class {
        constructor(host, options) {
          const frame = document.createElement('iframe');
          host.replaceWith(frame);
          fake.calls.push(['new', options.videoId, options.playerVars.start]);
          fake.event = (name, data) => {
            if (name === 'onStateChange') fake.state = data;
            options.events[name]({ target: this, data });
          };
          setTimeout(() => {
            fake.event('onReady');
            if (${mode === 'plays'}) fake.event('onStateChange', 1);
          }, 20);
        }
        playVideo() { fake.calls.push(['play']); }
        seekTo(at) { fake.calls.push(['seek', at]); }
        loadVideoById(o) { fake.calls.push(['load', o.videoId, o.startSeconds]); }
        setVolume(v) { fake.volume = v; }
        unMute() { fake.calls.push(['unmute']); }
        getCurrentTime() { return fake.time; }
        getPlayerState() { return fake.state; }
      } };
      window.onYouTubeIframeAPIReady();`,
    })));
}

interface FakePlayer {
  calls: unknown[][]; volume: number; time: number;
  event(name: string, data?: number): void;
}

/** The player page inside the table page, once YouTube's script has made its player. */
export async function playerFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await until(async () => {
    found = page.frames().find((f) => /^https?:\/\/[^/]+\/player$/.test(f.url()));
    return (await found?.evaluate(() => typeof (window as unknown as { fake?: FakePlayer }).fake?.event === 'function')
      .catch(() => false)) ?? false;
  }, 'the player');
  if (!found) throw new Error('No player');
  return found;
}

export const fakePlayer = (frame: Frame): Promise<Pick<FakePlayer, 'calls' | 'volume'>> => frame.evaluate(() => {
  const { calls, volume } = (window as unknown as { fake: FakePlayer }).fake;
  return { calls, volume };
});

export const cause = (frame: Frame, name: string, data?: number, time = 0): Promise<void> =>
  frame.evaluate(([n, d, at]) => {
    const { fake } = window as unknown as { fake: FakePlayer };
    fake.time = at;
    fake.event(n, d);
  }, [name, data, time] as const);

/** The table page with sound allowed. `loudness` can hear what it plays. */
export async function openSoundTable(
  t: TestContext, server: FakeServer, youtube: YouTube = 'plays', prepare?: (page: Page) => Promise<void>,
): Promise<{ page: Page; problems: string[] }> {
  const browser = await startBrowser(t);
  const table = await openPage(browser, `${server.url}/table`, HD, async (page) => {
    await routeYouTube(page, youtube);
    await page.addInitScript(() => {
      const connect: (this: AudioNode, to: AudioNode) => AudioNode = AudioNode.prototype.connect;
      const listening = function (this: AudioNode, to: AudioNode): AudioNode {
        if (to instanceof AudioDestinationNode) {
          const ear = new AnalyserNode(this.context, { fftSize: 8192, smoothingTimeConstant: 0 });
          Object.assign(window, { ear });
          connect.call(this, ear);
        }
        return connect.call(this, to);
      };
      Object.assign(AudioNode.prototype, { connect: listening });
    });
    await prepare?.(page);
  });
  await until(() => server.status()?.ready === true, 'sound at the table');
  return table;
}

/** How loud a tone is now, in dB. Silence is below -80. */
export const loudness = (page: Page, hertz: number): Promise<number> => page.evaluate((hz) => {
  const { ear } = window as unknown as { ear: AnalyserNode };
  const bins = new Float32Array(ear.frequencyBinCount);
  ear.getFloatFrequencyData(bins);
  const at = Math.round((hz * ear.fftSize) / ear.context.sampleRate);
  return Math.max(-200, ...bins.slice(at - 2, at + 3));
}, hertz);

export const outItem = (name: string, more: Partial<OutItem> = {}): OutItem => ({
  playId: name, url: `/sound/${name}`, volume: 100, loop: true, durationMs: 2000, atMs: 0, ...more,
});
export const outVideo = (playId: string, more: Partial<OutVideo> = {}): OutVideo => ({
  playId, videoId: 'M7lc1UVf-VE', group: 'music', volume: 100, loop: true, atMs: 0, corner: 'bottom-right', ...more,
});
