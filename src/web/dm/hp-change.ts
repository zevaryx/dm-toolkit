/** Changing hit points and taking a change back, with the words for both. */
import { isBloodied } from '../../shared/hit-points.ts';
import type {
  Condition, DmView, ErrorCode, FightEntry, Hp, HpAction, HpChange, RulesRef, TokenKind,
} from '../../shared/protocol.ts';
import type { DmContext, MessageAction } from './context.ts';
import { takeOut } from './fight-parts.ts';
import { errorText, nameList } from './panel-ui.ts';

export const hpWords = ({ now, max }: Hp): string => `${now} of ${max}`;
/** The DM always sees these, whatever players are shown. */
export const hpState = (hp: Hp | null): '' | 'Down' | 'Bloodied' =>
  (hp?.now === 0 ? 'Down' : isBloodied(hp) ? 'Bloodied' : '');

/** A token of the open map, or of a fight on another one. */
export interface Creature {
  id: string; name: string; kind: TokenKind; hp: Hp | null; lastHpChange: HpChange | null;
  conditions: readonly Condition[]; note: string | null; rules: RulesRef | null; modifier: number;
}

export const entryOf = (view: DmView | null, tokenId: string): FightEntry | undefined =>
  view?.fight?.entries.find((e) => e.token?.id === tokenId);

export function creature(view: DmView | null, id: string): Creature | null {
  const token = view?.open.tokens.find((t) => t.id === id);
  if (token) return token;
  const entry = entryOf(view, id);
  return entry?.token ? { ...entry.token, name: entry.name } : null;
}

const dealt = (amount: number, half: boolean): number => (half ? Math.floor(amount / 2) : amount);

/** `8 damage`, as in "Last change: 8 damage." */
export function changeWords({ what, amount, half }: HpChange): string {
  switch (what) {
    case 'damage': return `${dealt(amount, half)} damage`;
    case 'heal': return `${amount} healed`;
    case 'temp': return amount === 0 ? 'temporary removed' : `${amount} temporary`;
    case 'max': return `maximum ${amount}`;
  }
}

/** The newest change to more than one token by this device. Its Undo is in Several tokens. */
interface ManyChange { id: string; text: string; tokenIds: string[] }
let manyChange: ManyChange | null = null;
type HpListener = (changed: readonly string[] | null) => void;
const listeners: HpListener[] = [];
export const lastManyChange = (): ManyChange | null => manyChange;
/** After each change or undo by this device. `changed`: the tokens a change was sent for, null for an undo. */
export const onHpResult = (run: HpListener): void => void listeners.push(run);
function setMany(next: ManyChange | null, changed: readonly string[] | null = null): void {
  manyChange = next;
  for (const run of listeners) run(changed);
}

function oneResult(one: Creature, change: HpChange): string {
  const { name, hp } = one;
  if (!hp) return `${name}: ${changeWords(change)}.`;
  if (change.what === 'damage' && hp.now === 0) return `${name} is at 0 hit points.`;
  const temporary = change.fromTemp > 0 ? `, ${change.fromTemp} of it temporary` : '';
  const left = change.what === 'damage' ? `${hpWords(hp)} left.` : change.what === 'temp' ? '' : `${hpWords(hp)} now.`;
  return `${name}: ${changeWords(change)}${temporary}. ${left}`.trim();
}

function manyResult(changed: Creature[], what: HpAction, amount: number, halves: number): string {
  const count = `${changed.length} ${changed.length === 1 ? 'token' : 'tokens'}`;
  const half = halves === 0 ? '' : halves === changed.length ? ', half to each' : `, half to ${halves} of them`;
  const down = changed.filter(({ hp }) => hp?.now === 0).map(({ name }) => name);
  switch (what) {
    case 'damage': return `${amount} damage to ${count}${half}.${down.length > 0 ? ` At 0: ${down.join(', ')}.` : ''}`;
    case 'heal': return `${amount} healed for ${count}.`;
    case 'temp': return amount === 0 ? `Temporary removed from ${count}.` : `${amount} temporary for ${count}.`;
    case 'max': return `Maximum ${amount} for ${count}.`;
  }
}

