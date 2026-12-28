/**
 * The small screen Note, for a token or a map. What is typed lives in a draft that outlasts the screen:
 * it is sent until the server has it, however often that fails.
 */
import { cleanText } from '../../shared/parse.ts';
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { DmView, NotePlace } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { forgetTexts, GIVE_UP_MS, knownText, limitText, readNote, saveNote } from './notes.ts';
import type { NoteRead } from './notes.ts';
import { createNote, h, pressButton, TOKEN_DELETED, MAP_DELETED, uid } from './panel-ui.ts';
import { openSheet } from './sheet.ts';
import type { Sheet } from './sheet.ts';

const PAUSE_MS = 1000;
const RETRY_MS = 3000;
/**
 * After the network hung, the browser may still hold connections that are dead, at most six, and it
 * finds out only by using them. So the first tries are short ones, right after each other.
 */
const SHORT_TRIES = 6;
const SHORT_TRY_MS = 1000;
const NOT_SAVED = 'Not saved yet. Trying again.';
const CHANGED = 'This note was changed on another device.';
const FULL = 'This note is full. 5,000 characters is the most.';
const NOT_LOADED = 'The note did not load. Trying again.';

interface Draft {
  at: NotePlace;
  name: string;
  /** What is in the box. */
  text: string;
  /** The text of `base`, as the server has it. */
  saved: string;
  base: string | null;
  loaded: boolean;
  /** Sent, but no answer came. The server may have it all the same. */
  unanswered: Set<string>;
  /** The save that is on its way. */
  sending: { text: string; control: AbortController; leaving: boolean } | null;
  /** How many short tries are left since the connection came back. */
  shortTries: number;
  /** `full`: too long for the server. Not sent again until it is changed. */
  status: '' | 'saving' | 'saved' | 'failed' | 'full';
  conflict: NoteRead | null;
  /** The token or map was deleted: the text cannot be saved any more. */
  gone: boolean;
  timer: number;
  /** A version of the view that has been looked up, so that it is asked for once. */
  looked: string | null | undefined;
  /** The view listed its token or map. */
  listed: boolean;
}

interface Screen {
  draft: Draft;
  area: HTMLTextAreaElement;
  render(): void;
  say(text: string): void;
  rename(): void;
}

const clean = (text: string): string => cleanText(text, INFO_LIMITS.note) ?? text;
const isDirty = (d: Draft): boolean => d.loaded && clean(d.text) !== d.saved;
/** Something here would be lost if the page were closed. */
const isUnsaved = (d: Draft): boolean => d.conflict !== null || isDirty(d);

/** The version and name that the view has for a place. Undefined if the view does not list it. */
function inView(view: DmView | null, { kind, id }: NotePlace): { note: string | null; name: string } | undefined {
  if (!view) return undefined;
  if (kind === 'map') return view.maps.find((m) => m.id === id);
  const token = view.open.tokens.find((t) => t.id === id);
  if (token) return token;
  const entry = view.fight?.entries.find((e) => e.token?.id === id);
  return entry?.token ? { note: entry.token.note, name: entry.name } : undefined;
}

export interface NoteSheet {
  open(at: NotePlace): void;
  /** The server knows this device as a DM, on a new connection. What is unsaved goes now. */
  connected(): void;
  /** The sign-in has ended. What is unsaved waits for the next one. */
  signedOut(): void;
  /** The DM has signed out: nothing of the notes stays here. */
  forget(): void;
  /** Some of what was typed is not on the server. */
  unsaved(): boolean;
}

