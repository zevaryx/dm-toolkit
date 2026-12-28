/** The form for a new player, in Add token: from a PDF, or typed. */
import { artForClass, shortName } from '../../shared/character.ts';
import type { CharacterDraft } from '../../shared/character.ts';
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { NewPlayer } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';
import { createDetailFields, hasDetails, isTyped, setHint } from './character-fields.ts';
import type { Written } from './character-fields.ts';
import { createPdfPicker } from './character-pdf.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { h, icon, isOnScreen, oneAtATime, pressButton, tidy, tokenArt, uid } from './panel-ui.ts';
import { createPortraitPicker, placePortrait } from './portrait.ts';
import type { Placed } from './portrait.ts';
import {
  addFooter, addToken, artField, failField, FIRST_ART, nameField, NO_NAME, sizeField,
} from './token-fields.ts';
import type { AddForm, Typed } from './token-fields.ts';

const NAME_HINT = 'Players see this name.';
const CHECK = 'Check this, then press Add.';

export function createAddPlayer(ctx: DmContext): AddForm<Typed> & {
  /** Something here would be lost if the page were closed. */
  unsaved(): boolean;
} {
  let onDone: (words: string | null) => void = () => undefined;
  let pickedArt = false;
  /** Uploaded, and not a player's yet. */
  let portrait: Placed | null = null;
  /** The whole name in the PDF. The server keeps it, so that an update can be compared with it. */
  let fullName: string | null = null;
  /** What was in the fields when the PDF was chosen. What is typed while it is read stays. */
  let before: Written = new Map();

  // ---- From D&D Beyond

  const pdf = createPdfPicker(ctx, 'Choose a PDF', { icon: 'upload' }, (draft) => fillFrom(draft),
    () => (before = new Map([...fields.written(), [name.input, name.input.value]])));
  const card = h('section', { class: 'pn-card ch-from' }, h('h3', {}, 'From D&D Beyond'),
    h('p', {}, 'On D&D Beyond, open the character and choose Manage, then Export to PDF. Then choose that file here.'),
    pdf.element);
  const orType = h('p', { class: 'ch-or' }, 'Or type it yourself');
  const check = h('p', { class: 'ch-check', tabindex: -1 }, CHECK);

  // ---- The form

  const name = nameField();
  const art = artField(() => {
    pickedArt = true;
    setPortrait(null);
  });
  const chosen = tokenArt();
  // The form is made before the sign-in, and the public address refuses pictures until then.
  chosen.element.querySelector('img')?.setAttribute('loading', 'lazy');
  const chosenWords = h('p');
  // After a PDF this stands for the whole set, so that the numbers to check are not far below.
  const change = pressButton('Change picture', {}, () => {
    showSet(true);
    (art.inputs.find((input) => input.checked) ?? picker.button).focus();
  });
  const chosenBox = h('div', { class: 'ch-chosen' }, chosen.element, chosenWords, change);
  const picker = createPortraitPicker((file) => placePortrait(ctx, file, async (placed) => {
    setPortrait(placed);
    return null;
  }));
  const pictureBox = h('div', { class: 'ch-art' }, art.element, chosenBox, picker.element);
  const fields = createDetailFields();
  fields.element.id = uid();
  const more = h('button', { type: 'button', class: 'pn-button pn-quiet ch-more', 'aria-controls': fields.element.id },
    icon('more'), h('span', {}, 'More details'));
  more.addEventListener('click', () => openMore(fields.element.hidden !== false));
  const size = sizeField();
  const footer = addFooter(ctx, () => done(null));
  const form = h('form', { novalidate: true }, name.box, pictureBox, fields.hp.box, more, fields.element, size.box, footer.element);
  const content = h('div', { class: 'ch-add' }, card, orType, check, form);

  function openMore(open: boolean): void {
    fields.element.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
  }

  function setPortrait(next: Placed | null): void {
    if (portrait?.preview) URL.revokeObjectURL(portrait.preview);
    portrait = next;
    showSet(true);
    picker.setLabel(next ? 'Choose another portrait' : 'Choose a portrait');
    if (!next) return;
    art.set(null); // the starter picture stays for when the portrait is missing
    showChosen();
  }
  function showChosen(): void {
    setText(chosenWords, portrait ? 'Your portrait' : `Picture: ${STARTER_TOKENS.find(({ id }) => id === art.value())?.name ?? ''}`);
    const image = chosen.element.querySelector('img');
    if (portrait?.preview && image) image.src = portrait.preview;
    else chosen.set(art.value(), 'player', false);
  }
  /** The starter set and Choose a portrait, or only the picture that is chosen. */
  function showSet(all: boolean): void {
    art.element.hidden = picker.element.hidden = !all;
    change.hidden = all;
    chosenBox.hidden = all && !portrait;
  }

  function fill(typed: Typed): void {
    pickedArt = typed.art !== null;
    art.set(typed.art ?? FIRST_ART.player);
    size.select.value = typed.size;
    fields.hp.input.value = typed.hp;
    showChosen();
    footer.fail('');
  }
  /** What the PDF does not say stays as it is: the size, and a picture that the DM chose. */
  function fillFrom(draft: CharacterDraft): void {
    fullName = draft.fullName;
    const short = fullName === null ? '' : shortName(fullName);
    const isNameTyped = isTyped(name, before);
    if (!isNameTyped) {
      name.input.value = short;
      name.fail('');
    }
    setHint(name, isNameTyped ? NAME_HINT : fullName === null ? `Not found in the PDF. Type it. ${NAME_HINT}`
      : short === fullName ? NAME_HINT : `Shortened from "${fullName}". ${NAME_HINT}`);
    if (!pickedArt && !portrait) art.set(artForClass(draft.classLevel));
    showChosen();
    showSet(false);
    fields.fill(draft, true, before);
    footer.fail('');
    openMore(true);
    const active = document.activeElement;
    const isTyping = active instanceof HTMLInputElement && form.contains(active) && isOnScreen(active);
    showCheck(true);
    if (isTyping) {
      announce(CHECK);
      active.scrollIntoView({ block: 'nearest' });
      return;
    }
    check.focus();
    check.scrollIntoView({ block: 'start' });
  }
  function showCheck(isFromPdf: boolean): void {
    check.hidden = !isFromPdf;
    card.hidden = orType.hidden = isFromPdf;
  }
  function clear(): void {
    setPortrait(null);
    picker.clear();
    pdf.reset();
    fields.clear();
    fill({ art: null, size: 'medium', hp: '' });
    fullName = null;
    name.input.value = '';
    name.fail('');
    setHint(name, NAME_HINT);
    openMore(false);
    showCheck(false);
  }
  function done(words: string | null): void {
    clear();
    onDone(words);
  }

  const add = oneAtATime(async () => {
    footer.fail('');
    const text = cleanName(tidy(name.input.value), LIMITS.name);
    if (text === null) return void failField(name, NO_NAME);
    const values = fields.read(() => openMore(true));
    if (!values || !ctx.live()) return;
    const { modifier, maxHp: hp } = values;
    const details = { ...values.details, fullName };
    const portraitId = portrait?.portraitId ?? null;
    // With initiative alone too: Character shows it, also while the player is on another map.
    const has = hasDetails(details) || modifier !== 0;
    const player: NewPlayer | null = has || portraitId !== null ? { details: has ? details : null, modifier, portraitId } : null;
    const problem = await addToken(ctx, {
      kind: 'player', art: art.value(), text, label: '', size: size.value(), count: 1, hp, rules: null, player,
    });
    if (problem === null) done('Added. Drag it into place.');
    else footer.fail(problem);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    add();
  });
  ctx.onChange(pdf.update);
  clear();

  return {
    open(host, prefill, whenDone) {
      onDone = whenDone;
      if (prefill) fill(prefill);
      else clear();
      footer.update();
      pdf.update();
      host.replaceChildren(content);
    },
    unsaved: () => portrait !== null || [name, fields.hp].some(({ input }) => input.value.trim() !== ''),
    typed: () => ({ art: pickedArt ? art.value() : null, size: size.value(), hp: fields.hp.input.value }),
  };
}
