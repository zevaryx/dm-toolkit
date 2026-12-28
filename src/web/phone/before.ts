/** Everything before the map: joining, picking a character, and waiting for the DM. One centred block. */
import type { Command, GuestView, PickRow, PlayerNews } from '../../shared/protocol.ts';
import type { Art } from '../common/art.ts';
import { el, setText } from '../common/dom.ts';
import { announce, button, LOST_WORDS, say } from './page.ts';
import type { Answer, Link } from './page.ts';

const TICK_MS = 250;
/** A press that has ended has made its click by then. */
const AFTER_PRESS_MS = 400;
const NOT_SENT = 'Not sent. Try again.';

/** `isAway`: the button leaves what the player has asked for, so it is not the main thing to press. */
interface Words { title: string; words?: string; act?: string; isAway?: boolean }

/** The screens that need nothing from a view. */
const PLAIN = {
  connecting: { title: 'Connecting…' },
  unreachable: {
    title: 'Cannot reach the app.', words: 'Check that your phone is on the same Wi-Fi as the DM.', act: 'Try now',
  },
  loading: { title: 'Loading characters…' },
  scan: { title: 'Scan the code to join.', words: 'Ask the DM to show it.' },
  wrong: { title: 'This code is old or not right.', words: 'Scan the code again.' },
  restarted: { title: 'The app was restarted.', words: 'Scan the new code.' },
  cookies: {
    title: 'This browser blocks cookies, so it cannot remember you.', words: 'Allow cookies for this page, then try again.',
    act: 'Try again',
  },
  locked: { title: 'Too many tries.', words: 'Try again in a minute.', act: 'Try again' },
  full: { title: 'Too many phones are connected.', words: 'Ask the DM to close one.' },
  replaced: { title: 'The player page is open in another tab.', act: 'Use this tab' },
} as const satisfies Record<string, Words>;
export type Plain = keyof typeof PLAIN;

export interface Before {
  show(screen: Plain): void;
  guest(view: GuestView): void;
  hide(): void;
  setLink(link: Link): void;
  /** Another token picture has loaded. */
  redraw(): void;
}

interface Row { item: HTMLLIElement; press: HTMLButtonElement; image: HTMLImageElement; name: HTMLElement; note: HTMLElement; id: string }

