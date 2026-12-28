/** Joins the parts of the server together. */
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAuth, newJoinCode } from './auth.ts';
import { createCampaignExport } from './campaign-export.ts';
import { createCampaignFileRoutes } from './campaign-file-http.ts';
import { createCampaignImports } from './campaign-import.ts';
import { createCampaign } from './campaign-maps.ts';
import { readPlayers } from './campaign.ts';
import { createCharacterRoutes, createNewPortraits } from './character-http.ts';
import { openDb } from './db.ts';
import type { Db } from './db.ts';
import { createHttp, SERVER_TIMEOUTS, staticFile } from './http.ts';
import type { StaticFile } from './http.ts';
import { createHandoutRoutes } from './handouts-http.ts';
import { createImages } from './images.ts';
import type { Images } from './images.ts';
import { createConnectionLimit, lanAddresses } from './network.ts';
import { createNoteRoutes } from './notes-http.ts';
import { createPictureRoutes, loadArt } from './pictures-http.ts';
import { newPhoneKey } from './phones.ts';
import { createPlayRoutes } from './play-http.ts';
import { createPlayerHttp } from './player-http.ts';
import { createPortraits } from './portraits.ts';
import { createRulesRoutes } from './rules-http.ts';
import { createRules } from './rules.ts';
import { createSession } from './session.ts';
import { createSetup } from './setup.ts';
import type { SetupState } from './setup.ts';
import { createSockets, serverNow } from './sockets.ts';
import type { VideoCheck } from './sound-desk.ts';
import { createSoundFiles } from './sound-files.ts';
import type { SoundFiles } from './sound-files.ts';
import { createSoundRoutes } from './sounds-http.ts';
import { messageOf, openStore } from './store.ts';
import type { StateFile } from './store.ts';
import { createTiles } from './tiles.ts';
import { createUploads } from './upload-http.ts';
import { createVideoChecker } from './video-check.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ANY_ADDRESS = '0.0.0.0';
const RECEIVE_TIMEOUT_MS = 10_000;
/** Open connections. Neither limit applies to the DM's own computer. */
const MAX_CONNECTIONS_PER_ADDRESS = 50;
const MAX_CONNECTIONS = 1000;
const CLOSE_WAIT_MS = 500;
/** How often port 0 may give a port whose neighbour is taken. */
const PORT_TRIES = 20;

const SAMPLE_MAP = { id: 'sample', name: 'Sample map', cols: 40, rows: 22 };
/** The only token of phase 1, where it started, and the picture it gets now. */
const OLD_TOKEN = { id: 'token-1', at: { col: 19, row: 10 }, art: 'fighter' };

export interface AppOptions {
  /** The page around YouTube's player gets the next port. Tests use port 0 and 127.0.0.1. */
  port: number; dataDir: string; host?: string;
  /** Uses the next port too. */
  tls?: { cert: Buffer; key: Buffer; port: number };
  joinCode?: string; // tests only
  /** The key in the code for phones. Tests only. */
  phoneKey?: string;
  /** Built pages. Default: dist/web. */
  webDir?: string;
  /** Holds maps/<id>.png, tokens/<id>.svg, sounds/<id>.<format> and rules/<edition>.json. Default: assets. */
  assetsDir?: string;
  images?: Images; // tests only
  /** Tests only. Default: asks YouTube. */
  checkVideo?(videoId: string): Promise<VideoCheck>;
  log(line: string): void;
  /** The campaign is not open any more, so the app must stop. Default: throws. */
  onFatal?(error: Error): void;
}
export interface App {
  port: number;
  /** Null without HTTPS. */
  tlsPort: number | null;
  joinCode: string;
  /** The first one. A DM can make a new one. */
  phoneKey: string;
  close(): Promise<void>;
}

async function readOr(path: string, advice: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    throw new Error(`Cannot read ${path}. ${advice}`, { cause: error });
  }
}

/** The files of the app and those of the page around YouTube's player, by request path. */
async function loadFiles(
  webDir: string,
): Promise<{ files: Map<string, StaticFile>; playerFiles: Map<string, StaticFile>; build: string }> {
  const advice = 'The pages are not built. Start the app with npm start, which builds them.';
  const load = (name: string): Promise<Buffer> => readOr(join(webDir, name), advice);
  const app = new Map<string, StaticFile>();
  const playerFiles = new Map<string, StaticFile>();
  for (const [page, path, files] of [
    ['dm', '/', app], ['table', '/table', app], ['phone', '/play', app], ['player', '/player', playerFiles],
  ] as const) {
    files.set(path, staticFile('text/html; charset=utf-8', await load(`${page}.html`)));
    files.set(`/web/${page}.js`, staticFile('text/javascript; charset=utf-8', await load(`${page}.js`)));
    files.set(`/web/${page}.css`, staticFile('text/css; charset=utf-8', await load(`${page}.css`)));
  }
  return { files: app, playerFiles, build: (await load('build.txt')).toString('utf8').trim() };
}

/**
 * The first start: the sample map, revealed, at the table. The files are made first and the rows in
 * one transaction, so a crash in between only means that the next start does this again.
 */
