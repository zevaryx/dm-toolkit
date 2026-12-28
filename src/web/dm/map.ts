/** Move tool and the tokens on the map: drag, tap, keyboard and pad. */
import { artUrl } from '../../shared/protocol.ts';
import type { DmToken, MoveInput, Point, Square } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';
import type { Gesture } from '../common/gestures.ts';
import { buildPad } from '../common/pad.ts';
import { announce, button, byId, createSettle, el, focusMap, ignoreHeldEnter, setText } from './dom.ts';
import { hpWords } from './hp-change.ts';
import { svg } from './marks.ts';
import { h, ignoreSecondPress } from './panel-ui.ts';
import { placeLabel } from './stage.ts';
import { describe, NOT_SENT, panMap } from './tools.ts';
import type { MapParts, Tool } from './tools.ts';

const UNCONFIRMED_MS = 1000;
const GLIDE_MS = 150;
const FAR = 5;
const GRAB_PX = 44;
const MIN_DISC_PX = 14;
const SMALL_DISC_PX = 28;
const MIN_ARROW_PX = 14;
/** How far the selection ring reaches past the token (.token.selected .halo in style.css). */
const RING_PX = 7;
const START = 'Tap a token to select it.';
const MOVE_NOT_SENT = 'Move not sent. Try again.';
/** Percent of the disc: a circle for players, a square with cut corners for monsters. */
const SHAPES = {
  player: 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0Z',
  monster: 'M22 0H78L100 22V78L78 100H22L0 78V22Z',
} as const;
const EYE = 'M2 12c3-5 6-7 10-7s7 2 10 7c-3 5-6 7-10 7s-7-2-10-7zM4 3l16 18';

interface Pending { to: Square; seq: number; slow: boolean; timer: number }
interface Placed {
  button: HTMLButtonElement; disc: HTMLElement; image: HTMLImageElement; number: HTMLElement; token: DmToken;
  /** Its place in squares, as drawn. */
  at: Square; glide: number;
}

const same = (a: Square, b: Square): boolean => a.col === b.col && a.row === b.row;
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

function spoken(t: DmToken, at: Square, isNow: boolean): string {
  const seen = !t.shown ? ['hidden from players'] : t.inHiddenArea ? ['in a hidden area'] : [];
  return [t.name, t.kind, capital(t.size), ...isNow ? ['its turn now'] : [], ...seen, ...t.conditions.map(capital), describe(at)].join(', ');
}

export interface MoveTool extends Tool {
  /** This device is removing the token itself, so its going needs no message. */
  removing(tokenId: string): void;
}

