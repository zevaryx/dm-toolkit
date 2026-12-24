/** Phase 2 on a data folder that phase 1 made, with real pictures. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../src/server/app.ts';
import type { App } from '../../src/server/app.ts';
import { Client, fakePages, openDm, openTable, tempDir } from './helpers.ts';

/** Written by the phase 1 app (commit a194ff7) after a move, a table fit and a load test. Not edited. */
const STATE = `{
  "version": 1,
  "tokens": [
    {
      "id": "token-1",
      "col": 27,
      "row": 4
    }
  ],
  "fit": {
    "screen": {
      "w": 1920,
      "h": 1080
    },
    "corners": [
      {
        "x": 171.5,
        "y": 140
      },
      {
        "x": 1760,
        "y": 140
      },
      {
        "x": 1747,
        "y": 947
      },
      {
        "x": 160,
        "y": 940
      }
    ],
    "widthIn": 40,
    "heightIn": 20,
    "savedAt": "2026-12-24T19:13:24.778Z"
  },
  "lastTest": {
    "verdict": "fail",
    "reasons": [
      "slow-picture"
    ],
    "withVideo": false,
    "averageFps": 58.46363636363636,
    "lowestFps": 0,
    "videoStalls": 0,
    "finishedAt": "2026-12-24T19:13:32.348Z"
  }
}
`;
const DEVICES = `{
  "version": 1,
  "devices": [
    {
      "id": "ee4e622b517082ec48ee672b7a795e34",
      "tokenHash": "c0685ad1ad58d3825e9f1f2e51efdf1264e77e925b5e36114f429babd9af742f",
      "secure": false,
      "expiresAt": "2027-06-22T19:13:24.719Z"
    }
  ]
}
`;
/** What the DM's browser kept. */
const COOKIE = 'dmtk=lBTOf_1IYBnipzDQ9Ce6Y88nIiS2IZ5M6USIWGXGsIw';

test('a phase 1 data folder keeps its table fit, last test, sign-in and token, also after a restart and a restore', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 26) }); // the sign-in ends one day
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  const dataDir = join(root, 'data');
  await mkdir(dataDir);
  await writeFile(join(dataDir, 'state.json'), STATE);
  await writeFile(join(dataDir, 'devices.json'), DEVICES);
  const start = async (): Promise<App> => {
    const app = await createApp({ port: 0, host: '127.0.0.1', dataDir, webDir, log: () => undefined });
    t.after(() => app.close());
    return app;
  };
  const { fit, lastTest } = JSON.parse(STATE);
  const read = async (name: string): Promise<unknown> => JSON.parse(await readFile(join(dataDir, name), 'utf8'));

  async function check(dm: Client, table: Client, at: [number, number]): Promise<void> {
    const { open, lastTest: shownTest, fitState, maps } = dm.dm;
    assert.deepEqual(open.tokens.map((x) => [x.kind, x.name, x.col, x.row, x.shown]), [['player', 'Token', ...at, true]]);
    assert.deepEqual(shownTest, lastTest);
    assert.equal(fitState, 'done');
    assert.deepEqual(maps.map((m) => [m.name, m.revealedCount]), [['Sample map', 880]]);
    assert.deepEqual(table.table.fit, fit);
    assert.deepEqual(table.table.tokens.map((x) => [x.label, x.col, x.row, x.movable]), [['Token', ...at, true]]);
    const tile = await fetch(`http://127.0.0.1:${new URL(table.ws.url).port}/tiles/${table.table.map.tiles[0]}`);
    assert.equal(tile.status, 200);
    assert.deepEqual(await read('state.json'), JSON.parse(STATE));
    assert.deepEqual(await read('devices.json'), JSON.parse(DEVICES));
  }

  const first = await start();
  const dm = await openDm(first.port, COOKIE);
  await check(dm, await openTable(first.port), [27, 4]);
  assert.ok((await dm.send({ name: 'backup.make' })).ok);
  const { id: mapId, tokens: [token] } = dm.dm.open;
  assert.ok((await dm.send({ name: 'token.move', mapId, tokenId: token?.id ?? '', to: { col: 1, row: 1 }, input: 'drag' })).ok);
  await first.close();

  const second = await start();
  const back = await openDm(second.port, COOKIE);
  const table = await openTable(second.port);
  await check(back, table, [1, 1]);
  assert.ok((await back.send({ name: 'backup.restore', backupId: back.dm.backups[0]?.id ?? '' })).ok);
  await check(back, table, [27, 4]);
});