/** Tells the result at the top. Returns what went wrong, or null. */
export async function changeHitPoints(
  ctx: DmContext, what: HpAction, amount: number, targets: readonly { id: string; half: boolean }[],
): Promise<ErrorCode | 'lost' | null> {
  const mayHalve = what === 'damage';
  const sent = targets.map(({ id, half }) => ({ id, half: mayHalve && half }));
  const result = await ctx.send({ name: 'hp.change', what, amount, targets: sent });
  if (!result.ok) return result.error;
  // The new view has come before the result.
  const view = ctx.view();
  const id = result.id ?? '';
  const all = sent.map((t) => ({ half: t.half, one: creature(view, t.id) }));
  const changed = all.filter(({ one }) => one?.lastHpChange?.id === id);
  const found = changed.map(({ one }) => one).filter((one) => one !== null);
  const left = all.flatMap(({ one }) => (one && !one.hp ? [one.name] : []));
  const [first] = found;
  const isMany = sent.length > 1;
  const text = [
    !isMany && first?.lastHpChange ? oneResult(first, first.lastHpChange)
      : manyResult(found, what, amount, changed.filter(({ half }) => half).length),
    left.length > 0 ? `${nameList(left)} ${left.length === 1 ? 'has no hit points and was' : 'have no hit points and were'} left out.` : '',
  ].filter(Boolean).join(' ');
  setMany(isMany ? { id, text, tokenIds: found.map((one) => one.id) } : null, sent.map((t) => t.id));

  const actions: MessageAction[] = [];
  const entry = first && entryOf(view, first.id);
  if (!isMany && what === 'damage' && first?.kind === 'monster' && first.hp?.now === 0 && entry && !entry.out) {
    actions.push({ text: 'Take out', label: 'Take out of the fight', icon: 'leave', run: () => void takeOut(ctx, entry) });
  }
  if (found.length > 0) {
    const ids = found.map((one) => one.id);
    actions.push({ text: 'Undo', icon: 'undo', run: () => void undoHitPoints(ctx, id, ids).then((undone) => ctx.message(undone.text)) });
  }
  ctx.message(text, actions);
  return null;
}

export interface Undone {
  /** `dead`: there is nothing left to undo, now or later. */
  kind: 'done' | 'dead' | 'failed';
  text: string;
}
/** Puts back what this change did, but for tokens that were changed again since. */
export async function undoHitPoints(ctx: DmContext, changeId: string, tokenIds: readonly string[]): Promise<Undone> {
  const before = tokenIds.map((id) => creature(ctx.view(), id)).filter((one) => one !== null);
  const result = await ctx.send({ name: 'hp.undo', changeId });
  if (!result.ok && result.error !== 'stale') return { kind: 'failed', text: errorText(result.error) };
  if (!result.ok) {
    // Changed again since, or forgotten by the server, which does not say which.
    if (manyChange?.id === changeId) setMany(null);
    return { kind: 'dead', text: 'This can no longer be undone.' };
  }
  const back = before.filter((one) => one.lastHpChange?.id === changeId);
  const newer = before.filter((one) => one.lastHpChange?.id !== changeId).map(({ name }) => name);
  setMany(null);
  const [first] = back;
  const now = first && creature(ctx.view(), first.id);
  const done = tokenIds.length === 1 && first
    ? `${first.name}: undone. ${now?.hp ? `${hpWords(now.hp)} now.` : 'No hit points.'}`
    : `Undone for ${result.count ?? back.length} ${(result.count ?? back.length) === 1 ? 'token' : 'tokens'}.`;
  const text = newer.length === 0 ? done
    : `${done} ${nameList(newer)} ${newer.length === 1 ? 'was changed again since and stays as it is' : 'were changed again since and stay as they are'}.`;
  return { kind: 'done', text };
}
