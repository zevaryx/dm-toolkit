/**
 * The leak test (docs/design/phase-2.md and phase-3.md, section 13). One script of commands runs on two real servers
 * whose campaigns differ only in what is hidden: pixels, tokens, names, other maps, titles in sound
 * files, videos on the laptop, and everything the DM does in private. Everything a table client receives is recorded, and the two records must be equal
 * byte for byte, in play, table fit and load test modes.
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
  Command, CommandName, DmToken, Grid, SoundGroup, SoundOut, SoundStatus, TableView,
} from '../../src/shared/protocol.ts';
import { COMMAND_ROLES } from '../../src/shared/protocol.ts';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { Box, DmClient } from '../e2e/dm-client.ts';
import { atEnd, Client, CODE, fakePages, SCREEN, tempDir } from './helpers.ts';
import { paint, squareOf } from './pictures-helpers.ts';
import type { Colour } from './pictures-helpers.ts';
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

interface Secrets { word: string; seed: number; busy: boolean; pictures: { cave: Buffer; road: Buffer } }

async function secrets(word: string, seed: number, busy: boolean): Promise<Secrets> {
  // 18 x 13 squares, with a part square at each edge.
  const cave = await picture(650, 530, CAVE, CAVE_SHOWN, seed, word);
  const road = await picture(ROAD_PX.w, ROAD_PX.h, ROAD_IN_ORIGINAL, ROAD_SHOWN, seed + 1, word);
  return { word, seed, busy, pictures: { cave, road } };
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
  close(): void;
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
  const names = new Map<string, string>();
  const asked: string[] = [];
  const playIds = new Set<string>();
  const client = new Client(port, 'table', { client: clientId });
  client.ws.on('upgrade', (res) => record.push(`upgrade ${headersOf(res.rawHeaders)}`));
  let read = 0;

  const name = (id: string): void => {
    if (!names.has(id)) names.set(id, `<id ${names.size + 1}>`);
  };
  const normal = (text: string): string => {
    let result = text;
    for (const [id, word] of names) result = result.replaceAll(id, word);
    return result;
  };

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
    if (message.t === 'view') {
      const { map, tokens, sound } = message.view as TableView;
      assert.ok(tokens.every((t, i) => i === 0 || (tokens[i - 1]?.id ?? '') < t.id), 'tokens come in order of public id');
      tokens.sort((a, b) => a.row - b.row || a.col - b.col || (a.label < b.label ? -1 : 1));
      for (const id of [map.key, ...map.tiles, ...tokens.map((t) => t.id)]) if (id) name(id);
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
    record, raw, deadTiles: [], playIds,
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
      for (const id of asked.filter((path) => !path.startsWith('/sound/'))) {
        if (now.includes(id) || table.deadTiles.includes(id)) continue;
        table.deadTiles.push(id);
        await table.get(`/tiles/${id}`);
      }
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

/** Things a DM does in private. `round` makes each time different. */
async function inPrivate(dm: DmClient, { word, seed, busy: isBusy }: Secrets, round: number): Promise<void> {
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

async function run(t: TestContext, hidden: Secrets, setTime: (ms: number) => void): Promise<Table> {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  const app = await createApp({
    port: 0, host: '127.0.0.1', joinCode: CODE, dataDir: join(root, 'data'), webDir, log: () => undefined,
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

  const table = await openTable(app.port, 'projector');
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

  // ---- Table fit
  await dm.must({ name: 'fit.open' });
  await dm.must({ name: 'fit.size', widthIn: 44, heightIn: 24 });
  await table.settle('fit');
  setTime(NOW + 60_000);
  await inPrivate(dm, hidden, 5);
  await soundInPrivate(url, dm, hidden, 4);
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

  // ---- Addresses: dead, never known, and the DM's
  const [dead = ''] = table.deadTiles;
  const gone = await table.get(`/tiles/${dead}`);
  assert.match(gone, /^404 /);
  const { maps } = dm.view();
  const { sounds } = await (await fetch(`${url}/api/sounds`, { headers: { cookie: dm.cookie } })).json();
  const soundIds: string[] = sounds.map((x: { id: string }) => x.id);
  const paths = [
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
  const known = new Set(JSON.stringify(dm.messages).match(/(?<=["/])[A-Za-z0-9_-]{22}(?=["/])/g));
  assert.ok(known.size > 20);
  for (const id of soundIds) known.add(id);
  for (const id of table.playIds) known.delete(id);
  const received = table.raw.join('\n');
  for (const id of known) assert.ok(!received.includes(id), `the private id ${id} reached the table`);
  table.record.push(...guest.record);
  table.raw.push(...guest.raw);
  return table;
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
  const records: Table[] = [];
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
  for (const mode of ['"kind":"play"', '"kind":"fit"', '"kind":"test"']) assert.ok(a.record.some((entry) => entry.includes(mode)), mode);

  assert.equal(firstDifference(a.record, b.record), '');
  for (const { raw } of records) {
    for (const text of raw) {
      assert.ok(!text.includes('Boss'), `the hidden boss in ${text.slice(0, 200)}`);
      for (const word of ['Zyxomma', 'Quagswag', PRIVATE_VIDEO, 'lair', 'Sample map', 'Ruined']) {
        assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `${word} in ${text.slice(0, 200)}`);
      }
    }
  }
});
