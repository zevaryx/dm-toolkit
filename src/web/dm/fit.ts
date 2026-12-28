/** The three table fit steps. The draft lives on the server; this only shows and edits it. */
import type { Command, CornerIndex, DmView, ErrorCode, FitDraft, Result } from '../../shared/protocol.ts';
import { buildPad } from '../common/pad.ts';
import { announce, ask, button, byId, el, input, setText } from './dom.ts';

const FINE_PX = 1;
const COARSE_PX = 20;
const BAD_SIZE = 'Enter a size between 10 and 100 inches.';
const ERRORS: Partial<Record<ErrorCode | 'lost', string>> = {
  'bad-size': BAD_SIZE,
  'corners-cross': 'Corners cannot cross.',
  'out-of-reach': 'The projector cannot reach farther. Go back and use a smaller rectangle.',
};
const NOT_SENT = 'Not sent. Try again.';

export type Ask = (cmd: Command) => Promise<Result | { ok: false; error: 'lost' }>;

export interface FitPanel {
  update(view: DmView, live: boolean): void;
}

const isCorner = (n: number): n is CornerIndex => n === 0 || n === 1 || n === 2 || n === 3;
const number = (field: HTMLInputElement): number => {
  const text = field.value.trim().replace(',', '.');
  return text === '' ? Number.NaN : Number(text);
};

/** To the nearest 1/8, as a tape measure reads it. */
export function inches(value: number): string {
  const eighths = Math.round(value * 8);
  const whole = Math.floor(eighths / 8);
  let top = eighths % 8;
  let bottom = 8;
  while (top !== 0 && top % 2 === 0) {
    top /= 2;
    bottom /= 2;
  }
  return top === 0 ? String(whole) : `${whole} ${top}/${bottom}`;
}

