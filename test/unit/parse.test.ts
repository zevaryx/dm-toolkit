import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanName, cleanTags, cleanText, isClientId, isSavedName, parseClientMessage } from '../../src/shared/parse.ts';
import { COMMAND_ROLES } from '../../src/shared/protocol.ts';
import type { Command, CommandName } from '../../src/shared/protocol.ts';

const valid: { [K in CommandName]: Extract<Command, { name: K }> } = {
  'token.move': { name: 'token.move', tokenId: 't1', to: { col: 3, row: 4 }, input: 'drag' },
  'fit.open': { name: 'fit.open' },
  'fit.size': { name: 'fit.size', widthIn: 44, heightIn: 24.5 },
  'fit.step': { name: 'fit.step', step: 3 },
  'fit.select': { name: 'fit.select', corner: 0 },
  'fit.nudge': { name: 'fit.nudge', corner: 3, dx: -20, dy: 20 },
  'fit.corner': { name: 'fit.corner', corner: 1, to: { x: 10.5, y: 0 } },
  'fit.reset': { name: 'fit.reset' },
  'fit.rescale': { name: 'fit.rescale', acrossIn: 9.8, downIn: 10 },
  'fit.save': { name: 'fit.save' },
  'fit.cancel': { name: 'fit.cancel' },
  'test.start': { name: 'test.start', url: null },
  'test.stop': { name: 'test.stop' },
  'test.answer': { name: 'test.answer', smooth: false },
  'table.status': {
    name: 'table.status',
    status: { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready', handout: null },
  },
  'test.running': { name: 'test.running' },
  'test.sample': {
    name: 'test.sample',
    sample: { second: 119, frames: 0, videoStalls: 2, soundOk: true },
  },
  'test.failed': { name: 'test.failed', reason: 'no-sound' },
  'map.open': { name: 'map.open', mapId: 'AbC_-012345678901234567' },
  'map.starter': { name: 'map.starter', starterId: 'forest-road' },
  'map.rename': { name: 'map.rename', mapId: 'm1', text: 'Cave' },
  'map.grid': {
    name: 'map.grid', mapId: 'm1', drawLines: false,
    grid: { x0: -10, y0: -30, cellW: 70, cellH: 60.5, cols: 15, rows: 14 },
  },
  'map.delete': { name: 'map.delete', mapId: 'm1' },
  'token.add': {
    name: 'token.add', mapId: 'm1', kind: 'monster', art: 'goblin', text: 'Goblin boss', label: '',
    size: 'large', count: 20, near: { col: 3, row: 4 }, hp: 7, rules: null, player: null,
  },
  'token.rules': { name: 'token.rules', tokenId: 't1', rules: { edition: '2014', id: 'm-goblin' } },
  'token.portrait': { name: 'token.portrait', tokenId: 't1', portraitId: 'p1', art: 'wizard' },
  'character.save': {
    name: 'character.save', tokenId: 't1', modifier: -10, hp: { seen: 44, max: 52 },
    details: {
      fullName: 'Kira Stone', classLevel: 'Fighter 3, Wizard 2', ac: 18, speed: '30 ft.', passive: null,
      abilities: { str: 1, dex: 30, con: null, int: 10, wis: 9, cha: 8 },
    },
  },
  'scene.add': {
    name: 'scene.add', text: 'Ambush', mapId: 'm1', handoutId: 'h1',
    sound: { musicId: 's1', ambienceIds: ['s2', 's3'], musicVolume: 0, ambienceVolume: 100 },
  },
  'scene.edit': { name: 'scene.edit', sceneId: 'c1', text: 'Ambush', mapId: 'm1', handoutId: null, sound: null },
  'scene.move': { name: 'scene.move', sceneId: 'c1', beforeId: 'c2' },
  'scene.delete': { name: 'scene.delete', sceneId: 'c1' },
  'scene.start': { name: 'scene.start', sceneId: 'c1', leaveFight: 'f1' },
  'scene.undo': { name: 'scene.undo', startId: 'a1' },
  'campaign.import': { name: 'campaign.import', importId: 'i1' },
  'campaign.import-forget': { name: 'campaign.import-forget', importId: 'i1' },
  'token.edit': { name: 'token.edit', tokenId: 't1', text: 'Kira', label: 'Kira', size: 'medium' },
  'token.shown': { name: 'token.shown', tokenId: 't1', shown: true },
  'token.condition': { name: 'token.condition', tokenId: 't1', condition: 'prone', on: true },
  'token.place': { name: 'token.place', mapId: 'm1', near: { col: 0, row: 0 } },
  'token.takeOff': { name: 'token.takeOff', mapId: 'm1', tokenId: 't1' },
  'token.delete': { name: 'token.delete', tokenId: 't1' },
  'areas.set': { name: 'areas.set', gridId: 'g1', action: 'reveal', squares: 'BQE=' },
  'areas.undo': { name: 'areas.undo', gridId: 'g1', changeId: 'c1' },
  'table.show': { name: 'table.show', mapId: 'm1' },
  'table.move': { name: 'table.move', mapId: 'm1', centre: { x: 20.5, y: -5 }, follow: true },
  'table.scale': { name: 'table.scale', mapId: 'm1', scale: 0.25 },
  'table.follow': { name: 'table.follow', on: true, centre: { x: 1, y: 2 } },
  'table.lock': { name: 'table.lock', locked: true },
  'measure.show': {
    name: 'measure.show', mapId: 'm1', from: { col: 2, row: 3 }, to: { col: 9, row: 5 },
  },
  'measure.clear': { name: 'measure.clear' },
  'table.text': { name: 'table.text', bothSides: false },
  'sound.play': { name: 'sound.play', soundId: 's1', at: 1234.5 },
  'sound.stop': { name: 'sound.stop', playId: 'p1' },
  'sound.stopEffects': { name: 'sound.stopEffects' },
  'sound.stopAll': { name: 'sound.stopAll' },
  'sound.back': { name: 'sound.back' },
  'sound.pack': { name: 'sound.pack', packId: 'space', on: true },
  'sound.putBack': { name: 'sound.putBack', packId: null },
  'sound.volume': { name: 'sound.volume', group: 'effect', volume: 0 },
  'sound.output': { name: 'sound.output', to: 'here' },
  'sound.again': { name: 'sound.again' },
  'sound.corner': { name: 'sound.corner', corner: 'top-left' },
  'sound.edit': { name: 'sound.edit', soundId: 's1', text: 'Rain', group: 'ambience', tags: ['storm'] },
  'sound.own': { name: 'sound.own', soundId: 's1', volume: 55 },
  'sound.loop': { name: 'sound.loop', soundId: 's1', loop: false },
  'sound.quick': { name: 'sound.quick', soundId: 's1', on: true },
  'sound.laptop': { name: 'sound.laptop' },
  'sound.onTable': { name: 'sound.onTable', soundId: 's1', on: true },
  'sound.delete': { name: 'sound.delete', soundId: 's1' },
  'sound.youtube': {
    name: 'sound.youtube', url: 'https://youtu.be/dQw4w9WgXcQ', text: 'Battle', group: 'music', tags: [], onTable: false,
  },
  'sound.status': {
    name: 'sound.status',
    status: {
      ready: true, hasRoom: false,
      items: [{ playId: 'p1', state: 'failed', why: 'cannot-play' }],
      video: { playId: 'p2', state: 'playing', why: null, atMs: 10.5, ended: false },
    },
  },
  'campaign.edition': { name: 'campaign.edition', edition: '2014' },
  'campaign.moves': { name: 'campaign.moves', allowed: false },
  'campaign.bloodied': { name: 'campaign.bloodied', shown: true },
  'fight.make': {
    name: 'fight.make', mapId: 'm1',
    groups: [{ tokenIds: ['t1', 't2'], score: null, modifier: 2 }, { tokenIds: ['t3'], score: 15, modifier: null }],
    lines: [{ text: 'Lair', score: 20 }],
  },
  'fight.add': {
    name: 'fight.add', fightId: 'f1', groups: [{ tokenIds: ['t1'], score: null, modifier: null }], lines: [],
  },
  'fight.start': { name: 'fight.start', fightId: 'f1' },
  'fight.next': { name: 'fight.next', seen: { round: 1, entryId: 'e1' } },
  'fight.previous': { name: 'fight.previous', seen: { round: 2, entryId: 'e1' } },
  'fight.score': { name: 'fight.score', entryId: 'e1', score: -20 },
  'fight.move': { name: 'fight.move', entryId: 'e1', beforeId: 'e2' },
  'fight.out': { name: 'fight.out', entryId: 'e1', out: true },
  'fight.end': { name: 'fight.end', fightId: 'f1' },
  'hp.change': {
    name: 'hp.change', what: 'damage', amount: 28, targets: [{ id: 't1', half: true }, { id: 't2', half: false }],
  },
  'hp.undo': { name: 'hp.undo', changeId: 'c1' },
  'handout.text': { name: 'handout.text', text: 'Old letter', body: 'Dear Kira,\n\tcome soon.' },
  'handout.edit': { name: 'handout.edit', handoutId: 'h1', text: 'Letter', body: 'Come.', base: 'v1' },
  'handout.turn': { name: 'handout.turn', handoutId: 'h1', turn: 270 },
  'handout.show': { name: 'handout.show', handoutId: 'h1' },
  'handout.hide': { name: 'handout.hide', handoutId: 'h1' },
  'handout.delete': { name: 'handout.delete', handoutId: 'h1' },
  'handout.code': { name: 'handout.code' },
  'player.ask': { name: 'player.ask', characterId: 'c1' },
  'player.cancel': { name: 'player.cancel' },
  'player.release': { name: 'player.release' },
  'player.move': { name: 'player.move', key: 'k1', from: { col: 3, row: 4 }, to: { col: 5, row: -1 }, input: 'pad' },
  'phone.approve': { name: 'phone.approve', requestId: 'r1', replaces: 'p1' },
  'phone.refuse': { name: 'phone.refuse', requestId: 'r1' },
  'phone.remove': { name: 'phone.remove', phoneId: 'p1' },
  'phone.address': { name: 'phone.address', index: 1 },
  'phone.newCode': { name: 'phone.newCode' },
  'table.allow': { name: 'table.allow', tableId: 't1' },
  'backup.make': { name: 'backup.make' },
  'backup.restore': {
    name: 'backup.restore', backupId: '2026-05-03T19-40-12-345Z.made-by-you.db',
  },
};

const send = (cmd: unknown, id: unknown = 1): ReturnType<typeof parseClientMessage> =>
  parseClientMessage(JSON.stringify({ t: 'cmd', id, cmd }));

test('every command round-trips', () => {
  assert.deepEqual(Object.keys(valid).sort(), Object.keys(COMMAND_ROLES).sort());
  for (const cmd of Object.values(valid)) {
    assert.deepEqual(send(cmd), { t: 'cmd', id: 1, cmd }, cmd.name);
  }
});

test('unknown keys are dropped at every level', () => {
  const parsed = parseClientMessage(
    '{"t":"cmd","id":2,"role":"dm","cmd":{"name":"token.move","tokenId":"a",' +
      '"to":{"col":1,"row":2,"z":3},"input":"tap","__proto__":{"admin":true}}}',
  );
  assert.deepEqual(parsed, {
    t: 'cmd', id: 2,
    cmd: { name: 'token.move', tokenId: 'a', to: { col: 1, row: 2 }, input: 'tap' },
  });
});

test('length limits', () => {
  assert.ok(send({ ...valid['token.move'], tokenId: 'x'.repeat(64) }));
  assert.equal(send({ ...valid['token.move'], tokenId: 'x'.repeat(65) }), null);
  assert.ok(send({ name: 'test.start', url: 'x'.repeat(500) }));
  assert.equal(send({ name: 'test.start', url: 'x'.repeat(501) }), null);
});

test('malformed messages are refused', () => {
  for (const raw of ['', '{', 'null', '[]', '1', '"cmd"', '{}', '{"t":"view","id":1}']) {
    assert.equal(parseClientMessage(raw), null, raw);
  }
  for (const id of [-1, 1.5, '1', null]) assert.equal(send(valid['fit.open'], id), null);
  for (const name of ['nope', 'toString', '__proto__', 'constructor', 5, undefined]) {
    assert.equal(send({ name }), null, String(name));
  }
});

test('bad fields are refused', () => {
  const move = valid['token.move'];
  const sample = valid['test.sample'].sample;
  const status = valid['table.status'].status;
  const bad: unknown[] = [
    { ...move, tokenId: '' },
    { ...move, tokenId: 1 },
    { ...move, to: { col: '1', row: 1 } },
    { ...move, to: null },
    { ...move, input: 'camera' },
    { name: 'fit.size', widthIn: null, heightIn: 24 },
    { name: 'fit.step', step: 4 },
    { name: 'fit.select', corner: 4 },
    { name: 'fit.nudge', corner: 0, dx: 21, dy: 0 },
    { name: 'fit.nudge', corner: 0, dx: 0, dy: 0.5 },
    { name: 'fit.corner', corner: 0, to: { x: 1 } },
    { name: 'fit.rescale', acrossIn: '10', downIn: 10 },
    { name: 'test.start' },
    { name: 'test.answer', smooth: 'yes' },
    { name: 'table.status', status: { ...status, map: 'ok' } },
    { name: 'table.status', status: { ...status, screen: { w: 0, h: 1, dpr: 1 } } },
    { name: 'test.sample', sample: { ...sample, second: 120 } },
    { name: 'test.sample', sample: { ...sample, frames: -1 } },
    { name: 'test.failed', reason: 'stopped' },
  ];
  for (const cmd of bad) assert.equal(send(cmd), null, JSON.stringify(cmd));
  // JSON has no Infinity literal, but a huge number parses to it.
  assert.equal(
    parseClientMessage('{"t":"cmd","id":1,"cmd":{"name":"fit.size","widthIn":1e999,"heightIn":1}}'),
    null,
  );
});

test('number ranges include their ends and nothing beyond', () => {
  const status = valid['table.status'].status;
  const sample = valid['test.sample'].sample;
  const screen = (part: object): unknown =>
    ({ name: 'table.status', status: { ...status, screen: { ...status.screen, ...part } } });
  const corner = (x: number, y: number): unknown => ({ name: 'fit.corner', corner: 0, to: { x, y } });
  const sampled = (part: object): unknown => ({ name: 'test.sample', sample: { ...sample, ...part } });

  const good = [
    screen({ w: 200, h: 16384 }), screen({ w: 16384, h: 200 }), screen({ dpr: 0.25 }), screen({ dpr: 8 }),
    corner(-16384, 16384), corner(0.5, -0.5),
    sampled({ second: 0 }), sampled({ frames: 1000 }), sampled({ videoStalls: 1000 }),
  ];
  for (const cmd of good) assert.ok(send(cmd), JSON.stringify(cmd));

  const bad = [
    screen({ w: 199 }), screen({ h: 16385 }), screen({ w: 1920.5 }), screen({ dpr: 0.24 }), screen({ dpr: 8.1 }),
    corner(-16385, 0), corner(0, 16384.5),
    sampled({ second: 0.5 }), sampled({ second: -1 }), sampled({ frames: 1001 }), sampled({ frames: 1.5 }),
    sampled({ videoStalls: 1001 }),
  ];
  for (const cmd of bad) assert.equal(send(cmd), null, JSON.stringify(cmd));
});

test('client ids', () => {
  for (const id of ['a', 'A-z_09', 'x'.repeat(64)]) assert.ok(isClientId(id), id);
  for (const id of [null, '', 'x'.repeat(65), 'a b', 'a\n', 'é', '../x']) assert.ok(!isClientId(id), String(id));
});

const cmdOf = (cmd: unknown): Command | undefined => send(cmd)?.cmd;

test('token.move takes an optional mapId and whole squares', () => {
  const move = valid['token.move'];
  assert.deepEqual(cmdOf({ ...move, mapId: 'm1' }), { ...move, mapId: 'm1' });
  assert.equal('mapId' in (cmdOf(move) ?? {}), false);
  // Off the map is for the server to answer.
  assert.ok(send({ ...move, to: { col: -1, row: 500 } }));
  for (const bad of [
    { mapId: null }, { mapId: '' }, { mapId: 'a/b' }, { to: { col: 1.5, row: 1 } },
    { to: { col: 1, row: 1e300 } },
  ]) {
    assert.equal(send({ ...move, ...bad }), null, JSON.stringify(bad));
  }
});

test('every id field is checked', () => {
  const fields = ['mapId', 'tokenId', 'gridId', 'changeId', 'soundId', 'playId', 'fightId', 'entryId', 'beforeId', 'handoutId',
    'characterId', 'key', 'requestId', 'replaces', 'phoneId', 'tableId', 'sceneId', 'startId', 'importId'];
  for (const cmd of Object.values(valid)) {
    for (const field of Object.keys(cmd).filter((key) => fields.includes(key))) {
      for (const bad of ['', 'x'.repeat(65), 'a b', '../x', 7, null]) {
        if (field === 'beforeId' && bad === null) continue; // to the end
        if (field === 'handoutId' && bad === null && cmd.name.startsWith('scene.')) continue; // no handout
        if (field === 'replaces' && bad === null) continue; // nobody has the character
        assert.equal(send({ ...cmd, [field]: bad }), null, `${cmd.name} ${field} ${String(bad)}`);
      }
    }
  }
});

test('every field of a new command is required', () => {
  for (const cmd of Object.values(valid)) {
    if (!/^(map|token|areas|table|measure|campaign|backup|sound|fight|hp|handout|player|phone|character|scene)\./.test(cmd.name)) continue;
    if (cmd.name === 'table.status') continue;
    for (const key of Object.keys(cmd).filter((k) => k !== 'name')) {
      const missing: unknown = Object.fromEntries(Object.entries(cmd).filter(([k]) => k !== key));
      assert.equal(send(missing), null, `${cmd.name} without ${key}`);
    }
  }
});

test('names are trimmed, counted in code points and free of control characters', () => {
  const dragon = '\u{1F409}';
  assert.equal(cleanName('  Kira \n', 12), 'Kira');
  assert.equal(cleanName(dragon.repeat(12), 12), dragon.repeat(12));
  assert.equal(cleanName(dragon.repeat(13), 12), null);
  for (const bad of ['', '   ', 'a\u0000b', 'a\nb', 'a\u007fb', 'a\u0085b', 'a\ud800b', 5, null]) {
    assert.equal(cleanName(bad, 12), null, JSON.stringify(bad));
  }
  assert.equal(cleanName('  ', 12, 0), '');
});

test('names lose invisible characters, but emoji stay whole', () => {
  const invisible = ['\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u061c', '\u202a', '\u202e', '\u2060',
    '\u2066', '\u2069', '\ufeff', '\u00ad', '\ufe0f', '\u3164', '\u{e0041}'];
  for (const c of invisible) {
    const what = c.codePointAt(0)?.toString(16);
    assert.equal(cleanName(`${c}Ki${c}${c}ra${c}`, 4), 'Kira', what);
    assert.equal(cleanName(` ${c} Kira`, 4), 'Kira', what);
    assert.equal(cleanName(c, 12), null, what);
    assert.equal(cleanName(`${c} ${c}`, 12, 0), '', what);
  }
  for (const nothing of ['\u2800', '\u3000', '\u0301', '\u2800 \u200b\u2800']) assert.equal(cleanName(nothing, 12), null);
  const emoji = ['\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '\u{1f3f3}\ufe0f\u200d\u{1f308}', '\u2764\ufe0f', '1\ufe0f\u20e3',
    '\u{1f469}\u{1f3fd}\u200d\u{1f680}', '\u{1f9d9}\u{1f3fb}\u200d\u2640\ufe0f', '\u{1f1e9}\u{1f1ea}'];
  for (const e of emoji) assert.equal(cleanName(`${e} Kira ${e}`, 60), `${e} Kira ${e}`, e);
  assert.equal(cleanName('\u2764\ufe0f\ufe0f\u200d', 12), '\u2764\ufe0f');
  assert.equal(cleanName('\u05d3\u05e0\u05d9 \u0639\u0644\u064a', 12), '\u05d3\u05e0\u05d9 \u0639\u0644\u064a', 'other scripts');
  assert.ok(isSavedName('Ki\u200bra', 12) && !isSavedName(' Kira', 12) && !isSavedName('', 12));
});

test('name limits of each command', () => {
  const rename = valid['map.rename'];
  const add = valid['token.add'];
  const edit = valid['token.edit'];
  const x = (n: number): string => 'x'.repeat(n);
  assert.ok(send({ ...rename, text: x(60) }));
  assert.equal(send({ ...rename, text: x(61) }), null);
  assert.equal(send({ ...rename, text: ' ' }), null);
  assert.ok(send({ ...add, text: x(40), label: x(12) }));
  assert.equal(send({ ...add, text: x(41) }), null);
  assert.equal(send({ ...add, label: x(13) }), null);
  assert.ok(send({ ...add, kind: 'player', text: x(12) }));
  assert.equal(send({ ...add, kind: 'player', text: x(13) }), null);
  assert.ok(send({ ...edit, text: x(40), label: '' }));
  assert.equal(send({ ...edit, text: x(41) }), null);
  assert.equal(send({ ...edit, label: 'a\tb' }), null);
  assert.deepEqual(cmdOf({ ...rename, text: ' Road ' }), { ...rename, text: 'Road' });
});

test('values outside the lists and ranges are refused', () => {
  const bad: unknown[] = [
    { ...valid['map.starter'], starterId: 'castle' },
    { ...valid['map.grid'], grid: { ...valid['map.grid'].grid, cellW: '70' } },
    { ...valid['map.grid'], grid: null },
    { ...valid['map.grid'], drawLines: 1 },
    { ...valid['token.add'], art: 'castle' },
    { ...valid['token.add'], kind: 'npc' },
    { ...valid['token.add'], size: 'colossal' },
    { ...valid['token.add'], count: 0 },
    { ...valid['token.add'], count: 21 },
    { ...valid['token.add'], count: 1.5 },
    { ...valid['token.add'], near: { col: 0.5, row: 0 } },
    { ...valid['token.edit'], size: 'Large' },
    { ...valid['token.condition'], condition: 'sleepy' },
    { ...valid['token.condition'], condition: ['prone'] },
    { ...valid['token.condition'], on: 1 },
    { name: 'token.conditions', tokenId: 't1', conditions: ['prone'] },
    { ...valid['areas.set'], action: 'toggle' },
    { ...valid['areas.set'], squares: '' },
    { ...valid['areas.set'], squares: 'BQE' },
    { ...valid['areas.set'], squares: 'B!E=' },
    { ...valid['areas.set'], squares: 'A'.repeat(6672) },
    { ...valid['table.move'], centre: { x: 1 } },
    { ...valid['table.scale'], scale: 3 },
    { ...valid['table.scale'], scale: '1' },
    { ...valid['table.follow'], centre: { x: '1', y: 2 } },
    { ...valid['measure.show'], to: { col: 1, row: 2.5 } },
    { ...valid['campaign.edition'], edition: '5e' },
    { ...valid['backup.restore'], backupId: '..' },
    { ...valid['backup.restore'], backupId: 'a/b' },
  ];
  for (const cmd of bad) assert.equal(send(cmd), null, JSON.stringify(cmd));
  assert.equal(
    parseClientMessage(
      '{"t":"cmd","id":1,"cmd":{"name":"table.move","mapId":"m","follow":false,"centre":{"x":1e999,"y":0}}}',
    ),
    null,
  );
});

test('the largest square set and turning things off are accepted', () => {
  assert.ok(send({ ...valid['areas.set'], squares: `${'A'.repeat(6667)}=` }));
  assert.ok(send({ ...valid['token.condition'], on: false }));
  assert.ok(send({ ...valid['table.follow'], on: false, centre: null }));
});

test('only token.move and the messages of the table are open to the table', () => {
  const open = Object.entries(COMMAND_ROLES).filter(([, roles]) => roles.includes('table'));
  assert.deepEqual(open.map(([name]) => name).sort(), [
    'fit.corner', 'fit.nudge', 'fit.select', 'sound.status', 'table.status', 'test.failed', 'test.running',
    'test.sample', 'token.move',
  ]);
});

test('sound values outside the lists and ranges are refused', () => {
  const edit = valid['sound.edit'];
  const youtube = valid['sound.youtube'];
  const bad: unknown[] = [
    { ...valid['sound.play'], at: '1' },
    { ...valid['sound.play'], at: null },
    { ...valid['sound.volume'], volume: 5 },
    { ...valid['sound.volume'], volume: 55 },
    { ...valid['sound.volume'], volume: 110 },
    { ...valid['sound.volume'], volume: -10 },
    { ...valid['sound.volume'], group: 'master' },
    { ...valid['sound.output'], to: 'other' },
    { ...valid['sound.corner'], corner: 'middle' },
    { ...edit, group: 'effects' },
    { ...edit, text: ' ' },
    { ...edit, text: 'x'.repeat(41) },
    { ...edit, text: 'a\nb' },
    { ...edit, tags: 'storm' },
    { ...edit, tags: [1] },
    { ...edit, tags: { length: 0 } },
    { ...valid['sound.own'], volume: 9 },
    { ...valid['sound.own'], volume: 101 },
    { ...valid['sound.own'], volume: 50.5 },
    { ...valid['sound.loop'], loop: 'false' },
    { ...valid['sound.quick'], on: 1 },
    { ...valid['sound.onTable'], on: 'true' },
    { ...valid['sound.pack'], on: 1 }, { ...valid['sound.pack'], packId: null }, { ...valid['sound.pack'], packId: '../x' },
    { ...valid['sound.pack'], packId: 'a'.repeat(41) }, { name: 'sound.putBack' }, { ...valid['sound.putBack'], packId: 'Space' },
    { ...youtube, onTable: undefined },
    { ...youtube, onTable: 1 },
    { ...youtube, group: 'effect' },
    { ...youtube, url: null },
    { ...youtube, url: 'x'.repeat(501) },
    { ...youtube, text: '' },
  ];
  for (const cmd of bad) assert.equal(send(cmd), null, JSON.stringify(cmd));
  assert.equal(
    parseClientMessage('{"t":"cmd","id":1,"cmd":{"name":"sound.play","soundId":"s","at":1e999}}'),
    null,
  );
});

test('sound ranges include their ends, and names are trimmed', () => {
  for (const volume of [0, 10, 100]) assert.ok(send({ ...valid['sound.volume'], volume }));
  for (const volume of [10, 11, 100]) assert.ok(send({ ...valid['sound.own'], volume }));
  assert.ok(send({ ...valid['sound.edit'], text: 'x'.repeat(40) }));
  assert.ok(send({ ...valid['sound.youtube'], url: 'x'.repeat(500) }));
  assert.deepEqual(
    cmdOf({ ...valid['sound.edit'], text: ' Rain ', tags: [' Calm ', 'calm'], extra: 1 }),
    { ...valid['sound.edit'], tags: ['Calm'] },
  );
});

test('tags are trimmed, unique ignoring case and limited', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
  assert.deepEqual(cleanTags([]), []);
  assert.deepEqual(cleanTags(['  Tavern', 'calm ', 'TAVERN', 'ca\u200blm']), ['Tavern', 'calm']);
  assert.deepEqual(cleanTags([...ten, 'T0']), ten);
  assert.deepEqual(cleanTags(['x'.repeat(20)]), ['x'.repeat(20)]);
  for (const bad of [[...ten, 'one more'], ['x'.repeat(21)], [''], ['  '], ['a\u0000'], [null], 'a', null, {}]) {
    assert.equal(cleanTags(bad), null, JSON.stringify(bad));
  }
});

