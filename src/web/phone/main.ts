/** The player page: joining with the key, the connection, and which of the two screens is shown. */
import type { PlayerView } from '../../shared/protocol.ts';
import { loadArt } from '../common/art.ts';
import { connect } from '../common/connection.ts';
import type { Connection, ConnStatus } from '../common/connection.ts';
import { createBefore } from './before.ts';
import type { Plain } from './before.ts';
import { createGame } from './game.ts';
import { forgetKey, keyInAddress, sendKey } from './join.ts';
import { announce, LOST_WORDS, setUpDialog } from './page.ts';
import type { Answer, Link } from './page.ts';

/** "Connecting…" becomes a reason and a button. */
const UNREACHABLE_AFTER_MS = 5000;
/** A loss that is over sooner shows nothing. */
const LOST_AFTER_MS = 1000;
const OFFLINE_AFTER_MS = 5000;
/** An approved phone gets its map sooner than this, so it never reads about characters. */
const LOADING_AFTER_MS = 300;
const KEY_RETRY_MS = 2000;

let connection: Connection | null = null;
let status: ConnStatus['state'] = 'connecting';
let view: PlayerView | null = null;
const key = keyInAddress();
/** A key was accepted, and there was no view since. */
let isAccepted = false;
/** There was a view since the page was loaded. */
let wasIn = false;
let link: Link = 'live';
let openingTimer = 0;
let loadingTimer = 0;
let lostTimer = 0;
let keyTimer = 0;
let isJoining = false;

const lost: Answer = { ok: false, error: 'lost' };
const request = (cmd: Parameters<Connection['request']>[0]): Promise<Answer> => connection?.request(cmd) ?? Promise.resolve(lost);
const retry = (): void => connection?.retryNow();

const art = loadArt(() => {
  before.redraw();
  game.redraw();
});
setUpDialog();
const game = createGame({ art, request, retry });
const before = createBefore({ art, request, retry, serverNow: () => connection?.serverNow() ?? 0, act });

function stopTimers(): void {
  for (const timer of [openingTimer, loadingTimer, lostTimer, keyTimer]) window.clearTimeout(timer);
  openingTimer = loadingTimer = lostTimer = keyTimer = 0;
}

/** Leaves the map and the list for one of the plain screens. */
function showPlain(screen: Plain): void {
  stopTimers();
  setLink('live');
  view = null;
  game.hide();
  before.show(screen);
}

function showOpening(): void {
  showPlain('connecting');
  openingTimer = window.setTimeout(() => before.show('unreachable'), UNREACHABLE_AFTER_MS);
}

// ---- A connection that is lost while there is something to see

function setLink(next: Link): void {
  if (next === link) return;
  const wasLost = link !== 'live';
  link = next;
  game.setLink(link);
  before.setLink(link);
  if (link !== 'live') announce(LOST_WORDS[link], 'link');
  else if (wasLost && status === 'connected') announce('Connected.', 'link');
}
function countLoss(): void {
  window.clearTimeout(lostTimer);
  lostTimer = window.setTimeout(() => {
    setLink('lost');
    lostTimer = window.setTimeout(() => setLink('offline'), OFFLINE_AFTER_MS);
  }, LOST_AFTER_MS);
}
document.addEventListener('visibilitychange', () => {
  // The seconds in which the phone was asleep do not count.
  if (document.visibilityState !== 'visible' || !view || status !== 'lost') return;
  setLink('live');
  countLoss();
});

// ---- Joining

async function join(): Promise<void> {
  if (key === null) return open();
  if (isJoining) return;
  isJoining = true;
  const answer = await sendKey(key);
  isJoining = false;
  switch (answer.state) {
    case 'accepted':
      isAccepted = true;
      forgetKey();
      return open();
    case 'wrong-key': return showPlain('wrong');
    case 'locked': return showPlain('locked');
    case 'full':
      showPlain('full');
      break;
    case 'unreachable':
      // From "full" the reason has changed.
      if (openingTimer === 0) showOpening();
  }
  keyTimer = window.setTimeout(() => void join(), KEY_RETRY_MS);
}

function open(): void {
  if (connection) return connection.retryNow();
  connection = connect({ role: 'player', onView, onStatus });
}

function act(screen: Plain): void {
  switch (screen) {
    case 'unreachable':
    case 'locked':
    case 'cookies':
      showOpening();
      // Before a key is accepted there is no connection to try.
      if (connection && screen === 'unreachable') connection.retryNow();
      else void join();
      return;
    case 'replaced':
      showOpening();
      return retry();
    default:
  }
}

// ---- The connection

function onView(next: PlayerView): void {
  const wasGuest = view?.stage === 'guest';
  stopTimers();
  setLink('live');
  view = next;
  wasIn = true;
  isAccepted = false;
  art.keepOnly((next.stage === 'playing' ? [next.me, ...next.tokens] : next.characters).map((shown) => shown.art));
  if (next.stage === 'playing') {
    before.hide();
    game.show(next, wasGuest);
  } else {
    game.hide();
    before.guest(next);
  }
}

function onStatus(next: ConnStatus): void {
  const was = status;
  status = next.state;
  switch (next.state) {
    case 'connecting': return;
    case 'connected':
      if (!view) loadingTimer = window.setTimeout(() => showPlain('loading'), LOADING_AFTER_MS);
      return;
    case 'lost':
      if (view) countLoss();
      else if (was !== 'connecting') showOpening();
      return;
    case 'full': return showPlain('full');
    case 'replaced': return showPlain('replaced');
    case 'signed-out': return showPlain(isAccepted ? 'cookies' : wasIn ? 'changed' : 'scan');
  }
}

// The same tab was given the address from another code.
window.addEventListener('hashchange', () => {
  if (keyInAddress() !== null) window.location.reload();
});

showOpening();
void join();
