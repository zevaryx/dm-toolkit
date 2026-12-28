/** The welcome on a new install. See docs/design/phase-7-interface.md, part A. */
import type { DmView } from '../../shared/protocol.ts';
import { announce, el, setText } from './dom.ts';
import { h, uid } from './panel-ui.ts';
import { CHANGED_ELSEWHERE, passwordForm, post, PUBLIC_OFF } from './password.ts';
import type { FormEvents, SignedIn } from './password.ts';

const NO_NETWORK = 'No Wi-Fi or network found. Connect to Wi-Fi, then start the app again.';

export interface Welcome {
  isOpen(): boolean;
  open(): void;
  close(): void;
  update(session: SignedIn): void;
  view(view: DmView): void;
}

export function createWelcome(o: {
  done(): void;
  refused(error: Parameters<FormEvents['refused']>[0]): void;
}): Welcome {
  const host = el('welcome');
  const address = (value: string, alone = false): HTMLSpanElement =>
    h('span', { class: alone ? 'wc-address alone' : 'wc-address' }, value);
  const step = (title: string, ...children: HTMLElement[]) => h('section', {}, h('h2', {}, title), ...children);

  const heading = h('h1', { tabindex: -1 }, 'Welcome to D&D DM Toolkit');
  const tableText = h('p');
  const tableStatus = h('p', { class: 'wc-status', 'aria-live': 'polite' });
  const phoneText = h('p');
  const phone = step('Use your phone too (optional)', phoneText);
  const passwordText = h('p');
  const set = h('button', { type: 'button', 'aria-expanded': 'false' }, 'Set a password');
  const place = h('div');
  const problem = h('p', { class: 'error', role: 'alert' });
  const start = h('button', { type: 'button', class: 'primary', 'aria-describedby': uid() }, 'Start playing');
  const unsent = h('p', { class: 'error', role: 'alert', id: start.getAttribute('aria-describedby') ?? '' });
  host.append(h('div', { class: 'access-card' }, heading, h('p', {}, 'You can find all of this again in Setup.'),
    step('Show the table', tableText, tableStatus), phone,
    step('Add a password (optional)', passwordText, set, place, problem),
    start, unsent,
    h('p', { class: 'hint' }, 'Used this app before and your maps are missing? See "Move your data" in the install guide.')));

  let session: SignedIn | null = null;
  let code = '';

  function close(): void {
    place.replaceChildren();
    set.setAttribute('aria-expanded', 'false');
    setText(problem, '');
    setText(unsent, '');
    host.hidden = true;
    delete el('app').dataset['welcome'];
  }

  function closeForm(): void {
    place.replaceChildren();
    set.setAttribute('aria-expanded', 'false');
    set.focus();
  }

  set.addEventListener('click', () => {
    if (place.hasChildNodes()) return closeForm();
    setText(problem, '');
    const form = passwordForm({ mode: 'set' }, {
      done() {
        if (!form.element.isConnected) return o.done();
        closeForm();
        // The button goes once the app has said that there is a password.
        start.focus();
        announce('Password set.');
        o.done();
      },
      refused(error) {
        closeForm();
        setText(problem, CHANGED_ELSEWHERE);
        o.refused(error);
      },
      cancel: closeForm,
    });
    place.replaceChildren(form.element);
    set.setAttribute('aria-expanded', 'true');
    form.first.focus();
  });

  let busy = false;
  start.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    setText(unsent, '');
    let sent = false;
    try {
      sent = await post('/api/welcome', {}) === null;
    } catch {
      // Said below.
    }
    busy = false;
    if (!sent) return setText(unsent, 'Not sent. Try again.');
    close();
  });

  /** The lines that say where to go, which change with the password and with the join code. */
  function render(): void {
    if (!session) return;
    const { home, install, publicUrl, hasPassword } = session;
    const inUse = publicUrl !== null && hasPassword;
    const docker = home === null && install === 'docker';
    const table = home?.table ?? (docker ? 'http://SERVER-ADDRESS:3000/table' : null);
    const dm = home?.dm ?? (docker ? 'http://SERVER-ADDRESS:3000' : null);
    const tableLine = table === null ? [NO_NETWORK] : docker
      ? ['Open ', address(table), '. SERVER-ADDRESS is the home address of the computer running Docker.']
      : ['On the computer connected to your projector or TV, open this address in a web browser:', address(table, true)];
    const phoneLine = inUse ? ['Open ', address(publicUrl), ' and sign in with your password.']
      : dm === null ? []
        : ['Connect your phone to the same Wi-Fi. Open ', address(dm),
          ...(hasPassword ? [' and sign in with your password.'] : [' and enter the code ', address(code), '.'])];
    for (const [line, parts] of [[tableText, tableLine], [phoneText, phoneLine]] as const) {
      // Only when the words change, so that a selection is kept.
      const words = parts.map((part) => (typeof part === 'string' ? part : part.textContent)).join('');
      if (line.textContent !== words) line.replaceChildren(...parts);
    }
    phone.hidden = phoneLine.length === 0;
    const off = !hasPassword && publicUrl !== null;
    setText(passwordText, hasPassword ? 'Password set.'
      : off ? PUBLIC_OFF : 'Sign in with your own password instead of a new code each time.');
    set.hidden = hasPassword || off;
    if (set.hidden) place.replaceChildren();
  }

  return {
    isOpen: () => !host.hidden,
    open() {
      host.hidden = false;
      el('app').dataset['welcome'] = '';
      host.scrollTop = 0;
      heading.focus({ preventScroll: true });
    },
    close,
    update(next) {
      session = next;
      render();
    },
    view(view) {
      code = view.joinCode.replace(/^(\d{3})(\d{3})$/, '$1 $2');
      setText(tableStatus, view.tableCount === 0 ? 'Waiting for the table display.' : 'Table display connected.');
      render();
    },
  };
}