test('a sound status is checked all the way down', () => {
  const { status } = valid['sound.status'];
  const [item] = status.items;
  const { video } = status;
  const report = (part: object): unknown => ({ name: 'sound.status', status: { ...status, ...part } });

  assert.ok(send(report({ items: Array(7).fill(item), video: null })));
  assert.deepEqual(
    cmdOf(report({ items: [{ ...item, name: 'x' }], video: { ...video, extra: 1 }, extra: 1 })),
    valid['sound.status'],
  );
  const bad = [
    { ready: 1 }, { hasRoom: undefined }, { items: null }, { items: Array(8).fill(item) }, { items: [null] },
    { items: [{ ...item, playId: '../x' }] }, { items: [{ ...item, state: 'loud' }] },
    { items: [{ ...item, why: 'other' }] }, { items: [{ playId: 'p1', state: 'playing' }] },
    { video: undefined }, { video: false }, { video: {} }, { video: { ...video, atMs: -1 } },
    { video: { ...video, atMs: '0' } }, { video: { ...video, ended: 0 } },
  ];
  for (const part of bad) assert.equal(send(report(part)), null, JSON.stringify(part));
  assert.equal(send({ name: 'sound.status', status: null }), null);
});

test('a text keeps its lines and tabs and loses what cannot be shown', () => {
  assert.equal(cleanText('a\r\nb\tc\u0000  ', 9), 'a\nb\tc');
  assert.equal(cleanText('a\rb\n\rc\u2028d\u2029e\u0085f', 99), 'a\nb\n\nc\nd\ne\nf');
  assert.equal(cleanText('  \n a\ud83d\u0000\udc09\u007f\u001b b \n\t\r\n', 99), '  \n a b');
  for (const nothing of ['', ' \n\t ', '\u0000']) assert.equal(cleanText(nothing, 5), '');
  for (const bad of [null, undefined, 5, ['a'], {}]) assert.equal(cleanText(bad, 5), null, JSON.stringify(bad));
  const dragon = '\u{1F409}';
  assert.equal(cleanText(dragon.repeat(5), 5), dragon.repeat(5));
  assert.equal(cleanText(dragon.repeat(6), 5), null);
  assert.equal(cleanText(`abcde${' '.repeat(9)}`, 5), 'abcde', 'counted without what goes');
  const once = cleanText('\r\u0000\n a \r', 9);
  assert.equal(cleanText(once, 9), once);
});

