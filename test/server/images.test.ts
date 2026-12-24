import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs, { mkdir, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { createImages, looksLikePicture, newPictureId, tilePxFor } from '../../src/server/images.ts';
import type { ImageError, Images } from '../../src/server/images.ts';
import type { Grid } from '../../src/shared/protocol.ts';
import { filesIn, paint, squareOf, tempDir, until, writeIn } from './pictures-helpers.ts';
import type { Colour } from './pictures-helpers.ts';

const RED: Colour = [220, 30, 30];
const BLUE: Colour = [30, 30, 220];
const whole = (w: number, h: number, cols: number, rows: number): Grid =>
  ({ x0: 0, y0: 0, cellW: w / cols, cellH: h / rows, cols, rows });

async function setUp(t: TestContext): Promise<{ dir: string; data: string; images: Images }> {
  const dir = await tempDir(t);
  const data = join(dir, 'data');
  const images = createImages(data);
  t.after(() => images.close());
  return { dir, data, images };
}

const code = (expected: ImageError) => (error: unknown): boolean => {
  assert.equal((error as { code?: unknown }).code, expected);
  return true;
};

async function pixels(jpeg: Buffer): Promise<{ w: number; h: number; at(x: number, y: number): number[] }> {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  return {
    w: info.width, h: info.height,
    at: (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)],
  };
}

function near(actual: number[], expected: Colour, what = '', slack = 12): void {
  assert.ok(actual.every((v, i) => Math.abs(v - (expected[i] ?? 0)) <= slack), `${what}: ${actual} is not ${expected}`);
}

test('tilePxFor gives the values of the design', () => {
  assert.equal(tilePxFor(50, 40, 22), 48);
  assert.equal(tilePxFor(20, 40, 22), 24);
  assert.equal(tilePxFor(70, 100, 100), 48);
  assert.equal(tilePxFor(41, 200, 200), 32);
  assert.equal(tilePxFor(4, 1, 1), 8);
});

test('the first bytes tell the type', async () => {
  const image = paint(4, 4, () => RED);
  for (const data of [await image.png().toBuffer(), await image.jpeg().toBuffer(), await image.webp().toBuffer()]) {
    assert.ok(looksLikePicture(data.subarray(0, 12)));
  }
  assert.ok(!looksLikePicture(await image.gif().toBuffer()));
  assert.ok(!looksLikePicture(Buffer.from('RIFF1234WAVE')));
  assert.ok(!looksLikePicture(Buffer.alloc(0)));
});

test('prepares PNG, JPEG and WebP, and keeps the source and the original bytes', async (t) => {
  const { dir, data, images } = await setUp(t);
  const image = paint(300, 200, (x) => (x < 150 ? RED : BLUE));
  for (const bytes of [await image.png().toBuffer(), await image.jpeg().toBuffer(), await image.webp({ lossless: true }).toBuffer()]) {
    const source = await writeIn(dir, 'source', bytes);
    const picture = await images.prepare(source);
    assert.deepEqual([picture.widthPx, picture.heightPx], [300, 200]);
    const home = join(data, 'pictures', picture.pictureId);
    assert.deepEqual((await readdir(home)).sort(), ['original', 'picture.jpg', 'thumb.jpg']);
    assert.deepEqual(await readFile(join(home, 'original')), bytes);
    assert.deepEqual(await readFile(source), bytes);
    const large = await images.read(picture.pictureId, 'picture.jpg');
    const thumb = await images.read(picture.pictureId, 'thumb.jpg');
    assert.ok(large && thumb);
    near((await pixels(large)).at(10, 10), RED);
    assert.deepEqual([(await pixels(thumb)).w, (await pixels(thumb)).h], [160, 107]);
    if (process.platform !== 'win32') {
      assert.equal((await stat(home)).mode & 0o777, 0o700);
      for (const file of await readdir(home)) assert.equal((await stat(join(home, file))).mode & 0o077, 0, file);
    }
  }
  assert.deepEqual(await readdir(join(data, 'tmp')), []);
});

