/** The Tokens tab: the list, adding tokens, and one token's details. */
import { cleanName } from '../../shared/parse.ts';
import { CONDITIONS, INFO_LIMITS, LIMITS, TOKEN_SIZES } from '../../shared/protocol.ts';
import type { Command, DmToken, DmView, TokenKind, TokenSize } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';
import type { DmContext } from './context.ts';
import { announce, ask, createSettle, setText } from './dom.ts';
import { hpState, hpWords } from './hp-change.ts';
import { noteText } from './notes.ts';
import { phoneOf } from './phones.ts';
import {
  choice, conditionName, createNote, errorLine, errorText, h, icon, ignoreSecondPress, isWide, keyedList, oneAtATime,
  pressButton, screenTitle, sizeName, textField, tidy, toggle, tokenArt, TOKEN_DELETED, uid, wholeNumber,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { createSeveral } from './several.ts';

const NO_NAME = 'Enter a name.';
const FULL_MAP = `This map has ${LIMITS.tokensOnMap} tokens. Delete some first.`;
const TOO_LARGE = 'This size does not fit on this map.';
const IN_HIDDEN_AREA = 'In a hidden area';
const HIDDEN = 'Hidden from players';
const FIRST_ART: Record<TokenKind, string> = { player: 'fighter', monster: 'goblin' };

export interface TokensPanel { open(tokenId: string): void }

const whyNotSeen = (t: DmToken): string => (!t.shown ? HIDDEN : t.inHiddenArea ? IN_HIDDEN_AREA : '');

function sizeField(): { box: HTMLElement; select: HTMLSelectElement; value(): TokenSize } {
  const select = h('select', { id: uid() },
    ...TOKEN_SIZES.map((size) => h('option', { value: size }, sizeName(size))));
  select.value = 'medium';
  return {
    box: h('div', { class: 'pn-field' }, h('label', { for: select.id }, 'Size'), select),
    select,
    value: () => TOKEN_SIZES.find((size) => size === select.value) ?? 'medium',
  };
}

const nameField = () => textField('Name', 'Players see this name.', {}, LIMITS.name);
const privateField = () => textField('Private name', 'Only you see this.', {}, LIMITS.privateName);
const labelField = () => textField('Label players see',
  'Leave empty to show no label. Numbers tell players how many there are.', {}, LIMITS.name);

function tokenRow(token: DmToken, open: (id: string) => void, hasPhone: (id: string) => boolean): Row<DmToken> {
  const art = tokenArt();
  const name = h('span', { class: 'pn-name' });
  const size = h('span', { class: 'pn-detail' });
  const hp = h('span', { class: 'pn-detail' });
  const hasNote = h('span', { class: 'fight-note-icon' }, icon('note'));
  const onPhone = h('span', { class: 'fight-note-icon', role: 'img', 'aria-label': 'on a phone' }, icon('phone'));
  const chips = h('span', { class: 'pn-chips' });
  const state = h('span', { class: 'pn-state' });
  const element = h('button', { type: 'button', class: 'pn-row' }, art.element,
    h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-row-line' }, name, size, hp), chips, state),
    onPhone, hasNote, icon('next'));
  element.addEventListener('click', () => open(token.id));
  return {
    element: h('li', {}, element),
    update(t) {
      const why = whyNotSeen(t);
      const conditions = [hpState(t.hp), ...t.conditions.map(conditionName)].filter(Boolean);
      art.set(t.art, t.kind, !t.shown);
      setText(name, t.name);
      setText(size, sizeName(t.size));
      setText(hp, t.hp ? hpWords(t.hp) : '');
      hasNote.hidden = t.note === null;
      const phone = hasPhone(t.id);
      onPhone.toggleAttribute('hidden', !phone);
      if (chips.textContent !== conditions.join('')) {
        chips.replaceChildren(...conditions.map((c) => h('span', { class: 'pn-chip' }, c)));
      }
      if (state.textContent !== why) state.replaceChildren(...(why ? [icon('hidden'), why] : []));
      element.setAttribute('aria-label', [
        t.name, sizeName(t.size), t.hp ? `${hpWords(t.hp)} hit points` : '', ...conditions, why, t.note === null ? '' : 'has a note',
        phone ? 'on a phone' : '',
      ].filter(Boolean).join(', '));
    },
  };
}

export function createTokensPanel(host: HTMLElement, ctx: DmContext): TokensPanel {
  type Screen = 'list' | 'add' | 'several' | 'details';
  let screen: Screen = 'list';
  const note = createNote(host);

  // ---- The list

  const listTitle = h('h2', { tabindex: -1 }, 'Tokens');
  const moves = toggle('Players can move their tokens', async (allowed) => {
    note.clear();
    const result = await ctx.send({ name: 'campaign.moves', allowed });
    if (!result.ok) note.say(errorText(result.error));
  });
  const addButton = pressButton('Add token', { icon: 'add', look: 'primary' }, () => {
    note.clear();
    show('add');
  });
  const severalButton = pressButton('Several tokens', {}, () => {
    note.clear();
    show('several');
    several.shown();
  });
  const several = createSeveral(ctx, () => {
    show('list');
    severalButton.focus();
  });
  const noGrid = h('p', { class: 'pn-hint', id: uid() }, 'Grid not set. Set the grid of this map in Maps to add tokens.');
  const empty = h('p', { class: 'pn-empty' }, 'No tokens on this map. Add a player or a monster.');
  const elsewhere = h('p', { class: 'pn-hint' });
  const placeButton = pressButton('Place players here', { icon: 'here' }, oneAtATime(async () => {
    const view = ctx.view();
    if (!view) return;
    note.clear();
    const { id: mapId, playersElsewhere: wanted } = view.open;
    const names = (players: typeof wanted): string => players.map((p) => p.name).join(', ');
    const tooBig = (players: typeof wanted): string => `Too big for this map: ${names(players)}.`;
    const result = await ctx.send({ name: 'token.place', mapId, near: ctx.middleSquare() });
    if (!result.ok) {
      note.say(errorText(result.error, { limit: FULL_MAP, 'off-map': tooBig(wanted) }));
      return;
    }
    listTitle.focus();
    // The new view has come before the result.
    const open = ctx.view()?.open;
    const left = new Set(open?.id === mapId ? open.playersElsewhere.map((p) => p.id) : []);
    const placed = wanted.filter((p) => !left.has(p.id));
    const unplaced = wanted.filter((p) => left.has(p.id));
    note.say([
      placed.length > 0 ? `Placed on this map: ${names(placed)}.` : '',
      unplaced.length > 0 ? tooBig(unplaced) : '',
    ].filter(Boolean).join(' '));
  }));
  const missing = h('div', { class: 'pn-missing' }, elsewhere, placeButton);
  function group(title: string) {
    const count = h('span', { class: 'pn-count' });
    const list = h('ul', { class: 'pn-list' });
    const element = h('section', {}, h('h3', {}, `${title} `, count), list);
    const rows = keyedList<DmToken>(list, (t) => tokenRow(t, openDetails, (id) => phoneOf(ctx.view(), id) !== undefined));
    return {
      element, rows,
      update(tokens: DmToken[]) {
        setText(count, String(tokens.length));
        rows.update(tokens);
        list.hidden = tokens.length === 0;
      },
    };
  }
  const players = group('Players');
  const monsters = group('Monsters');
  players.element.append(missing);
  const listScreen = h('div', {}, h('div', { class: 'pn-title' }, listTitle), moves.element, addButton, severalButton,
    noGrid, empty, players.element, monsters.element);

  // ---- Adding

  const title = screenTitle('Add token', 'Tokens', () => leaveAdd());
  let pickedArt = false;
  const kind = choice<TokenKind>('Kind',
    [{ value: 'player', text: 'Player' }, { value: 'monster', text: 'Monster' }], 'pn-segments', () => {
      if (!pickedArt) art.set(FIRST_ART[kind.value()]);
      setText(addError, '');
      showKind();
    });
  // Lazy: before the sign-in the public address refuses them, and a refused picture stays broken.
  const art = choice<string>('Picture', STARTER_TOKENS.map(({ id, name }) => ({
    value: id, text: name, picture: h('img', { loading: 'lazy', src: `/art/${id}.svg`, alt: '', width: 48, height: 48 }),
  })), 'pn-art-grid', () => (pickedArt = true));
  const newName = nameField();
  const newPrivate = privateField();
  const newLabel = labelField();
  const newSize = sizeField();
  const count = textField('How many', `1 to ${LIMITS.addAtOnce}. With more than 1, the names and labels get numbers.`,
    { inputmode: 'numeric', value: '1', maxlength: 3 });
  const newHp = textField('Hit points', 'Leave empty if you do not track them.', { inputmode: 'numeric', maxlength: 3 });
  const step = (by: number): void => {
    const now = Number(count.input.value.trim());
    const from = Number.isInteger(now) ? now : 1;
    count.input.value = String(Math.min(LIMITS.addAtOnce, Math.max(1, from + by)));
    count.fail('');
  };
  const stepper = h('div', { class: 'pn-stepper' });
  const less = pressButton('−', {}, () => step(-1));
  const more = pressButton('+', {}, () => step(1));
  less.setAttribute('aria-label', 'One fewer');
  more.setAttribute('aria-label', 'One more');
  count.input.replaceWith(stepper);
  stepper.append(less, count.input, more);
  const addError = errorLine();
  const submitAdd = pressButton('Add', { look: 'primary', submit: true });
  const cancelAdd = pressButton('Cancel', {}, () => leaveAdd());
  const addForm = h('form', { novalidate: true }, kind.element, art.element, newName.box, newPrivate.box,
    newLabel.box, newSize.box, count.box, newHp.box,
    h('div', { class: 'pn-footer' }, addError, h('div', { class: 'pn-actions' }, cancelAdd, submitAdd)));
  const addScreen = h('div', {}, title.element, addForm);

  function showKind(): void {
    const isPlayer = kind.value() === 'player';
    newName.box.hidden = !isPlayer;
    for (const { box } of [newPrivate, newLabel, count]) box.hidden = isPlayer;
  }

  function clearAdd(): void {
    pickedArt = false;
    kind.set('player');
    art.set(FIRST_ART.player);
    for (const field of [newName, newPrivate, newLabel, count, newHp]) {
      field.input.value = '';
      field.fail('');
    }
    count.input.value = '1';
    newSize.select.value = 'medium';
    setText(addError, '');
    showKind();
  }

  function leaveAdd(): void {
    clearAdd();
    show('list');
    addButton.focus();
  }

  /** Null after pointing at the field that is wrong. */
  function readAdd(): { text: string; label: string; count: number; hp: number | null } | null {
    const fail = (field: typeof newName, text: string): null => {
      field.fail(text);
      field.input.focus();
      return null;
    };
    const typedHp = newHp.input.value.trim();
    const hp = typedHp === '' ? null : wholeNumber(typedHp, 1, INFO_LIMITS.hp);
    const badHp = typedHp !== '' && hp === null;
    const BAD_HP = `Enter a whole number from 1 to ${INFO_LIMITS.hp}.`;
    if (kind.value() === 'player') {
      const text = cleanName(tidy(newName.input.value), LIMITS.name);
      if (text === null) return fail(newName, NO_NAME);
      return badHp ? fail(newHp, BAD_HP) : { text, label: '', count: 1, hp };
    }
    const text = tidy(newPrivate.input.value);
    const label = tidy(newLabel.input.value);
    const typed = count.input.value.trim();
    const many = /^\d+$/.test(typed) ? Number(typed) : 0;
    if (cleanName(text, LIMITS.privateName) === null) return fail(newPrivate, NO_NAME);
    if (many < 1 || many > LIMITS.addAtOnce) {
      return fail(count, `Enter a whole number from 1 to ${LIMITS.addAtOnce}.`);
    }
    // The spec allows a label of 9, which leaves room for " 20" however many are added.
    const room = many > 1 ? 3 : 0;
    if (cleanName(text, LIMITS.privateName - room) === null) {
      return fail(newPrivate, `With numbers, the name can have at most ${LIMITS.privateName - room} characters.`);
    }
    if (cleanName(label, LIMITS.name - room, 0) === null) {
      return fail(newLabel, `With numbers, the label can have at most ${LIMITS.name - room} characters.`);
    }
    return badHp ? fail(newHp, BAD_HP) : { text, label, count: many, hp };
  }

  const add = oneAtATime(async () => {
    const view = ctx.view();
    setText(addError, '');
    const names = readAdd();
    if (!names || !view || !ctx.live()) return;
    const isPlayer = kind.value() === 'player';
    const result = await ctx.send({
      name: 'token.add', mapId: view.open.id, kind: kind.value(), art: art.value(), ...names,
      size: newSize.value(), near: ctx.middleSquare(),
    });
    if (!result.ok) {
      setText(addError, errorText(result.error, {
        limit: FULL_MAP, 'off-map': TOO_LARGE, 'bad-name': NO_NAME, stale: 'The open map changed. Try again.',
      }));
      return;
    }
    clearAdd();
    show('list');
    if (isWide()) addButton.focus();
    else ctx.showTab('map');
    note.say(isPlayer ? 'Added. Drag it into place.' : 'Added, hidden from players.');
  });
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    add();
  });

  // ---- Details

  let token: DmToken | null = null;
  /** Set while the token's map is not open, as during a reconnect. What was typed is kept. */
  let away: { mapId: string; focus: HTMLElement | null } | null = null;
  let detailsMap = '';
  let sending = 0;

  const details = screenTitle('', 'Tokens', () => {
    const id = token?.id;
    note.clear();
    show('list');
    const row = id === undefined ? undefined : players.rows.row(id) ?? monsters.rows.row(id);
    (row?.element.querySelector('button') ?? listTitle).focus();
  });
  const bigArt = tokenArt();
  const about = h('p', { class: 'pn-detail' });
  const unseen = h('p', { class: 'pn-hint' });
  const detailsError = errorLine();

  /** Sends a change that applies at once. The controls follow the server again when all are answered. */
  async function apply(cmd: Command, thenLeave = false): Promise<boolean> {
    sending += 1;
    setText(detailsError, '');
    const result = await ctx.send(cmd);
    sending -= 1;
    if (!result.ok) setText(detailsError, errorText(result.error));
    if (!result.ok || !thenLeave) update();
    return result.ok;
  }

  const shownSettle = createSettle();
  const shown = toggle('Shown to players', async (on) => {
    const id = token?.id;
    if (id === undefined || (on && shownSettle.isSettling(id))) return;
    if (await apply({ name: 'token.shown', tokenId: id, shown: on })) shownSettle.answered(id);
  });
  const boxes = CONDITIONS.map((condition) => {
    const input = h('input', { type: 'checkbox', value: condition });
    input.addEventListener('change', () => {
      if (!token) return;
      void apply({ name: 'token.condition', tokenId: token.id, condition, on: input.checked });
    });
    return { condition, input };
  });
  const conditionHint = h('p', { class: 'pn-hint', id: uid() }, 'Players see these when they can see the token.');
  const conditionBox = h('fieldset', { 'aria-describedby': conditionHint.id }, h('legend', {}, 'Conditions'),
    h('div', { class: 'pn-conditions' },
      ...boxes.map(({ condition, input }) => h('label', {}, input, h('span', {}, conditionName(condition))))),
    conditionHint);

  function infoRow(text: string, press: () => void): { element: HTMLButtonElement; value: HTMLElement } {
    const value = h('span', { class: 'pn-detail' });
    const element = h('button', { type: 'button', class: 'pn-row' },
      h('span', { class: 'pn-row-text' }, h('span', { class: 'pn-name' }, text), ' ', value), icon('next'));
    element.addEventListener('click', ignoreSecondPress);
    element.addEventListener('click', press);
    return { element, value };
  }
  const hitPoints = infoRow('Hit points', () => {
    if (token) ctx.openHitPoints([token.id]);
  });
  const tokenNote = infoRow('Note', () => {
    if (token) ctx.openNote({ kind: 'token', id: token.id });
  });
  const phone = infoRow('Phone', () => ctx.openPhones());
  const info = h('div', { class: 'pn-info' }, hitPoints.element, tokenNote.element, phone.element);
  const shownHint = h('p', { class: 'pn-hint' }, 'When off, phones cannot pick this character.');
  /** The version whose first words are shown or on their way. */
  let noteShown: string | null | undefined;
  function showNote({ id, note: version }: DmToken): void {
    const key = version === null ? null : `${id} ${version}`;
    if (key === noteShown) return;
    noteShown = key;
    setText(tokenNote.value, version === null ? 'No note' : 'Has a note');
    if (version === null) return;
    void noteText({ kind: 'token', id }, version).then((text) => {
      if (noteShown !== key) return;
      const words = text?.trim().split('\n')[0] ?? '';
      if (words !== '') setText(tokenNote.value, words);
      // Asked for again with the next view.
      if (text === null) noteShown = undefined;
    });
  }

  const name = nameField();
  const privateName = privateField();
  const label = labelField();
  const size = sizeField();
  const save = pressButton('Save', { icon: 'save', look: 'primary', submit: true });
  const saveError = errorLine();
  const saved = h('p', { class: 'pn-saved' });
  const editForm = h('form', { novalidate: true }, h('h3', {}, 'Name and size'), name.box, privateName.box,
    label.box, size.box, saveError, h('div', { class: 'pn-actions' }, saved, save));
  const takeOff = pressButton('Take off this map', { icon: 'leave' }, oneAtATime(async () => {
    if (!token) return;
    const { id, name: gone } = token;
    if (!(await apply({ name: 'token.takeOff', mapId: detailsMap, tokenId: id }, true))) return;
    leaveDetails(`${gone} is off this map.`);
  }));
  const remove = pressButton('Delete', { icon: 'remove', look: 'danger' }, oneAtATime(async () => {
    if (!token) return;
    const { id, name: gone, kind: goneKind, note: goneNote } = token;
    const question = [
      goneKind === 'player' ? `Delete ${gone} from every map?` : `Delete ${gone}?`, goneNote === null ? '' : 'Its note is deleted too.',
      phoneOf(ctx.view(), id) ? 'Its phone stops playing.' : '',
    ].filter(Boolean).join(' ');
    if (!(await ask(question, 'Keep', 'Delete'))) return;
    if (screen !== 'details' || token?.id !== id) return;
    if (!(await apply({ name: 'token.delete', tokenId: id }, true))) return;
    leaveDetails(`${gone} deleted.`);
  }));
  const detailsScreen = h('div', {}, details.element,
    h('div', { class: 'pn-identity' }, bigArt.element, h('div', {}, details.heading, about)),
    detailsError, shown.element, shownHint, unseen, info, conditionBox, editForm,
    h('div', { class: 'pn-end' }, takeOff, remove));

  const edited = (): HTMLInputElement[] => [name.input, privateName.input, label.input];
  for (const control of [...edited(), size.select]) control.addEventListener('input', () => setText(saved, ''));

  function leaveDetails(text: string): void {
    show('list');
    listTitle.focus();
    note.say(text);
  }

  /** Puts the saved values in the fields. With `before`, only where nothing else was typed. */
  function fill(now: DmToken, before: DmToken | null): void {
    const put = (field: HTMLInputElement | HTMLSelectElement, value: string, old: string | undefined): void => {
      if (old === undefined || (field.value === old && old !== value)) field.value = value;
    };
    put(name.input, now.name, before?.name);
    put(privateName.input, now.name, before?.name);
    put(label.input, now.label, before?.label);
    put(size.select, now.size, before?.size);
  }

  const saveEdit = oneAtATime(async () => {
    if (!token || !ctx.live()) return;
    const { id } = token;
    const isPlayer = token.kind === 'player';
    const field = isPlayer ? name : privateName;
    const text = cleanName(tidy(field.input.value), isPlayer ? LIMITS.name : LIMITS.privateName);
    const newText = cleanName(tidy(label.input.value), LIMITS.name, 0);
    setText(saveError, '');
    if (text === null) {
      field.fail(NO_NAME);
      field.input.focus();
      return;
    }
    const sent = { text, label: isPlayer ? '' : newText ?? '', size: size.value() };
    const result = await ctx.send({ name: 'token.edit', tokenId: id, ...sent });
    if (token?.id !== id) return;
    if (!result.ok) {
      setText(saveError, errorText(result.error, { 'off-map': TOO_LARGE, 'bad-name': NO_NAME }));
      return;
    }
    // Trimmed as the server did it, unless the DM typed on meanwhile.
    if (tidy(field.input.value) === sent.text) field.input.value = sent.text;
    if (tidy(label.input.value) === sent.label) label.input.value = sent.label;
    setText(saved, 'Saved.');
    announce('Saved.');
  });
  editForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveEdit();
  });

  function openDetails(id: string): void {
    const view = ctx.view();
    const found = view?.open.tokens.find((t) => t.id === id);
    if (!view || !found) return;
    note.clear();
    if (screen !== 'details' || token?.id !== id) {
      token = found;
      detailsMap = view.open.id;
      away = null;
      fill(found, null);
      for (const field of [name, privateName, label]) field.fail('');
      for (const line of [detailsError, saveError, saved]) setText(line, '');
    }
    show('details');
    details.heading.focus();
  }

  // ---- What the server says

  function updateList(view: DmView): void {
    const { tokens, playersElsewhere, play } = view.open;
    moves.set(view.campaign.playersMayMove);
    moves.element.disabled = !ctx.live();
    addButton.disabled = !ctx.live() || !play;
    noGrid.hidden = play !== null;
    if (play) addButton.removeAttribute('aria-describedby');
    else addButton.setAttribute('aria-describedby', noGrid.id);
    const kinds = { player: tokens.filter((t) => t.kind === 'player'), monster: tokens.filter((t) => t.kind === 'monster') };
    players.update(kinds.player);
    monsters.update(kinds.monster);
    const hasMissing = play !== null && playersElsewhere.length > 0;
    players.element.hidden = kinds.player.length === 0 && !hasMissing;
    monsters.element.hidden = kinds.monster.length === 0;
    empty.hidden = tokens.length > 0 || !play;
    severalButton.hidden = tokens.length === 0;
    missing.hidden = !hasMissing;
    placeButton.disabled = !ctx.live();
    setText(elsewhere, `Not on this map: ${playersElsewhere.map((p) => p.name).join(', ')}.`);
  }

  function updateDetails(view: DmView): void {
    const found = view.open.tokens.find((t) => t.id === token?.id);
    if (!found) {
      const active = document.activeElement;
      const focus = active instanceof HTMLElement && detailsScreen.contains(active) ? active : null;
      if (view.open.id !== detailsMap) {
        away = { mapId: detailsMap, focus };
        show('list');
      } else if (sending === 0) {
        show('list');
        if (focus) listTitle.focus();
        note.say(TOKEN_DELETED);
      }
      return;
    }
    fill(found, token);
    token = found;
    detailsMap = view.open.id;
    const isPlayer = found.kind === 'player';
    const live = ctx.live();
    setText(details.heading, found.name);
    setText(about, `${isPlayer ? 'Player' : 'Monster'}, ${sizeName(found.size)}`);
    bigArt.set(found.art, found.kind, !found.shown);
    setText(unseen, !found.inHiddenArea ? ''
      : `${IN_HIDDEN_AREA}.${found.shown ? ' Players will see it when the area is revealed.' : ''}`);
    const state = hpState(found.hp);
    setText(hitPoints.value, found.hp ? `${hpWords(found.hp)}${state ? ` · ${state}` : ''}` : 'Not set');
    showNote(found);
    const playsOn = phoneOf(view, found.id);
    phone.element.hidden = !isPlayer;
    shownHint.hidden = !isPlayer;
    setText(phone.value, playsOn ? `Phone ${playsOn.number}, ${playsOn.connected ? 'connected' : 'asleep or away'}` : 'None');
    if (sending === 0) {
      shown.set(found.shown);
      for (const { condition, input } of boxes) input.checked = found.conditions.includes(condition);
    }
    for (const control of [shown.element, save, takeOff, remove]) control.disabled = !live;
    for (const { input } of boxes) input.disabled = !live;
    name.box.hidden = !isPlayer;
    privateName.box.hidden = isPlayer;
    label.box.hidden = isPlayer;
    takeOff.hidden = !isPlayer;
  }

  function show(next: Screen): void {
    if (next !== 'list') away = null;
    if (next !== screen) host.scrollTop = 0;
    screen = next;
    listScreen.hidden = next !== 'list';
    addScreen.hidden = next !== 'add';
    several.element.hidden = next !== 'several';
    detailsScreen.hidden = next !== 'details';
    if (next === 'add') title.heading.focus();
    update();
  }

  function update(): void {
    const view = ctx.view();
    host.classList.toggle('pn-waiting', !view);
    if (!view) return;
    if (away && screen === 'list' && view.open.id === away.mapId
      && view.open.tokens.some((t) => t.id === token?.id)) {
      const { focus } = away;
      show('details');
      focus?.focus();
      return;
    }
    updateList(view);
    submitAdd.disabled = !ctx.live() || !view.open.play;
    if (screen === 'details') updateDetails(view);
  }

  host.append(note.element, listScreen, addScreen, several.element, detailsScreen);
  clearAdd();
  show('list');
  ctx.onChange(update);

  return {
    open(id) {
      ctx.showTab('tokens');
      openDetails(id);
    },
  };
}
