/**
 * The leak test (docs/design/phase-2.md and phase-3.md, section 13, and phase-4.md to phase-6.md, section 12).
 * One script of commands runs on two real servers whose campaigns differ only in what is hidden: pixels, tokens,
 * names, other maps, titles in sound files, videos on the laptop, turns, hit points, notes, handouts, details of
 * characters, what lies around a portrait, and everything the DM does in private. Everything that a table, a phone that plays and a phone that waits receive is recorded, and
 * the two records of each must be equal byte for byte, in play, table fit and load test modes.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../../src/server/app.ts';
import { serverNow } from '../../src/server/sockets.ts';
import type {
  Command, CommandName, DmToken, FightGroup, Grid, HpAction, PlayerView, SoundGroup, SoundOut, SoundStatus, Square, TableView,
} from '../../src/shared/protocol.ts';
import { COMMAND_ROLES } from '../../src/shared/protocol.ts';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { Box, DmClient } from '../e2e/dm-client.ts';
import { allowTable, atEnd, Client, CODE, fakePages, PHONE_KEY, post, scan, SCREEN, tempDir } from './helpers.ts';
import { paint, squareOf } from './pictures-helpers.ts';
import type { Colour } from './pictures-helpers.ts';
import { sheetPdf } from './sheet-pdf.ts';
import { chunk, format, riff } from './sound-samples.ts';

const NOW = Date.UTC(2026, 4, 3, 19, 40, 12);
/** The server allows 5 table moves a second from one address. */
const MOVE_GAP_MS = 230;

/** Squares do not start on whole pixels, so an edge pixel must go to the right square. */
const CAVE: Grid = { x0: -10.25, y0: -7.5, cellW: 37.3, cellH: 41.6, cols: 18, rows: 13 };
/** Wider than the DM picture may be, so the grid is scaled back to the original. */
const ROAD_PX = { w: 5000, h: 625 };
const SHRUNK = ROAD_PX.w / 4096;
const ROAD: Grid = { x0: -5.3, y0: -1.1, cellW: 102.7, cellH: 102.9, cols: 40, rows: 5 };
const ROAD_IN_ORIGINAL: Grid = {
  x0: ROAD.x0 * SHRUNK, y0: ROAD.y0 * SHRUNK, cellW: ROAD.cellW * SHRUNK, cellH: ROAD.cellH * SHRUNK, cols: 40, rows: 5,
};

/** Every square that a step of the script ever reveals. All others are noise that differs. */
const CAVE_SHOWN: Box[] = [[1, 1, 6, 5], [9, 6, 5, 4]];
const ROAD_SHOWN: Box[] = [[3, 1, 9, 3]];
const inBoxes = (boxes: Box[], col: number, row: number): boolean =>
  boxes.some(([left, top, cols, rows]) => col >= left && col < left + cols && row >= top && row < top + rows);

function picture(w: number, h: number, grid: Grid, shown: Box[], seed: number, words: string): Promise<Buffer> {
  let state = seed;
  const noise = (): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state >>> 24;
  };
  return paint(w, h, (x, y): Colour => {
    const { col, row } = squareOf(grid, x, y);
    return inBoxes(shown, col, row) ? [(x * 5) % 256, (y * 3) % 256, ((x + y) * 7) % 256] : [noise(), noise(), noise()];
  }).withExif({ IFD0: { ImageDescription: words } }).png({ compressionLevel: 1 }).toBuffer();
}

/** A photo and the part of it that is the portrait, as the page sends it. */
interface Photo { file: Buffer; x: number; y: number; side: number }
interface Secrets {
  word: string; seed: number; busy: boolean;
  pictures: { cave: Buffer; road: Buffer; letter: Buffer; faces: [Photo, Photo] };
}

/** The same 100 px in both campaigns: the whole of a small photo, or a part of a larger one. */
async function face(seed: number, busy: boolean, tint: number, words: string): Promise<Photo> {
  const [w, h, left, top] = busy ? [300, 200, 60, 40] : [100, 100, 0, 0];
  const file = await paint(w, h, (x, y): Colour => {
    const [dx, dy] = [x - left, y - top];
    return dx >= 0 && dx < 100 && dy >= 0 && dy < 100 ? [dx * 2, dy * 2, tint] : [seed % 256, (x * seed) % 256, (y * seed) % 256];
  }).withExif({ IFD0: { ImageDescription: words } }).png().toBuffer();
  return { file, x: left / w, y: top / h, side: 100 / Math.min(w, h) };
}

async function secrets(word: string, seed: number, busy: boolean): Promise<Secrets> {
  // 18 x 13 squares, with a part square at each edge.
  const cave = await picture(650, 530, CAVE, CAVE_SHOWN, seed, word);
  const road = await picture(ROAD_PX.w, ROAD_PX.h, ROAD_IN_ORIGINAL, ROAD_SHOWN, seed + 1, word);
  // The same pixels in both.
  const letter = await paint(80, 60, (x, y): Colour => [(x * 3) % 256, (y * 4) % 256, 90])
    .withExif({ IFD0: { ImageDescription: word } }).jpeg().toBuffer();
  const faces: [Photo, Photo] = [await face(seed, busy, 40, word), await face(seed, busy, 200, word)];
  return { word, seed, busy, pictures: { cave, road, letter, faces } };
}

/** Before a server starts: it stops sharp from reading files in this process. */
const quiet = await secrets('Zyxomma', 7, false);
const busy = await secrets('Quagswag', 992, true);

interface Table {
  /** Everything received, with random ids replaced by their order of appearance. */
  record: string[];
  /** The same bytes as they came, for the search. */
  raw: string[];
  view(): TableView;
  /** Waits until the table has everything that was sent to it, then fetches what is new. */
  settle(step: string): Promise<void>;
  send(cmd: Command | { name: string }): Promise<void>;
  get(path: string, headers?: Record<string, string>, method?: string): Promise<string>;
  /** Asks and expects exactly this answer. It is not in the record: the paths differ. */
  sameAnswer(path: string, expected: string): Promise<void>;
  deadTiles: string[];
  /** The plays it was told of. The DM page knows them too. */
  playIds: Set<string>;
  /** Addresses of handouts. The DM page may learn them from the table's status. */
  handouts: Set<string>;
  /** Addresses of portraits. The DM page gets them for the list of phones. */
  portraits: Set<string>;
  /** They settle with the table. */
  phones: Phone[];
  close(): void;
}

/** The address of a portrait has a random part. */
const PORTRAIT = 'portrait/';
const randomIn = (art: string): string[] => (art.startsWith(PORTRAIT) ? [art.slice(PORTRAIT.length)] : []);

/** Gives random values the number of their first appearance. */
function createNames(): { name(value: string): void; normal(text: string): string } {
  const names = new Map<string, string>();
  return {
    name(value) {
      if (!names.has(value)) names.set(value, `<id ${names.size + 1}>`);
    },
    normal(text) {
      let result = text;
      for (const [value, word] of names) result = result.replaceAll(value, word);
      return result;
    },
  };
}

interface Phone {
  /** As those of a table. */
  record: string[]; raw: string[];
  client: Client;
  view(): PlayerView;
  settle(step: string): Promise<void>;
  /** Moves its own token, and returns the answer. `from`: default, where the phone sees it. */
  move(to: Square, o?: { from?: Square; key?: string }): Promise<string>;
}

