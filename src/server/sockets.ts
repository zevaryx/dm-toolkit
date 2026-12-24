/** WebSocket connections: limits, heartbeat and sending views. */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { ServerOptions, WebSocket } from 'ws';
import { isClientId, parseClientMessage } from '../shared/parse.ts';
import { CLOSE, TIMING } from '../shared/protocol.ts';
import type { Role, ServerMessage } from '../shared/protocol.ts';
import type { Auth } from './auth.ts';
import { mayActAsDm, passesGuard, splitUrl } from './http.ts';
import { callerOf } from './network.ts';
import type { Session } from './session.ts';
import { messageOf } from './store.ts';

const MAX_MESSAGE_BYTES = 4096;
const MAX_MESSAGES_PER_SECOND = 60;
const MAX_TABLES = 16;
const MAX_TABLES_PER_ADDRESS = 4;
const MAX_DMS = 16;
/** A client that lets this much pile up is not reading, and is dropped. */
const MAX_UNSENT_BYTES = 256 * 1024;
/** How long a client may take to answer a close. */
const CLOSE_TIMEOUT_MS = 2000;
/**
 * New WebSockets from one address. One screen that keeps retrying makes about 7 in this time
 * (waits of 250 ms, 500 ms, 1 s, 2 s, then 3 s, each up to 20% shorter).
 */
const MAX_UPGRADES = 20;
const UPGRADE_WINDOW_MS = 10_000;
/** Changes that guests can cause at will are sent at most once in this time. */
const GROUP_MS = 50;
const MAX_CONNECT_LINES_PER_MINUTE = 30;
const GOING_AWAY = 1001;
const INTERNAL_ERROR = 1011;

interface Conn {
  id: string; ws: WebSocket; role: Role; clientId: string; address: string;
  /** The DM's credential. Null for a table. */
  credentialId: string | null;
  lastHeard: number;
  windowStart: number; heardInWindow: number;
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
  return v === 'dm' || v === 'table' ? v : null;
}

export function createSockets(o: SocketsOptions): Sockets {
  const { session, auth } = o;
  const conns = new Set<Conn>();
  // closeTimeout is missing from @types/ws.
  const wsOptions: ServerOptions & { closeTimeout: number } = {
    noServer: true, clientTracking: false, perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
    autoPong: false, // answered below, so that pings count towards the message limit
    closeTimeout: CLOSE_TIMEOUT_MS,
  };
  const wss = new WebSocketServer(wsOptions);
  /** When each address opened its latest WebSockets. */
  const upgradesAt = new Map<string, number[]>();
  let pendingBroadcast: NodeJS.Timeout | null = null;
  let nextId = 1;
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

  function send(conn: Conn, message: ServerMessage): void {
    if (conn.gone || conn.ws.readyState !== conn.ws.OPEN) return;
    if (conn.ws.bufferedAmount > MAX_UNSENT_BYTES) terminate(conn);
    else conn.ws.send(JSON.stringify(message));
  }

  function sendView(conn: Conn): void {
    send(conn, { t: 'view', view: session.viewFor(actorOf(conn)) });
  }

  function broadcast(): void {
    if (pendingBroadcast) clearTimeout(pendingBroadcast);
    pendingBroadcast = null; // these views already contain whatever was waiting
    for (const conn of [...conns]) {
      if (!conn.gone) sendView(conn);
    }
  }

  function broadcastSoon(): void {
    pendingBroadcast ??= setTimeout(broadcast, GROUP_MS);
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

  const actorOf = (conn: Conn): { kind: 'screen'; role: Role; connId: string } =>
    ({ kind: 'screen', role: conn.role, connId: conn.id });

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
    const result = await session.handle(actorOf(conn), message.cmd);
    send(conn, { t: 'result', id: message.id, result });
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
      if (hear(conn) && ws.bufferedAmount <= MAX_UNSENT_BYTES) ws.pong(data);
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
        send(conn, { t: 'beat' });
      }
    }
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, secure: boolean): void {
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

    const device = auth.check(req.headers.cookie, secure);
    const deviceId = 'id' in device ? device.id : null;
    const credentialId = role === 'dm' ? deviceId : null;
    if (role === 'dm' && (credentialId === null || !mayActAsDm(caller, secure, o.tlsOn))) {
      // Accepted first, because a browser cannot read the reason for a refused upgrade.
      wss.handleUpgrade(req, socket, head, (ws) => {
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

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => undefined); // ws closes the connection itself; 'close' follows
      if (old) close(old, CLOSE.replaced);
      const now = performance.now();
      const conn: Conn = {
        id: String(nextId++), ws, role, clientId, address, credentialId,
        lastHeard: now, windowStart: now, heardInWindow: 0, gone: false,
      };
      conns.add(conn);
      listen(conn);
      send(conn, { t: 'welcome', role, build: o.build });
      if (role === 'dm') session.dmJoined(conn.id);
      else session.tableJoined(conn.id, () => deviceId !== null && auth.isActive(deviceId));
      sendView(conn); // the other screens hear of it a moment later
      if (!old) logConnected(role);
    });
  }

  session.onChange((urgency) => (urgency === 'now' ? broadcast() : broadcastSoon()));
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
      clearInterval(heartbeat);
      if (pendingBroadcast) clearTimeout(pendingBroadcast);
      for (const conn of conns) {
        conn.gone = true; // the session is closing too and must not record these as losses
        conn.ws.close(GOING_AWAY);
      }
      conns.clear();
    },
  };
}
