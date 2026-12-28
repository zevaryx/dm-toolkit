import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameView, PlayerToken, Square } from '../../src/shared/protocol.ts';
import { chosenWords, distanceWords, followView, OFF, onMap, refusalWords } from '../../src/web/phone/move.ts';
import type { Moving } from '../../src/web/phone/move.ts';

const kira = (col: number, row: number): PlayerToken => ({
  id: 'k', kind: 'player', label: 'Kira', art: 'fighter', size: 'medium', conditions: [], col, row, bloodied: false,
});
const view = (change: Partial<GameView> = {}): GameView => ({
  role: 'player', rev: 1, stage: 'playing', me: { name: 'Kira', art: 'fighter', tokenId: 'k' }, cover: null,
  map: { key: 'm', cols: 10, rows: 8, tilePx: 50, tiles: [null], revealed: '', gridLines: false },
  tokens: [kira(2, 3)], turn: null, playersMayMove: true, ...change,
});
const from: Square = { col: 2, row: 3 };
const to: Square = { col: 5, row: 3 };
const choosing: Moving = { state: 'choosing', key: 'm', from, to };
const sending: Moving = { state: 'sending', key: 'm', from, to };

test('a view without a change leaves the move as it is', () => {
  for (const now of [OFF, choosing, sending]) assert.deepEqual(followView(now, view()), { next: now, wasMoved: false });
});

test('another place of the token ends the choice, and says so', () => {
  assert.deepEqual(followView(choosing, view({ tokens: [kira(2, 4)] })), { next: OFF, wasMoved: true });
  assert.deepEqual(followView({ ...choosing, to: null }, view({ tokens: [kira(3, 3)] })), { next: OFF, wasMoved: true });
  assert.deepEqual(followView(OFF, view({ tokens: [kira(3, 3)] })), { next: OFF, wasMoved: false });
});

test('a token that has grown keeps its chosen square wholly on the map', () => {
  const grown = { ...kira(2, 3), size: 'huge' } as const;
  const at = (square: Square): Moving => ({ ...choosing, to: square });
  assert.deepEqual(followView(at({ col: 9, row: 7 }), view({ tokens: [grown] })), { next: at({ col: 7, row: 5 }), wasMoved: false });
  assert.deepEqual(followView({ ...choosing, to: null }, view({ tokens: [grown] })), { next: { ...choosing, to: null }, wasMoved: false });
  // The nearest place that is left is where it stands: nothing is chosen.
  const corner = { ...kira(7, 5), size: 'huge' } as const;
  const chosen: Moving = { state: 'choosing', key: 'm', from: { col: 7, row: 5 }, to: { col: 9, row: 7 } };
  assert.deepEqual(followView(chosen, view({ tokens: [corner] })), { next: { ...chosen, to: null }, wasMoved: false });
  assert.deepEqual(followView({ ...sending, to: { col: 9, row: 7 } }, view({ tokens: [grown] })).next, { ...sending, to: { col: 9, row: 7 } });
});

test('while a move is sent, the answer decides', () => {
  for (const at of [kira(5, 3), kira(7, 7)]) {
    assert.deepEqual(followView(sending, view({ tokens: [at] })), { next: sending, wasMoved: false });
  }
});

test('a lost token, another map or a cover ends everything without words', () => {
  const others: Partial<GameView>[] = [
    { tokens: [] }, { me: { name: 'Kira', art: 'fighter', tokenId: null } }, { me: { name: 'Kira', art: 'fighter', tokenId: 'new' } },
    { map: { key: 'other', cols: 10, rows: 8, tilePx: 50, tiles: [null], revealed: '', gridLines: false } },
    { cover: 'handout', map: null, tokens: [], me: { name: 'Kira', art: 'fighter', tokenId: null } },
  ];
  for (const now of [choosing, sending]) {
    for (const change of others) assert.deepEqual(followView(now, view(change)), { next: OFF, wasMoved: false });
  }
});

test('the outline stays under a lock', () => {
  assert.deepEqual(followView(choosing, view({ playersMayMove: false })), { next: choosing, wasMoved: false });
});

test('a token stays wholly on the map', () => {
  const map = { cols: 10, rows: 8 };
  assert.deepEqual(onMap({ col: -3, row: 9 }, 'medium', map), { col: 0, row: 7 });
  assert.deepEqual(onMap({ col: 9, row: 7 }, 'huge', map), { col: 7, row: 5 });
  assert.deepEqual(onMap({ col: 1, row: 1 }, 'gargantuan', { cols: 2, rows: 2 }), { col: 0, row: 0 });
});

test('distance is counted as in Measure', () => {
  assert.equal(distanceWords(from, { col: 6, row: 5 }), '4 squares, 20 ft.');
  assert.equal(distanceWords(from, { col: 3, row: 4 }), '1 square, 5 ft.');
  assert.equal(chosenWords(from, { col: 6, row: 3 }), 'Column 7, row 4. 4 squares.');
});

test('the words of a refusal', () => {
  assert.equal(refusalWords('cannot-move', 'Kira'), 'Cannot move there. Ask the DM.');
  assert.equal(refusalWords('moves-off', 'Kira'), 'The DM has turned off moves.');
  assert.equal(refusalWords('stale', 'Kira'), 'Kira was moved. Press Move to choose again.');
  for (const error of ['lost', 'save-failed', 'busy'] as const) assert.equal(refusalWords(error, 'Kira'), 'Move not made. Try again.');
});
