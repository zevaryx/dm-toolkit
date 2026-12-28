/** WebSocket connections: limits, heartbeat and sending views. */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { ServerOptions, WebSocket } from 'ws';
import { isClientId, parseClientMessage } from '../shared/parse.ts';
import { CLOSE, TIMING } from '../shared/protocol.ts';
import type { Command, Role, ServerMessage } from '../shared/protocol.ts';
import type { Auth } from './auth.ts';
import { mayActAsDm, passesGuard, splitUrl } from './http.ts';
import { callerOf } from './network.ts';
import type { Actor, Session, Urgency } from './session.ts';
import { messageOf } from './store.ts';

/** A DM's set of squares for the largest map does not fit in 4 KB. */
const MAX_MESSAGE_BYTES: Record<Role, number> = { table: 4096, dm: 16 * 1024, player: 1024 };
const MAX_MESSAGES_PER_SECOND = 60;
const MAX_TABLES = 16;
const MAX_TABLES_PER_ADDRESS = 4;
const MAX_DMS = 16;
/** A client that lets this much pile up is not reading, and is dropped. */
const MAX_UNSENT_BYTES: Record<Role, number> = { table: 256 * 1024, dm: 1024 * 1024, player: 256 * 1024 };
/** Results waiting for a view, which is about two seconds of messages at the limit. */
const MAX_WAITING_RESULTS = 120;
/** Table moves, because each accepted one costs a disk flush. */
const MAX_TABLE_MOVES_PER_ADDRESS = 5;
const MAX_TABLE_MOVES = 10;
const MOVE_WINDOW_MS = 1000;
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
  id: string; ws: WebSocket; role: Role; clientId: string; address: string;
  /** The DM's credential. Null for a table. */
  credentialId: string | null;
  lastHeard: number;
  windowStart: number; heardInWindow: number;
  /** A view is on its way out. At most one more waits, and it is built when its turn comes. */
  sending: boolean; viewDue: boolean;
  /** Results that wait for the view with their change. */
  results: ServerMessage[];
  /** The `rev` of the last view, for a table: the same `rev` is not sent twice. */
  sentRev: number;
  /** Set as soon as we stop using it, which is before the socket has closed. */
  gone: boolean;
}

export interface SocketsOptions {
  session: Session; auth: Auth; build: string; tlsOn: boolean;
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

function parseRole(v: string | null): Role | null {
  return v === 'dm' || v === 'table' || v === 'player' ? v : null;
}

export function createSockets(o: SocketsOptions): Sockets {
  const { session, auth } = o;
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
  /** When each address opened its latest WebSockets. */
  const upgradesAt = new Map<string, number[]>();
  let tableMoves: { address: string; at: number }[] = [];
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
    o.log(role === 'dm' ? 'DM screen connected.' : 'Table display connected.');
  }

  function forget(conn: Conn): void {
    if (conn.gone) return;
    conn.gone = true;
    conns.delete(conn);
    if (conn.role === 'dm') session.dmLeft(conn.id);
    else session.tableLeft(conn.id);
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

  /** Sends the newest view now, or once the one before it has left. */
  function sendView(conn: Conn): void {
    if (conn.gone) return;
    if (conn.sending) {
      conn.viewDue = true;
      return;
    }
    conn.viewDue = false;
    const view = session.viewFor(actorOf(conn));
    if (view.role === 'table' && view.rev === conn.sentRev) return;
    conn.sentRev = view.rev;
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
      if (conn.role === role) sendView(conn);
    }
  }

  function onChange(urgency: Urgency): void {
    for (const role of ['table', 'dm'] as const) {
      if (urgency === 'now') broadcast(role);
      else pending[role] ??= setTimeout(() => broadcast(role), GROUP_MS[role]);
    }
  }

