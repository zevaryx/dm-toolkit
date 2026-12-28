/** The rules that come with the app, finding in them, and the credits. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createRules } from '../../src/server/rules.ts';
import { RULES_ID, TOKEN_SIZES } from '../../src/shared/protocol.ts';
import type { Edition } from '../../src/shared/protocol.ts';
import { nameWithoutNumber, RULES_CREDITS, searchRules } from '../../src/shared/rules.ts';
import type { Block, Inline, RulesEntry, RulesIndex, RulesKind } from '../../src/shared/rules.ts';
import { STARTER_TOKENS } from '../../src/shared/starters.ts';

const file = (path: string): URL => new URL(`../../${path}`, import.meta.url);
const EDITIONS: readonly Edition[] = ['2014', '2024'];
const COUNTS: Record<Edition, Record<RulesKind, number>> = {
  2014: { monster: 322, spell: 319, condition: 15, item: 495 },
  2024: { monster: 331, spell: 339, condition: 15, item: 465 },
};
const FIRST: Record<RulesKind, string> = { monster: 'm-', spell: 's-', condition: 'c-', item: 'i-' };

const lines: string[] = [];
const rules = createRules({ dir: new URL('../../assets/rules', import.meta.url).pathname, log: (line) => lines.push(line) });
async function read(edition: Edition): Promise<{ index: RulesIndex; entries: RulesEntry[] }> {
  const index = (await rules.index(edition))?.index ?? assert.fail(lines.join('\n'));
  const entries: RulesEntry[] = [];
  for (const [id] of index.rows) entries.push((await rules.entry({ edition, id })) ?? assert.fail(id));
  return { index, entries };
}

function* parts(inlines: readonly Inline[]): Generator<string | { to: string; text: string }> {
  for (const part of inlines) {
    if (typeof part === 'string' || 'to' in part) yield part;
    else yield* parts('b' in part ? part.b : part.i);
  }
}
function linesOf(block: Block): Inline[][] {
  if ('h' in block) return [[block.h]];
  if ('p' in block) return [block.p];
  if ('list' in block) return block.list;
  return [[block.table.name], ...block.table.head, ...block.table.rows.flat()];
}

for (const edition of EDITIONS) {
  test(`${edition}: every entry, link, picture and size is right, and there are as many as in the document`, async () => {
    const { index, entries } = await read(edition);
    assert.equal(index.edition, edition);
    const ids = new Set(entries.map((e) => e.id));
    assert.equal(ids.size, entries.length, 'no id twice');
    const counts = { monster: 0, spell: 0, condition: 0, item: 0 };
    for (const { id, kind, name, line, facts, body, monster } of entries) {
      counts[kind] += 1;
      assert.match(id, RULES_ID);
      assert.ok(id.startsWith(FIRST[kind]), id);
      assert.ok(name === name.trim() && name !== '' && line !== '', id);
      assert.ok(body.length > 0 || id === 'm-giant-fly', `${id} has a text`); // which does nothing but fly
      for (const inlines of [...facts.map(([, value]) => value), ...body.flatMap(linesOf)]) {
        for (const part of parts(inlines)) {
          if (typeof part !== 'string') assert.ok(ids.has(part.to), `${id} has a link to ${part.to}`);
          // What is left of Markdown or HTML would be read out as it is.
          else assert.doesNotMatch(part, /\*\*|<\/?[a-z]+>|\]\(|\r|\|/, id);
        }
      }
      for (const block of body) {
        if ('table' in block) for (const row of block.table.rows) assert.equal(row.length, block.table.head.length, id);
      }
      if (!monster) continue;
      assert.ok(STARTER_TOKENS.some((art) => art.id === monster.art), `${id} has the picture ${monster.art}`);
      assert.ok(TOKEN_SIZES.includes(monster.size), id);
      assert.match(monster.dice, /^\d+d\d+( [+−-] \d+)?$/, id);
      if (edition === '2014') assert.equal(monster.initiative, Math.floor((monster.abilities[1] - 10) / 2), id);
    }
    assert.deepEqual(counts, COUNTS[edition]);
  });
}

test('no id that was released is gone, and conditions have the same one in both editions', async () => {
  const released = (await readFile(file('test/data/rules-ids.txt'), 'utf8')).trim().split('\n');
  const now = new Set<string>();
  const conditions: string[][] = [];
  for (const edition of EDITIONS) {
    const { rows } = (await read(edition)).index;
    for (const [id] of rows) now.add(`${edition} ${id}`);
    conditions.push(rows.filter((row) => row[2] === 'condition').map((row) => row[0]).sort());
  }
  assert.deepEqual(released.filter((id) => !now.has(id)), []);
  assert.deepEqual([...now].filter((id) => !released.includes(id)), [], 'a new id goes into the list');
  assert.deepEqual(conditions[0], conditions[1]);
});

test('some numbers and texts are as printed', async () => {
  const entry = async (edition: Edition, id: string): Promise<RulesEntry> =>
    (await rules.entry({ edition, id })) ?? assert.fail(id);
  const { monster, line } = await entry('2024', 'm-goblin-warrior');
  assert.equal(line, 'Monster · Challenge 1/4');
  assert.deepEqual(monster && [monster.ac, monster.hp, monster.dice, monster.initiative, monster.size, monster.art],
    ['15', 10, '3d6', 2, 'small', 'goblin']);
  assert.deepEqual((await entry('2014', 'm-goblin')).monster?.hp, 7);
  assert.equal((await entry('2024', 's-fireball')).line, 'Spell · Level 3');
});

const row = (name: string, kind: RulesKind = 'item'): RulesIndex['rows'][number] => [`x-${name}`, name, kind, ''];
const names = (rows: RulesIndex['rows']): string[] => rows.map((r) => r[1]);

test('names that begin with the typed text come first, then those with a word that does, then the rest', () => {
  const rows = [row('Smite Ale'), row('Bag of Ale'), row('Whale', 'monster'), row('ale'), row('Alembic'), row('Male-Alembic')];
  assert.deepEqual(names(searchRules(rows, 'ale', null)), ['ale', 'Alembic', 'Bag of Ale', 'Male-Alembic', 'Smite Ale', 'Whale']);
  assert.deepEqual(names(searchRules(rows, ' ALE ', 'monster')), ['Whale']);
  assert.deepEqual(names(searchRules(rows, '', 'item')), ['ale', 'Alembic', 'Bag of Ale', 'Male-Alembic', 'Smite Ale']);
  assert.deepEqual(searchRules(rows, 'beholder', null), []);
  assert.deepEqual(searchRules([], '', null), []);
});

test('capitals, accents and apostrophes do not matter, and signs are only signs', () => {
  const rows = [row("Hunter's Mark"), row('Leomund’s Hut'), row('Fée'), row('Potion (Greater)')];
  const one = (typed: string): string[] => names(searchRules(rows, typed, null));
  for (const typed of ['hunters mark', 'HUNTER’S', "hunter's  m"]) assert.deepEqual(one(typed), ["Hunter's Mark"], typed);
  assert.deepEqual(one('leomunds'), ['Leomund’s Hut']);
  assert.deepEqual(one('fee'), ['Fée']);
  assert.deepEqual(one('fe\u0301e'), ['Fée']);
  assert.deepEqual(one('(gre'), ['Potion (Greater)']);
  assert.deepEqual(one('.*'), []);
});

test('the same monsters differ only in the number at the end', () => {
  assert.deepEqual(['Goblin 1', 'Goblin 12', 'Goblin', 'Goblin Boss 1', 'Unit7', '7'].map(nameWithoutNumber),
    ['Goblin', 'Goblin', 'Goblin', 'Goblin Boss', 'Unit7', '7']);
});

test('the README has the credits word for word, and their links are in the text', async () => {
  const readme = await readFile(file('README.md'), 'utf8');
  assert.equal(RULES_CREDITS.length, 2);
  for (const { text, links } of RULES_CREDITS) {
    assert.ok(readme.includes(`\n${text}\n`));
    assert.deepEqual(text.match(/https:\/\/\S+?(?=[.,]?(?:\s|$))/g), links);
  }
});
