/**
 * A stand-in for the sign-in parts of the server (docs/design/phase-7.md, section 6), in front of the real one:
 * it answers /api/session, /api/join, /api/password, /api/setup and /api/welcome, and ends connections with 4401.
 * A sign-in that it takes is made with the real server's join code, so that the page's connection is real.
 */
import type { Page, Route, WebSocketRoute } from 'playwright';
import type { AccessError, Install, SessionAnswer, SignInWay } from '../../src/shared/access.ts';
import { CODE } from './real-helpers.ts';

export const HOME = { dm: 'http://192.168.1.20:3000', table: 'http://192.168.1.20:3000/table' };
export const PUBLIC = 'https://dnd.example.com';
export const PASSWORD = 'correct horse battery';
export const SETUP_KEY = 'setup-key-123';
export const LOCAL_KEY = 'local-key-456';

export interface Access {
  signedIn: boolean;
  reason: 'none' | 'expired';
  /** The way while not signed in. */
  way: SignInWay;
  /** Null: none is set. */
  password: string | null;
  welcome: boolean;
  publicUrl: string | null;
  isPublic: boolean;
  home: { dm: string; table: string } | null;
  version: string;
  install: Install;
}

export interface Refuse { status: number; error: AccessError; retryAfterSec?: number }

export interface AccessFake extends Access {
  /** The bodies that were posted, by path. */
  readonly posts: { path: string; body: unknown }[];
  /** The next post to this path is refused, gets no answer, or waits until `release`. */
  next(path: string, what: Refuse | 'abort' | 'hold'): void;
  release(): void;
  /** While true no request for the session is answered. */
  down: boolean;
  /** Ends every connection of the page, as after a change of password. */
  kick(): Promise<void>;
}

/** Call before the page is loaded. */
export async function fakeAccess(page: Page, origin: string, start: Partial<Access> = {}): Promise<AccessFake> {
  // A browser that starts signed in needs the real server's cookie too.
  if (start.signedIn) {
    await page.request.post(`${origin}/api/join`, { headers: { origin }, data: { code: CODE, remember: true } });
  }
  const faults = new Map<string, Refuse | 'abort' | 'hold'>();
  const sockets = new Set<WebSocketRoute>();
  let held: (() => void)[] = [];

  const session = (): SessionAnswer => (fake.signedIn
    ? {
      signedIn: true, welcome: fake.welcome, hasPassword: fake.password !== null, publicUrl: fake.publicUrl,
      isPublic: fake.isPublic, version: fake.version, install: fake.install, home: fake.home,
    }
    : {
      signedIn: false, reason: fake.reason, way: fake.way, isPublic: fake.isPublic,
      publicUrl: fake.way === 'https' ? fake.publicUrl : null,
    });

  const refuse = (route: Route, { status, ...body }: Refuse): Promise<void> => route.fulfill({ status, json: body });
  const ok = (route: Route): Promise<void> => route.fulfill({ json: { ok: true } });
  /** Signs the browser in for real. */
  async function signIn(route: Route): Promise<void> {
    const response = await route.fetch({ url: new URL('/api/join', route.request().url()).href, postData: { code: CODE, remember: true } });
    fake.signedIn = true;
    await route.fulfill({ response });
  }

  async function kick(): Promise<void> {
    const open = [...sockets];
    sockets.clear();
    await Promise.all(open.map((socket) => socket.close({ code: 4401 })));
  }

  async function answer(route: Route, path: string, body: Record<string, unknown>): Promise<void> {
    if (path === '/api/join') {
      if ('key' in body) return body['key'] === LOCAL_KEY ? signIn(route) : refuse(route, { status: 401, error: 'wrong-key' });
      if (('password' in body) !== (fake.password !== null)) return refuse(route, { status: 409, error: 'other-way' });
      if ('password' in body) {
        return body['password'] === fake.password ? signIn(route) : refuse(route, { status: 401, error: 'wrong-password' });
      }
      return body['code'] === CODE ? signIn(route) : refuse(route, { status: 401, error: 'wrong-code' });
    }
    if (path === '/api/welcome') {
      fake.welcome = false;
      return ok(route);
    }
    if (path === '/api/setup') {
      if (fake.password !== null) return refuse(route, { status: 409, error: 'other-way' });
      if (body['key'] !== SETUP_KEY) return refuse(route, { status: 401, error: 'wrong-key' });
      fake.password = String(body['next']);
      fake.way = 'password';
      return signIn(route);
    }
    if (fake.password !== null && body['current'] !== fake.password) return refuse(route, { status: 403, error: 'wrong-password' });
    fake.password = String(body['next']);
    fake.way = 'password';
    // As the server does it: the old connections end, this device's own too, and may do so before the answer.
    await kick();
    await ok(route);
  }

  await page.route('**/api/session', (route) => (fake.down ? route.abort() : route.fulfill({ json: session() })));
  await page.route(/\/api\/(join|password|setup|welcome)$/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    fake.posts.push({ path, body });
    const fault = faults.get(path);
    faults.delete(path);
    if (fault === 'abort') return route.abort();
    if (fault === 'hold') await new Promise<void>((done) => held.push(done));
    else if (fault) return refuse(route, fault);
    await answer(route, path, body);
  });
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    const server = socket.connectToServer();
    sockets.add(socket);
    socket.onClose(() => {
      sockets.delete(socket);
      void server.close();
    });
  });

  const fake: AccessFake = {
    signedIn: false, reason: 'none', way: 'code', password: null, welcome: false, publicUrl: null, isPublic: false,
    home: HOME, version: '1.2.0', install: 'installed', ...start,
    posts: [],
    next: (path, what) => void faults.set(path, what),
    release() {
      const run = held;
      held = [];
      for (const done of run) done();
    },
    down: false,
    kick,
  };
  return fake;
}
