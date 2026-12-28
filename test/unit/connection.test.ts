import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../../src/web/common/connection.ts';
import type { ConnectionEnv, ConnStatus } from '../../src/web/common/connection.ts';
import type { Command, TableView } from '../../src/shared/protocol.ts';

interface FakeSocket {
  url: string; sent: string[]; closed: boolean;
  message(data: unknown): void;
  close(code: number): void;
}

function setup(
  options: { build?: string; random?: number; storageFails?: boolean; stored?: Map<string, string>; now?: number } = {},
) {
  let now = options.now ?? 1_000_000;
  let wake = (): void => {};
  let timers: { at: number; run: () => void }[] = [];
  const sockets: FakeSocket[] = [];
  const stored = options.stored ?? new Map<string, string>();
  const statuses: ConnStatus[] = [];
  const views: TableView[] = [];
  /** The table's number and whether its mouse works, as they came. */
  const about: (number | boolean)[] = [];
  const lates: number[] = [];
  const log = { reloads: 0, unsubscribed: false };

  const env: ConnectionEnv = {
    openSocket(url, on) {
      const socket: FakeSocket = { url, sent: [], closed: false, ...on };
      sockets.push(socket);
      return {
        send: (data) => socket.sent.push(data),
        close: () => { socket.closed = true; },
      };
    },
    now: () => now,
    steadyNow: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => { timers = timers.filter((t) => t !== timer); };
    },
    random: () => options.random ?? 0.5,
    onWake(fn) {
      wake = fn;
      return () => { log.unsubscribed = true; };
    },
    location: { protocol: 'http:', host: 'pi.local:3000' },
    build: options.build,
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        if (options.storageFails) throw new Error('blocked');
        stored.set(key, value);
      },
    },
    reload: () => { log.reloads += 1; },
  };

  /** Runs due timers in order while moving the clock. */
  const tick = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      now = next.at;
      next.run();
    }
    now = end;
  };
  const latest = (): FakeSocket => {
    const socket = sockets.at(-1);
    assert.ok(socket);
    return socket;
  };
  const say = (message: unknown): void => latest().message(JSON.stringify(message));
  const welcome = (build = 'b1'): void => say({ t: 'welcome', role: 'table', build, screen: 47 });

  const connection = connect(
    { role: 'table', onView: (v, lateMs) => { views.push(v); lates.push(lateMs); }, onStatus: (s) => statuses.push(s),
      onScreen: (n) => about.push(n), onMouse: (allowed) => about.push(allowed) },
    env,
  );
  return {
    connection, sockets, statuses, about, views, lates, log, stored, tick, latest, say, welcome,
    wake: () => wake(),
    /** Moves the clock without running timers, as a sleeping phone does. */
    sleep: (ms: number) => { now += ms; },
    now: () => now,
    timers: () => timers.length,
    states: () => statuses.map((s) => s.state),
  };
}

const view = (rev: number, role = 'table', now = 0): unknown => ({ t: 'view', view: { role, rev }, now });
const cmd: Command = { name: 'test.running' };
const lost = { ok: false, error: 'lost' };

test('connects with role and client id, then reports views', () => {
  const t = setup();
  assert.match(t.latest().url, /^ws:\/\/pi\.local:3000\/ws\?role=table&client=[0-9a-f]{32}$/);
  assert.deepEqual(t.states(), ['connecting']);
  t.welcome();
  t.say(view(1));
  assert.deepEqual(t.states(), ['connecting', 'connected']);
  assert.deepEqual(t.views.map((v) => v.rev), [1]);
});

test('ignores a lower rev, another role and junk; welcome resets rev', () => {
  const t = setup();
  t.welcome();
  t.say(view(5));
  t.say(view(4));
  t.say(view(6, 'dm'));
  for (const junk of ['{', '1', 'null', '{"t":"view"}', '{"t":"beat"}', '{"t":"view","view":{"role":"table","rev":7}}', new ArrayBuffer(1)]) t.latest().message(junk);
  assert.deepEqual(t.views.map((v) => v.rev), [5]);
  t.latest().close(1006);
  t.tick(250);
  t.welcome();
  t.say(view(0));
  assert.deepEqual(t.views.map((v) => v.rev), [5, 0]);
});

test('a table hears its number at each welcome, and when its mouse is allowed', () => {
  const t = setup();
  t.say({ t: 'mouse', allowed: true }); // before the welcome
  t.welcome();
  t.say({ t: 'mouse', allowed: false });
  t.say({ t: 'mouse' });
  t.say({ t: 'mouse', allowed: true });
  assert.deepEqual(t.about, [47, false, true]);
  t.latest().close(1006);
  t.tick(250);
  t.say({ t: 'welcome', role: 'table', build: 'b1', screen: null });
  assert.deepEqual(t.about, [47, false, true], 'other roles have no number');
});

