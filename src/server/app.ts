/** Joins the parts of the server together. */
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { MapInfo } from '../shared/protocol.ts';
import { createAuth, newJoinCode } from './auth.ts';
import { createHttp, staticFile } from './http.ts';
import type { StaticFile } from './http.ts';
import { callerOf, lanAddresses } from './network.ts';
import { createSession, isOnMap, toStateFile } from './session.ts';
import type { ServerToken, SessionState } from './session.ts';
import { createSockets } from './sockets.ts';
import { messageOf, openStore } from './store.ts';
import type { StateFile } from './store.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ANY_ADDRESS = '0.0.0.0';
const RECEIVE_TIMEOUT_MS = 10_000;
/** Open connections from one address, so a guest cannot use them all up. */
const MAX_CONNECTIONS_PER_ADDRESS = 50;
const MAX_CONNECTIONS = 1000;
const CLOSE_WAIT_MS = 500;

const SAMPLE_MAP: MapInfo = {
  id: 'sample', url: '/maps/sample.png', widthPx: 2000, heightPx: 1100, cols: 40, rows: 22,
};
const TOKENS: readonly ServerToken[] = [{ id: 'token-1', name: 'Token', col: 19, row: 10 }];

export interface AppOptions {
  port: number; dataDir: string; host?: string; // tests use port 0 and 127.0.0.1
  tls?: { cert: Buffer; key: Buffer; port: number };
  joinCode?: string; // tests only
  /** Built pages. Default: dist/web. */
  webDir?: string;
  /** Default: assets/maps/sample.png. */
  mapFile?: string;
  log(line: string): void;
}
export interface App {
  port: number;
  /** Null without HTTPS. */
  tlsPort: number | null;
  joinCode: string;
  close(): Promise<void>;
}

async function readOr(path: string, advice: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    throw new Error(`Cannot read ${path}. ${advice}`, { cause: error });
  }
}

async function loadFiles(
  webDir: string, mapFile: string,
): Promise<{ files: Map<string, StaticFile>; build: string }> {
  const advice = 'The pages are not built. Start the app with npm start, which builds them.';
  const load = (name: string): Promise<Buffer> => readOr(join(webDir, name), advice);
  const files = new Map<string, StaticFile>();
  for (const [page, path] of [['dm', '/'], ['table', '/table']] as const) {
    files.set(path, staticFile('text/html; charset=utf-8', await load(`${page}.html`)));
    files.set(`/web/${page}.js`, staticFile('text/javascript; charset=utf-8', await load(`${page}.js`)));
    files.set(`/web/${page}.css`, staticFile('text/css; charset=utf-8', await load(`${page}.css`)));
  }
  const map = await readOr(mapFile, 'The sample map is missing. Download the app again.');
  files.set(SAMPLE_MAP.url, staticFile('image/png', map));
  return { files, build: (await load('build.txt')).toString('utf8').trim() };
}

/** Saved positions for the tokens we know, if they are still on the map. */
function startState(saved: StateFile | null): SessionState {
  const tokens = TOKENS.map((token) => {
    const at = saved?.tokens.find((t) => t.id === token.id);
    return at && isOnMap(SAMPLE_MAP, at) ? { ...token, col: at.col, row: at.row } : { ...token };
  });
  return {
    rev: 0, map: SAMPLE_MAP, tokens, fit: saved?.fit ?? null, lastTest: saved?.lastTest ?? null,
  };
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      // After this, an error here is a failed accept (too many open files). It must not stop the app.
      server.on('error', () => undefined);
      resolve(portOf(server.address()));
    });
  });
}

function portOf(address: AddressInfo | string | null): number {
  if (address === null || typeof address === 'string') throw new Error('The server has no port.');
  return address.port;
}

export async function createApp(o: AppOptions): Promise<App> {
  const host = o.host ?? ANY_ADDRESS;
  const { files, build } = await loadFiles(
    o.webDir ?? join(ROOT, 'dist', 'web'),
    o.mapFile ?? join(ROOT, 'assets', 'maps', 'sample.png'),
  );
  const store = await openStore(o.dataDir, o.log);
  const state = startState(await store.loadState());
  const joinCode = o.joinCode ?? newJoinCode();
  const auth = createAuth(joinCode, await store.loadDevices());

  let port = o.port;
  let tlsPort = o.tls?.port ?? null;
  const tableHost = host === ANY_ADDRESS ? (lanAddresses()[0] ?? 'localhost') : host;

  const session = createSession({
    state, joinCode,
    tableUrl: () => `http://${tableHost}:${port}/table`,
    saveSoon: () => store.saveStateSoon(() => toStateFile(state)),
    saveNow: store.saveStateNow,
  });

  const openSockets = new Set<Socket>();
  function onConnection(socket: Socket): void {
    const caller = callerOf(socket);
    const fromSame = [...openSockets].filter((s) => s.remoteAddress === socket.remoteAddress).length;
    if (!caller || (!caller.own && fromSame >= MAX_CONNECTIONS_PER_ADDRESS)) {
      socket.destroy();
      return;
    }
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  }

  function createServers(): Server[] {
    const options = {
      headersTimeout: RECEIVE_TIMEOUT_MS, requestTimeout: RECEIVE_TIMEOUT_MS,
      connectionsCheckingInterval: RECEIVE_TIMEOUT_MS / 2,
    };
    const plain = createHttpServer(options);
    if (!o.tls) return [plain];
    const { cert, key } = o.tls;
    try {
      return [plain, createHttpsServer({ ...options, cert, key, handshakeTimeout: RECEIVE_TIMEOUT_MS })];
    } catch (error) {
      throw new Error(`The certificate and key cannot be used: ${messageOf(error)}`, { cause: error });
    }
  }

  const servers = createServers();
  const sockets = createSockets({ session, auth, build, tlsOn: o.tls !== undefined, log: o.log });
  const http = createHttp({
    files, auth, log: o.log,
    saveDevices: () => store.saveDevices(() => auth.toFile()),
    closeDevice: sockets.closeDevice,
    tlsPort: () => tlsPort,
  });
  servers.forEach((server, i) => {
    const secure = i === 1;
    server.maxConnections = MAX_CONNECTIONS;
    server.on('connection', onConnection);
    server.on('request', (req: IncomingMessage, res: ServerResponse) => http.handle(req, res, secure));
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) =>
      sockets.upgrade(req, socket, head, secure));
  });

  async function shutDown(): Promise<void> {
    sockets.close();
    session.close();
    const closed = servers.filter((s) => s.listening).map((server) =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }));
    const impatient = setTimeout(() => {
      for (const socket of openSockets) socket.destroy();
    }, CLOSE_WAIT_MS);
    await Promise.all(closed);
    clearTimeout(impatient);
    await store.flush();
  }

  const [plain, secure] = servers;
  try {
    if (plain) port = await listen(plain, o.port, host);
    if (secure && o.tls) tlsPort = await listen(secure, o.tls.port, host);
  } catch (error) {
    await shutDown();
    throw error;
  }

  let closing: Promise<void> | null = null;
  return { port, tlsPort, joinCode, close: () => (closing ??= shutDown()) };
}
