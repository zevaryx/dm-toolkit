/** Who a phone is, and which table may move: the rules without a session (docs/design/phase-5.md, sections 5 to 9). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Refused } from '../../src/server/campaign.ts';
import { createPhones, newPhoneKey } from '../../src/server/phones.ts';
import type { AdmitResult, Character, Phones } from '../../src/server/phones.ts';
import type { PhoneRecord } from '../../src/server/store.ts';
import { createTablePass } from '../../src/server/table-pass.ts';
import type { ErrorCode } from '../../src/shared/protocol.ts';

const KEY = 'KEYFGH23';
const DAY = 86_400_000;

interface Rig {
  phones: Phones; characters: Character[]; skip(ms: number): void;
  admit(o?: { address?: string; own?: boolean; key?: unknown; cookies?: string; userAgent?: string }): AdmitResult;
  /** A connected guest. Every one has an address of its own, unless it is given. */
  join(address?: string, own?: boolean): string;
  /** The id of this name on the phone's list. */
  pick(phone: string, name: string): string;
  ask(phone: string, name: string): string;
  approve(phone: string, name: string): void;
}

function rig(saved: PhoneRecord[] = [], names = ['Kira', 'Tom', 'Ada']): Rig {
  let now = 1000;
  let next = 1;
  const characters = names.map((name): Character => ({ id: `t-${name}`, name, art: 'fighter', shown: true, known: false }));
  const phones = createPhones({ saved, seen: false, key: KEY, now: () => now, characters: () => characters });
  const r: Rig = {
    phones, characters, skip: (ms) => void (now += ms),
    admit: (o = {}) => phones.admit({
      cookies: o.cookies, secure: false, address: o.address ?? '10.0.0.1', own: o.own ?? false,
      key: 'key' in o ? o.key : KEY, userAgent: o.userAgent,
    }),
    join(address = `10.0.1.${next++}`, own = false) {
      const result = r.admit({ address, own });
      assert.ok(result.ok && result.cookie);
      const id = phones.check(cookieOf(result), false) ?? assert.fail('the cookie is not known');
      phones.joined(id, address, own);
      return id;
    },
    pick: (phone, name) => phones.guest(phone).characters.find((c) => c.name === name)?.id ?? assert.fail(`${name} is not on the list`),
    ask(phone, name) {
      phones.ask(phone, r.pick(phone, name));
      return phones.dmPart().waiting.at(-1)?.id ?? assert.fail('nobody waits');
    },
    approve(phone, name) {
      const request = r.ask(phone, name);
      phones.approve(request, phones.dmPart().waiting.at(-1)?.current?.id ?? null).commit();
    },
  };
  return r;
}
const cookieOf = (result: AdmitResult): string => (result.ok ? result.cookie ?? '' : '').split(';')[0] ?? '';
const refuses = (work: () => unknown, code: ErrorCode): void =>
  assert.throws(work, (error) => error instanceof Refused && error.code === code, code);
const newsOf = (r: Rig, phone: string): string | null => {
  const { news } = r.phones.guest(phone);
  return news && `${news.kind} ${news.name}`;
};

const record = (o: Partial<PhoneRecord> = {}): PhoneRecord => ({
  id: 'p1', tokenHash: 'h1', secure: false, number: 47, device: 'iPhone', tokenId: 't-Kira',
  expiresAt: new Date(Date.now() + DAY).toISOString(), ...o,
});

// ---- The key

test('keys are 8 characters that cannot be mixed up, and differ', () => {
  const keys = Array.from({ length: 200 }, newPhoneKey);
  assert.ok(keys.every((key) => /^[ABCDEFGHJKMNPQRSTVWXYZ2-9]{8}$/.test(key)));
  assert.equal(new Set(keys).size, 200);
});

test('the right key gives a cookie; a known cookie needs no key', () => {
  const r = rig();
  const first = r.admit({ key: KEY });
  assert.ok(first.ok);
  assert.match(first.cookie ?? '', /^dmtk-player=[\w-]{43}; .*HttpOnly.*SameSite=Strict|^dmtk-player=[\w-]{43}; .*SameSite=Strict.*HttpOnly/);
  for (const key of ['wrong', null, 5]) assert.deepEqual(r.admit({ cookies: cookieOf(first), key }), { ok: true, cookie: null });
  assert.equal(r.phones.check(cookieOf(first), true), null, 'not over HTTPS');
  assert.equal(r.phones.check(cookieOf(first).replace('dmtk-player', 'dmtk'), false), null);
});