/** While it sees no map, its moves have the key of the last one. `onSettle` gets the view at the end of each step. */
async function openPhoneRecord(port: number, cookie: string, onSettle?: (view: PlayerView, step: string) => void): Promise<Phone> {
  const record: string[] = [];
  const raw: string[] = [];
  const { name, normal } = createNames();
  const client = new Client(port, 'player', { cookie });
  client.ws.on('upgrade', (res) => record.push(`upgrade ${headersOf(res.rawHeaders)}`));
  let read = 0;
  let mapKey = '';

  function note(text: string): void {
    raw.push(text);
    const message = JSON.parse(text);
    assert.equal(JSON.stringify(message), text, 'parsing loses nothing');
    if ('now' in message) {
      assert.ok(Number.isSafeInteger(message.now));
      message.now = '<now>';
    }
    if (message.t === 'beat') return assert.deepEqual(message, { t: 'beat', now: '<now>' });
    if (message.t === 'view') {
      const view = message.view as PlayerView;
      if (view.stage === 'guest') {
        for (const { id, art } of view.characters) for (const value of [id, ...randomIn(art)]) name(value);
        if (view.news) Object.assign(view.news, { id: '<news>' });
        if (view.mayAskAt > 0) Object.assign(view, { mayAskAt: '<now>' });
      } else {
        const { map, tokens, me, cover, turn } = view;
        if (cover) assert.deepEqual([map, tokens, turn, me.tokenId], [null, [], null, null], 'nothing behind a cover');
        assert.ok(tokens.every((t, i) => i === 0 || (tokens[i - 1]?.id ?? '') < t.id), 'tokens come in order of public id');
        tokens.sort((a, b) => a.row - b.row || a.col - b.col || (a.label < b.label ? -1 : 1));
        mapKey = map?.key ?? mapKey;
        for (const id of [...(map ? [map.key, ...map.tiles] : []), ...tokens.flatMap((t) => [t.id, ...randomIn(t.art)])]) if (id) name(id);
      }
    }
    record.push(`message ${normal(JSON.stringify(message))}`);
  }
  function readAll(): void {
    for (const text of client.raw.slice(read)) note(text);
    read = client.raw.length;
  }
  const view = (): PlayerView => {
    const last = client.messages.findLast((m) => m.t === 'view');
    assert.ok(last?.t === 'view' && last.view.role === 'player');
    return last.view;
  };
  await client.ready();
  return {
    record, raw, client, view,
    async settle(step) {
      record.push(`step ${step}`);
      // The pong comes after all that was sent before it, and is no command, which are few.
      const pong = once(client.ws, 'pong');
      client.ws.ping();
      await pong;
      readAll();
      onSettle?.(view(), step);
    },
    async move(to, o = {}) {
      await sleep(MOVE_GAP_MS);
      const now = view();
      const at = now.stage === 'playing' ? now.tokens.find((x) => x.id === now.me.tokenId) : undefined;
      const from = o.from ?? { col: at?.col ?? 0, row: at?.row ?? 0 };
      const result = await client.send({ name: 'player.move', key: o.key ?? mapKey, from, to, input: 'tap' });
      readAll();
      return JSON.stringify(result);
    },
  };
}

const itemsOf = (sound: SoundOut): { playId: string; url: string }[] =>
  [...(sound.music ? [sound.music] : []), ...sound.ambience, ...sound.effects];
/** The video in both campaigns that players may see. */
const SHOWN_VIDEO = 'M7lc1UVf-VE';
/** Only in the busy campaign, on the laptop. */
const PRIVATE_VIDEO = 'qqBusyqq_-9';

