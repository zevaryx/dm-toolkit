/** The map screen of an approved phone: whose turn it is, the own character, and its moves. */
import type { Command, GameView, MoveInput, PlayerToken, Point, Square } from '../../shared/protocol.ts';
import { sizeInSquares } from '../../shared/squares.ts';
import type { Art } from '../common/art.ts';
import { byId, el, setText } from '../common/dom.ts';
import type { Gesture } from '../common/gestures.ts';
import { buildPad } from '../common/pad.ts';
import { turnWords } from '../common/turn.ts';
import { createMapView } from './map-view.ts';
import {
  chosenWords, distanceWords, followView, isSameSquare, LOCKED, OFF, onMap, ownToken, placeFor, refusalWords, wasMovedWords,
} from './move.ts';
import type { Moving } from './move.ts';
import { announce, ask, button, closeQuestion, LOST_WORDS, say } from './page.ts';
import type { Answer, Link } from './page.ts';

const PAN_PX = 80;
const WELCOME_MS = 3000;
const NO_ANSWER_MS = 5000;

export interface Game {
  /** `isApproved`: this phone was waiting until now. */
  show(view: GameView, isApproved: boolean): void;
  /** Keeps nothing of the map. */
  hide(): void;
  setLink(link: Link): void;
  /** Another token picture has loaded. */
  redraw(): void;
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
const nameOf = (token: PlayerToken): string => token.label || capital(token.kind);
const conditionsOf = (token: PlayerToken): string[] =>
  [...token.conditions.map(capital), ...(token.bloodied ? ['Bloodied'] : [])];

function infoWords(token: PlayerToken): string {
  const conditions = conditionsOf(token);
  return conditions.length > 0 ? `${nameOf(token)}: ${conditions.join(', ')}.` : `${nameOf(token)}.`;
}

export function createGame(o: { art: Art; request(cmd: Command): Promise<Answer>; retry(): void }): Game {
  const moveButton = button('move');
  const moveHere = button('move-here');
  const cancelButton = button('cancel');
  const change = button('change');
  const focusPlace = el('map-focus');
  const zoomButtons = [button('zoom-in'), button('zoom-out'), button('zoom-whole')];

  let view: GameView | null = null;
  let link: Link = 'live';
  let moving: Moving = OFF;
  let input: MoveInput = 'tap';
  /** Where an accepted move has put the token, until a view says so. */
  let landed: Square | null = null;
  /** A move with no answer, which may have been made. */
  let unsure: Square | null = null;
  /** Where the own token was in the last view that showed it, which may be long before a cover or a hide. */
  let lastSeen: { key: string; at: Square } | null = null;
  let message = '';
  let messageTimer = 0;
  /** The token that was pressed. */
  let infoId: string | null = null;
  let isReleasing = false;
  let saidTurn = '';
  let saidState = '';

  const map = createMapView({
    art: o.art,
    tokens: {
      own: () => view?.me.tokenId ?? null,
      name: (token) => [
        nameOf(token), ...(token.id === view?.me.tokenId ? ['you'] : token.label ? [token.kind] : []), ...conditionsOf(token),
        `column ${token.col + 1}`, `row ${token.row + 1}`,
      ].join(', '),
      press(id) {
        const token = view?.tokens.find((t) => t.id === id);
        if (token) pressToken(token);
      },
    },
    press: pressMap,
    onState: () => render(),
  });
  const pad = buildPad(el('pad'), (dx, dy) => arrow(dx, dy, 'pad'), { repeat: true });

  const own = (): PlayerToken | null => view && ownToken(view);
  const canMove = (): boolean =>
    link === 'live' && view !== null && view.playersMayMove && own() !== null && map.state() === 'ready';

  function setMessage(text: string): void {
    window.clearTimeout(messageTimer);
    message = text;
  }

  // ---- What the page says

  function coverWords(): string {
    if (view?.cover === 'handout') return 'The DM is showing something. Look at the table.';
    return view?.cover === 'setup' ? 'The DM is setting up the table.' : '';
  }
  /** Why the character cannot be moved, if the DM is the reason. */
  function stateWords(): string {
    if (!view || view.cover) return '';
    if (!own()) return `${view.me.name} is not on the map right now. Ask the DM if that is wrong.`;
    return view.playersMayMove ? '' : LOCKED;
  }
  function mapWords(): string {
    if (!view?.map) return coverWords();
    if (view.map.tiles.every((tile) => tile === null)) return 'Nothing on this map is revealed yet.';
    const state = map.state();
    return state === 'loading' ? 'Loading map…' : state === 'failed' ? 'The map did not load. Trying again.' : '';
  }
  function barWords(): string {
    if (moving.state === 'sending') return 'Moving…';
    const why = stateWords();
    if (why) return why;
    if (message) return message;
    if (moving.state === 'choosing') return moving.to ? distanceWords(moving.from, moving.to) : 'Tap a square.';
    const info = view?.tokens.find(({ id }) => id === infoId);
    if (info) return infoWords(info);
    return canMove() ? 'Tap Move, then a square.' : '';
  }

  function renderTurn(): void {
    const isMine = view?.turn?.mine === true;
    const words = isMine ? 'Your turn' : view?.turn ? turnWords(view.turn, view.tokens) : '';
    el('turn').hidden = words === '';
    el('turn').classList.toggle('mine', isMine);
    byId('turn-arrow', SVGSVGElement).toggleAttribute('hidden', !isMine);
    setText(el('turn-words'), words);
    if (words !== saidTurn && words) announce(`${words}.`, 'turn');
    saidTurn = words;
  }

  function render(): void {
    if (!view) return;
    const { me } = view;
    setText(el('my-name'), me.name);
    const art = o.art.url(me.art);
    const image = byId('my-art', HTMLImageElement);
    image.hidden = art === null;
    if (art !== null && image.getAttribute('src') !== art) image.src = art;
    change.disabled = link !== 'live' || isReleasing;
    renderTurn();

    const over = el('map-message');
    say(over, mapWords());
    el('viewport').toggleAttribute('data-covered', view.map === null);
    const hasMap = view.map !== null;
    for (const b of zoomButtons) b.disabled = !hasMap;
    button('find-me').disabled = !own();
    focusPlace.hidden = !hasMap;

    const isMoving = moving.state !== 'off';
    const hadFocus = el('bar-buttons').contains(document.activeElement);
    moveButton.hidden = isMoving;
    moveButton.disabled = !canMove();
    moveHere.hidden = cancelButton.hidden = !isMoving;
    moveHere.disabled = moving.state !== 'choosing' || moving.to === null || !canMove();
    cancelButton.disabled = moving.state === 'sending';
    // A press in the bar can take away or turn off the button that was pressed.
    if (hadFocus && moving.state !== 'sending') keepFocus();
    setText(el('pad-label'), isMoving ? `Move ${me.name}` : 'Pan map');
    for (const b of pad) b.disabled = !hasMap || moving.state === 'sending';

    const words = barWords();
    setText(el('bar-text'), words);
    el('bar-text').classList.toggle('distance', moving.state === 'choosing' && moving.to !== null && !message && !stateWords());
    const info = view.tokens.find(({ id }) => id === infoId);
    const more = message && message !== words ? message : info ? infoWords(info) : '';
    say(el('bar-more'), more === words ? '' : more);

    const state = [coverWords() || stateWords(), hasMap ? mapWords() : ''].filter(Boolean).join(' ');
    if (state !== saidState && state) announce(state, 'state');
    saidState = state;
  }

  function drawMap(follow = false): void {
    const place = moving.state === 'sending' ? moving.to : landed;
    const id = view?.me.tokenId;
    map.update(view, (view?.tokens ?? []).map((t) => (place && t.id === id ? { ...t, ...place } : t)), follow);
    drawOutline();
  }
  function drawOutline(): void {
    const token = own();
    map.setOutline(token && moving.state === 'choosing' ? moving.to ?? moving.from : null, token?.size ?? 'medium');
  }

  // ---- Choosing a square

  /** Not away from a part of the page that the player has gone to meanwhile. */
  function keepFocus(): void {
    const now = document.activeElement;
    const isLost = now === null || now === document.body || now === focusPlace || el('bar-buttons').contains(now);
    if (!isLost) return;
    const [next] = [moveHere, moveButton].filter((b) => !b.hidden && !b.disabled);
    (next ?? focusPlace).focus({ preventScroll: true });
  }

  function startMoving(): void {
    const token = own();
    if (!token || !view?.map || !canMove()) return;
    moving = { state: 'choosing', key: view.map.key, from: { col: token.col, row: token.row }, to: null };
    landed = unsure = infoId = null;
    setMessage('');
    drawOutline();
    render();
    focusPlace.focus({ preventScroll: true });
    announce('Tap a square.', 'square');
  }

  function stopMoving(): void {
    moving = OFF;
    unsure = null;
    setMessage('');
    drawOutline();
    render();
    keepFocus();
  }

  /** `isDone`: false while a finger still drags the outline. */
  function choose(at: Square, by: MoveInput, isDone = true): void {
    const token = own();
    if (moving.state !== 'choosing' || !token || !view?.map) return;
    const to = onMap(at, token.size, view.map);
    moving = { ...moving, to: placeFor(at, moving.from, token.size, view.map) };
    input = by;
    unsure = infoId = null;
    setMessage('');
    drawOutline();
    render();
    if (isDone) announce(chosenWords(moving.from, to), 'square');
  }

  async function sendMove(): Promise<void> {
    if (moving.state !== 'choosing' || !moving.to || !canMove()) return;
    const { key, from, to } = moving;
    const sent: Moving = { state: 'sending', key, from, to };
    moving = sent;
    setMessage('');
    drawMap(); // at the new square at once
    render();
    let noAnswer = 0;
    const answer = await Promise.race([
      o.request({ name: 'player.move', key, from, to, input }),
      new Promise<Answer>((resolve) => {
        noAnswer = window.setTimeout(() => resolve({ ok: false, error: 'lost' }), NO_ANSWER_MS);
      }),
    ]);
    window.clearTimeout(noAnswer);
    // The map or the token has gone meanwhile.
    if (moving !== sent || !view) return;
    const now = own();
    if (answer.ok || (answer.error === 'lost' && now && isSameSquare(now, to))) finished(to);
    else refused(answer.error, sent);
  }

  function finished(to: Square): void {
    moving = OFF;
    landed = to;
    drawMap();
    render();
    keepFocus();
    announce(`${view?.me.name ?? ''} moved. Column ${to.col + 1}, row ${to.row + 1}.`, 'move');
  }

  function refused(error: Exclude<Answer, { ok: true }>['error'], sent: Extract<Moving, { key: string }>): void {
    if (!view) return;
    const back = followView({ ...sent, state: 'choosing' }, view);
    moving = error === 'stale' ? OFF : back.next;
    // What is not on screen any more cannot be tried again.
    if (moving.state === 'choosing' && link !== 'live') moving = OFF;
    unsure = error === 'lost' ? sent.to : null;
    setMessage(back.wasMoved ? wasMovedWords(view.me.name) : refusalWords(error, view.me.name));
    drawMap();
    render();
    keepFocus();
    announce(message, 'move');
  }

  // ---- Presses

  function pressToken(token: PlayerToken): void {
    if (token.id === view?.me.tokenId) {
      if (moving.state === 'choosing') return stopMoving();
      if (moving.state === 'off' && canMove()) return startMoving();
    }
    infoId = token.id;
    if (moving.state === 'off') setMessage('');
    render();
    announce(infoWords(token), 'info');
  }

  function tapMap(at: Point): void {
    if (moving.state === 'sending') return;
    if (moving.state === 'off') {
      const token = map.tokenAt(at);
      if (token) return pressToken(token);
      infoId = null;
      return render();
    }
    const token = own();
    const square = map.squareAt(at);
    if (!token || !square) return;
    const side = sizeInSquares(token.size);
    const isOwn = square.col >= token.col && square.row >= token.row && square.col < token.col + side && square.row < token.row + side;
    if (isOwn) stopMoving();
    else choose(square, 'tap');
  }

  function pressMap(at: Point): Gesture {
    if (moving.state !== 'choosing' || !map.isOnOutline(at)) return { tap: tapMap };
    const before = moving.to;
    const start = moving.to ?? moving.from;
    const grabbed = map.toSquares(at);
    const under = (p: Point): Square => {
      const now = map.toSquares(p);
      return { col: start.col + Math.round(now.x - grabbed.x), row: start.row + Math.round(now.y - grabbed.y) };
    };
    return {
      tap: tapMap,
      drag: {
        move: (p) => choose(under(p), 'drag', false),
        drop: (p) => choose(under(p), 'drag'),
        cancel() {
          const token = own();
          if (moving.state === 'choosing') {
            // It may have grown during the drag.
            const to = before && token && view?.map ? placeFor(before, moving.from, token.size, view.map) : before;
            moving = { ...moving, to };
          }
          drawOutline();
          render();
        },
      },
    };
  }

  function arrow(dx: number, dy: number, by: MoveInput): void {
    if (moving.state === 'sending') return;
    if (moving.state === 'off') return map.pan(-dx * PAN_PX, -dy * PAN_PX);
    const { col, row } = moving.to ?? moving.from;
    choose({ col: col + dx, row: row + dy }, by);
    const token = own();
    if (token && moving.state === 'choosing') map.bringIntoView(moving.to ?? moving.from, token.size);
  }

  moveButton.addEventListener('click', startMoving);
  moveHere.addEventListener('click', () => void sendMove());
  cancelButton.addEventListener('click', stopMoving);
  button('zoom-in').addEventListener('click', () => map.zoom('in'));
  button('zoom-out').addEventListener('click', () => map.zoom('out'));
  button('zoom-whole').addEventListener('click', () => map.zoom('whole'));
  button('find-me').addEventListener('click', () => map.centreOnOwn());
  button('lost-retry').addEventListener('click', o.retry);

  focusPlace.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const zoom = ({ '+': 'in', '=': 'in', '-': 'out', '0': 'whole' } as const)[e.key];
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (zoom) map.zoom(zoom);
    else if (delta) arrow(delta[0] ?? 0, delta[1] ?? 0, 'keys');
    else if (e.key === 'Enter' && !e.repeat) void sendMove();
    else return;
    e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !view || document.querySelector('dialog[open]')) return;
    if (!map.cancelDrag() && moving.state === 'choosing') stopMoving();
  });

  async function release(): Promise<void> {
    if (!view) return;
    const question = `Stop playing ${view.me.name} on this phone? The DM must approve your next one.`;
    if (!await ask(question, 'Stay', 'Stop playing') || !view) return;
    isReleasing = true;
    render();
    const answer = await o.request({ name: 'player.release' });
    isReleasing = false;
    if (!answer.ok) {
      setMessage('Not sent. Try again.');
      announce(message, 'message');
    }
    render();
  }
  change.addEventListener('click', () => void release());

  return {
    show(next, isApproved) {
      const before = view;
      view = next;
      el('game').hidden = false;
      if (before?.map?.key !== next.map?.key) {
        setMessage('');
        infoId = null;
      }
      if (next.playersMayMove && message === LOCKED) setMessage('');
      const token = own();
      const sentTo = moving.state === 'sending' ? moving.to : unsure ?? landed;
      const isMine = token !== null && sentTo !== null && isSameSquare(token, sentTo);
      landed = null;
      if (unsure && isMine) {
        // The move was made after all; only its answer was lost.
        moving = OFF;
        unsure = null;
        setMessage('');
      }
      const isChoosing = moving.state !== 'off';
      const { next: now, wasMoved } = followView(moving, next);
      moving = now;
      if (isChoosing && moving.state === 'off') map.dropPress();
      // What was said about its last move means nothing without the token.
      if (!token) setMessage('');
      if (wasMoved) {
        setMessage(wasMovedWords(next.me.name));
        announce(message, 'move');
      }
      const key = next.map?.key;
      const isMoved = lastSeen !== null && lastSeen.key === key && token !== null && !isSameSquare(lastSeen.at, token) && !isMine;
      if (token && key !== undefined) lastSeen = { key, at: { col: token.col, row: token.row } };
      drawMap(isMoved);
      if (isApproved) {
        setMessage(`You are playing ${next.me.name}.`);
        announce(message, 'move');
        messageTimer = window.setTimeout(() => {
          message = '';
          render();
        }, WELCOME_MS);
      }
      render();
      if (!before) el('my-name').focus({ preventScroll: true });
    },
    hide() {
      if (!view) return;
      view = null;
      moving = OFF;
      landed = unsure = infoId = lastSeen = null;
      setMessage('');
      saidTurn = saidState = '';
      map.setOutline(null, 'medium');
      map.update(null, [], false);
      closeQuestion();
      el('game').hidden = true;
    },
    setLink(next) {
      if (next === link) return;
      link = next;
      el('lost').hidden = link === 'live';
      setText(el('lost-words'), LOST_WORDS[link]);
      button('lost-retry').hidden = link !== 'offline';
      if (!view) return;
      if (link !== 'live' && moving.state === 'choosing') {
        moving = OFF;
        map.dropPress();
        drawOutline();
      }
      render();
    },
    redraw() {
      map.redrawTokens();
      render();
    },
  };
}
