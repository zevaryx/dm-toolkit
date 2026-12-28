/** A player's details in the small screen: reading, editing, and updating them from a PDF. */
import { ABILITIES, abilityModifier, shortName, withMaxHp } from '../../shared/character.ts';
import type { CharacterDetails, CharacterDraft } from '../../shared/character.ts';
import type { DmCharacter, DmToken, MaxHpChange } from '../../shared/protocol.ts';
import {
  ABILITY_NAMES, createDetailFields, hasDetails, NO_DETAILS, setSigned, signed, spoken,
} from './character-fields.ts';
import { createPdfPicker } from './character-pdf.ts';
import type { DmContext } from './context.ts';
import { setText } from './dom.ts';
import { creature, hpWords } from './hp-change.ts';
import type { Creature } from './hp-change.ts';
import {
  errorLine, errorText, h, icon, ignoreSecondPress, oneAtATime, pressButton, TOKEN_DELETED, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { openSheet, wayBack } from './sheet.ts';
import type { Sheet, WayBack } from './sheet.ts';
import { infoRow } from './token-fields.ts';

const HP_CHANGED = 'The maximum hit points were changed on another device. Look at them, then try again.';

type Screen = 'read' | 'edit' | 'update';
interface Open { tokenId: string; mapId: string; sheet: Sheet }

/** What the server has of the player. Without details, only the modifier is known. */
interface Known { details: CharacterDetails; modifier: number; hasAny: boolean; updatedAt: string | null }

const characterOf = (ctx: DmContext, tokenId: string): DmCharacter | undefined =>
  ctx.view()?.characters.find((c) => c.tokenId === tokenId);

function dayOf(time: string, now = new Date()): string {
  const at = new Date(time);
  const isThisYear = at.getFullYear() === now.getFullYear();
  return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(isThisYear ? {} : { year: 'numeric' }) });
}

/** One line of an update: what it says, and what it does to the values that are sent. */
interface Difference {
  key: string; text: string;
  apply(to: { details: CharacterDetails; modifier: number; hp: MaxHpChange | null }): void;
}

/** Only what the PDF has and the app has otherwise. Name and picture never change. */
function differences(draft: CharacterDraft, known: Known, one: Creature): Difference[] {
  const list: Difference[] = [];
  const { details } = known;
  const add = (key: string, label: string, before: string | number | null, after: string | number | null, apply: Difference['apply']): void => {
    if (after === null || after === before) return;
    list.push({ key, text: `${label}: ${before ?? 'none'}, now ${after}`, apply });
  };
  add('class', 'Class and level', details.classLevel, draft.classLevel, (to) => (to.details.classLevel = draft.classLevel));
  const seen = one.hp?.max ?? null;
  const after = draft.maxHp === null || draft.maxHp === seen ? null : withMaxHp(one.hp, draft.maxHp);
  add('hp', 'Hit points', one.hp && hpWords(one.hp), after && hpWords(after), (to) => (to.hp = { seen, max: draft.maxHp }));
  add('ac', 'Armor class', details.ac, draft.ac, (to) => (to.details.ac = draft.ac));
  add('speed', 'Speed', details.speed, draft.speed, (to) => (to.details.speed = draft.speed));
  const { initiative } = draft;
  if (initiative !== null) {
    // Without details, 0 is only what every token begins with.
    const before = known.hasAny || known.modifier !== 0 ? signed(known.modifier) : null;
    add('initiative', 'Initiative', before, signed(initiative), (to) => (to.modifier = initiative));
  }
  add('passive', 'Passive Perception', details.passive, draft.passive, (to) => (to.details.passive = draft.passive));
  for (const ability of ABILITIES) {
    add(ability, ABILITY_NAMES[ability], details.abilities[ability], draft.abilities[ability],
      (to) => (to.details.abilities = { ...to.details.abilities, [ability]: draft.abilities[ability] }));
  }
  return list;
}

/** Null if the PDF seems to be for this player. */
function otherName(draft: CharacterDraft, known: Known, name: string): string | null {
  const { fullName } = draft;
  if (fullName === null) return null;
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const isSame = known.details.fullName !== null ? same(known.details.fullName, fullName)
    : same(shortName(fullName), name) || fullName.toLowerCase().split(' ').includes(name.toLowerCase());
  return isSame ? null : fullName;
}

