import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readState } from '../../src/server/campaign.ts';
import type { CampaignState } from '../../src/server/campaign.ts';
import { readNote } from '../../src/server/campaign-notes.ts';
import { openDb } from '../../src/server/db.ts';
import { addSound, readSettings, readSounds, setGroupVolume } from '../../src/server/sound-library.ts';
import type { Command, Result } from '../../src/shared/protocol.ts';
import { decodeSet, encodeSet } from '../../src/shared/squares.ts';
import { firstCampaign, SAMPLE_GRID } from './campaign-rig.ts';
import { atEnd, Client, fakePages, join6, openDm, post, tempDir, until } from './helpers.ts';

const CHILD = fileURLToPath(new URL('./crash-child.ts', import.meta.url));
const ROUNDS = 20;
const AT_ONCE = 4;
const skip = process.platform === 'win32';

function start(t: TestContext, ...args: string[]): ChildProcess {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, ...args],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  atEnd(t, async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await once(child, 'exit');
  });
  return child;
}

async function startApp(t: TestContext, root: string, ...more: string[]): Promise<{ child: ChildProcess; port: number }> {
  const child = start(t, 'app', root, ...more);
  assert.ok(child.stdout);
  const [line] = await once(child.stdout, 'data');
  return { child, port: Number(String(line)) };
}

interface Saved extends CampaignState { mapNote: string }

async function readBack(root: string): Promise<Saved> {
  const { db, isNew } = await openDb({ dataDir: join(root, 'data'), log: () => undefined });
  assert.equal(isNew, false);
  try {
    const { campaign } = readState(db.sql, []);
    const mapIds = db.sql.prepare('SELECT id FROM map').all().map((row) => String(row.id));
    assert.ok(mapIds.includes(campaign.tableMapId));
    const mapNote = readNote(db.sql, { kind: 'map', id: campaign.tableMapId })?.text ?? '';
    return { ...readState(db.sql, mapIds), mapNote };
  } finally {
    db.close();
  }
}

/** `result` stays null if the app was killed before it answered. */
interface Sent { cmd: Command; result: Result | null; group: number }

