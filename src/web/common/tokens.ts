/** Tokens and their labels. Sizes are in board pixels; `unit` is the side of one square. */
import type { Condition, PlayerToken, Point } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';
import type { Art } from './art.ts';
import { shape } from './dom.ts';
import { markReach, PHONE_MIN_HEAD_PX } from './turn.ts';

/** Below this the number would cover the whole token. The label still has it. */
const MIN_NUMBERED_PX = 28;
const FRONT_MS = 5000;
const SHOWN_CONDITIONS = 2;
/** The part of a cut-corner square's side that each cut takes. */
const CUT = 0.24;
/** Monster pictures are drawn larger, so that their round frame falls outside the cut corners. */
const MONSTER_ZOOM = 1.18;
/** How far the numbers stick out of the token's squares, to cover less of the picture. */
const NUMBER_OUT_PX = 3;
const LABEL_PX = 17;
const MAX_LABEL_PX = 26;
/** On smaller squares the condition words would cover the map. The dashed ring stays. */
const MIN_WORDS_PX = 20;
/** On a phone, whose labels are smaller. Smaller squares show only the labels that matter most. */
const PHONE_LABEL_PX = 13;
const MAX_PHONE_LABEL_PX = 18;
const MIN_LABELLED_PX = 32;
const ROOT_PX = 16;

/** What a phone draws otherwise. Labels are there once, since a phone is held upright. */
export interface PhoneTokens {
  /** The public id of its own token. */
  own(): string | null;
  /** The accessible name. */
  name(token: PlayerToken): string;
  press(tokenId: string): void;
}

/** `T`: what the page keeps of a token. `at` gives back what was drawn. */
export interface TokenLayer<T extends PlayerToken = PlayerToken> {
  /**
   * `heldId` is drawn with the ring of a token that was picked up. The labels of `turnId` keep clear of
   * the turn mark.
   */
  draw(tokens: readonly T[], unit: number, heldId: string | null, turnId: string | null): void;
  /** The token drawn on top at this point of the map, or a near miss by up to `slack` squares. */
  at(p: Point, slack: number): T | null;
  /** Brings the label and all conditions to the front for a while. */
  bringToFront(id: string): void;
}

interface Drawn { body: SVGSVGElement; labels: HTMLElement; look: string; words: string }

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** Bloodied is shown as the first of the conditions, but it gives no dashed ring. */
const conditionNames = ({ bloodied, conditions }: { bloodied: boolean; conditions: readonly Condition[] }): string[] =>
  [...(bloodied ? ['Bloodied'] : []), ...conditions.map(capital)];

function accessibleName(token: PlayerToken): string {
  const { label, kind } = token;
  return [...(label ? [label, kind] : [capital(kind)]), ...conditionNames(token)].join(', ');
}

/** Larger tokens lie below smaller ones, and monsters below players, who need to be picked up. */
function layerOf(token: PlayerToken): number {
  return (4 - sizeInSquares(token.size)) * 2 + (token.kind === 'player' ? 1 : 0);
}