test('a table status says which handout is up', () => {
  const { status } = valid['table.status'];
  const report = (handout: unknown): unknown => ({ name: 'table.status', status: { ...status, handout } });
  for (const state of ['loading', 'shown', 'failed']) {
    assert.deepEqual(cmdOf(report({ id: 'a1', state, name: 'x' })), report({ id: 'a1', state }));
  }
  for (const bad of [undefined, false, {}, 'a1', { id: 'a1' }, { id: '../x', state: 'shown' }, { id: 'a1', state: 'waiting' }]) {
    assert.equal(send(report(bad)), null, JSON.stringify(bad));
  }
});

test('new tokens may have hit points', () => {
  for (const hp of [null, 1, 999]) assert.ok(send({ ...valid['token.add'], hp }), String(hp));
  for (const hp of [0, 1000, 1.5, -1, '7']) assert.equal(send({ ...valid['token.add'], hp }), null, String(hp));
});

test('who is in a fight is checked all the way down', () => {
  const ids = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `t${from + i}`);
  const group = (part: object = {}): object => ({ tokenIds: ['t1'], score: 1, modifier: 0, ...part });
  const line = { text: 'Lair', score: 20 };
  for (const cmd of [valid['fight.make'], valid['fight.add']]) {
    const good = [
      { groups: [], lines: [] }, // for the server to answer
      { groups: [group({ tokenIds: ids(150) }), group({ tokenIds: ids(50, 150) })], lines: [] },
      { groups: [group({ score: -20, modifier: -10 }), group({ tokenIds: ['t2'], score: 99, modifier: 20 })] },
      { lines: Array(200).fill(line) },
      { lines: [{ text: 'x'.repeat(40), score: 0 }] },
    ];
    for (const part of good) assert.deepEqual(cmdOf({ ...cmd, ...part }), { ...cmd, ...part });
    assert.deepEqual(
      cmdOf({ ...cmd, groups: [group({ extra: 1 })], lines: [{ ...line, text: ' Lair ', extra: 1 }] }),
      { ...cmd, groups: [group()], lines: [line] },
    );
    const bad = [
      { groups: null }, { groups: {} }, { groups: [null] }, { groups: [group({ tokenIds: [] })] },
      { groups: [group({ tokenIds: 't1' })] }, { groups: [group({ tokenIds: ['a b'] })] },
      { groups: [group({ tokenIds: ['t1', 't1'] })] }, { groups: [group(), group()] },
      { groups: [group({ tokenIds: ids(150) }), group({ tokenIds: ids(51, 150) })] },
      ...[-21, 100, 1.5, '1', undefined].map((score) => ({ groups: [group({ score })] })),
      ...[-11, 21, 0.5, '0', undefined].map((modifier) => ({ groups: [group({ modifier })] })),
      { lines: null }, { lines: ['Lair'] }, { lines: Array(201).fill(line) },
      ...['', ' ', 'x'.repeat(41), 'a\nb', 5].map((text) => ({ lines: [{ text, score: 1 }] })),
      ...[-21, 100, 1.5, null, '1'].map((score) => ({ lines: [{ text: 'Lair', score }] })),
    ];
    for (const part of bad) assert.equal(send({ ...cmd, ...part }), null, JSON.stringify(part).slice(0, 200));
  }
});

