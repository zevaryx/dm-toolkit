/** Bundles the three pages into dist/web and writes the build hash. */
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const PAGES = ['dm', 'table', 'player'] as const;
const SOURCES = ['index.html', 'main.ts', 'style.css'] as const;

async function bundle(entry: string, buildId: string): Promise<Uint8Array> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    charset: 'utf8',
    define: { __BUILD__: JSON.stringify(buildId) },
    logLevel: 'silent',
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error(`esbuild produced no output for ${entry}`);
  return output.contents;
}

/** Every stylesheet in the page's folder, joined in name order. */
async function styles(folder: string): Promise<Buffer> {
  const names = (await readdir(folder)).filter((name) => name.endsWith('.css')).sort();
  const parts = await Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')));
  return Buffer.from(parts.join('\n'));
}

/** Builds `<root>/src/web/{dm,table,player}` into `<root>/dist/web` and returns the build hash. */
export async function buildWeb(root: string): Promise<string> {
  const source = (page: string, file: string): string => join(root, 'src', 'web', page, file);
  const missing = PAGES.flatMap((page) => SOURCES.map((file) => source(page, file))).filter(
    (path) => !existsSync(path),
  );
  if (missing.length > 0) {
    throw new Error(`Cannot build the pages. Missing files:\n  ${missing.join('\n  ')}`);
  }

  // The hash covers the output built with an empty id, so it can then be put into the bundle.
  const hash = createHash('sha256');
  const pages = await Promise.all(
    PAGES.map(async (page) => ({
      page,
      html: await readFile(source(page, 'index.html')),
      css: await styles(join(root, 'src', 'web', page)),
      unstamped: await bundle(source(page, 'main.ts'), ''),
    })),
  );
  for (const { page, html, css, unstamped } of pages) {
    for (const [name, content] of [['html', html], ['css', css], ['js', unstamped]] as const) {
      // Name and length keep different file sets from hashing alike.
      hash.update(`${page}.${name}:${content.length}:`).update(content);
    }
  }
  const buildId = hash.digest('hex').slice(0, 16);

  const scripts = await Promise.all(
    pages.map(({ page }) => bundle(source(page, 'main.ts'), buildId)),
  );
  const out = join(root, 'dist', 'web');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await Promise.all(
    pages.flatMap(({ page, html, css }, i) => [
      writeFile(join(out, `${page}.html`), html),
      writeFile(join(out, `${page}.css`), css),
      writeFile(join(out, `${page}.js`), scripts[i] ?? ''),
    ]),
  );
  await writeFile(join(out, 'build.txt'), buildId);
  return buildId;
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  try {
    await buildWeb(fileURLToPath(new URL('..', import.meta.url)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