test('large pictures are shrunk to 4096, and the grid is scaled back to the original', async (t) => {
  const { dir, images } = await setUp(t);
  const grid = whole(4096, 819, 100, 20);
  const source = await writeIn(dir, 'a.png', await paint(8000, 1600, (x) => (Math.floor(x / 80) % 2 ? RED : BLUE)).png().toBuffer());
  const picture = await images.prepare(source);
  assert.deepEqual([picture.widthPx, picture.heightPx], [4096, 819]);
  const { gridId, tilePx } = await images.cut(picture, grid);
  assert.equal(tilePx, 48); // from the 80 px squares of the original, not the 41 px of picture.jpg
  const tile = await pixels(await images.cleanTile(picture.pictureId, gridId, 12));
  assert.deepEqual([tile.w, tile.h], [4 * 48, 8 * 48]); // the last column of tiles is narrower
  for (let square = 0; square < 4; square += 1) {
    for (const x of [0, 24, 47]) near(tile.at(square * 48 + x, 5), square % 2 ? RED : BLUE, `square ${square}, ${x}`);
  }
});

test('the rotation of a JPEG is applied, and no metadata is kept', async (t) => {
  const { dir, images } = await setUp(t);
  // Stored lying down with red on the left. Orientation 6 turns it upright with red at the top.
  const jpeg = await paint(400, 200, (x) => (x < 200 ? RED : BLUE)).jpeg({ quality: 95, progressive: true })
    .withExif({ IFD0: { Copyright: 'MARKER-WORD' }, IFD3: { GPSLatitudeRef: 'N' } })
    .withMetadata({ orientation: 6 }).toBuffer();
  assert.ok(jpeg.includes('MARKER-WORD'));
  const picture = await images.prepare(await writeIn(dir, 'a.jpg', jpeg));
  assert.deepEqual([picture.widthPx, picture.heightPx], [200, 400]);
  const { gridId } = await images.cut(picture, whole(200, 400, 4, 8));
  const files = [
    await images.read(picture.pictureId, 'picture.jpg'), await images.read(picture.pictureId, 'thumb.jpg'),
    await images.cleanTile(picture.pictureId, gridId, 0),
  ];
  for (const file of files) {
    assert.ok(file && !file.includes('MARKER-WORD'));
    const { exif, icc, xmp, iptc, orientation, width, height } = await sharp(file).metadata();
    assert.deepEqual([exif, icc, xmp, iptc, orientation], [undefined, undefined, undefined, undefined, undefined]);
    const image = await pixels(file);
    near(image.at(width >> 1, 5), RED, 'top');
    near(image.at(width >> 1, height - 5), BLUE, 'bottom');
  }
});

