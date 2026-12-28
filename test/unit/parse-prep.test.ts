/** The commands of rules, characters, scenes and campaign files. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClientMessage } from '../../src/shared/parse.ts';
import type { Command, CommandOf } from '../../src/shared/protocol.ts';

const send = (cmd: unknown): Command | null => parseClientMessage(JSON.stringify({ t: 'cmd', id: 1, cmd }))?.cmd ?? null;
function refused(...bad: unknown[]): void {
  for (const cmd of bad) assert.equal(send(cmd), null, JSON.stringify(cmd));
}
function accepted(...good: unknown[]): void {
  for (const cmd of good) assert.deepEqual(send(cmd), cmd, JSON.stringify(cmd));
}
const x = (n: number): string => 'x'.repeat(n);

const details = {
  fullName: 'Kira Stone', classLevel: 'Fighter 3', ac: 18, speed: '30 ft.', passive: 12,
  abilities: { str: 16, dex: 12, con: 14, int: 10, wis: 9, cha: 8 },
};
const nothing = {
  fullName: null, classLevel: null, ac: null, speed: null, passive: null,
  abilities: { str: null, dex: null, con: null, int: null, wis: null, cha: null },
};
const rules = { edition: '2024', id: 'm-goblin-warrior' };
const monster = {
  name: 'token.add', mapId: 'm1', kind: 'monster', art: 'goblin', text: 'Goblin', label: '', size: 'small',
  count: 3, near: { col: 1, row: 1 }, hp: 10, rules, player: null,
};
const player = {
  ...monster, kind: 'player', text: 'Kira', count: 1, rules: null, player: { details, modifier: 1, portraitId: 'p1' },
};
const save = { name: 'character.save', tokenId: 't1', details, modifier: 2, hp: { seen: 44, max: 52 } };
const sound = { musicId: 's1', ambienceIds: ['s2'], musicVolume: 50, ambienceVolume: 40 };
const scene = { name: 'scene.add', text: 'Ambush', mapId: 'm1', handoutId: 'h1', sound };
const edit = { ...scene, name: 'scene.edit', sceneId: 'c1' };

test('a new monster may have a stat block, and a new player details', () => {
  accepted(monster, { ...monster, rules: null }, player, { ...player, player: null },
    { ...player, player: { details: null, modifier: 0, portraitId: null } });
  refused({ ...monster, player: player.player }, { ...player, rules },
    { ...monster, rules: 'm-goblin' }, { ...monster, rules: [] }, { ...player, player: 1 }, { ...player, player: {} },
    { ...player, player: { ...player.player, details: 'x' } }, { ...player, player: { ...player.player, modifier: 21 } },
    { ...player, player: { ...player.player, modifier: null } }, { ...player, player: { ...player.player, portraitId: '../x' } });
});

test('a reference to the rules has an edition and an id without anything of a path', () => {
  const at = (ref: unknown): unknown => ({ name: 'token.rules', tokenId: 't1', rules: ref });
  accepted(at(rules), at({ edition: '2014', id: '0' }), at({ edition: '2014', id: x(80) }));
  refused(at(null), at({ edition: '2014' }), at({ id: 'm-goblin' }), at({ edition: 2014, id: 'm-goblin' }),
    ...['', x(81), 'M-goblin', '-goblin', 'm_goblin', '../m', 'm-goblin\n', 'm goblin', 5].map((id) => at({ edition: '2024', id })));
});

test('a portrait stands beside a starter picture', () => {
  const portrait = { name: 'token.portrait', tokenId: 't1', portraitId: 'p1', art: 'wizard' };
  accepted(portrait, { ...portrait, portraitId: null });
  refused({ ...portrait, art: 'castle' }, { ...portrait, art: 'portrait/abc' }, { ...portrait, art: null }, { ...portrait, portraitId: 5 });
});

test('details: every field is there, and each number and text is within its limits', () => {
  const part = (change: object): unknown => ({ ...save, details: { ...details, ...change } });
  const ability = (change: object): unknown => part({ abilities: { ...details.abilities, ...change } });
  accepted(save, { ...save, details: nothing }, { ...save, hp: null },
    part({ fullName: x(100), classLevel: x(60), speed: x(40) }), part({ ac: 1, passive: 50 }), part({ ac: 50, passive: 1 }),
    ability({ str: 1, cha: 30 }), { ...save, modifier: -10 }, { ...save, modifier: 20 },
    { ...save, hp: { seen: null, max: 999 } }, { ...save, hp: { seen: 1, max: null } });
  refused(part({ fullName: x(101) }), part({ classLevel: x(61) }), part({ speed: x(41) }), part({ fullName: '' }),
    part({ speed: ' ' }), part({ classLevel: 'a\nb' }), part({ classLevel: 5 }),
    part({ ac: 0 }), part({ ac: 51 }), part({ ac: 1.5 }), part({ ac: '18' }), part({ passive: 0 }), part({ passive: 51 }),
    ability({ str: 0 }), ability({ dex: 31 }), ability({ con: 1.5 }), ability({ int: '10' }), part({ abilities: null }),
    { ...save, details: null }, { ...save, details: [] }, { ...save, modifier: -11 }, { ...save, modifier: 21 },
    { ...save, hp: { seen: 0, max: 5 } }, { ...save, hp: { seen: 5, max: 1000 } }, { ...save, hp: { max: 5 } },
    { ...save, hp: { seen: 5 } }, { ...save, hp: 5 });
  for (const key of Object.keys(details)) {
    refused({ ...save, details: Object.fromEntries(Object.entries(details).filter(([k]) => k !== key)) });
  }
  for (const key of Object.keys(details.abilities)) {
    refused(part({ abilities: Object.fromEntries(Object.entries(details.abilities).filter(([k]) => k !== key)) }));
  }
});

test('scenes: names, a map that is needed, and a sound mix that is whole', () => {
  const mix = (change: object): unknown => ({ ...scene, sound: { ...sound, ...change } });
  const six = ['a', 'b', 'c', 'd', 'e', 'f'];
  accepted(scene, edit, { ...scene, handoutId: null, sound: null }, { ...scene, text: x(60) },
    mix({ musicId: null, ambienceIds: [] }), mix({ ambienceIds: six }), mix({ musicVolume: 0, ambienceVolume: 100 }));
  refused(...[scene, edit].flatMap((cmd) => [
    { ...cmd, text: '' }, { ...cmd, text: x(61) }, { ...cmd, text: 5 }, { ...cmd, mapId: null }, { ...cmd, handoutId: 'a b' },
    { ...cmd, sound: 'x' }, { ...cmd, sound: {} },
  ]), { ...edit, sceneId: null },
  mix({ musicId: '../x' }), mix({ ambienceIds: null }), mix({ ambienceIds: [...six, 'g'] }), mix({ ambienceIds: ['a', 'a'] }),
  mix({ ambienceIds: ['a', 5] }), mix({ musicVolume: 101 }), mix({ musicVolume: 55 }), mix({ ambienceVolume: null }), mix({ ambienceVolume: -10 }));
  accepted({ name: 'scene.move', sceneId: 'c1', beforeId: null }, { name: 'scene.start', sceneId: 'c1', leaveFight: null });
  refused({ name: 'scene.start', sceneId: 'c1', leaveFight: true }, { name: 'scene.start', sceneId: 'c1', leaveFight: '' });
});

test('fields that nobody asked for are dropped at every level', () => {
  const extra = { role: 'dm', extra: 1 };
  assert.deepEqual(send({ ...monster, ...extra, rules: { ...rules, ...extra } }), monster);
  assert.deepEqual(send({
    ...player, player: {
      ...player.player, ...extra, details: { ...details, ...extra, abilities: { ...details.abilities, ...extra } },
    },
  }), player);
  assert.deepEqual(send({ ...save, hp: { ...save.hp, ...extra } }), save);
  assert.deepEqual(send({ ...edit, ...extra, sound: { ...sound, ...extra } }), edit);
  const start: CommandOf<'scene.start'> = { name: 'scene.start', sceneId: 'c1', leaveFight: 'f1' };
  assert.deepEqual(send({ ...start, ...extra }), start);
});