async function fillCampaign(
  db: Db, images: Images, mapFile: string, saved: StateFile | null,
): Promise<void> {
  const picture = await images.prepare(mapFile);
  const { cols, rows, name } = SAMPLE_MAP;
  const grid = {
    x0: 0, y0: 0, cellW: picture.widthPx / cols, cellH: picture.heightPx / rows, cols, rows,
  };
  const cut = { ...(await images.cut(picture, grid)), grid, drawLines: false };
  const old = saved?.tokens.find((t) => t.id === OLD_TOKEN.id);
  const isUsable = old && Number.isInteger(old.col) && Number.isInteger(old.row) &&
    old.col >= 0 && old.col < cols && old.row >= 0 && old.row < rows;
  const at = isUsable ? { col: old.col, row: old.row } : OLD_TOKEN.at;
  db.change((sql) => createCampaign(sql, {
    mapName: name, picture, cut, token: saved && saved.tokens.length > 0 ? { at, art: OLD_TOKEN.art } : null,
  }));
}

async function openCampaign(db: Db, isNew: boolean, images: Images, sounds: SoundFiles, mapFile: string,
  saved: StateFile | null, log: (line: string) => void): Promise<void> {
  if (isNew) {
    await readOr(mapFile, 'The sample map is missing. Download the app again.');
    await fillCampaign(db, images, mapFile, saved);
  }
  const inUse = db.filesInUse();
  if (inUse) {
    const report = (error: unknown): void => log(messageOf(error)); // tried again next time
    await images.sweep(inUse).catch(report);
    await sounds.sweep(inUse.soundIds).catch(report);
  } else log('Old pictures and sounds were not cleaned up, because a backup or an older copy of the data could not be read.');
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      // After this, an error here is a failed accept (too many open files). It must not stop the app.
      if (server.listenerCount('error') === 0) server.on('error', () => undefined);
      resolve(portOf(server.address()));
    });
  });
}

