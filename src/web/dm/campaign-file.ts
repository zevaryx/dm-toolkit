/** Campaign file, in Setup: taking the campaign to another computer, and bringing one in. */
import { CONFIRM_MS } from '../../shared/access.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { CampaignFileInfo, DmView, ErrorCode, ImportInfo } from '../../shared/protocol.ts';
import { backupTime, CONNECTION_LOST } from './campaign-panel.ts';
import type { DmContext } from './context.ts';
import { announce, ask, button, byId, el, setText } from './dom.ts';
import {
  BUSY, createNote, errorLine, errorText, h, isOnScreen, isWide, LOCKED, oneAtATime, pressButton, uid,
} from './panel-ui.ts';
import { confirmForm } from './password.ts';
import type { ConfirmEvents } from './password.ts';
import { isOff, setOff } from './sound-parts.ts';
import { sendFile, SIGNED_OUT } from './upload.ts';
import type { Sending } from './upload.ts';

const HOME = '/api/campaign-file';
const MAGIC = 'DMTKCAMP';
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const ROOM_FACTOR = 2;
const NOTHING_CHANGED = 'Nothing was changed.';
const NOT_OURS = 'This is not a campaign file from this app.';
const NO_SPACE = 'Not enough free disk space on the computer running the app.';
const LOAD_TEST = 'Finish the load test first.';
const NO_ANSWER = 'The size could not be read. Try again.';
const CANCELLED = `Import cancelled. ${NOTHING_CHANGED}`;
const TOO_LATE = 'It was too late to cancel. ';
const IMPORTED = 'Campaign imported. To go back, restore the backup "Before import".';

/** As in "240 MB" or "2.3 GB". Rounded up, so that what is over a limit never reads as the limit. */
function sizeText(bytes: number): string {
  if (bytes >= GB) return `${Math.ceil((bytes / GB) * 10) / 10} GB`;
  return `${Math.max(1, Math.ceil(bytes / MB))} MB`;
}
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Null: it fits in a file. */
function whyNoExport({ bytes, players }: CampaignFileInfo): string | null {
  if (players > LIMITS.players) {
    return `This campaign has ${players} players. A file can hold ${LIMITS.players}. Delete some first.`;
  }
  if (bytes > LIMITS.campaignFileBytes) {
    return `The campaign is ${sizeText(bytes)}. A file can hold ${sizeText(LIMITS.campaignFileBytes)}. Delete maps you no longer need.`;
  }
  return null;
}
function aboutExport(info: CampaignFileInfo): string {
  const { bytes, sounds } = info;
  return whyNoExport(info) ?? `About ${sizeText(bytes)}${sounds === 0 ? '' : `, with the ${count(sounds, 'sound')} your scenes use`}.`;
}
function aboutMissing({ missingPictures: pictures, mapsLeftOut: maps }: CampaignFileInfo): string {
  return [
    pictures === 0 ? '' : `${count(pictures, 'picture')} ${pictures === 1 ? 'was' : 'were'} missing on this computer and ${pictures === 1 ? 'is' : 'are'} not in the file.`,
    maps === 0 ? '' : `${count(maps, 'map')} ${maps === 1 ? 'has' : 'have'} no picture any more and ${maps === 1 ? 'is' : 'are'} not in the file.`,
  ].filter(Boolean).join(' ');
}

const noSpace = (need: number, free: number): string =>
  `${NO_SPACE} The import needs ${sizeText(need)}, and ${free < MB ? 'none' : `${Math.floor(free / MB)} MB`} is free.`;

