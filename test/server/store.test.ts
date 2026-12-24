import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openStore } from '../../src/server/store.ts';
import type { StateFile, Store } from '../../src/server/store.ts';
import { tempDir } from './helpers.ts';

const state = (col = 1): StateFile => ({
  version: 1,
  tokens: [{ id: 'a', col, row: 2 }],
  fit: {
    screen: { w: 1920, h: 1080 },
    corners: [{ x: 80, y: 60 }, { x: 1840, y: 60 }, { x: 1840, y: 1020 }, { x: 80, y: 1020 }],
    widthIn: 44, heightIn: 24, savedAt: '2026-01-02T03:04:05.000Z',
  },
  lastTest: {
    verdict: 'fail', reasons: ['slow-picture'], withVideo: false,
    averageFps: 20.5, lowestFps: 3, videoStalls: 0, finishedAt: '2026-01-02T03:04:05.000Z',
  },
});

async function open(t: TestContext): Promise<{ store: Store; dir: string; lines: string[] }> {
  const dir = join(await tempDir(t), 'data');
  const lines: string[] = [];
  return { store: await openStore(dir, (line) => lines.push(line)), dir, lines };
}

test('state and devices survive a round trip; no files means null', async (t) => {
  const { store, dir, lines } = await open(t);
  assert.equal(await store.loadState(), null);
  assert.equal(await store.loadDevices(), null);
  await store.saveStateNow(() => state(), () => undefined);
  const devices = {
    version: 1 as const,
    devices: [{ id: 'x', tokenHash: 'h', secure: true, expiresAt: '2026-01-02T03:04:05.000Z' }],
  };
  await store.saveDevices(() => devices);
  assert.deepEqual(await store.loadState(), state());
  assert.deepEqual(await store.loadDevices(), devices);
  assert.deepEqual((await readdir(dir)).sort(), ['devices.json', 'state.json']);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(dir, 'devices.json'))).mode & 0o777, 0o600);
  }
  assert.deepEqual(lines, []);
});

test('quick changes make one write with the latest state', async (t) => {
  const { store, dir } = await open(t);
  let col = 0;
  let reads = 0;
  for (let i = 0; i < 20; i += 1) {
    col = i;
    store.saveStateSoon(() => {
      reads += 1;
      return state(col);
    });
  }
  await assert.rejects(readFile(join(dir, 'state.json')));
  await store.flush();
  assert.equal(reads, 1);
  assert.deepEqual(await store.loadState(), state(19));
});

test('unusable files are put aside and reported', async (t) => {
  const { store, dir, lines } = await open(t);
  const crossed = state();
  crossed.fit?.corners.reverse();
  const contents = [
    '', '{', 'null', '[]', '{"version":2}', '{"version":1,"tokens":5}',
    JSON.stringify({ ...state(), tokens: [{ id: 'a', col: '1', row: 1 }] }),
    JSON.stringify({ ...state(), lastTest: { verdict: 'great' } }),
    JSON.stringify(crossed),
  ];
  for (const content of contents) {
    await writeFile(join(dir, 'state.json'), content);
    assert.equal(await store.loadState(), null, content);
    assert.equal(await readFile(join(dir, 'state.json.bad'), 'utf8'), content);
  }
  assert.equal(lines.length, contents.length);
  assert.match(lines[0] ?? '', /^Could not read .*state\.json: .*state\.json\.bad/);
  await writeFile(join(dir, 'devices.json'), 'oops');
  assert.equal(await store.loadDevices(), null);
});

test('failed writes are reported, leave the old file, and are tried again', async (t) => {
  const { store, dir, lines } = await open(t);
  await store.saveStateNow(() => state(1), () => undefined);
  const away = `${dir}-away`;
  await rename(dir, away);

  let committed = false;
  await assert.rejects(store.saveStateNow(() => state(2), () => { committed = true; }));
  assert.equal(committed, false);
  store.saveStateSoon(() => state(3));
  await store.saveDevices(() => ({ version: 1, devices: [] })); // does not reject
  await store.flush();
  assert.ok(lines.length >= 3 && lines.every((line) => line.startsWith('Could not save ')), lines.join('\n'));

  await rename(away, dir);
  assert.deepEqual(await store.loadState(), state(1));
  await store.flush();
  assert.deepEqual(await store.loadState(), state(3));
  assert.deepEqual(await store.loadDevices(), { version: 1, devices: [] });
});

test('a file that cannot be replaced leaves no temporary file behind', async (t) => {
  const { store, dir } = await open(t);
  await mkdir(join(dir, 'state.json', 'in-the-way'), { recursive: true });
  await assert.rejects(store.saveStateNow(() => state(), () => undefined));
  assert.deepEqual(await readdir(dir), ['state.json']);
  await rm(join(dir, 'state.json'), { recursive: true });
  await store.saveStateNow(() => state(), () => undefined);
});
