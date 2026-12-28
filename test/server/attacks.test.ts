/** Awkward pictures and commands that cross each other, on the real app with real picture jobs. */
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import type { Sharp } from 'sharp';
import { createApp } from '../../src/server/app.ts';
import { numberGrid } from '../../src/shared/grid.ts';
import type { Grid } from '../../src/shared/protocol.ts';
import { joinAsClient } from '../e2e/dm-client.ts';
import type { DmClient } from '../e2e/dm-client.ts';
import { Client, CODE, fakePages, tempDir } from './helpers.ts';

type Rgb = readonly [number, number, number];
const RED: Rgb = [200, 40, 40];
const GREY: Rgb = [120, 120, 120];
const flat = (w: number, h: number, [r, g, b]: Rgb = RED, alpha?: number): Sharp => sharp({
  create: { width: w, height: h, channels: alpha === undefined ? 3 : 4, background: { r, g, b, alpha: alpha ?? 1 } },
});
const frames = await Promise.all([RED, [0, 200, 0] as const, [0, 0, 200] as const].map((c) => flat(400, 300, c).png().toBuffer()));

/** All made before an app starts: it stops sharp from reading most files in this process. */
const PICTURES: [name: string, picture: Buffer, size: string, colour: Rgb, slack?: number][] = [
  ['1 px high', await flat(1000, 1).png().toBuffer(), '1000x1', RED],
  ['12000 px long and 1 px high', await flat(12000, 1).png().toBuffer(), '4096x1', RED],
  ['12000 px long', await flat(12000, 50).jpeg().toBuffer(), '4096x17', RED],
  ['transparent PNG', await flat(400, 300, RED, 0).png().toBuffer(), '400x300', [0, 0, 0]],
  ['half transparent PNG', await flat(400, 300, RED, 0.5).png().toBuffer(), '400x300', [100, 20, 20]],
  // Red in the four printing inks is not exactly the same red.
  ['CMYK JPEG', await flat(400, 300).toColourspace('cmyk').jpeg().toBuffer(), '400x300', RED, 30],
  ['16 bit PNG', await flat(400, 300).toColourspace('rgb16').png().toBuffer(), '400x300', RED],
  ['16 bit grey PNG', await flat(400, 300, GREY).toColourspace('grey16').png().toBuffer(), '400x300', GREY],
  ['animated WebP', await sharp(frames, { join: { animated: true } }).webp({ delay: [100, 100, 100] }).toBuffer(), '400x300', RED],
  ['200 x 200 squares of 4 px', await flat(800, 800).png().toBuffer(), '800x800', RED],
];
const LARGE = new Uint8Array(await flat(3000, 2000).png({ compressionLevel: 0 }).toBuffer());
const MAP = new Uint8Array(await flat(1600, 1600).png().toBuffer());
const gridOf = (across: number): Grid => numberGrid({ w: 1600, h: 1600 }, across) ?? assert.fail();