export function createFit(send: Ask, onSaved: () => void): FitPanel {
  const width = input('width');
  const height = input('height');
  const across = input('across');
  const down = input('down');
  let draft: FitDraft | null = null;
  let shownStep = 0;
  let usable = false;
  let coarse = false;
  let nudging = false;

  async function run(cmd: Command, errorId: string): Promise<boolean> {
    const result = await send(cmd);
    const text = result.ok ? '' : (ERRORS[result.error] ?? NOT_SENT);
    setText(el(errorId), text);
    return result.ok;
  }

  async function nudge(dx: number, dy: number, size: number): Promise<void> {
    // One at a time, so a held button never outruns the connection.
    if (!draft || !usable || nudging) return;
    nudging = true;
    await run({ name: 'fit.nudge', corner: draft.selected, dx: dx * size, dy: dy * size }, 'corner-error');
    nudging = false;
  }

  function select(corner: CornerIndex): void {
    if (!draft || !usable) return;
    // Remembered at once, so an arrow pressed before the next view moves this corner.
    draft = { ...draft, selected: corner };
    void run({ name: 'fit.select', corner }, 'corner-error');
  }

  const padButtons = buildPad(el('corner-pad'), (dx, dy) => {
    void nudge(dx, dy, coarse ? COARSE_PX : FINE_PX);
  }, { repeat: true });

  const cornerButtons = [...el('corner-buttons').querySelectorAll('button')];
  for (const b of cornerButtons) {
    const index = Number(b.dataset['corner']);
    if (isCorner(index)) b.addEventListener('click', () => select(index));
  }

  function setCoarse(value: boolean): void {
    coarse = value;
    button('step-fine').setAttribute('aria-pressed', String(!value));
    button('step-coarse').setAttribute('aria-pressed', String(value));
  }
  button('step-fine').addEventListener('click', () => setCoarse(false));
  button('step-coarse').addEventListener('click', () => setCoarse(true));

  document.addEventListener('keydown', (e) => {
    if (draft?.step !== 2 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (byId('confirm', HTMLDialogElement).open) return;
    const corner = Number(e.key) - 1;
    if (isCorner(corner)) {
      select(corner);
      return;
    }
    const delta = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    }[e.key];
    if (!delta) return;
    e.preventDefault();
    const [dx = 0, dy = 0] = delta;
    void nudge(dx, dy, e.shiftKey ? COARSE_PX : FINE_PX);
  });

  function diagonalHint(): void {
    const d = Math.hypot(number(width), number(height));
    setText(el('diagonal'), Number.isFinite(d) && d > 0
      ? `Check it is square: both diagonals should measure ${inches(d)} in.` : '');
  }
  width.addEventListener('input', diagonalHint);
  height.addEventListener('input', diagonalHint);

  byId('size-form', HTMLFormElement).addEventListener('submit', (e) => {
    e.preventDefault();
    const widthIn = number(width);
    const heightIn = number(height);
    const ok = (n: number): boolean => n >= 10 && n <= 100;
    if (!ok(widthIn) || !ok(heightIn)) {
      setText(el('size-error'), BAD_SIZE);
      (ok(widthIn) ? height : width).focus();
      return;
    }
    void run({ name: 'fit.size', widthIn, heightIn }, 'size-error');
  });

  button('back-1').addEventListener('click', () => void run({ name: 'fit.step', step: 1 }, 'corner-error'));
  button('to-3').addEventListener('click', () => void run({ name: 'fit.step', step: 3 }, 'corner-error'));
  button('back-2').addEventListener('click', () => void run({ name: 'fit.step', step: 2 }, 'save-error'));
  button('reset').addEventListener('click', async () => {
    if (await ask('Reset all 4 corners?', 'Keep', 'Reset')) {
      await run({ name: 'fit.reset' }, 'corner-error');
    }
  });

  button('wrong').addEventListener('click', () => {
    const form = byId('rescale-form', HTMLFormElement);
    form.hidden = !form.hidden;
    button('wrong').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) across.focus();
  });
  byId('rescale-form', HTMLFormElement).addEventListener('submit', async (e) => {
    e.preventDefault();
    const acrossIn = number(across);
    const downIn = number(down);
    const ok = (n: number): boolean => n >= 8 && n <= 12;
    if (!ok(acrossIn) || !ok(downIn)) {
      setText(el('rescale-error'), 'Enter a measurement between 8 and 12 inches.');
      (ok(acrossIn) ? down : across).focus();
      return;
    }
    if (await run({ name: 'fit.rescale', acrossIn, downIn }, 'rescale-error')) {
      // The correction builds on the last one, so old measurements must not be used twice.
      across.value = '';
      down.value = '';
      setText(el('adjusted'), 'Adjusted. Measure again.');
      announce('Adjusted. Measure again.');
    }
  });
  el('rescale-form').addEventListener('input', () => setText(el('adjusted'), ''));

  button('save').addEventListener('click', async () => {
    button('save').disabled = true;
    const result = await send({ name: 'fit.save' });
    button('save').disabled = !usable;
    if (result.ok) onSaved();
    else setText(el('save-error'), 'Could not save. Your changes are still here. Try again.');
  });

  for (const b of el('fit').querySelectorAll<HTMLButtonElement>('button.cancel')) {
    b.addEventListener('click', async () => {
      if (await ask('Discard changes?', 'Keep editing', 'Discard')) {
        await send({ name: 'fit.cancel' });
      }
    });
  }

  function enter(step: 1 | 2 | 3, from: FitDraft): void {
    for (const n of [1, 2, 3]) el(`fit-${n}`).hidden = n !== step;
    for (const id of ['size-error', 'corner-error', 'rescale-error', 'save-error', 'adjusted']) setText(el(id), '');
    if (step === 1) {
      width.value = String(from.widthIn);
      height.value = String(from.heightIn);
      diagonalHint();
    }
    if (step === 3) {
      across.value = '';
      down.value = '';
      byId('rescale-form', HTMLFormElement).hidden = true;
      button('wrong').setAttribute('aria-expanded', 'false');
    }
    el(`fit-${step}-title`).focus();
  }

  return {
    update(view, live) {
      draft = view.activity.kind === 'fit' ? view.activity.draft : null;
      el('fit').hidden = draft === null;
      if (!draft) {
        if (shownStep === 0) return;
        shownStep = 0;
        // A question about the fit that has just ended elsewhere.
        const dialog = byId('confirm', HTMLDialogElement);
        if (dialog.open) dialog.close();
        return;
      }
      usable = live && view.tableCount === 1;
      // Offline first: the table count is then only what was last heard.
      const waiting = !live ? 'Not connected. Trying again.'
        : view.tableCount === 0 ? 'Table display disconnected. Waiting…'
        : view.tableCount > 1 ? 'Two table displays are open. Close one.' : '';
      el('fit-waiting').hidden = waiting === '';
      setText(el('fit-waiting'), waiting);
      for (const control of el('fit').querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
        // Cancel stays usable without a table: the server accepts it and the DM is not stuck.
        control.disabled = control.classList.contains('cancel') ? !live : !usable;
      }
      for (const b of padButtons) b.disabled = !usable;
      for (const b of cornerButtons) {
        b.setAttribute('aria-pressed', String(Number(b.dataset['corner']) === draft.selected));
      }
      if (draft.step !== shownStep) {
        shownStep = draft.step;
        enter(draft.step, draft);
      }
    },
  };
}