export function createMoveTool(
  { ctx, stage }: MapParts, isOn: () => boolean, edit: (tokenId: string) => void,
): MoveTool {
  const layer = el('token-layer');
  const dragLabel = el('drag-label');
  const padMiddle = document.createElement('span');
  padMiddle.className = 'pad-middle';
  padMiddle.setAttribute('aria-hidden', 'true');
  const panIcon = document.querySelector('#tools [data-tool="move"] svg')?.cloneNode(true);
  const placed = new Map<string, Placed>();
  const pending = new Map<string, Pending>();
  const announced = new Map<string, string>();
  const removed = new Set<string>();
  const hpNow = h('span', { class: 'token-hp-now' });
  button('token-hp').append(' ', hpNow);
  const hasNote = h('span', { class: 'token-hp-now' }, 'Has a note');
  button('token-stats').append(' ', hasNote);
  let selected: string | null = null;
  let drag: { id: string; to: Square | null } | null = null;
  let mapId = '';
  let seq = 0;
  let message = '';
  let isError = false;
  let sending = false;

  /** The token that has the turn mark. */
  let marked: string | null = null;

  const tokenOf = (id: string | null): DmToken | undefined => ctx.view()?.open.tokens.find((t) => t.id === id);
  const position = (t: DmToken): Square => pending.get(t.id)?.to ?? { col: t.col, row: t.row };
  const canMove = (): boolean => ctx.live() && stage.ready() && stage.grid() !== null;

  /** Keeps a token of this size wholly on the map. */
  function onMap(at: Square, t: DmToken): Square {
    const side = sizeInSquares(t.size);
    const { cols, rows } = stage.grid() ?? { cols: side, rows: side };
    return {
      col: Math.min(Math.max(at.col, 0), cols - side), row: Math.min(Math.max(at.row, 0), rows - side),
    };
  }

  // ---- Drawing

  function create(t: DmToken): Placed {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'token';
    const disc = document.createElement('span');
    disc.className = 'disc';
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    const lines = (...names: string[]): SVGElement => {
      const drawing = svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' });
      drawing.append(...names.map((name) => svg('path', { class: name, d: SHAPES[t.kind] })));
      return drawing;
    };
    const eye = svg('svg', { class: 'eye', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5' });
    eye.append(svg('path', { d: EYE }), svg('circle', { cx: '12', cy: '12', r: '2.5' }));
    // The rings are under the picture, so that they never cover a small one.
    const number = document.createElement('span');
    number.className = 'number';
    disc.append(lines('halo', 'edge'), image, lines('rim', 'ring-dark', 'ring-light'), eye, number);
    element.append(disc);
    element.dataset['kind'] = t.kind;
    element.addEventListener('click', (e) => {
      if (e.detail === 0) toggle(t.id); // Enter or Space; the stage handles presses
    });
    element.addEventListener('keydown', (e) => {
      const delta = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      }[e.key];
      if (!delta) return;
      e.preventDefault();
      step(t.id, (delta[0] ?? 0) * (e.shiftKey ? FAR : 1), (delta[1] ?? 0) * (e.shiftKey ? FAR : 1), 'keys');
    });
    layer.append(element);
    const entry: Placed = { button: element, disc, image, number, token: t, at: position(t), glide: 0 };
    placed.set(t.id, entry);
    return entry;
  }

  /** Around the one whose turn it is, as on the table: an arrowhead at each corner, outside its squares. */
  const turnMark = h('span', { class: 'turn-mark', 'aria-hidden': 'true', hidden: true });
  for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
    const arrow = svg('svg', { viewBox: '0 0 24 24', 'data-corner': corner });
    arrow.append(svg('path', { d: 'M21 21L3 14.5L10.5 10.5L14.5 3Z' }));
    turnMark.append(arrow);
  }
  layer.append(turnMark);
  /** The token whose turn it is, on whatever map it is. */
  const turnToken = (): string | null => {
    const fight = ctx.view()?.fight;
    return (fight && fight.round > 0 && fight.entries.find((e) => e.id === fight.turnId)?.token?.id) || null;
  };
  function markTurn(p: Placed, left: string, top: string, w: number, height: number): void {
    turnMark.style.left = left;
    turnMark.style.top = top;
    turnMark.style.width = `${w}px`;
    turnMark.style.height = `${height}px`;
    turnMark.style.setProperty('--arrow', `${Math.min(30, Math.max(MIN_ARROW_PX, Math.min(w, height) * 0.42))}px`);
    turnMark.classList.toggle('glide', p.button.classList.contains('glide'));
  }

  let drawnZoom = 0;
  function putInPlace(p: Placed): void {
    const g = stage.grid();
    if (!g) return;
    const { zoom } = stage.camera();
    const side = sizeInSquares(p.token.size);
    const w = g.cellW * zoom;
    const cellH = g.cellH * zoom;
    p.button.style.left = `${(g.x0 + (p.at.col + side / 2) * g.cellW) * zoom}px`;
    p.button.style.top = `${(g.y0 + (p.at.row + side / 2) * g.cellH) * zoom}px`;
    const size = Math.max(MIN_DISC_PX, Math.min(w, cellH) * (p.token.size === 'tiny' ? 0.5 : side * 0.9));
    p.disc.style.width = p.disc.style.height = `${size}px`;
    p.disc.style.setProperty('--number', `${Math.min(Math.max(10, size * 0.3), 22)}px`);
    p.button.classList.toggle('small', size < SMALL_DISC_PX);
    p.button.style.width = `${Math.max(GRAB_PX, w * side)}px`;
    p.button.style.height = `${Math.max(GRAB_PX, cellH * side)}px`;
    if (p.token.id === marked) markTurn(p, p.button.style.left, p.button.style.top, w * side, cellH * side);
  }
  stage.onDraw(() => {
    if (!stage.grid()) return;
    const { x, y } = stage.toView({ x: 0, y: 0 });
    const g = stage.grid();
    const { zoom } = stage.camera();
    layer.style.transform = `translate(${x - (g?.x0 ?? 0) * zoom}px, ${y - (g?.y0 ?? 0) * zoom}px)`;
    if (zoom === drawnZoom) return;
    drawnZoom = zoom;
    for (const p of placed.values()) putInPlace(p);
  });

  function drawTokens(): void {
    const tokens = ctx.view()?.open.tokens ?? [];
    const ids = new Set(tokens.map((t) => t.id));
    const turn = turnToken();
    marked = turn !== null && ids.has(turn) ? turn : null;
    turnMark.hidden = marked === null;
    for (const [id, p] of placed) {
      if (ids.has(id)) continue;
      p.button.remove();
      placed.delete(id);
      announced.delete(id);
    }
    for (const t of tokens) {
      const p = placed.get(t.id) ?? create(t);
      const at = (drag?.id === t.id && drag.to) || position(t);
      if (!same(at, p.at) && drag?.id !== t.id) {
        window.clearTimeout(p.glide);
        p.button.classList.add('glide');
        p.glide = window.setTimeout(() => p.button.classList.remove('glide'), GLIDE_MS);
      }
      p.token = t;
      p.at = at;
      setText(p.number, /\d+$/.exec(t.name)?.[0] ?? '');
      putInPlace(p);
      const url = artUrl(t.art);
      if (p.image.getAttribute('src') !== url) p.image.src = url;
      const { classList } = p.button;
      classList.toggle('selected', selected === t.id);
      classList.toggle('unconfirmed', pending.get(t.id)?.slow === true);
      classList.toggle('not-shown', !t.shown);
      classList.toggle('has-condition', t.conditions.length > 0);
      classList.toggle('in-hidden', t.shown && t.inHiddenArea);
      const label = spoken(t, position(t), t.id === marked);
      if (p.button.getAttribute('aria-label') !== label) p.button.setAttribute('aria-label', label);
      p.button.setAttribute('aria-pressed', String(selected === t.id));
      p.button.disabled = !canMove() || !isOn();
      // Small ones stay in reach on top of large ones.
      p.button.style.zIndex = String(selected === t.id ? 9 : 5 - sizeInSquares(t.size));
    }
  }

  function render(): void {
    const view = ctx.view();
    if (view && view.open.id !== mapId) {
      mapId = view.open.id;
      selected = null;
      announced.clear();
    }
    if (view && selected !== null && !tokenOf(selected)) {
      if (!removed.has(selected)) say('This token was deleted.');
      selected = null;
      drag = null;
    }
    drawTokens();
    if (!drag) dragLabel.hidden = true;

    const t = tokenOf(selected);
    const label = t ? `Move ${t.name}` : 'Pan map';
    setText(el('move-label'), label);
    el('move-pad').setAttribute('aria-label', label);
    const hasGrid = !stage.ready() || stage.grid() !== null;
    setText(el('move-text'), message || (t ? `${t.name}. Tap a square.` : hasGrid ? START : 'Grid not set'));
    el('move-text').classList.toggle('error', isError && message !== '');
    el('move-buttons').hidden = !t;
    el('move-panel').toggleAttribute('data-selected', t !== undefined);
    el('move-panel').toggleAttribute('data-message', message !== '');
    setText(hpNow, t?.hp ? hpWords(t.hp) : '');
    // The note of a monster with a stat block is at the top of that.
    const hasStats = t !== undefined && t.rules !== null;
    button('token-stats').hidden = !hasStats;
    button('token-note').hidden = hasStats;
    hasNote.hidden = !t || t.note === null;
    if (t) button('token-stats').setAttribute('aria-label', `Stat block: ${t.name}${t.note === null ? '' : ', has a note'}`);
    setText(button('token-shown'), t?.shown ? 'Hide from players' : 'Show to players');
    button('token-shown').disabled = !ctx.live() || sending;
    for (const b of padButtons) b.disabled = t ? !canMove() : !stage.ready();
    const key = t ? `${t.art} ${t.kind}` : 'pan';
    if (padMiddle.dataset['key'] !== key) {
      padMiddle.dataset['key'] = key;
      padMiddle.replaceChildren();
      if (t) {
        const image = document.createElement('img');
        image.src = artUrl(t.art);
        image.alt = '';
        image.dataset['kind'] = t.kind;
        padMiddle.append(image);
      } else if (panIcon) {
        padMiddle.append(panIcon);
      }
    }
    for (const token of view?.open.tokens ?? []) sayPlace(token, position(token));
  }

  function say(words: string, error = false): void {
    message = words;
    isError = error;
    announce(words);
  }
  /** Says where a token is, once per change. The first sight of a token is silent. */
  function sayPlace(t: DmToken, at: Square): void {
    const words = `${t.name}, ${describe(at)}`;
    const before = announced.get(t.id);
    announced.set(t.id, words);
    if (before !== undefined && before !== words) announce(words);
  }

  // ---- Moving

  async function move(id: string, target: Square, input: MoveInput): Promise<void> {
    const token = tokenOf(id);
    const view = ctx.view();
    if (!view || !token || !canMove()) {
      if (token) say(MOVE_NOT_SENT, true);
      render();
      return;
    }
    const to = onMap(target, token);
    if (same(to, position(token))) {
      render();
      return;
    }
    window.clearTimeout(pending.get(id)?.timer);
    const mine: Pending = {
      to, seq: ++seq, slow: false,
      timer: window.setTimeout(() => {
        mine.slow = true;
        render();
      }, UNCONFIRMED_MS),
    };
    pending.set(id, mine);
    message = '';
    render();

    const result = await ctx.send({ name: 'token.move', mapId: view.open.id, tokenId: id, to, input });
    if (pending.get(id)?.seq === mine.seq) {
      window.clearTimeout(mine.timer);
      pending.delete(id);
    }
    if (!result.ok) {
      const now = tokenOf(id);
      if (now) announced.set(id, `${now.name}, ${describe(position(now))}`);
      if (now) say(MOVE_NOT_SENT, true);
    }
    render();
  }
  function step(id: string, dx: number, dy: number, input: MoveInput): void {
    const token = tokenOf(id);
    if (!token) return;
    const from = position(token);
    void move(id, { col: from.col + dx, row: from.row + dy }, input);
  }

  function select(id: string | null): void {
    selected = id;
    message = '';
    render();
    const token = tokenOf(id);
    if (token) announce(`${token.name}. Tap a square.`);
  }
  const toggle = (id: string): void => select(selected === id ? null : id);

  // ---- Presses

  function middleOf(p: Placed): Point {
    const side = sizeInSquares(p.token.size);
    return stage.toView({ x: p.at.col + side / 2, y: p.at.row + side / 2 });
  }
  /** Whether a point is within `extra` px of a token's picture. */
  function isOnDisc(p: Placed, at: Point, extra: number): boolean {
    const m = middleOf(p);
    return Math.hypot(at.x - m.x, at.y - m.y) <= p.disc.offsetWidth / 2 + extra;
  }
  function covers(p: Placed, at: Point): boolean {
    const s = stage.squareAt(at);
    const side = sizeInSquares(p.token.size);
    return s !== null && s.col >= p.at.col && s.row >= p.at.row && s.col < p.at.col + side && s.row < p.at.row + side;
  }
  /** The nearest of the tokens that pass the test, small ones first when two lie on each other. */
  function nearest(at: Point, test: (p: Placed) => boolean): Placed | null {
    let best: Placed | null = null;
    let least = Infinity;
    for (const p of placed.values()) {
      if (!test(p)) continue;
      const m = middleOf(p);
      const far = Math.hypot(at.x - m.x, at.y - m.y) / Math.max(GRAB_PX, p.disc.offsetWidth);
      if (far > least) continue;
      best = p;
      least = far;
    }
    return best;
  }
  function inGrabArea(p: Placed, at: Point): boolean {
    const m = middleOf(p);
    return Math.abs(at.x - m.x) <= p.button.offsetWidth / 2 && Math.abs(at.y - m.y) <= p.button.offsetHeight / 2;
  }

  function tap(at: Point): void {
    if (!canMove()) return;
    const mine = selected === null ? null : placed.get(selected) ?? null;
    if (!mine) {
      const hit = nearest(at, (p) => inGrabArea(p, at));
      if (hit) select(hit.token.id);
      return;
    }
    if (isOnDisc(mine, at, RING_PX) || covers(mine, at)) {
      select(null);
      return;
    }
    // The grab area of a small token reaches over its neighbours, where a tap means the square.
    const other = nearest(at, (p) => p !== mine && (isOnDisc(p, at, 2) || covers(p, at)));
    if (other) {
      select(other.token.id);
      return;
    }
    const to = stage.squareAt(at);
    if (!to) return;
    selected = null;
    void move(mine.token.id, to, 'tap');
  }

  function dragToken(p: Placed, from: Point): Gesture['drag'] {
    const { id } = p.token;
    const start = middleOf(p);
    const side = sizeInSquares(p.token.size);
    const end = (): void => {
      drag = null;
      dragLabel.hidden = true;
      render();
    };
    return {
      move(at) {
        if (!tokenOf(id)) return;
        const middle = { x: start.x + at.x - from.x, y: start.y + at.y - from.y };
        const s = stage.toSquares(middle);
        const to = stage.squareAt(middle) && onMap(
          { col: Math.round(s.x - side / 2), row: Math.round(s.y - side / 2) }, p.token,
        );
        drag = { id, to };
        const { w } = stage.viewport();
        placeLabel(dragLabel, to ? capital(describe(to)) : '', to && {
          x: Math.min(Math.max(at.x, 80), w - 80), y: Math.max(at.y - 40, 28),
        });
        drawTokens();
      },
      drop() {
        const to = drag?.to;
        drag = null;
        dragLabel.hidden = true;
        if (to) {
          selected = null;
          void move(id, to, 'drag');
        } else {
          render();
        }
      },
      cancel: end,
    };
  }

  const padButtons = buildPad(el('move-pad'), (dx, dy) => {
    if (selected) step(selected, dx, dy, 'pad');
    else panMap(stage, dx, dy);
  }, { repeat: false });
  el('move-pad').append(padMiddle);

  ignoreHeldEnter(button('token-shown'));
  const shownSettle = createSettle();
  button('token-shown').addEventListener('click', async () => {
    const token = tokenOf(selected);
    if (!token || sending) return;
    const shown = !token.shown;
    if (shown && shownSettle.isSettling(token.id)) return;
    // The button is about to do the opposite.
    focusMap();
    sending = true;
    render();
    const result = await ctx.send({ name: 'token.shown', tokenId: token.id, shown });
    sending = false;
    if (result.ok) shownSettle.answered(token.id);
    if (selected === token.id) {
      const later = shown && token.inHiddenArea ? ' Players will see it when the area is revealed.' : '';
      if (result.ok) say(`${token.name} is now ${shown ? 'shown to' : 'hidden from'} players.${later}`);
      else say(NOT_SENT, true);
    }
    render();
  });
  button('token-edit').addEventListener('click', () => {
    if (selected) edit(selected);
  });
  button('token-hp').addEventListener('click', ignoreSecondPress);
  button('token-hp').addEventListener('click', () => {
    if (selected) ctx.openHitPoints([selected]);
  });
  button('token-note').addEventListener('click', ignoreSecondPress);
  button('token-note').addEventListener('click', () => {
    if (selected) ctx.openNote({ kind: 'token', id: selected });
  });
  button('token-stats').addEventListener('click', ignoreSecondPress);
  button('token-stats').addEventListener('click', () => {
    if (selected) ctx.openStatBlock(selected);
  });
  byId('map-image', HTMLImageElement).addEventListener('load', () => (drawnZoom = 0));

  return {
    press(at) {
      const mine = selected === null ? undefined : placed.get(selected);
      const hit = !canMove() ? null
        : mine && inGrabArea(mine, at) ? mine : nearest(at, (p) => inGrabArea(p, at));
      const moving = hit && dragToken(hit, at);
      return moving ? { drag: moving, tap } : { tap };
    },
    arrow: (dx, dy, shift) => panMap(stage, dx, dy, shift),
    clear() {
      if (selected === null) return false;
      select(null);
      return true;
    },
    leave() {
      selected = null;
      drag = null;
      message = '';
      drawTokens();
    },
    render,
    removing(tokenId) {
      removed.add(tokenId);
    },
  };
}