test('request resolves with the result', async () => {
  const t = setup();
  t.welcome();
  const reply = t.connection.request(cmd);
  assert.deepEqual(JSON.parse(t.latest().sent[0] ?? ''), { t: 'cmd', id: 1, cmd });
  t.say({ t: 'result', id: 1, result: { ok: false, error: 'busy' } });
  assert.deepEqual(await reply, { ok: false, error: 'busy' });
});

test('nothing is queued or resent', async () => {
  const t = setup();
  assert.deepEqual(await t.connection.request(cmd), lost);
  t.welcome();
  const inFlight = t.connection.request(cmd);
  t.latest().close(1006);
  assert.deepEqual(await inFlight, lost);
  assert.deepEqual(await t.connection.request(cmd), lost);
  t.tick(250);
  t.welcome();
  assert.deepEqual(t.latest().sent, []);
});

test('retry waits grow, then stay at 3 s', () => {
  const t = setup();
  for (const wait of [250, 500, 1000, 2000, 3000, 3000]) {
    const count = t.sockets.length;
    t.latest().close(1006);
    t.tick(wait - 1);
    assert.equal(t.sockets.length, count, `early at ${wait}`);
    t.tick(1);
    assert.equal(t.sockets.length, count + 1, `late at ${wait}`);
  }
  assert.equal(t.states().filter((s) => s === 'lost').length, 1);
});

test('the waits start again only after a connection has lasted 5 s', () => {
  for (const [lasted, wait] of [[0, 1000], [4999, 1000], [5000, 250]] as const) {
    const t = setup();
    t.latest().close(1006);
    t.tick(250);
    t.latest().close(1006);
    t.tick(500);
    t.welcome();
    t.tick(Math.min(lasted, 3000));
    t.say({ t: 'beat', now: 0 });
    t.tick(lasted - Math.min(lasted, 3000));
    t.latest().close(1006);
    const count = t.sockets.length;
    t.tick(wait - 1);
    assert.equal(t.sockets.length, count, `early after ${lasted}`);
    t.tick(1);
    assert.equal(t.sockets.length, count + 1, `late after ${lasted}`);
  }
});

test('retry waits vary by up to 20%', () => {
  for (const [random, wait] of [[0, 200], [1, 300]] as const) {
    const t = setup({ random });
    t.latest().close(1006);
    t.tick(wait - 1);
    assert.equal(t.sockets.length, 1);
    t.tick(1);
    assert.equal(t.sockets.length, 2);
  }
});

test('an attempt without a welcome is abandoned after 4 s', () => {
  const t = setup();
  t.tick(3999);
  assert.equal(t.latest().closed, false);
  t.tick(1);
  assert.equal(t.sockets[0]?.closed, true);
  assert.deepEqual(t.states(), ['connecting', 'lost']);
  t.tick(250);
  assert.equal(t.sockets.length, 2);
});

test('5 s of silence drops the socket; beats keep it', async () => {
  const t = setup();
  t.welcome();
  for (let i = 0; i < 5; i += 1) {
    t.tick(2000);
    t.say({ t: 'beat', now: 0 });
  }
  const heard = t.now();
  const reply = t.connection.request(cmd);
  t.tick(4999);
  assert.equal(t.latest().closed, false);
  t.tick(1);
  assert.deepEqual(t.statuses.at(-1), { state: 'lost', since: heard });
  assert.equal(t.sockets[0]?.closed, true);
  assert.deepEqual(await reply, lost);
  // Late events from the dropped socket change nothing.
  t.sockets[0]?.message(JSON.stringify(view(9)));
  t.sockets[0]?.close(4401);
  assert.equal(t.views.length, 0);
  assert.equal(t.statuses.at(-1)?.state, 'lost');
});

for (const [code, state] of [[4401, 'signed-out'], [4409, 'replaced']] as const) {
  test(`close ${code} stops retrying until told to`, () => {
    const t = setup();
    t.welcome();
    t.latest().close(code);
    t.sleep(10_000);
    t.wake();
    t.tick(60_000);
    assert.equal(t.sockets.length, 1);
    assert.equal(t.timers(), 0);
    assert.equal(t.states().at(-1), state);
    t.connection.retryNow();
    assert.equal(t.sockets.length, 2);
    assert.equal(t.states().at(-1), 'connecting');
  });
}

test('close 4429 says that there is no room, and is retried until there is', () => {
  const t = setup();
  t.latest().close(4429);
  assert.deepEqual(t.states(), ['connecting', 'full']);
  t.tick(250);
  assert.equal(t.sockets.length, 2);
  t.latest().close(4429);
  t.tick(500);
  assert.equal(t.sockets.length, 3);
  assert.deepEqual(t.states(), ['connecting', 'full'], 'said once');
  t.latest().close(1006);
  assert.equal(t.states().at(-1), 'lost');
  t.tick(1000);
  t.latest().close(4429);
  assert.equal(t.states().at(-1), 'full');
  t.tick(2000);
  t.welcome();
  assert.equal(t.states().at(-1), 'connected');
});

