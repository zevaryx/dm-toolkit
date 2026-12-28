/** What the tests of fights, hit points, notes and handouts on the real server share. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import type { DmToken, DmView, ServerMessage } from '../../src/shared/protocol.ts';
import { joinAsDm, openPage, openTable, sleep, startBrowser, startDmClient, startServer, until } from './real-helpers.ts';
import type { Opened, Server } from './real-helpers.ts';
import type { DmClient } from './dm-client.ts';

export const LAPTOP = { viewport: { width: 1440, height: 900 } };
export const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true };
export const NARROW = { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true };

export interface Dm extends Opened {
  view(): DmView;
  tokens: Locator; fight: Locator; maps: Locator; setup: Locator; sheet: Locator; strip: Locator; message: Locator;
  bar: Locator; dialog: Locator;
  tab(name: string): Promise<void>;
}

/** A signed-in DM page, with the newest view that it was sent. */
export async function openDm(browser: Browser, url: string, options: BrowserContextOptions, prepare?: (page: Page) => Promise<void>): Promise<Dm> {
  let view: DmView | null = null;
  const opened = await openPage(browser, url, options, async (page) => {
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload)) as ServerMessage;
      if (message.t === 'view' && message.view.role === 'dm') view = message.view;
    }));
    await prepare?.(page);
  });
  const { page } = opened;
  await joinAsDm(page);
  return {
    ...opened, view: () => view ?? assert.fail('No view'),
    tokens: page.locator('#tokens'), fight: page.locator('#fight'), maps: page.locator('#maps'), setup: page.locator('#setup'),
    sheet: page.locator('.sheet'), strip: page.locator('#turn-strip'), message: page.locator('#message'),
    bar: page.locator('#handout-bar'), dialog: page.locator('#confirm'),
    tab: (name) => page.locator('#tabs').getByRole('button', { name, exact: true }).click(),
  };
}

export const button = (inside: Locator, name: string | RegExp): Locator =>
  inside.getByRole('button', { name, exact: true }).filter({ visible: true });
export const press = (inside: Locator, name: string | RegExp): Promise<void> => button(inside, name).click();
export const field = (inside: Locator, name: string): Locator =>
  inside.getByRole('textbox', { name, exact: true }).filter({ visible: true });
export const seen = (inside: Locator, text: string | RegExp): Promise<void> =>
  inside.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();
export const isOff = async (what: Locator): Promise<boolean> =>
  await what.getAttribute('aria-disabled') === 'true' || await what.isDisabled();
export const isFocused = (what: Locator): Promise<boolean> => what.evaluate((e) => e === document.activeElement);

/** The page ignores what may be the second press of a double press, for 0.5 s at most, so a person's next one comes later. */
export const pace = (): Promise<void> => sleep(550);

export const token = (dm: { view(): DmView }, name: string): DmToken =>
  dm.view().open.tokens.find((x) => x.name === name) ?? assert.fail(`No ${name}`);
export const hp = (dm: { view(): DmView }, name: string): string => {
  const now = token(dm, name).hp;
  return now ? `${now.now}/${now.max}/${now.temp}` : 'none';
};
/** `2 Kira`: the round and whose turn it is. */
export function turn(dm: { view(): DmView }): string {
  const { fight } = dm.view();
  return fight ? `${fight.round} ${fight.entries.find((e) => e.id === fight.turnId)?.name ?? 'nobody'}` : 'no fight';
}
export const order = (dm: { view(): DmView }): string[] => dm.view().fight?.entries.filter((e) => !e.out).map((e) => e.name) ?? [];

export async function nextTurn(dm: Dm, inside: Locator = dm.fight, name = 'Next turn'): Promise<void> {
  const before = turn(dm);
  await pace();
  await press(inside, name);
  await until(() => turn(dm) !== before, `a turn after ${before}`);
}

export interface Table extends Opened {
  /** Every message the page was sent, as it came. */
  got: string[];
  words(): Promise<string>;
}
export async function openRecordedTable(browser: Browser, url: string, prepare?: (page: Page) => Promise<void>): Promise<Table> {
  const got: string[] = [];
  const opened = await openTable(browser, url, async (page) => {
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => got.push(String(payload))));
    await prepare?.(page);
  });
  const at = opened.page.locator('#turn-bottom');
  return { ...opened, got, words: async () => (await at.isVisible() ? (await at.textContent())?.trim() ?? '' : '') };
}
export const waitWords = (table: Table, words: string): Promise<number> =>
  until(async () => await table.words() === words, `"${words}" at the table`);
/** The words and the arrowheads around this token. */
export async function waitTurn(table: Table, label: string, words = `${label}'s turn`): Promise<void> {
  await waitWords(table, words);
  await until(() => table.page.evaluate((name) => {
    const mark = document.querySelector('#turn-mark')?.getBoundingClientRect();
    const on = document.querySelector(`.token[data-label="${CSS.escape(name)}"]`)?.getBoundingClientRect();
    if (!mark || !on || mark.width === 0) return false;
    return Math.hypot(mark.x + mark.width / 2 - on.x - on.width / 2, mark.y + mark.height / 2 - on.y - on.height / 2) < 3;
  }, label), `the mark on ${label}`);
}

export interface Room { server: Server; browser: Browser; table: Table; client: DmClient }
export async function room(t: TestContext): Promise<Room> {
  const server = await startServer(t);
  const browser = await startBrowser(t);
  const client = await startDmClient(t, server.url);
  const table = await openRecordedTable(browser, server.url);
  return { server, browser, table, client };
}

/** Starts a fight with these totals. Those with the same number are ordered by the app. */
export async function startFight(dm: DmClient, scores: Record<string, number>, lines: Record<string, number> = {}): Promise<void> {
  await dm.must({
    name: 'fight.make', mapId: dm.view().open.id,
    groups: Object.entries(scores).map(([name, score]) => ({ tokenIds: [dm.tokenId(name)], score, modifier: null })),
    lines: Object.entries(lines).map(([text, score]) => ({ text, score })),
  });
  await dm.must({ name: 'fight.start', fightId: dm.view().fight?.id ?? '' });
}
