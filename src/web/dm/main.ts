/** DM page: sign-in, the connection, and what each part of the screen is told. */
import type { DmView } from '../../shared/protocol.ts';
import { connect } from '../common/connection.ts';
import { createOutput } from '../common/output.ts';
import type { ConnStatus, Connection } from '../common/connection.ts';
import { createAreas } from './areas.ts';
import { createCampaignFile } from './campaign-file.ts';
import { createCampaignPanel } from './campaign-panel.ts';
import { createCharacter } from './character.ts';
import type { DmContext, Tab } from './context.ts';
import { announce, ask, button, el, setText, setUpDialog } from './dom.ts';
import { createFightPanel } from './fight-panel.ts';
import { createFit } from './fit.ts';
import type { Ask } from './fit.ts';
import { createHandoutBar } from './handout-bar.ts';
import { createHpSheet } from './hp-sheet.ts';
import { createJoin, readSession } from './join.ts';
import { createMoveTool } from './map.ts';
import { createMapsPanel } from './maps-panel.ts';
import { createMeasure } from './measure.ts';
import { createMessage } from './message.ts';
import { createNoteSheet } from './note-sheet.ts';
import { ignoreSecondPress, isWide, onWidth, STORAGE_FAILED, WIDE } from './panel-ui.ts';
import { createPasswordSection, passwordSettled } from './password.ts';
import type { SignedIn } from './password.ts';
import { createPhones } from './phones.ts';
import { createRules } from './rules.ts';
import { createScreens } from './screens.ts';
import { createSetup } from './setup.ts';
import { closeSheet } from './sheet.ts';
import { createSoundPanel } from './sound-panel.ts';
import { createStage } from './stage.ts';
import { createTableTool, showAtTable } from './table-tool.ts';
import { createTokensPanel } from './tokens-panel.ts';
import { createTools, UNLOCK_FIRST } from './tools.ts';
import type { Tools } from './tools.ts';
import { createTurnStrip } from './turn-strip.ts';
import { createWelcome } from './welcome.ts';

/** A drop shorter than this is not shown, so waking a phone looks seamless. */
const QUIET_MS = 1000;
/** After this long of "Reconnecting…" the header says so and offers "Try now". */
const OFFLINE_MS = 5000;
const SAVED_MS = 5000;
const NOTICE_MS = 10_000;
const IN_FLIGHT_MS = 1000;
/** Ended again this soon after connecting anew, this device is not signed in, whatever the session says. */
const AGAIN_MS = 2000;
const UNSAVED = 'Notes or handout changes that are not saved yet will be lost.';
const UNSAVED_FORM = 'The scene or player that is not saved yet will be lost.';
const TABS: readonly Tab[] = ['map', 'tokens', 'fight', 'sound', 'maps', 'setup'];

type Link = 'live' | 'quiet' | 'reconnecting' | 'offline';

let connection: Connection | null = null;
let view: DmView | null = null;
let link: Link = 'quiet';
let linkTimer = 0;
let savedTimer = 0;
let wasFitting = false;
let everLost = false;
let signingOut = false;
/** How often this page has connected anew, and when it last did so to get around an ended connection. */
let renewals = 0;
let retriedAt = -Infinity;
/** When a sign-out got no answer. The server may have done it all the same. */
let signOutLostAt: number | null = null;
/** The map this device wants open. The server forgets it when the connection is lost. */
let wantedMap: string | null = null;
let opening = false;
/** While a map is being opened, the newest view that still has another one open. */
let latest: DmView | null = null;
/** A map that this device is deleting, so its going needs no message. */
let deletingMap: string | null = null;
/** Starts of a scene, and their Undo, without an answer yet. The server chooses the open map then. */
let sceneChanges = 0;
let noticeTimer = 0;
const listeners: (() => void)[] = [];

