/** The Initiative tab: no fight, making one, the order with its turns, and Several tokens. */
import type { DmFight } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, ask, ignoreHeldEnter, setText } from './dom.ts';
import { createFightNew } from './fight-new.ts';
import { createFightOrder } from './fight-order.ts';
import { canGoBack, canGoNext, changeTurn } from './fight-parts.ts';
import { createNote, errorText, h, icon, ignoreSecondPress, isOnScreen, oneAtATime, pressButton } from './panel-ui.ts';
import { createSeveral } from './several.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

type Screen = 'none' | 'new' | 'add' | 'order' | 'change' | 'several';

export function createFightPanel(host: HTMLElement, ctx: DmContext): void {
  let screen: Screen = 'none';
  /** Set while this device ends the fight, so that its going is told once. */
  let ending = false;
  const note = createNote(host);

  // ---- No fight

  const noneTitle = h('h2', { tabindex: -1 }, 'Initiative');
  const noTokens = h('p', { class: 'pn-empty' }, 'No tokens on this map. Add them in Tokens first.');
  const newButton = pressButton('New fight', { look: 'primary' }, () => {
    note.clear();
    show('new');
    making.open('new');
  });
  const severalFirst = pressButton('Several tokens', {}, () => openSeveral(severalFirst));
  const noneScreen = h('div', { class: 'fight-none' }, h('div', { class: 'pn-title' }, noneTitle),
    h('p', {}, 'No fight now.'), noTokens, newButton, severalFirst);

  // ---- New fight, Add to fight, Several tokens

  const making = createFightNew(ctx, {
    back() {
      making.clear();
      const isAdding = screen === 'add';
      show(isAdding ? 'order' : 'none');
      (isAdding ? more : newButton).focus();
    },
    made() {
      making.clear();
      show('order');
      heading.focus();
      announce('Order made.');
    },
    added(text) {
      making.clear();
      show('order');
      heading.focus();
      note.say(text);
    },
  });
  /** What opened Several tokens gets the focus back. */
  let severalFrom: HTMLElement = severalFirst;
  const several = createSeveral(ctx, () => {
    show(ctx.view()?.fight ? 'order' : 'none');
    (isOnScreen(severalFrom) ? severalFrom : ctx.view()?.fight ? more : severalFirst).focus();
  }, 'Initiative');
  function openSeveral(from: HTMLElement): void {
    severalFrom = from;
    note.clear();
    show('several');
    several.shown();
  }

  // ---- The order

  const heading = h('h2', { tabindex: -1 });
  const more = pressButton('More', { icon: 'more', look: 'quiet' }, () => openMore(menu.hidden !== false));
  more.setAttribute('aria-expanded', 'false');
  function openMore(isOpen: boolean): void {
    menu.hidden = !isOpen;
    more.setAttribute('aria-expanded', String(isOpen));
  }
  const addButton = pressButton('Add to fight', { icon: 'add' }, () => {
    note.clear();
    show('add');
    making.open('add');
  });
  const changeButton = pressButton('Change order', { icon: 'edit' }, () => {
    note.clear();
    show('change');
    heading.focus();
  });
  const severalButton = pressButton('Several tokens', { icon: 'damage' }, () => openSeveral(more));
  const endButton = pressButton('End fight', { icon: 'stop' }, oneAtATime(async () => {
    const id = ctx.view()?.fight?.id;
    if (id === undefined) return;
    if (!(await ask('End the fight? The order is cleared. Hit points, conditions and notes stay.', 'Keep fighting', 'End fight'))) return;
    ending = true;
    const result = await ctx.send({ name: 'fight.end', fightId: id });
    ending = false;
    if (!result.ok) {
      note.say(errorText(result.error));
      return;
    }
    note.say('Fight ended.');
    noneTitle.focus();
  }));
  const menu = h('div', { class: 'fight-menu', hidden: true }, addButton, changeButton, severalButton, endButton);
  const top = h('div', { class: 'fight-top' }, heading, more, menu);
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    openMore(false);
    more.focus();
  });

  const elsewhere = h('p');
  const openMap = pressButton('Open map', {}, () => {
    const fight = ctx.view()?.fight;
    if (fight) ctx.openMap(fight.mapId);
  });
  const elsewhereBox = h('div', { class: 'pn-note fight-elsewhere' }, elsewhere, openMap);
  const order = createFightOrder(ctx);

  const previous = h('button', { type: 'button', class: 'pn-button fight-previous', 'aria-label': 'Previous turn' }, icon('back'));
  previous.addEventListener('click', () => void changeTurn(ctx, 'previous'));
  const done = oneAtATime(async () => {
    const bad = await order.retryMarked();
    // The fight may have ended meanwhile.
    if (screen !== 'change') return;
    if (bad) {
      bad.focus();
      return;
    }
    show('order');
    more.focus();
  });
  // One button, so that it keeps the focus as the fight starts.
  const main = pressButton('Next turn', { look: 'primary' }, () => {
    if (screen === 'change') {
      done();
      return;
    }
    note.clear();
    void changeTurn(ctx, ctx.view()?.fight?.round === 0 ? 'start' : 'next');
  });
  main.classList.add('fight-main');
  main.addEventListener('click', (e) => {
    if (screen === 'change') ignoreSecondPress(e);
  }, { capture: true });
  for (const b of [previous, main]) ignoreHeldEnter(b);
  const orderScreen = h('div', { class: 'fight-screen' }, top, elsewhereBox, order.element,
    h('div', { class: 'fight-foot fight-turns' }, previous, main));

  // ---- What is on screen

  /** The turn that the list was last scrolled to. */
  let shownTurn = '';
  function followTurn(fight: DmFight): void {
    const turn = `${fight.round} ${fight.turnId}`;
    if (screen !== 'order' || turn === shownTurn || !isOnScreen(host)) return;
    shownTurn = turn;
    order.showTurn();
  }
  // The turn may change while another tab is shown.
  new ResizeObserver(() => {
    const fight = ctx.view()?.fight;
    if (fight) followTurn(fight);
  }).observe(host);

  function show(next: Screen): void {
    if (next !== screen) {
      host.scrollTop = 0;
      if (next === 'order') shownTurn = '';
    }
    screen = next;
    openMore(false);
    update();
  }

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    const { fight, open } = view;
    const live = ctx.live();
    const hadFocus = host.contains(document.activeElement);
    if (!fight && (screen === 'order' || screen === 'change' || screen === 'add')) {
      making.clear();
      openMore(false);
      screen = 'none';
      host.scrollTop = 0;
      if (!ending) note.say('Fight ended.');
    } else if (fight && screen === 'none') {
      screen = 'order';
      shownTurn = '';
    } else if (fight && screen === 'new') {
      madeElsewhere();
    }
    const isOrder = screen === 'order' || screen === 'change';
    noneScreen.hidden = screen !== 'none';
    making.element.hidden = screen !== 'new' && screen !== 'add';
    several.element.hidden = screen !== 'several';
    orderScreen.hidden = !isOrder;
    if (hadFocus && !isOnScreen(document.activeElement ?? host)) (screen === 'none' ? noneTitle : heading).focus();

    noTokens.hidden = open.tokens.length > 0;
    setOff(newButton, !live || open.tokens.length === 0);
    setOff(severalFirst, open.tokens.length === 0);
    making.update();
    if (!fight) return;

    const isChanging = screen === 'change';
    setText(heading, isChanging ? 'Change order' : fight.round === 0 ? 'Order made' : `Round ${fight.round}`);
    more.hidden = isChanging;
    const isElsewhere = fight.mapId !== open.id;
    elsewhereBox.hidden = !isElsewhere;
    setText(elsewhere, isElsewhere ? `This fight is on "${view.maps.find((m) => m.id === fight.mapId)?.name ?? ''}".` : '');
    setOff(openMap, !live);
    setOff(endButton, !live);
    order.update(fight, isChanging);
    previous.hidden = isChanging || fight.round === 0;
    setText(main.lastElementChild ?? main, isChanging ? 'Done' : fight.round === 0 ? 'Start round 1' : 'Next turn');
    setOff(previous, !live || !canGoBack(fight));
    const canPress = fight.round === 0 ? fight.entries.some((e) => !e.out) : canGoNext(fight);
    setOff(main, !isChanging && (!live || !canPress));
    followTurn(fight);
  }

  /** The view comes before the answer to this device's own New fight, which then says the rest. */
  function madeElsewhere(): void {
    window.setTimeout(() => {
      if (screen !== 'new' || !ctx.view()?.fight) return;
      making.clear();
      show('order');
      heading.focus();
      note.say('A fight was made on another device.');
    }, 200);
  }

  host.append(note.element, noneScreen, making.element, several.element, orderScreen);
  stopOffPresses(host);
  show('none');
  ctx.onChange(update);
}