  /**
   * Counts a new WebSocket. False if this address has opened too many. Refused tries are not
   * counted, so a screen that keeps retrying always gets back in.
   */
  function countUpgrade(address: string): boolean {
    const now = performance.now();
    for (const [key, times] of upgradesAt) {
      const recent = times.filter((at) => now - at < UPGRADE_WINDOW_MS);
      if (recent.length > 0) upgradesAt.set(key, recent);
      else upgradesAt.delete(key);
    }
    const times = upgradesAt.get(address) ?? [];
    if (times.length >= MAX_UPGRADES) return false;
    upgradesAt.set(address, [...times, now]);
    return true;
  }

  /** Counts a move by a table. False if there were too many; refused ones are not counted. */
  function countTableMove(address: string): boolean {
    const now = performance.now();
    tableMoves = tableMoves.filter(({ at }) => now - at < MOVE_WINDOW_MS);
    const fromSame = tableMoves.filter((move) => move.address === address).length;
    if (tableMoves.length >= MAX_TABLE_MOVES || fromSame >= MAX_TABLE_MOVES_PER_ADDRESS) return false;
    tableMoves.push({ address, at: now });
    return true;
  }

  const actorOf = (conn: Conn): Actor =>
    ({ kind: 'screen', role: conn.role, connId: conn.id, clientId: conn.clientId });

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
    sendResult(conn, { t: 'result', id, result });
  }

  function isTooFast(conn: Conn, cmd: Command): boolean {
    return conn.role === 'table' && cmd.name === 'token.move' && !countTableMove(conn.address);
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
      } else if (conn.credentialId !== null && !auth.isActive(conn.credentialId)) {
        close(conn, CLOSE.signedOut);
      } else {
        if (conn.ws.readyState === conn.ws.OPEN) conn.ws.ping();
        send(conn, { t: 'beat', now: serverNow() });
      }
    }
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, secure: boolean): void {
    if (closing) return refuse(socket, '503 Service Unavailable');
    const caller = callerOf(req.socket);
    if (!caller) return void socket.destroy();
    if (!passesGuard(req, secure, true)) return refuse(socket, '403 Forbidden');
    const { path, query } = splitUrl(req);
    if (path !== '/ws') return refuse(socket, '404 Not Found');
    const params = new URLSearchParams(query);
    const role = parseRole(params.get('role'));
    const clientId = params.get('client');
    if (!role || !isClientId(clientId)) return refuse(socket, '400 Bad Request');
    // After the guard, so a hostile website cannot use up a phone's allowance.
    if (!caller.own && !countUpgrade(caller.address)) return refuse(socket, '429 Too Many Requests');

    const device = role === 'dm' ? auth.check(req.headers.cookie, secure) : null;
    const credentialId = device && 'id' in device ? device.id : null;
    const isStranger = role === 'player' // no phone is known yet
      || (role === 'dm' && (credentialId === null || !mayActAsDm(caller, secure, o.tlsOn)));
    if (isStranger) {
      // Accepted first, because a browser cannot read the reason for a refused upgrade.
      wss[role].handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => undefined);
        ws.close(CLOSE.signedOut);
      });
      return;
    }

    const { address } = caller;
    const old = [...conns].find((c) =>
      c.role === role && c.clientId === clientId && c.credentialId === credentialId);
    const others = [...conns].filter((c) => c.role === role && c !== old);
    const full = role === 'dm'
      ? others.length >= MAX_DMS
      : others.length >= MAX_TABLES ||
        others.filter((c) => c.address === address).length >= MAX_TABLES_PER_ADDRESS;
    if (full) return refuse(socket, '503 Service Unavailable');

    wss[role].handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => undefined); // ws closes the connection itself; 'close' follows
      if (old) close(old, CLOSE.replaced);
      const now = performance.now();
      const conn: Conn = {
        id: String(nextId++), ws, role, clientId, address, credentialId,
        lastHeard: now, windowStart: now, heardInWindow: 0,
        sending: false, viewDue: false, results: [], sentRev: -1, gone: false,
      };
      conns.add(conn);
      listen(conn);
      send(conn, { t: 'welcome', role, build: o.build, screen: null });
      if (role === 'dm') session.dmJoined(conn.id, clientId);
      else session.tableJoined(conn.id, clientId, address);
      sendView(conn); // the other screens hear of it a moment later
      if (!old) logConnected(role);
    });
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