const send: Ask = (cmd) => {
  if (cmd.name === 'token.delete' || cmd.name === 'token.takeOff') moveTool.removing(cmd.tokenId);
  if (cmd.name === 'map.delete') deletingMap = cmd.mapId;
  const answer: ReturnType<Ask> = connection?.request(cmd) ?? Promise.resolve({ ok: false, error: 'lost' });
  if (cmd.name !== 'scene.start' && cmd.name !== 'scene.undo') return answer;
  sceneChanges += 1;
  return answer.finally(() => (sceneChanges -= 1));
};
/** During a silent blip the controls stay as they were; a change then fails and says so. */
const isLive = (): boolean => link === 'live' || (link === 'quiet' && view !== null);

setUpDialog();
const stage = createStage();
const message = createMessage(el('message'));
const ctx: DmContext = {
  send,
  view: () => view,
  live: isLive,
  onChange: (run) => void listeners.push(run),
  openMap(mapId) {
    wantedMap = mapId;
    if (view && view.open.id !== mapId) void openWanted(view);
  },
  serverNow: () => connection?.serverNow() ?? Date.now(),
  middleSquare() {
    const { w, h } = stage.viewport();
    return stage.nearestSquare({ x: w / 2, y: h / 2 });
  },
  showTab,
  openHitPoints: (tokenIds, halfIds = []) => hpSheet.open(tokenIds, halfIds),
  openNote: (at) => noteSheet.open(at),
  openPhones: () => phones.open(),
  editToken: (tokenId) => tokensPanel.open(tokenId),
  openRules: (ref) => rules.open(ref),
  openStatBlock: (tokenId) => rules.openStatBlock(tokenId),
  openCharacter: (tokenId) => character.open(tokenId),
  addMonster: (ref) => tokensPanel.addMonster(ref),
  message: (text, actions) => message.show(text, actions),
  stage,
};
ctx.onChange(message.update);
const hpSheet = createHpSheet(ctx);
const noteSheet = createNoteSheet(ctx);
const phones = createPhones(ctx);
const rules = createRules(ctx);
const character = createCharacter(ctx);
button('rules-open').addEventListener('click', () => ctx.openRules(null));
const parts = { ctx, stage };
const isOn = (name: ReturnType<Tools['current']>) => (): boolean => tools?.current() === name;
let tools: Tools | null = null;
const moveTool = createMoveTool(parts, () => tools === null || tools.current() === 'move', (tokenId) => ctx.editToken(tokenId));
const measure = createMeasure(parts, isOn('measure'));
tools = createTools(parts, {
  move: moveTool, measure, areas: createAreas(parts, isOn('areas')), table: createTableTool(parts, isOn('table'), notify),
});
tools.render();
createHandoutBar(el('handout-bar'), ctx);
createTurnStrip(el('turn-strip'), ctx);
createScreens(ctx);
button('map-note').addEventListener('click', ignoreSecondPress);
button('map-note').addEventListener('click', () => {
  if (view) ctx.openNote({ kind: 'map', id: view.open.id });
});
function renderMapNote(now: DmView): void {
  const hasNote = (now.maps.find((m) => m.id === now.open.id)?.note ?? null) !== null;
  button('map-note').toggleAttribute('data-on', hasNote);
  button('map-note').setAttribute('aria-label', hasNote ? 'Map note, has a note' : 'Map note');
}
const tokensPanel = createTokensPanel(el('tokens'), ctx);
createFightPanel(el('fight'), ctx);
/** The page's one player. It stays outside the tabs, so that a video is never taken out of the page. */
const output = createOutput({
  videoHost: el('youtube'),
  send: (status) => void connection?.request({ name: 'sound.status', status }),
  onChange: () => render(),
  room: WIDE,
});
const soundPanel = createSoundPanel(el('sound'), ctx, output);
const mapsPanel = createMapsPanel(el('maps'), el('grid-steps'), ctx);
createCampaignPanel(el('campaign'), el('backups'), ctx);
const campaignFile = createCampaignFile(el('campaign-file'), ctx, passwordRefused);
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
const join = createJoin(enter);
const access = { done: passwordSaved, refused: passwordRefused };
const password = createPasswordSection(access);
const welcome = createWelcome(access);

