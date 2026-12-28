/** What the attack tests of the player page share: the real server, the real page, and a DM without a page. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import type { Square } from '../../src/shared/protocol.ts';
import type { DmClient } from './dm-client.ts';
import { boxOf, drawn, grid, PORTRAIT } from './phone-rig.ts';
import { openPage, PHONE_KEY, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import type { Server } from './real-helpers.ts';

export interface Player {
  page: Page; problems: string[];
  press(name: string): Promise<void>;
  reads(text: string | RegExp): Promise<void>;
  bar(): Promise<string>;
  bars(text: string): Promise<void>;
  /** Taps the middle of a square. */
  tap(col: number, row: number): Promise<void>;
  /** The squares under the outline, from the token `name`: column, row and side. Null: no outline. */
  outline(name?: string): Promise<{ col: number; row: number; side: number } | null>;
  /** Whether the middle of the token is inside the map area. */
  inView(name?: string): Promise<boolean>;
  isEnabled(name: string): Promise<boolean>;
}
export interface Attack { server: Server; browser: Browser; dm: DmClient }

export async function attack(t: TestContext, options?: Parameters<typeof startServer>[1]): Promise<Attack> {
  const server = await startServer(t, options);
  const browser = await startBrowser(t);
  return { server, browser, dm: await startDmClient(t, server.url) };
}

export function player(page: Page, problems: string[], own = 'Kira'): Player {
  const still = async (name: string): Promise<Awaited<ReturnType<typeof grid>>> => {
    let last = await grid(page, name);
    await until(async () => {
      await page.waitForTimeout(80);
      const next = await grid(page, name);
      const same = next.side === last.side && next.at(0, 0).x === last.at(0, 0).x && next.at(0, 0).y === last.at(0, 0).y;
      last = next;
      return same;
    }, 'the map to stand still');
    return last;
  };
  const p: Player = {
    page, problems,
    press: (name) => page.getByRole('button', { name, exact: true }).click(),
    reads: (text) => page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor(),
    bar: async () => await page.locator('#bar-text').textContent() ?? '',
    async bars(text) {
      await until(async () => await p.bar() === text, `"${text}" in the bar`)
        .catch(async (e: Error) => assert.fail(`${e.message}; it says "${await p.bar()}"`));
    },
    async tap(col, row) {
      const at = (await still(own)).at(col, row);
      await page.touchscreen.tap(at.x, at.y);
    },
    async outline(name = own) {
      if (!await page.locator('#outline').isVisible()) return null;
      const g = await still(name);
      const o = await boxOf(page, '#outline');
      const zero = g.at(-0.5, -0.5);
      return { col: Math.round((o.x - zero.x) / g.side), row: Math.round((o.y - zero.y) / g.side), side: Math.round(o.width / g.side) };
    },
    async inView(name = own) {
      const [a, b] = [await boxOf(page, `.token[data-label="${name}"]`), await boxOf(page, '#viewport')];
      const [x, y] = [a.x + a.width / 2, a.y + a.height / 2];
      return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
    },
    isEnabled: (name) => page.getByRole('button', { name, exact: true }).and(page.locator(':enabled')).isVisible(),
  };
  return p;
}

/** The newest request is approved, also if another phone has the character. */
export async function approveNewest(dm: DmClient): Promise<void> {
  const { phones } = await dm.waitFor((v) => v.phones.waiting.length > 0, 'a request');
  const request = phones.waiting.at(-1) ?? assert.fail('nobody waits');
  await dm.must({ name: 'phone.approve', requestId: request.id, replaces: request.current?.id ?? null });
}

/** A phone of its own that has picked `name` and was approved. */
export async function join(
  { server, browser, dm }: Attack, name = 'Kira', options: BrowserContextOptions = PORTRAIT, url = server.url,
  prepare?: (page: Page) => Promise<void>,
): Promise<Player> {
  const { page, problems } = await openPage(browser, `${url}/play#${PHONE_KEY}`, { ...options, newTable: true }, prepare);
  await page.getByRole('button', { name: new RegExp(`^Play ${name}(, on another phone)?$`) }).click();
  await approveNewest(dm);
  await drawn(page);
  const p = player(page, problems, name);
  await p.bars('Tap Move, then a square.');
  return p;
}

export const place = (page: Page, name: string): Promise<string> => page.locator(`.token[data-label="${name}"]`)
  .evaluate((e) => `${(e as SVGElement).dataset['col']},${(e as SVGElement).dataset['row']}`);
export const stands = (page: Page, name: string, { col, row }: Square): Promise<number> =>
  until(async () => await place(page, name).catch(() => '') === `${col},${row}`, `${name} at ${col}, ${row}`);
export const placeOf = (dm: DmClient, name: string): Square => {
  const { col, row } = dm.view().open.tokens.find((x) => x.name === name) ?? assert.fail(`No ${name}`);
  return { col, row };
};
export const edit = (dm: DmClient, name: string, size: 'tiny' | 'medium' | 'large' | 'huge' | 'gargantuan', text = name): Promise<string> =>
  dm.must({ name: 'token.edit', tokenId: dm.tokenId(name), text, label: text, size });