test('five wrong keys in a minute lock that address for a minute, and no other', () => {
  const r = rig();
  const wrong = { ok: false, error: 'wrong-key' };
  for (const key of [null, null, null, null, null, null]) assert.deepEqual(r.admit({ key }), wrong, 'no key is no guess');
  for (const key of ['', KEY.toLowerCase(), `${KEY}A`, 7]) assert.deepEqual(r.admit({ key }), wrong);
  r.skip(59_999);
  assert.deepEqual(r.admit({ key: 'x' }), { ok: false, error: 'locked', retryAfterSec: 60 });
  r.skip(30_000);
  assert.deepEqual(r.admit(), { ok: false, error: 'locked', retryAfterSec: 30 }, 'the right one does not help');
  assert.ok(r.admit({ address: '10.0.0.2' }).ok);
  r.skip(30_000);
  assert.ok(r.admit().ok);
  for (let i = 0; i < 4; i += 1) assert.deepEqual(r.admit({ key: 'x' }), wrong);
  r.skip(60_000);
  assert.deepEqual(r.admit({ key: 'x' }), wrong, 'the old ones are forgotten');
});

test('64 guests: the one away longest gives way, but none that is connected or waits', () => {
  const r = rig();
  const ids = Array.from({ length: 64 }, () => r.join());
  assert.deepEqual(r.admit(), { ok: false, error: 'full' });
  const [asks = '', first = '', second = ''] = ids;
  r.ask(asks, 'Kira');
  for (const id of [asks, first, second]) {
    r.phones.left(id);
    r.skip(1);
  }
  assert.ok(r.admit().ok);
  assert.deepEqual([asks, first, second].map(r.phones.isKnown), [true, false, true]);
});

test('an address with 8 idle guests loses its own oldest one, not those of others', () => {
  const r = rig();
  const other = r.join('10.0.0.1');
  r.phones.left(other);
  r.skip(1000);
  const mine = Array.from({ length: 8 }, () => {
    const id = r.join('10.0.0.7');
    r.phones.left(id);
    r.skip(1);
    return id;
  });
  const known = (): number => mine.filter((id) => r.phones.isKnown(id)).length;
  assert.equal(known(), 8);
  const next = r.join('10.0.0.7');
  assert.deepEqual([known(), r.phones.isKnown(mine[0] ?? '')], [7, false]);
  // One that is connected, or waits, is not idle.
  r.join('10.0.0.7');
  assert.equal(known(), 7);
  assert.ok(r.phones.isKnown(next));
  for (let i = 0; i < 70; i += 1) r.phones.left(r.join('10.0.0.7'));
  assert.ok(r.phones.isKnown(other), 'pushed out by one address');

  const laptop = Array.from({ length: 12 }, () => r.join('127.0.0.1', true));
  for (const id of laptop) r.phones.left(id);
  r.join('127.0.0.1', true);
  assert.ok(laptop.every((id) => r.phones.isKnown(id)));
});

test('a phone is described by a word from its browser', () => {
  const agents = {
    iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', iPad: 'Mozilla/5.0 (iPad; CPU OS 12_0)',
    Android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'Mac or iPad': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    Computer: 'Mozilla/5.0 (Windows NT 10.0)', none: '<b>nonsense</b>',
  };
  for (const [word, userAgent] of Object.entries(agents)) {
    const r = rig();
    const id = r.phones.check(cookieOf(r.admit({ userAgent })), false) ?? '';
    r.phones.joined(id, 'x', false);
    r.ask(id, 'Kira');
    assert.equal(r.phones.dmPart().waiting[0]?.device ?? 'none', word);
  }
});

// ---- The list

