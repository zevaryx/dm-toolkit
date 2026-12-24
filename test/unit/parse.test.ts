import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClientMessage } from '../../src/shared/parse.ts';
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
    status: { screen: { w: 1920, h: 1080, dpr: 1 }, audioReady: true, map: 'ready' },
  },
  'test.running': { name: 'test.running' },
  'test.sample': {
    name: 'test.sample',
    sample: { second: 119, frames: 0, videoStalls: 2, soundOk: true },
  },
  'test.failed': { name: 'test.failed', reason: 'no-sound' },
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