export function createCharacter(ctx: DmContext): { open(tokenId: string): void } {
  let current: Open | null = null;
  let screen: Screen = 'read';
  let draft: CharacterDraft | null = null;
  /** The screen that led here, as Hit points with the number that was typed. */
  let from: WayBack | null = null;
  /** The saved values that the fields of Edit began with. They follow the server, except the maximum once it is typed over. */
  let seen: CharacterDraft | null = null;

  function known(tokenId: string): Known {
    const saved = characterOf(ctx, tokenId);
    if (!saved) {
      const modifier = creature(ctx.view(), tokenId)?.modifier ?? 0;
      return { details: NO_DETAILS, modifier, hasAny: false, updatedAt: null };
    }
    const { modifier, updatedAt, fullName, classLevel, ac, speed, passive, abilities } = saved;
    return { details: { fullName, classLevel, ac, speed, passive, abilities }, modifier, hasAny: true, updatedAt };
  }

  // The page's own live region is outside the dialog, and so not read while it is open.
  const state = h('p', { class: 'pn-note ch-state', role: 'status' });

  // ---- Reading

  const classLevel = h('p', { class: 'ch-class' });
  function fact(label: string): { element: HTMLElement; value: HTMLElement } {
    const value = h('dd');
    return { element: h('div', {}, h('dt', {}, label), value), value };
  }
  const ac = fact('Armor class');
  const passive = fact('Passive Perception');
  const speed = fact('Speed');
  const initiative = fact('Initiative');
  const main = h('dl', { class: 'ch-main' }, ac.element, passive.element, speed.element, initiative.element);
  const abilities = ABILITIES.map((ability) => {
    const { element, value } = fact(ABILITY_NAMES[ability]);
    const score = h('span', { class: 'ch-number' });
    const modifier = h('span', { class: 'ch-modifier' });
    value.append(score, ' ', modifier);
    return { ability, element, score, modifier };
  });
  const six = h('dl', { class: 'ch-abilities' }, ...abilities.map(({ element }) => element));
  const facts = h('div', { class: 'ch-facts' }, classLevel, main, six);
  const none = h('p', { class: 'pn-empty' }, 'No details yet.');
  const edit = pressButton('Edit', { icon: 'edit' }, () => openEdit());
  const update = createPdfPicker(ctx, 'Update from a PDF', { icon: 'upload' }, (found) => openUpdate(found));
  const updateWords = update.button.lastElementChild ?? update.button;
  const editWords = edit.lastElementChild ?? edit;
  const updated = h('p', { class: 'pn-hint' });
  const leave = pressButton('', { icon: 'back', look: 'quiet' }, () => from?.open());
  leave.addEventListener('click', ignoreSecondPress);
  const leaveRow = h('div', { class: 'ch-back' }, leave);
  const read = h('div', { class: 'ch-read' }, leaveRow, facts, none, update.element, edit, updated,
    h('p', { class: 'pn-hint' }, 'Only you see these details.'));

  // ---- Editing

  const fields = createDetailFields();
  const editProblem = errorLine();
  const save = pressButton('Save', { icon: 'save', look: 'primary', submit: true });
  const editForm = h('form', { novalidate: true }, fields.hp.box, fields.element,
    h('div', { class: 'ch-foot' }, editProblem,
      h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => show('read', edit)), save)));

  function savedNow(tokenId: string): CharacterDraft {
    const { details, modifier, hasAny } = known(tokenId);
    const maxHp = creature(ctx.view(), tokenId)?.hp?.max ?? null;
    return { ...details, maxHp, initiative: hasAny || modifier !== 0 ? modifier : null };
  }
  /** Changes from another device, or a restore, are not undone by Save. */
  function followSaved(tokenId: string): void {
    if (!seen) return;
    const now = savedNow(tokenId);
    fields.follow(seen, now);
    const isMaxTyped = fields.hp.input.value.trim() !== String(now.maxHp ?? '');
    // The server refuses a typed maximum if the one it was meant to replace has changed.
    seen = { ...now, maxHp: isMaxTyped ? seen.maxHp : now.maxHp };
  }

  function openEdit(): void {
    if (!current) return;
    seen = savedNow(current.tokenId);
    fields.fill(seen, false);
    setText(editProblem, '');
    show('edit', fields.hp.input);
  }

  const submit = oneAtATime(async () => {
    const mine = current;
    const values = fields.read(() => undefined);
    if (!mine || !values || !seen || !ctx.live()) return;
    const { fullName } = known(mine.tokenId).details;
    const { maxHp: max } = values;
    setText(editProblem, '');
    const result = await ctx.send({
      name: 'character.save', tokenId: mine.tokenId, details: { ...values.details, fullName }, modifier: values.modifier,
      hp: max === seen.maxHp ? null : { seen: seen.maxHp, max },
    });
    if (current !== mine) {
      if (!result.ok) ctx.message(errorText(result.error, { stale: HP_CHANGED }));
      return;
    }
    if (result.ok) {
      show('read', edit);
      setText(state, 'Saved.');
      return;
    }
    setText(editProblem, errorText(result.error, { stale: HP_CHANGED }));
    if (result.error !== 'stale') return;
    seen = savedNow(mine.tokenId);
    fields.hp.input.value = String(seen.maxHp ?? '');
    fields.hp.input.focus();
  });
  editForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });

  // ---- Updating

  const checkLine = h('p', { class: 'ch-check', tabindex: -1 });
  const otherWords = h('span');
  const other = h('p', { class: 'pn-warning', id: uid() }, icon('warn'), otherWords);
  const rows = h('div', { class: 'ch-changes', role: 'group', 'aria-label': 'What is different' });
  const updateProblem = errorLine();
  const accept = pressButton('Update', { look: 'primary' }, oneAtATime(async () => sendUpdate()));
  const back = pressButton('Cancel', {}, () => show('read', update.button));
  const updateBox = h('div', { class: 'ch-update' }, checkLine, other, rows,
    h('div', { class: 'ch-foot' }, updateProblem, h('div', { class: 'pn-actions' }, back, accept)));
  /** By the key of the difference. They stay when the numbers in them change. */
  let boxes = new Map<string, { row: HTMLElement; input: HTMLInputElement; words: HTMLElement }>();

  function openUpdate(found: CharacterDraft): void {
    if (!current) return;
    draft = found;
    boxes = new Map();
    rows.replaceChildren();
    setText(updateProblem, '');
    show('update', checkLine);
  }

  function changesNow(): Difference[] {
    const one = current && creature(ctx.view(), current.tokenId);
    return current && draft && one ? differences(draft, known(current.tokenId), one) : [];
  }

  function renderUpdate(one: Creature): void {
    if (!draft || !current) return;
    const list = changesNow();
    const keys = new Set(list.map(({ key }) => key));
    for (const [key, { row }] of boxes) {
      if (keys.has(key)) continue;
      row.remove();
      boxes.delete(key);
    }
    for (const { key, text } of list) {
      let box = boxes.get(key);
      if (!box) {
        const input = h('input', { type: 'checkbox', checked: true });
        input.addEventListener('change', () => render());
        const words = h('span');
        box = { row: h('label', { class: 'pn-check' }, input, words), input, words };
        boxes.set(key, box);
        rows.append(box.row);
      }
      setText(box.words, text);
      box.input.setAttribute('aria-label', spoken(text));
    }
    const isSame = list.length === 0;
    setText(checkLine, isSame ? 'Nothing to update. The app already has these details.' : 'Check this, then press Update.');
    const stranger = otherName(draft, known(current.tokenId), one.name);
    setText(otherWords, stranger === null ? '' : `This PDF is for "${stranger}". You are updating ${one.name}.`);
    other.hidden = stranger === null;
    if (stranger === null) accept.removeAttribute('aria-describedby');
    else accept.setAttribute('aria-describedby', other.id);
    accept.hidden = isSame;
    accept.disabled = !ctx.live() || !list.some(({ key }) => boxes.get(key)?.input.checked);
    setText(back.lastElementChild ?? back, isSame ? 'Back' : 'Cancel');
  }

  async function sendUpdate(): Promise<void> {
    const mine = current;
    const one = mine && creature(ctx.view(), mine.tokenId);
    if (!mine || !one || !draft || !ctx.live()) return;
    const { details, modifier } = known(mine.tokenId);
    // The whole name comes along once, for comparing it the next time.
    const next: Parameters<Difference['apply']>[0] = {
      details: { ...details, fullName: details.fullName ?? draft.fullName }, modifier, hp: null,
    };
    for (const { key, apply } of changesNow()) if (boxes.get(key)?.input.checked) apply(next);
    setText(updateProblem, '');
    const result = await ctx.send({ name: 'character.save', tokenId: mine.tokenId, ...next });
    const text = result.ok ? `${one.name} updated.` : errorText(result.error, { stale: HP_CHANGED });
    if (current !== mine) return ctx.message(text);
    if (!result.ok) return setText(updateProblem, text);
    show('read', update.button);
    setText(state, text);
  }

  // ---- The small screen

  const content = h('div', { class: 'ch' }, state, read, editForm, updateBox);

  function show(next: Screen, focus: HTMLElement | null): void {
    screen = next;
    if (next !== 'update') draft = null;
    if (next !== 'read') update.reset();
    setText(state, '');
    render();
    content.parentElement?.scrollTo(0, 0);
    focus?.focus({ preventScroll: next === 'read' }); // what was done is said at the top
  }

  function renderRead(tokenId: string): void {
    const { details, modifier, hasAny, updatedAt } = known(tokenId);
    facts.hidden = !hasAny;
    none.hidden = hasAny;
    setText(classLevel, details.classLevel ?? 'Class and level not set');
    classLevel.toggleAttribute('data-empty', details.classLevel === null);
    setText(ac.value, String(details.ac ?? '–'));
    setText(passive.value, String(details.passive ?? '–'));
    setText(speed.value, details.speed ?? '–');
    setSigned(initiative.value, modifier);
    for (const { ability, score, modifier: beside } of abilities) {
      const n = details.abilities[ability];
      setText(score, String(n ?? '–'));
      setSigned(beside, n === null ? null : abilityModifier(n));
    }
    setText(updateWords, hasAny ? 'Update from a PDF' : 'Choose a PDF');
    setText(editWords, hasAny ? 'Edit' : 'Type them');
    setText(updated, updatedAt === null ? '' : `Last updated ${dayOf(updatedAt)}.`);
    edit.disabled = !ctx.live();
    update.update();
  }

  function render(): void {
    if (!current) return;
    const one = creature(ctx.view(), current.tokenId);
    if (!one) {
      const { sheet, mapId } = current;
      // On another map, or gone.
      sheet.close();
      if (ctx.view()?.open.id === mapId) ctx.message(TOKEN_DELETED);
      return;
    }
    current.sheet.setTitle(one.name);
    read.hidden = screen !== 'read';
    editForm.hidden = screen !== 'edit';
    updateBox.hidden = screen !== 'update';
    if (screen === 'read') renderRead(current.tokenId);
    if (screen === 'edit') {
      followSaved(current.tokenId);
      save.disabled = !ctx.live();
    }
    if (screen === 'update') renderUpdate(one);
  }
  ctx.onChange(render);

  return {
    open(tokenId) {
      const view = ctx.view();
      if (!view || creature(view, tokenId)?.kind !== 'player') return;
      let mine: Open | null = null;
      from = wayBack(); // before the next sheet takes its place
      leaveRow.hidden = from === null;
      setText(leave.lastElementChild ?? leave, from?.name ?? '');
      const sheet = openSheet({
        title: 'Character', content,
        onClose() {
          if (current !== mine) return;
          current = null;
          draft = null;
          update.reset();
        },
      });
      current = mine = { tokenId, mapId: view.open.id, sheet };
      show('read', null);
    },
  };
}

/** In a player's details. */
export function characterRow(ctx: DmContext): Row<DmToken> {
  let tokenId: string | null = null;
  const { element, value } = infoRow('Character', () => {
    if (tokenId !== null) ctx.openCharacter(tokenId);
  });
  return {
    element,
    update(token) {
      tokenId = token.id;
      element.hidden = token.kind !== 'player';
      const details = characterOf(ctx, token.id);
      const words = [details?.classLevel ?? '', details && details.ac !== null ? `Armor class ${details.ac}` : ''];
      setText(value, words.filter(Boolean).join(' · ') || (details && hasDetails(details) ? 'Has details' : 'No details'));
    },
  };
}