async function openTable(port: number, clientId: string): Promise<Table> {
  const record: string[] = [];
  const raw: string[] = [];
  const { name, normal } = createNames();
  const asked: string[] = [];
  const playIds = new Set<string>();
  const handouts = new Set<string>();
  const portraits = new Set<string>();
  const client = new Client(port, 'table', { client: clientId });
  client.ws.on('upgrade', (res) => record.push(`upgrade ${headersOf(res.rawHeaders)}`));
  let read = 0;

  function note(text: string): void {
    raw.push(text);
    const message = JSON.parse(text);
    assert.equal(JSON.stringify(message), text, 'parsing loses nothing');
    if ('now' in message) {
      assert.ok(Number.isSafeInteger(message.now));
      message.now = '<now>'; // the server's clock
    }
    if (message.t === 'beat') {
      assert.deepEqual(message, { t: 'beat', now: '<now>' });
      return; // sent by the clock, in no fixed number
    }
    if (message.t === 'welcome') {
      assert.ok(message.screen >= 10 && message.screen <= 99);
      message.screen = '<screen>';
    }
    if (message.t === 'view') {
      const { map, tokens, sound, handout } = message.view as TableView;
      assert.ok(tokens.every((t, i) => i === 0 || (tokens[i - 1]?.id ?? '') < t.id), 'tokens come in order of public id');
      tokens.sort((a, b) => a.row - b.row || a.col - b.col || (a.label < b.label ? -1 : 1));
      for (const id of [map.key, ...map.tiles, ...tokens.flatMap((t) => [t.id, ...randomIn(t.art)])]) if (id) name(id);
      for (const { art } of tokens) for (const value of randomIn(art)) portraits.add(value);
      if (handout) {
        handouts.add(handout.id);
        name(handout.id);
        if (handout.kind === 'code') name(handout.code.modules); // the ports differ
      }
      for (const item of itemsOf(sound)) {
        playIds.add(item.playId);
        name(item.playId);
        name(item.url.slice('/sound/'.length));
        // Positions come from the same clock as `now`.
        const timed: { playId: string; atMs?: unknown; ageMs?: unknown } = item;
        for (const key of ['atMs', 'ageMs'] as const) {
          if (!(key in timed)) continue;
          assert.ok(Number.isSafeInteger(timed[key]));
          timed[key] = '<now>';
        }
      }
      if (sound.video) {
        playIds.add(sound.video.playId);
        name(sound.video.playId);
        assert.ok(Number.isSafeInteger(sound.video.atMs));
        Object.assign(sound.video, { atMs: '<now>' });
      }
      assert.deepEqual(sound.warm, []);
    }
    record.push(`message ${normal(JSON.stringify(message))}`);
  }

  async function fetchOne(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<string> {
    const req = request({
      host: '127.0.0.1', port, path, method, agent: false,
      headers: { host: 'localhost', ...headers }, // the port differs
    });
    req.end();
    const [res] = await once(req, 'response');
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    raw.push(headersOf(res.rawHeaders), body.toString('latin1'));
    return `${res.statusCode} ${headersOf(res.rawHeaders)} ${body.toString('base64')}`;
  }

  const table: Table = {
    record, raw, deadTiles: [], playIds, handouts, portraits, phones: [],
    close: () => client.ws.close(),
    view: () => client.table,
    async settle(step) {
      record.push(`step ${step}`);
      await sleep(80); // longer than the server groups changes for a table
      await table.send({ name: 'table.status', status: SCREEN }); // answered after the views before it
      const now = client.table.map.tiles.filter((id) => id !== null);
      for (const id of now) {
        if (asked.includes(id)) continue;
        asked.push(id);
        await table.get(`/tiles/${id}`);
      }
      for (const { url } of itemsOf(client.table.sound)) {
        if (asked.includes(url)) continue;
        asked.push(url);
        await table.get(url);
      }
      // Their own order is random.
      for (const { art } of client.table.tokens.toSorted((x, y) => x.row - y.row || x.col - y.col)) {
        if (randomIn(art).length === 0 || asked.includes(`/${art}`)) continue;
        asked.push(`/${art}`);
        await table.get(`/${art}`);
      }
      const { handout } = client.table;
      if (handout?.kind === 'picture' && !asked.includes(`/handout/${handout.id}`)) {
        asked.push(`/handout/${handout.id}`);
        await table.get(`/handout/${handout.id}`);
      }
      for (const id of asked.filter((path) => !path.startsWith('/'))) {
        if (now.includes(id) || table.deadTiles.includes(id)) continue;
        table.deadTiles.push(id);
        await table.get(`/tiles/${id}`);
      }
      for (const phone of table.phones) await phone.settle(step);
    },
    async send(cmd) {
      if (cmd.name === 'token.move') await sleep(MOVE_GAP_MS);
      await client.send(cmd);
      for (const text of client.raw.slice(read)) note(text);
      read = client.raw.length;
    },
    async get(path, headers, method = 'GET') {
      const answer = await fetchOne(path, headers, method);
      record.push(`${method} ${normal(path)} ${answer}`);
      return answer;
    },
    async sameAnswer(path, expected) {
      assert.equal(await fetchOne(path), expected, path);
    },
  };
  await client.ready();
  return table;
}

/** In the order in which they were sent. */
function headersOf(list: string[]): string {
  const lines: string[] = [];
  for (let i = 0; i < list.length; i += 2) {
    if (!['date', 'sec-websocket-accept'].includes((list[i] ?? '').toLowerCase())) lines.push(`${list[i]}: ${list[i + 1]}`);
  }
  return lines.join(' | ');
}

const move = (tokenId: string, col: number, row: number): Command =>
  ({ name: 'token.move', tokenId, to: { col, row }, input: 'tap' });
const publicId = (table: Table, label: string): string =>
  table.view().tokens.find((t) => t.label === label)?.id ?? assert.fail(`${label} is not at the table`);

async function uploadPortrait(dm: DmClient, { file, x, y, side }: Photo): Promise<string> {
  const reply = await fetch(`${dm.url}/api/portraits?x=${x}&y=${y}&side=${side}`, {
    method: 'POST', headers: { origin: dm.url, cookie: dm.cookie }, body: new Uint8Array(file),
  });
  assert.equal(reply.status, 200);
  const { portraitId } = await reply.json();
  return portraitId;
}

/** The details of every player on the open map, a sheet that is read, and portraits that nobody may see. */
async function charactersInPrivate(dm: DmClient, { word, seed, pictures }: Secrets, round: number): Promise<void> {
  const reply = await fetch(`${dm.url}/api/characters/read`, {
    method: 'POST', headers: { origin: dm.url, cookie: dm.cookie }, body: new Uint8Array(sheetPdf({ CharacterName: `${word} the Bard` })),
  });
  assert.equal((await reply.json()).draft.fullName, `${word} the Bard`);
  const unused = await uploadPortrait(dm, pictures.faces[round % 2] ?? pictures.faces[0]);
  for (const { id: tokenId, kind, name } of dm.view().open.tokens) {
    if (kind !== 'player') continue;
    await dm.must({
      name: 'character.save', tokenId, modifier: round, hp: null,
      details: {
        fullName: `${word} ${round}`, classLevel: `${word} ${round}`, ac: 10 + round, speed: `${word} ft.`, passive: 9 + round,
        abilities: { str: 1 + seed % 20, dex: null, con: round, int: null, wis: null, cha: 20 },
      },
    });
    if (name === word) await dm.must({ name: 'token.portrait', tokenId, portraitId: unused, art: 'rogue' });
  }
}

/** Looks things up, and gives stat blocks to a new monster and to two that are there, one of them shown to players. */
async function rulesInPrivate(dm: DmClient, { word }: Secrets, round: number): Promise<void> {
  const edition = round % 2 ? '2024' : '2014';
  const goblin = round % 2 ? 'm-goblin-warrior' : 'm-goblin';
  for (const path of ['', `/${goblin}`, '/c-prone']) {
    const reply = await fetch(`${dm.url}/api/rules/${edition}${path}`, { headers: { cookie: dm.cookie } });
    assert.equal(reply.status, 200, path);
    await reply.arrayBuffer();
  }
  const known = dm.view().open.tokens;
  const { id: mapId } = dm.view().open;
  await dm.must({
    name: 'token.add', mapId, kind: 'monster', art: 'goblin', text: `${word} sneak`, label: '', size: 'small', count: 2,
    near: { col: 3, row: 4 }, hp: 10, rules: { edition, id: goblin }, player: null,
  });
  const added = dm.view().open.tokens.filter(({ id }) => known.every((other) => other.id !== id));
  assert.deepEqual(added.map(({ rules }) => rules), [{ edition, id: goblin }, { edition, id: goblin }]);
  for (const { id: tokenId } of [...added, ...known.filter(({ name }) => [`${word} rat`, `${word} boss`].includes(name))]) {
    await dm.must({ name: 'token.rules', tokenId, rules: { edition: '2024', id: 'm-ogre' } });
  }
  for (const { id: tokenId } of added) await dm.must({ name: 'token.delete', tokenId });
}

/** Things a DM does in private. `round` makes each time different. */
async function inPrivate(dm: DmClient, { word, seed, busy: isBusy, pictures }: Secrets, round: number): Promise<void> {
  const mapId = dm.view().open.id;
  const boss = dm.tokenId(`${word} boss`);
  await dm.moveToken(boss, { col: 14 + (seed + round) % 3, row: 11 });
  if (!isBusy) return;
  // Shown, in a hidden area, and larger than what is revealed around it.
  const ogre = await dm.addToken({
    text: `${word} ogre ${round}`, label: `${word.slice(0, 8)} ${round}`, kind: 'monster', art: 'ogre',
    size: 'gargantuan', at: { col: 4, row: 3 }, shown: false,
  });
  await dm.moveToken(ogre, { col: 5, row: 3 });
  await dm.must({ name: 'token.shown', tokenId: ogre, shown: true });
  await dm.must({ name: 'token.condition', tokenId: ogre, condition: 'invisible', on: true });
  await dm.must({ name: 'token.condition', tokenId: ogre, condition: 'prone', on: true });
  await dm.moveToken(ogre, { col: 6, row: 3 });
  // Hidden, in the middle of what is revealed.
  const spy = await dm.addToken({
    text: `${word} spy ${round}`, kind: 'monster', label: word, at: { col: 2, row: 2 }, shown: false,
  });
  await dm.moveToken(spy, { col: 3, row: 2 });
  await dm.must({ name: 'token.edit', tokenId: spy, text: `${word} spy`, label: word, size: 'large' });
  if (round % 2 === 0) await dm.must({ name: 'token.delete', tokenId: spy });
  // One end hidden.
  await dm.must({ name: 'measure.show', mapId, from: { col: 2, row: 2 }, to: { col: 17, row: 12 } });
  await dm.must({ name: 'measure.clear' });
  // Another map.
  const [other] = dm.view().maps.filter((m) => m.id !== mapId && m.id !== dm.view().tableView.mapId && m.size);
  if (other) {
    await dm.must({ name: 'map.rename', mapId: other.id, text: `${word} lair ${round}` });
    await dm.must({ name: 'map.open', mapId: other.id });
    await dm.areas('reveal', [0, 0, 1 + round, 2]);
    await dm.must({ name: 'measure.show', mapId: other.id, from: { col: 0, row: 0 }, to: { col: 1, row: 0 } });
    await dm.must({ name: 'map.open', mapId });
  }
  await charactersInPrivate(dm, { word, seed, busy: isBusy, pictures }, round);
  await rulesInPrivate(dm, { word, seed, busy: isBusy, pictures }, round);
  await dm.must({ name: 'campaign.edition', edition: round % 2 ? '2014' : '2024' });
  await dm.must({ name: 'backup.make' });
}

/** A second of sound. The titles have the same length in both campaigns, and must not be told apart. */
async function addSound(
  url: string, dm: DmClient, word: string, name: string, group: SoundGroup, level: number,
): Promise<string> {
  const title = Buffer.from(`INFOINAM ${word} title`.padEnd(40));
  const file = riff(chunk('LIST', title), format(), chunk('data', Buffer.alloc(8000 * 20, level)), chunk('id3 ', title));
  const query = new URLSearchParams({ name: `${word} ${name}`, group, tags: `${word},${name}` });
  const reply = await fetch(`${url}/api/sounds?${query}`, {
    method: 'POST', headers: { origin: url, cookie: dm.cookie }, body: new Uint8Array(file),
  });
  assert.equal(reply.status, 200);
  const { soundId } = await reply.json();
  return soundId;
}

const play = (soundId: string): Command => ({ name: 'sound.play', soundId, at: serverNow() });

const addVideo = (dm: DmClient, videoId: string, text: string, onTable: boolean): Promise<string> =>
  dm.must({ name: 'sound.youtube', url: `https://youtu.be/${videoId}`, text, group: 'ambience', tags: [], onTable });

/** Changes to the library, and sound that only a DM device hears, a video among it. The quiet campaign has none. */
async function soundInPrivate(url: string, dm: DmClient, hidden: Secrets, round: number): Promise<void> {
  if (!hidden.busy) return;
  const { word, seed } = hidden;
  const says = (video: SoundStatus['video']): Promise<string> =>
    dm.must({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video } });
  await says(null);
  const clip = await addVideo(dm, PRIVATE_VIDEO, `${word} clip`, false);
  await dm.must(play(clip));
  const { playId = '' } = dm.view().sound.video ?? {};
  await says({ playId, state: 'playing', why: null, atMs: seed, ended: false });
  const bang = await addSound(url, dm, word, `bang ${round}`, 'effect', seed % 256);
  const song = await addSound(url, dm, word, `song ${round}`, 'music', (seed + round) % 256);
  await dm.must({ name: 'sound.quick', soundId: bang, on: true });
  await dm.must({ name: 'sound.edit', soundId: song, text: `${word} tune ${round}`, group: 'ambience', tags: [word] });
  await dm.must({ name: 'sound.own', soundId: song, volume: 40 });
  await dm.must({ name: 'sound.corner', corner: 'top-left' });
  await dm.must({ name: 'sound.edit', soundId: clip, text: `${word} film`, group: 'ambience', tags: [word] });
  await dm.must({ name: 'sound.own', soundId: clip, volume: 30 });
  await dm.must({ name: 'sound.volume', group: 'ambience', volume: 90 });
  await says({ playId, state: 'paused', why: null, atMs: 9000, ended: false });
  await dm.must({ name: 'sound.again' });
  await dm.must({ name: 'sound.laptop' });
  if (dm.view().sound.music === null) {
    await dm.must({ name: 'sound.output', to: 'here' });
    for (const id of [song, bang]) await dm.must(play(id));
    await dm.must({ name: 'sound.volume', group: 'ambience', volume: 70 });
    await dm.must({ name: 'sound.stopAll' });
    await dm.must({ name: 'sound.back' });
    await dm.must({ name: 'sound.stopAll' });
    await dm.must({ name: 'sound.output', to: 'table' });
  } else {
    await dm.must({ name: 'sound.stop', playId: dm.view().sound.video?.playId ?? '' });
  }
  // Ticked while it does not play, which the table must not notice either.
  for (const on of [true, false]) await dm.must({ name: 'sound.onTable', soundId: clip, on });
  if (round % 2 === 0) await dm.must({ name: 'sound.delete', soundId: bang });
}

