/** Several tokens: who is hit, and who takes half. Then Hit points for all of them. */
import type { DmToken } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { unseenWords } from './fight-parts.ts';
import { hpState, hpWords, lastManyChange, onHpResult, undoHitPoints } from './hp-change.ts';
import { h, icon, ignoreSecondPress, isOnScreen, keyedList, oneAtATime, pressButton, screenTitle, tokenArt } from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

/** `back` leaves it. `shown` is called each time it comes on screen. */
export function createSeveral(ctx: DmContext, back: () => void, backTo = 'Tokens'): { element: HTMLElement; shown(): void } {
  const ticked = new Set<string>();
  const half = new Set<string>();
  const title = screenTitle('Several tokens', backTo, back);
  const result = h('p');
  const undo = pressButton('Undo', { icon: 'undo' }, oneAtATime(async () => {
    const last = lastManyChange();
    if (!last || !ctx.live()) return;
    const { text } = await undoHitPoints(ctx, last.id, last.tokenIds);
    said = text;
    announce(text);
    if (element.contains(document.activeElement) || document.activeElement === document.body) title.heading.focus();
    update();
  }));
  /** What an undo from here did, or why it did not. Until the next change. */
  let said = '';
  const resultBox = h('div', { class: 'pn-note several-result' }, result, undo);
  const empty = h('p', { class: 'pn-empty' });

  const list = h('ul', { class: 'pn-list' });
  const rows = keyedList<DmToken>(list, (made): Row<DmToken> => {
    const { id } = made;
    const box = h('input', { type: 'checkbox' });
    const art = tokenArt();
    const name = h('span', { class: 'pn-name' });
    const hp = h('span', { class: 'pn-detail' });
    const unseen = h('span', { class: 'pn-state' });
    const halfButton = h('button', { type: 'button', class: 'pn-button several-half', 'aria-pressed': 'false' }, 'Half');
    box.addEventListener('change', () => {
      if (box.checked) ticked.add(id);
      else {
        ticked.delete(id);
        half.delete(id);
      }
      update();
    });
    halfButton.addEventListener('click', () => {
      if (!half.delete(id)) half.add(id);
      update();
    });
    return {
      element: h('li', { class: 'several-row' }, h('label', {}, box, art.element,
        h('span', { class: 'pn-row-text' }, name, hp, unseen)), halfButton),
      update(token) {
        const state = hpState(token.hp);
        box.checked = ticked.has(id);
        // As the server says it for a fight: a hidden token first, then a hidden area.
        const why = unseenWords(!token.shown ? 'not-shown' : token.inHiddenArea ? 'hidden-area' : null);
        art.set(token.art, token.kind, why !== '');
        if (unseen.textContent !== why) unseen.replaceChildren(...(why ? [icon('hidden'), why] : []));
        setText(name, token.name);
        setText(hp, token.hp ? `${hpWords(token.hp)}${state ? ` · ${state}` : ''}` : 'No hit points');
        halfButton.hidden = !ticked.has(id);
        halfButton.setAttribute('aria-pressed', String(half.has(id)));
        halfButton.setAttribute('aria-label', `Half damage for ${token.name}`);
      },
    };
  });
  const hint = h('p', { class: 'pn-hint' }, 'Tick who is hit. Half counts for damage only.');
  const go = pressButton('Hit points', { look: 'primary' }, () => {
    const ids = [...ticked];
    if (ids.length > 0) ctx.openHitPoints(ids, ids.filter((id) => half.has(id)));
  });
  go.addEventListener('click', ignoreSecondPress);
  const element = h('div', { class: 'several' }, title.element, resultBox, hint, empty, list,
    h('div', { class: 'fight-foot' }, go));
  stopOffPresses(element);

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    const { tokens } = view.open;
    const ids = new Set(tokens.map((t) => t.id));
    for (const id of ticked) {
      if (ids.has(id)) continue;
      ticked.delete(id);
      half.delete(id);
    }
    rows.update([...tokens.filter((t) => t.kind === 'player'), ...tokens.filter((t) => t.kind === 'monster')]);
    // Not in the page twice while the list of the Tokens tab says much the same.
    empty.hidden = tokens.length > 0 || !isOnScreen(element);
    setText(empty, empty.hidden ? '' : 'No tokens on this map. Add them in Tokens first.');
    hint.hidden = tokens.length === 0;
    setText(go.lastElementChild ?? go, ticked.size === 0 ? 'Hit points' : `Hit points for ${ticked.size}`);
    setOff(go, ticked.size === 0 || !ctx.live());
    const last = lastManyChange();
    setText(result, said || (last?.text ?? ''));
    resultBox.hidden = result.textContent === '';
    undo.hidden = !last;
    setOff(undo, !ctx.live());
  }
  ctx.onChange(update);
  onHpResult((changed) => {
    said = '';
    // The ticks have done their work. The next change starts afresh.
    const isMine = changed !== null && changed.length === ticked.size && changed.every((id) => ticked.has(id));
    if (isMine) {
      ticked.clear();
      half.clear();
    }
    update();
    // After the small screen has closed: on a laptop it lies over this one until then.
    if (isMine) requestAnimationFrame(() => resultBox.scrollIntoView({ block: 'nearest' }));
  });

  return {
    element,
    shown() {
      ticked.clear();
      half.clear();
      said = '';
      update();
      title.heading.focus();
    },
  };
}
