/**
 * A stand-in for the note and handout parts of the server: it keeps both in memory, answers their
 * routes and commands, and puts their state into the DM's views. All else goes to the real server.
 */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Locator, Page, Route, WebSocketRoute } from 'playwright';
import type {
  ClientMessage, Command, CommandName, DmHandouts, DmView, ErrorCode, HandoutInfo, Result, ServerMessage,
} from '../../src/shared/protocol.ts';
import { CODE, openPage, startBrowser, startServer, until } from './real-helpers.ts';

export const LAPTOP = { viewport: { width: 1440, height: 900 } };
export const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
export const NARROW = { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true };

export interface Note { version: string; text: string }

export interface InfoFake {
  /** By `token/<id>` or `map/<id>`. */
  readonly notes: Map<string, Note>;
  /** Places whose token or map is gone. */
  readonly gone: Set<string>;
  /** What a note POST does: `offline` never arrives, `lost` is saved but not answered. */
  noteFault: 'offline' | 'lost' | 'hold' | null;
  /** Answers the held POSTs. */
  release(): void;
  /** Every note that was sent, and how many were on their way at once. */
  readonly posts: { place: string; text: string; base: string | null }[];
  most: number;
  handouts: HandoutInfo[];
  up: DmHandouts['up'];
  listAnswer: ((route: Route) => Promise<void>) | null;
  uploadAnswer: ((route: Route) => Promise<void>) | null;
  readonly commands: Command[];
  /** Anything else in the view that a test needs different. */
  patch: ((view: DmView) => void) | null;
  push(): void;
  /** The handout list has changed. */
  changed(): void;
  /** Writes a note as another device would. */
  write(place: string, text: string): void;
  failNext(name: CommandName, error: ErrorCode): void;
  down(): void;
  up_(): void;
}

export const textHandout = (id: string, name: string, body: string): HandoutInfo =>
  ({ id, name, turn: 0, picture: null, text: { body, version: `${id}-1` } });

/** Call before the page is loaded. */
export async function fakeInfo(page: Page): Promise<InfoFake> {
  const failures = new Map<CommandName, ErrorCode>();
  const open = new Set<() => void>();
  const held: (() => void)[] = [];
  let latest: Extract<ServerMessage, { t: 'view' }> | null = null;
  let toPage: ((message: ServerMessage) => void) | null = null;
  let isDown = false;
  let next = 1;
  let list = 'list-1';
  let bloodied = false;
  let running = 0;

  const fake: InfoFake = {
    notes: new Map(), gone: new Set(), noteFault: null, posts: [], most: 0, handouts: [], up: null,
    listAnswer: null, uploadAnswer: null, commands: [], patch: null,
    release() {
      fake.noteFault = null;
      for (const run of held.splice(0)) run();
    },
    push() {
      if (!latest) return;
      const message = structuredClone(latest);
      const { view } = message;
      if (view.role !== 'dm') return;
      view.handouts = { list, up: fake.up };
      view.campaign.showBloodied = bloodied;
      for (const token of view.open.tokens) token.note = fake.notes.get(`token/${token.id}`)?.version ?? null;
      view.open.tokens = view.open.tokens.filter((t) => !fake.gone.has(`token/${t.id}`));
      for (const map of view.maps) map.note = fake.notes.get(`map/${map.id}`)?.version ?? null;
      fake.patch?.(view);
      toPage?.(message);
    },
    changed() {
      list = `list-${(next += 1)}`;
      fake.push();
    },
    write(place, text) {
      fake.notes.set(place, { version: `v${(next += 1)}`, text });
      fake.push();
    },
    failNext: (name, error) => void failures.set(name, error),
    down() {
      isDown = true;
      for (const cut of [...open]) cut();
    },
    up_() {
      isDown = false;
    },
  };

  const find = (id: string): HandoutInfo | undefined => fake.handouts.find((h) => h.id === id);

  function run(cmd: Command): Result {
    switch (cmd.name) {
      case 'campaign.bloodied':
        bloodied = cmd.shown;
        return { ok: true };
      case 'handout.text': {
        const id = `text-${(next += 1)}`;
        fake.handouts = [textHandout(id, cmd.text, cmd.body), ...fake.handouts];
        list = `list-${(next += 1)}`;
        return { ok: true, id };
      }
      case 'handout.show': {
        const handout = find(cmd.handoutId);
        if (!handout) return { ok: false, error: 'unknown-handout' };
        fake.up = { id: handout.id, name: handout.name, state: 'shown' };
        return { ok: true };
      }
      case 'handout.hide':
        fake.up = null;
        return { ok: true };
      case 'handout.turn':
      case 'handout.edit':
      case 'handout.delete': {
        const handout = find(cmd.handoutId);
        if (!handout) return { ok: false, error: 'unknown-handout' };
        if (cmd.name === 'handout.turn') handout.turn = cmd.turn;
        else if (cmd.name === 'handout.delete') {
          fake.handouts = fake.handouts.filter((h) => h !== handout);
          if (fake.up?.id === handout.id) fake.up = null;
        } else {
          if (handout.text && cmd.base !== handout.text.version && cmd.body !== handout.text.body) return { ok: false, error: 'stale' };
          handout.name = cmd.text;
          if (cmd.body !== null) handout.text = { body: cmd.body, version: `v${(next += 1)}` };
          if (fake.up?.id === handout.id) fake.up.name = cmd.text;
        }
        list = `list-${(next += 1)}`;
        return { ok: true };
      }
      default: return { ok: false, error: 'not-allowed' };
    }
  }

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
    toPage = (message) => socket.send(JSON.stringify(message));
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.t !== 'view') {
        socket.send(data);
        return;
      }
      latest = message;
      fake.push();
    });
    socket.onMessage((data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      fake.commands.push(cmd);
      const error = failures.get(cmd.name);
      if (!error && !cmd.name.startsWith('handout.') && cmd.name !== 'campaign.bloodied') {
        server.send(data);
        return;
      }
      failures.delete(cmd.name);
      const result: Result = error ? { ok: false, error } : run(cmd);
      if (result.ok) fake.push();
      toPage?.({ t: 'result', id, result });
    });
  });

  await page.route('**/api/notes/**', async (route) => {
    const place = new URL(route.request().url()).pathname.slice('/api/notes/'.length);
    const now = (): { version: string | null; text: string } => fake.notes.get(place) ?? { version: null, text: '' };
    if (isDown || (fake.noteFault === 'offline')) return route.abort();
    if (route.request().method() === 'GET') {
      if (fake.gone.has(place)) return route.fulfill({ status: 404, body: 'Not found' });
      return route.fulfill({ json: now() });
    }
    const { text, base } = route.request().postDataJSON() as { text: string; base: string | null };
    fake.posts.push({ place, text, base });
    if ([...text].length > 5000) return route.fulfill({ status: 400, json: { error: 'bad-text' } });
    running += 1;
    fake.most = Math.max(fake.most, running);
    if (fake.noteFault === 'hold') await new Promise<void>((resolve) => held.push(resolve));
    running -= 1;
    if (fake.gone.has(place)) return route.fulfill({ status: 404, json: { error: 'gone' } });
    const saved = now();
    if (base !== saved.version && text !== saved.text) {
      return route.fulfill({ status: 409, json: { error: 'changed', ...saved } });
    }
    let { version } = saved;
    if (text !== saved.text) {
      version = text === '' ? null : `v${(next += 1)}`;
      if (version === null) fake.notes.delete(place);
      else fake.notes.set(place, { version, text });
    }
    fake.push();
    if (fake.noteFault === 'lost') {
      fake.noteFault = null;
      return route.abort();
    }
    return route.fulfill({ json: { version } });
  });

  await page.route(/\/api\/handouts(\?.*)?$/, async (route) => {
    if (isDown) return route.abort();
    if (route.request().method() === 'GET') {
      if (fake.listAnswer) return fake.listAnswer(route);
      return route.fulfill({ json: { list, handouts: fake.handouts } });
    }
    if (fake.uploadAnswer) return fake.uploadAnswer(route);
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    const id = `picture-${(next += 1)}`;
    fake.handouts = [{
      id, name, turn: 0, text: null,
      picture: { thumbUrl: '/art/fighter.svg', pictureUrl: '/art/fighter.svg', widthPx: 1600, heightPx: 900, missing: false },
    }, ...fake.handouts];
    fake.changed();
    return route.fulfill({ json: { handoutId: id } });
  });

  return fake;
}

