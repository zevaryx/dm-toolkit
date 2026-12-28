/** A phone without the page: scans the code, asks for a character, moves, and keeps the newest view. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import type { Command, GameView, GuestView, PlayerView, ServerMessage, Square } from '../../src/shared/protocol.ts';
import type { Answer, DmClient } from './dm-client.ts';

const WAIT_MS = 10_000;

export interface PhoneClient {
  /** To come back with. */
  readonly cookie: string;
  /** Everything received, in order. */
  readonly messages: readonly ServerMessage[];
  view(): PlayerView;
  /** Throw if the phone is at another stage. */
  guest(): GuestView;
  game(): GameView;
  /** Never rejects: a command that was never answered gives 'lost'. At most 5 a second pass. */
  send(cmd: Command): Promise<Answer>;
  waitFor(check: (view: PlayerView) => boolean, what: string): Promise<PlayerView>;
  /** Asks for the character with this name, and expects `ok`. */
  ask(name: string): Promise<void>;
  /** Asks, and this DM approves, also if another phone has the character. */
  play(dm: DmClient, name: string): Promise<GameView>;
  /** Moves its own token from where it is now. */
  move(to: Square): Promise<Answer>;
  /** Why the connection ended. */
  closed(): Promise<number>;
  close(): Promise<void>;
}

/** `url`: the server's address. `key`: App.phoneKey, or the cookie of a phone that has been here. */
export async function openPhoneClient(url: string, key: string | { cookie: string }): Promise<PhoneClient> {
  const { origin } = new URL(url);
  let cookie = '';
  if (typeof key === 'string') {
    const reply = await fetch(`${origin}/api/play`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ key }),
    });
    assert.ok(reply.ok, `The key was refused: ${reply.status}`);
    cookie = reply.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  } else ({ cookie } = key);
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws?role=player&client=${crypto.randomUUID()}`, { headers: { cookie, origin } });

  const messages: ServerMessage[] = [];
  const waiting = new Map<number, (answer: Answer) => void>();
  const watchers = new Set<() => void>();
  let latest: PlayerView | null = null;
  let code: number | null = null;
  let nextId = 1;
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString()) as ServerMessage;
    messages.push(message);
    if (message.t === 'view' && message.view.role === 'player') {
      latest = message.view;
      for (const watch of [...watchers]) watch();
    } else if (message.t === 'result') {
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    }
  });
  ws.on('error', () => undefined); // 'close' follows
  ws.on('close', (reason) => {
    code = reason;
    for (const answer of waiting.values()) answer({ ok: false, error: 'lost' });
    waiting.clear();
    for (const watch of [...watchers]) watch();
  });

  const client: PhoneClient = {
    cookie, messages,
    view() {
      assert.ok(latest, 'The phone has no view yet');
      return latest;
    },
    guest() {
      const view = client.view();
      assert.ok(view.stage === 'guest', 'The phone is playing');
      return view;
    },
    game() {
      const view = client.view();
      assert.ok(view.stage === 'playing', 'The phone is not playing');
      return view;
    },
    send(cmd) {
      if (ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'lost' });
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ws.send(JSON.stringify({ t: 'cmd', id, cmd }));
      });
    },
    waitFor(check, what) {
      return new Promise((resolve, reject) => {
        const end = (): void => {
          clearTimeout(timer);
          watchers.delete(look);
        };
        const fail = (why: string): void => {
          end();
          reject(new Error(`The phone never saw ${what}: ${why}`));
        };
        const look = (): void => {
          if (latest && check(latest)) {
            end();
            resolve(latest);
          } else if (code !== null) fail(`closed with ${code}`);
        };
        const timer = setTimeout(() => fail('no such view'), WAIT_MS);
        watchers.add(look);
        look();
      });
    },
    async ask(name) {
      const row = client.guest().characters.find((c) => c.name === name);
      assert.ok(row, `${name} is not on the list`);
      const answer = await client.send({ name: 'player.ask', characterId: row.id });
      assert.ok(answer.ok, `Asking was refused: ${answer.ok ? '' : answer.error}`);
    },
    async play(dm, name) {
      await client.ask(name);
      const number = client.guest().asked?.phone;
      const isMine = (w: { number: number }): boolean => w.number === number;
      const { phones } = await dm.waitFor((view) => view.phones.waiting.some(isMine), 'the request');
      const request = phones.waiting.find(isMine);
      await dm.must({ name: 'phone.approve', requestId: request?.id ?? '', replaces: request?.current?.id ?? null });
      await client.waitFor((view) => view.stage === 'playing', 'the map');
      return client.game();
    },
    move(to) {
      const { map, me, tokens } = client.game();
      const at = tokens.find((token) => token.id === me.tokenId);
      assert.ok(map && at, 'The phone does not see its token');
      return client.send({ name: 'player.move', key: map.key, from: { col: at.col, row: at.row }, to, input: 'tap' });
    },
    async closed() {
      if (code === null) await once(ws, 'close');
      return code ?? 0;
    },
    async close() {
      if (code !== null) return;
      ws.close();
      await client.closed();
    },
  };
  await client.waitFor(() => true, 'anything');
  return client;
}
