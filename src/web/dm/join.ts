/**
 * The screens before the DM page: the join code, the password, the link to the public address and the setup
 * link. See docs/design/phase-7-interface.md, part B.
 */
import { PASSWORD_LIMITS } from '../../shared/access.ts';
import type { Install, SessionAnswer, SignInWay } from '../../shared/access.ts';
import { announce, button, byId, el, input, setText } from './dom.ts';
import { h, uid } from './panel-ui.ts';
import {
  BUSY, DEAD_LINK, lengthOf, lockOut, NOT_ENCRYPTED, passwordField, passwordForm, post, record, showBox, USED_LINK,
  userField,
} from './password.ts';
import type { Refused, SignedIn } from './password.ts';

const UNREACHABLE = 'Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.';
const UNREACHABLE_PUBLIC = 'Cannot reach the app. Check your internet connection, and that the app is running at home.';
const EXPIRED = 'This device needs the code again.';
const EXPIRED_PASSWORD = 'This device needs the password again.';
const PASSWORD_WAS_SET = 'A password was set. Sign in with it.';
const PASSWORD_REMOVED = 'The password was removed. Enter the join code.';
const WRONG_PASSWORD = 'That password is not right. Try again.';
const RETRY_MS = 3000;

/** The keys that a link may carry. They are taken out of the address before anything else happens. */
function takeKeys(): { key: string | null; setup: string | null } {
  const found = /^#(key|setup)=(.*)$/.exec(window.location.hash);
  if (!found) return { key: null, setup: null };
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  const [, name, value = ''] = found;
  return { key: name === 'key' ? value : null, setup: name === 'setup' ? value : null };
}
const keys = takeKeys();
// A link opened in a tab that shows this page already only changes what follows the #.
window.addEventListener('hashchange', () => {
  if (/^#(key|setup)=/.test(window.location.hash)) window.location.reload();
});

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function parseSession(value: unknown): SessionAnswer {
  const body = record(value);
  const publicUrl = text(body['publicUrl']);
  const isPublic = body['isPublic'] === true;
  if (body['signedIn'] !== true) {
    const way = body['way'];
    const ways: readonly SignInWay[] = ['code', 'password', 'https', 'setup'];
    return {
      signedIn: false, reason: body['reason'] === 'expired' ? 'expired' : 'none',
      way: ways.find((known) => known === way) ?? 'code', isPublic, publicUrl,
    };
  }
  const home = record(body['home']);
  const dm = text(home['dm']);
  const table = text(home['table']);
  const install: readonly Install[] = ['source', 'installed', 'docker'];
  return {
    signedIn: true, welcome: body['welcome'] === true, hasPassword: body['hasPassword'] === true,
    publicUrl, isPublic, version: text(body['version']) ?? '',
    install: install.find((known) => known === body['install']) ?? 'source',
    home: dm === null || table === null ? null : { dm, table },
  };
}

/** Null: the app cannot be reached. */
export async function readSession(): Promise<SessionAnswer | null> {
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    if (!response.ok) return null;
    return parseSession(await response.json());
  } catch {
    return null;
  }
}

export interface JoinScreen {
  /** On loading the page: uses up a key from the address, then shows what fits. */
  begin(): Promise<void>;
  /** `expired`: this device was signed in until now. */
  show(session: SessionAnswer | null, expired?: boolean): void;
}