// ---- The fight

const VISIBLE = ['Kira', 'Mira', 'Tom'];
const nameNow = (dm: DmClient): string => {
  const { fight } = dm.view();
  return fight?.entries.find((e) => e.id === fight.turnId)?.name ?? '';
};
/** Goes on until this one has the turn. The busy campaign passes hidden ones on the way. */
async function advance(dm: DmClient, name: string): Promise<void> {
  do await dm.nextTurn();
  while (nameNow(dm) !== name);
}
/** Only in the busy campaign: on to the last hidden one in a row, back to the first, and on again. */
async function hiddenTurns(dm: DmClient, { busy: isBusy, word }: Secrets): Promise<void> {
  if (!isBusy) return;
  const nextIsHidden = (): boolean => {
    const entries = (dm.view().fight?.entries ?? []).filter((e) => !e.out);
    const now = entries.findIndex((e) => e.name === nameNow(dm));
    const { name = '' } = entries[(now + 1) % entries.length] ?? {};
    return !VISIBLE.includes(name) && name !== `${word} rat`;
  };
  let count = 0;
  for (; nextIsHidden(); count += 1) await dm.nextTurn();
  for (let i = 1; i < count; i += 1) await dm.nextTurn(true);
  for (let i = 1; i < count; i += 1) await dm.nextTurn();
}

const fighter = (tokenId: string, score: number): FightGroup => ({ tokenIds: [tokenId], score, modifier: null });

/** The same visible fight in both. The busy one has a hidden monster first, and more between and after. */
async function makeFight(dm: DmClient, { word, busy: isBusy }: Secrets): Promise<void> {
  const one = (name: string, score: number): FightGroup => fighter(dm.tokenId(name), score);
  const groups = [one('Kira', 15), one(`${word} rat`, 10), one('Tom', 5)];
  if (isBusy) groups.push(one(`${word} boss`, 20), one(`${word} thief`, 12), one(word, 3));
  await dm.must({
    name: 'fight.make', mapId: dm.view().open.id, groups, lines: isBusy ? [{ text: `${word} lair`, score: 8 }] : [],
  });
}
const startFight = (dm: DmClient): Promise<string> =>
  dm.must({ name: 'fight.start', fightId: dm.view().fight?.id ?? '' });

/** Notes and handouts that players never see. */
async function papersInPrivate(dm: DmClient, { word, busy: isBusy, pictures }: Secrets): Promise<void> {
  if (!isBusy) return;
  await dm.saveNote({ kind: 'map', id: dm.view().open.id }, `${word} note`);
  await dm.saveNote({ kind: 'token', id: dm.tokenId('Tom') }, `${word} note on Tom`);
  await dm.saveNote({ kind: 'map', id: dm.view().open.id }, '');
  const letter = await dm.must({ name: 'handout.text', text: `${word} plan`, body: `${word} attacks` });
  const base = (await dm.handouts()).find((h) => h.id === letter)?.text?.version ?? '';
  await dm.must({ name: 'handout.edit', handoutId: letter, text: `${word} plot`, body: `${word} waits`, base });
  const map = await dm.uploadHandout(new Uint8Array(pictures.cave), `${word} map`);
  await dm.must({ name: 'handout.turn', handoutId: map, turn: 180 });
  await dm.must({ name: 'handout.delete', handoutId: letter });
}

