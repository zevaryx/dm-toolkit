import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createImages, newPictureId } from '../../src/server/images.ts';
import { createTiles } from '../../src/server/tiles.ts';
import type { ShownMap } from '../../src/server/tiles.ts';
import type { Grid, Square } from '../../src/shared/protocol.ts';
import { emptySet, hasSquare, putSquare } from '../../src/shared/squares.ts';
import type { SquareSet } from '../../src/shared/squares.ts';
import { paint, squareOf, tempDir, until, writeIn } from './pictures-helpers.ts';
import type { Colour } from './pictures-helpers.ts';

const COLS = 20;
const ROWS = 12;
const TILE_PX = 8;

function setOf(cols: number, rows: number, on: (s: Square) => boolean): SquareSet {
  const set = emptySet(cols, rows);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) putSquare(set, cols, { col, row }, on({ col, row }));
  }
  return set;
}

function mapWith(revealed: SquareSet, extra: Partial<ShownMap> = {}): ShownMap {
  return { mapId: 'map', pictureId: 'p', gridId: 'g', cols: COLS, rows: ROWS, tilePx: TILE_PX, revealed, ...extra };
}

/** Clean tiles in one colour. `hold` makes the next ones wait for `release`. */
function fakeImages(): {
  cleanTile(pictureId: string, gridId: string, index: number): Promise<Buffer>;
  asked: number[]; hold(): void; release(): void; fail: boolean; highest: number;
} {
  let gate: Promise<void> | null = null;
  let open = (): void => undefined;
  let running = 0;
  const fake = {
    asked: [] as number[], fail: false, highest: 0,
    hold: () => void (gate = new Promise((resolve) => (open = resolve))),
    release: () => { gate = null; open(); },
    async cleanTile(_p: string, _g: string, index: number) {
      fake.asked.push(index);
      running += 1;
      fake.highest = Math.max(fake.highest, running);
      if (gate) await gate;
      running -= 1;
      if (fake.fail) throw new Error('disk trouble');
      const cols = Math.min(8, COLS - (index % 3) * 8);
      const rows = Math.min(8, ROWS - Math.floor(index / 3) * 8);
      return paint(cols * TILE_PX, rows * TILE_PX, () => [250, 250, 250]).jpeg({ chromaSubsampling: '4:4:4' }).toBuffer();
    },
  };
  return fake;
}

const all = setOf(COLS, ROWS, () => true);

test('hidden squares are black, revealed ones are not, and empty tiles have no address', async () => {
  const tiles = createTiles(fakeImages());
  const shown = tiles.show(mapWith(setOf(COLS, ROWS, ({ col, row }) => col < 8 && row < 8 && (col + row) % 2 === 0)));
  assert.deepEqual(shown.tiles.map((id) => id !== null), [true, false, false, false, false, false]);
  assert.match(shown.tiles[0] ?? '', /^[A-Za-z0-9_-]{22}$/);
  const tile = await tiles.get(shown.tiles[0] ?? '');
  assert.ok(tile);
  const { data, info } = await sharp(tile).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [64, 64]);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const isRevealed = ((x >> 3) + (y >> 3)) % 2 === 0;
      assert.ok(isRevealed ? data[(y * 64 + x) * 3]! > 240 : data[(y * 64 + x) * 3] === 0, `${x},${y}`);
    }
  }
});

test('only addresses whose mask changed die, and the key follows the map and grid', async () => {
  const images = fakeImages();
  const tiles = createTiles(images);
  const before = tiles.show(mapWith(all));
  assert.equal(new Set(before.tiles).size, 6);
  const less = setOf(COLS, ROWS, ({ col, row }) => !(col === 9 && row === 1) && !(col >= 16 && row >= 8));
  const after = tiles.show(mapWith(less));
  assert.equal(after.key, before.key);
  assert.deepEqual(after.tiles.map((id, i) => id === before.tiles[i]), [true, false, true, true, true, false]);
  assert.equal(after.tiles[5], null);
  for (const i of [1, 5]) assert.equal(await tiles.get(before.tiles[i] ?? ''), null);
  assert.ok(await tiles.get(after.tiles[1] ?? ''));

  // Revealing the same again gives new addresses, not the old ones.
  const again = tiles.show(mapWith(all));
  assert.notEqual(again.tiles[1], before.tiles[1]);
  assert.equal(await tiles.get(before.tiles[1] ?? ''), null);

  for (const other of [{ mapId: 'other' }, { gridId: 'other' }]) {
    const old = tiles.show(mapWith(all));
    const next = tiles.show(mapWith(all, other));
    assert.notEqual(next.key, old.key);
    for (const id of old.tiles) assert.equal(await tiles.get(id ?? ''), null);
  }
  images.asked.length = 0;
  for (const id of ['', 'x', newPictureId(), '__proto__']) assert.equal(await tiles.get(id), null);
  assert.deepEqual(images.asked, []);
});

