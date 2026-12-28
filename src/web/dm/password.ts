/**
 * The DM password: the form that sets or changes it, and what Setup says of it, with the addresses and the
 * version that sit around that. See docs/design/phase-7-interface.md, part C.
 */
import { PASSWORD_LIMITS } from '../../shared/access.ts';
import type { AccessError, ConfirmRequest, Install, SessionAnswer } from '../../shared/access.ts';
import type { DmView } from '../../shared/protocol.ts';
import { announce, el, setText } from './dom.ts';
import { h, uid } from './panel-ui.ts';

export type SignedIn = Extract<SessionAnswer, { signedIn: true }>;

export const BUSY = 'The app is busy. Try again in a moment.';
export const DEAD_LINK = 'This setup link does not work any more. Restart the app to get a new one.';
export const USED_LINK = 'This setup link was already used. Sign in with your password.';
export const NOT_ENCRYPTED = 'This connection is not encrypted, so the password is not used here.';
export const CHANGED_ELSEWHERE = 'The password was changed on another device.';
export const PUBLIC_OFF = 'Not set. Your public address is off. Open the setup link that the app prints when it starts.';
const NOT_SAVED = 'The password was not saved. Check the free space on the computer that runs the app.';
const NOT_CONFIRMED = 'No answer from the app. Try again.';
const NO_ANSWER = 'No answer from the app. Reload this page to check the password.';

const UPDATE: Record<Install, string> = {
  installed: 'To update, close the app and run the installer again. Your data is kept.',
  docker: 'To update, run docker compose pull, then docker compose up -d. Your data is kept.',
  source: 'To update, see the README.',
};

export const lengthOf = (password: string): number => [...password.normalize('NFKC')].length;

export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {};
}

export interface Refused { status: number; error: unknown; retryAfterSec: number }

/** Null: the app took it. Rejects if no answer came. */
export async function post(path: string, body: object): Promise<Refused | null> {
  const response = await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (response.ok) return null;
  const answer = record(await response.json().catch(() => null));
  const wait = answer['retryAfterSec'];
  return { status: response.status, error: answer['error'], retryAfterSec: typeof wait === 'number' ? wait : 60 };
}

/**
 * After too many tries: counts down on the error line with the button off. The line is not live meanwhile;
 * `say` speaks at the start and at the end. Returns what stops the count, which also ends, silently, once the
 * line is no longer on the page.
 */
export function lockOut(
  error: HTMLElement, submit: HTMLButtonElement, say: (text: string) => void, seconds: number,
): () => void {
  let left = Math.max(1, Math.ceil(seconds));
  const show = (): void => setText(error, `Too many tries. Wait ${left} seconds.`);
  const stop = (): void => {
    window.clearInterval(timer);
    error.setAttribute('role', 'alert');
    setText(error, '');
    submit.disabled = false;
  };
  submit.disabled = true;
  error.removeAttribute('role');
  show();
  say(error.textContent ?? '');
  const timer = window.setInterval(() => {
    if (!error.isConnected) return stop();
    left -= 1;
    if (left > 0) return show();
    stop();
    say('You can try again.');
  }, 1000);
  return stop;
}

/** A field for a password, with its error line and a hint. */
export function passwordField(label: string, autocomplete: 'current-password' | 'new-password', hint = '') {
  const error = h('p', { class: 'error', id: uid() });
  const about = h('p', { class: 'hint', id: uid() }, hint);
  const input = h('input', {
    id: uid(), type: 'password', autocomplete, autocapitalize: 'off', spellcheck: 'false',
    'aria-describedby': `${about.id} ${error.id}`,
  });
  const box = h('div', { class: 'field' }, h('label', { for: input.id }, label), input, about, error);
  const fail = (text: string): void => {
    setText(error, text);
    if (text === '') input.removeAttribute('aria-invalid');
    else input.setAttribute('aria-invalid', 'true');
  };
  input.addEventListener('input', () => fail(''));
  return { box, input, fail };
}