function stopListening(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

/** Listens on `port` and, with the other server, on the port after it. Returns the first. */
async function listenOnPair(first: Server, second: Server, port: number, host: string): Promise<number> {
  for (let tries = 1; ; tries += 1) {
    const found = await listen(first, port, host);
    try {
      await listen(second, found + 1, host);
      return found;
    } catch (error) {
      if (port !== 0 || tries === PORT_TRIES) throw error;
      await stopListening(first);
    }
  }
}

function portOf(address: AddressInfo | string | null): number {
  if (address === null || typeof address === 'string') throw new Error('The server has no port.');
  return address.port;
}

export async function createApp(o: AppOptions): Promise<App> {
  const assetsDir = o.assetsDir ?? join(ROOT, 'assets');
  const pages = await loadFiles(o.webDir ?? join(ROOT, 'dist', 'web'));
  const art = await loadArt(join(assetsDir, 'tokens'));
  // Before anything else in the data folder: this makes sure that no other copy of the app uses the data.
  const { db, isNew } = await openDb({ dataDir: o.dataDir, log: o.log });
  let images: Images | null = null;
  try {
    images = o.images ?? createImages(o.dataDir);
    return await startApp(o, { db, isNew, images, assetsDir, art, ...pages });
  } catch (error) {
    await images?.close();
    db.close();
    throw error;
  }
}

interface Parts {
  db: Db; isNew: boolean; images: Images; assetsDir: string;
  art: Map<string, StaticFile>; files: Map<string, StaticFile>;
  playerFiles: Map<string, StaticFile>; build: string;
}

async function startApp(o: AppOptions, parts: Parts): Promise<App> {
  const { db, images, assetsDir, files, build } = parts;
  const host = o.host ?? ANY_ADDRESS;
  const starterFile = (id: string): string => join(assetsDir, 'maps', `${id}.png`);
  const store = await openStore(o.dataDir, o.log);
  const saved = await store.loadState();
  const soundFiles = createSoundFiles(o.dataDir, assetsDir);
  await openCampaign(db, parts.isNew, images, soundFiles, starterFile(SAMPLE_MAP.id), saved, o.log);
  await soundFiles.look();
  const joinCode = o.joinCode ?? newJoinCode();
  const phoneKey = o.phoneKey ?? newPhoneKey();
  const auth = createAuth(joinCode, await store.loadDevices());
  const savedPhones = await store.loadPhones();

  let port = o.port;
  let tlsPort = o.tls?.port ?? null;
  const addresses = host === ANY_ADDRESS ? lanAddresses() : [host];
  const tableHost = addresses[0] ?? 'localhost';

  const state: SetupState = { fit: saved?.fit ?? null, lastTest: saved?.lastTest ?? null, textBothSides: saved?.textBothSides ?? true };
  const toFile = (change: Partial<SetupState> = {}): StateFile =>
    ({ version: 1, tokens: saved?.tokens ?? [], ...state, ...change });
  const setup = createSetup({
    state,
    saveSoon: () => store.saveStateSoon(() => toFile()),
    saveNow: (change, commit) => store.saveStateNow(() => toFile(change), commit),
  });
  const tiles = createTiles(images);
  const videos = createVideoChecker();
  const rules = createRules({ dir: join(assetsDir, 'rules'), log: o.log });
  const portraits = createPortraits({ images, log: o.log });
  await portraits.sync(readPlayers(db.sql).flatMap(({ portraitId }) => portraitId ?? []));
  const newPortraits = createNewPortraits();
  const imports = createCampaignImports({ dataDir: o.dataDir, db, images, soundFiles, log: o.log });
  const session = createSession({
    db, images, tiles, soundFiles, rules, portraits, newPortraits, imports, setup, joinCode, now: serverNow, checkVideo: o.checkVideo ?? videos.check,
    starterFile, log: o.log,
    phones: { saved: savedPhones, key: phoneKey, store, addresses, port: () => port },
    tableUrl: () => `http://${tableHost}:${port}/table`,
    onStorageLost: o.onFatal ?? ((error) => {
      throw error;
    }),
  });
  const uploads = createUploads({ dataDir: o.dataDir, beginUpload: session.beginUpload });
  const pictures = createPictureRoutes({
    images, tiles, uploads, art: parts.art,
    addMap: session.addMap, canAddMap: session.canAddMap, isLivePicture: session.isLivePicture,
  });
  const soundRoutes = createSoundRoutes({
    uploads, files: soundFiles, sounds: session.sounds, addSound: session.addSound, log: o.log,
  });

  const noteRoutes = createNoteRoutes({ note: session.note, saveNote: session.saveNote });
  const handoutRoutes = createHandoutRoutes({
    images, uploads, handouts: session.handouts, addHandout: session.addHandout,
    canAddHandout: session.canAddHandout, handoutPicture: session.handoutPicture,
  });

  const playRoutes = createPlayRoutes(session.phones);
  const prepRoutes = [
    createRulesRoutes({ rules }),
    createCharacterRoutes({ images, uploads, portraits, newPortraits }),
    createCampaignFileRoutes({
      dataDir: o.dataDir, uploads, imports, campaignExport: createCampaignExport({ dataDir: o.dataDir, db, soundFiles }),
      beginJob: session.beginUpload, whyNoImport: session.whyNoImport,
    }),
  ];

  const connections = createConnectionLimit(MAX_CONNECTIONS, MAX_CONNECTIONS_PER_ADDRESS);

  function createServers(): Server[] {
    const plain = createHttpServer(SERVER_TIMEOUTS);
    if (!o.tls) return [plain];
    const { cert, key } = o.tls;
    try {
      return [plain, createHttpsServer({ ...SERVER_TIMEOUTS, cert, key, handshakeTimeout: RECEIVE_TIMEOUT_MS })];
    } catch (error) {
      throw new Error(`The certificate and key cannot be used: ${messageOf(error)}`, { cause: error });
    }
  }

  const servers = createServers();
  const playerServers = createServers();
  const sockets = createSockets({ session, auth, build, tlsOn: o.tls !== undefined, log: o.log });
  const http = createHttp({
    files, auth, routes: [pictures, soundRoutes, noteRoutes, handoutRoutes, playRoutes, ...prepRoutes], log: o.log,
    saveDevices: () => store.saveDevices(() => auth.toFile()),
    closeDevice: sockets.closeDevice,
    tlsPort: () => tlsPort,
  });
  const player = createPlayerHttp({ files: parts.playerFiles, log: o.log });
  servers.forEach((server, i) => {
    const secure = i === 1;
    server.on('connection', connections.admit);
    server.on('request', (req: IncomingMessage, res: ServerResponse) => http.handle(req, res, secure));
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) =>
      sockets.upgrade(req, socket, head, secure));
  });
  playerServers.forEach((server, i) => {
    server.on('connection', connections.admit); // one count for both
    server.on('request', (req: IncomingMessage, res: ServerResponse) => player.handle(req, res, i === 1));
    server.on('upgrade', player.upgrade);
    // Node's own answer would lack our headers.
    server.on('clientError', (_error, socket) => socket.destroy());
  });

  async function shutDown(): Promise<void> {
    sockets.close();
    await session.close();
    const closed = [...servers, ...playerServers].filter((s) => s.listening).map(stopListening);
    const impatient = setTimeout(connections.destroyAll, CLOSE_WAIT_MS);
    await Promise.all(closed);
    clearTimeout(impatient);
    await store.flush();
  }
  async function close(): Promise<void> {
    sockets.close();
    await images.close(); // ends a job that a command or an upload is waiting for
    videos.close();
    await shutDown();
    db.close(); // last, once no request can still add a map
  }

  const [plain, secure] = servers;
  const [plainPlayer, securePlayer] = playerServers;
  try {
    if (plain && plainPlayer) port = await listenOnPair(plain, plainPlayer, o.port, host);
    if (secure && securePlayer && o.tls) tlsPort = await listenOnPair(secure, securePlayer, o.tls.port, host);
  } catch (error) {
    await shutDown();
    throw error;
  }

  let closing: Promise<void> | null = null;
  return { port, tlsPort, joinCode, phoneKey, close: () => (closing ??= close()) };
}