test('transparent parts and parts outside the picture are black, and odd kinds of PNG work', async (t) => {
  const { dir, images } = await setUp(t);
  const clear = await sharp({ create: { width: 95, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
  const grey = await sharp(Buffer.alloc(95 * 100, 200), { raw: { width: 95, height: 100, channels: 1 } })
    .toColourspace('b-w').png().toBuffer();
  const deep = await paint(95, 100, () => RED).toColourspace('rgb16').png({ progressive: true }).toBuffer();
  assert.equal((await sharp(deep).metadata()).depth, 'ushort');
  // The last column hangs over the right edge by half a square.
  const grid: Grid = { x0: 0, y0: 0, cellW: 10, cellH: 10, cols: 10, rows: 10 };
  for (const [bytes, colour] of [[clear, [0, 0, 0]], [grey, [200, 200, 200]], [deep, RED]] as const) {
    const picture = await images.prepare(await writeIn(dir, 'a.png', bytes));
    const { gridId, tilePx } = await images.cut(picture, grid);
    assert.equal(tilePx, 16);
    const tile = await pixels(await images.cleanTile(picture.pictureId, gridId, 1));
    near(tile.at(16 + 3, 40), colour);
    near(tile.at(16 + 13, 40), [0, 0, 0], 'outside');
  }
});

test('squares do not mix, whatever the size of a square', async (t) => {
  const { dir, images } = await setUp(t);
  const colourOf = (col: number, row: number): Colour =>
    [(col * 97) % 200 + 20, (row * 61) % 200 + 20, ((col + row) * 43) % 200 + 20];
  const grids: Grid[] = [
    { x0: 0, y0: 0, cellW: 10, cellH: 10, cols: 30, rows: 20 }, // enlarged
    { x0: -3.3, y0: 2.4, cellW: 31.37, cellH: 29.81, cols: 10, rows: 7 },
    { x0: 4.9, y0: -0.5, cellW: 73.8, cellH: 66.6, cols: 4, rows: 3 }, // shrunk
  ];
  for (const grid of grids) {
    const at = (x: number, y: number): Colour => {
      const { col, row } = squareOf(grid, x, y);
      return colourOf(col, row);
    };
    const picture = await images.prepare(await writeIn(dir, 'a.png', await paint(300, 200, at).png().toBuffer()));
    const { gridId, tilePx } = await images.cut(picture, grid);
    const tile = await pixels(await images.cleanTile(picture.pictureId, gridId, 0));
    for (let row = 0; row < Math.min(8, grid.rows - 1); row += 1) {
      for (let col = 1; col < Math.min(8, grid.cols - 1); col += 1) {
        if (row === 0 && grid.y0 < 0) continue; // partly outside the picture
        for (const [x, y] of [[0, 0], [tilePx - 1, 0], [0, tilePx - 1], [tilePx - 1, tilePx - 1]] as const) {
          near(tile.at(col * tilePx + x, row * tilePx + y), colourOf(col, row), `${grid.cellW}: ${col},${row}`, 6);
        }
      }
    }
  }
});

test('refuses what is not a usable picture, and leaves no files', async (t) => {
  const { dir, data, images } = await setUp(t);
  const before = await filesIn(data);
  const image = paint(600, 400, (x, y) => [(x * y) % 256, (x * 7) % 256, (y * 13) % 256]);
  const png = await image.png().toBuffer();
  const jpeg = await image.jpeg().toBuffer();
  const wide = await sharp({ create: { width: 12001, height: 10, channels: 3, background: 'red' } }).png().toBuffer();
  const big = await sharp({ create: { width: 10001, height: 10000, channels: 3, background: 'red' } }).png().toBuffer();
  const cases: [string, Buffer, ImageError, { w: number; h: number } | null][] = [
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 'not-a-picture', null],
    ['gif', await image.gif().toBuffer(), 'not-a-picture', null],
    ['text', Buffer.from('just some text'), 'not-a-picture', null],
    ['empty', Buffer.alloc(0), 'not-a-picture', null],
    ['cut png', png.subarray(0, png.length / 2), 'damaged', null],
    ['cut jpeg', jpeg.subarray(0, jpeg.length / 2), 'damaged', null],
    ['only a signature', Buffer.concat([png.subarray(0, 8), Buffer.alloc(100, 7)]), 'damaged', null],
    ['svg after a signature', Buffer.concat([png.subarray(0, 8), Buffer.from('<svg/>')]), 'damaged', null],
    ['wide', wide, 'too-many-pixels', { w: 12001, h: 10 }],
    ['big', big, 'too-many-pixels', { w: 10001, h: 10000 }],
  ];
  for (const [name, bytes, error, size] of cases) {
    const source = await writeIn(dir, 'a.png', bytes);
    await assert.rejects(images.prepare(source), (e: { size?: unknown }) => {
      assert.deepEqual(e.size, size, name);
      return code(error)(e);
    }, name);
    assert.deepEqual(await filesIn(data), before, name);
    assert.deepEqual(await readdir(join(data, 'pictures')), [], name);
  }
});

test('cancelling works while waiting and while running, and leaves no files', async (t) => {
  const { dir, data, images } = await setUp(t);
  const source = await writeIn(dir, 'a.png', await paint(3000, 3000, (x, y) => [x % 256, y % 256, (x ^ y) % 256]).png().toBuffer());
  const running = new AbortController();
  const queued = new AbortController();
  const first = images.prepare(source, running.signal);
  const second = images.prepare(source, queued.signal);
  queued.abort();
  await assert.rejects(second, code('cancelled'));
  await until(async () => (await readdir(join(data, 'tmp'))).length === 1, 'the first job');
  await new Promise((resolve) => setTimeout(resolve, 150));
  running.abort();
  await assert.rejects(first, code('cancelled'));
  await assert.rejects(images.prepare(source, AbortSignal.abort()), code('cancelled'));
  assert.deepEqual(await filesIn(data), []);

  const third = images.prepare(source);
  third.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await images.close();
  await assert.rejects(third, code('cancelled'));
  await assert.rejects(images.prepare(source), code('cancelled'));
  assert.deepEqual(await filesIn(data), []);
});

test('an abort just before the job starts no process', async (t) => {
  const { dir, data, images } = await setUp(t);
  const source = await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer());
  const gone = new AbortController();
  const chmod = t.mock.method(fs, 'chmod', async () => gone.abort()); // the last step before it
  const fork = t.mock.method(childProcess, 'fork');
  syncBuiltinESMExports();
  try {
    await assert.rejects(images.prepare(source, gone.signal), code('cancelled'));
  } finally {
    chmod.mock.restore();
    fork.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(chmod.mock.callCount(), 1);
  assert.equal(fork.mock.callCount(), 0);
  assert.deepEqual(await filesIn(data), []);
});

test('files that cannot be flushed in place are removed again', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, data, images } = await setUp(t);
  const source = await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer());
  const picture = await images.prepare(source);
  const before = await filesIn(data);
  const real = fs.open;
  const parents = [join(data, 'pictures'), join(data, 'pictures', picture.pictureId)];
  const open = t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) => (parents.includes(String(args[0]))
    ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO', syscall: 'open' }))
    : real(...args)));
  syncBuiltinESMExports();
  try {
    await assert.rejects(images.prepare(source), code('save-failed'));
    await assert.rejects(images.cut(picture, whole(40, 40, 4, 4)), code('save-failed'));
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await filesIn(data), before);
});