/** For password managers, which want to know whose password it is. */
export function userField(): HTMLInputElement {
  const field = h('input', {
    class: 'sr', type: 'text', autocomplete: 'username', readonly: true, tabindex: -1, 'aria-hidden': 'true',
  });
  field.value = 'DM';
  return field;
}

export function showBox(text: string, inputs: readonly HTMLInputElement[]): HTMLLabelElement {
  const box = h('input', { type: 'checkbox' });
  box.addEventListener('change', () => {
    for (const input of inputs) input.type = box.checked ? 'text' : 'password';
  });
  return h('label', { class: 'check' }, box, ` ${text}`);
}

/** The request that is on its way, if any. A new cookie may come with its answer. */
let sending: Promise<unknown> = Promise.resolve();
export const passwordSettled = (): Promise<unknown> => sending;

export type FormKind = { mode: 'set' } | { mode: 'change' } | { mode: 'setup'; key: string };

export interface FormEvents {
  /** The password is saved, and there is a new cookie. Also when the form has been taken away meanwhile. */
  done(): void;
  /** What the form cannot put right by itself. */
  refused(error: Extract<AccessError, 'stale' | 'signed-out' | 'other-way'>): void;
  /** Cancel or Escape. Without it there is no Cancel. */
  cancel?(): void;
}

export interface PasswordForm { element: HTMLFormElement; first: HTMLInputElement }

/** A new form each time it is opened, so that nothing typed stays behind. */
export function passwordForm(kind: FormKind, events: FormEvents): PasswordForm {
  const current = kind.mode === 'change' ? passwordField('Current password', 'current-password') : null;
  const next = passwordField('New password', 'new-password',
    `At least ${PASSWORD_LIMITS.min} characters. A few words together work well.`);
  const again = passwordField('Type it again', 'new-password');
  const fields = [...(current ? [current] : []), next, again];
  // A setup link opens the public address, which is always https.
  const plain = kind.mode !== 'setup' && window.location.protocol === 'http:' && window.location.hostname !== 'localhost';
  const error = h('p', { class: 'error', role: 'alert', id: uid() });
  const word = kind.mode === 'change' ? 'Change password' : 'Set password';
  const submit = h('button', { type: 'submit', class: 'primary', 'aria-describedby': error.id }, word);
  const cancel = events.cancel ? h('button', { type: 'button' }, 'Cancel') : null;
  const form = h('form', { class: 'pw-form', novalidate: true }, userField(),
    ...fields.map((field) => field.box),
    showBox('Show passwords', fields.map((field) => field.input)),
    plain ? h('p', { class: 'hint' }, 'At home, this is not encrypted. Do not reuse a password from another site.') : null,
    h('p', { class: 'hint' }, 'Other DM devices will be signed out. Players are not affected.'),
    error, h('div', { class: 'row actions' }, cancel, submit));
  let busy = false;

  cancel?.addEventListener('click', () => events.cancel?.());
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !events.cancel || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy) events.cancel();
  });

  /** True if all is well. Otherwise the first wrong field has the focus. */
  function check(): boolean {
    const length = lengthOf(next.input.value);
    current?.fail(current.input.value === '' ? 'Enter a password.' : '');
    next.fail(length === 0 ? 'Enter a password.'
      : length < PASSWORD_LIMITS.min ? `Use at least ${PASSWORD_LIMITS.min} characters. This one has ${length}.`
        : length > PASSWORD_LIMITS.max ? `Use ${PASSWORD_LIMITS.max} characters or fewer.` : '');
    again.fail(again.input.value === '' ? 'Enter a password.'
      : again.input.value.normalize('NFKC') !== next.input.value.normalize('NFKC') ? 'The two passwords are not the same.'
        : '');
    const wrong = fields.find((field) => field.input.hasAttribute('aria-invalid'));
    wrong?.input.focus();
    return wrong === undefined;
  }

  function refuse({ error: reason, retryAfterSec }: Refused): void {
    if (reason === 'wrong-password' && current) {
      current.fail('That is not your current password.');
      current.input.focus();
      current.input.select();
    } else if (reason === 'bad-password') {
      // The length is checked here already, so by setup link this can only be the old home password.
      next.fail(kind.mode === 'setup' ? 'Choose a password you have not used at home before.'
        : 'Choose a different password.');
      next.input.focus();
    } else if (reason === 'stale' || reason === 'signed-out' || reason === 'other-way') {
      events.refused(reason);
    } else {
      setText(error, reason === 'busy' ? BUSY : reason === 'save-failed' ? NOT_SAVED
        : reason === 'use-https' ? NOT_ENCRYPTED : reason === 'wrong-key' ? DEAD_LINK
          : reason === 'locked' ? '' : NO_ANSWER);
      if (fields[0]?.input.isConnected) fields[0].input.focus();
      if (reason === 'locked') lockOut(error, submit, announce, retryAfterSec);
      // The key is dead, and nothing typed here can change that.
      if (reason === 'wrong-key') submit.disabled = true;
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy || submit.disabled) return;
    setText(error, '');
    if (!check()) return;
    busy = true;
    submit.disabled = true;
    if (cancel) cancel.disabled = true;
    submit.textContent = 'Saving…';
    const request = kind.mode === 'setup'
      ? post('/api/setup', { key: kind.key, next: next.input.value })
      : post('/api/password', { current: current?.input.value ?? null, next: next.input.value });
    const settled = request.then(
      (refused) => ({ refused }),
      () => ({ refused: { status: 0, error: null, retryAfterSec: 0 } }),
    );
    sending = settled;
    void settled.then(({ refused }) => {
      busy = false;
      submit.textContent = word;
      submit.disabled = false;
      if (cancel) cancel.disabled = false;
      if (refused) refuse(refused);
      else events.done();
    });
  });

  return { element: form, first: (current ?? next).input };
}

