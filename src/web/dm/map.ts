/** The DM's map and token: drag, tap, keyboard and move pad. */
import type { Command, DmView, MoveInput, Square, TokenView } from '../../shared/protocol.ts';
import { announce, button, byId, el, setText } from './dom.ts';
import { buildPad } from './pad.ts';

const DRAG_PX = 8;
const UNCONFIRMED_MS = 1000;
/** How far the selection ring reaches past the token's circle (.token.selected span in style.css). */
const RING_PX = 7;

export type Send = (cmd: Command) => Promise<{ ok: boolean }>;

interface Pending { to: Square; seq: number; slow: boolean; timer: number }
interface Drag {
  id: string; pointerId: number; startX: number; startY: number;
  /** Pointer position relative to the token's centre when picked up. */
  offsetX: number; offsetY: number;
  moved: boolean; to: Square | null;
}

export interface MapView {
  update(view: DmView): void;
  setLive(live: boolean, dimmed: boolean): void;
}

const describe = ({ col, row }: Square): string => `column ${col + 1}, row ${row + 1}`;
const label = (at: Square): string => `Token, ${describe(at)}`;

export function createMap(send: Send): MapView {
  const stage = el('stage');
  const image = byId('map-image', HTMLImageElement);
  const dragLabel = el('drag-label');
  const tokens = new Map<string, HTMLButtonElement>();
  const pending = new Map<string, Pending>();
  const announced = new Map<string, string>();
  let view: DmView | null = null;
  let live = false;
  let selected: string | null = null;
  let drag: Drag | null = null;
  let mapUrl = '';
  let seq = 0;

  const serverToken = (id: string): TokenView | undefined => view?.tokens.find((t) => t.id === id);
  const position = (t: TokenView): Square => pending.get(t.id)?.to ?? t;

  function render(): void {
    if (!view) return;
    const { map } = view;
    for (const [id, element] of tokens) {
      if (!serverToken(id)) {
        element.remove();
        tokens.delete(id);
      }
    }
    for (const token of view.tokens) {
      const element = tokens.get(token.id) ?? addToken(token.id);
      const at = (drag?.id === token.id && drag.moved && drag.to) || position(token);
      element.style.left = `${((at.col + 0.5) / map.cols) * 100}%`;
      element.style.top = `${((at.row + 0.5) / map.rows) * 100}%`;
      element.classList.toggle('selected', selected === token.id);
      element.classList.toggle('unconfirmed', pending.get(token.id)?.slow === true);
      element.classList.toggle('dragging', drag?.id === token.id && drag.moved);
      element.setAttribute('aria-label', label(position(token)));
      element.setAttribute('aria-pressed', String(selected === token.id));
      element.disabled = !live;
    }
    el('selected-hint').hidden = selected === null;
    for (const b of padButtons) b.disabled = !live || view.tokens.length === 0;
  }

  /** Says where a token is, once per change. The first sight of a token is silent. */
  function say(id: string, at: Square): void {
    const text = label(at);
    const before = announced.get(id);
    announced.set(id, text);
    if (before !== undefined && before !== text) announce(text);
  }

  async function move(id: string, to: Square, input: MoveInput): Promise<void> {
    const token = serverToken(id);
    if (!view || !live || !token) return;
    const { cols, rows } = view.map;
    if (to.col < 0 || to.row < 0 || to.col >= cols || to.row >= rows) return;
    const from = position(token);
    if (to.col === from.col && to.row === from.row) return;

    window.clearTimeout(pending.get(id)?.timer);
    const mine: Pending = {
      to, seq: ++seq, slow: false,
      timer: window.setTimeout(() => {
        mine.slow = true;
        render();
      }, UNCONFIRMED_MS),
    };
    pending.set(id, mine);
    el('notice-move').hidden = true;
    say(id, to);
    render();

    const result = await send({ name: 'token.move', tokenId: id, to, input });
    if (pending.get(id)?.seq === mine.seq) {
      window.clearTimeout(mine.timer);
      pending.delete(id);
    }
    if (!result.ok) {
      el('notice-move').hidden = false;
      const now = serverToken(id);
      if (now) announced.set(id, label(position(now)));
    }
    render();
  }

  function squareAt(x: number, y: number): Square | null {
    if (!view) return null;
    const r = stage.getBoundingClientRect();
    if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
    return {
      col: Math.floor(((x - r.left) / r.width) * view.map.cols),
      row: Math.floor(((y - r.top) / r.height) * view.map.rows),
    };
  }

  function endDrag(): void {
    drag = null;
    dragLabel.hidden = true;
    render();
  }

  function toggle(id: string): void {
    selected = selected === id ? null : id;
    render();
    if (selected) announce('Token selected. Tap a square.');
  }

  /** A square moved by dx and dy, stopping at the edges, so a diagonal slides along one. */
  function step(from: Square, dx: number, dy: number, map: DmView['map']): Square {
    const clamp = (n: number, size: number): number => Math.min(Math.max(n, 0), size - 1);
    return { col: clamp(from.col + dx, map.cols), row: clamp(from.row + dy, map.rows) };
  }

  /** Whether a point is on the token's circle or the selection ring around it. */
  function onRing(id: string, x: number, y: number): boolean {
    const circle = tokens.get(id)?.querySelector('span')?.getBoundingClientRect();
    if (!circle) return false;
    const distance = Math.hypot(x - (circle.left + circle.width / 2), y - (circle.top + circle.height / 2));
    return distance <= circle.width / 2 + RING_PX;
  }

  /**
   * A press on the token that was not a drag. Its grab area covers neighbouring squares on a phone,
   * so when it is already selected a tap there moves, unless it is on the ring or the token's square.
   */
  function tap(id: string, x: number, y: number): void {
    const token = serverToken(id);
    const to = squareAt(x, y);
    const from = token && position(token);
    if (selected === id && from && to && !onRing(id, x, y) && (to.col !== from.col || to.row !== from.row)) {
      selected = null;
      void move(id, to, 'tap');
    } else {
      toggle(id);
    }
  }

  function addToken(id: string): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'token';
    element.append(document.createElement('span'));

    element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !live || drag) return;
      const r = element.getBoundingClientRect();
      drag = {
        id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
        offsetX: e.clientX - (r.left + r.width / 2), offsetY: e.clientY - (r.top + r.height / 2),
        moved: false, to: null,
      };
      element.setPointerCapture(e.pointerId);
    });
    element.addEventListener('pointermove', (e) => {
      if (drag?.pointerId !== e.pointerId) return;
      drag.moved ||= Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > DRAG_PX;
      if (!drag.moved) return;
      drag.to = squareAt(e.clientX - drag.offsetX, e.clientY - drag.offsetY);
      dragLabel.hidden = drag.to === null;
      if (drag.to) {
        setText(dragLabel, `Column ${drag.to.col + 1}, row ${drag.to.row + 1}`);
        dragLabel.style.left = `${Math.min(Math.max(e.clientX, 80), window.innerWidth - 80)}px`;
        dragLabel.style.top = `${e.clientY - 48}px`;
      }
      render();
    });
    element.addEventListener('pointerup', (e) => {
      if (drag?.pointerId !== e.pointerId) return;
      const { moved, to } = drag;
      endDrag();
      if (!moved) tap(id, e.clientX, e.clientY);
      else if (to) {
        selected = null;
        void move(id, to, 'drag');
      }
    });
    element.addEventListener('pointercancel', (e) => {
      if (drag?.pointerId === e.pointerId) endDrag();
    });
    element.addEventListener('click', (e) => {
      if (e.detail === 0) toggle(id); // Enter or Space
    });
    element.addEventListener('keydown', (e) => {
      const size = e.shiftKey ? 5 : 1;
      const delta = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      }[e.key];
      const token = serverToken(id);
      if (!delta || !view || !token) return;
      e.preventDefault();
      const [dx = 0, dy = 0] = delta;
      void move(id, step(position(token), dx * size, dy * size, view.map), 'keys');
    });

    stage.append(element);
    tokens.set(id, element);
    return element;
  }

  const padButtons = buildPad(el('move-pad'), (dx, dy) => {
    const token = view?.tokens[0];
    if (!view || !token) return;
    void move(token.id, step(position(token), dx, dy, view.map), 'pad');
  }, { repeat: false });

  stage.addEventListener('click', (e) => {
    if (!selected || e.target !== image) return;
    const to = squareAt(e.clientX, e.clientY);
    if (!to || !live) return;
    const id = selected;
    // On larger squares the ring reaches past the token's button, onto the map.
    const cancel = onRing(id, e.clientX, e.clientY);
    selected = null;
    render();
    if (!cancel) void move(id, to, 'tap');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || (!drag && !selected)) return;
    selected = null;
    endDrag();
  });
  window.addEventListener('resize', () => sizeSquares());

  function sizeSquares(): void {
    if (view && stage.clientWidth > 0) {
      stage.style.setProperty('--square', `${stage.clientWidth / view.map.cols}px`);
    }
  }
  new ResizeObserver(sizeSquares).observe(stage);

  function loadMap(): void {
    el('map-loading').hidden = false;
    el('map-failed').hidden = true;
    stage.hidden = true;
    image.removeAttribute('src');
    image.src = mapUrl;
  }
  image.addEventListener('load', () => {
    el('map-loading').hidden = true;
    stage.hidden = false;
  });
  image.addEventListener('error', () => {
    el('map-loading').hidden = true;
    el('map-failed').hidden = false;
  });
  button('map-retry').addEventListener('click', loadMap);

  return {
    update(next) {
      view = next;
      const { map } = next;
      stage.style.setProperty('--ratio', String(map.widthPx / map.heightPx));
      stage.style.aspectRatio = `${map.widthPx} / ${map.heightPx}`;
      if (map.url !== mapUrl) {
        mapUrl = map.url;
        loadMap();
      }
      for (const token of next.tokens) say(token.id, position(token));
      sizeSquares();
      render();
    },
    setLive(value, dimmed) {
      live = value;
      stage.classList.toggle('dimmed', dimmed);
      if (!value) {
        selected = null;
        drag = null;
        dragLabel.hidden = true;
      }
      render();
    },
  };
}