test('turns, numbers and places in a fight', () => {
  for (const name of ['fight.next', 'fight.previous']) {
    assert.deepEqual(cmdOf({ name, seen: { round: 3, entryId: 'e1', x: 1 } }), { name, seen: { round: 3, entryId: 'e1' } });
    for (const seen of [null, {}, { round: 0, entryId: 'e1' }, { round: 1.5, entryId: 'e1' },
      { round: '1', entryId: 'e1' }, { round: 1, entryId: null }]) {
      assert.equal(send({ name, seen }), null, JSON.stringify(seen));
    }
  }
  assert.ok(send({ ...valid['fight.score'], score: 99 }));
  for (const score of [-21, 100, 0.5, null, '5']) assert.equal(send({ ...valid['fight.score'], score }), null, String(score));
  assert.ok(send({ ...valid['fight.move'], beforeId: null }));
  assert.equal(send({ ...valid['fight.out'], out: 1 }), null);
  assert.equal(send({ ...valid['campaign.bloodied'], shown: 'yes' }), null);
  for (const bothSides of [undefined, null, 1, 'false']) assert.equal(send({ ...valid['table.text'], bothSides }), null);
});

test('a change of hit points: amounts, targets, and half for damage only', () => {
  const change = valid['hp.change'];
  const all = (n: number, half = false): object[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, half }));
  for (const what of ['damage', 'heal', 'max', 'temp']) {
    const cmd = { ...change, what, targets: all(200) };
    for (const amount of [1, 999]) assert.ok(send({ ...cmd, amount }), `${what} ${amount}`);
    assert.equal(send({ ...cmd, amount: 0 }) !== null, what === 'temp', `${what} 0`);
    for (const amount of [-1, 1000, 1.5, '3', null]) assert.equal(send({ ...cmd, amount }), null, `${what} ${amount}`);
    assert.equal(send({ ...cmd, amount: 1, targets: all(2, true) }) !== null, what === 'damage', `${what} half`);
  }
  assert.deepEqual(cmdOf({ ...change, targets: [{ id: 't1', half: true, x: 1 }] }), { ...change, targets: [{ id: 't1', half: true }] });
  for (const part of [
    { what: 'kill' }, { targets: [] }, { targets: all(201) }, { targets: null }, { targets: ['t1'] },
    { targets: [...all(2), ...all(1)] }, { targets: [{ id: 't1' }] }, { targets: [{ id: 'a b', half: false }] },
  ]) assert.equal(send({ ...change, ...part }), null, JSON.stringify(part).slice(0, 200));
  const largest = Array.from({ length: 200 }, (_, i) => ({ id: String(i).padStart(22, 'x'), half: false }));
  const raw = JSON.stringify({ t: 'cmd', id: 1e6, cmd: { ...change, targets: largest } });
  assert.ok(parseClientMessage(raw) && raw.length < 16 * 1024, `${raw.length}`);
});