test('everyone who is not hidden is offered until players know somebody', () => {
  const r = rig();
  const [kira, tom, ada] = r.characters;
  assert.ok(kira && tom && ada);
  const phone = r.join();
  const names = (): string[] => {
    r.phones.tidy();
    const list = r.phones.guest(phone).characters.map((c) => c.name);
    const { offered, leftOut } = r.phones.dmPart();
    assert.deepEqual(offered, list);
    assert.equal(leftOut, r.characters.some((c) => c.shown && !list.includes(c.name)));
    return list;
  };
  assert.deepEqual(names(), ['Kira', 'Tom', 'Ada']);
  tom.shown = false;
  assert.deepEqual(names(), ['Kira', 'Ada']);
  tom.shown = true;
  kira.known = true;
  assert.deepEqual(names(), ['Kira']);
  // A new name in the dark is not known. That must not bring back the names of all others.
  kira.known = false;
  assert.deepEqual(names(), []);
  // The last one is deleted: a new party starts again.
  const party = r.characters.splice(0);
  assert.deepEqual(names(), []);
  assert.equal(r.phones.hasSeen(), false);
  r.characters.push(...party);
  assert.deepEqual(names(), ['Kira', 'Tom', 'Ada']);
  kira.known = true;
  assert.deepEqual(names(), ['Kira']);
  kira.known = false;
  assert.deepEqual(names(), []);
  r.phones.forgetSeen();
  assert.deepEqual(names(), ['Kira', 'Tom', 'Ada']);
  const ids = r.phones.guest(phone).characters.map((c) => c.id);
  assert.ok(ids.every((id) => !r.characters.some((c) => id.includes(c.id))), 'no private id');
  assert.deepEqual(r.phones.guest(r.join()).characters.map((c) => c.id), ids);
});

// ---- Asking

test('each check of player.ask', () => {
  const r = rig();
  const phone = r.join();
  refuses(() => r.phones.ask(phone, 't-Kira'), 'unknown-character');
  const request = r.ask(phone, 'Kira');
  const { asked } = r.phones.guest(phone);
  assert.equal(asked?.name, 'Kira');
  assert.ok(asked.phone >= 10 && asked.phone <= 99);
  assert.equal(r.ask(phone, 'Kira'), request, 'the same again changes nothing');
  const other = r.ask(phone, 'Tom');
  assert.notEqual(other, request);
  assert.equal(r.phones.dmPart().waiting.length, 1);
  refuses(() => r.phones.approve(request, null), 'cancelled');
  assert.equal(r.phones.guest(phone).asked?.phone, asked.phone, 'it keeps its number');
  r.phones.approve(other, null).commit();
  refuses(() => r.phones.ask(phone, 'x'), 'not-allowed');
});

test('eight may wait, and one for each address, unless that one is away', () => {
  const r = rig();
  const first = r.join('10.0.0.7');
  const request = r.ask(first, 'Kira');
  const beside = r.join('10.0.0.7');
  refuses(() => r.ask(beside, 'Tom'), 'limit');
  r.phones.left(first);
  r.ask(beside, 'Tom');
  refuses(() => r.phones.approve(request, null), 'cancelled');
  assert.equal(r.phones.guest(first).asked, null);
  const others = Array.from({ length: 7 }, () => r.join());
  for (const id of others) r.ask(id, 'Kira');
  refuses(() => r.ask(r.join(), 'Kira'), 'limit');
  r.ask(others[0] ?? '', 'Ada'); // one that waits may choose again
  assert.equal(r.phones.dmPart().waiting.at(-1)?.name, 'Ada', 'at the end of the queue');
  assert.equal(r.phones.dmPart().waiting.length, 8);
  assert.equal(new Set(r.phones.dmPart().waiting.map((w) => w.number)).size, 8);
});

