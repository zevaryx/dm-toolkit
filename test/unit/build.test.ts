import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { buildWeb } from '../../scripts/build.ts';

async function project(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dmtk-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const page of ['dm', 'table', 'player']) {
    const dir = join(root, 'src', 'web', page);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.html'), `<p>${page}</p>`);
    await writeFile(join(dir, 'style.css'), 'p {}');
    await writeFile(
      join(dir, 'main.ts'),
      'declare const __BUILD__: string;\nconsole.log(__BUILD__);\n',
    );
  }
  return root;
}

test('writes the pages with the same hash in build.txt and each bundle', async (t) => {
  const root = await project(t);
  const out = (file: string): Promise<string> => readFile(join(root, 'dist', 'web', file), 'utf8');
  const id = await buildWeb(root);
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(await out('build.txt'), id);
  for (const page of ['dm', 'table', 'player']) {
    assert.ok((await out(`${page}.js`)).includes(`"${id}"`));
    assert.equal(await out(`${page}.html`), `<p>${page}</p>`);
    assert.equal(await out(`${page}.css`), 'p {}');
  }
  assert.equal(await buildWeb(root), id);
  await writeFile(join(root, 'src', 'web', 'table', 'style.css'), 'p { color: red }');
  assert.notEqual(await buildWeb(root), id);
});

test('joins every stylesheet of a page in name order', async (t) => {
  const root = await project(t);
  const dm = join(root, 'src', 'web', 'dm');
  const out = (file: string): Promise<string> => readFile(join(root, 'dist', 'web', file), 'utf8');
  await writeFile(join(dm, 'panels.css'), 'b {}');
  await writeFile(join(dm, 'a.css'), 'a {}');
  await writeFile(join(dm, 'notes.txt'), 'not a stylesheet');
  const id = await buildWeb(root);
  assert.equal(await out('dm.css'), 'a {}\nb {}\np {}');
  assert.equal(await out('table.css'), 'p {}');
  await writeFile(join(dm, 'panels.css'), 'b { color: red }');
  assert.notEqual(await buildWeb(root), id);
});

test('names every missing page file', async (t) => {
  const root = await project(t);
  await rm(join(root, 'src', 'web', 'table'), { recursive: true });
  await assert.rejects(buildWeb(root), /Missing files[\s\S]*index\.html[\s\S]*main\.ts[\s\S]*style\.css/);
});