test('only its own four commands are open to a phone, and nobody else has them', () => {
  const open = Object.entries(COMMAND_ROLES).filter(([, roles]) => roles.includes('player'));
  assert.deepEqual(open.map(([name]) => name).sort(), ['player.ask', 'player.cancel', 'player.move', 'player.release']);
  assert.ok(open.every(([, roles]) => roles.length === 1));
});

test('commands of phones: squares, input, nobody to replace, and the address', () => {
  const move = valid['player.move'];
  assert.deepEqual(cmdOf({ ...move, tokenId: 't1', mapId: 'm1' }), move, 'it cannot name a token or a map');
  for (const square of [null, {}, { col: 1 }, { col: 1.5, row: 0 }, { col: '1', row: 0 }, { col: 1e300, row: 0 }]) {
    for (const field of ['from', 'to']) {
      assert.equal(send({ ...move, [field]: square }), null, `${field} ${JSON.stringify(square)}`);
    }
  }
  for (const input of ['drag', 'tap', 'keys', 'pad']) assert.ok(send({ ...move, input }), input);
  for (const input of ['camera', '', null]) assert.equal(send({ ...move, input }), null, String(input));
  const approve = { ...valid['phone.approve'], replaces: null };
  assert.deepEqual(cmdOf(approve), approve);
  for (const index of [0, 7]) assert.ok(send({ ...valid['phone.address'], index }), String(index));
  for (const index of [-1, 0.5, '0', null, 1e300]) {
    assert.equal(send({ ...valid['phone.address'], index }), null, String(index));
  }
});