test('close 4400 is retried', () => {
  const t = setup();
  t.welcome();
  t.latest().close(4400);
  t.tick(250);
  assert.equal(t.sockets.length, 2);
});

test('retryNow connects at once and resets the waits', () => {
  const t = setup();
  t.welcome();
  t.connection.retryNow();
  assert.equal(t.sockets.length, 1); // no effect while connected
  t.latest().close(1006);
  t.connection.retryNow();
  assert.equal(t.sockets.length, 2);
  t.latest().close(1006);
  t.tick(250);
  assert.equal(t.sockets.length, 3);
});

test('wake reconnects only when nothing was heard for 2.5 s', () => {
  const t = setup();
  t.welcome();
  t.sleep(2499);
  t.wake();
  assert.equal(t.sockets.length, 1);
  t.sleep(1);
  t.wake();
  t.wake(); // a second event in the same bunch
  assert.equal(t.sockets.length, 2);
  assert.equal(t.sockets[0]?.closed, true);
  assert.equal(t.states().at(-1), 'lost');
});

test('wake cuts a long wait short', () => {
  const t = setup();
  for (let i = 0; i < 6; i += 1) {
    t.latest().close(1006);
    t.tick(3000);
  }
  t.latest().close(1006);
  const count = t.sockets.length;
  t.wake();
  assert.equal(t.sockets.length, count + 1);
  t.latest().close(1006);
  t.tick(250);
  assert.equal(t.sockets.length, count + 2);
});

test('a changed build reloads once for that build', () => {
  const t = setup({ build: 'old' });
  t.welcome('new');
  assert.equal(t.log.reloads, 1);
  assert.equal(t.log.unsubscribed, true);
  assert.equal(t.timers(), 0);

  const after = setup({ build: 'old' });
  after.stored.set('dmtk-reloaded-build', 'new');
  after.welcome('new');
  assert.equal(after.log.reloads, 0);
  assert.equal(after.states().at(-1), 'connected');
});

test('no reload for the same build, an unknown build or blocked storage', () => {
  for (const options of [{ build: 'b1' }, {}, { build: 'old', storageFails: true }]) {
    const t = setup(options);
    t.welcome('b1');
    assert.equal(t.log.reloads, 0);
    assert.equal(t.states().at(-1), 'connected');
  }
});

test('close stops everything', async () => {
  const t = setup();
  t.welcome();
  const reply = t.connection.request(cmd);
  t.connection.close();
  assert.deepEqual(await reply, lost);
  t.connection.retryNow();
  t.tick(60_000);
  assert.equal(t.sockets.length, 1);
  assert.equal(t.timers(), 0);
  assert.equal(t.latest().closed, true);
  assert.equal(t.log.unsubscribed, true);
  assert.deepEqual(t.states(), ['connecting', 'connected']);
});

test('lateness and server time come from the fastest recent message, and start again on welcome', () => {
  const t = setup({ now: 0 });
  t.welcome();
  const at = (client: number, server: number, rev: number): void => {
    t.sleep(client - t.now());
    t.say(view(rev, 'table', server));
  };
  at(1000, 500, 1);
  at(3100, 2500, 2);
  at(9000, 6000, 3);
  assert.deepEqual(t.lates, [0, 100, 2500]);
  t.sleep(1000);
  assert.equal(t.connection.serverNow(), 9500);

  // The server's own clock started again.
  t.latest().close(1006);
  t.tick(250);
  t.welcome();
  at(11_000, 100, 0);
  assert.equal(t.lates.at(-1), 0);
  assert.equal(t.connection.serverNow(), 100);
});

test('beats count for the clock, and only the last 30 messages do', () => {
  const t = setup({ now: 0 });
  t.welcome();
  t.say({ t: 'beat', now: 0 });
  t.sleep(300);
  for (let i = 0; i < 28; i += 1) t.say({ t: 'beat', now: 0 });
  t.say(view(1));
  assert.deepEqual(t.lates, [300]);
  t.say(view(2));
  assert.deepEqual(t.lates, [300, 0]);
});

test('the client id survives a reload, and works without storage', () => {
  const first = setup();
  const again = setup({ stored: first.stored });
  assert.equal(again.latest().url, first.latest().url);
  assert.notEqual(setup().latest().url, first.latest().url);
  assert.match(setup({ storageFails: true }).latest().url, /client=[0-9a-f]{32}$/);
});

test('a table whose id was taken by a duplicated tab goes on with a new one', () => {
  const t = setup();
  t.welcome();
  const { url } = t.latest();
  t.latest().close(4409);
  t.connection.retryNow();
  assert.notEqual(t.latest().url, url);
  assert.equal(setup({ stored: t.stored }).latest().url, t.latest().url);
  t.latest().close(1006);
  t.tick(250);
  assert.equal(t.latest().url, t.sockets[1]?.url);
});
