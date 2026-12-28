/** The button that reads a character out of a PDF from D&D Beyond. */
import type { CharacterDraft } from '../../shared/character.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { announce, setText } from './dom.ts';
import { BUSY, errorLine, h, pressButton, STORAGE_FAILED, uid } from './panel-ui.ts';
import type { ButtonLook } from './panel-ui.ts';
import { SIGNED_OUT } from './upload.ts';

const MB = 1024 * 1024;
const HEADER = '%PDF-';
const READING = 'Reading the PDF…';
const NOT_A_PDF = 'This file is not a PDF.';
const DAMAGED = 'This PDF could not be opened. Export it again on D&D Beyond.';
const NOT_A_CHARACTER =
  'This does not look like a D&D Beyond character. Use Export to PDF there, or type the details here.';
const LOST = 'The PDF was not read. Try again.';
/** Sending 20 MB over slow Wi-Fi, and reading it. */
const GIVE_UP_MS = 180_000;

const tooLarge = (bytes: number): string =>
  `This file is ${Math.ceil(bytes / MB)} MB. The limit is ${LIMITS.pdfBytes / MB} MB.`;

/** Our own server answers, and has checked every field. */
const isDraft = (v: unknown): v is CharacterDraft => typeof v === 'object' && v !== null && 'abilities' in v;

function refusal(body: unknown, bytes: number): string {
  const error = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
  switch (error) {
    case 'not-a-pdf': return NOT_A_PDF;
    case 'too-large': return tooLarge(bytes);
    case 'damaged': return DAMAGED;
    case 'not-a-character': return NOT_A_CHARACTER;
    case 'save-failed': return STORAGE_FAILED;
    case 'busy': return BUSY;
    case 'signed-out': return SIGNED_OUT;
    default: return LOST;
  }
}

/** The draft, or what went wrong. */
async function readPdf(file: File, signal: AbortSignal): Promise<CharacterDraft | string> {
  try {
    const head = await file.slice(0, HEADER.length).text();
    if (head !== HEADER) return NOT_A_PDF;
    if (file.size > LIMITS.pdfBytes) return tooLarge(file.size);
    const response = await fetch('/api/characters/read', {
      method: 'POST', body: file, signal, headers: { 'Content-Type': 'application/octet-stream' },
    });
    const body: unknown = await response.json();
    if (!response.ok) return refusal(body, file.size);
    return typeof body === 'object' && body !== null && 'draft' in body && isDraft(body.draft) ? body.draft : LOST;
  } catch {
    return LOST;
  }
}

export interface PdfPicker {
  element: HTMLElement; button: HTMLButtonElement;
  /** Drops what is being read, and the last error. */
  reset(): void;
  /** Call when the connection may have changed. */
  update(): void;
}

/** The focus goes to the button after an error. After a draft it is for `onDraft`. `onStart`: a file was chosen. */
export function createPdfPicker(
  ctx: DmContext, text: string, look: ButtonLook, onDraft: (draft: CharacterDraft) => void, onStart: () => void = () => undefined,
): PdfPicker {
  const picker = h('input', {
    type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true', accept: 'application/pdf,.pdf',
  });
  const button = pressButton(text, look, () => {
    if (!reading) picker.click();
  });
  const hint = h('p', { class: 'pn-hint', id: uid() }, 'Up to 20 MB. The PDF is not kept.');
  button.setAttribute('aria-describedby', hint.id);
  const state = h('p', { class: 'ch-reading', role: 'status' });
  const problem = errorLine();
  let reading: AbortController | null = null;

  function update(): void {
    button.disabled = !ctx.live() && !reading;
    if (reading) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
    setText(state, reading ? READING : '');
  }
  function reset(): void {
    reading?.abort();
    reading = null;
    setText(problem, '');
    update();
  }

  picker.addEventListener('change', async () => {
    const [file] = picker.files ?? [];
    picker.value = ''; // so that the same file can be chosen again
    if (!file || reading) return;
    reset();
    const mine = new AbortController();
    reading = mine;
    onStart();
    update();
    announce(READING);
    const timer = window.setTimeout(() => mine.abort(), GIVE_UP_MS);
    const result = await readPdf(file, mine.signal);
    window.clearTimeout(timer);
    if (reading !== mine) return; // the DM went on without it
    reading = null;
    update();
    if (typeof result !== 'string') return onDraft(result);
    setText(problem, result);
    button.focus();
  });

  return { element: h('div', { class: 'ch-pdf' }, button, hint, state, problem, picker), button, reset, update };
}