test('after a refusal the phone and its address wait 30 s; on the laptop only the phone', () => {
  const r = rig();
  const phone = r.join('10.0.0.7');
  const old = r.join('10.0.0.7');
  r.phones.refuse(r.ask(phone, 'Kira'));
  assert.equal(newsOf(r, phone), 'refused Kira');
  assert.equal(r.phones.guest(phone).mayAskAt, 31_000);
  refuses(() => r.ask(phone, 'Tom'), 'wait');
  refuses(() => r.ask(old, 'Tom'), 'wait');
  assert.equal(r.phones.guest(old).mayAskAt, 31_000);
  const later = r.join('10.0.0.7');
  assert.equal(r.phones.guest(later).mayAskAt, 31_000);
  refuses(() => r.ask(later, 'Tom'), 'wait');
  // It changes its address: its own wait goes along.
  r.phones.joined(phone, '10.0.0.8', false);
  refuses(() => r.ask(phone, 'Tom'), 'wait');
  r.ask(r.join('10.0.0.9'), 'Tom');
  r.skip(30_000);
  r.ask(later, 'Tom');

  const [one, two] = [r.join('127.0.0.1', true), r.join('127.0.0.1', true)];
  r.phones.refuse(r.ask(one, 'Kira'));
  refuses(() => r.ask(one, 'Kira'), 'wait');
  r.ask(two, 'Kira');
});

test('three new requests in 30 s for each phone and each address, then a wait', () => {
  const r = rig();
  const phone = r.join('10.0.0.7');
  r.ask(phone, 'Kira');
  r.phones.cancel(phone);
  r.skip(10_000);
  r.ask(phone, 'Tom');
  assert.equal(r.phones.guest(phone).mayAskAt, 0);
  r.phones.cancel(phone);
  const last = r.ask(phone, 'Kira');
  assert.equal(r.phones.guest(phone).mayAskAt, 41_000);
  refuses(() => r.ask(phone, 'Tom'), 'wait');
  assert.equal(r.phones.dmPart().waiting[0]?.id, last, 'the last one still waits');
  r.phones.cancel(phone);
  refuses(() => r.ask(phone, 'Tom'), 'wait');
  r.ask(r.join('10.0.0.8'), 'Tom');
  r.skip(30_000);
  r.ask(phone, 'Tom');
  assert.equal(r.phones.guest(phone).mayAskAt, 41_000, 'counted anew');

  // Private tabs share the count of their address.
  for (const name of ['Kira', 'Tom', 'Ada']) {
    const tab = r.join('10.0.0.9');
    r.ask(tab, name);
    r.phones.cancel(tab);
  }
  refuses(() => r.ask(r.join('10.0.0.9'), 'Kira'), 'wait');

  // On the laptop each phone counts alone.
  for (const name of ['Kira', 'Tom', 'Ada', 'Kira']) {
    const tab = r.join('127.0.0.1', true);
    r.ask(tab, name);
    r.phones.cancel(tab);
  }
  const own = r.join('127.0.0.1', true);
  for (const name of ['Kira', 'Tom', 'Ada']) r.ask(own, name);
  refuses(() => r.ask(own, 'Kira'), 'wait');
});

test('a request ends after 10 minutes away, and when its character is hidden or deleted', () => {
  const r = rig();
  const [a, b, c] = [r.join(), r.join(), r.join()];
  r.ask(a, 'Kira');
  r.phones.left(a);
  r.skip(599_999);
  assert.equal(r.phones.tidy(), false);
  r.skip(1);
  assert.equal(r.phones.tidy(), true);
  assert.deepEqual([r.phones.guest(a).asked, newsOf(r, a)], [null, null]);
  r.ask(b, 'Tom');
  r.ask(c, 'Ada');
  const tom = r.characters[1];
  assert.ok(tom);
  tom.shown = false;
  r.characters.pop();
  assert.equal(r.phones.tidy(), true);
  assert.equal(r.phones.tidy(), false);
  assert.deepEqual([newsOf(r, b), newsOf(r, c)], ['gone Tom', 'gone Ada']);
  r.ask(b, 'Kira');
  assert.equal(newsOf(r, b), null, 'the news stays until the next request');
});

// ---- Answers