/** What phase-4.md, section 12 lists, but for the restart. The open map is the one at the table. */
async function fightSteps(
  table: Table, { kira: phone, answers, guestCookie }: Players, dm: DmClient, hidden: Secrets, road: string, port: number,
): Promise<void> {
  const { word, busy: isBusy } = hidden;
  const cave = dm.view().open.id;
  const rat = dm.tokenId(`${word} rat`);
  const kira = dm.tokenId('Kira');
  const tom = dm.tokenId('Tom');
  const show = (tokenId: string, shown: boolean): Promise<string> => dm.must({ name: 'token.shown', tokenId, shown });
  const out = (name: string, isOut: boolean): Promise<string> =>
    dm.must({ name: 'fight.out', entryId: dm.entry(name).id, out: isOut });
  const mark = (): string | null => {
    const { turn, tokens } = table.view();
    if (!turn) return null;
    return 'name' in turn ? `name ${turn.name}` : tokens.find((x) => x.id === turn.tokenId)?.label ?? 'nobody';
  };

  // ---- Hidden turns
  await dm.moveToken(rat, { col: 4, row: 4 });
  // In the middle of what is revealed, but not shown.
  if (isBusy) await dm.addToken({ text: `${word} thief`, label: word, kind: 'monster', at: { col: 5, row: 2 }, shown: false });
  await table.settle('the rat is back');
  const before = table.record.length;
  await makeFight(dm, hidden);
  await table.settle('the order is made');
  assert.equal(table.record.length, before + 2, 'only the step and the answer to its own status');
  await startFight(dm);
  if (isBusy) {
    assert.equal(nameNow(dm), `${word} boss`);
    await advance(dm, 'Kira');
  }
  await table.settle('the first turn');
  assert.equal(mark(), 'Kira');
  await hiddenTurns(dm, hidden);
  await table.settle('hidden turns');
  await advance(dm, `${word} rat`);
  await hiddenTurns(dm, hidden);
  await table.settle('the turn of the rat');

  // ---- The marked one is hidden and comes back, in its own turn or in a hidden one
  await show(rat, false);
  await table.settle('the marked one is hidden');
  assert.equal(mark(), null);
  await show(rat, true);
  await table.settle('and shown again');
  assert.equal(mark(), 'Rat 1');
  await dm.must({ name: 'table.show', mapId: road });
  await table.settle('a map without the marked monster');
  await dm.must({ name: 'table.show', mapId: cave });
  await table.settle('and back');
  await advance(dm, 'Tom');
  await hiddenTurns(dm, hidden);
  await table.settle('the turn of Tom');
  await dm.must({ name: 'table.show', mapId: road });
  await table.settle('a map without the marked player');
  assert.equal(mark(), 'name Tom');
  await dm.must({ name: 'table.show', mapId: cave });
  await table.settle('and back again');

  // ---- A second table that connects, and connects again
  const connect = async (step: string): Promise<void> => {
    const late = await openTable(port, 'late');
    // Only one of them plays sound.
    assert.deepEqual({ ...late.view(), sound: null }, { ...table.view(), sound: null }, 'the same view and number');
    await late.settle(step);
    late.close();
    await dm.waitFor((view) => view.tableCount === 1, 'one table');
    table.record.push(...late.record);
    table.raw.push(...late.raw);
  };
  await connect('a second table');
  if (isBusy) await dm.nextTurn(true);
  await connect('it connects again');

  // ---- A known player in the dark, or off the map
  await advance(dm, 'Kira');
  await table.settle('the second round');
  const intoTheDark = async (col: number): Promise<void> => {
    if (!isBusy) return dm.moveToken(kira, { col, row: 11 });
    if (dm.view().open.tokens.every((x) => x.id !== kira)) {
      await dm.must({ name: 'token.place', mapId: cave, near: { col, row: 11 } });
    }
    await dm.must({ name: 'token.takeOff', mapId: cave, tokenId: kira });
  };
  await intoTheDark(7);
  await table.settle('Kira is out of sight');
  assert.equal(mark(), 'name Kira');
  // In the dark, or off the map: right or wrong, the phone hears the same.
  await dm.must({ name: 'campaign.moves', allowed: true });
  for (const from of [{ col: 7, row: 11 }, { col: 2, row: 3 }]) answers.push(await phone.move({ col: 3, row: 3 }, { from }));
  await dm.must({ name: 'campaign.moves', allowed: false });
  await intoTheDark(6);
  await hiddenTurns(dm, hidden);
  await table.settle('Kira moves about there');
  if (isBusy) await dm.must({ name: 'token.place', mapId: cave, near: { col: 6, row: 11 } });
  await dm.moveToken(kira, { col: 2, row: 3 });
  await table.settle('Kira is back');
  assert.equal(mark(), 'Kira');

  // ---- The marked one is taken out in a hidden turn, or the fight ends
  await advance(dm, `${word} rat`);
  await table.settle('the rat again');
  if (isBusy) {
    await dm.nextTurn(); // the lair
    await out(`${word} rat`, true);
    await dm.nextTurn(true); // the thief
  } else {
    await dm.must({ name: 'fight.end', fightId: dm.view().fight?.id ?? '' });
  }
  await table.settle('the mark goes');
  assert.equal(mark(), null);
  if (isBusy) {
    await dm.nextTurn(true);
    await out(`${word} rat`, false);
  } else {
    await makeFight(dm, hidden);
    await startFight(dm);
  }
  assert.equal(nameNow(dm), 'Kira');
  await table.settle('and the next one comes');

  // ---- A known player is set to hidden, and renamed in the dark
  await hiddenTurns(dm, hidden);
  await show(kira, false);
  await table.settle('a marked player is hidden');
  assert.equal(mark(), null);
  await show(kira, true);
  await table.settle('and shown');
  await dm.moveToken(kira, { col: 6, row: 11 });
  await table.settle('and in the dark');
  assert.equal(mark(), 'name Kira');
  const rename = (text: string): Promise<string> =>
    dm.must({ name: 'token.edit', tokenId: kira, text, label: '', size: 'medium' });
  await rename('Mira');
  if (isBusy) for (const shown of [false, true]) await show(kira, shown); // nobody knows Mira yet
  await table.settle('a new name in the dark');
  assert.equal(mark(), null);
  await dm.moveToken(kira, { col: 2, row: 3 });
  await table.settle('and in the light');
  assert.equal(mark(), 'Mira');
  // Set to hidden first. The turn words go at once, in both, and her own phone is told each new name.
  await dm.moveToken(kira, { col: 6, row: 11 });
  await table.settle('Mira in the dark');
  assert.equal(mark(), 'name Mira');
  await show(kira, false);
  await table.settle('hidden in the dark');
  assert.equal(mark(), null);
  await rename('Kira');
  if (isBusy) for (const shown of [true, false]) await show(kira, shown);
  await rename('Mira');
  await show(kira, true);
  await table.settle('two new names, hidden or not');
  assert.equal(mark(), null);
  await dm.moveToken(kira, { col: 2, row: 3 });
  await table.settle('in the light again');
  assert.equal(mark(), 'Mira');

  // ---- Deleted in a hidden turn, or hidden in its own
  await advance(dm, `${word} rat`);
  await table.settle('the rat for the last time');
  if (isBusy) {
    await dm.nextTurn();
    await dm.must({ name: 'token.delete', tokenId: rat });
  } else await show(rat, false);
  await table.settle('the rat is gone');
  await advance(dm, 'Tom');
  await table.settle('Tom again');

  // ---- Hidden ones leave, with the turn and without
  if (isBusy) {
    for (const isOut of [true, false]) await out(`${word} thief`, isOut);
    await dm.nextTurn();
    assert.equal(nameNow(dm), word, 'a player whom nobody ever saw');
    await out(word, true);
    assert.equal(nameNow(dm), `${word} boss`);
    await out(word, false);
    await dm.nextTurn(true);
    await dm.must({ name: 'token.delete', tokenId: dm.tokenId(word) });
    assert.equal(nameNow(dm), `${word} boss`);
    await dm.must({ name: 'token.delete', tokenId: dm.tokenId(`${word} thief`) });
  }
  // Until now the busy campaign had one more player.
  const guest = await openPhoneRecord(port, guestCookie);
  table.phones.push(guest);
  await table.settle('hidden ones left');
  assert.equal(mark(), 'Tom');

  // ---- Hit points
  const hp = (tokenId: string, what: HpAction, amount: number): Promise<string> =>
    dm.must({ name: 'hp.change', what, amount, targets: [{ id: tokenId, half: false }] });
  if (isBusy) {
    await hp(tom, 'max', 80);
    await hp(tom, 'damage', 47); // over the half, while nobody is told
    const boss = dm.tokenId(`${word} boss`);
    await hp(boss, 'max', 50);
    await hp(boss, 'damage', 40);
    await dm.must({ name: 'hp.undo', changeId: await hp(kira, 'max', 40) });
  }
  await table.settle('hit points without words');
  if (!isBusy) {
    await hp(tom, 'max', 9);
    await hp(tom, 'damage', 6);
  }
  await dm.must({ name: 'campaign.bloodied', shown: true });
  await table.settle('Bloodied');
  assert.deepEqual(table.view().tokens.map((x) => `${x.label} ${x.bloodied}`).sort(), ['Mira false', 'Tom true']);
  if (isBusy) {
    await hp(tom, 'damage', 20);
    await hp(tom, 'temp', 10);
    await hp(tom, 'heal', 15);
    await hp(kira, 'max', 40);
    await hp(kira, 'damage', 19);
    await hp(dm.tokenId(`${word} boss`), 'heal', 40);
  }
  await table.settle('changes that do not cross the half');
  await hp(tom, 'heal', 60);
  await table.settle('no more Bloodied');

  // ---- Papers
  await papersInPrivate(dm, hidden);
  await table.settle('private papers');
  const picture = await dm.uploadHandout(new Uint8Array(hidden.pictures.letter), `${word} letter`);
  await dm.must({ name: 'handout.show', handoutId: picture });
  await table.settle('a picture is up');
  const { handout } = table.view();
  assert.equal(handout?.kind, 'picture');
  for (const key of [undefined, 'A'.repeat(22)]) answers.push(await phone.move({ col: 3, row: 3 }, { key, from: { col: 2, row: 3 } }));
  await table.send({ name: 'table.status', status: { ...SCREEN, handout: { id: handout?.id ?? '', state: 'shown' } } });
  await papersInPrivate(dm, hidden);
  if (isBusy) await dm.must({ name: 'handout.edit', handoutId: picture, text: `${word} old letter`, body: null, base: null });
  await hiddenTurns(dm, hidden);
  await table.settle('private papers behind it');
  await dm.must({ name: 'handout.turn', handoutId: picture, turn: 90 });
  await table.settle('it is turned');
  const text = await dm.must({ name: 'handout.text', text: `${word} poem`, body: 'Roses are red' });
  await dm.must({ name: 'handout.show', handoutId: text });
  await table.settle('a text is up');
  await dm.must(isBusy ? { name: 'handout.delete', handoutId: text } : { name: 'handout.hide', handoutId: text });
  await table.settle('nothing is up');
  await dm.must({ name: 'handout.code' });
  await table.settle('the code is up');
  assert.equal(table.view().handout?.kind, 'code');
  const under = phone.view();
  assert.ok(under.stage === 'playing' && under.cover === null, 'the code covers no phone');
  await papersInPrivate(dm, hidden);
  await hiddenTurns(dm, hidden);
  await dm.must({ name: 'handout.hide', handoutId: 'code' });
  await table.settle('the code is gone');
}

/** The phones of a run. */
interface Players {
  /** Plays Kira, who is later called Mira. */
  kira: Phone;
  /** To moves that must all be answered alike. */
  answers: string[];
  guestCookie: string;
  /** What a phone without the key gets. */
  strangers: string[];
}

/** Kira's phone is approved before it is recorded: until then its list has the additional player of the busy campaign. */
async function openPlayers(port: number, dm: DmClient): Promise<Players> {
  const strangers: string[] = [];
  for (const key of [null, 'WRNGKEY2']) {
    const reply = await post(port, '/api/play', { key });
    const { date: _, ...headers } = reply.headers;
    strangers.push(JSON.stringify([reply.status, { ...headers, 'content-security-policy': '' }, reply.body]));
    const client = new Client(port, 'player');
    strangers.push(`${await client.closed()} ${client.raw.length}`);
  }
  const cookie = await scan(port);
  const first = new Client(port, 'player', { cookie });
  await first.ready();
  const { characters } = first.guest;
  const characterId = characters.find((c) => c.name === 'Kira')?.id ?? '';
  assert.ok((await first.send({ name: 'player.ask', characterId })).ok);
  const { phones } = await dm.waitFor((view) => view.phones.waiting.length === 1, 'the request');
  await dm.must({ name: 'phone.approve', requestId: phones.waiting[0]?.id ?? '', replaces: null });
  first.ws.close();
  await first.closed();
  return { kira: await openPhoneRecord(port, cookie), answers: [], guestCookie: await scan(port), strangers };
}

interface Watched { step: string; names: string[]; offered: string[] }