/** A circle, or a square with cut corners, reaching `r` from the middle. */
function outlinePath(token: PlayerToken, c: number, r: number): string {
  if (token.kind === 'player') {
    return `M${c - r} ${c}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;
  }
  const cut = r * 2 * CUT;
  const [from, to] = [c - r, c + r];
  return `M${from + cut} ${from}H${to - cut}L${to} ${from + cut}V${to - cut}L${to - cut} ${to}`
    + `H${from + cut}L${from} ${to - cut}V${from + cut}Z`;
}

/** `isTwice`: for both long sides of the table. */
function numberTag(text: string, side: number, isTwice: boolean): SVGElement[] {
  const size = Math.max(14, Math.min(side * 0.2, 28));
  const height = size * 1.05;
  const width = Math.max(height, size * (0.62 * text.length + 0.35));
  const end = side + NUMBER_OUT_PX;
  const mark = (): SVGElement[] => {
    const parts: SVGElement[] = [
      shape('rect', { x: end - width, y: end - height, width, height, rx: size * 0.2, fill: '#000' }),
      shape('text', {
        x: end - width / 2, y: end - height * 0.17, fill: '#fff', 'font-size': size,
        'text-anchor': 'middle', class: 'number',
      }, text),
    ];
    if (/[69]/.test(text)) {
      parts.push(shape('rect', {
        x: end - width + size * 0.2, y: end - size * 0.13, width: width - size * 0.4, height: size * 0.09, fill: '#fff',
      }));
    }
    return parts;
  };
  if (!isTwice) return mark();
  const turned = shape('g', { transform: `rotate(180 ${side / 2} ${side / 2})` }, mark());
  return [shape('g', {}, mark()), turned];
}

function drawBody(
  token: PlayerToken, unit: number, held: boolean, isOwn: boolean, art: string | null, isTwice: boolean,
): SVGElement[] {
  const side = sizeInSquares(token.size) * unit;
  const c = side / 2;
  const r = (token.size === 'tiny' ? unit / 4 : side / 2) * 0.93;
  const edge = Math.min(Math.max(r * 0.09, 0.8), 3);
  const border = Math.min(Math.max(r * 0.13, 1), 5);
  const path = (reach: number, attributes: Record<string, string | number>): SVGElement =>
    shape('path', { d: outlinePath(token, c, reach), fill: 'none', ...attributes });
  const parts: SVGElement[] = [];
  if (held) {
    parts.push(path(r + 4, { stroke: '#000', 'stroke-width': 13 }), path(r + 4, { stroke: '#ffd400', 'stroke-width': 7 }));
  }
  if (isOwn) {
    // White between black: it shows on any picture, and apart from the token's own white border.
    const ring = Math.min(Math.max(r * 0.16, 1.5), 4);
    parts.push(path(r + ring * 2, { fill: '#000' }), path(r + ring, { stroke: '#fff', 'stroke-width': ring }));
  }
  parts.push(path(r, { fill: '#000' }));
  parts.push(path(r - edge, { fill: token.kind === 'player' ? '#fff' : '#e23b3b' }));
  const inner = r - edge - border;
  parts.push(path(inner, { fill: '#555' }));
  if (art !== null) {
    const reach = inner * (token.kind === 'monster' ? MONSTER_ZOOM : 1);
    const picture = shape('image', { href: art, x: c - reach, y: c - reach, width: reach * 2, height: reach * 2 });
    // Measured from the picture's own corner.
    picture.style.clipPath = `path("${outlinePath(token, reach, inner)}")`;
    parts.push(picture);
  }
  if (token.conditions.length > 0 && !held) {
    const dash = Math.min(Math.max(r * 0.35, 2.5), 9);
    const wide = Math.min(Math.max(r * 0.2, 2), 5);
    const at = r - edge / 2;
    parts.push(path(at, { stroke: '#000', 'stroke-width': wide + 2 }));
    parts.push(path(at, { stroke: '#ffd400', 'stroke-width': wide, 'stroke-dasharray': `${dash} ${dash * 0.7}` }));
  }
  const number = /\d+$/.exec(token.label)?.[0];
  if (number !== undefined && side >= MIN_NUMBERED_PX) parts.push(...numberTag(number, side, isTwice));
  return parts;
}

/** The label, once for each class name in `sides`. `isOwn`: with the word "You". */
function fillLabels(
  host: HTMLElement, token: PlayerToken, name: string, isFront: boolean, hasRoom: boolean, isOwn: boolean, sides: readonly string[],
): void {
  const names = conditionNames(token);
  const more = names.length - SHOWN_CONDITIONS;
  const listed = isFront || more <= 0 ? names.join(', ') : `${names.slice(0, SHOWN_CONDITIONS).join(', ')} +${more}`;
  const lines = [['name', name], ['you', isOwn ? 'You' : ''], ['conditions', isFront || hasRoom ? listed : '']] as const;
  host.replaceChildren(...sides.flatMap((className) => {
    const label = document.createElement('div');
    label.className = className;
    for (const [part, text] of lines) {
      if (!text) continue;
      const line = document.createElement('span');
      line.className = part;
      line.textContent = text;
      label.append(line);
    }
    return label.childElementCount > 0 ? [label] : [];
  }));
}

/** For the keyboard and screen readers. A finger or the mouse presses the map, which looks up the token. */
function letPress(body: SVGSVGElement, press: () => void): void {
  body.setAttribute('tabindex', '0');
  body.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat) return;
    e.preventDefault();
    press();
  });
  body.addEventListener('click', (e) => {
    if (e.detail === 0) press();
  });
}

/** `phone`: null at the table. `bothSides`: whether the table's labels and numbers are there twice, for both long sides. */
export function createTokenLayer<T extends PlayerToken = PlayerToken>(
  host: HTMLElement, art: Art, phone: PhoneTokens | null, bothSides: () => boolean = () => true,
): TokenLayer<T> {
  const isTwice = (): boolean => phone === null && bothSides();
  const drawn = new Map<string, Drawn>();
  let latest: Parameters<TokenLayer<T>['draw']> | null = null;
  let frontId: string | null = null;
  let frontTimer = 0;

  function make(id: string): Drawn {
    const body = shape('svg', { class: 'token', role: phone ? 'button' : 'img' });
    if (phone) letPress(body, () => phone.press(id));
    const labels = document.createElement('div');
    labels.className = 'labels';
    labels.setAttribute('aria-hidden', 'true');
    host.append(labels, body);
    return { body, labels, look: '', words: '' };
  }

  function drawOne(token: PlayerToken, unit: number, held: boolean, hasTurn: boolean): void {
    const element = drawn.get(token.id) ?? make(token.id);
    drawn.set(token.id, element);
    const { body, labels } = element;
    const side = sizeInSquares(token.size) * unit;
    const isFront = token.id === frontId;
    const isOwn = token.id === phone?.own();
    const picture = art.url(token.art);
    const place = `translate(${token.col * unit}px, ${token.row * unit}px)`;
    for (const { style } of [body, labels]) {
      style.transform = place;
      style.width = style.height = `${side}px`;
    }
    body.dataset['col'] = String(token.col);
    body.dataset['row'] = String(token.row);
    body.dataset['label'] = token.label;
    body.classList.toggle('player', token.kind === 'player');
    body.classList.toggle('held', held);
    body.style.zIndex = held ? '' : String(2 + layerOf(token));
    labels.classList.toggle('front', isFront);
    labels.classList.toggle('apart', held);
    labels.classList.toggle('marked', hasTurn);
    labels.classList.toggle('own', isOwn);
    labels.hidden = phone !== null && unit < MIN_LABELLED_PX && !isOwn && !hasTurn;
    if (hasTurn) labels.style.setProperty('--clear', `${markReach(side, phone ? PHONE_MIN_HEAD_PX : undefined)}px`);

    const look = JSON.stringify([token.kind, token.size, token.label, token.conditions.length > 0, unit, held, isOwn, picture, isTwice()]);
    if (look !== element.look) {
      element.look = look;
      body.replaceChildren(...drawBody(token, unit, held, isOwn, picture, isTwice()));
    }
    const hasRoom = unit >= MIN_WORDS_PX;
    // Between small tokens there is room for one line. The page has the name at its top.
    const label = isOwn && unit < MIN_LABELLED_PX ? '' : token.label;
    const words = JSON.stringify([label, token.bloodied, token.conditions, isFront, hasRoom, isOwn, isTwice()]);
    if (words !== element.words) {
      element.words = words;
      fillLabels(labels, token, label, isFront, hasRoom, isOwn, isTwice() ? ['label', 'label turned'] : ['label']);
    }
    const name = phone ? phone.name(token) : accessibleName(token);
    if (body.getAttribute('aria-label') !== name) body.setAttribute('aria-label', name);
  }

  function draw(...args: Parameters<TokenLayer<T>['draw']>): void {
    const [tokens, unit, heldId, turnId] = args;
    latest = args;
    host.style.fontSize = phone
      ? `${Math.min(Math.max(PHONE_LABEL_PX, unit * 0.3), MAX_PHONE_LABEL_PX) / ROOT_PX}rem` // grows with the reader's text size
      : `${Math.min(Math.max(LABEL_PX, unit * 0.32), MAX_LABEL_PX)}px`;
    const ids = new Set(tokens.map(({ id }) => id));
    for (const [id, { body, labels }] of drawn) {
      if (ids.has(id)) continue;
      body.remove();
      labels.remove();
      drawn.delete(id);
    }
    for (const token of tokens) drawOne(token, unit, token.id === heldId, token.id === turnId);
  }

  function redraw(): void {
    if (latest) draw(...latest);
  }

  return {
    draw,
    at(p, slack) {
      const away = (token: PlayerToken): number => {
        const side = sizeInSquares(token.size);
        return Math.hypot(
          Math.max(token.col - p.x, 0, p.x - token.col - side), Math.max(token.row - p.y, 0, p.y - token.row - side));
      };
      // Later elements lie on top of earlier ones in the same layer.
      const order = [...drawn.keys()];
      const [first] = (latest?.[0] ?? []).map((token) => ({ token, away: away(token) }))
        .filter((found) => found.away <= slack)
        .sort((a, b) => a.away - b.away || layerOf(b.token) - layerOf(a.token)
          || order.indexOf(b.token.id) - order.indexOf(a.token.id));
      return first?.token ?? null;
    },
    bringToFront(id) {
      frontId = id;
      window.clearTimeout(frontTimer);
      frontTimer = window.setTimeout(() => {
        frontId = null;
        redraw();
      }, FRONT_MS);
      redraw();
    },
  };
}