export interface Dm {
  page: Page; fake: InfoFake; problems: string[];
  maps: Locator; sheet: Locator; bar: Locator; dialog: Locator;
  view(): DmView;
}

/** The DM page, signed in, with the stand-in between it and a real server. */
export async function openDmWithFake(
  t: TestContext, options: typeof LAPTOP | typeof PHONE, prepare?: (page: Page, url: string) => Promise<void>,
): Promise<Dm> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  let fake: InfoFake | null = null;
  let seen: DmView | null = null;
  const { page, problems } = await openPage(browser, server.url, options, async (p) => {
    fake = await fakeInfo(p);
    await prepare?.(p, server.url);
  });
  const ready: InfoFake = fake ?? assert.fail('No stand-in');
  ready.patch = (view) => (seen = view);
  await page.getByLabel('Join code').fill(CODE);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await until(() => seen !== null, 'the first view');
  return {
    page, problems, fake: ready,
    maps: page.locator('#maps'), sheet: page.locator('.sheet'), bar: page.locator('#handout-bar'),
    dialog: page.locator('#confirm'),
    view: () => seen ?? assert.fail('No view'),
  };
}

export const press = (inside: Locator, name: string | RegExp): Promise<void> =>
  inside.getByRole('button', { name, exact: true }).click();
export const field = (inside: Locator, name: string): Locator => inside.getByRole('textbox', { name, exact: true });
export const tab = (page: Page, name: string): Promise<void> =>
  page.locator('#tabs').getByRole('button', { name, exact: true }).click();
export const focused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);

/** Every control is big enough for a finger, and nothing sticks out of the page. */
export async function checkLayout(page: Page, inside: Locator): Promise<void> {
  const small = await inside.evaluate((host) => [...host.querySelectorAll('button, textarea, input:not([type=checkbox], [type=radio], [type=file]), label:has(input)')]
    .map((e) => ({ text: e.getAttribute('aria-label') ?? e.textContent, box: e.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 43.9 || box.height < 43.9 || box.right > innerWidth + 0.5 || box.left < 0))
    .map(({ text, box }) => `${text} ${box.width} x ${box.height} at ${box.left}`));
  assert.deepEqual(small, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}
