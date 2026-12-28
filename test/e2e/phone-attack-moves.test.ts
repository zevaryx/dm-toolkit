/** Attacks on moving from a phone: what the DM does while a player is choosing, sending or not looking. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attack, edit, join, place, placeOf, stands } from './phone-attack-rig.ts';
import { grid, touch } from './phone-rig.ts';
import { openTable, sampleSquare, startProxy, until } from './real-helpers.ts';

test('behind a handout the DM moves the character far away: afterwards the view follows it', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const id = await a.dm.must({ name: 'handout.text', text: 'Letter', body: 'Hello' });
  const p = await join(a);
  await a.dm.must({ name: 'handout.show', handoutId: id });
  await p.reads('The DM is showing something. Look at the table.');
  await a.dm.moveToken(a.dm.tokenId('Kira'), { col: 36, row: 19 });
  await a.dm.must({ name: 'handout.hide', handoutId: a.dm.view().handouts.up?.id ?? '' });
  await stands(p.page, 'Kira', { col: 36, row: 19 });
  await p.page.waitForTimeout(400);
  assert.equal(await p.inView(), true, 'the own character is out of sight, and nothing says where it is');
});

test('hidden, moved far away and shown again: the view follows the character', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const p = await join(a);
  const tokenId = a.dm.tokenId('Kira');
  await a.dm.must({ name: 'token.shown', tokenId, shown: false });
  await p.bars('Kira is not on the map right now. Ask the DM if that is wrong.');
  await a.dm.moveToken(tokenId, { col: 36, row: 19 });
  await a.dm.must({ name: 'token.shown', tokenId, shown: true });
  await stands(p.page, 'Kira', { col: 36, row: 19 });
  await p.page.waitForTimeout(400);
  assert.equal(await p.inView(), true, 'the own character is out of sight');
});

test('moved far away while the connection was lost: the view follows it on return', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const proxy = await startProxy(t, a.server.port);
  const p = await join(a, 'Kira', undefined, proxy.url);
  proxy.block();
  await a.dm.moveToken(a.dm.tokenId('Kira'), { col: 36, row: 19 });
  await p.reads('Reconnecting…');
  proxy.unblock('discard');
  await stands(p.page, 'Kira', { col: 36, row: 19 });
  await p.page.waitForTimeout(400);
  assert.equal(await p.inView(), true);
});

test('the character grows while a square at the edge is chosen: the outline stays wholly on the map', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 36, row: 18 } });
  const p = await join(a);
  await p.press('Move');
  await p.tap(39, 21);
  assert.deepEqual(await p.outline(), { col: 39, row: 21, side: 1 });
  await edit(a.dm, 'Kira', 'huge');
  await until(async () => (await p.page.locator('.token[data-label="Kira"]').boundingBox())!.width > 100, 'a huge token');
  if (!await p.page.locator('#outline').isVisible()) return; // the choice ended: fine too
  const [o, m] = await p.page.evaluate(() => ['#outline', '.token[data-label="Kira"]'].map((s) => {
    const { x, y, width } = document.querySelector(s)!.getBoundingClientRect();
    return { x, y, width };
  })) as [{ x: number; y: number; width: number }, { x: number; y: number; width: number }];
  const unit = m.width / 3;
  const { col, row } = placeOf(a.dm, 'Kira');
  const right = Math.round((o.x + o.width - m.x) / unit) + col;
  const bottom = Math.round((o.y + o.width - m.y) / unit) + row;
  assert.ok(right <= 40 && bottom <= 22, `the outline reaches column ${right} of 40 and row ${bottom} of 22`);
});

test('huge and tiny characters at the last squares, by tap, pad and drag', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 35, row: 17 }, size: 'huge' });
  const p = await join(a);
  await p.press('Move');
  // 3 squares wide: the picture of the token is not one square.
  const box = (await p.page.locator('.token[data-label="Kira"]').boundingBox())!;
  const unit = box.width / 3;
  const at = (col: number, row: number): { x: number; y: number } => ({ x: box.x + (col - 35 + 0.5) * unit, y: box.y + (row - 17 + 0.5) * unit });
  const last = at(39, 21);
  await p.page.touchscreen.tap(last.x, last.y);
  for (let i = 0; i < 3; i += 1) await p.press('Down');
  for (let i = 0; i < 3; i += 1) await p.press('Right');
  await p.press('Move here');
  await a.dm.waitFor(() => { const { col, row } = placeOf(a.dm, 'Kira'); return col === 37 && row === 19; }, 'the corner');
  await edit(a.dm, 'Kira', 'tiny');
  await until(async () => (await p.page.locator('.token[data-label="Kira"]').boundingBox())!.width < 60, 'a tiny token');
  await p.press('Move');
  await p.tap(39, 21);
  await p.press('Move here');
  await a.dm.waitFor(() => { const { col, row } = placeOf(a.dm, 'Kira'); return col === 39 && row === 21; }, 'the last square');
});

test('the DM locks moves as one is on its way, then allows them: the bar does not go on saying that they are off', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const proxy = await startProxy(t, a.server.port, 150);
  const p = await join(a, 'Kira', undefined, proxy.url);
  await p.press('Move');
  await p.tap(11, 8);
  await p.press('Move here');
  await a.dm.must({ name: 'campaign.moves', allowed: false });
  await p.bars('The DM has turned off moves.');
  await p.page.waitForTimeout(600);
  assert.deepEqual(placeOf(a.dm, 'Kira'), { col: 10, row: 10 });
  await a.dm.must({ name: 'campaign.moves', allowed: true });
  await until(async () => await p.isEnabled('Move here') || await p.isEnabled('Move'), 'moves again');
  await p.page.waitForTimeout(300);
  assert.notEqual(await p.bar(), 'The DM has turned off moves.', 'moves are on, and the bar says that they are off');
});

for (const [what, change, says] of [
  ['another map at the table', async (a) => void await a.dm.starterMap('cave').catch(async () => a.dm.starterMap('sample')), null],
  ['taken off the map', async (a) => void await a.dm.must({ name: 'token.takeOff', mapId: a.dm.view().open.id, tokenId: a.dm.tokenId('Kira') }), 'Kira is not on the map right now. Ask the DM if that is wrong.'],
  ['hidden from players', async (a) => void await a.dm.must({ name: 'token.shown', tokenId: a.dm.tokenId('Kira'), shown: false }), 'Kira is not on the map right now. Ask the DM if that is wrong.'],
  ['its squares hidden', (a) => a.dm.areas('hide'), 'Kira is not on the map right now. Ask the DM if that is wrong.'],
  ['a handout', async (a) => void await a.dm.must({ name: 'handout.show', handoutId: await a.dm.must({ name: 'handout.text', text: 'L', body: 'x' }) }), null],
  ['deleted', async (a) => void await a.dm.must({ name: 'token.delete', tokenId: a.dm.tokenId('Kira') }), null],
  ['another grid', async (a) => {
    const { grid: g, drawLines } = a.dm.play();
    await a.dm.must({ name: 'map.grid', mapId: a.dm.view().open.id, grid: { ...g, cellW: g.cellW * 2, cellH: g.cellH * 2, cols: g.cols / 2, rows: g.rows / 2 }, drawLines });
    await a.dm.areas('reveal');
  }, null],
] as [string, (a: Awaited<ReturnType<typeof attack>>) => Promise<void>, string | null][]) {
  test(`${what}, while a finger drags the outline: nothing is sent, and the page goes on`, async (t) => {
    const a = await attack(t);
    await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
    await a.dm.addToken({ text: 'Tom', at: { col: 12, row: 11 } });
    const sent: string[] = [];
    const p = await join(a, 'Kira', undefined, undefined, async (page) => {
      page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => sent.push(String(payload))));
    });
    await p.press('Move');
    const g = await grid(p.page);
    await p.page.waitForTimeout(200);
    const [from, to] = [g.at(10, 10), g.at(12, 8)];
    const cdp = await p.page.context().newCDPSession(p.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + 20, y: from.y - 20 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await until(async () => /squares?, /.test(await p.bar()), 'the distance');
    await change(a);
    await until(() => p.page.locator('#outline').isHidden(), 'the outline to go');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to.x + 30, y: to.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.page.waitForTimeout(300);
    assert.equal(await p.page.locator('#outline').isVisible(), false);
    assert.equal(sent.some((m) => m.includes('player.move')), false, 'nothing was sent');
    if (says) await p.bars(says);
    if (what === 'deleted') await p.reads('Your character was removed from the game.');
    if (what === 'a handout') {
      await a.dm.must({ name: 'handout.hide', handoutId: a.dm.view().handouts.up?.id ?? '' });
      await until(() => p.isEnabled('Move'), 'moves again');
    }
    if (what === 'another grid') {
      await until(() => p.isEnabled('Move'), 'moves again');
      const own = placeOf(a.dm, 'Kira');
      await stands(p.page, 'Kira', own);
      assert.equal(await p.inView(), true);
      await p.press('Move');
      await p.press('Up');
      await p.press('Move here');
      await stands(p.page, 'Kira', { col: own.col, row: own.row - 1 });
    }
    assert.deepEqual(p.problems, []);
  });
}

test('renamed and given another picture and size while playing and choosing: the page follows, and the move still counts', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const p = await join(a);
  await p.press('Move');
  await p.tap(12, 8);
  await a.dm.must({ name: 'token.edit', tokenId: a.dm.tokenId('Kira'), text: 'Zed', label: 'Zed', size: 'large' });
  await until(async () => await p.page.locator('#my-name').textContent() === 'Zed', 'the new name');
  assert.equal(await p.page.locator('#pad-label').textContent(), 'Move Zed');
  await p.press('Move here');
  await stands(p.page, 'Zed', { col: 12, row: 8 });
});

test('the allowed table moves the character while the phone is choosing, and a stale Move here cannot undo it', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const table = await openTable(a.browser, a.server.url);
  const proxy = await startProxy(t, a.server.port);
  const p = await join(a, 'Kira', undefined, proxy.url);
  await p.press('Move');
  await p.tap(11, 9);
  proxy.block();
  for (const [c, r] of [[10, 10], [14, 12]] as const) {
    const { x, y } = sampleSquare(c, r);
    await table.page.mouse.click(x, y);
  }
  await a.dm.waitFor(() => placeOf(a.dm, 'Kira').col === 14, 'the mouse move');
  await p.press('Move here');
  proxy.unblock('resend');
  await p.bars('Kira was moved. Press Move to choose again.');
  await stands(p.page, 'Kira', { col: 14, row: 12 });
  assert.deepEqual(placeOf(a.dm, 'Kira'), { col: 14, row: 12 });
});

test('a second finger during a drag of the outline, a pinch, and a finger that stays', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const p = await join(a);
  await p.press('Move');
  await p.tap(11, 9);
  const g = await grid(p.page);
  const [from, to] = [g.at(11, 9), g.at(9, 12)];
  const other = { x: 60, y: 600 };
  // Drag, then a second finger, spread, and lift one after the other.
  await touch(p.page, [from], [{ x: from.x - 20, y: from.y + 20 }], [to], [to, other], [{ x: to.x + 10, y: to.y - 30 }, { x: 50, y: 620 }], [{ x: to.x + 10, y: to.y - 30 }],
    [{ x: to.x + 60, y: to.y - 30 }], []);
  await p.page.waitForTimeout(300);
  assert.deepEqual(await p.outline(), { col: 11, row: 9, side: 1 }, 'the choice from before the drag');
  await p.press('Move here');
  await stands(p.page, 'Kira', { col: 11, row: 9 });
});

test('the phone is turned while a square is chosen: the same square is sent, and everything fits', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const p = await join(a);
  await p.press('Move');
  await p.tap(12, 7);
  for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
    await p.page.setViewportSize(size);
    await p.page.waitForTimeout(300);
    assert.deepEqual(await p.outline(), { col: 12, row: 7, side: 1 }, JSON.stringify(size));
  }
  await p.press('Move here');
  await stands(p.page, 'Kira', { col: 12, row: 7 });
});

test('fit and the load test start as a move is on its way: the page is covered and comes back able to move', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await openTable(a.browser, a.server.url);
  const proxy = await startProxy(t, a.server.port, 100);
  const p = await join(a, 'Kira', undefined, proxy.url);
  for (const [open, close] of [[{ name: 'fit.open' }, { name: 'fit.cancel' }], [{ name: 'test.start', url: null }, { name: 'test.stop' }]] as const) {
    const { col, row } = placeOf(a.dm, 'Kira');
    await p.press('Move');
    await p.press('Up');
    await a.dm.must(open);
    await p.press('Move here').catch(() => undefined);
    await p.reads('The DM is setting up the table.');
    assert.equal(await p.page.locator('.token').count(), 0);
    await p.page.waitForTimeout(400); // the move is refused before the cover goes
    await a.dm.must(close);
    await until(() => p.isEnabled('Move'), 'moves again', 20_000);
    assert.deepEqual(placeOf(a.dm, 'Kira'), { col, row }, 'nothing moves behind the cover');
    await stands(p.page, 'Kira', { col, row });
  }
});

test('two tabs: the older one says so, "Use this tab" takes over, and only one plays', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  const p = await join(a);
  const second = await p.page.context().newPage();
  await second.goto(`${a.server.url}/play`);
  await p.reads('The player page is open in another tab.');
  assert.equal(await p.page.locator('.token').count(), 0);
  await a.server.stop();
  await a.server.start();
  await second.waitForTimeout(4000); // both have noticed, and the newer one is back
  await until(() => second.locator('#lost').isHidden(), 'the second tab');
  await second.locator('.token').first().waitFor();
  await p.press('Use this tab');
  await until(() => p.isEnabled('Move'), 'the first tab');
  assert.equal(await place(p.page, 'Kira'), '10,10');
  await second.getByText('The player page is open in another tab.').waitFor();
});

test('the player and the DM move the same character at the same moment, many times: all screens agree afterwards', { timeout: 200_000 }, async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 10, row: 10 } });
  await a.dm.addToken({ text: 'Tom', at: { col: 12, row: 10 } });
  const proxy = await startProxy(t, a.server.port, 15);
  const [p, q] = [await join(a, 'Kira', undefined, proxy.url), await join(a, 'Tom')];
  let taken = 0;
  for (let i = 0; i < 40; i += 1) {
    await until(() => p.isEnabled('Move'), 'Move');
    await p.press('Move');
    await p.press(i % 2 ? 'Up' : 'Down');
    // Not a click by the test tool, which would wait for a button that the DM's move has just taken away.
    const sending = p.page.evaluate(() => document.querySelector<HTMLButtonElement>('#move-here')!.click());
    await p.page.waitForTimeout(i * 3 % 90);
    await a.dm.moveToken(a.dm.tokenId('Kira'), { col: 9 + (i % 4), row: 10 });
    await sending;
    await p.page.waitForTimeout(350);
    const truth = placeOf(a.dm, 'Kira');
    if (truth.row === 10) taken += 1;
    assert.equal(await place(p.page, 'Kira'), `${truth.col},${truth.row}`, `round ${i}, on its own phone`);
    assert.equal(await place(q.page, 'Kira'), `${truth.col},${truth.row}`, `round ${i}, on the other phone`);
    if (await p.isEnabled('Cancel')) await p.press('Cancel');
  }
  t.diagnostic(`the DM was last in ${taken} of 40`);
  assert.deepEqual([...p.problems, ...q.problems], []);
});

test('a handout, a map switch and a wake while the view is zoomed and panned: My character always finds it', async (t) => {
  const a = await attack(t);
  await a.dm.addToken({ text: 'Kira', at: { col: 5, row: 5 } });
  const sample = a.dm.view().open.id;
  const p = await join(a);
  await p.press('Zoom in');
  await p.press('Whole map');
  const cave = await a.dm.starterMap('cave');
  await a.dm.areas('reveal');
  await p.reads('Kira is not on the map right now. Ask the DM if that is wrong.');
  assert.equal(await p.isEnabled('My character'), false);
  await a.dm.must({ name: 'token.place', mapId: cave, near: { col: 27, row: 19 } });
  await until(() => p.isEnabled('Move'), 'the character');
  await p.page.waitForTimeout(300);
  assert.equal(await p.inView(), true, 'placed on the new map');
  await p.press('My character');
  await a.dm.must({ name: 'table.show', mapId: sample });
  await stands(p.page, 'Kira', { col: 5, row: 5 });
  await p.page.waitForTimeout(300);
  assert.equal(await p.inView(), true, 'back on the first map');
  assert.deepEqual(p.problems, []);
});