export interface ConfirmEvents {
  /** The app took the password. `sentAt`: by performance.now(), so that this page never counts longer than the app. */
  done(sentAt: number): void;
  /** What the form cannot put right by itself. */
  refused(error: 'stale' | 'signed-out'): void;
  /** Cancel or Escape. */
  cancel(): void;
}

/** The password once more, for `question`. A new form each time too. Once it is off the page it tells nothing. */
export function confirmForm(question: string, events: ConfirmEvents): PasswordForm {
  const about = h('p', { id: uid() }, question);
  const { box, input, fail } = passwordField('Password', 'current-password');
  const error = h('p', { class: 'error', role: 'alert', id: uid() });
  const submit = h('button', { type: 'submit', class: 'primary', 'aria-describedby': error.id }, 'Continue');
  const cancel = h('button', { type: 'button' }, 'Cancel');
  const form = h('form', { class: 'pw-form', novalidate: true, 'aria-labelledby': about.id }, about, userField(),
    box, showBox('Show password', [input]), error, h('div', { class: 'row actions' }, cancel, submit));
  let busy = false;

  cancel.addEventListener('click', () => events.cancel());
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy) events.cancel();
  });

  function refuse({ error: reason, retryAfterSec }: Refused): void {
    if (reason === 'stale' || reason === 'signed-out') return events.refused(reason);
    if (reason === 'wrong-password') fail('That is not your password.');
    else if (reason !== 'locked') setText(error, reason === 'busy' ? BUSY : reason === 'use-https' ? NOT_ENCRYPTED : NOT_CONFIRMED);
    input.focus();
    input.select();
    if (reason === 'locked') lockOut(error, submit, announce, retryAfterSec);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || submit.disabled) return;
    setText(error, '');
    if (input.value === '') {
      fail('Enter your password.');
      input.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    cancel.disabled = true;
    submit.textContent = 'Checking…';
    const sentAt = performance.now();
    const body: ConfirmRequest = { password: input.value };
    const refused = await post('/api/confirm', body).catch(() => ({ status: 0, error: null, retryAfterSec: 0 }));
    if (!form.isConnected) return;
    busy = false;
    submit.textContent = 'Continue';
    submit.disabled = false;
    cancel.disabled = false;
    if (refused) refuse(refused);
    else events.done(sentAt);
  });

  return { element: form, first: input };
}