test('changing the array afterwards changes nothing', async () => {
  const images = fakeImages();
  const tiles = createTiles(images);
  const revealed = setOf(COLS, ROWS, ({ col }) => col === 0);
  const first = tiles.show(mapWith(revealed));
  putSquare(revealed, COLS, { col: 1, row: 0 }, true);
  const tile = await tiles.get(first.tiles[0] ?? '');
  assert.ok(tile);
  const { data } = await sharp(tile).raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[8 * 3], 0, 'square (1, 0) is still hidden');
  // The same array, now different, must count as a change.
  assert.notEqual(tiles.show(mapWith(revealed)).tiles[0], first.tiles[0]);
  assert.equal(await tiles.get(first.tiles[0] ?? ''), null);
});

test('a hide during an encode wins, and waiting work for dead addresses is skipped', async () => {
  const images = fakeImages();
  const tiles = createTiles(images);
  const { tiles: ids } = tiles.show(mapWith(setOf(COLS, ROWS, ({ col }) => col % 2 === 0)));
  images.hold();
  const answers = ids.map((id) => tiles.get(id ?? ''));
  await until(() => images.asked.length === 2, 'two encodes');
  tiles.show(mapWith(emptySet(COLS, ROWS)));
  images.release();
  assert.deepEqual(await Promise.all(answers), ids.map(() => null));
  assert.deepEqual(images.asked, [0, 1]);
  assert.equal(images.highest, 2);
});

test('requests for one address share one job, and its result is kept', async () => {
  const images = fakeImages();
  const tiles = createTiles(images);
  const id = tiles.show(mapWith(all)).tiles[0] ?? '';
  const [a, b] = await Promise.all([tiles.get(id), tiles.get(id)]);
  const c = await tiles.get(id);
  assert.ok(a && a === b && b === c);
  assert.deepEqual(images.asked, [0]);
});

test('a failed encode is reported, does not block others, and can be tried again', async () => {
  const images = fakeImages();
  const tiles = createTiles(images);
  const { tiles: ids } = tiles.show(mapWith(all));
  images.fail = true;
  const results = await Promise.allSettled(ids.map((id) => tiles.get(id ?? '')));
  assert.ok(results.every((r) => r.status === 'rejected'));
  images.fail = false;
  assert.ok(await tiles.get(ids[0] ?? ''));
});

test('hidden pixels never change a served tile', { timeout: 120_000 }, async (t) => {
  const dir = await tempDir(t);
  const images = createImages(join(dir, 'data'));
  t.after(() => images.close());
  const tiles = createTiles(images);
  const W = 640;
  const H = 480;
  const grids: Grid[] = [
    { x0: 0, y0: 0, cellW: 40, cellH: 40, cols: 16, rows: 12 },
    { x0: -3.3, y0: 1.7, cellW: 37.71, cellH: 41.13, cols: 17, rows: 12 },
    { x0: 0.5, y0: -0.5, cellW: 71.2, cellH: 60.07, cols: 9, rows: 8 }, // shrunk
    { x0: 0.85, y0: 0, cellW: 9.873, cellH: 10.5, cols: 65, rows: 46 }, // enlarged
  ];
  const random = (seed: number) => (x: number, y: number): Colour => {
    const v = Math.imul(x * 73856093 ^ y * 19349663 ^ seed, 2654435761) >>> 0;
    return [v & 255, (v >> 8) & 255, (v >> 16) & 255];
  };
  const [scene, noise] = [random(1), random(2)];
  for (const [g, grid] of grids.entries()) {
    const { cols, rows } = grid;
    const revealed = setOf(cols, rows, ({ col, row }) => (col * 7 + row * 5) % 3 !== 0);
    const isRevealed = (x: number, y: number): boolean => {
      const { col, row } = squareOf(grid, x, y);
      return col < cols && row < rows && hasSquare(revealed, cols, { col, row });
    };
    const originals = [
      paint(W, H, scene),
      paint(W, H, (x, y) => (isRevealed(x, y) ? scene(x, y) : noise(x, y))),
      paint(W, H, (x, y) => (isRevealed(x, y) ? scene(x, y) : [255, 255, 255])),
    ];
    const clean: Buffer[] = [];
    const served: Buffer[][] = [];
    for (const original of originals) {
      const deep = g === 1 ? original.toColourspace('rgb16').png({ progressive: true }) : original.png();
      const picture = await images.prepare(await writeIn(dir, 'a.png', await deep.toBuffer()));
      const { gridId, tilePx } = await images.cut(picture, grid);
      clean.push(await images.cleanTile(picture.pictureId, gridId, 0));
      const shown = tiles.show({ mapId: 'm', pictureId: picture.pictureId, gridId, cols, rows, tilePx, revealed });
      const answers = await Promise.all(shown.tiles.map((id) => tiles.get(id ?? '')));
      served.push(answers.map((tile) => {
        assert.ok(tile);
        return tile;
      }));
    }
    assert.notDeepEqual(clean[0], clean[1], 'the originals do differ');
    for (const other of [1, 2]) {
      served[0]?.forEach((tile, i) => assert.ok(tile.equals(served[other]?.[i] ?? Buffer.alloc(0)), `grid ${g}, tile ${i}`));
    }
  }
});