test('approving: records first, then the right; others who asked for the same hear of it', () => {
  const r = rig();
  const [a, b] = [r.join(), r.join()];
  const second = r.ask(b, 'Kira');
  const request = r.ask(a, 'Kira');
  const approval = r.phones.approve(request, null);
  assert.equal(r.phones.isApproved(a), false);
  assert.deepEqual(approval.records().map((p) => [p.id, p.tokenId]), [[a, 't-Kira']]);
  assert.deepEqual(r.phones.records(), []);
  refuses(() => r.phones.cancel(a), 'stale');
  refuses(() => r.ask(a, 'Tom'), 'stale');
  refuses(() => r.phones.refuse(request), 'answered');
  refuses(() => r.phones.approve(request, null), 'answered');
  refuses(() => r.phones.approve(second, null), 'stale');
  approval.commit();
  assert.equal(r.phones.tokenOf(a), 't-Kira');
  assert.equal(newsOf(r, b), 'given Kira');
  assert.equal(r.phones.guest(b).characters[0]?.taken, true);
  refuses(() => r.phones.approve(second, null), 'answered');
  const [saved] = r.phones.records();
  assert.ok(saved);
  const days = (Date.parse(saved.expiresAt) - Date.now()) / DAY;
  assert.ok(days > 179.9 && days <= 180);
  assert.doesNotMatch(JSON.stringify(saved), /dmtk/);
});

test('a write that failed approves nobody, and the request waits again', () => {
  const r = rig();
  const phone = r.join();
  const request = r.ask(phone, 'Kira');
  r.phones.approve(request, null).giveUp();
  assert.equal(r.phones.isApproved(phone), false);
  assert.equal(r.phones.guest(phone).asked?.name, 'Kira');
  r.phones.approve(request, null).commit();
  assert.equal(r.phones.isApproved(phone), true);
});

test('a stop during an approval: the phone plays if the file was written, and is unknown if it was not', () => {
  const r = rig();
  const admitted = r.admit({ address: '10.0.0.7' });
  const cookies = cookieOf(admitted);
  const phone = r.phones.check(cookies, false) ?? assert.fail();
  r.phones.joined(phone, '10.0.0.7', false);
  const approval = r.phones.approve(r.ask(phone, 'Kira'), null);
  const before = rig(r.phones.records()).phones;
  assert.equal(before.check(cookies, false), null, 'it scans again');
  const after = rig(approval.records()).phones;
  assert.equal(after.check(cookies, false), phone);
  assert.equal(after.tokenOf(phone), 't-Kira');
});

test('another phone takes a character over only if the DM saw who has it', () => {
  const r = rig();
  const [a, b] = [r.join(), r.join()];
  r.approve(a, 'Kira');
  const request = r.ask(b, 'Kira');
  assert.equal(r.phones.dmPart().waiting[0]?.current?.id, a);
  refuses(() => r.phones.approve(request, null), 'stale');
  refuses(() => r.phones.approve(request, 'x'), 'stale');
  const approval = r.phones.approve(request, a);
  assert.deepEqual(approval.records().map((p) => p.id), [b]);
  approval.commit();
  assert.deepEqual([r.phones.isApproved(a), r.phones.isApproved(b), newsOf(r, a)], [false, true, 'moved Kira']);
});

test('the character is deleted while the approval is written: stale, and the phone is told', () => {
  const r = rig();
  const phone = r.join();
  const approval = r.phones.approve(r.ask(phone, 'Kira'), null);
  r.characters.shift();
  assert.equal(r.phones.tidy(), false);
  refuses(approval.commit, 'stale');
  assert.deepEqual([r.phones.isApproved(phone), newsOf(r, phone), r.phones.guest(phone).asked], [false, 'gone Kira', null]);
});

test('24 are approved at most, those that are being written included', () => {
  const r = rig([], Array.from({ length: 30 }, (_, i) => `N${i}`));
  const ids = Array.from({ length: 23 }, () => r.join());
  ids.forEach((id, i) => r.approve(id, `N${i}`));
  const last = r.phones.approve(r.ask(r.join(), 'N23'), null);
  const late = r.ask(r.join(), 'N24');
  refuses(() => r.phones.approve(late, null), 'limit');
  last.commit();
  refuses(() => r.phones.approve(late, null), 'limit');
  const takesOver = r.ask(r.join(), 'N0');
  r.phones.approve(takesOver, ids[0] ?? '').commit();
  assert.equal(r.phones.records().length, 24);
  r.phones.remove(ids[1] ?? '');
  r.phones.approve(late, null).commit();
});

