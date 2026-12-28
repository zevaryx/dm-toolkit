/** The welcome of a new install: who sees it, and for how long. */
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { atHome, sessionOf, start } from './access-rig.ts';
import { join6, tempDir } from './helpers.ts';
import type { TestApp } from './helpers.ts';

async function isWelcome(app: TestApp, cookie: string): Promise<boolean> {
  const session = await sessionOf(atHome(app.port), cookie);
  assert.ok(session.signedIn);
  return session.welcome;
}

test('a new folder: until it is closed on any device, also after a restart, and then never', async (t) => {
  const dir = await tempDir(t);
  const app = await start(t, { version: '1.2.0', install: 'installed' }, dir);
  const cookie = await join6(app.port);
  assert.equal(await isWelcome(app, cookie), true);
  const session = await sessionOf(atHome(app.port), cookie);
  assert.ok(session.signedIn);
  assert.deepEqual([session.version, session.install], ['1.2.0', 'installed']);
  await app.close();

  const again = await start(t, {}, dir);
  assert.equal(await isWelcome(again, cookie), true, 'still');
  const home = atHome(again.port);
  assert.equal((await home('POST', '/api/welcome', { body: {} })).status, 401);
  assert.equal((await home('GET', '/api/welcome', { cookie })).status, 405);
  assert.equal(await isWelcome(again, cookie), true);
  for (let i = 0; i < 2; i += 1) assert.equal((await home('POST', '/api/welcome', { cookie, body: {} })).status, 200, 'twice is fine');
  assert.equal(await isWelcome(again, await join6(again.port)), false, 'for all devices');
  await again.close();
  assert.ok(!(await readdir(again.dataDir)).includes('first-run'));
  assert.equal(await isWelcome(await start(t, {}, dir), cookie), false);
});

test('older data never gets it: a campaign, or only the state of phase 1, even a damaged one', async (t) => {
  const old = '{"version":1,"tokens":[{"id":"token-1","col":19,"row":10}],"fit":null,"lastTest":null}';
  for (const state of [old, 'damaged']) {
    const dir = await tempDir(t);
    await mkdir(join(dir, 'data'));
    await writeFile(join(dir, 'data', 'state.json'), state);
    const app = await start(t, {}, dir);
    assert.equal(await isWelcome(app, await join6(app.port)), false, state);
  }
});
