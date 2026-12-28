import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abilityModifier, artForClass } from '../../src/shared/character.ts';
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

test('a picture address comes from a starter id or a path', () => {
  assert.equal(artUrl('goblin'), '/art/goblin.svg');
  assert.equal(artUrl('portrait/AbC'), '/portrait/AbC');
  assert.equal(artUrl('pictures/AbC/picture.jpg'), '/pictures/AbC/picture.jpg');
});