async function start(t: TestContext): Promise<{ url: string; port: number; dataDir: string; join(): Promise<DmClient> }> {
  const root = await tempDir(t);
  const { webDir } = await fakePages(root);
  const dataDir = join(root, 'data');
  const app = await createApp({ port: 0, host: '127.0.0.1', joinCode: CODE, dataDir, webDir, log: () => undefined });
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.port}`;
  return {
    url, port: app.port, dataDir,
    async join() {
      const dm = await joinAsClient(url, CODE);
      t.after(() => dm.close());
      return dm;
    },
  };
}
const send = (url: string, dm: DmClient, body: Uint8Array<ArrayBuffer>): Promise<Response> =>
  fetch(`${url}/api/maps?name=Late`, { method: 'POST', headers: { origin: url, cookie: dm.cookie }, body });

test('awkward pictures become maps with the right colours, at the smallest squares they allow', async (t) => {
  const { url, port, join: joinDm } = await start(t);
  const dm = await joinDm();
  const table = new Client(port, 'table');
  await table.ready();
  t.after(() => table.ws.terminate());
  for (const [name, picture, size, colour, slack = 4] of PICTURES) {
    const mapId = await dm.upload(new Uint8Array(picture), name);
    const map = dm.view().maps.find((m) => m.id === mapId) ?? assert.fail();
    const [w, h] = [map.widthPx, map.heightPx];
    assert.equal(`${w}x${h}`, size, name);
    let grid: Grid | null = null;
    for (let across = 200; !grid; across -= 1) grid = numberGrid({ w, h }, across);
    await dm.must({ name: 'map.grid', mapId, grid, drawLines: true });
    await dm.areas('reveal');
    await dm.must({ name: 'table.show', mapId });
    const thumb = await fetch(url + map.thumbUrl, { headers: { cookie: dm.cookie } });
    assert.equal(thumb.status, 200, name);
    const id = await new Promise<string>((resolve, reject) => {
      const from = Date.now();
      const look = (): void => {
        const { cols, rows, tiles } = table.table.map;
        if (cols === grid.cols && rows === grid.rows && tiles[0]) resolve(tiles[0]);
        else if (Date.now() - from > 5000) reject(new Error(`${name} never came to the table`));
        else setTimeout(look, 5);
      };
      look();
    });
    const tile = await fetch(`${url}/tiles/${id}`);
    assert.equal(tile.status, 200, name);
    const pixels = await sharp(Buffer.from(await tile.arrayBuffer())).raw().toBuffer();
    colour.forEach((want, i) => {
      const got = pixels[i] ?? -99;
      assert.ok(Math.abs(got - want) <= slack, `${name}: ${got} is not ${want}`);
    });
  }
});

test('a restore and an upload never mix, whichever is first', async (t) => {
  const { url, port, dataDir, join: joinDm } = await start(t);
  const [dm, other] = [await joinDm(), await joinDm()];
  const backupId = await dm.must({ name: 'backup.make' });
  const restore = { name: 'backup.restore', backupId } as const;
  const busy = { ok: false, error: 'busy' };

  // An upload that has started and stalls.
  const stalled = request({
    host: '127.0.0.1', port, method: 'POST', path: '/api/maps?name=Slow',
    headers: { origin: url, cookie: dm.cookie, 'content-length': LARGE.length },
  });
  stalled.on('error', () => undefined);
  stalled.write(LARGE.subarray(0, 5000));
  for (let i = 0; (await readdir(join(dataDir, 'tmp'))).length === 0; i += 1) {
    assert.ok(i < 500, 'the upload never arrived');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(await other.send(restore), busy);
  const closed = new Promise((resolve) => stalled.once('close', resolve)); // `once` would reject on its error
  stalled.destroy();
  await closed;
  for (let i = 0; (await other.send(restore)).ok === false; i += 1) {
    assert.ok(i < 500, 'busy for ever');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  // Everything that comes while a restore runs.
  const [restored, late, starter, twice] = await Promise.all([
    other.send(restore), other.send({ name: 'measure.clear' }).then(() => send(url, dm, LARGE)),
    other.send({ name: 'map.starter', starterId: 'cave' }), other.send(restore),
  ]);
  assert.equal(restored.ok, true);
  assert.deepEqual([starter, twice], [busy, busy]);
  assert.ok(late.status === 503 || late.status === 200, String(late.status));
  await late.arrayBuffer();
  await dm.waitFor((view) => view.maps.length === (late.status === 200 ? 2 : 1), 'the maps');
  assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
});

test('a grid that is being cut meets a second grid, a delete, moves and the lock', async (t) => {
  const { join: joinDm } = await start(t);
  const [dm, other] = [await joinDm(), await joinDm()];
  const sample = dm.view().open.id;
  const cut = (mapId: string, across: number) => dm.send({ name: 'map.grid', mapId, grid: gridOf(across), drawLines: true });
  const mapId = await dm.upload(MAP, 'Big');
  const both = await Promise.all([cut(mapId, 40), cut(mapId, 20)]);
  assert.deepEqual(both, [{ ok: true }, { ok: false, error: 'stale' }]);

  // A token that moves meanwhile is carried from where it is at the end.
  await other.must({ name: 'map.open', mapId });
  const rat = await other.addToken({ text: 'Rat', kind: 'monster', art: 'rat', at: { col: 1, row: 1 } });
  const slow = cut(mapId, 20);
  await other.moveToken(rat, { col: 39, row: 39 });
  assert.deepEqual(await slow, { ok: true });
  const view = await other.waitFor((v) => v.open.play?.grid.cols === 20, 'the new grid');
  assert.deepEqual(view.open.tokens.map((x) => [x.col, x.row]), [[19, 19]]);

  const locked = cut(mapId, 16);
  await other.must({ name: 'table.show', mapId });
  await other.must({ name: 'table.lock', locked: true });
  assert.deepEqual(await locked, { ok: false, error: 'table-locked' });
  await other.must({ name: 'table.lock', locked: false });
  await other.must({ name: 'table.show', mapId: sample });
  const deleted = cut(mapId, 16);
  await other.must({ name: 'map.delete', mapId });
  assert.deepEqual(await deleted, { ok: false, error: 'unknown-map' });
  assert.equal(other.view().open.id, sample);
});
