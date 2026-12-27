import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originAt } from '../../src/shared/player-origin.ts';

test('the origin on the next port', () => {
  assert.equal(originAt('http:', 'localhost:3000', 1), 'http://localhost:3001');
  assert.equal(originAt('https:', '192.168.1.20:3443', 1), 'https://192.168.1.20:3444');
  assert.equal(originAt('http:', 'pc.local', 1), 'http://pc.local:81');
  assert.equal(originAt('http:', 'pc.local:81', -1), 'http://pc.local');
  assert.equal(originAt('https:', 'pc.local', 1), 'https://pc.local:444');
  assert.equal(originAt('https:', 'pc.local:444', -1), 'https://pc.local');
});
