import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { publicAnswer } from '../../src/server/public-door.ts';

const FOLDER = new URL('../../src/server/', import.meta.url);
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'];
const OPEN = new Set([
  ...['/', '/web/dm.js', '/web/dm.css', '/api/session'].flatMap((path) => [`GET ${path}`, `HEAD ${path}`]),
  'POST /api/join', 'POST /api/signout', 'POST /api/setup',
]);

/** Every text in the server that looks like a path, so that a new route is tried too. */
async function allPaths(): Promise<string[]> {
  const found = new Set<string>();
  for (const name of await readdir(FOLDER)) {
    const source = await readFile(new URL(name, FOLDER), 'utf8');
    for (const [, path = ''] of source.matchAll(/['"`](\/[a-z][\w/.-]*|\/)['"`$]/g)) found.add(path);
  }
  for (const page of ['dm', 'table', 'phone', 'player']) for (const type of ['js', 'css']) found.add(`/web/${page}.${type}`);
  const id = 'a'.repeat(22);
  for (const path of ['/tiles/', '/handout/', '/sound/', '/pictures/', '/api/notes/map/']) found.add(path + id);
  return [...found];
}

test('without a sign-in only the sign-in page answers, whatever the path', async () => {
  const paths = await allPaths();
  for (const known of ['/table', '/play', '/api/maps', '/api/sounds', '/api/handouts', '/api/password', '/api/confirm', '/api/welcome', '/tiles/']) {
    assert.ok(paths.includes(known), `the search missed ${known}`);
  }
  for (const path of [...paths, '/unknown', '', '//', '/api/Session', '/TABLE', '/%74able', '/web/%64m.js', '/api/session/', 'http://dnd.example.com/']) {
    for (const method of METHODS) {
      const expected = path === '/table' || path === '/play' ? 'home-only' : OPEN.has(`${method} ${path}`) ? 'pass' : 'signed-out';
      assert.equal(publicAnswer({ method, path, signedIn: false }), expected, `${method} ${path}`);
    }
  }
});

test('a signed-in DM gets everything but what belongs to tables and phones', () => {
  const answer = (path: string, method = 'GET'): string => publicAnswer({ method, path, signedIn: true });
  for (const path of ['/web/table.js', '/web/table.css', '/web/phone.js', '/web/phone.css', '/api/table', '/api/play', '/tiles/x', '/handout/x']) {
    assert.equal(answer(path), 'not-found', path);
    assert.equal(answer(path, 'POST'), 'not-found', path);
  }
  for (const path of ['/table', '/play']) assert.equal(answer(path), 'home-only', path);
  for (const path of ['/', '/api/maps', '/api/handouts', '/api/password', '/api/confirm', '/pictures/x/thumb.jpg', '/art/orc.svg', '/sound/x', '/later']) {
    assert.equal(answer(path), 'pass', path);
  }
});
