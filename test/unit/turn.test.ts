import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TableToken } from '../../src/shared/protocol.ts';
import { arrowheads, PHONE_MIN_HEAD_PX, turnWords } from '../../src/web/common/turn.ts';

const token = (id: string, label: string): TableToken => ({
  id, label, kind: 'monster', art: 'goblin', size: 'medium', conditions: [], col: 0, row: 0, movable: false, bloodied: false,
});

test('the words of a turn', () => {
  const tokens = [token('a', 'Goblin 1'), token('b', '')];
  assert.equal(turnWords({ tokenId: 'a' }, tokens), 'Goblin 1\'s turn');
  assert.equal(turnWords({ tokenId: 'b' }, tokens), 'A monster\'s turn');
  assert.equal(turnWords({ name: 'Kira' }, []), 'Kira\'s turn');
  assert.equal(turnWords({ tokenId: 'gone' }, tokens), '');
});

test('four arrowheads outside the square, at least 14 px at every scale', () => {
  for (const side of [10, 20, 40, 80, 320]) {
    const heads = arrowheads(side).split('Z').filter(Boolean);
    assert.equal(heads.length, 4);
    for (const head of heads) {
      const n = head.match(/-?[\d.]+/g)!.map(Number);
      const [tx, ty, ax, ay, bx, by] = n as [number, number, number, number, number, number];
      assert.ok([[tx, ty], [ax, ay], [bx, by]].every(([x, y]) => x! < 0 || x! > side || y! < 0 || y! > side), head);
      const width = Math.hypot(ax - bx, ay - by);
      const length = Math.hypot((ax + bx) / 2 - tx, (ay + by) / 2 - ty);
      assert.ok(width >= 14 && length >= 14 && width <= 36.2, `${width} x ${length} at ${side}`);
    }
  }
  // Smaller squares on a phone: the arrowheads must not hide the tokens around it.
  const [x = 0, y = 0, ax = 0, ay = 0, bx = 0, by = 0] = arrowheads(13, PHONE_MIN_HEAD_PX).match(/-?[\d.]+/g)!.map(Number);
  assert.ok(Math.abs(Math.hypot((ax + bx) / 2 - x, (ay + by) / 2 - y) - PHONE_MIN_HEAD_PX) < 0.2);
});