test('remove takes one grid, or the whole picture', async (t) => {
  const { dir, data, images } = await setUp(t);
  const picture = await images.prepare(await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer()));
  const before = await filesIn(data);
  const { gridId } = await images.cut(picture, whole(40, 40, 4, 4));
  await images.remove(picture.pictureId, gridId);
  assert.deepEqual(await filesIn(data), before);
  await images.remove(picture.pictureId);
  assert.deepEqual(await readdir(join(data, 'pictures')), []);
});

test('a full disk is refused before the job', async (t) => {
  const { dir, data, images } = await setUp(t);
  const source = await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer());
  const picture = await images.prepare(source);
  const before = await filesIn(data);
  const real = await fs.statfs(dir);
  const mocked = t.mock.method(fs, 'statfs', async () => ({ ...real, bavail: 1000, bsize: 4096 }));
  syncBuiltinESMExports();
  try {
    await assert.rejects(images.prepare(source), code('save-failed'));
    await assert.rejects(images.cut(picture, whole(40, 40, 4, 4)), code('save-failed'));
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await filesIn(data), before);
});

test('a disk error while keeping the files is save-failed, and leaves no files', async (t) => {
  const { dir, data, images } = await setUp(t);
  const source = await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer());
  await rm(join(data, 'pictures'), { recursive: true });
  await writeIn(data, 'pictures', 'in the way');
  await assert.rejects(images.prepare(source), code('save-failed'));
  assert.deepEqual(await filesIn(data), ['pictures']);
});