/** What the app says of signing in, for Setup and the welcome. */
function learn(session: SignedIn): void {
  password.update(session);
  welcome.update(session);
  campaignFile.learn(session.hasPassword);
}
async function relearn(): Promise<void> {
  const session = await readSession();
  if (session?.signedIn && connection) learn(session);
}
function renew(): void {
  renewals += 1;
  connection?.reconnect();
}
/** The new cookie is read only by a new connection, and every other one has ended. */
function passwordSaved(): void {
  renew();
  void relearn();
}
function passwordRefused(error: 'stale' | 'signed-out' | 'other-way'): void {
  // The server ends a connection that may no longer be there, and the page then asks to sign in.
  if (error === 'signed-out') renew();
  else void relearn();
}
function enter(session: SignedIn): void {
  start();
  learn(session);
  if (session.welcome) welcome.open();
}

/** On a laptop the map is always there, and the panel keeps its last tab. */
let shownTab: Tab = 'map';
let panelTab: Exclude<Tab, 'map'> = 'tokens';
function showTab(tab: Tab): void {
  closeSheet();
  placeTab(tab);
}
function placeTab(tab: Tab): void {
  const hadSound = !el('sound').hidden && el('app').dataset['tab'] !== 'map';
  shownTab = tab;
  if (tab !== 'map') panelTab = tab;
  el('app').dataset['tab'] = tab;
  for (const name of TABS) {
    const b = button(`tab-${name}`);
    if (name === (isWide() ? panelTab : shownTab)) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
    if (name !== 'map') el(name).hidden = name !== panelTab;
  }
  const hasSound = tab === 'sound';
  if (hasSound && !hadSound) soundPanel.shown();
  if (!hasSound && hadSound) soundPanel.left();
}
onWidth(() => placeTab(shownTab));

/** A message on every tab that goes by itself. */
function notify(text: string): void {
  window.clearTimeout(noticeTimer);
  el('notice-map').hidden = text === '';
  setText(el('notice-map'), text);
  if (text === '') return;
  announce(text);
  noticeTimer = window.setTimeout(() => (el('notice-map').hidden = true), NOTICE_MS);
}

/** Says so while the map on this screen is not the one at the table. */
function renderOther(now: DmView): void {
  const { maps, open, tableView } = now;
  const here = maps.find((m) => m.id === open.id);
  const there = maps.find((m) => m.id === tableView.mapId);
  const differs = here !== undefined && there !== undefined && here !== there && now.activity.kind !== 'fit';
  el('notice-other').hidden = !differs;
  if (!differs) return;
  setText(el('other-text'), `You are looking at "${here.name}". The table shows "${there.name}".`);
  const why = tableView.locked ? UNLOCK_FIRST : here.size === null ? 'Grid not set' : '';
  setText(el('other-why'), why);
  button('show-at-table').disabled = !isLive() || why !== '';
}
button('show-at-table').addEventListener('click', async () => {
  const answer = view && await showAtTable(ctx, view.open.id);
  if (!answer) return;
  notify(answer.text);
  if (!answer.ok) return;
  // The pressed button is gone with its banner. On a phone the map may be behind another tab.
  if (isWide() || shownTab === 'map') el('map-focus').focus({ preventScroll: true });
  else button(`tab-${shownTab}`).focus();
});

