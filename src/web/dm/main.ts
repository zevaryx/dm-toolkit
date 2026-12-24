/** DM page: sign-in, the connection, and what each part of the screen is told. */
import type { DmView } from '../../shared/protocol.ts';
import { connect } from '../common/connection.ts';
import type { ConnStatus, Connection } from '../common/connection.ts';
import { announce, button, el, setText, setUpDialog } from './dom.ts';
import { createFit } from './fit.ts';
import type { Ask } from './fit.ts';
import { createJoin, readSession } from './join.ts';
import { createMap } from './map.ts';
import { createSetup } from './setup.ts';

/** A drop shorter than this is not shown, so waking a phone looks seamless. */
const QUIET_MS = 1000;
/** After this long of "Reconnecting…" the header says so and offers "Try now". */
const OFFLINE_MS = 5000;
const SAVED_MS = 5000;

type Link = 'live' | 'quiet' | 'reconnecting' | 'offline';

let connection: Connection | null = null;
let view: DmView | null = null;
let link: Link = 'quiet';
let linkTimer = 0;
let savedTimer = 0;
let wasFitting = false;
let everLost = false;
let signingOut = false;

const send: Ask = (cmd) => connection?.request(cmd) ?? Promise.resolve({ ok: false, error: 'lost' });

setUpDialog();
const map = createMap(send);
const setup = createSetup(send, () => {
  showTab('setup');
  el('test-heading').focus({ preventScroll: true });
  // On a short screen the countdown and Stop would otherwise be below the fold.
  el('test-heading').scrollIntoView({ block: 'start' });
});
const fit = createFit(send, () => {
  el('notice-saved').hidden = false;
  announce('Table fit saved.');
  window.clearTimeout(savedTimer);
  savedTimer = window.setTimeout(() => (el('notice-saved').hidden = true), SAVED_MS);
});
const join = createJoin(start);

function showTab(tab: 'map' | 'setup'): void {
  el('app').dataset['tab'] = tab;
  for (const name of ['map', 'setup']) {
    const b = button(`tab-${name}`);
    if (name === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

function render(): void {
  const live = link === 'live';
  const shown = link === 'reconnecting' || link === 'offline';
  const status = el('status');
  status.dataset['state'] = link === 'offline' ? 'off' : link === 'reconnecting' ? 'wait'
    : view ? 'ok' : 'wait';
  setText(el('status-text'), link === 'offline' ? 'Not connected'
    : link === 'reconnecting' || !view ? 'Reconnecting…' : 'Connected');
  button('try-now').hidden = link !== 'offline';
  el('notice-offline').hidden = !shown;
  // During a silent blip the controls stay as they were; a move then fails and says so.
  map.setLive(live || (link === 'quiet' && view !== null), shown);
  if (!view) return;

  const fitting = view.activity.kind === 'fit';
  el('play').hidden = fitting;
  el('tabs').hidden = fitting;
  const banner = view.tableCount === 0 ? 'Table display is not connected. Players cannot see moves.'
    : view.tableCount > 1 ? 'Two table displays are open. Close one.' : '';
  el('notice-table').hidden = banner === '';
  if (banner !== '' && el('notice-table').textContent !== banner) announce(banner);
  setText(el('notice-table'), banner);
  el('notice-screen').hidden = view.fitState !== 'screen-changed';
  el('notice-overflow').hidden = !view.mapOverflows;
  setup.update(view, live || link === 'quiet');
  fit.update(view, live || link === 'quiet');
  if (wasFitting && !fitting) button('fit-open').focus();
  wasFitting = fitting;
}

function onStatus(status: ConnStatus): void {
  if (status.state === 'signed-out') {
    signedOut(signingOut ? 'none' : 'expired');
    return;
  }
  // "connected" changes nothing yet: the picture is current only once a view arrives.
  if (status.state === 'connected') return;
  if (link === 'live' || status.state === 'connecting') {
    link = 'quiet';
    window.clearTimeout(linkTimer);
    linkTimer = window.setTimeout(() => {
      link = 'reconnecting';
      everLost = true;
      announce('Reconnecting…');
      render();
      linkTimer = window.setTimeout(() => {
        link = 'offline';
        announce('Not connected');
        render();
      }, OFFLINE_MS);
    }, QUIET_MS);
  }
  if (status.state === 'replaced') {
    window.clearTimeout(linkTimer);
    link = 'offline';
  }
  render();
}

function onView(next: DmView): void {
  view = next;
  window.clearTimeout(linkTimer);
  link = 'live';
  if (everLost) announce('Connected');
  everLost = false;
  map.update(next);
  render();
}

function start(): void {
  el('app').hidden = false;
  showTab('map');
  link = 'quiet';
  view = null;
  connection = connect({ role: 'dm', onView, onStatus });
}

function signedOut(state: 'none' | 'expired'): void {
  window.clearTimeout(linkTimer);
  const old = connection;
  connection = null;
  old?.close();
  view = null;
  wasFitting = false;
  el('app').hidden = true;
  join.show(state);
}

button('try-now').addEventListener('click', () => connection?.retryNow());
button('tab-map').addEventListener('click', () => showTab('map'));
button('tab-setup').addEventListener('click', () => showTab('setup'));
button('fit-open').addEventListener('click', () => void send({ name: 'fit.open' }));
button('sign-out').addEventListener('click', async () => {
  // The server closes this device's sockets as it signs out; that must not read as "expired".
  signingOut = true;
  setText(el('signout-error'), '');
  const failed = (): void => setText(el('signout-error'), 'Not sent. Try again.');
  try {
    const response = await fetch('/api/signout', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    if (response.ok) signedOut('none');
    else failed();
  } catch {
    failed();
  }
  signingOut = false;
});

const session = await readSession();
if (session === 'signed-in') start();
else join.show(session);