/** What the server said about an upload it did not take. */
function refusalWords({ error, needBytes, freeBytes }: Record<string, unknown>, file: File): string {
  switch (error) {
    case 'not-ours': return NOT_OURS;
    case 'damaged': return 'This file is damaged or not complete. Copy it again from the other computer.';
    case 'newer': return 'This file was made by a newer version of the app. Update the app on this computer, then try again.';
    case 'no-space': return typeof needBytes === 'number' && typeof freeBytes === 'number' ? noSpace(needBytes, freeBytes) : NO_SPACE;
    case 'save-failed': return NO_SPACE;
    case 'too-large': return tooLarge(file);
    case 'busy': return BUSY;
    case 'table-locked': return LOCKED;
    case 'signed-out': return SIGNED_OUT;
    default: return 'The upload stopped. Try again.';
  }
}
const tooLarge = (file: File): string =>
  `This file is ${sizeText(file.size)}. A file can hold ${sizeText(LIMITS.campaignFileBytes)}.`;

/** Every error of an import ends with this. */
const unchanged = (words: string): string => (words.endsWith(NOTHING_CHANGED) ? words : `${words} ${NOTHING_CHANGED}`);

function readInfo(v: unknown): CampaignFileInfo | null {
  if (typeof v !== 'object' || v === null) return null;
  const { bytes, sounds, missingPictures, mapsLeftOut, freeBytes, players, needsPassword }: Record<string, unknown> = { ...v };
  return typeof bytes === 'number' && typeof sounds === 'number' && typeof missingPictures === 'number'
    && typeof mapsLeftOut === 'number' && typeof freeBytes === 'number' && typeof players === 'number'
    ? { bytes, sounds, missingPictures, mapsLeftOut, freeBytes, players, needsPassword: needsPassword === true } : null;
}
function readImport({ importId, madeAt, maps, tokens, handouts, scenes }: Record<string, unknown>): ImportInfo | null {
  return typeof importId === 'string' && typeof madeAt === 'string' && typeof maps === 'number'
    && typeof tokens === 'number' && typeof handouts === 'number' && typeof scenes === 'number'
    ? { importId, madeAt, maps, tokens, handouts, scenes } : null;
}

/** `words`: why there is no `info`. */
async function fetchInfo(): Promise<{ info: CampaignFileInfo } | { info: null; words: string }> {
  try {
    const reply = await fetch(`${HOME}/info`);
    const body: unknown = await reply.json();
    const info = reply.ok ? readInfo(body) : null;
    if (info) return { info };
    const error = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
    return {
      info: null,
      words: error === 'file-missing' ? 'No map has its picture any more, so there is nothing to export.'
        : error === 'busy' ? BUSY : NO_ANSWER,
    };
  } catch {
    return { info: null, words: NO_ANSWER }; // no connection, or the sign-in is gone
  }
}

/** Changes when the file would hold something else. */
const contentKey = ({ maps, handouts, sound, scenes, open }: DmView): string => JSON.stringify([
  maps.map(({ id }) => id), handouts.list, sound.library, scenes.list, open.tokens.map(({ portrait }) => portrait),
  open.playersElsewhere.length + open.tokens.filter(({ kind }) => kind === 'player').length]);

async function isOurs(file: File): Promise<boolean> {
  try {
    return await file.slice(0, MAGIC.length).text() === MAGIC;
  } catch {
    return false;
  }
}

/** The page has one dialog. A question that is open there is answered first. */
async function askInTurn(question: string, safe: string, act: string): Promise<boolean> {
  const dialog = byId('confirm', HTMLDialogElement);
  while (dialog.open) await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  return ask(question, safe, act);
}

/** After these the server still has the file, so it need not be sent again. */
const STILL_THERE: ReadonlySet<string> = new Set(['no-space', 'backup-failed', 'busy', 'table-locked'] satisfies ErrorCode[]);

/** What the password is asked for: an export, the choice of a file, or sending the file that was chosen. */
type Purpose = 'export' | 'choose' | 'send';
const QUESTIONS: Record<Purpose, string> = {
  export: 'Enter your password to export the campaign.',
  choose: 'Enter your password to import a campaign.',
  send: 'Enter your password to import a campaign.',
};