test('remove, release and a deleted character take the right away at once', () => {
  const r = rig();
  const [a, b, c] = [r.join(), r.join(), r.join()];
  r.approve(a, 'Kira');
  r.approve(b, 'Tom');
  r.approve(c, 'Ada');
  assert.deepEqual(r.phones.dmPart().playing.map((p) => p.name), ['Kira', 'Tom', 'Ada']);
  r.phones.remove(a);
  r.phones.remove(a);
  r.phones.remove('nobody');
  r.phones.release(b);
  r.phones.release(b);
  r.characters.pop();
  assert.equal(r.phones.tidy(), true);
  assert.deepEqual([a, b, c].map((id) => newsOf(r, id)), ['removed Kira', null, 'deleted Ada']);
  assert.deepEqual(r.phones.records(), []);
  refuses(() => r.ask(a, 'Kira'), 'wait');
  r.ask(b, 'Kira');
});

test('a new key drops guests and requests; approved phones and one being approved stay', () => {
  const r = rig();
  const [plays, held, waits, idle] = [r.join(), r.join(), r.join(), r.join()];
  r.approve(plays, 'Kira');
  const approval = r.phones.approve(r.ask(held, 'Tom'), null);
  const request = r.ask(waits, 'Ada');
  assert.deepEqual(r.phones.newKey('NEWKEY22').sort(), [waits, idle].sort());
  assert.deepEqual([plays, held, waits, idle].map(r.phones.isKnown), [true, true, false, false]);
  refuses(() => r.phones.approve(request, null), 'cancelled');
  approval.commit();
  assert.deepEqual(r.admit(), { ok: false, error: 'wrong-key' });
  assert.ok(r.admit({ key: 'NEWKEY22' }).ok);
});

// ---- After a start

test('saved phones come back; expired, doubled and missing ones do not', () => {
  const r = rig([
    record(), record({ id: 'p2', tokenHash: 'h2', number: 48, tokenId: 't-Tom', expiresAt: '2020-01-01T00:00:00.000Z' }),
    record({ id: 'p3', tokenHash: 'h3', number: 47, tokenId: 't-Ada' }),
    record({ id: 'p4', tokenHash: 'h4', number: 50, tokenId: 't-Kira' }),
    record({ id: 'p5', tokenHash: 'h5', number: 51, tokenId: 't-gone' }),
  ]);
  assert.equal(r.phones.tidy(), true);
  assert.deepEqual(r.phones.records().map((p) => p.id), ['p1']);
  assert.deepEqual(r.phones.dmPart().playing.map((p) => [p.number, p.device, p.connected]), [[47, 'iPhone', false]]);
  assert.equal(r.phones.guest('p5').news?.kind, 'deleted');
});

test('an approval ends after its 180 days', (t: TestContext) => {
  const r = rig([record()]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * DAY });
  assert.equal(r.phones.tidy(), true);
  assert.equal(r.phones.isApproved('p1'), false);
  assert.equal(r.phones.guest('p1').news, null);
});

// ---- The table

test('one table may move, by the hash of its cookie; numbers are unique', () => {
  const pass = createTablePass(null);
  const numbers = Array.from({ length: 16 }, (_, i) => pass.joined(`c${i}`, i === 0 ? null : `h${i}`).number);
  assert.equal(new Set(numbers).size, 16);
  assert.ok(numbers.every((n) => Number.isInteger(n) && n >= 10 && n <= 99));
  assert.ok(pass.screens().every((s) => !s.mayMove), 'none, not even one without a cookie');
  assert.deepEqual([pass.hashOf('c0'), pass.hashOf('c1'), pass.hashOf('gone')], [null, 'h1', undefined]);
  pass.set('h1');
  assert.deepEqual([pass.mayMove('c0'), pass.mayMove('c1'), pass.mayMove('c2'), pass.mayMove('gone')], [false, true, false, false]);
  pass.set('h2');
  assert.deepEqual([pass.mayMove('c1'), pass.mayMove('c2')], [false, true]);
  assert.deepEqual(pass.part(), { table: 'h2' });
  pass.left('c2');
  assert.equal(pass.mayMove('c2'), false);
  assert.equal(createTablePass('h2').isAllowed('h2'), true);
});