async function round(t: TestContext, seed: number): Promise<number> {
  const root = await tempDir(t);
  await fakePages(root);
  const { child, port } = await startApp(t, root);
  const cookie = await join6(port);
  const dm = await openDm(port, cookie);
  const mapId = dm.dm.open.id;
  const gridId = dm.dm.open.play?.gridId ?? '';
  const near = { col: 0, row: 0 };
  const add = await dm.send({
    name: 'token.add', mapId, kind: 'player', art: 'fighter', text: 'Kira', label: '', size: 'medium', count: 1, near, hp: 999, rules: null, player: null,
  });
  assert.ok(add.ok && add.id);
  const kira = add.id;
  const lines = [{ text: 'Lair', score: 5 }];
  assert.ok((await dm.send({ name: 'fight.make', mapId, groups: [{ tokenIds: [kira], score: 9, modifier: null }], lines })).ok);
  assert.ok((await dm.send({ name: 'fight.start', fightId: dm.dm.fight?.id ?? '' })).ok);
  const turns = dm.dm.fight?.entries.map((e) => e.id) ?? [];

  const sent: Sent[] = [];
  const send = (cmd: Command, group = 0): void => {
    const entry: Sent = { cmd, result: null, group };
    sent.push(entry);
    dm.send(cmd).then((result) => { entry.result = result; }, () => undefined);
  };
  /** The newest note that was answered. They are saved one after the other, as the page does. */
  let savedNote = 0;
  async function writeNotes(): Promise<void> {
    let base: string | null = null;
    for (let n = 1; ; n += 1) {
      const reply = await post(port, `/api/notes/map/${mapId}`, { text: `note ${n}`, base }, { cookie });
      assert.equal(reply.status, 200);
      base = JSON.parse(reply.body).version;
      savedNote = n;
    }
  }
  const notes = writeNotes().catch((error: unknown) => {
    if (error instanceof assert.AssertionError) throw error; // anything else is the kill
  });
  let running = true;
  const gone = once(child, 'exit').then(() => { running = false; });
  setTimeout(() => child.kill('SIGKILL'), 60 + ((seed * 47) % 250));
  // Each move goes one square on from the first, and each hide takes the next one, so the order can be checked.
  for (let i = 0; running && i < 879; i += 1) {
    const at = { col: (i + 1) % 40, row: Math.floor((i + 1) / 40) };
    send({ name: 'token.move', mapId, tokenId: kira, to: at, input: 'drag' });
    const one = new Uint8Array(110);
    one[i >> 3] = 1 << (i & 7);
    send({ name: 'areas.set', gridId, action: 'hide', squares: encodeSet(one) });
    send({ name: 'fight.next', seen: { round: 1 + (i >> 1), entryId: turns[i % 2] ?? '' } });
    send({ name: 'hp.change', what: 'damage', amount: 1, targets: [{ id: kira, half: false }] });
    if (i % 5 === 0) {
      send({
        name: 'token.add', mapId, kind: 'monster', art: 'rat', text: `G${i}`, label: '', size: 'tiny', count: 5, near, hp: null, rules: null, player: null,
      }, i);
    }
    await new Promise((resolve) => setTimeout(resolve, 80)); // under the limit of messages a second
  }
  await gone;
  await notes;
  dm.ws.terminate();

  const state = await readBack(root);
  const [map] = state.maps;
  const tokens = state.tokens.get(mapId) ?? [];
  assert.ok(map?.play);
  // Commands run in order, so a later one that is there means that all before it are.
  const token = tokens.find((x) => x.id === kira);
  assert.ok(token);
  /** Squares along the way. 0 is where the token was put. */
  let answeredMove = 0;
  let sentMove = 0;
  let lastHide = -1;
  /** What was answered must be there, and one that was only sent may be. */
  const checkCount = (name: Command['name'], count: number): void => {
    const all = sent.filter((s) => s.cmd.name === name);
    const answered = all.filter((s) => s.result?.ok).length;
    assert.ok(count >= answered && count <= all.length, `${name}: ${answered} answered, ${all.length} sent, but ${count} saved`);
  };
  const { fight } = state;
  assert.ok(fight);
  checkCount('fight.next', (fight.round - 1) * 2 + turns.indexOf(fight.turnId ?? ''));
  checkCount('hp.change', 999 - (token.hp?.now ?? 0));
  const note = Number(state.mapNote.slice('note '.length));
  assert.ok(note === savedNote || note === savedNote + 1, `note ${savedNote} was answered, but ${note} is saved`);
  for (const { result } of sent.filter((s) => s.cmd.name === 'token.move')) {
    sentMove += 1;
    if (result?.ok) answeredMove = sentMove;
  }
  sent.filter((s) => s.cmd.name === 'areas.set').forEach((s, i) => { if (s.result?.ok) lastHide = i; });
  assert.ok(sent.every((s) => s.result === null || s.result.ok), JSON.stringify(sent.find((s) => s.result?.ok === false)));
  const movedTo = token.at.row * 40 + token.at.col;
  assert.ok(movedTo >= answeredMove && movedTo <= sentMove,
    `move ${answeredMove} was answered and ${sentMove} was sent, but ${movedTo} is saved`);
  assert.ok(decodeSet(encodeSet(map.play.revealed), 40, 22));
  for (let i = 0; i <= lastHide; i += 1) {
    assert.equal((map.play.revealed[i >> 3] ?? 0) & (1 << (i & 7)), 0, `hide ${i} was answered, but is lost`);
  }
  for (const { cmd, result, group } of sent) {
    if (cmd.name !== 'token.add') continue;
    const count = tokens.filter((x) => x.name.startsWith(`G${group} `)).length;
    assert.ok(count === 5 || (count === 0 && !result?.ok), `${count} of 5 tokens`);
  }
  return sent.filter((s) => s.result?.ok).length;
}