export interface CampaignFile {
  /** After each look at the session. What this page confirmed may not count any more. */
  learn(hasPassword: boolean): void;
  /** Signed out: takes the form for the password away. */
  reset(): void;
}

type Stage = 'idle' | 'uploading' | 'checking' | 'asking' | 'importing';

export function createCampaignFile(host: HTMLElement, ctx: DmContext, refused: ConfirmEvents['refused']): CampaignFile {
  // ---- The password, once more

  let hasPassword = false;
  let confirmedUntil = -Infinity;
  const mustConfirm = (): boolean => hasPassword && performance.now() >= confirmedUntil;
  const exportPlace = h('div');
  const importPlace = h('div');
  /** The form that is open. */
  let asking: { purpose: Purpose; drop(): void } | null = null;
  /** Confirmed for a file that is still to be chosen. */
  let isChoosing = false;
  let expiry = 0;
  /** Without a confirmation the button asks for the password again, so it says what it did before. */
  function forgetChoosing(): void {
    isChoosing = false;
    update();
  }

  /** False: cancelled, or the form had to go. */
  function confirm(purpose: Purpose): Promise<boolean> {
    asking?.drop();
    const [place, opener] = purpose === 'export' ? [exportPlace, exportButton] : [importPlace, pick];
    return new Promise((resolve) => {
      function close(isConfirmed: boolean, returnFocus = true): void {
        asking = null;
        place.replaceChildren();
        isChoosing = isConfirmed && purpose === 'choose';
        update();
        if (returnFocus) opener.focus();
        resolve(isConfirmed);
      }
      const form = confirmForm(QUESTIONS[purpose], {
        done(sentAt) {
          confirmedUntil = sentAt + CONFIRM_MS;
          window.clearTimeout(expiry);
          expiry = window.setTimeout(forgetChoosing, confirmedUntil - performance.now());
          close(true);
        },
        refused(error) {
          close(false);
          refused(error);
        },
        cancel: () => close(false),
      });
      asking = { purpose, drop: () => close(false, false) };
      update();
      place.replaceChildren(form.element);
      form.first.focus();
    });
  }

  // ---- Export

  const size = h('p', { class: 'pn-hint', id: uid() });
  const missing = h('p', { class: 'pn-hint' });
  const exportNote = createNote(host);
  const exportError = errorLine();
  const exportButton = pressButton('Export campaign', { icon: 'download', submit: true });
  exportButton.setAttribute('aria-describedby', size.id);
  // The browser saves the answer, and the page stays.
  const form = h('form', { method: 'post', action: `${HOME}/export` },
    h('div', {}, exportButton, size, missing,
      h('p', { class: 'pn-hint' }, 'The file holds your private names and notes. Give it only to someone who may read them. '
        + 'Photos of maps may say where they were taken.')));

  let info: CampaignFileInfo | null = null;
  let loadedFor = '';
  let loading: Promise<void> | null = null;
  const isLoaded = (view: DmView): boolean => loadedFor === contentKey(view);
  async function read(): Promise<void> {
    const view = ctx.view();
    if (!view) return;
    const key = contentKey(view);
    const answer = await fetchInfo();
    loadedFor = key;
    info = answer.info;
    setText(size, answer.info ? aboutExport(answer.info) : answer.words);
    setText(missing, answer.info ? aboutMissing(answer.info) : '');
  }
  /** One at a time: whoever asks meanwhile waits for the same answer. */
  function load(): Promise<void> {
    loading ??= read().finally(() => {
      loading = null;
      update();
    });
    return loading;
  }
  const isTooMuch = (): boolean => info !== null && whyNoExport(info) !== null;
  const startExport = oneAtATime(async () => {
    if (!ctx.live()) return;
    exportNote.clear();
    setText(exportError, '');
    let isDue = mustConfirm();
    do {
      if (isDue && !(await confirm('export'))) return;
      const wasLoading = loading !== null;
      if (wasLoading) exportNote.say('Reading the size first…');
      // A refusal of the form would take the place of this page.
      await load();
      const view = ctx.view();
      // Something was added while the size was read, or that answer is from before the password.
      if (wasLoading && view && (isDue || !isLoaded(view))) await load();
      exportNote.clear();
      if (info === null || isTooMuch()) {
        setText(exportError, size.textContent ?? '');
        return;
      }
      // The app may have started again, and then remembers nothing.
      isDue = info.needsPassword || mustConfirm();
    } while (isDue);
    form.submit();
    exportNote.say('Your browser is saving the file. It shows how far it is.');
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    startExport();
  });

  // ---- Import

  let stage: Stage = 'idle';
  let sending: Sending | null = null;
  let percent = 0;
  let lastQuarter = 0;
  let isInSight = false;
  /** The import that runs, and whether Cancel was pressed. */
  let running: { importId: string; isCancelled: boolean } | null = null;
  /** The file that still waits on the computer after an import that could not begin, such as for a lack of space. */
  let kept: ImportInfo | null = null;
  const picker = h('input', { type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true' });
  const pickHint = h('p', { class: 'pn-hint', id: uid() }, 'This replaces your campaign. A backup is made first.');
  const why = h('p', { class: 'pn-hint', id: uid() });
  const pick = pressButton('Import campaign', { icon: 'upload' }, () => {
    // Browsers open the picker only right after a press, and the check of the password may take too long for that.
    // So this button comes back as "Choose a file".
    if (mustConfirm()) void confirm('choose');
    else picker.click();
  });
  const pickText = pick.querySelector('span');
  pick.setAttribute('aria-describedby', `${pickHint.id} ${why.id}`);
  const importNote = createNote(host);
  const importError = errorLine();
  const words = h('p', { class: 'pn-progress-text', tabindex: -1 });
  const bar = h('progress', { max: 100, 'aria-label': 'Import' });
  const keepOpen = h('p', { class: 'pn-hint' }, 'Keep this phone unlocked until the upload ends.');
  const again = pressButton('Try again', { icon: 'again' }, () => {
    if (stage !== 'idle' || !kept) return;
    importNote.clear();
    setText(importError, '');
    void replace(kept);
  });
  const cancel = pressButton('Cancel', {}, () => {
    if (!running) return sending?.cancel();
    if (running.isCancelled) return;
    running.isCancelled = true;
    // The answer to the import says whether this came in time.
    void ctx.send({ name: 'campaign.import-forget', importId: running.importId });
    announce('Cancelling…');
    update();
  });
  const cancelRow = h('div', { class: 'pn-actions' }, cancel);
  const progress = h('div', { class: 'pn-progress pn-card' }, words, bar, keepOpen, cancelRow);

  function to(next: Stage): void {
    const { activeElement: active } = document;
    // After the question the focus may still be in the closed dialog.
    const hadFocus = active === null || active === document.body || active === pick || active === again || progress.contains(active)
      || !isOnScreen(active);
    stage = next;
    percent = 0;
    lastQuarter = 0;
    isInSight = false;
    update();
    if (!hadFocus || !isOnScreen(host)) return;
    if (stage === 'idle') (kept ? again : pick).focus();
    else if (stage === 'uploading') cancel.focus();
    else if (stage === 'importing') words.focus();
    if (!progress.hidden) progress.scrollIntoView({ block: 'nearest' });
  }
  function setPercent(now: number, what: string): void {
    percent = now;
    const quarter = Math.floor(now / 25);
    if (quarter > lastQuarter && quarter < 4) announce(`${what} ${quarter * 25}%`);
    lastQuarter = quarter;
  }
  function fail(text: string): void {
    to('idle');
    setText(importError, unchanged(text));
    if (!isOnScreen(host)) ctx.message(unchanged(text));
  }

  async function upload(file: File): Promise<ImportInfo | null> {
    if (!(await isOurs(file))) return fail(NOT_OURS), null;
    if (file.size > LIMITS.campaignFileBytes) return fail(tooLarge(file)), null;
    const answer = await fetchInfo();
    if (answer.info && answer.info.freeBytes < ROOM_FACTOR * file.size) {
      return fail(noSpace(ROOM_FACTOR * file.size, answer.info.freeBytes)), null;
    }
    if (answer.info?.needsPassword && !(await confirm('send'))) return null;
    kept = null; // the server lets go of it too
    sending = sendFile(HOME, file, (now) => {
      setPercent(now, 'Uploading…');
      update();
    }, () => {
      stage = 'checking'; // Cancel keeps the focus
      announce('Checking the file…');
      update();
    });
    to('uploading');
    announce('Uploading…');
    const reply = await sending.end;
    sending = null;
    if (reply === 'cancelled') {
      to('idle');
      importNote.say(`Upload cancelled. ${NOTHING_CHANGED}`);
      return null;
    }
    if (reply !== 'lost' && reply.body['error'] === 'confirm-password') {
      to('idle');
      return (await confirm('send')) ? upload(file) : null;
    }
    const found = reply !== 'lost' && reply.status === 200 ? readImport(reply.body) : null;
    if (!found) fail(refusalWords(reply === 'lost' ? {} : reply.body, file));
    return found;
  }

  async function replace(found: ImportInfo): Promise<void> {
    const { importId, madeAt, maps, tokens, handouts, scenes } = found;
    stage = 'asking';
    update();
    const question = `Replace your campaign with this file from ${backupTime(madeAt)}? It has ${count(maps, 'map')}, `
      + `${count(tokens, 'token')}, ${count(handouts, 'handout')} and ${count(scenes, 'scene')}. Sound stops, and the table may `
      + 'show a different map. A backup of now is made first, so you can go back with Restore.';
    const isWanted = await askInTurn(question, 'Keep current', 'Replace');
    kept = null;
    if (!isWanted) {
      void ctx.send({ name: 'campaign.import-forget', importId });
      to('idle');
      return;
    }
    const mine = { importId, isCancelled: false };
    running = mine;
    to('importing');
    announce('Importing…');
    const result = await ctx.send({ name: 'campaign.import', importId });
    running = null;
    if (result.ok) {
      to('idle');
      const left = result.count ?? 0;
      importNote.say(`${mine.isCancelled ? TOO_LATE : ''}${IMPORTED}${left === 0 ? ''
        : ` Your sound library is full. ${count(left, 'sound')} ${left === 1 ? 'was' : 'were'} left out.`}`);
      return;
    }
    if (mine.isCancelled && (result.error === 'import-failed' || result.error === 'unknown-import')) {
      to('idle');
      importNote.say(CANCELLED);
      return;
    }
    if (!mine.isCancelled && STILL_THERE.has(result.error)) kept = found;
    const special: Partial<Record<ErrorCode, string>> = { busy: 'Finish the table fit, load test or upload first.' };
    if (result.error === 'lost') { // it may have been done
      to('idle');
      setText(importError, CONNECTION_LOST);
    } else fail(errorText(result.error, special));
  }

  picker.addEventListener('change', async () => {
    const [file] = picker.files ?? [];
    picker.value = ''; // so that the same file can be chosen again
    if (!file || stage !== 'idle') return;
    forgetChoosing();
    exportNote.clear();
    importNote.clear();
    setText(importError, '');
    const found = await upload(file);
    if (found) await replace(found);
  });

  // ---- An import that another device started, or this one before it was loaded again

  const noticeCancel = button('import-cancel');
  /** Cancelled here, until it is over. */
  let stopped: { importId: string; campaignKey: string } | null = null;
  noticeCancel.addEventListener('click', () => {
    const view = ctx.view();
    if (!view?.importing || isOff(noticeCancel)) return;
    const { importing: { importId }, campaignKey } = view;
    stopped = { importId, campaignKey };
    void ctx.send({ name: 'campaign.import-forget', importId });
    announce('Cancelling…');
    updateNotice(view);
  });
  function updateNotice({ importing, campaignKey }: DmView): void {
    const hadFocus = document.activeElement === noticeCancel;
    const isStopped = importing !== null && (importing.cancelled || stopped?.importId === importing.importId);
    el('notice-import').hidden = importing === null;
    setText(el('import-text'), isStopped ? 'Cancelling the import…' : 'A campaign is being imported.');
    // Where it was started, Setup has a Cancel for it.
    noticeCancel.hidden = running !== null;
    setOff(noticeCancel, !ctx.live() || isStopped);
    if (hadFocus && !isOnScreen(noticeCancel)) document.querySelector<HTMLElement>('#tabs [aria-current]')?.focus({ preventScroll: true });
    if (!stopped || importing?.importId === stopped.importId) return;
    const isSame = stopped.campaignKey === campaignKey;
    stopped = null;
    ctx.message(isSame ? CANCELLED : TOO_LATE + IMPORTED);
  }

  host.append(h('h3', {}, 'Campaign file'),
    h('p', {}, 'One file with your maps, tokens, characters, notes, handouts and scenes, to take to another computer.'),
    form, exportPlace, exportNote.element, exportError,
    h('div', { class: 'pn-import' }, pick, importPlace, pickHint, why, progress, importNote.element, importError, again), picker);
  host.hidden = false;

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    const live = ctx.live();
    const { importing } = view;
    if (importing?.cancelled && running?.importId === importing.importId) running.isCancelled = true; // on another device
    updateNotice(view);
    exportButton.disabled = !live || importing !== null || stage === 'importing' || isTooMuch();

    exportButton.hidden = asking?.purpose === 'export';

    const isAsking = asking !== null && asking.purpose !== 'export';
    const reason = view.tableView.locked ? LOCKED : view.activity.kind === 'test' ? LOAD_TEST : '';
    setText(why, reason);
    for (const element of [pick, again]) element.disabled = !live || reason !== '' || importing !== null;
    const isIdle = stage === 'idle';
    for (const element of [pickHint, why]) element.hidden = !isIdle;
    pick.hidden = !isIdle || isAsking;
    if (pickText) setText(pickText, isChoosing ? 'Choose a file' : 'Import campaign');
    again.hidden = !isIdle || !kept || isAsking;
    progress.hidden = isIdle || stage === 'asking';
    if (stage === 'importing' && importing && importing.percent !== percent) setPercent(importing.percent, 'Importing…');
    // The notice at the top of the page pushes this down.
    if (stage === 'importing' && importing && !isInSight) {
      isInSight = true;
      if (document.activeElement === words) requestAnimationFrame(() => progress.scrollIntoView({ block: 'nearest' }));
    }
    const hasPercent = stage === 'uploading' || stage === 'importing';
    setText(words, stage === 'uploading' ? `Uploading… ${percent}%` : running?.isCancelled ? 'Cancelling…' : stage === 'importing' ? `Importing… ${percent}%` : 'Checking the file…');
    bar.setAttribute('aria-label', stage === 'importing' ? 'Import' : 'Upload');
    if (hasPercent) bar.value = percent;
    else bar.removeAttribute('value');
    keepOpen.hidden = stage !== 'uploading' || isWide();

    if (live && importing === null && isIdle && isOnScreen(host) && !isLoaded(view)) void load();
  }
  update();
  ctx.onChange(update);
  // Setup is opened.
  new IntersectionObserver(update).observe(host);
  return {
    learn(has) {
      hasPassword = has;
      confirmedUntil = -Infinity;
      forgetChoosing();
    },
    reset() {
      asking?.drop();
      isChoosing = false;
    },
  };
}