export interface PasswordSection {
  update(session: SignedIn): void;
  view(view: Pick<DmView, 'tableCount'>): void;
  reset(): void;
}

/** Setup: the password where the join code line is, the addresses under Screens, and the version. */
export function createPasswordSection(o: {
  done(): void;
  refused(error: Parameters<FormEvents['refused']>[0]): void;
}): PasswordSection {
  const codeLine = el('join-code').closest('p');
  const host = el('password-setup');
  const state = h('p');
  const back = h('p', { class: 'hint pw-back' }, 'To go back to the join code, stop the app and run it once with --reset-password.');
  const open = h('button', { type: 'button', 'aria-expanded': 'false' });
  const place = h('div');
  const problem = h('p', { class: 'error', role: 'alert' });
  host.append(h('h3', {}, 'DM password'), state, open, back, place, problem);
  let has = false;
  const tableLine = h('p');
  const dmLine = h('p');
  el('addresses').append(tableLine, dmLine);
  let hasTable = false;

  function showLines(): void {
    // Until a table is connected, the list above says where to open it.
    tableLine.hidden = !hasTable || tableLine.textContent === '';
    dmLine.hidden = dmLine.textContent === '';
  }

  function close(returnFocus: boolean): void {
    place.replaceChildren();
    open.setAttribute('aria-expanded', 'false');
    if (returnFocus) open.focus();
  }

  open.addEventListener('click', () => {
    if (place.hasChildNodes()) return close(false);
    setText(problem, '');
    const change = has;
    const form = passwordForm({ mode: change ? 'change' : 'set' }, {
      done() {
        // Signed out meanwhile: there is nothing here to tell.
        if (!form.element.isConnected) return o.done();
        close(true);
        announce(change ? 'Password changed.' : 'Password set.');
        o.done();
      },
      refused(error) {
        close(true);
        setText(problem, CHANGED_ELSEWHERE);
        o.refused(error);
      },
      cancel: () => close(true),
    });
    place.replaceChildren(form.element);
    open.setAttribute('aria-expanded', 'true');
    form.first.focus();
  });

  return {
    update(session) {
      const { hasPassword, publicUrl, home, version, install } = session;
      if (has !== hasPassword) close(place.contains(document.activeElement));
      has = hasPassword;
      const off = !hasPassword && publicUrl !== null;
      host.hidden = false;
      if (codeLine) codeLine.hidden = hasPassword;
      setText(state, hasPassword ? 'Set. DM devices sign in with your password.'
        : off ? PUBLIC_OFF : 'Not set. DM devices use the join code.');
      setText(open, hasPassword ? 'Change password' : 'Set a password');
      open.hidden = off;
      if (off) close(false);
      back.hidden = !hasPassword;

      setText(tableLine, home ? `Table: ${home.table}` : '');
      // A password is not used over plain HTTP once the public address is in use.
      const dm = publicUrl !== null && hasPassword ? publicUrl : home?.dm;
      setText(dmLine, dm === undefined ? '' : `DM on another device: ${dm}`);
      showLines();

      el('version').hidden = version === '';
      el('version').replaceChildren(h('p', {}, `Version ${version}`), h('p', { class: 'hint' }, UPDATE[install]));
    },
    view({ tableCount }) {
      hasTable = tableCount > 0;
      showLines();
    },
    reset() {
      close(false);
      setText(problem, '');
    },
  };
}