/** The browser allows sound only after a tap, also after a reload of the device that plays it. */
function renderSoundOff(now: DmView): void {
  const { out, outputs } = now.sound;
  const isOff = out !== null && !output.ready();
  const hadFocus = el('notice-sound').contains(document.activeElement);
  el('notice-sound').hidden = !isOff;
  if (!isOff && hadFocus) button(`tab-${isWide() ? panelTab : shownTab}`).focus();
  if (!isOff) return;
  const what = outputs.sounds.where === 'here' ? 'Sound' : 'YouTube';
  setText(el('sound-off-text'), `${what} is off on this device until you tap.`);
}
button('sound-on').addEventListener('click', async () => {
  const allowed = await output.unlock();
  if (view) renderSoundOff(view);
  if (!allowed) return;
  announce('Sound is on.');
  button(`tab-${isWide() ? panelTab : shownTab}`).focus();
});
/** Any press on a laptop allows sound there, so that the phone can start a video on it. */
const NO_PRESS = new Set(['Escape', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);
function allowSound(e: Event): void {
  if (!isWide() || output.ready() || (e instanceof KeyboardEvent && NO_PRESS.has(e.key))) return;
  void output.unlock();
}
for (const type of ['click', 'keydown']) document.addEventListener(type, allowSound, { capture: true });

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
  stage.setDimmed(shown);
  if (!view) return;

  const fitting = view.activity.kind === 'fit';
  el('play').hidden = fitting;
  const banner = view.tableCount === 0 ? 'Table display is not connected. Players cannot see moves.'
    : view.tableCount > 1 ? 'Two table displays are open. Close one.' : '';
  el('notice-table').hidden = banner === '';
  // The welcome says it in its own words.
  if (banner !== '' && el('notice-table').textContent !== banner && !welcome.isOpen()) announce(banner);
  setText(el('notice-table'), banner);
  el('notice-screen').hidden = view.fitState !== 'screen-changed';
  el('table-locked').hidden = !view.tableView.locked;
  el('notice-storage').hidden = !view.storageFailed;
  setText(el('notice-storage'), view.storageFailed ? STORAGE_FAILED : '');
  renderOther(view);
  renderMapNote(view);
  renderSoundOff(view);
  setup.update(view, live || link === 'quiet');
  welcome.view(view);
  password.view(view);
  fit.update(view, live || link === 'quiet');
  if (wasFitting && !fitting) button('fit-open').focus();
  wasFitting = fitting;
  for (const run of listeners) run();
}

function onStatus(status: ConnStatus): void {
  if (status.state === 'signed-out') {
    if (!signingOut) {
      void checkSignedOut();
      return;
    }
    leave(false);
    // The answer to the sign-out was lost, and this is the first sign that it was done.
    if (signOutLostAt !== null) window.location.reload();
    else void readSession().then((session) => join.show(session));
    return;
  }
  if (status.state === 'connected') {
    noteSheet.connected();
    stillSignedIn();
  }
  // "connected" changes nothing yet: the picture is current only once a view arrives.
  if (status.state === 'connected') return;
  if (status.state === 'lost') output.lost(Date.now() - status.since);
  measure.lost();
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
    // The same device is connected from another tab, which plays instead.
    output.update(null, 0);
    output.lost(0);
  }
  render();
}

/** The server still talks to this device, so a sign-out without an answer did not happen. */
function stillSignedIn(): void {
  // What the server sent before it closed the connection may still be on its way for a moment.
  if (signOutLostAt === null || performance.now() - signOutLostAt < IN_FLIGHT_MS) return;
  signOutLostAt = null;
  signingOut = false;
}

function onView(next: DmView, lateMs = 0): void {
  stillSignedIn();
  output.lost(null);
  output.update(next.sound.out, lateMs);
  if (sceneChanges > 0 && !opening) wantedMap = null;
  // Another campaign without that map: nobody deleted it, and the table's map is open.
  if (view && next.campaignKey !== view.campaignKey && !next.maps.some((m) => m.id === wantedMap)) wantedMap = null;
  if (wantedMap !== null && next.open.id !== wantedMap) {
    if (opening) {
      latest = next;
      return;
    }
    if (next.maps.some((m) => m.id === wantedMap)) {
      // After a reconnect the server has the table's map open. Nothing of it is shown meanwhile.
      void openWanted(next);
      return;
    }
    // The grid steps end by themselves then, and the Maps tab says why.
    if (deletingMap !== wantedMap && !el('app').hasAttribute('data-grid')) notify('This map was deleted.');
  }
  adopt(next);
}

