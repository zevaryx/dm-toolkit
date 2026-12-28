/**
 * A stand-in for the fight, hit points and notes of the server: it keeps to the rules of section 6 of
 * docs/design/phase-4.md as far as the DM page can tell, and puts its state into the DM's views. All
 * else goes to the real server.
 */
import type { Page, WebSocketRoute } from 'playwright';
import { changeHp } from '../../src/shared/hit-points.ts';
import type {
  ClientMessage, Command, CommandName, DmToken, DmView, ErrorCode, FightEntry, FightGroup, FightLine, Hp, HpChange, Result, ServerMessage,
} from '../../src/shared/protocol.ts';

interface Entry { id: string; tokenId: string | null; name: string; score: number | null; out: boolean }
interface Fight { id: string; mapId: string; round: number; turnId: string | null; shownId: string | null; entries: Entry[] }
interface Info { hp: Hp | null; last: HpChange | null; modifier: number; note: string | null }

export interface FightFake {
  fight: Fight | null;
  /** By token id. Change these, then `push`. */
  readonly info: Map<string, Info>;
  readonly notes: Map<string, string>;
  mapNote: string | null;
  /** The answers of the next rolls. After them, always 10. */
  readonly rolls: number[];
  readonly commands: Command[];
  view(): DmView;
  id(name: string): string;
  setHp(name: string, now: number, max: number, temp?: number): void;
  push(): void;
  /** As if another device had sent it. */
  other(cmd: Command): Result;
  /** Sends a command to the real server on the page's connection. */
  inject(cmd: Command): Promise<Result>;
  failNext(name: CommandName, error: ErrorCode): void;
  /** The next command of this name is done, but the connection goes down before anything comes back. */
  loseNext(name: CommandName): void;
  /** Commands of this name wait until `release`. */
  hold(name: CommandName): void;
  release(): void;
  down(): void;
  up(): void;
  sent<N extends CommandName>(name: N): Extract<Command, { name: N }>[];
}

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

