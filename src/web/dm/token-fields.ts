/** What the forms for a new player, a new monster and a token's details have in common. */
import { INFO_LIMITS, LIMITS, TOKEN_SIZES, artUrl } from '../../shared/protocol.ts';
import type { Command, TokenKind, TokenSize } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';
import type { DmContext } from './context.ts';
import { setText } from './dom.ts';
import {
  choice, errorLine, errorText, h, icon, ignoreSecondPress, pressButton, sizeName, textField, uid, wholeNumber,
} from './panel-ui.ts';
import type { Choice, Field } from './panel-ui.ts';

export const NO_NAME = 'Enter a name.';
export const FULL_MAP = `This map has ${LIMITS.tokensOnMap} tokens. Delete some first.`;
const TOO_MANY_PLAYERS = `There are ${LIMITS.players} players. Delete some first.`;
export const TOO_LARGE = 'This size does not fit on this map.';
export const FIRST_ART: Record<TokenKind, string> = { player: 'fighter', monster: 'goblin' };

/** What both forms ask for. A change of kind keeps it. */
export interface Typed {
  /** Null: the DM has not picked one. */
  art: string | null;
  size: TokenSize; hp: string;
}
/** The form for one kind of token, in Add token. */
export interface AddForm<Prefill> {
  /**
   * Shows the form in `host`. Null: an empty one. `onDone` gets what to say, or null after Cancel;
   * the form is empty again by then.
   */
  open(host: HTMLElement, prefill: Prefill | null, onDone: (words: string | null) => void): void;
  /** For the form of the other kind. */
  typed(): Typed;
}

export function sizeField(): { box: HTMLElement; select: HTMLSelectElement; value(): TokenSize } {
  const select = h('select', { id: uid() },
    ...TOKEN_SIZES.map((size) => h('option', { value: size }, sizeName(size))));
  select.value = 'medium';
  return {
    box: h('div', { class: 'pn-field' }, h('label', { for: select.id }, 'Size'), select),
    select,
    value: () => TOKEN_SIZES.find((size) => size === select.value) ?? 'medium',
  };
}

export const nameField = (): Field => textField('Name', 'Players see this name.', {}, LIMITS.name);
export const privateField = (): Field => textField('Private name', 'Only you see this.', {}, LIMITS.privateName);
export const labelField = (): Field => textField('Label players see',
  'Leave empty to show no label. Numbers tell players how many there are.', {}, LIMITS.name);
export const hpField = (): Field =>
  textField('Hit points', 'Leave empty if you do not track them.', { inputmode: 'numeric', maxlength: 3 });

export const artField = (onPick: () => void): Choice<string> =>
  choice<string>('Picture', STARTER_TOKENS.map(({ id, name }) => ({
    value: id, text: name, picture: h('img', { loading: 'lazy', src: artUrl(id), alt: '', width: 48, height: 48 }),
  })), 'pn-art-grid', onPick);

/** Says what is wrong and puts the focus there. */
export function failField(field: Field, text: string): null {
  field.fail(text);
  field.input.focus();
  return null;
}

/** Empty is `{ hp: null }`. Null after pointing at the field, because it is wrong. */
export function readHp(field: Field): { hp: number | null } | null {
  const typed = field.input.value.trim();
  if (typed === '') return { hp: null };
  const hp = wholeNumber(typed, 1, INFO_LIMITS.hp);
  return hp === null ? failField(field, `Enter a whole number from 1 to ${INFO_LIMITS.hp}.`) : { hp };
}

/** The end of an add form. Add is always in view. */
export function addFooter(ctx: DmContext, cancel: () => void): {
  element: HTMLElement; fail(text: string): void;
  /** Call when the form opens. It follows the view by itself. */
  update(): void;
} {
  const error = errorLine();
  const submit = pressButton('Add', { look: 'primary', submit: true });
  const update = (): void => {
    submit.disabled = !ctx.live() || !ctx.view()?.open.play;
  };
  ctx.onChange(update);
  return {
    element: h('div', { class: 'pn-footer' }, error,
      h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, cancel), submit)),
    fail: (text) => setText(error, text), update,
  };
}

type AddToken = Extract<Command, { name: 'token.add' }>;
/** Adds to the open map, near the middle of the screen. Null, or what went wrong. */
export async function addToken(
  ctx: DmContext, token: Omit<AddToken, 'name' | 'mapId' | 'near'>,
): Promise<string | null> {
  const view = ctx.view();
  if (!view) return errorText('lost');
  const result = await ctx.send({ name: 'token.add', mapId: view.open.id, near: ctx.middleSquare(), ...token });
  // `limit` is about the map, or for a player with room on the map, about all players.
  const isMapFull = token.kind === 'monster' || view.open.tokens.length + token.count > LIMITS.tokensOnMap;
  return result.ok ? null : errorText(result.error, {
    limit: isMapFull ? FULL_MAP : TOO_MANY_PLAYERS, 'off-map': TOO_LARGE, 'bad-name': NO_NAME,
    stale: 'The open map changed. Try again.',
  });
}

/** A row of a token's details that leads to a small screen. */
export function infoRow(text: string, press: () => void): { element: HTMLButtonElement; value: HTMLElement } {
  const value = h('span', { class: 'pn-detail' });
  const element = h('button', { type: 'button', class: 'pn-row' },
    h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-name' }, text), ' ', value), icon('next'));
  element.addEventListener('click', ignoreSecondPress);
  element.addEventListener('click', press);
  return { element, value };
}
