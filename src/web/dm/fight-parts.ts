/** What the Initiative tab, the turn strip and Hit points share. */
import type { DmFight, FightEntry } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { errorText } from './panel-ui.ts';

/** The second press of a double press must not skip a creature. */
const PRESS_GAP_MS = 400;

const UNSEEN = {
  'not-shown': 'Hidden from players', 'hidden-area': 'In a hidden area', 'off-map': 'Not on this map',
  'other-map': 'Its map is not at the table',
} as const;
/** Why players do not see it, in words. */
export const unseenWords = (why: keyof typeof UNSEEN | null): string => (why ? UNSEEN[why] : '');
/** Empty if they see it, and for a line, which says so by having no picture. */
export const whyUnseen = ({ token }: FightEntry): string => unseenWords(token?.unseen ?? null);

export const inFight = (fight: DmFight): FightEntry[] => fight.entries.filter((e) => !e.out);
export const turnOf = (fight: DmFight): FightEntry | null => fight.entries.find((e) => e.id === fight.turnId) ?? null;
export const turnWords = ({ round }: DmFight, entry: FightEntry): string => `Round ${round}. ${entry.name}'s turn.`;

/** The entry whose turn stands at the table now. A mark goes with its creature; words stay for a player in the dark. */
function atTable(fight: DmFight): FightEntry | null {
  const entry = fight.entries.find((e) => e.id === fight.shownId);
  if (!entry?.token) return null;
  const { unseen, kind } = entry.token;
  return unseen === null || (kind === 'player' && unseen !== 'not-shown') ? entry : null;
}
/** Said while the table does not show the turn that it is. Empty if it does. */
export function tableHint(fight: DmFight): string {
  const turn = turnOf(fight);
  if (fight.round === 0 || !turn) return '';
  const there = atTable(fight);
  if (there?.id === turn.id) return '';
  return there ? `The table still shows ${there.name}'s turn.` : 'The table shows no turn.';
}

export const canGoNext = (fight: DmFight): boolean => turnOf(fight) !== null;
export function canGoBack(fight: DmFight): boolean {
  if (!turnOf(fight)) return false;
  return fight.round > 1 || inFight(fight)[0]?.id !== fight.turnId;
}

let lastPress = -Infinity;
let isSending = false;
/** For the tab and the strip together: `start`, or a step from the turn that the DM sees. */
export async function changeTurn(ctx: DmContext, step: 'start' | 'next' | 'previous'): Promise<void> {
  const fight = ctx.view()?.fight;
  const now = performance.now();
  if (!fight || !ctx.live() || isSending || now - lastPress < PRESS_GAP_MS) return;
  if (step !== 'start' && !(step === 'next' ? canGoNext(fight) : canGoBack(fight))) return;
  lastPress = now;
  isSending = true;
  const seen = { round: fight.round, entryId: fight.turnId ?? '' };
  const result = await ctx.send(step === 'start' ? { name: 'fight.start', fightId: fight.id }
    : { name: step === 'next' ? 'fight.next' : 'fight.previous', seen });
  isSending = false;
  // Another device was first. The new turn is on screen, and that is all there is to say.
  if (!result.ok && result.error !== 'stale') ctx.message(errorText(result.error));
}

type Gone = (entry: FightEntry, next: FightEntry | null) => void;
const goneListeners: Gone[] = [];
/** After this device took one out, so that the focus can go to the next row. */
export const onTakenOut = (run: Gone): void => void goneListeners.push(run);

/** Tells the result at the top, or what went wrong. */
export async function takeOut(ctx: DmContext, entry: FightEntry, beforeFocus?: () => void): Promise<boolean> {
  const before = ctx.view()?.fight;
  if (!before || !ctx.live()) {
    ctx.message(errorText('lost'));
    return false;
  }
  const rows = inFight(before);
  const at = rows.findIndex((e) => e.id === entry.id);
  const next = rows[at + 1] ?? rows[at - 1] ?? null;
  const result = await ctx.send({ name: 'fight.out', entryId: entry.id, out: true });
  if (!result.ok) {
    ctx.message(errorText(result.error));
    return false;
  }
  beforeFocus?.();
  const fight = ctx.view()?.fight;
  const turn = fight && turnOf(fight);
  // In one message, as each new one keeps the last from being read out.
  const passed = turn && before.turnId === entry.id && fight.round > 0 ? ` ${turnWords(fight, turn)}` : '';
  ctx.message(`${entry.name} is out of the fight.${passed}`);
  for (const run of goneListeners) run(entry, next);
  return true;
}
