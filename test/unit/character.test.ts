import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abilityModifier, artForClass, shortName, withMaxHp } from '../../src/shared/character.ts';
import { artUrl } from '../../src/shared/protocol.ts';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';

test('the starter picture is that of the class named first', () => {
  for (const [text, art] of [
    ['Fighter 3, Wizard 2', 'fighter'], ['Wizard 2 / Fighter 3', 'wizard'], ['ROGUE 5', 'rogue'], ['Level 4 Bard', 'bard'],
    ['Sorcerer 1', 'wizard'], ['Gunslinger 3', 'fighter'], ['constructor 1', 'fighter'], ['', 'fighter'], [null, 'fighter'],
  ] as const) assert.equal(artForClass(text), art, String(text));
  for (const name of ['Artificer', 'Barbarian', 'Cleric', 'Druid', 'Monk', 'Paladin', 'Ranger', 'Warlock']) {
    assert.ok(STARTER_TOKENS.some(({ id }) => id === artForClass(name)), name);
  }
});

test('the modifier of a score', () => {
  assert.deepEqual([1, 8, 9, 10, 11, 12, 30].map(abilityModifier), [-5, -1, -1, 0, 0, 1, 10]);
});

test('a new maximum keeps the damage taken', () => {
  const hp = (now: number, max: number, temp = 0): { now: number; max: number; temp: number } => ({ now, max, temp });
  for (const [before, max, after, what] of [
    [hp(38, 44), 52, hp(46, 52), 'up by 8'], [hp(44, 44), 52, hp(52, 52), 'unhurt'], [hp(1, 44), 45, hp(2, 45), 'nearly down'],
    [hp(0, 44), 52, hp(0, 52), 'down stays down'], [hp(0, 44), 20, hp(0, 20), 'down, and lower'],
    [hp(38, 44), 40, hp(38, 40), 'lower, and still above'], [hp(38, 44), 30, hp(30, 30), 'lower than now'],
    [hp(38, 44, 7), 52, hp(46, 52, 7), 'temporary ones stay'], [hp(38, 44, 7), 44, hp(38, 44, 7), 'the same'],
    [null, 44, hp(44, 44), 'none before'], [hp(38, 44, 7), null, null, 'no longer tracked'], [null, null, null, 'none at all'],
  ] as const) assert.deepEqual(withMaxHp(before, max), after, what);
});

test('a name is shortened to its first whole words that fit', () => {
  for (const [full, short] of [
    ['Kira', 'Kira'], ['Mirabel Tho', 'Mirabel Tho'], ['Mirabel Thornwick Ashgrove', 'Mirabel'], ['Al Bo Cy Dee Eff', 'Al Bo Cy Dee'],
    ['Bartholomewson the Third', 'Bartholomews'], ['\u{1F409}'.repeat(14), '\u{1F409}'.repeat(12)], ['Twelve Chars', 'Twelve Chars'],
  ] as const) assert.equal(shortName(full), short);
});

test('a picture address comes from a starter id or a path', () => {
  assert.equal(artUrl('goblin'), '/art/goblin.svg');
  const id = 'Ab-_'.repeat(5) + 'Cd';
  assert.equal(artUrl(`portrait/${id}`), `/portrait/${id}`);
  assert.equal(artUrl(`pictures/${id}/picture.jpg`), `/pictures/${id}/picture.jpg`);
});

test('any other picture gives a starter picture, and never another address', () => {
  const id = 'A'.repeat(22);
  for (const art of [
    '', 'nobody', 'Goblin', ' goblin', 'goblin\n', '../goblin', 'goblin.svg', 'constructor', '/', '//evil.example/x', 'https://evil.example/x.png',
    'portrait/', `portrait/${id}x`, `portrait/${id.slice(1)}`, `portrait/${id}\n`, `portrait/${id}/..`, `/portrait/${id}`, `portrait/${id.slice(1)}.`,
    `pictures/${id}`, `pictures/${id}/original`, `pictures/${id}/thumb.jpg`, `pictures/${id}/picture.jpg?x`, `pictures/${id}/pictureXjpg`,
    `pictures/../../${id}/picture.jpg`, `x/pictures/${id}/picture.jpg`,
  ]) assert.equal(artUrl(art), '/art/fighter.svg', JSON.stringify(art));
});