test('handouts: names, texts and turns', () => {
  const add = valid['handout.text'];
  const edit = valid['handout.edit'];
  assert.deepEqual(cmdOf({ ...add, text: ' Map ', body: 'a\r\nb ' }), { ...add, text: 'Map', body: 'a\nb' });
  assert.ok(send({ ...add, body: '' }), 'for the server to answer');
  for (const cmd of [add, edit]) {
    assert.ok(send({ ...cmd, text: 'x'.repeat(60), body: 'x'.repeat(600) }));
    for (const part of [{ text: 'x'.repeat(61) }, { text: '' }, { text: 'a\nb' }, { body: 'x'.repeat(601) }, { body: 5 }]) {
      assert.equal(send({ ...cmd, ...part }), null, JSON.stringify(part));
    }
  }
  assert.equal(send({ ...add, body: null }), null);
  const picture = { ...edit, body: null, base: null };
  assert.deepEqual(cmdOf(picture), picture);
  for (const part of [{ body: null }, { base: null }, { base: 'a b' }]) assert.equal(send({ ...edit, ...part }), null, JSON.stringify(part));
  for (const turn of [0, 90, 180, 270]) assert.ok(send({ ...valid['handout.turn'], turn }), String(turn));
  for (const turn of [45, 360, -90, '90', null]) assert.equal(send({ ...valid['handout.turn'], turn }), null, String(turn));
});
