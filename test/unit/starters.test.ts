import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { tokenSvgs } from '../../assets/make-starters.ts';
import { STARTER_MAPS, STARTER_TOKENS } from '../../src/shared/starters.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const mapFile = (id: string): string => join(root, 'assets', 'maps', `${id}.png`);
const tokenFile = (id: string): string => join(root, 'assets', 'tokens', `${id}.svg`);

test('starter ids are unique and safe to use as file names', () => {
  for (const list of [STARTER_MAPS, STARTER_TOKENS]) {
    const ids = list.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)*$/);
  }
});

test('every starter map is a PNG of 50 px a square, under 3 MB', async () => {
  for (const { id, cols, rows } of STARTER_MAPS) {
    const data = await readFile(mapFile(id));
    const { format, width, height } = await sharp(data).metadata();
    assert.deepEqual({ format, width, height }, { format: 'png', width: cols * 50, height: rows * 50 }, id);
    assert.ok(data.length < 3 * 1024 * 1024, `${id} is ${data.length} bytes`);
  }
});

test('no token picture is left without a list entry', async () => {
  const files = await readdir(join(root, 'assets', 'tokens'));
  assert.deepEqual(files.sort(), STARTER_TOKENS.map(({ id }) => `${id}.svg`).sort());
});

test('token pictures are small, plain SVG with nothing that runs or loads', async () => {
  for (const { id } of STARTER_TOKENS) {
    const svg = await readFile(tokenFile(id), 'utf8');
    assert.ok(Buffer.byteLength(svg) < 6 * 1024, `${id} is too large`);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100"/, id);
    assert.doesNotMatch(
      svg,
      /<(style|script|text|image|use|foreignObject|font|a)\b|<!|<\?|\b(href|style|class|font-family)\s*=|\son\w+\s*=|url\(|data:|@import|NaN|undefined/i,
      id,
    );
    await sharp(Buffer.from(svg)).png().toBuffer();
  }
});

test('the committed token pictures are what the script draws, every time', async () => {
  const first = tokenSvgs();
  assert.deepEqual(tokenSvgs(), first);
  for (const [id, svg] of first) assert.equal(await readFile(tokenFile(id), 'utf8'), svg, id);
});

test('running the script writes the same files and leaves the sample map alone', async (t) => {
  // A copy of the project layout, so that the run cannot change the real files.
  const copy = await mkdtemp(join(tmpdir(), 'starters-'));
  t.after(() => rm(copy, { recursive: true, force: true }));
  await mkdir(join(copy, 'assets'));
  await mkdir(join(copy, 'src', 'shared'), { recursive: true });
  for (const file of ['assets/make-starters.ts', 'src/shared/starters.ts', 'package.json']) {
    await copyFile(join(root, file), join(copy, file));
  }
  await symlink(join(root, 'node_modules'), join(copy, 'node_modules'), 'junction');
  await promisify(execFile)(process.execPath, [join(copy, 'assets', 'make-starters.ts')]);

  for (const { id } of STARTER_TOKENS) {
    assert.equal(await readFile(join(copy, 'assets', 'tokens', `${id}.svg`), 'utf8'), await readFile(tokenFile(id), 'utf8'), id);
  }
  const drawn = STARTER_MAPS.map(({ id }) => `${id}.png`).filter((name) => name !== 'sample.png');
  assert.deepEqual((await readdir(join(copy, 'assets', 'maps'))).sort(), drawn.sort());
});
