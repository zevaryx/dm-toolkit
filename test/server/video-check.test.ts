import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVideoChecker } from '../../src/server/video-check.ts';

const ID = 'M7lc1UVf-VE';

test('the status decides, and nothing else is asked', async () => {
  const asked: { url: string; redirect: unknown; headers: unknown }[] = [];
  const verdict = (status: number): Promise<string> => createVideoChecker(async (url, init) => {
    asked.push({ url: String(url), redirect: init?.redirect, headers: init?.headers });
    return new Response(status === 204 || status === 302 ? null : 'a body', { status });
  }).check(ID);
  for (const [status, expected] of [
    [200, 'ok'], [401, 'no-embed'], [400, 'gone'], [403, 'gone'], [404, 'gone'], [302, 'unknown'], [429, 'unknown'], [500, 'unknown'],
  ] as const) assert.equal(await verdict(status), expected, String(status));
  assert.deepEqual(asked[0], {
    url: `https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${ID}`,
    redirect: 'manual', headers: undefined,
  });
});

test('no internet and closing give no verdict, and checks run one at a time', async () => {
  const offline = createVideoChecker(() => Promise.reject(new TypeError('fetch failed')));
  assert.equal(await offline.check(ID), 'unknown');
  let running = 0;
  let most = 0;
  const slow = createVideoChecker(async (_url, init) => {
    running += 1;
    most = Math.max(most, running);
    const signal = init?.signal;
    if (!signal?.aborted) await new Promise((resolve) => signal?.addEventListener('abort', resolve));
    running -= 1;
    throw signal?.reason;
  });
  const both = [slow.check(ID), slow.check(ID)];
  await new Promise((resolve) => setImmediate(resolve));
  slow.close();
  assert.deepEqual(await Promise.all(both), ['unknown', 'unknown']);
  assert.equal(most, 1);
});
