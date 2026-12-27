/** Whatever starter sounds there are, their files must be there and be what the list says. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { STARTER_SOUNDS } from '../../src/server/starter-sounds.ts';
import { cleanName, cleanTags } from '../../src/shared/parse.ts';
import { SOUND_LIMITS } from '../../src/shared/protocol.ts';
import { check } from './sound-samples.ts';

test('every starter sound has a good file, and values the library takes', async () => {
  assert.equal(new Set(STARTER_SOUNDS.map((s) => s.id)).size, STARTER_SOUNDS.length);
  assert.ok(STARTER_SOUNDS.length <= SOUND_LIMITS.sounds);
  for (const { id, name, group, tags, format, durationMs, quick } of STARTER_SOUNDS) {
    assert.match(id, /^[a-z0-9-]{1,40}$/);
    assert.equal(cleanName(name, SOUND_LIMITS.name), name);
    assert.deepEqual(cleanTags([...tags]), tags, id);
    if (group === 'effect') assert.ok(durationMs <= SOUND_LIMITS.effectMs, id);
    if (quick !== null) assert.ok(group === 'effect' && Number.isInteger(quick) && quick >= 0 && quick < SOUND_LIMITS.quick, id);
    const file = await readFile(fileURLToPath(new URL(`../../assets/sounds/${id}.${format}`, import.meta.url)));
    const facts = await check(file);
    assert.deepEqual([facts.format, facts.durationMs], [format, durationMs], `${id}: use these in starter-sounds.ts`);
  }
  const places = STARTER_SOUNDS.map((s) => s.quick).filter((quick) => quick !== null);
  assert.equal(new Set(places).size, places.length, 'one effect for each quick place');
});
