import assert from 'node:assert/strict';
import fs, { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { forgetSeenOffline, openStore } from '../../src/server/store.ts';
import type { PhonesFile, StateFile, Store } from '../../src/server/store.ts';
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
  textBothSides: false,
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

test('a state file without the text setting reads as both sides', async (t) => {
  const { store, dir, lines } = await open(t);
  const { textBothSides: _, ...old } = state();
  await writeFile(join(dir, 'state.json'), JSON.stringify(old));
  assert.deepEqual(await store.loadState(), { ...old, textBothSides: true });
  assert.deepEqual(lines, []);
});

test('forgetSeenOffline: only what players have seen starts again, and nothing is written without need', async (t) => {
  const { store, dir, lines } = await open(t);
  const log = (line: string): void => void lines.push(line);
  await forgetSeenOffline(dir, log);
  assert.deepEqual(await readdir(dir), []);
  const file: PhonesFile = {
    version: 1, table: 'hash of a table', seen: true,
    phones: [{ id: 'p', tokenHash: 'h', secure: false, number: 47, device: 'iPhone', tokenId: 'k', expiresAt: '2026-07-02T03:04:05.000Z' }],
  };
  await store.savePhonesNow(() => file, () => undefined);
  await forgetSeenOffline(dir, log);
  assert.deepEqual(await store.loadPhones(), { ...file, seen: false });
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
    JSON.stringify({ ...state(), textBothSides: 'yes' }),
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

/** Makes the next `times` reads fail as if another program held the file. */
function holdFile(t: TestContext, code: string, times: number): { reads: number } {
  const count = { reads: 0 };
  const real = fs.readFile;
  const mocked = t.mock.method(fs, 'readFile', (...args: Parameters<typeof real>) => {
    count.reads += 1;
    if (count.reads > times) return real(...args);
    return Promise.reject(Object.assign(new Error(`${code}: held`), { code }));
  });
  syncBuiltinESMExports(); // so that named imports see the mock
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  return count;
}

test('a file held by another program is read a moment later', async (t) => {
  const { store, dir, lines } = await open(t);
  await store.saveStateNow(() => state(), () => undefined);
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    await t.test(code, async (t2) => {
      const held = holdFile(t2, code, 2);
      assert.deepEqual(await store.loadState(), state());
      assert.equal(held.reads, 3);
    });
  }
  assert.deepEqual(await readdir(dir), ['state.json']);
  assert.deepEqual(lines, []);
});

test('a file that stays unreadable stops the start and is left alone', async (t) => {
  const { store, dir, lines } = await open(t);
  await store.saveStateNow(() => state(), () => undefined);
  await t.test('held for good', async (t2) => {
    holdFile(t2, 'EBUSY', Infinity);
    await assert.rejects(store.loadState(),
      /^Error: Cannot read .*state\.json: EBUSY: held\. The file was not changed\. Close any program/);
  });
  await t.test('another error is not retried', async (t2) => {
    const held = holdFile(t2, 'EIO', Infinity);
    await assert.rejects(store.loadState(), /Cannot read .*EIO/);
    assert.equal(held.reads, 1);
  });
  assert.deepEqual(await store.loadState(), state());
  assert.deepEqual(await readdir(dir), ['state.json']);
  assert.deepEqual(lines, []);
});

test('a folder in place of the file is put aside', async (t) => {
  const { store, dir, lines } = await open(t);
  await mkdir(join(dir, 'state.json'));
  assert.equal(await store.loadState(), null);
  assert.deepEqual(await readdir(dir), ['state.json.bad']);
  assert.equal(lines.length, 1);
});

test('every reason a test can end with survives a restart', async (t) => {
  const { store } = await open(t);
  const saved = state();
  if (saved.lastTest) saved.lastTest.reasons = ['second-table', 'table-disconnected', 'stopped'];
  await store.saveStateNow(() => saved, () => undefined);
  assert.deepEqual(await store.loadState(), saved);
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

test('phones: nothing is allowed unless it is on disk, and what is taken away is tried again', async (t) => {
  const { store, dir } = await open(t);
  const phones = (table: string | null): PhonesFile => ({
    version: 1, table, seen: true,
    phones: [{ id: 'a', tokenHash: 'h', secure: true, number: 99, device: null, tokenId: 'x', expiresAt: '2030-01-02T03:04:05.000Z' }],
  });
  assert.equal(await store.loadPhones(), null);
  await store.savePhonesNow(() => phones('one'), () => undefined);
  assert.deepEqual(await store.loadPhones(), phones('one'));
  await writeFile(join(dir, 'phones.json'), JSON.stringify({ ...phones('one'), seen: undefined }));
  assert.deepEqual(await store.loadPhones(), { ...phones('one'), seen: false }, 'a file from before this field');
  await store.savePhonesNow(() => phones('one'), () => undefined);
  await rename(dir, `${dir}-away`);
  let committed = false;
  await assert.rejects(store.savePhonesNow(() => phones('two'), () => { committed = true; }));
  assert.equal(committed, false);
  store.savePhonesSoon(() => phones(null));
  await store.flush();
  await rename(`${dir}-away`, dir);
  assert.deepEqual(await store.loadPhones(), phones('one'));
  await store.flush();
  assert.deepEqual(await store.loadPhones(), phones(null));
});

test('a file that cannot be replaced leaves no temporary file behind', async (t) => {
  const { store, dir } = await open(t);
  await mkdir(join(dir, 'state.json', 'in-the-way'), { recursive: true });
  await assert.rejects(store.saveStateNow(() => state(), () => undefined));
  assert.deepEqual(await readdir(dir), ['state.json']);
  await rm(join(dir, 'state.json'), { recursive: true });
  await store.saveStateNow(() => state(), () => undefined);
});