async function openWanted(meanwhile: DmView): Promise<void> {
  latest = meanwhile;
  if (opening || wantedMap === null) return;
  opening = true;
  const wanted = wantedMap;
  const { campaignKey } = meanwhile;
  const result = await send({ name: 'map.open', mapId: wanted });
  opening = false;
  if (result.ok) {
    if (wantedMap !== wanted && latest) void openWanted(latest);
    return;
  }
  // When the connection is lost, the next one tries again.
  if (result.error === 'lost') return;
  if (view && view.campaignKey !== campaignKey) return; // it was for the campaign from before
  notify(result.error === 'unknown-map' ? 'This map was deleted.' : 'The map did not open. Try again.');
  if (latest) adopt(latest);
}

function adopt(next: DmView): void {
  const isOther = view?.open.id !== next.open.id;
  view = next;
  wantedMap = next.open.id;
  window.clearTimeout(linkTimer);
  link = 'live';
  if (everLost) announce('Connected');
  everLost = false;
  stage.update(next);
  if (isOther) tools?.reset();
  render();
}

function start(): void {
  el('app').hidden = false;
  showTab('map');
  link = 'quiet';
  view = null;
  connection = connect({ role: 'dm', onView, onStatus, onBeat: stillSignedIn });
}

/** The server ended this connection. After a change of password this device may still be signed in. */
async function checkSignedOut(): Promise<void> {
  const mine = connection;
  const before = renewals;
  await passwordSettled();
  // A change of password on this page connects anew by itself.
  if (renewals !== before) return;
  const session = await readSession();
  if (!mine || connection !== mine || renewals !== before) return;
  if (session?.signedIn && performance.now() - retriedAt > AGAIN_MS) {
    retriedAt = performance.now();
    learn(session);
    renew();
    return;
  }
  leave(true);
  join.show(session, true);
}

/** Takes the page away. `expired`: the DM did not ask for it, so what is not saved is kept. */
function leave(expired: boolean): void {
  window.clearTimeout(linkTimer);
  if (!expired) {
    noteSheet.forget();
    mapsPanel.forget();
  } else {
    noteSheet.signedOut();
  }
  closeSheet();
  const old = connection;
  connection = null;
  old?.close();
  output.update(null, 0);
  output.lost(0);
  soundPanel.left();
  view = null;
  wantedMap = null;
  wasFitting = false;
  notify('');
  message.hide();
  welcome.close();
  password.reset();
  campaignFile.reset();
  el('app').hidden = true;
}

button('try-now').addEventListener('click', () => connection?.retryNow());
for (const name of TABS) button(`tab-${name}`).addEventListener('click', () => showTab(name));
button('fit-open').addEventListener('click', () => void send({ name: 'fit.open' }));
button('sign-out').addEventListener('click', async () => {
  const lossOf = [
    noteSheet.unsaved() || mapsPanel.unsaved() ? UNSAVED : '',
    mapsPanel.unsavedScene() || tokensPanel.unsaved() ? UNSAVED_FORM : '',
  ].filter(Boolean).join(' ');
  if (lossOf !== '' && !(await ask(`Sign out this device? ${lossOf}`, 'Stay signed in', 'Sign out'))) return;
  // The server closes this device's sockets as it signs out; that must not read as "expired".
  signingOut = true;
  signOutLostAt = null;
  setText(el('signout-error'), '');
  /** The answer may be lost although the server has signed this device out and closed its connection. */
  const lost = (): void => {
    if (!connection) window.location.reload();
    else {
      // The connection may still be about to close: until it does, or proves live, it is a sign-out.
      signOutLostAt = performance.now();
      setText(el('signout-error'), 'Not sent. Try again.');
    }
  };
  try {
    const response = await fetch('/api/signout', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    if (response.ok) {
      leave(false);
      // Nothing of the campaign stays in the page's memory for whoever has the device next.
      window.location.reload();
    } else {
      signingOut = false;
      setText(el('signout-error'), 'Not sent. Try again.');
    }
  } catch {
    lost();
  }
});

await join.begin();