export function createNoteSheet(ctx: DmContext): NoteSheet {
  const drafts = new Map<string, Draft>();
  /** Messages for when the screen is closed. */
  const aside = createNote(document.createElement('div'));
  let screen: Screen | null = null;
  let signedIn = true;

  const keyOf = (at: NotePlace): string => `${at.kind}/${at.id}`;
  const isShown = (d: Draft): boolean => screen?.draft === d;
  const titleOf = (d: Draft): string => (d.name === '' ? 'Note' : `Note: ${d.name}`);

  function tell(d: Draft, text: string): void {
    if (screen && isShown(d)) screen.say(text);
    else aside.say(`${titleOf(d)}. ${text}`);
  }

  function render(d: Draft): void {
    if (screen && isShown(d)) screen.render();
  }

  /** A closed draft with nothing to lose is read afresh the next time. */
  function drop(d: Draft): void {
    if (!isShown(d) && !d.sending && !isUnsaved(d)) {
      window.clearTimeout(d.timer);
      drafts.delete(keyOf(d.at));
    }
  }

  function later(d: Draft, ms: number): void {
    window.clearTimeout(d.timer);
    d.timer = window.setTimeout(() => void flush(d), ms);
  }

  /**
   * One save of a note at a time. The next one starts from the version that this one returns.
   * `leaving`: the page may be gone before the answer.
   */
  async function flush(d: Draft, leaving = false): Promise<void> {
    window.clearTimeout(d.timer);
    if (d.sending || d.status === 'full') return;
    if (d.gone || d.conflict || !isDirty(d)) {
      if (d.status === 'failed' && !d.gone && !d.conflict) d.status = '';
      render(d);
      drop(d);
      return;
    }
    if (!signedIn) return;
    const text = clean(d.text);
    const control = new AbortController();
    d.sending = { text, control, leaving };
    // "Not saved yet" stays while it is tried again.
    if (d.status !== 'failed') d.status = 'saving';
    render(d);
    const giveUpMs = d.shortTries > 0 ? SHORT_TRY_MS : GIVE_UP_MS;
    const result = await saveNote(d.at, text, d.base, { control, giveUpMs, leaving });
    d.sending = null;
    if (drafts.get(keyOf(d.at)) !== d) return; // forgotten meanwhile
    if (result.kind === 'saved' || (result.kind === 'changed' && result.text === text)) {
      d.base = result.version;
      d.saved = text;
      d.unanswered.clear();
      d.shortTries = 0;
      d.status = 'saved';
      if (!isDirty(d)) tell(d, 'Saved.');
      // A hidden page may be killed before the pause is over: what was typed meanwhile goes now.
      else if (document.visibilityState === 'hidden') void flush(d, true);
      else later(d, PAUSE_MS);
    } else if (result.kind === 'changed' && d.unanswered.has(result.text)) {
      // An earlier try of this page did arrive, so nobody else has changed it.
      d.base = result.version;
      d.saved = result.text;
      d.unanswered.clear();
      void flush(d, document.visibilityState === 'hidden');
      return;
    } else if (result.kind === 'changed') {
      d.conflict = { version: result.version, text: result.text };
      d.status = '';
      tell(d, isShown(d) ? CHANGED : `${CHANGED} Open the note to choose.`);
    } else if (result.kind === 'gone') {
      lose(d);
      return;
    } else if (result.kind === 'full') {
      if (clean(d.text) === text) {
        d.status = 'full';
        tell(d, FULL);
      } else {
        // It was changed while this was on its way.
        d.status = '';
        later(d, PAUSE_MS);
      }
    } else if (result.kind === 'signed-out') {
      signedIn = false;
      d.status = 'failed';
    } else {
      const first = d.status !== 'failed';
      d.unanswered.add(text);
      if (control.signal.aborted && d.shortTries > 0) {
        d.shortTries -= 1;
        void flush(d);
        return;
      }
      d.status = 'failed';
      if (first) tell(d, NOT_SAVED);
      later(d, RETRY_MS);
    }
    render(d);
    drop(d);
  }

  /** Its token or map is no more. What was typed and not saved is put in front of the DM once. */
  function lose(d: Draft): void {
    window.clearTimeout(d.timer);
    d.gone = true;
    d.conflict = null;
    render(d);
    if (isShown(d)) screen?.say(d.at.kind === 'map' ? MAP_DELETED : TOKEN_DELETED);
    else if (!isDirty(d)) drafts.delete(keyOf(d.at));
    else recover();
  }

  /** Waits until no other small screen or question is open. */
  function recover(): void {
    const d = [...drafts.values()].find((draft) => draft.gone && !isShown(draft));
    const busy = document.querySelector('dialog[open], #sheet:not([hidden])');
    if (d && !busy && !document.getElementById('app')?.hidden) show(d);
  }

  function take(d: Draft, read: NoteRead): void {
    d.base = read.version;
    d.saved = read.text;
    d.text = read.text;
    d.loaded = true;
    d.status = '';
  }

  /** Reads the note again, and takes it only if nothing was typed or saved meanwhile. */
  async function refresh(d: Draft): Promise<void> {
    if (!signedIn) return;
    const { base, loaded } = d;
    const read = await readNote(d.at);
    if (d.gone) return;
    if (read === 'gone') {
      lose(d);
    } else if (read === null) {
      d.looked = undefined;
      if (!loaded && isShown(d)) {
        d.status = 'failed';
        render(d);
        window.clearTimeout(d.timer);
        d.timer = window.setTimeout(() => {
          if (isShown(d) && !d.loaded) void refresh(d);
        }, RETRY_MS);
      }
    } else if (d.base === base && !d.sending && !isDirty(d) && !d.conflict) {
      take(d, read);
      render(d);
    }
  }

  function show(d: Draft): void {
    const state = h('p', { class: 'pn-hint nt-state' });
    const live = h('p', { class: 'sr', 'aria-live': 'polite' });
    const full = h('p', { class: 'pn-error' });
    const hint = h('p', { class: 'pn-hint', id: uid() }, 'Only you see this.');
    const area = h('textarea', { class: 'nt-text', 'aria-label': titleOf(d), 'aria-describedby': hint.id });
    const resolve = (mine: boolean): void => {
      const other = d.conflict;
      if (!other) return;
      d.conflict = null;
      d.base = other.version;
      d.saved = other.text;
      if (!mine) d.text = other.text;
      d.unanswered.clear();
      area.focus();
      render(d);
      void flush(d);
    };
    const clash = h('div', { class: 'pn-warning nt-clash' }, h('p', {}, CHANGED), h('div', { class: 'pn-actions' },
      pressButton('Use that one', {}, () => resolve(false)), pressButton('Keep mine', {}, () => resolve(true))));
    const content = h('div', { class: 'nt' }, area, full, clash, state, hint, live);

    limitText(area, INFO_LIMITS.note, (cut) => setText(full, cut || [...area.value].length >= INFO_LIMITS.note ? FULL : ''));
    area.addEventListener('input', () => {
      d.text = area.value;
      if (d.status === 'saved' || d.status === 'full') d.status = '';
      render(d);
      if (!d.conflict && !d.gone) later(d, PAUSE_MS);
    });

    let sheet: Sheet | null = null;
    const mine: Screen = {
      draft: d,
      area,
      rename() {
        sheet?.setTitle(titleOf(d));
        area.setAttribute('aria-label', titleOf(d));
      },
      say: (text) => setText(live, live.textContent === text ? `${text}\u00a0` : text),
      render() {
        if (area.value !== d.text) {
          const { selectionStart, selectionEnd } = area;
          area.value = d.text;
          area.setSelectionRange(selectionStart, selectionEnd);
        }
        area.readOnly = !d.loaded || d.gone;
        clash.hidden = d.conflict === null;
        if (d.status === 'full') setText(full, FULL);
        state.toggleAttribute('data-warn', d.gone || d.status === 'failed');
        setText(state, d.gone
          ? `${d.at.kind === 'map' ? MAP_DELETED : TOKEN_DELETED} Its note is deleted too. Copy the text if you still need it.`
          : !d.loaded ? (d.status === 'failed' ? NOT_LOADED : 'Loading note…')
          : d.status === 'failed' ? NOT_SAVED : d.status === 'saving' ? 'Saving…' : d.status === 'saved' ? 'Saved.' : '');
      },
    };

    sheet = openSheet({
      title: titleOf(d),
      content,
      onClose() {
        if (screen === mine) screen = null;
        if (d.gone) {
          drafts.delete(keyOf(d.at));
        } else if (d.status === 'failed' && isDirty(d)) {
          tell(d, NOT_SAVED);
          void flush(d);
        } else if (d.status === 'full') {
          tell(d, FULL);
        } else if (d.conflict) {
          tell(d, `${CHANGED} Open the note to choose.`);
        } else {
          void flush(d);
        }
      },
    });
    screen = mine;
    // Closing the screen that was open may have dropped this very draft.
    drafts.set(keyOf(d.at), d);
    area.value = d.text;
    mine.render();
  }

  function open(at: NotePlace): void {
    const listed = inView(ctx.view(), at);
    let d = drafts.get(keyOf(at));
    const isNew = !d;
    if (!d) {
      d = {
        at, name: listed?.name ?? '', text: '', saved: '', base: null, loaded: false, unanswered: new Set(),
        sending: null, shortTries: 0, status: '', conflict: null, gone: false, timer: 0, looked: listed?.note, listed: listed !== undefined,
      };
      const known = listed === undefined ? undefined : knownText(listed.note);
      if (listed && known !== undefined) take(d, { version: listed.note, text: known });
    }
    show(d);
    if (isNew && !d.loaded) void refresh(d);
    else if (!isNew) void flush(d);
  }

  ctx.onChange(() => {
    const view = ctx.view();
    recover();
    const d = screen?.draft;
    if (!d || !ctx.live() || d.gone) return;
    const listed = inView(view, d.at);
    if (!listed) {
      // Deleted, or on a map that is not open here: the server knows which.
      if (d.listed) void refresh(d);
      d.listed = false;
      return;
    }
    d.listed = true;
    if (listed.name !== d.name) {
      d.name = listed.name;
      screen?.rename();
    }
    // With something typed, the save finds out about it.
    if (listed.note !== d.base && listed.note !== d.looked && !d.sending && !isUnsaved(d)) {
      d.looked = listed.note;
      void refresh(d);
    }
  });

  /** The page may be closed or put away for good: what is waiting goes now. */
  const flushAll = (): void => {
    for (const d of drafts.values()) {
      if (!d.sending) {
        void flush(d, true);
      } else if (!d.sending.leaving) {
        // The one on its way would end with the page. The same text twice is no conflict.
        d.sending.leaving = true;
        void saveNote(d.at, d.sending.text, d.base, { leaving: true });
      }
    }
  };
  window.addEventListener('pagehide', flushAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll();
  });
  window.addEventListener('beforeunload', (e) => {
    if (![...drafts.values()].some(isUnsaved)) return;
    flushAll();
    e.preventDefault();
    e.returnValue = '';
  });

  return {
    open,
    unsaved: () => [...drafts.values()].some(isUnsaved),
    connected() {
      signedIn = true;
      for (const d of drafts.values()) {
        // It may hang on a network that is gone. If it did arrive, the same text sent again is no conflict.
        if (isDirty(d)) d.shortTries = SHORT_TRIES;
        if (d.sending) {
          d.sending.control.abort();
        } else if (d.loaded) {
          void flush(d);
        } else if (isShown(d)) {
          void refresh(d);
        }
      }
    },
    signedOut() {
      signedIn = false;
      for (const d of drafts.values()) window.clearTimeout(d.timer);
    },
    forget() {
      screen = null;
      for (const d of drafts.values()) {
        window.clearTimeout(d.timer);
        d.gone = true; // the screen may still be open, and closing it saves
        d.sending?.control.abort();
      }
      drafts.clear();
      forgetTexts();
      aside.clear();
    },
  };
}