/** `watched`: gets what a guest sees at each step, from the start. */
async function run(
  t: TestContext, hidden: Secrets, setTime: (ms: number) => void, watched?: Watched[],
): Promise<Table & { players: Players }> {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  await allowTable(join(root, 'data'));
  const app = await createApp({
    port: 0, host: '127.0.0.1', joinCode: CODE, phoneKey: PHONE_KEY, dataDir: join(root, 'data'), webDir, log: () => undefined,
    checkVideo: async () => 'ok',
  });
  atEnd(t, () => app.close());
  const url = `http://127.0.0.1:${app.port}`;
  const { word } = hidden;
  const dm = await joinAsClient(url, CODE);
  atEnd(t, () => dm.close());
  if (hidden.busy) await dm.starterMap('temple', false);
  if (hidden.busy) {
    const phone = await joinAsClient(url, CODE);
    atEnd(t, () => phone.close());
  }

  // In the light on the map at the table, but no table is there to see it. So nobody knows this player,
  // who stays in the busy campaign.
  {
    const mapId = dm.view().tableView.mapId;
    await dm.must({ name: 'map.open', mapId });
    const tokenId = await dm.addToken({ text: word, at: { col: 3, row: 3 } });
    await dm.must(hidden.busy ? { name: 'token.takeOff', mapId, tokenId } : { name: 'token.delete', tokenId });
  }

  // ---- What both campaigns have
  const cave = await dm.upload(new Uint8Array(hidden.pictures.cave), `${word} cave`);
  await dm.must({ name: 'map.grid', mapId: cave, grid: CAVE, drawLines: true });
  await dm.addToken({ text: 'Kira', at: { col: 2, row: 3 } });
  await dm.addToken({ text: 'Tom', at: { col: 12, row: 8 }, art: 'wizard' });
  await dm.addToken({ text: `${word} boss`, label: 'Boss', kind: 'monster', art: 'orc', at: { col: 15, row: 11 } });
  const rat = await dm.addToken({
    text: `${word} rat`, label: 'Rat 1', kind: 'monster', art: 'rat', at: { col: 4, row: 4 },
  });
  await dm.must({ name: 'token.condition', tokenId: rat, condition: 'prone', on: true });
  const road = await dm.upload(new Uint8Array(hidden.pictures.road), `${word} road`);
  await dm.must({ name: 'map.grid', mapId: road, grid: ROAD, drawLines: false });
  await dm.must({ name: 'map.open', mapId: cave });
  if (hidden.busy) await dm.must({ name: 'token.place', mapId: cave, near: { col: 16, row: 1 } });

  const players = await openPlayers(app.port, dm);
  const { kira } = players;
  const watcher = watched && await openPhoneRecord(app.port, await scan(app.port), (view, step) => {
    assert.ok(view.stage === 'guest');
    watched.push({ step, names: view.characters.map((c) => c.name), offered: dm.view().phones.offered });
  });
  const table = await openTable(app.port, 'projector');
  table.phones.push(kira, ...(watcher ? [watcher] : []));
  await table.send({ name: 'sound.status', status: { ready: true, hasRoom: true, items: [], video: null } });
  await table.settle('the sample map');
  for (const path of ['/table', '/web/table.js', '/web/table.css', '/api/session', ...STARTER_TOKENS.map((a) => `/art/${a.id}.svg`)]) {
    await table.get(path);
  }

  // ---- Sound
  const guest = await openTable(app.port, 'guest'); // a second table, which hears nothing
  await soundInPrivate(url, dm, hidden, 1);
  await table.settle('private sound');
  const battle = await addSound(url, dm, word, 'battle', 'music', 7);
  const thunder = await addSound(url, dm, word, 'thunder', 'effect', 8);
  await guest.settle('before any sound');
  const guestHeard = guest.record.length;
  await dm.must(play(battle));
  await table.settle('music');
  await soundInPrivate(url, dm, hidden, 2);
  await table.settle('private sound beside the music');
  await dm.must(play(thunder));
  await dm.must({ name: 'sound.volume', group: 'music', volume: 80 });
  await table.settle('an effect, and louder');
  await table.send({
    name: 'sound.status',
    status: { ready: true, hasRoom: true, items: [{ playId: table.view().sound.music?.playId ?? '', state: 'playing', why: null }], video: null },
  });
  await dm.must({ name: 'sound.stopAll' });
  await soundInPrivate(url, dm, hidden, 3);
  await table.settle('silence');
  // What players may see is the same in both.
  await dm.must({ name: 'sound.corner', corner: 'bottom-right' });
  await dm.must({ name: 'sound.volume', group: 'ambience', volume: 40 });
  const shown = await addVideo(dm, SHOWN_VIDEO, `${word} film for all`, true);
  await dm.must(play(shown));
  await table.settle('a video that players may see');
  await dm.must({ name: 'sound.onTable', soundId: shown, on: false });
  await table.settle('it moved to the laptop');
  await dm.must({ name: 'sound.stopAll' });
  await guest.settle('after all sound');
  // Only the step and the answer to its own status.
  assert.deepEqual(guest.record.slice(guestHeard).map((entry) => entry.slice(0, 20)), ['step after all sound', 'message {"t":"result'],
    'another table hears nothing of the sound');
  guest.close();
  await dm.waitFor((view) => view.tableCount === 1, 'one table');

  // ---- Play
  await dm.must({ name: 'table.show', mapId: cave });
  await table.settle('a black map');
  await inPrivate(dm, hidden, 1);
  await table.settle('private changes on a black map');
  await dm.areas('reveal', [1, 1, 6, 5]);
  await table.settle('a room');
  await inPrivate(dm, hidden, 2);
  await table.settle('private changes beside a room');
  await dm.areas('reveal', [9, 6, 5, 4]);
  await dm.must({ name: 'measure.show', mapId: cave, from: { col: 2, row: 2 }, to: { col: 6, row: 5 } });
  await table.settle('a second room, measured');
  // Portraits of players that everybody sees. Then another for one of them.
  const portraitIds: string[] = [];
  const setPortrait = async (name: string, photo: Photo): Promise<void> => {
    const portraitId = await uploadPortrait(dm, photo);
    portraitIds.push(portraitId);
    await dm.must({ name: 'token.portrait', tokenId: dm.tokenId(name), portraitId, art: 'bard' });
  };
  const [oneFace, otherFace] = hidden.pictures.faces;
  await setPortrait('Kira', oneFace);
  await setPortrait('Tom', otherFace);
  await table.settle('two portraits');
  const deadPortrait = table.view().tokens.find((x) => x.label === 'Kira')?.art ?? '';
  await setPortrait('Kira', otherFace);
  await table.settle('another portrait');
  await table.get(`/${deadPortrait}`);
  await dm.areas('hide', [3, 1, 2, 5]);
  await table.settle('a part hidden again');

  // Refusals: a hidden token by its private id, one that never was, a monster, the edge, a hidden square.
  const hiddenOne = dm.view().open.tokens.find((x: DmToken) => x.name === `${word} boss`)?.id ?? '';
  const refused = [
    move(hiddenOne, 2, 2), move('A'.repeat(22), 2, 2), move(dm.tokenId('Kira'), 2, 2),
    move(publicId(table, 'Tom'), 17, 12), move(publicId(table, 'Tom'), 18, 8), move(publicId(table, 'Tom'), -1, 0),
    { ...move(publicId(table, 'Tom'), 11, 8), mapId: cave },
  ];
  for (const cmd of refused) await table.send(cmd);
  const answers = table.record.slice(-refused.length).map((text) => text.replace(/"id":\d+/, '"id":0'));
  assert.equal(new Set(answers).size, 1, answers.join('\n'));
  assert.match(answers[0] ?? '', /cannot-move/);
  await dm.areas('reveal', [3, 1, 2, 5]);
  await dm.must({ name: 'measure.clear' }); // a private one would replace it, which players may see
  await table.settle('revealed again');
  for (const to of [{ col: 17, row: 12 }, { col: 18, row: 3 }, { col: -1, row: 3 }, { col: 7, row: 3 }]) players.answers.push(await kira.move(to));
  assert.equal(await kira.move({ col: 3, row: 4 }), '{"ok":true}');
  await table.settle('a phone moved its token');
  await table.send(move(publicId(table, 'Rat 1'), 5, 5));
  await table.send(move(publicId(table, 'Kira'), 6, 5));
  await inPrivate(dm, hidden, 3);
  await table.settle('a player moved');
  for (const command of Object.keys(COMMAND_ROLES) as CommandName[]) {
    if (COMMAND_ROLES[command].includes('table')) continue;
    // Only those that need no more than a name, or ids. All others are closed as malformed.
    if (['map.open', 'table.show', 'map.delete', 'token.delete'].includes(command)) {
      await table.send({ name: command, mapId: cave, tokenId: hiddenOne } as { name: string });
    }
  }
  await dm.moveToken(dm.tokenId(`${word} rat`), { col: 7, row: 7 }); // into the dark
  await dm.must({ name: 'table.scale', mapId: cave, scale: 0.5 });
  await dm.must({ name: 'campaign.moves', allowed: false });
  await table.settle('a monster gone, another scale, moves off');
  await dm.must({ name: 'table.lock', locked: true });
  await inPrivate(dm, hidden, 4);
  await table.settle('locked');
  await dm.must({ name: 'table.lock', locked: false });

  // ---- Words for a TV, and back: the tables are told, phones are not
  const heard = (): number => kira.raw.filter((text) => !text.startsWith('{"t":"beat"')).length;
  const heardBefore = heard();
  for (const bothSides of [false, true]) {
    await dm.must({ name: 'table.text', bothSides });
    await inPrivate(dm, hidden, bothSides ? 8 : 9);
    await table.settle(`words on both sides: ${bothSides}`);
    assert.equal(table.view().textBothSides, bothSides);
  }
  assert.equal(heard(), heardBefore);
  assert.doesNotMatch(kira.raw.join(), /textBothSides/);

  await fightSteps(table, players, dm, hidden, road, app.port);

  // ---- Table fit
  await dm.must({ name: 'fit.open' });
  await dm.must({ name: 'fit.size', widthIn: 44, heightIn: 24 });
  await table.settle('fit');
  setTime(NOW + 60_000);
  await inPrivate(dm, hidden, 5);
  await soundInPrivate(url, dm, hidden, 4);
  await hiddenTurns(dm, hidden);
  await papersInPrivate(dm, hidden);
  await advance(dm, 'Mira');
  await hiddenTurns(dm, hidden);
  await table.send({ name: 'fit.nudge', corner: 1, dx: -3, dy: 4 });
  await dm.areas('hide', [9, 6, 2, 4]);
  await table.settle('a hide during fit');
  await dm.must({ name: 'fit.step', step: 3 });
  await dm.must({ name: 'fit.save' });
  await table.settle('fit saved');

  // ---- Load test
  await dm.must({ name: 'test.start', url: null });
  await table.settle('load test');
  setTime(NOW + 65_000);
  await inPrivate(dm, hidden, 6);
  await table.send({ name: 'test.running' });
  for (let second = 0; second < 4; second += 1) {
    setTime(NOW + 66_000 + second * 1000);
    await table.send({ name: 'test.sample', sample: { second, frames: 60, videoStalls: 0, soundOk: true } });
    if (second === 1) await inPrivate(dm, hidden, 7);
    if (second === 2) {
      await advance(dm, 'Tom');
      await hiddenTurns(dm, hidden);
    }
  }
  await dm.areas('hide', [1, 1, 2, 2]);
  await table.settle('a hide during the load test');
  await dm.must({ name: 'test.stop' });
  await table.settle('load test stopped');

  // ---- Another map
  await dm.must({ name: 'map.open', mapId: road });
  await dm.areas('reveal', [3, 1, 9, 3]);
  await dm.must({ name: 'token.place', mapId: road, near: { col: 6, row: 2 } });
  await dm.must({ name: 'table.show', mapId: road });
  await table.settle('a large picture');
  await dm.areas('hide', [3, 1, 4, 3]);
  await table.settle('a part of it hidden');
  await advance(dm, 'Mira');
  await hiddenTurns(dm, hidden);
  await table.settle('a turn on another map');
  await dm.must({ name: 'fight.end', fightId: dm.view().fight?.id ?? '' });
  await table.settle('the end of the fight');
  assert.equal(table.view().turn, null);

  // ---- The phone is removed
  const [plays] = dm.view().phones.playing;
  assert.ok(plays);
  await dm.must({ name: 'phone.remove', phoneId: plays.id });
  const removedAt = kira.raw.length;
  await table.settle('the phone is removed');
  await dm.areas('reveal', [3, 1, 4, 3]);
  await dm.moveToken(dm.tokenId('Mira'), { col: 8, row: 2 });
  await table.settle('and hears no more of the map');
  const after = kira.raw.slice(removedAt).filter((text) => !text.startsWith('{"t":"beat"'));
  assert.equal(after.length, 1);
  assert.doesNotMatch(after[0] ?? '', /"map"|"tiles"|"tokens"|"turn"/);
  for (const id of table.view().map.tiles) assert.ok(id === null || !after.join().includes(id));

  // ---- Addresses: dead, never known, and the DM's
  const [dead = ''] = table.deadTiles;
  const gone = await table.get(`/tiles/${dead}`);
  assert.match(gone, /^404 /);
  const { maps } = dm.view();
  const { sounds } = await (await fetch(`${url}/api/sounds`, { headers: { cookie: dm.cookie } })).json();
  const soundIds: string[] = sounds.map((x: { id: string }) => x.id);
  const handoutIds = (await dm.handouts()).map((h) => h.id);
  const paths = [
    ...[...table.handouts, ...handoutIds, ...dm.view().open.tokens.map((x) => x.id), 'A'.repeat(22)].map((id) => `/handout/${id}`),
    ...portraitIds.flatMap((id) => [`/portrait/${id}`, `/pictures/${id}/picture.jpg`, `/pictures/${id}/thumb.jpg`]),
    `/${deadPortrait}`, '/portrait/', '/api/rules/2024', '/api/campaign-file/info',
    '/handout/', '/handout/x', '/api/handouts', ...maps.map((m) => `/api/notes/map/${m.id}`), `/api/notes/token/${dm.tokenId('Tom')}`,
    ...soundIds.flatMap((id) => [`/sound/${id}`, `/api/sounds/${id}/file`]), `/sound/${'A'.repeat(22)}`, '/sound/', '/api/sounds',
    ...table.deadTiles.map((id) => `/tiles/${id}`),
    ...maps.flatMap((m) => [m.pictureUrl, m.thumbUrl, m.pictureUrl.replace('picture.jpg', 'original')]),
    ...maps.flatMap((m) => [`/tiles/${m.id}`, `/pictures/${m.id}/picture.jpg`]),
    ...dm.view().open.tokens.map((x) => `/tiles/${x.id}`),
    `/tiles/${'A'.repeat(22)}`, `/pictures/${'A'.repeat(22)}/picture.jpg`, '/tiles/', '/tiles/x', '/pictures/',
    `/tiles/${dead}/`, `/art/${word}.svg`, '/maps/sample.png', '/data/campaign.db', '/web/../data/state.json',
  ];
  for (const path of paths) await table.sameAnswer(path, gone);
  await table.get('/table', { 'if-none-match': '"x"' });
  await table.get(`/tiles/${table.view().map.tiles.find((id) => id !== null)}`, {}, 'HEAD');
  await sleep(300); // anything that comes late
  await table.settle('the end');
  // Ids that the DM page got: of tokens, maps, pictures, grids and changes. None is the table's business.
  // The code is for everyone, and a part of it between two slashes can look like an id.
  const { modules } = dm.view().phones.code?.qr ?? assert.fail('there is no code');
  const known = new Set(JSON.stringify(dm.messages).replaceAll(modules, '').match(/(?<=["/])[A-Za-z0-9_-]{22}(?=["/])/g));
  assert.ok(known.size > 20);
  for (const id of [...soundIds, ...handoutIds, ...portraitIds]) known.add(id);
  for (const id of table.handouts) known.delete(id);
  for (const id of [...table.playIds, ...table.portraits]) known.delete(id);
  assert.ok(portraitIds.every((id) => known.has(id)));
  const received = table.raw.join('\n');
  for (const id of known) assert.ok(!received.includes(id), `the private id ${id} reached the table`);
  assert.ok(known.has(plays.id), 'ids of phones are among them');
  const atPhones = table.phones.flatMap((phone) => phone.raw).join('\n');
  for (const id of known) assert.ok(!atPhones.includes(id), `the private id ${id} reached a phone`);
  assert.doesNotMatch(received, /"(phones|tables|characters|asked|me)":/);
  table.record.push(...guest.record);
  table.raw.push(...guest.raw);
  return Object.assign(table, { players });
}

