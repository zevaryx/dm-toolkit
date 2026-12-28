/** The Phones screen, its button in the header and its row in Setup. */
import { CODE_ID } from '../../shared/protocol.ts';
import type { Command, DmView, PlayingPhone, QrCode, WaitingPhone } from '../../shared/protocol.ts';
import { qrPicture, qrSide } from '../common/qr-picture.ts';
import type { DmContext } from './context.ts';
import { announce, ask, byId, el, ignoreHeldEnter, setText } from './dom.ts';
import { showBlocked, showOrHide } from './handout-bar.ts';
import {
  errorLine, errorText, h, icon, ignoreSecondPress, keyedList, NOT_SENT, oneAtATime, pressButton, toggle, tokenArt, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';
import { openSheet } from './sheet.ts';
import { setOff, stopOffPresses } from './sound-parts.ts';

export const NO_NETWORK = 'No Wi-Fi or network found. Phones cannot join. Connect to Wi-Fi, then start the app again.';
const LEFT_OUT = 'A new character is offered once players can see it on the map.';
const NOBODY_OFFERED = 'No character can be picked yet. Open the table page and reveal a character once.';
const NEW_CODE = 'Make a new code? The old one stops working. Phones you approved keep playing.';
/** A row that has just come under the finger must not take a press that was meant for another one. */
const GUARD_MS = 600;
const MESSAGE_MS = 10_000;
/** The code is at least 220 px; at most this, so that it fits a 320 px screen. */
const CODE_PX = 264;

export const phoneOf = (view: DmView | null, tokenId: string): PlayingPhone | undefined =>
  view?.phones.playing.find((p) => p.tokenId === tokenId);

export function createPhones(ctx: DmContext): { open(): void } {
  let isOpen = false;
  let busy = false;
  let messageTimer = 0;
  let drawnCode = '';
  /** Requests that have been announced. */
  const known = new Set<string>();
  /** The requests in the order in which they were last shown. Null: the screen has just been opened. */
  let shownWaiting: string[] | null = null;
  /** Until when a request takes no press. Only its own row: a phone that keeps asking must not hold up the others. */
  const guards = new Map<string, number>();

  // ---- The header and Setup

  const askingText = h('span');
  const asking = h('button', { type: 'button', class: 'primary ph-asking' }, icon('phone'), askingText);
  asking.addEventListener('click', ignoreSecondPress);
  asking.addEventListener('click', () => open());
  el('phones-asking').append(asking);

  const openButton = h('button', { type: 'button' }, 'Phones');
  openButton.addEventListener('click', () => open());
  const playingCount = h('span', { id: uid() });
  openButton.setAttribute('aria-describedby', playingCount.id);
  el('phones-row').append(h('div', { class: 'row' }, openButton, playingCount));
  el('phones-row').hidden = false;

  // ---- The screen

  const loading = h('p', {}, 'Loading phones…');
  const offline = h('p', { class: 'notice warn' }, 'Not connected. Trying again.');
  const message = h('p', { class: 'ph-message', 'aria-live': 'polite' });
  /** The page's own live region is behind the dialog, and so not read while it is open. */
  const spoken = h('p', { class: 'sr', 'aria-live': 'polite' });

  const waitingList = h('ul', { class: 'ph-list' });
  const waiting = h('section', { class: 'ph-section' }, h('h3', {}, 'Waiting'), waitingList);
  const playingList = h('ul', { class: 'ph-list' });
  const nobody = h('p', { class: 'pn-hint' }, 'No phones yet. Show the code and ask the players to scan it.');
  const playing = h('section', { class: 'ph-section' }, h('h3', {}, 'Playing'), nobody, playingList);

  const moves = toggle('Players can move their tokens', async (allowed) => {
    const result = await ctx.send({ name: 'campaign.moves', allowed });
    if (!result.ok) say(errorText(result.error));
  });
  const offered = h('p', { class: 'pn-hint' });
  const leftOut = h('p', { class: 'pn-hint' });
  const who = h('section', { class: 'ph-section' }, moves.element, offered, leftOut);

  const picture = h('div', { class: 'ph-code' });
  const showError = errorLine();
  const why = h('p', { class: 'pn-hint', id: uid() });
  const show = pressButton('Show at table', { look: 'primary' }, oneAtATime(async () => {
    const view = ctx.view();
    if (!view) return;
    setText(showError, await showOrHide(ctx, CODE_ID, view.handouts.up?.id === CODE_ID));
  }));
  show.setAttribute('aria-describedby', why.id);
  ignoreHeldEnter(show);
  const addressText = h('p');
  const another = pressButton('Try another address', {}, oneAtATime(async () => {
    const code = ctx.view()?.phones.code;
    if (code) await run({ name: 'phone.address', index: (code.address + 1) % code.addresses });
  }));
  const address = h('div', { class: 'ph-address' }, addressText, another);
  const newCode = pressButton('New code', { look: 'quiet' }, oneAtATime(async () => {
    if (await ask(NEW_CODE, 'Keep', 'New code')) await run({ name: 'phone.newCode' });
  }));
  newCode.classList.add('ph-new');
  const codeParts = h('div', { class: 'ph-code-parts' }, picture,
    h('p', {}, 'Scan with the phone\'s camera. The phone must be on the same Wi-Fi.'),
    show, why, showError, address, newCode);
  const noNetwork = h('p', { class: 'notice warn' }, NO_NETWORK);
  const codeSection = h('section', { class: 'ph-section' }, h('h3', {}, 'Code for phones'), noNetwork, codeParts);

  const body = h('div', { class: 'ph-body' }, waiting, playing, who, codeSection);
  const content = h('div', { class: 'ph' }, loading, offline, body, spoken, message);
  stopOffPresses(content);

  function say(text: string): void {
    if (!isOpen) {
      ctx.message(text);
      return;
    }
    window.clearTimeout(messageTimer);
    setText(message, message.textContent === text ? `${text}\u00a0` : text);
    messageTimer = window.setTimeout(() => setText(message, ''), MESSAGE_MS);
  }

  async function run(cmd: Command): Promise<void> {
    if (!ctx.live()) return;
    const result = await ctx.send(cmd);
    if (!result.ok) say(errorText(result.error));
  }

  /** Approve, refuse or remove: one at a time, and what came of it is said. */
  async function answer(cmd: Command, done: string, number: number, name: string): Promise<void> {
    if (busy || !ctx.live()) return;
    busy = true;
    const result = await ctx.send(cmd);
    busy = false;
    say(result.ok ? done : errorText(result.error, {
      answered: 'This was already answered.',
      cancelled: `Phone ${number} stopped asking.`,
      stale: `${name} changed meanwhile. Look again.`,
      limit: '24 phones are approved. Remove one first.',
    }));
  }

  function rowButton(text: string, look: 'primary' | undefined, press: () => void): HTMLButtonElement {
    const b = pressButton(text, look ? { look } : {}, press);
    ignoreHeldEnter(b);
    return b;
  }

  /** A row that can take the focus, so that the next answer is never one press of Enter away. */
  function phoneRow(buttons: HTMLButtonElement[], lines: HTMLElement[]) {
    const art = tokenArt();
    const name = h('span', { class: 'pn-name', id: uid() });
    const detail = h('span', { class: 'pn-detail', id: uid() });
    const box = h('div', {
      class: 'ph-row', role: 'group', tabindex: -1, 'aria-labelledby': `${name.id} ${detail.id}`,
    }, art.element, h('div', { class: 'ph-text' }, name, detail, ...lines), h('div', { class: 'ph-actions' }, ...buttons));
    return { art, name, detail, element: h('li', {}, box) };
  }

  function waitingRow(first: WaitingPhone): Row<WaitingPhone> {
    let item = first;
    const answerThis = (cmd: Command, done: string): void => {
      if (performance.now() >= (guards.get(item.id) ?? 0)) void answer(cmd, done, item.number, item.name);
    };
    const approve = rowButton('Approve', 'primary', () => answerThis(
      { name: 'phone.approve', requestId: item.id, replaces: item.current?.id ?? null },
      `Phone ${item.number} now plays ${item.name}.`));
    const refuse = rowButton('Refuse', undefined, () => answerThis(
      { name: 'phone.refuse', requestId: item.id }, `Phone ${item.number} refused.`));
    const current = h('span', { class: 'ph-note' });
    const others = h('span', { class: 'ph-note' });
    const row = phoneRow([approve, refuse], [current, others]);
    return {
      element: row.element,
      update(next) {
        item = next;
        row.art.set(next.art, 'player', false);
        setText(row.name, next.name);
        setText(row.detail, [`Phone ${next.number}`, next.device].filter(Boolean).join(', '));
        setText(current, next.current ? `${next.name} is on Phone ${next.current.number} now.` : '');
        setText(others, (ctx.view()?.phones.waiting ?? [])
          .filter((o) => o.tokenId === next.tokenId && o.id !== next.id)
          .map((o) => `Phone ${o.number} also asks for ${next.name}.`).join(' '));
        setText(approve.lastElementChild ?? approve, next.current ? 'Move here' : 'Approve');
        const label = `Approve Phone ${next.number} as ${next.name}`;
        approve.setAttribute('aria-label', next.current ? `Move here: ${label}` : label);
        refuse.setAttribute('aria-label', `Refuse Phone ${next.number}`);
        for (const b of [approve, refuse]) setOff(b, !ctx.live());
      },
    };
  }

  function playingRow(first: PlayingPhone): Row<PlayingPhone> {
    let item = first;
    const remove = rowButton('Remove', undefined, async () => {
      if (!ctx.live()) return;
      const { id, number, name } = item;
      const question = `Remove Phone ${number} from ${name}? It cannot move ${name} until you approve it again.`;
      if (await ask(question, 'Keep', 'Remove')) {
        if (busy || !ctx.live()) return say(NOT_SENT);
        await answer({ name: 'phone.remove', phoneId: id }, `Phone ${number} removed.`, number, name);
      }
    });
    const row = phoneRow([remove], []);
    return {
      element: row.element,
      update(next) {
        item = next;
        row.art.set(next.art, 'player', false);
        setText(row.name, `${next.name} · Phone ${next.number}`);
        setText(row.detail, next.connected ? 'Connected' : 'Asleep or away');
        remove.setAttribute('aria-label', `Remove Phone ${next.number} from ${next.name}`);
        setOff(remove, !ctx.live());
      },
    };
  }

  const waitingRows = keyedList<WaitingPhone>(waitingList, waitingRow);
  const playingRows = keyedList<PlayingPhone>(playingList, playingRow);

  /** Where the focus is among the rows, by number, or -1. */
  const focusedAt = (list: HTMLElement): number =>
    [...list.children].findIndex((row) => row.contains(document.activeElement));

  function drawCode(qr: QrCode): void {
    const dpr = window.devicePixelRatio;
    const key = `${qr.modules} ${dpr}`;
    if (key === drawnCode) return;
    drawnCode = key;
    const svg = qrPicture(qr, 'Code for phones to join');
    const side = `${qrSide(qr, CODE_PX, dpr)}px`;
    svg.style.width = side;
    svg.style.height = side;
    picture.replaceChildren(svg);
  }

  function renderScreen(view: DmView | null): void {
    loading.hidden = view !== null;
    body.hidden = view === null;
    offline.hidden = view === null || ctx.live();
    if (!view) return;
    const { phones, handouts, campaign } = view;
    const live = ctx.live();

    const wasWaiting = focusedAt(waitingList);
    const wasPlaying = focusedAt(playingList);
    const ids = phones.waiting.map(({ id }) => id);
    for (const id of guards.keys()) if (!ids.includes(id)) guards.delete(id);
    for (const [at, id] of ids.entries()) {
      if (shownWaiting && shownWaiting[at] !== id) guards.set(id, performance.now() + GUARD_MS);
    }
    shownWaiting = ids;
    waiting.hidden = phones.waiting.length === 0;
    waitingRows.update(phones.waiting);
    playingRows.update(phones.playing);
    nobody.hidden = phones.playing.length > 0;
    for (const [list, at] of [[waitingList, wasWaiting], [playingList, wasPlaying]] as const) {
      if (at < 0 || list.contains(document.activeElement)) continue;
      const next = list.children[at]?.querySelector<HTMLElement>('.ph-row');
      if (next) next.focus();
      else el('sheet-title').focus();
    }

    moves.set(campaign.playersMayMove);
    moves.element.disabled = !live;
    offered.hidden = phones.offered.length === 0;
    setText(offered, `Phones can pick: ${phones.offered.join(', ')}.`);
    leftOut.hidden = !phones.leftOut;
    setText(leftOut, phones.offered.length === 0 ? NOBODY_OFFERED : LEFT_OUT);

    const { code } = phones;
    noNetwork.hidden = code !== null;
    codeParts.hidden = code === null;
    if (!code) return;
    drawCode(code.qr);
    const up = handouts.up?.id === CODE_ID;
    setText(show.lastElementChild ?? show, up ? 'Take down' : 'Show at table');
    const blocked = up ? '' : showBlocked(view);
    setText(why, blocked);
    setOff(show, !live || blocked !== '');
    if (up) setText(showError, '');
    address.hidden = code.addresses < 2;
    setText(addressText, `Address ${code.address + 1} of ${code.addresses}.`);
    setOff(another, !live);
    setOff(newCode, !live);
  }

  function announceNew(view: DmView): void {
    if (view.activity.kind === 'fit') return;
    const fresh = view.phones.waiting.filter((w) => !known.has(w.id));
    if (fresh.length === 0) return;
    for (const { id } of fresh) known.add(id);
    const text = fresh.map((w) => `Phone ${w.number} asks to play ${w.name}.`).join(' ');
    if (byId('sheet-dialog', HTMLDialogElement).open) setText(spoken, text);
    else announce(text);
  }

  ctx.onChange(() => {
    const view = ctx.view();
    const count = view?.phones.waiting.length ?? 0;
    const host = el('phones-asking');
    const hadFocus = host.contains(document.activeElement);
    host.hidden = count === 0 || view?.activity.kind === 'fit';
    setText(askingText, `${count} asking`);
    asking.setAttribute('aria-label', `${count} asking: phones waiting to join`);
    if (hadFocus && host.hidden) document.querySelector<HTMLElement>('#tabs [aria-current]')?.focus();
    if (view) {
      setText(playingCount, `${view.phones.playing.length} playing`);
      announceNew(view);
    }
    if (isOpen) renderScreen(view);
  });

  function open(): void {
    openSheet({
      title: 'Phones', content,
      onClose() {
        isOpen = false;
        window.clearTimeout(messageTimer);
        for (const line of [message, spoken, showError]) setText(line, '');
      },
    });
    isOpen = true;
    shownWaiting = null;
    renderScreen(ctx.view());
  }

  return { open };
}
