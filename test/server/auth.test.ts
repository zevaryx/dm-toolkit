import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { createAuth, newJoinCode } from '../../src/server/auth.ts';
import type { Auth, JoinAttempt, JoinResult } from '../../src/server/auth.ts';

const CODE = '918273';
const DAY = 86_400_000;

function attempt(auth: Auth, o: Partial<JoinAttempt> = {}): JoinResult {
  return auth.join({ address: '192.168.1.31', own: false, code: '000000', remember: true, secure: false, ...o });
}
function signIn(auth: Auth, o: Partial<JoinAttempt> = {}): string {
  const result = attempt(auth, { code: CODE, ...o });
  assert.ok(result.ok);
  return result.cookie;
}
const pair = (cookie: string): string => cookie.split(';')[0] ?? '';
const wrong = { ok: false, error: 'wrong-code' };
const locked = (retryAfterSec: number): object => ({ ok: false, error: 'locked', retryAfterSec });

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T12:00:00Z') });
});

test('join codes are 6 digits', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newJoinCode(), /^[0-9]{6}$/);
});

test('five wrong tries lock one address for 60 s, even with the right code', () => {
  const auth = createAuth(CODE, null);
  for (let i = 0; i < 4; i += 1) assert.deepEqual(attempt(auth), wrong);
  assert.deepEqual(attempt(auth), locked(60));
  mock.timers.tick(30_500);
  assert.deepEqual(attempt(auth, { code: CODE }), locked(30));
  assert.ok(attempt(auth, { code: CODE, address: '192.168.1.32' }).ok, 'others may join');
  mock.timers.tick(29_500);
  assert.ok(attempt(auth, { code: CODE }).ok);
});

test('wrong tries older than 60 s do not count', () => {
  const auth = createAuth(CODE, null);
  for (let i = 0; i < 12; i += 1) {
    assert.deepEqual(attempt(auth), wrong);
    mock.timers.tick(16_000);
  }
});

test('codes of the wrong shape are wrong tries', () => {
  const auth = createAuth(CODE, null);
  for (const code of ['91827', '918273 ', 918273, null]) assert.deepEqual(attempt(auth, { code }), wrong);
  assert.deepEqual(attempt(auth, { code: undefined }), locked(60));
});

test('more than 30 wrong tries in total lock everyone but the DM\'s computer', () => {
  const auth = createAuth(CODE, null);
  for (let i = 0; i < 30; i += 1) {
    assert.deepEqual(attempt(auth, { address: `192.168.1.${100 + i}` }), wrong);
  }
  assert.ok(attempt(auth, { code: CODE, address: '192.168.1.50' }).ok, '30 is not too many');
  assert.deepEqual(attempt(auth, { address: '192.168.1.200' }), locked(60));
  assert.deepEqual(attempt(auth, { code: CODE, address: '192.168.1.50' }), locked(60));
  assert.ok(attempt(auth, { code: CODE, address: '127.0.0.1', own: true }).ok);
  mock.timers.tick(60_000);
  assert.ok(attempt(auth, { code: CODE, address: '192.168.1.50' }).ok);
});

test('cookies: names, flags and lifetime', () => {
  const auth = createAuth(CODE, null);
  const plain = signIn(auth);
  assert.match(plain, /^dmtk=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=34560000$/);
  assert.doesNotMatch(signIn(auth, { remember: false }), /Max-Age|Expires/);
  const secure = signIn(auth, { secure: true });
  assert.match(secure, /^__Host-dmtk=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=/);

  assert.ok('id' in auth.check(`other=1; ${pair(plain)}`, false));
  assert.ok('id' in auth.check(pair(secure), true));
  assert.deepEqual(auth.check(undefined, false), { reason: 'none' });
  assert.deepEqual(auth.check(pair(plain), true), { reason: 'none' });
  // The right credential under the other listener's name is still refused.
  assert.deepEqual(auth.check(pair(secure).replace('__Host-dmtk', 'dmtk'), false), { reason: 'expired' });
  assert.deepEqual(auth.check('dmtk=nonsense', false), { reason: 'expired' });
  assert.deepEqual(auth.check('dmtk=', false), { reason: 'expired' });
});

test('credentials expire after 180 days', () => {
  const auth = createAuth(CODE, null);
  const cookie = pair(signIn(auth));
  const device = auth.check(cookie, false);
  assert.ok('id' in device);
  mock.timers.tick(180 * DAY - 1);
  assert.ok(auth.isActive(device.id));
  mock.timers.tick(1);
  assert.deepEqual(auth.check(cookie, false), { reason: 'expired' });
  assert.ok(!auth.isActive(device.id));
  assert.deepEqual(auth.toFile().devices, []);
});

test('only hashes of remembered devices go to the file, and they work after a restart', () => {
  const auth = createAuth(CODE, null);
  const kept = pair(signIn(auth, { secure: true }));
  const session = pair(signIn(auth, { remember: false }));
  const file = auth.toFile();
  assert.equal(file.devices.length, 1);
  assert.equal(file.devices[0]?.secure, true);
  assert.ok(!JSON.stringify(file).includes(kept.split('=')[1] ?? ''));

  const restarted = createAuth('111111', file);
  assert.ok('id' in restarted.check(kept, true));
  assert.deepEqual(restarted.check(session, false), { reason: 'expired' });
});

test('cookies that another port has added do not hide the sign-in, within limits', () => {
  const auth = createAuth(CODE, null);
  const joined = auth.join({ address: 'x', own: true, code: CODE, remember: false, secure: false });
  assert.ok(joined.ok);
  const cookie = joined.cookie.split(';')[0] ?? '';
  const junk = (count: number): string => Array.from({ length: count }, () => `dmtk=${'x'.repeat(43)}`).join('; ');
  assert.ok('id' in auth.check(`dmtk=; ${junk(8)}; ${cookie}`, false));
  assert.ok('id' in auth.check(`${cookie}; ${junk(20)}`, false));
  assert.deepEqual(auth.check(`${junk(10)}; ${cookie}`, false), { reason: 'expired' });
});