function firstDifference(a: string[], b: string[]): string {
  const at = a.findIndex((entry, i) => entry !== b[i]);
  if (at < 0 && a.length === b.length) return '';
  const i = at < 0 ? a.length : at;
  const [x = '(nothing)', y = '(nothing)'] = [a[i], b[i]];
  let from = 0;
  while (from < x.length && x[from] === y[from]) from += 1;
  const step = a.slice(0, i + 1).findLast((entry) => entry.startsWith('step ')) ?? 'the start';
  const part = (text: string): string => `${text.slice(0, 60)} ... ${text.slice(Math.max(0, from - 60), from + 100)}`;
  return `entry ${i} of ${a.length} and ${b.length}, after "${step}":\n  ${part(x)}\n  ${part(y)}`;
}

test('a table client receives the same bytes whatever is hidden, in play, fit and load test', { timeout: 120_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  // One after the other, since they share the clock.
  const records: Awaited<ReturnType<typeof run>>[] = [];
  for (const hidden of [quiet, busy]) {
    t.mock.timers.setTime(NOW);
    records.push(await run(t, hidden, (ms) => t.mock.timers.setTime(ms)));
  }
  const [a, b] = records;
  assert.ok(a && b);

  // The record is worth comparing.
  const count = (start: string): number => a.record.filter((entry) => entry.startsWith(start)).length;
  assert.ok(count('message {"t":"view"') >= 18, `${count('message {"t":"view"')} views`);
  assert.ok(count('GET /tiles/') >= 30, `${count('GET /tiles/')} tiles`);
  assert.equal(count('GET /sound/'), 2, 'the sounds that played at the table');
  assert.ok(count('step it moved') === 1 && a.record.some((entry) => entry.includes(SHOWN_VIDEO)), 'the video at the table');
  assert.equal(count('GET /handout/'), 1, 'the picture that was up');
  const portraits = a.record.filter((entry) => entry.startsWith('GET /portrait/')).map((entry) => / (200|404) /.exec(entry)?.[1]);
  assert.deepEqual(portraits.slice(0, 4), ['200', '200', '200', '404'], 'three portraits, and the first one is dead');
  for (const part of ['"turn":{"name":"Kira"}', '"turn":{"tokenId"', '"turn":null', '"bloodied":true', 'Roses are red']) {
    assert.ok(a.record.some((entry) => entry.includes(part)), part);
  }
  for (const mode of ['"kind":"play"', '"kind":"fit"', '"kind":"test"']) assert.ok(a.record.some((entry) => entry.includes(mode)), mode);

  assert.equal(firstDifference(a.record, b.record), '');

  // The phones: one that plays from the start, and one that waits from the middle.
  assert.deepEqual([a.phones.length, b.phones.length], [2, 2]);
  a.phones.forEach((phone, i) => assert.equal(firstDifference(phone.record, b.phones[i]?.record ?? []), '', `phone ${i}`));
  const [playing, waiting] = a.phones;
  assert.ok(playing && waiting);
  for (const part of ['"cover":"handout"', '"cover":"setup"', '"turn":{"name":"Kira","mine":true}', '"turn":{"tokenId"', '"kind":"removed"', '"tokenId":null', '"name":"Mira"']) {
    assert.ok(playing.record.some((entry) => entry.includes(part)), part);
  }
  const lists = waiting.record.filter((entry) => entry.startsWith('message {"t":"view"'));
  assert.equal(lists.length, 2, 'the first list, and Mira is free again: nothing from any private step');
  for (const { players } of records) {
    assert.deepEqual(new Set(players.answers), new Set(['{"ok":false,"error":"cannot-move"}']));
    assert.equal(players.answers.length, 8);
  }
  assert.deepEqual(a.players.strangers, b.players.strangers);
  assert.deepEqual([a.players.strangers[1], a.players.strangers[3]], ['4401 0', '4401 0']);
  assert.equal(a.players.strangers[0], a.players.strangers[2], 'no key and a wrong key are told alike');

  for (const { raw: atTable, phones } of records) {
    for (const text of [...atTable, ...phones.flatMap((phone) => phone.raw)]) {
      assert.ok(!text.includes('Boss'), `the hidden boss in ${text.slice(0, 200)}`);
      for (const word of ['Zyxomma', 'Quagswag', PRIVATE_VIDEO, 'lair', 'Sample map', 'Ruined', '"rules', '"edition', 'm-goblin', 'm-ogre', 'c-prone']) {
        assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `${word} in ${text.slice(0, 200)}`);
      }
    }
  }
});

