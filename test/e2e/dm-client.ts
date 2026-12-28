/**
 * The DM side of a test without the DM page: signs in with the join code, sends commands over a
 * WebSocket and keeps the newest view.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type {
  Command, Condition, DmView, FightEntry, HandoutInfo, NotePlace, Result, ServerMessage, Square, TokenKind, TokenSize,
} from '../../src/shared/protocol.ts';
import { emptySet, encodeSet, putSquare } from '../../src/shared/squares.ts';

const WAIT_MS = 10_000;
/** The server closes a connection that sends more than 60 messages a second, answers to pings included. */
const MAX_PER_SECOND = 50;

export type Answer = Result | { ok: false; error: 'lost' };
export type Box = readonly [left: number, top: number, cols: number, rows: number];

export interface NewToken {
  text: string; at: Square; kind?: TokenKind; art?: string; label?: string; size?: TokenSize;
  conditions?: Condition[]; shown?: boolean; count?: number;
  /** The maximum, for each of them. */
  hp?: number;
}

export interface DmClient {
  /** The server's address, without a slash at the end. */
  readonly url: string;
  /** The credential, for requests of your own. */
  readonly cookie: string;
  /** Everything received, in order. */
  readonly messages: readonly ServerMessage[];
  view(): DmView;
  /** The open map's grid. Throws if it has none. */
  play(): NonNullable<DmView['open']['play']>;
  /** Never rejects: a command that was never answered gives 'lost'. */
  send(cmd: Command): Promise<Answer>;
  /** Sends and expects `ok`. Waits first if the server would find it too fast. Resolves to the new id, if the command makes something. */
  must(cmd: Command): Promise<string>;
  waitFor(check: (view: DmView) => boolean, what: string): Promise<DmView>;
  close(): Promise<void>;

  /** Reveals or hides a box of squares on the open map, or all of it. */
  areas(action: 'reveal' | 'hide', box?: Box): Promise<void>;
  /** Adds tokens to the open map and shows them. Resolves to the first one's id. */
  addToken(token: NewToken): Promise<string>;
  tokenId(name: string): string;
  /** The entry of the fight with this private name. */
  entry(name: string): FightEntry;
  /** Goes on from the turn that the view shows. */
  nextTurn(back?: boolean): Promise<void>;
  /** Saves over whatever is there. Resolves to the new version. */
  saveNote(at: NotePlace, text: string): Promise<string | null>;
  handouts(): Promise<HandoutInfo[]>;
  /** Uploads a picture as a handout. Resolves to its id. */
  uploadHandout(picture: Uint8Array<ArrayBuffer>, name: string): Promise<string>;
  moveToken(tokenId: string, to: Square): Promise<void>;
  /** Uploads a picture as a new map and opens it here. It has no grid yet. */
  upload(picture: Uint8Array<ArrayBuffer>, name: string): Promise<string>;
  /** Adds a starter map and opens it here. Shows it at the table too, unless told otherwise. */
  starterMap(starterId: string, atTable?: boolean): Promise<string>;
}

