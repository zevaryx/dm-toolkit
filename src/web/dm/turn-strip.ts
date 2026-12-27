/** Whose turn it is, above the map, with the way on. Turns are read out from here, whatever tab is shown. */
import type { DmContext } from './context.ts';
import { announce, ignoreHeldEnter, setText } from './dom.ts';
import { canGoBack, canGoNext, changeTurn, turnOf, turnWords, whyUnseen } from './fight-parts.ts';
import { h, icon, pressButton } from './panel-ui.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

export function createTurnStrip(host: HTMLElement, ctx: DmContext): void {
  const previous = h('button', { type: 'button', class: 'icon', 'aria-label': 'Previous turn' }, icon('back'));
  previous.addEventListener('click', () => void changeTurn(ctx, 'previous'));
  const next = pressButton('Next turn', {}, () => void changeTurn(ctx, 'next'));
  next.className = 'primary';
  const round = h('span', { class: 'strip-round' });
  const name = h('span', { class: 'strip-name' });
  const why = h('span', { class: 'sr' });
  const eye = h('span', { class: 'strip-eye' }, icon('hidden'), why);
  host.append(previous, h('p', {}, h('span', { class: 'strip-words' }, round, ' ', name), eye), next);
  stopOffPresses(host);
  for (const b of [previous, next]) ignoreHeldEnter(b);

  /** What was read out last. Null before the first view and without a fight. */
  let said: string | null = null;
  function sayTurn(words: string | null): void {
    if (words !== null && words !== said && (said !== null || hasLooked)) announce(words);
    said = words;
  }
  let hasLooked = false;

  ctx.onChange(() => {
    const fight = ctx.view()?.fight ?? null;
    const isOn = fight !== null && fight.round > 0;
    const hadFocus = host.contains(document.activeElement);
    host.hidden = !isOn;
    if (!isOn) {
      if (hadFocus) document.getElementById('map-focus')?.focus({ preventScroll: true });
      sayTurn(null);
      hasLooked = true;
      return;
    }
    const turn = turnOf(fight);
    setText(round, `Round ${fight.round}:`);
    setText(name, turn ? turn.name : 'nobody left');
    const unseen = turn ? whyUnseen(turn) || (turn.token ? '' : 'Not shown to players') : '';
    eye.hidden = unseen === '';
    setText(why, unseen);
    setOff(previous, !ctx.live() || !canGoBack(fight));
    setOff(next, !ctx.live() || !canGoNext(fight));
    sayTurn(turn ? turnWords(fight, turn) : 'Everyone is out of the fight.');
    hasLooked = true;
  });
}