const again = (seconds: number): string => `You can ask again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;

/** The answers that take the whole screen. The others are said above the list. */
function newsWords({ kind, name }: PlayerNews): Words | null {
  switch (kind) {
    case 'refused': return { title: 'The DM did not approve this.', words: 'If that is a mistake, tell the DM.' };
    case 'removed': return { title: `The DM removed this phone from ${name}.` };
    case 'moved': return { title: `${name} is now on another phone.` };
    case 'deleted': return { title: 'Your character was removed from the game.', words: 'Ask the DM.' };
    case 'given':
    case 'gone': return null;
  }
}

export function createBefore(o: {
  art: Art; request(cmd: Command): Promise<Answer>; serverNow(): number; retry(): void;
  /** The button of one of the plain screens. */
  act(screen: Plain): void;
}): Before {
  const title = el('title');
  const list = el('characters');
  const act = button('before-act');
  const rows = new Map<string, Row>();
  /** What is shown, so that only a new screen takes the focus. */
  let shown = 'connecting';
  let plain: Plain | null = 'connecting';
  let view: GuestView | null = null;
  let link: Link = 'live';
  /** The newest answer that the player has put away. */
  let dismissed: number | null = null;
  /** The request that found too many waiting. */
  let crowded: PickRow | null = null;
  let isSending = false;
  let problem = '';
  let isWaiting = false;
  let tick = 0;
  let isPressed = false;
  let pressTimer = 0;

  const secondsLeft = (): number => (view ? Math.max(0, Math.ceil((view.mayAskAt - o.serverNow()) / 1000)) : 0);

  /** A new screen is read out: its heading by the focus, the rest politely. */
  function setScreen(id: string, { title: heading, words = '', act: label = '', isAway = false }: Words): void {
    setText(title, heading);
    say(el('words'), words);
    act.hidden = label === '';
    setText(act, label);
    act.classList.toggle('primary', !isAway);
    act.disabled = false;
    if (id === shown) return;
    shown = id;
    window.scrollTo(0, 0);
    title.focus({ preventScroll: true });
    if (words) announce(words, 'words');
  }

  async function send(cmd: Command, row: PickRow | null): Promise<void> {
    if (isSending || link !== 'live') return;
    isSending = true;
    problem = '';
    render();
    const answer = await o.request(cmd);
    isSending = false;
    if (!answer.ok) {
      const { error } = answer;
      crowded = error === 'limit' ? row : null;
      problem = error === 'limit' || error === 'not-allowed' || error === 'stale' ? ''
        : error === 'unknown-character' && row ? `${row.name} cannot be picked now. Ask the DM.` : NOT_SENT;
      if (problem) announce(problem, 'problem');
    } else {
      crowded = null;
    }
    render();
  }
  const pick = (row: PickRow): Promise<void> => send({ name: 'player.ask', characterId: row.id }, row);

  // ---- The list

  function makeRow(id: string): Row {
    const item = document.createElement('li');
    const press = document.createElement('button');
    press.type = 'button';
    const image = document.createElement('img');
    image.className = 'thumb';
    image.alt = '';
    const text = document.createElement('span');
    text.className = 'row-main';
    const name = document.createElement('span');
    name.className = 'row-title';
    const note = document.createElement('span');
    note.className = 'row-note';
    text.append(name, note);
    press.append(image, text);
    item.append(press);
    press.addEventListener('click', () => {
      const row = view?.characters.find((c) => c.id === id);
      if (row && secondsLeft() === 0) void pick(row);
      endPress();
    });
    const row = { item, press, image, name, note, id };
    rows.set(id, row);
    return row;
  }

  function renderList(characters: readonly PickRow[]): void {
    // A row must not move away under a finger, nor another one come there.
    if (isPressed) return;
    const ids = new Set(characters.map(({ id }) => id));
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      row.item.remove();
      rows.delete(id);
    }
    const isOff = link !== 'live' || isSending || secondsLeft() > 0;
    characters.forEach((c, at) => {
      const row = rows.get(c.id) ?? makeRow(c.id);
      if (list.children[at] !== row.item) list.insertBefore(row.item, list.children[at] ?? null);
      setText(row.name, c.name);
      say(row.note, c.taken ? 'On another phone' : '');
      row.press.setAttribute('aria-label', `Play ${c.name}${c.taken ? ', on another phone' : ''}`);
      row.press.disabled = isOff;
      const art = o.art.url(c.art);
      row.image.style.visibility = art === null ? 'hidden' : '';
      if (art !== null && row.image.getAttribute('src') !== art) row.image.src = art;
    });
  }

  function endPress(): void {
    window.clearTimeout(pressTimer);
    if (!isPressed) return;
    isPressed = false;
    render();
  }
  list.addEventListener('pointerdown', () => {
    window.clearTimeout(pressTimer);
    isPressed = true;
  });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => {
      if (isPressed) pressTimer = window.setTimeout(endPress, AFTER_PRESS_MS);
    });
  }

  // ---- The screens of a guest

  function renderPicking({ characters, news }: GuestView): void {
    const left = secondsLeft();
    setScreen('picking', characters.length > 0 ? { title: 'Who are you playing?' }
      : { title: 'No characters yet.', words: 'Ask the DM to add yours. It will appear here.' });
    renderList(characters);
    say(el('hint'), characters.length > 0 ? 'Not in the list? Ask the DM to add your character. It will appear here.' : '');
    const said = el('news').textContent;
    const line = news?.kind === 'given' ? `${news.name} was given to someone else.`
      : news?.kind === 'gone' ? `${news.name} cannot be picked now. Ask the DM.` : '';
    say(el('news'), line);
    if (line && line !== said) announce(line, 'news');
    say(el('problem'), problem || (left > 0 ? again(left) : ''));
  }

  function renderNews(news: PlayerNews, words: Words): void {
    const left = secondsLeft();
    // Read at the start and at the end only: the line that counts is not live.
    setScreen(`news ${news.id}`, {
      ...words, words: [words.words ?? '', left > 0 ? again(left) : ''].filter(Boolean).join(' '), act: 'Pick again',
    });
    act.disabled = left > 0;
  }

  function render(): void {
    if (plain) return setPlain(plain);
    if (!view) return;
    const { asked, news } = view;
    const answer = news && news.id !== dismissed ? newsWords(news) : null;
    const isList = !asked && !crowded && !answer;
    list.hidden = !isList || view.characters.length === 0;
    if (!isList) {
      for (const id of ['news', 'hint', 'problem']) say(el(id), '');
      isPressed = false;
    }
    if (asked) {
      setScreen('waiting', {
        title: 'Waiting for the DM.', words: `You asked to play ${asked.name}. You are Phone ${asked.phone}.`, act: 'Pick someone else',
        isAway: true,
      });
      act.disabled = isSending || link !== 'live';
      say(el('problem'), problem);
    } else if (crowded) {
      setScreen('crowded', { title: 'Too many phones are waiting.', words: 'Try again in a minute.', act: 'Try again' });
      act.disabled = isSending || link !== 'live';
    } else if (news && answer) {
      renderNews(news, answer);
    } else {
      renderPicking(view);
    }
    count();
  }

  /** Keeps the seconds going, and says when they are over. */
  function count(): void {
    const isCounting = secondsLeft() > 0;
    if (isWaiting && !isCounting && !view?.asked) announce('You can ask again now.', 'words');
    isWaiting = isCounting;
    window.clearTimeout(tick);
    if (isCounting) tick = window.setTimeout(render, TICK_MS);
  }

  function setPlain(screen: Plain): void {
    plain = screen;
    list.hidden = true;
    for (const id of ['news', 'hint', 'problem']) say(el(id), '');
    setScreen(screen, PLAIN[screen]);
  }

  act.addEventListener('click', () => {
    if (plain) return o.act(plain);
    if (!view) return;
    if (view.asked) return void send({ name: 'player.cancel' }, null);
    if (crowded) {
      const row = view.characters.find(({ id }) => id === crowded?.id);
      if (row) return void pick(row);
      crowded = null;
    } else {
      dismissed = view.news?.id ?? null;
    }
    render();
  });
  button('before-retry').addEventListener('click', o.retry);

  function setLink(next: Link): void {
    link = next;
    el('before-lost').hidden = link === 'live';
    setText(el('before-lost-words'), LOST_WORDS[link]);
    button('before-retry').hidden = link !== 'offline';
    render();
  }

  return {
    show(screen) {
      el('before').hidden = false;
      view = null;
      isWaiting = false;
      window.clearTimeout(tick);
      setPlain(screen);
    },
    guest(next) {
      const wasAsked = view?.asked ?? null;
      plain = null;
      view = next;
      if (next.asked) crowded = null;
      if (JSON.stringify(wasAsked) !== JSON.stringify(next.asked)) problem = '';
      el('before').hidden = false;
      render();
    },
    hide() {
      el('before').hidden = true;
      plain = view = crowded = null;
      problem = '';
      isWaiting = isPressed = false;
      window.clearTimeout(tick);
      shown = '';
    },
    setLink,
    redraw: render,
  };
}