export function createJoin(onSignedIn: (session: SignedIn) => void): JoinScreen {
  const screen = el('join');
  const codeForm = byId('join-form', HTMLFormElement);
  const code = input('code');
  const codeSubmit = button('join-button');
  const codeError = el('join-error');
  /** The card that stands in place of the join code's. */
  const host = h('div', { class: 'access-host' });
  screen.append(host);
  /** The way that the card on show is for. Null until the app has said. */
  let shown: SignInWay | null = null;
  let isPublic = false;
  let setupKey = keys.setup;
  /** The error line of the card on show, if it has one. */
  let error: HTMLElement | null = codeError;
  let retry = 0;
  let stopCount: (() => void) | null = null;
  let busy = false;

  const unreachable = (): string => (isPublic ? UNREACHABLE_PUBLIC : UNREACHABLE);

  function hide(): void {
    window.clearTimeout(retry);
    stopCount?.();
    screen.hidden = true;
    host.replaceChildren();
    shown = null;
  }

  /** After a sign-in: the app says anew what this device may see. */
  async function proceed(): Promise<void> {
    show(await readSession());
  }

  async function send(body: object, submit: HTMLButtonElement, sending: string): Promise<Refused | null | 'unreachable'> {
    const word = submit.textContent;
    busy = true;
    submit.disabled = true;
    submit.textContent = sending;
    let answer: Refused | null | 'unreachable' = 'unreachable';
    try {
      answer = await post('/api/join', body);
    } catch {
      // Stays unreachable.
    }
    busy = false;
    submit.textContent = word;
    submit.disabled = false;
    return answer;
  }

  /** The app now wants another way than the card on show offers. */
  const isOtherWay = (answer: Refused): boolean => answer.error === 'other-way' || answer.error === 'use-https';

  async function join(value: string): Promise<void> {
    setText(codeError, '');
    const answer = await send({ code: value, remember: input('remember').checked }, codeSubmit, 'Joining…');
    if (answer === null) {
      code.value = '';
      announce('Joined.');
      await proceed();
      return;
    }
    if (answer !== 'unreachable' && isOtherWay(answer)) return proceed();
    if (answer === 'unreachable') setText(codeError, unreachable());
    else if (answer.status === 401) setText(codeError, 'That code is not right. Check the app window and try again.');
    else if (answer.status !== 429) setText(codeError, answer.error === 'busy' ? BUSY : unreachable());
    code.focus();
    code.select();
    if (answer !== 'unreachable' && answer.status === 429) {
      stopCount = lockOut(codeError, codeSubmit, (said) => setText(el('join-live'), said), answer.retryAfterSec);
    }
  }

  codeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy || codeSubmit.disabled) return;
    const value = code.value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) {
      setText(codeError, 'Enter all 6 digits.');
      code.focus();
      return;
    }
    void join(value);
  });

  const heading = (words: string): HTMLHeadingElement => h('h1', { tabindex: -1 }, words);

  function passwordCard(): void {
    const field = passwordField('Password', 'current-password');
    const problem = h('p', { class: 'error', role: 'alert', id: uid() });
    field.input.setAttribute('aria-describedby', problem.id);
    const live = h('p', { class: 'sr', 'aria-live': 'polite' });
    const remember = h('input', { type: 'checkbox' });
    remember.checked = true;
    const submit = h('button', { type: 'submit', class: 'primary' }, 'Sign in');
    const forgot = h('details', {}, h('summary', {}, 'Forgot the password?'),
      h('p', {}, 'On the computer that runs the app, stop the app and run it once with ',
        h('code', {}, '--reset-password'), '. On Windows you can use ', h('strong', {}, 'Reset DM password'),
        ' in the Start menu. Your maps are kept.'));
    const form = h('form', { class: 'access-card', novalidate: true }, heading('Sign in as DM'), userField(),
      field.box, showBox('Show password', [field.input]),
      h('label', { class: 'check' }, remember, ' Remember this device'), problem, submit, forgot, live);

    const wrong = (words: string): void => {
      setText(problem, words);
      field.input.setAttribute('aria-invalid', 'true');
      field.input.focus();
      field.input.select();
    };
    const signIn = async (): Promise<void> => {
      setText(problem, '');
      field.input.removeAttribute('aria-invalid');
      const password = field.input.value;
      const answer = await send({ password, remember: remember.checked }, submit, 'Signing in…');
      if (answer === null) {
        field.input.value = '';
        announce('Signed in.');
        await proceed();
        return;
      }
      if (answer !== 'unreachable' && isOtherWay(answer)) return proceed();
      if (answer !== 'unreachable' && answer.error === 'wrong-password') return wrong(WRONG_PASSWORD);
      field.input.focus();
      field.input.select();
      if (answer !== 'unreachable' && answer.status === 429) {
        stopCount = lockOut(problem, submit, (said) => setText(live, said), answer.retryAfterSec);
      } else {
        setText(problem, answer !== 'unreachable' && answer.error === 'busy' ? BUSY : unreachable());
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (busy || submit.disabled) return;
      if (field.input.value === '') {
        setText(problem, 'Enter your password.');
        field.input.focus();
      } else if (lengthOf(field.input.value) > PASSWORD_LIMITS.max) {
        // It cannot be right, and may be too large to send.
        wrong(WRONG_PASSWORD);
      } else {
        void signIn();
      }
    });
    host.replaceChildren(form);
    error = problem;
    field.input.focus();
  }

  function setupCard(key: string): void {
    const form = passwordForm({ mode: 'setup', key }, {
      done() {
        setupKey = null;
        announce('Password set.');
        void proceed();
      },
      refused() {
        void proceed(); // which says what became of the link
      },
    });
    host.replaceChildren(h('div', { class: 'access-card' }, heading('Choose your password'), form.element));
    error = null;
    form.first.focus();
  }

  function plainCard(words: string, line: string, publicUrl: string | null): void {
    const title = heading(words);
    const problem = h('p', { class: 'error', role: 'alert' });
    const link = publicUrl?.startsWith('https://') ? h('a', { class: 'access-link', href: publicUrl }, `Open ${publicUrl}`) : null;
    host.replaceChildren(h('div', { class: 'access-card' }, title, h('p', {}, line), link, problem));
    error = problem;
    (link ?? title).focus();
  }

  /** Puts up the card for this way. */
  function card(way: SignInWay, publicUrl: string | null): void {
    stopCount?.();
    stopCount = null;
    codeForm.hidden = way !== 'code';
    if (way === 'code') {
      host.replaceChildren();
      error = codeError;
      setText(codeError, '');
      code.focus();
    } else if (way === 'password') passwordCard();
    else if (way === 'https') plainCard('Sign in as DM', NOT_ENCRYPTED, publicUrl);
    else if (setupKey !== null) setupCard(setupKey);
    else plainCard('Setup is not finished', 'If you are the DM: open the setup link that the app prints when it starts.', null);
    shown = way;
  }

  /** Keeps asking while the app cannot be reached. */
  async function recheck(): Promise<void> {
    const session = await readSession();
    if (screen.hidden) return;
    if (session === null) retry = window.setTimeout(() => void recheck(), RETRY_MS);
    else show(session);
  }

  function show(session: SessionAnswer | null, expired = false): void {
    window.clearTimeout(retry);
    if (session?.signedIn) {
      setupKey = null;
      hide();
      onSignedIn(session);
      return;
    }
    const wasOpen = !screen.hidden;
    screen.hidden = false;
    if (session === null) {
      if (shown === null) {
        codeForm.hidden = false;
        host.replaceChildren();
        error = codeError;
        code.focus();
      }
      if (error) setText(error, unreachable());
      retry = window.setTimeout(() => void recheck(), RETRY_MS);
      return;
    }
    isPublic = session.isPublic;
    const { way, publicUrl } = session;
    const before = wasOpen ? shown : null;
    const isNew = !wasOpen || shown !== way;
    // What was typed on the card stays.
    if (isNew) card(way, publicUrl);
    else if (error?.textContent === unreachable()) setText(error, '');
    if (!error) return;
    if (setupKey !== null && way !== 'setup') {
      setupKey = null;
      setText(error, way === 'password' ? USED_LINK : DEAD_LINK);
    } else if ((before === 'code' || before === 'setup') && way === 'password') setText(error, PASSWORD_WAS_SET);
    else if (before === 'password' && way === 'code') setText(error, PASSWORD_REMOVED);
    else if (expired || (isNew && session.reason === 'expired')) {
      if (way === 'code') setText(error, EXPIRED);
      if (way === 'password') setText(error, EXPIRED_PASSWORD);
    }
  }

  return {
    show,
    async begin() {
      if (keys.key !== null) {
        // Posted whatever the session says, so that the key is used up.
        try {
          await post('/api/join', { key: keys.key, remember: true });
        } catch {
          // The session tells what to show.
        }
      }
      show(await readSession());
    },
  };
}