test('a guest that is there from the start sees the players that are not hidden, and nothing else', { timeout: 120_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const watched: Watched[] = [];
  const { phones: [, guest] } = await run(t, busy, (ms) => t.mock.timers.setTime(ms), watched);
  assert.ok(guest && watched.length > 50);
  const namesAt = (step: string): string[] => watched.find((x) => x.step === step)?.names ?? assert.fail(step);
  assert.deepEqual(namesAt('the sample map'), [busy.word, 'Kira', 'Tom'], 'nobody has seen anybody yet');
  assert.deepEqual(namesAt('a room'), ['Kira'], 'from the first one that players see');
  assert.deepEqual(namesAt('a second room, measured'), ['Kira', 'Tom']);
  assert.deepEqual(namesAt('a marked player is hidden'), ['Tom']);
  assert.deepEqual(namesAt('and in the light'), ['Mira', 'Tom']);
  const from = watched.findIndex((x) => x.step === 'a room');
  for (const { step, names, offered } of watched.slice(from)) {
    assert.deepEqual(names, offered, step);
    assert.ok(names.every((name) => ['Kira', 'Mira', 'Tom'].includes(name)), step);
  }
  for (const text of guest.raw) {
    const message = JSON.parse(text);
    if (['beat', 'welcome'].includes(message.t)) continue;
    assert.equal(message.t, 'view');
    assert.deepEqual(Object.keys(message.view).sort(), ['asked', 'characters', 'mayAskAt', 'news', 'rev', 'role', 'stage']);
    for (const row of message.view.characters) assert.deepEqual(Object.keys(row).sort(), ['art', 'id', 'name', 'taken']);
    assert.deepEqual([message.view.asked, message.view.news, message.view.mayAskAt], [null, null, 0]);
  }
});

test('after a restart during a hidden turn a table sees what it saw before', async (t) => {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  async function start(): Promise<{ dm: DmClient; table: Client; close(): Promise<void> }> {
    const app = await createApp({
      port: 0, host: '127.0.0.1', joinCode: CODE, dataDir: join(root, 'data'), webDir, log: () => undefined, checkVideo: async () => 'ok',
    });
    atEnd(t, () => app.close());
    const dm = await joinAsClient(`http://127.0.0.1:${app.port}`, CODE);
    const table = new Client(app.port, 'table');
    await table.ready();
    return { dm, table, close: () => app.close() };
  }
  /** Without what a restart makes anew: ids, addresses and `rev`. The mark is put on its token instead. */
  function look({ table: { tokens, turn, map, rev, ...rest } }: Client): object {
    const marked = turn && 'tokenId' in turn ? turn.tokenId : null;
    return {
      ...rest, words: turn && 'name' in turn ? turn : null, revealed: map.revealed,
      tokens: tokens.map(({ id, ...token }) => ({ ...token, marked: id === marked })).sort((x, y) => x.col - y.col),
    };
  }

  let { dm, table, close } = await start();
  const kira = await dm.addToken({ text: 'Kira', at: { col: 2, row: 2 } });
  const rat = await dm.addToken({ text: 'rat', kind: 'monster', at: { col: 5, row: 2 } });
  const spy = await dm.addToken({ text: 'spy', kind: 'monster', at: { col: 8, row: 2 }, shown: false });
  await dm.must({
    name: 'fight.make', mapId: dm.view().open.id, lines: [{ text: 'lair', score: 7 }],
    groups: [fighter(rat, 9), fighter(kira, 5), fighter(spy, 3)],
  });
  await dm.must({ name: 'fight.start', fightId: dm.view().fight?.id ?? '' });
  await dm.nextTurn(); // the lair
  for (const sign of ['"marked":true', '"words":{"name":"Kira"}']) {
    await table.send({ name: 'table.status', status: SCREEN }); // everything before it has arrived
    const before = look(table);
    assert.ok(JSON.stringify(before).includes(sign), sign);
    const { fight } = dm.view();
    await close();
    ({ dm, table, close } = await start());
    assert.deepEqual(dm.view().fight, fight);
    assert.deepEqual(look(table), before);
    if (sign === '"marked":true') {
      await dm.areas('hide', [0, 0, 4, 4]);
      await dm.nextTurn(); // Kira, in the dark
      await dm.nextTurn(); // the spy
    }
  }
});
