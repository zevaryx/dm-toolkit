/** WebSocket connections: limits, heartbeat and sending views. */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { ServerOptions, WebSocket } from 'ws';
import { isClientId, parseClientMessage } from '../shared/parse.ts';
import { CLOSE, PHONE_LIMITS, TIMING } from '../shared/protocol.ts';
import type { Command, Role, ServerMessage, View } from '../shared/protocol.ts';
import { deviceCookie } from './auth.ts';
import type { Auth } from './auth.ts';
import { mayActAsDm, passesGuard, splitUrl } from './http.ts';
import { callerFrom, limitKey, publicHostOf } from './network.ts';
import type { Actor, Session, Urgency } from './session.ts';
import { messageOf } from './store.ts';

/** A DM's set of squares for the largest map does not fit in 4 KB. */
const MAX_MESSAGE_BYTES: Record<Role, number> = { table: 4096, dm: 16 * 1024, player: 1024 };
const MAX_MESSAGES_PER_SECOND = 60;
const MAX_TABLES = 16;
const MAX_TABLES_PER_ADDRESS = 4;
const MAX_DMS = 16;
/** Pages of phones without a character. */
const MAX_GUESTS_PER_ADDRESS = 4;
/** A client that lets this much pile up is not reading, and is dropped. */
const MAX_UNSENT_BYTES: Record<Role, number> = { table: 256 * 1024, dm: 1024 * 1024, player: 256 * 1024 };
/** Results waiting for a view, which is about two seconds of messages at the limit. */
const MAX_WAITING_RESULTS = 120;
/** Table moves, because each accepted one costs a disk flush. */
const MAX_TABLE_MOVES_PER_ADDRESS = 5;
const MAX_TABLE_MOVES = 10;
const MOVE_WINDOW_MS = 1000;
const MAX_COMMANDS_PER_PHONE = 5;
/** All phones together. The first move of each one in a second is not counted here. */
const MAX_FURTHER_MOVES = 10;
/** How long a client may take to answer a close. */
const CLOSE_TIMEOUT_MS = 2000;
/**
 * New WebSockets from one address. One screen that keeps retrying makes about 7 in this time
 * (waits of 250 ms, 500 ms, 1 s, 2 s, then 3 s, each up to 20% shorter).
 */
const MAX_UPGRADES = 20;
const UPGRADE_WINDOW_MS = 10_000;
/** Changes that guests can cause at will are sent at most once in this time. */
const GROUP_MS: Record<Role, number> = { table: 50, dm: 250, player: 50 };
const MAX_CONNECT_LINES_PER_MINUTE = 30;
const GOING_AWAY = 1001;
const INTERNAL_ERROR = 1011;
/** Server time for clients. Unlike the wall clock it never jumps. */
export const serverNow = (): number => Math.round(performance.now());

interface Conn {
  /** `clientId`: of a phone, the id that the server knows it by. */
  id: string; ws: WebSocket; role: Role; clientId: string; address: string; own: boolean;
  /** The DM's credential. Null for others. */
  credentialId: string | null;
  lastHeard: number;
  windowStart: number; heardInWindow: number;
  /** A view is on its way out. At most one more waits, and it is built when its turn comes. */
  sending: boolean; viewDue: boolean;
  /** Results that wait for the view with their change. */
  results: ServerMessage[];
  /** The `rev` of the last view, for a table: the same `rev` is not sent twice. */
  sentRev: number;
  /** The last view of a phone, but for its number. An equal one is not sent, so a phone cannot tell that something happened. */
  sentText: string;
  /** What a table was told of its mouse. */
  mouse: boolean | null;
  /** Set as soon as we stop using it, which is before the socket has closed. */
  gone: boolean;
}

export interface SocketsOptions {
  session: Session; auth: Auth; build: string;
  /** There is an HTTPS server of our own. */
  tlsOn: boolean;
  /** The public door has its password. Asked each time, since that can begin while the app runs. */
  publicOn?(): boolean;
  log(line: string): void;
}
export interface Sockets {
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, secure: boolean): void;
  closeDevice(credentialId: string): void;
  close(): void;
}