/** Call before the page is loaded. */
export async function fakeFight(page: Page): Promise<FightFake> {
  const failures = new Map<CommandName, ErrorCode>();
  const held = new Set<CommandName>();
  const lost = new Set<CommandName>();
  let waiting: (() => void)[] = [];
  const open = new Set<() => void>();
  const undo = new Map<string, { tokenId: string; before: Hp | null }[]>();
  const answers = new Map<number, (result: Result) => void>();
  let latest: Extract<ServerMessage, { t: 'view' }> | null = null;
  let shown: DmView | null = null;
  let toPage: ((message: ServerMessage) => void) | null = null;
  let toServer: ((data: string) => void) | null = null;
  let isDown = false;
  let nextId = 0;
  let injected = 1_000_000;
  /** Hit points for the tokens that the page adds next. */
  let newHp: number | null = null;
  const known = new Set<string>();
  /** Tokens as last seen, for a fight whose map is not open. */
  const seen = new Map<string, DmToken & { mapId: string }>();

  const infoOf = (id: string): Info => {
    const found = fake.info.get(id) ?? { hp: null, last: null, modifier: 0, note: null };
    fake.info.set(id, found);
    return found;
  };
  const isVisible = (e: Entry): boolean => {
    const token = e.tokenId === null ? undefined : seen.get(e.tokenId);
    return token !== undefined && token.shown && !token.inHiddenArea && token.mapId === latestDm()?.tableView.mapId;
  };
  const latestDm = (): DmView | null => (latest?.view.role === 'dm' ? latest.view : null);

  const fake: FightFake = {
    fight: null, info: new Map(), notes: new Map(), mapNote: null, rolls: [], commands: [],
    view() {
      if (!shown) throw new Error('No view yet');
      return shown;
    },
    id(name) {
      const token = [...seen.values()].find((t) => t.name === name);
      if (!token) throw new Error(`No token ${name}`);
      return token.id;
    },
    setHp: (name, now, max, temp = 0) => void Object.assign(infoOf(fake.id(name)), { hp: { now, max, temp } }),
    push() {
      if (!latest) return;
      const message = structuredClone(latest);
      const { view } = message;
      if (view.role !== 'dm') return;
      for (const token of view.open.tokens) {
        seen.set(token.id, { ...token, mapId: view.open.id });
        if (!known.has(token.id) && newHp !== null) infoOf(token.id).hp = { now: newHp, max: newHp, temp: 0 };
        known.add(token.id);
        const { hp, last, modifier, note } = infoOf(token.id);
        Object.assign(token, { hp, lastHpChange: last, modifier, note });
      }
      for (const map of view.maps) if (map.id === view.open.id) map.note = fake.mapNote;
      const { fight } = fake;
      if (fight) {
        if (view.open.id === fight.mapId) {
          for (const e of [...fight.entries]) if (e.tokenId !== null && !view.open.tokens.some((t) => t.id === e.tokenId)) drop(fight, e);
        }
        const turn = fight.entries.find((e) => e.id === fight.turnId);
        if (turn && isVisible(turn)) fight.shownId = turn.id;
      }
      view.fight = fight && {
        id: fight.id, mapId: fight.mapId, round: fight.round, turnId: fight.turnId, shownId: fight.shownId,
        entries: fight.entries.map((e): FightEntry => {
          const token = e.tokenId === null ? undefined : seen.get(e.tokenId);
          const { hp, last, note } = e.tokenId === null ? { hp: null, last: null, note: null } : infoOf(e.tokenId);
          return {
            id: e.id, name: token?.name ?? e.name, score: e.score, out: e.out,
            token: token ? {
              id: token.id, kind: token.kind, art: token.art, conditions: token.conditions, hp, lastHpChange: last, note,
              unseen: !token.shown ? 'not-shown' : token.inHiddenArea ? 'hidden-area' : token.mapId !== view.tableView.mapId ? 'other-map' : null,
              rules: null, modifier: token.modifier,
            } : null,
          };
        }),
      };
      shown = view;
      toPage?.(message);
    },
    other(cmd) {
      const result = run(cmd);
      fake.push();
      return result;
    },
    inject(cmd) {
      injected += 1;
      const id = injected;
      return new Promise((resolve, reject) => {
        if (!toServer) {
          reject(new Error('The page is not connected'));
          return;
        }
        answers.set(id, resolve);
        toServer(JSON.stringify({ t: 'cmd', id, cmd } satisfies ClientMessage));
      });
    },
    failNext: (name, error) => void failures.set(name, error),
    loseNext: (name) => void lost.add(name),
    hold: (name) => void held.add(name),
    release() {
      held.clear();
      const all = waiting;
      waiting = [];
      for (const go of all) go();
    },
    down() {
      isDown = true;
      for (const cut of [...open]) cut();
    },
    up() {
      isDown = false;
    },
    sent: <N extends CommandName>(name: N) => fake.commands.filter((c): c is Extract<Command, { name: N }> => c.name === name),
  };

  const rank = (e: Entry): number => (e.tokenId === null ? 2 : seen.get(e.tokenId)?.kind === 'player' ? 0 : 1);
  const isAfter = (a: Entry, b: Entry): boolean =>
    ((a.score ?? -100) !== (b.score ?? -100) ? (a.score ?? -100) < (b.score ?? -100) : rank(a) > rank(b));
  function insert(entries: Entry[], one: Entry): void {
    const at = entries.findIndex((e) => isAfter(e, one));
    entries.splice(at < 0 ? entries.length : at, 0, one);
  }
  function step(fight: Fight, by: 1 | -1): boolean {
    let at = fight.entries.findIndex((e) => e.id === fight.turnId);
    let { round } = fight;
    for (let i = 0; i < fight.entries.length; i += 1) {
      at += by;
      if (at >= fight.entries.length) {
        at = 0;
        round += 1;
      } else if (at < 0) {
        at = fight.entries.length - 1;
        round -= 1;
      }
      if (round < 1) return false;
      const next = fight.entries[at];
      if (next && !next.out) {
        Object.assign(fight, { turnId: next.id, round });
        return true;
      }
    }
    fight.turnId = null;
    return true;
  }
  function leave(fight: Fight, entry: Entry): void {
    entry.out = true;
    if (fight.shownId === entry.id) fight.shownId = null;
    if (fight.turnId === entry.id) {
      if (fight.entries.every((e) => e.out)) fight.turnId = null;
      else step(fight, 1);
    }
  }
  function drop(fight: Fight, entry: Entry): void {
    leave(fight, entry);
    fight.entries = fight.entries.filter((e) => e !== entry);
  }
  const makeEntries = (groups: FightGroup[], lines: FightLine[]): Entry[] => [
    ...groups.flatMap(({ tokenIds, score, modifier }) => {
      if (modifier !== null) for (const id of tokenIds) infoOf(id).modifier = modifier;
      const isPlayer = seen.get(tokenIds[0] ?? '')?.kind === 'player';
      const all = score ?? (isPlayer ? null : (fake.rolls.shift() ?? 10) + infoOf(tokenIds[0] ?? '').modifier);
      return tokenIds.map((tokenId) => ({ id: `e${(nextId += 1)}`, tokenId, name: '', score: all, out: false }));
    }),
    ...lines.map(({ text, score }) => ({ id: `e${(nextId += 1)}`, tokenId: null, name: text, score, out: false })),
  ];

  function run(cmd: Command): Result {
    const { fight } = fake;
    const entry = 'entryId' in cmd ? fight?.entries.find((e) => e.id === cmd.entryId) : undefined;
    switch (cmd.name) {
      case 'fight.make': {
        if (fight) return no('stale');
        if (cmd.groups.length + cmd.lines.length === 0) return no('not-allowed');
        const entries: Entry[] = [];
        for (const e of makeEntries(cmd.groups, cmd.lines)) insert(entries, e);
        fake.fight = { id: `f${(nextId += 1)}`, mapId: cmd.mapId, round: 0, turnId: null, shownId: null, entries };
        return OK;
      }
      case 'fight.add':
        if (fight?.id !== cmd.fightId) return no('stale');
        for (const e of makeEntries(cmd.groups, cmd.lines)) insert(fight.entries, e);
        return OK;
      case 'fight.start': {
        if (fight?.id !== cmd.fightId) return no('stale');
        if (fight.round === 0) Object.assign(fight, { round: 1, turnId: fight.entries.find((e) => !e.out)?.id ?? null });
        return OK;
      }
      case 'fight.next':
      case 'fight.previous':
        if (!fight) return no('no-fight');
        if (cmd.seen.round !== fight.round || cmd.seen.entryId !== fight.turnId) return no('stale');
        return step(fight, cmd.name === 'fight.next' ? 1 : -1) ? OK : no('not-allowed');
      case 'fight.score':
        if (!fight || !entry) return no('stale');
        entry.score = cmd.score;
        fight.entries = fight.entries.filter((e) => e !== entry);
        insert(fight.entries, entry);
        return OK;
      case 'fight.move': {
        if (!fight || !entry) return no('stale');
        const rest = fight.entries.filter((e) => e !== entry);
        const at = rest.findIndex((e) => e.id === cmd.beforeId);
        rest.splice(at < 0 ? rest.length : at, 0, entry);
        fight.entries = rest;
        return OK;
      }
      case 'fight.out':
        if (!fight || !entry) return no('stale');
        if (cmd.out) leave(fight, entry);
        else {
          entry.out = false;
          if (fight.round > 0) fight.turnId ??= entry.id;
        }
        return OK;
      case 'fight.end':
        fake.fight = null;
        return OK;
      case 'hp.change': {
        const id = `change-${(nextId += 1)}`;
        const steps = cmd.targets.flatMap(({ id: tokenId, half }) => {
          const before = infoOf(tokenId).hp;
          const after = changeHp(before, cmd.what, cmd.amount, half);
          return after ? [{ tokenId, before, half, ...after }] : [];
        });
        if (steps.length === 0) return no('no-hp');
        for (const s of steps) {
          Object.assign(infoOf(s.tokenId), { hp: s.hp, last: { id, what: cmd.what, amount: cmd.amount, half: s.half, fromTemp: s.fromTemp } });
        }
        undo.set(id, steps.map(({ tokenId, before }) => ({ tokenId, before })));
        return { ok: true, id };
      }
      case 'hp.undo': {
        const back = (undo.get(cmd.changeId) ?? []).filter(({ tokenId }) => infoOf(tokenId).last?.id === cmd.changeId);
        if (back.length === 0) return no('stale');
        for (const { tokenId, before } of back) Object.assign(infoOf(tokenId), { hp: before, last: null });
        return { ok: true, count: back.length };
      }
      default: throw new Error(`Not faked: ${cmd.name}`);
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
    toServer = (data) => server.send(data);
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.t === 'view') {
        latest = message;
        fake.push();
        return;
      }
      const answer = message.t === 'result' ? answers.get(message.id) : undefined;
      if (answer && message.t === 'result') answer(message.result);
      else socket.send(data);
    });
    socket.onMessage((data) => {
      const { id, cmd } = JSON.parse(String(data)) as ClientMessage;
      fake.commands.push(cmd);
      const go = (): void => {
        const error = failures.get(cmd.name);
        failures.delete(cmd.name);
        if (!error && !/^(fight|hp)\./.test(cmd.name)) {
          if (cmd.name === 'token.add') newHp = cmd.hp;
          server.send(data);
          return;
        }
        if (lost.delete(cmd.name)) {
          run(cmd);
          fake.down();
          return;
        }
        // Only the tokens of the open map can be added. Lines have nothing to do with a map.
        const isElsewhere = cmd.name === 'fight.add' && cmd.groups.length > 0
          && cmd.fightId === fake.fight?.id && fake.fight.mapId !== latestDm()?.open.id;
        const result = error ? no(error) : isElsewhere ? no('stale') : run(cmd);
        // As the real server does: the view first, then the answer.
        if (result.ok) fake.push();
        toPage?.({ t: 'result', id, result });
      };
      if (held.has(cmd.name)) waiting.push(go);
      else go();
    });
  });
  // The address of the design, for when the page reads notes.
  await page.route('**/api/notes/token/*', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    const version = fake.info.get(id)?.note ?? null;
    await route.fulfill({ json: { version, text: version === null ? '' : fake.notes.get(version) ?? '' } });
  });
  return fake;
}