/** `url` is the server's address, such as http://127.0.0.1:3000. */
export async function joinAsClient(url: string, code: string): Promise<DmClient> {
  const { origin } = new URL(url);
  const reply = await fetch(`${origin}/api/join`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ code, remember: true }),
  });
  assert.ok(reply.ok, `The join code was refused: ${reply.status}`);
  const cookie = reply.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws?role=dm&client=${id}`, { headers: { cookie, origin } });

  const messages: ServerMessage[] = [];
  const waiting = new Map<number, (answer: Answer) => void>();
  const watchers = new Set<() => void>();
  let latest: DmView | null = null;
  let nextId = 1;
  let sentAt: number[] = [];

  ws.on('message', (data) => {
    const message = JSON.parse(data.toString()) as ServerMessage;
    messages.push(message);
    if (message.t === 'view' && message.view.role === 'dm') {
      latest = message.view;
      for (const watch of [...watchers]) watch();
    } else if (message.t === 'result') {
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    }
  });
  ws.on('error', () => undefined); // 'close' follows
  ws.on('close', () => {
    for (const answer of waiting.values()) answer({ ok: false, error: 'lost' });
    waiting.clear();
  });

  const client: DmClient = {
    url: origin, cookie, messages,
    view() {
      assert.ok(latest, 'The DM client has no view yet');
      return latest;
    },
    play() {
      const { play } = client.view().open;
      assert.ok(play, 'The open map has no grid');
      return play;
    },
    send(cmd) {
      if (ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'lost' });
      sentAt = [...sentAt.slice(-MAX_PER_SECOND), performance.now()];
      const message = { t: 'cmd', id: nextId++, cmd };
      return new Promise((resolve) => {
        waiting.set(message.id, resolve);
        ws.send(JSON.stringify(message));
      });
    },
    async must(cmd) {
      const oldest = sentAt.at(-MAX_PER_SECOND);
      if (oldest !== undefined) await sleep(Math.max(0, oldest + 1000 - performance.now()));
      const answer = await client.send(cmd);
      assert.ok(answer.ok, `${cmd.name} was refused: ${answer.ok ? '' : answer.error}`);
      return answer.id ?? '';
    },
    waitFor(check, what) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          watchers.delete(look);
          reject(new Error(`The DM view never showed ${what}`));
        }, WAIT_MS);
        const look = (): void => {
          if (!latest || !check(latest)) return;
          clearTimeout(timer);
          watchers.delete(look);
          resolve(latest);
        };
        watchers.add(look);
        look();
      });
    },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    },

    async areas(action, box) {
      const { gridId, grid: { cols, rows } } = client.play();
      const [left, top, width, height] = box ?? [0, 0, cols, rows];
      const set = emptySet(cols, rows);
      for (let row = top; row < top + height; row += 1) {
        for (let col = left; col < left + width; col += 1) putSquare(set, cols, { col, row }, true);
      }
      await client.must({ name: 'areas.set', gridId, action, squares: encodeSet(set) });
    },
    async addToken({ text, at, kind = 'player', art = 'fighter', label = text, size = 'medium', conditions = [], shown = true, count = 1, hp }) {
      const mapId = client.view().open.id;
      const known = new Set(client.view().open.tokens.map((token) => token.id));
      const first = await client.must({
        name: 'token.add', mapId, kind, art, text, label, size, count, near: at, hp: hp ?? null, rules: null, player: null,
      });
      const added = client.view().open.tokens.filter((token) => !known.has(token.id));
      assert.equal(added.length, count);
      for (const { id: tokenId } of added) {
        for (const condition of conditions) await client.must({ name: 'token.condition', tokenId, condition, on: true });
        await client.must({ name: 'token.shown', tokenId, shown });
      }
      return first;
    },
    tokenId(name) {
      const token = client.view().open.tokens.find((t) => t.name === name);
      assert.ok(token, `There is no token called ${name}`);
      return token.id;
    },
    entry(name) {
      const entry = client.view().fight?.entries.find((e) => e.name === name);
      assert.ok(entry, `${name} is not in the fight`);
      return entry;
    },
    async nextTurn(back = false) {
      const { fight } = client.view();
      assert.ok(fight?.turnId, 'It is nobody\'s turn');
      await client.must({ name: back ? 'fight.previous' : 'fight.next', seen: { round: fight.round, entryId: fight.turnId } });
    },
    async saveNote({ kind, id: placeId }, text) {
      const path = `${origin}/api/notes/${kind}/${placeId}`;
      const { version: base } = await (await fetch(path, { headers: { cookie } })).json() as { version: string | null };
      const answer = await fetch(path, {
        method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text, base }),
      });
      assert.ok(answer.ok, `The note was refused: ${answer.status}`);
      return (await answer.json() as { version: string | null }).version;
    },
    async handouts() {
      const answer = await fetch(`${origin}/api/handouts`, { headers: { cookie } });
      assert.ok(answer.ok, `The handouts were refused: ${answer.status}`);
      return (await answer.json() as { handouts: HandoutInfo[] }).handouts;
    },
    async uploadHandout(picture, name) {
      const answer = await fetch(`${origin}/api/handouts?name=${encodeURIComponent(name)}`, {
        method: 'POST', headers: { origin, cookie, 'content-type': 'application/octet-stream' }, body: picture,
      });
      assert.ok(answer.ok, `The upload was refused: ${answer.status}`);
      return (await answer.json() as { handoutId: string }).handoutId;
    },
    async moveToken(tokenId, to) {
      await client.must({ name: 'token.move', mapId: client.view().open.id, tokenId, to, input: 'drag' });
    },
    async upload(picture, name) {
      const answer = await fetch(`${origin}/api/maps?name=${encodeURIComponent(name)}`, {
        method: 'POST', headers: { origin, cookie, 'content-type': 'application/octet-stream' }, body: picture,
      });
      assert.ok(answer.ok, `The upload was refused: ${answer.status}`);
      const { mapId } = await answer.json() as { mapId: string };
      await client.must({ name: 'map.open', mapId });
      return mapId;
    },
    async starterMap(starterId, atTable = true) {
      const mapId = await client.must({ name: 'map.starter', starterId });
      await client.must({ name: 'map.open', mapId });
      if (atTable) await client.must({ name: 'table.show', mapId });
      return mapId;
    },
  };
  await client.waitFor(() => true, 'anything');
  return client;
}