function refuse(socket: Duplex, status: string): void {
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Accepts and closes, because a browser cannot read the reason for a refused upgrade. */
function turnAway(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer, code: number): void {
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('error', () => undefined);
    ws.close(code);
  });
}

/** What was let through in the last `ms`, by key. */
function createRate<K>(ms: number): { count(key: K): number; total(): number; add(key: K): void } {
  let passed: { key: K; at: number }[] = [];
  const recent = (): typeof passed => {
    const now = performance.now();
    return (passed = passed.filter(({ at }) => now - at < ms));
  };
  return {
    count: (key) => recent().filter((one) => one.key === key).length,
    total: () => recent().length,
    add: (key) => void passed.push({ key, at: performance.now() }),
  };
}

function parseRole(v: string | null): Role | null {
  return v === 'dm' || v === 'table' || v === 'player' ? v : null;
}

export function createSockets(o: SocketsOptions): Sockets {
  const { session, auth, publicOn = () => false } = o;
  const conns = new Set<Conn>();
  function createWss(role: Role): WebSocketServer {
    // closeTimeout is missing from @types/ws.
    const options: ServerOptions & { closeTimeout: number } = {
      noServer: true, clientTracking: false, perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES[role],
      autoPong: false, // answered below, so that pings count towards the message limit
      closeTimeout: CLOSE_TIMEOUT_MS,
    };
    return new WebSocketServer(options);
  }
  const wss: Record<Role, WebSocketServer> = {
    table: createWss('table'), dm: createWss('dm'), player: createWss('player'),
  };
  /** New WebSockets by address. Phones have their own count, so that they cannot shut out the table. */
  const screenUpgrades = createRate<string>(UPGRADE_WINDOW_MS);
  const phoneUpgrades = createRate<string>(UPGRADE_WINDOW_MS);
  const tableMoves = createRate<string>(MOVE_WINDOW_MS);
  /** By phone, whatever its connection. */
  const phoneCommands = createRate<string>(1000);
  const phoneMoves = createRate<string>(MOVE_WINDOW_MS);
  const furtherMoves = createRate<string>(MOVE_WINDOW_MS);
  const pending: Record<Role, NodeJS.Timeout | null> = { table: null, dm: null, player: null };
  let nextId = 1;
  let closing = false;
  let linesSince = 0;
  let lines = 0;

  /** Reconnecting in a loop must not flood the terminal. */
  function logConnected(role: Role): void {
    const now = performance.now();
    if (now - linesSince >= 60_000) {
      linesSince = now;
      lines = 0;
    }
    lines += 1;
    if (lines > MAX_CONNECT_LINES_PER_MINUTE) return;
    switch (role) {
      case 'dm': return o.log('DM screen connected.');
      case 'table': return o.log('Table display connected.');
      case 'player': return o.log('Player phone connected.');
    }
  }

  function forget(conn: Conn): void {
    if (conn.gone) return;
    conn.gone = true;
    conns.delete(conn);
    switch (conn.role) {
      case 'dm': return session.dmLeft(conn.id);
      case 'table': return session.tableLeft(conn.id);
      case 'player': return session.playerLeft(conn.id, conn.clientId);
    }
  }
  function close(conn: Conn, code: number): void {
    conn.ws.close(code);
    forget(conn);
  }
  function terminate(conn: Conn): void {
    conn.ws.terminate();
    forget(conn);
  }

  function send(conn: Conn, message: ServerMessage, sent?: () => void): void {
    if (conn.gone || conn.ws.readyState !== conn.ws.OPEN) return;
    if (conn.ws.bufferedAmount > MAX_UNSENT_BYTES[conn.role]) terminate(conn);
    else conn.ws.send(JSON.stringify(message), sent);
  }

  /** The view with its number, or null if this screen has it already. */
  function newView(conn: Conn): View | null {
    const view = session.viewFor(actorOf(conn));
    switch (view.role) {
      case 'dm': break;
      case 'table':
        if (view.rev === conn.sentRev) return null;
        break;
      case 'player': {
        const text = JSON.stringify(view);
        if (text === conn.sentText) return null;
        conn.sentText = text;
        view.rev = conn.sentRev + 1;
      }
    }
    conn.sentRev = view.rev;
    return view;
  }

  /** Sends the newest view now, or once the one before it has left. */
  function sendView(conn: Conn): void {
    if (conn.gone) return;
    if (conn.sending) {
      conn.viewDue = true;
      return;
    }
    conn.viewDue = false;
    const view = newView(conn);
    if (!view) return;
    conn.sending = true;
    send(conn, { t: 'view', view, now: serverNow() }, () => {
      conn.sending = false;
      if (conn.viewDue) sendView(conn);
      // Sent in order, so each result follows the view above.
      for (const result of conn.results.splice(0)) send(conn, result);
    });
  }

  function sendResult(conn: Conn, result: ServerMessage): void {
    if (!conn.viewDue) send(conn, result);
    else if (conn.results.length >= MAX_WAITING_RESULTS) terminate(conn);
    else conn.results.push(result);
  }

  function broadcast(role: Role): void {
    const timer = pending[role];
    if (timer) clearTimeout(timer);
    pending[role] = null; // these views already contain whatever was waiting
    for (const conn of [...conns]) {
      if (conn.role !== role || conn.gone) continue;
      if (isForgotten(conn)) {
        close(conn, CLOSE.signedOut);
        continue;
      }
      if (role === 'table') tellMouse(conn);
      sendView(conn);
    }
  }

  /** A phone that the server no longer knows, after a new code. */
  const isForgotten = (conn: Conn): boolean => conn.role === 'player' && !session.phones.isKnown(conn.clientId);

  function tellMouse(conn: Conn): void {
    const allowed = session.tablePass.mayMove(conn.id);
    if (conn.mouse === allowed) return;
    conn.mouse = allowed;
    send(conn, { t: 'mouse', allowed });
  }

  function onChange(urgency: Urgency): void {
    for (const role of ['table', 'dm', 'player'] as const) {
      if (urgency === 'now') broadcast(role);
      else pending[role] ??= setTimeout(() => broadcast(role), GROUP_MS[role]);
    }
  }

  /**
   * Counts a new WebSocket. False if this address has opened too many. Refused tries are not
   * counted, so a screen that keeps retrying always gets back in.
   */
  function countUpgrade(role: Role, address: string): boolean {
    const upgrades = role === 'player' ? phoneUpgrades : screenUpgrades;
    if (upgrades.count(address) >= MAX_UPGRADES) return false;
    upgrades.add(address);
    return true;
  }

  /** Counts a move by a table. False if there were too many; refused ones are not counted. */
  function countTableMove(address: string): boolean {
    if (tableMoves.total() >= MAX_TABLE_MOVES || tableMoves.count(address) >= MAX_TABLE_MOVES_PER_ADDRESS) return false;
    tableMoves.add(address);
    return true;
  }

  /** Counts a command of a phone. The first move in a second always passes, so nobody can hold up the others. */
  function countPhoneCommand(phoneId: string, cmd: Command): boolean {
    if (phoneCommands.count(phoneId) >= MAX_COMMANDS_PER_PHONE) return false;
    // A guest's is refused without a look at the campaign.
    if (cmd.name === 'player.move' && session.phones.isApproved(phoneId)) {
      if (phoneMoves.count(phoneId) > 0) {
        if (furtherMoves.total() >= MAX_FURTHER_MOVES) return false;
        furtherMoves.add(phoneId);
      }
      phoneMoves.add(phoneId);
    }
    phoneCommands.add(phoneId);
    return true;
  }

  const actorOf = (conn: Conn): Actor =>
    ({ kind: 'screen', role: conn.role, connId: conn.id, clientId: conn.clientId, deviceId: conn.credentialId });

  /** Notes that the client is alive. False, after closing it, if it sends too much. */
  function hear(conn: Conn): boolean {
    if (conn.gone) return false;
    const now = performance.now();
    conn.lastHeard = now;
    if (now - conn.windowStart >= 1000) {
      conn.windowStart = now;
      conn.heardInWindow = 0;
    }
    conn.heardInWindow += 1;
    if (conn.heardInWindow <= MAX_MESSAGES_PER_SECOND) return true;
    close(conn, CLOSE.badMessage);
    return false;
  }

  async function receive(conn: Conn, raw: string | null): Promise<void> {
    const message = raw === null ? null : parseClientMessage(raw);
    if (!message) return close(conn, CLOSE.badMessage);
    const { id, cmd } = message;
    const result = isTooFast(conn, cmd)
      ? { ok: false as const, error: 'busy' as const }
      : await session.handle(actorOf(conn), cmd);
    // Changes by phones go out a little later, but the one that asked sees its own with the answer.
    if (conn.role === 'player') sendView(conn);
    sendResult(conn, { t: 'result', id, result });
  }

  function isTooFast(conn: Conn, cmd: Command): boolean {
    switch (conn.role) {
      case 'dm': return false;
      case 'table':
        // One that may not move is refused without being counted, or it could use up the share of the one that may.
        return cmd.name === 'token.move' && session.tablePass.mayMove(conn.id) && !countTableMove(conn.address);
      case 'player': return !countPhoneCommand(conn.clientId, cmd);
    }
  }

  function listen(conn: Conn): void {
    const { ws } = conn;
    ws.on('message', (data, isBinary) => {
      if (!hear(conn)) return;
      receive(conn, isBinary ? null : data.toString()).catch((error: unknown) => {
        o.log(`A message could not be handled: ${messageOf(error)}`);
        close(conn, INTERNAL_ERROR);
      });
    });
    ws.on('ping', (data) => {
      if (hear(conn) && ws.bufferedAmount <= MAX_UNSENT_BYTES[conn.role]) ws.pong(data);
    });
    ws.on('pong', () => void hear(conn));
    ws.on('close', () => forget(conn));
  }

  function beat(): void {
    const now = performance.now();
    for (const conn of [...conns]) {
      if (conn.gone) continue;
      if (now - conn.lastHeard > TIMING.serverDeadMs) {
        terminate(conn);
      } else if ((conn.credentialId !== null && !auth.isActive(conn.credentialId)) || isForgotten(conn)) {
        close(conn, CLOSE.signedOut);
      } else {
        if (conn.ws.readyState === conn.ws.OPEN) conn.ws.ping();
        send(conn, { t: 'beat', now: serverNow() });
      }
    }
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, secure: boolean): void {
    if (closing) return refuse(socket, '503 Service Unavailable');
    const caller = callerFrom(req);
    if (!caller) return void socket.destroy();
    if (!passesGuard(req, secure, true)) return refuse(socket, '403 Forbidden');
    const { path, query } = splitUrl(req);
    if (path !== '/ws') return refuse(socket, '404 Not Found');
    const params = new URLSearchParams(query);
    const role = parseRole(params.get('role'));
    const clientId = params.get('client');
    if (!role || !isClientId(clientId)) return refuse(socket, '400 Bad Request');
    const isPublic = publicHostOf(req.socket) !== null;
    // Tables and phones must use the home network. No cookie is read for them.
    if (isPublic && role !== 'dm') return refuse(socket, '403 Forbidden');
    // After the guard, so a hostile website cannot use up a phone's allowance.
    if (!caller.own && !countUpgrade(role, limitKey(caller.address))) return refuse(socket, '429 Too Many Requests');

    const cookies = req.headers.cookie;
    const who: Newcomer = { role, clientId, ...caller, credentialId: null, tableHash: null };
    switch (role) {
      case 'dm': {
        const device = auth.check(cookies, secure);
        const mayBeDm = isPublic ? publicOn() : mayActAsDm(caller, secure, o.tlsOn || publicOn());
        if (!('id' in device) || !mayBeDm) {
          return turnAway(wss.dm, req, socket, head, CLOSE.signedOut);
        }
        who.credentialId = device.id;
        break;
      }
      case 'table':
        who.tableHash = deviceCookie('table', secure).read(cookies)[0] ?? null;
        break;
      case 'player': {
        const phoneId = session.phones.check(cookies, secure);
        if (phoneId === null) return turnAway(wss.player, req, socket, head, CLOSE.signedOut);
        who.clientId = phoneId; // so a second tab is the same phone
      }
    }

    const room = roomFor(who);
    if (!room) {
      return role === 'player' ? turnAway(wss.player, req, socket, head, CLOSE.full)
        : refuse(socket, '503 Service Unavailable');
    }

    wss[role].handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => undefined); // ws closes the connection itself; 'close' follows
      if (room.old) close(room.old, CLOSE.replaced);
      if (room.givesWay) close(room.givesWay, CLOSE.full);
      const now = performance.now();
      const { address, own, credentialId } = who;
      const conn: Conn = {
        id: String(nextId++), ws, role, clientId: who.clientId, address, own, credentialId,
        lastHeard: now, windowStart: now, heardInWindow: 0,
        sending: false, viewDue: false, results: [], sentRev: -1, sentText: '', mouse: null, gone: false,
      };
      conns.add(conn);
      listen(conn);
      const screen = join(conn, who.tableHash); // the other screens hear of it a moment later
      send(conn, { t: 'welcome', role, build: o.build, screen });
      if (role === 'table') tellMouse(conn);
      sendView(conn);
      if (!room.old) logConnected(role);
    });
  }

  /** Returns the number of a table. */
  function join({ id, role, clientId, address, own }: Conn, tableHash: string | null): number | null {
    switch (role) {
      case 'dm':
        session.dmJoined(id, clientId);
        return null;
      case 'table': return session.tableJoined(id, clientId, address, tableHash);
      case 'player':
        session.playerJoined(id, clientId, address, own);
        return null;
    }
  }

  interface Newcomer extends Pick<Conn, 'role' | 'clientId' | 'address' | 'own' | 'credentialId'> { tableHash: string | null }
  /** `old`: the same screen before. `givesWay`: closed to make room. Null: there is no room. */
  function roomFor(who: Newcomer): { old?: Conn; givesWay?: Conn } | null {
    const same = [...conns].filter((c) => c.role === who.role);
    const old = same.find((c) => c.clientId === who.clientId && c.credentialId === who.credentialId);
    const others = same.filter((c) => c !== old);
    const beside = others.filter((c) => c.address === who.address);
    switch (who.role) {
      case 'dm': return others.length < MAX_DMS ? { old } : null;
      case 'table': {
        const isCrowded = beside.length >= MAX_TABLES_PER_ADDRESS;
        if (!isCrowded && others.length < MAX_TABLES) return { old };
        if (!session.tablePass.isAllowed(who.tableHash)) return null;
        const givesWay = (isCrowded ? beside : others).findLast((c) => !session.tablePass.mayMove(c.id));
        return givesWay ? { old, givesWay } : null;
      }
      case 'player': {
        const isGuest = (c: Pick<Conn, 'clientId'>): boolean => !session.phones.isApproved(c.clientId);
        if (isGuest(who)) {
          const isCrowded = !who.own && beside.filter(isGuest).length >= MAX_GUESTS_PER_ADDRESS;
          return !isCrowded && others.length < PHONE_LIMITS.pages ? { old } : null;
        }
        if (others.length < PHONE_LIMITS.pages) return { old };
        const guests = others.filter(isGuest);
        const givesWay = guests.find((c) => !session.phones.hasAsked(c.clientId)) ?? guests[0];
        return givesWay ? { old, givesWay } : null;
      }
    }
  }

  session.onChange(onChange);
  const heartbeat = setInterval(beat, TIMING.beatMs);

  return {
    upgrade(req, socket, head, secure) {
      socket.on('error', () => socket.destroy()); // Node removes its own listener on upgrade
      try {
        upgrade(req, socket, head, secure);
      } catch (error) {
        o.log(`A connection failed: ${messageOf(error)}`);
        socket.destroy();
      }
    },
    closeDevice(credentialId) {
      for (const conn of [...conns]) {
        if (conn.credentialId === credentialId) close(conn, CLOSE.signedOut);
      }
    },
    close() {
      closing = true;
      clearInterval(heartbeat);
      for (const timer of Object.values(pending)) if (timer) clearTimeout(timer);
      for (const conn of conns) {
        conn.gone = true; // the session is closing too and must not record these as losses
        conn.ws.close(GOING_AWAY);
      }
      conns.clear();
    },
  };
}
