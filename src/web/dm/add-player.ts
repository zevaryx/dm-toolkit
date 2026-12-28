/** The form for a new player, in Add token. */
import { cleanName } from '../../shared/parse.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { h, oneAtATime, tidy } from './panel-ui.ts';
import {
  addFooter, addToken, artField, failField, FIRST_ART, hpField, nameField, NO_NAME, readHp, sizeField,
} from './token-fields.ts';
import type { AddForm, Typed } from './token-fields.ts';

export function createAddPlayer(ctx: DmContext): AddForm<Typed> {
  let onDone: (words: string | null) => void = () => undefined;
  let pickedArt = false;
  const art = artField(() => (pickedArt = true));
  const name = nameField();
  const size = sizeField();
  const hp = hpField();
  const footer = addFooter(ctx, () => done(null));
  const form = h('form', { novalidate: true }, art.element, name.box, size.box, hp.box, footer.element);

  function fill(typed: Typed): void {
    pickedArt = typed.art !== null;
    art.set(typed.art ?? FIRST_ART.player);
    size.select.value = typed.size;
    hp.input.value = typed.hp;
    footer.fail('');
  }
  function clear(): void {
    fill({ art: null, size: 'medium', hp: '' });
    name.input.value = '';
    for (const field of [name, hp]) field.fail('');
  }
  function done(words: string | null): void {
    clear();
    onDone(words);
  }

  const add = oneAtATime(async () => {
    footer.fail('');
    const text = cleanName(tidy(name.input.value), LIMITS.name);
    if (text === null) return void failField(name, NO_NAME);
    const points = readHp(hp);
    if (!points || !ctx.live()) return;
    const problem = await addToken(ctx, {
      kind: 'player', art: art.value(), text, label: '', size: size.value(), count: 1, ...points, rules: null, player: null,
    });
    if (problem === null) done('Added. Drag it into place.');
    else footer.fail(problem);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    add();
  });

  return {
    open(host, prefill, whenDone) {
      onDone = whenDone;
      if (prefill) fill(prefill);
      else clear();
      footer.update();
      host.replaceChildren(form);
    },
    typed: () => ({ art: pickedArt ? art.value() : null, size: size.value(), hp: hp.input.value }),
  };
}