test('a bad grid, bad ids and bad tile numbers are refused', async (t) => {
  const { dir, images } = await setUp(t);
  const picture = await images.prepare(await writeIn(dir, 'a.png', await paint(40, 40, () => RED).png().toBuffer()));
  const { pictureId } = picture;
  await assert.rejects(images.cut(picture, { ...whole(40, 40, 4, 4), cols: 100_000 }), /cannot be cut/);
  await assert.rejects(images.cut({ ...picture, pictureId: '../../../../../../etc' }, whole(40, 40, 4, 4)), /cannot be cut/);
  const { gridId } = await images.cut(picture, whole(40, 40, 4, 4));
  await writeIn(dir, 'picture.jpg', 'secret');
  for (const bad of ['', '..', '../..', `../pictures/${pictureId}`, `${pictureId}/`, `${pictureId}\n`, 'a'.repeat(21), `${'a'.repeat(21)}.`]) {
    assert.equal(await images.read(bad, 'picture.jpg'), null, bad);
    await assert.rejects(images.cleanTile(bad, gridId, 0), /Not a picture id/);
    await assert.rejects(images.cleanTile(pictureId, bad, 0), /Not a picture id/);
    await assert.rejects(images.remove(bad), /Not a picture id/);
    await assert.rejects(images.remove(pictureId, bad), /Not a picture id/);
  }
  assert.equal(await images.read(newPictureId(), 'picture.jpg'), null);
  for (const index of [-1, 1, 0.5, NaN, 1e9]) await assert.rejects(images.cleanTile(pictureId, gridId, index), /No such tile/);
});

test('data/tmp is emptied at the start without following a link', async (t) => {
  const dir = await tempDir(t);
  const outside = join(dir, 'outside');
  await mkdir(join(dir, 'data', 'tmp'), { recursive: true });
  await mkdir(outside);
  await writeIn(outside, 'mine.txt', 'x');
  await writeIn(join(dir, 'data', 'tmp'), 'old.upload', 'x');
  await symlink(outside, join(dir, 'data', 'tmp', 'link'));
  createImages(join(dir, 'data'));
  assert.deepEqual(await readdir(join(dir, 'data', 'tmp')), []);
  assert.deepEqual(await readdir(outside), ['mine.txt']);
});

test('the sweep removes only our own files that nothing names, and follows no links', async (t) => {
  const { dir, data, images } = await setUp(t);
  const pictures = join(data, 'pictures');
  const [kept, old, oldWithNote, linked, grid, oldGrid] = Array.from({ length: 6 }, newPictureId) as [string, string, string, string, string, string];
  for (const id of [kept, old, oldWithNote]) {
    await mkdir(join(pictures, id));
    for (const name of ['original', 'picture.jpg', 'thumb.jpg', `${grid}.tiles`, `${oldGrid}.tiles`]) await writeIn(join(pictures, id), name, 'x');
  }
  await writeIn(join(pictures, kept), 'notes.txt', 'x');
  await writeIn(join(pictures, oldWithNote), 'notes.txt', 'x');
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeIn(outside, 'original', 'x');
  await symlink(outside, join(pictures, linked));
  const linkedGrid = `${newPictureId()}.tiles`;
  await symlink(join(outside, 'original'), join(pictures, kept, linkedGrid));
  await mkdir(join(pictures, 'my-folder'));
  await writeIn(join(pictures, 'my-folder'), 'original', 'x');
  await writeIn(pictures, 'readme.txt', 'x');

  await images.sweep({ pictureIds: new Set([kept]), gridIds: new Set([grid]) });
  assert.deepEqual(await filesIn(pictures), [
    ...['original', 'picture.jpg', 'thumb.jpg', `${grid}.tiles`, 'notes.txt', linkedGrid].map((n) => join(kept, n)),
    join(oldWithNote, 'notes.txt'), join('my-folder', 'original'), 'readme.txt', linked,
  ].sort());
  assert.deepEqual(await readdir(outside), ['original']);
  await assert.rejects(stat(join(pictures, old)), { code: 'ENOENT' });
});