test('nothing that was answered is lost by kill -9', { skip, timeout: 60_000 }, async (t) => {
  let next = 0;
  let answered = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < ROUNDS) answered += await round(t, next++);
  }));
  assert.ok(answered > ROUNDS * 2, `${answered} commands were answered`);
});

test('a kill between cutting tiles and saving the grid leaves the old grid', { skip }, async (t) => {
  const root = await tempDir(t);
  await fakePages(root);
  const { child, port } = await startApp(t, root, 'cut');
  const dm = await openDm(port, await join6(port));
  const { id: mapId, play } = dm.dm.open;
  dm.send({
    name: 'map.grid', mapId, grid: { x0: 0, y0: 0, cellW: 100, cellH: 100, cols: 20, rows: 11 }, drawLines: true,
  }).catch(() => undefined);
  await once(child, 'exit');
  dm.ws.terminate();
  const state = await readBack(root);
  assert.equal(state.maps[0]?.play?.gridId, play?.gridId);
  // The next start works, and removes the tiles that no map names.
  const again = await startApp(t, root);
  const back = await openDm(again.port, await join6(again.port));
  assert.equal(back.dm.open.play?.gridId, play?.gridId);
  const [picture = ''] = await readdir(join(root, 'data', 'pictures'));
  const files = await readdir(join(root, 'data', 'pictures', picture));
  assert.deepEqual(files.filter((f) => f.endsWith('.tiles')), [`${play?.gridId}.tiles`]);
  back.ws.terminate();
});

test('a kill between any steps of a restore leaves the old or the restored campaign, whole', { skip }, async (t) => {
  const source = await tempDir(t);
  const dataDir = join(source, 'data');
  const db = await firstCampaign(dataDir, { col: 1, row: 1 });
  await db.backup('made-by-you');
  db.change((sql) => sql.exec("UPDATE campaign SET edition = '2014'; UPDATE placement SET col = 9"));
  // The library belongs to the app, so whatever step the restore reaches, this is the one that stays.
  db.change((sql) => {
    addSound(sql, {
      name: 'Rain', group: 'music', tags: [], source: { kind: 'file', fileId: 'f'.repeat(22), format: 'mp3', durationMs: 5 },
    });
    setGroupVolume(sql, 'music', 90);
  });
  db.close();
  await Promise.all(['restore', 'offline'].flatMap((mode) =>
    (['copied', 'checked', 'backed-up', 'closed', 'replaced'] as const).map(async (step) => {
      const root = await tempDir(t);
      await mkdir(root, { recursive: true });
      await cp(source, root, { recursive: true });
      const [, signal] = await once(start(t, mode, root, step), 'exit');
      assert.equal(signal, 'SIGKILL');
      const state = await readBack(root);
      const col = state.tokens.get(state.campaign.tableMapId)?.[0]?.at.col;
      const expected = step === 'replaced' ? ['2024', 1] : ['2014', 9];
      assert.deepEqual([state.campaign.edition, col], expected, `${mode}, after ${step}`);
      assert.deepEqual(state.maps[0]?.play?.grid, SAMPLE_GRID);
      const { db: after } = await openDb({ dataDir: join(root, 'data'), log: () => undefined });
      const library = [readSounds(after.sql).map((x) => x.name), readSettings(after.sql).volumes.music];
      after.close();
      assert.deepEqual(library, [['Rain'], 90], `${mode}, after ${step}`);
      const left = await readdir(join(root, 'data'));
      assert.ok(!left.some((name) => name.startsWith('campaign.db.new')), left.join(' '));
    })));
});

test('a kill during the first start is made up for by the next one', { skip }, async (t) => {
  const root = await tempDir(t);
  await fakePages(root);
  // Version 1 without a campaign is what such a kill leaves behind.
  const { db, isNew } = await openDb({ dataDir: join(root, 'data'), log: () => undefined });
  assert.equal(isNew, true);
  db.close();
  const { port } = await startApp(t, root);
  const table = new Client(port, 'table');
  await table.ready();
  await until(() => table.table.map.cols === 40, 'the sample map');
  table.ws.terminate();
});
