/** Adding a handout, and the screen of one handout with its preview. */
import type { Size } from '../../shared/camera.ts';
import { minLetterPx, pictureBox, textPlaces } from '../../shared/handout-box.ts';
import type { Box, TextPlace } from '../../shared/handout-box.ts';
import { cleanName, cleanText } from '../../shared/parse.ts';
import { INFO_LIMITS } from '../../shared/protocol.ts';
import type { DmView, HandoutInfo, QuarterTurn, ScreenCorner } from '../../shared/protocol.ts';
import { fitText } from '../common/fit-text.ts';
import { backupTime } from './campaign-panel.ts';
import type { DmContext } from './context.ts';
import { announce, ask, setText } from './dom.ts';
import { MISSING, showBlocked, showOrHide } from './handout-bar.ts';
import type { HandoutStore } from './handouts.ts';
import { limitText } from './notes.ts';
import {
  choice, errorLine, errorText, h, icon, isOnScreen, oneAtATime, pressButton, screenTitle, textField, tidy, uid,
} from './panel-ui.ts';
import { scenesWithHandout } from './scene-words.ts';
import { checkFile, nameFromFile, NO_NAME, startHandoutUpload, TOO_MANY_HANDOUTS } from './upload.ts';
import type { HandoutUpload } from './upload.ts';

export { TOO_MANY_HANDOUTS };

const TOO_LONG = 'Too long to read at the table. Shorten it or make two handouts.';
const NO_TEXT = 'Enter a text.';
const PREPARING = 'Preparing the picture…';
const CHANGED = 'This handout was changed on another device.';
const DELETED = 'This handout was deleted.';
const HD: Size = { w: 1920, h: 1080 };

/** The table's screen in CSS pixels, or an HD one while there is no table. */
function tableScreen(view: DmView | null): Size {
  const screen = view?.table?.screen;
  if (screen) return { w: screen.w / screen.dpr, h: screen.h / screen.dpr };
  return view?.activity.kind === 'fit' ? view.activity.draft.screen : HD;
}
const videoCorner = (view: DmView | null): ScreenCorner | null =>
  (view?.sound.video?.onTable ? view.sound.video.corner : null);

/** Where text is measured: the size of the table's screen, out of sight and whatever tab is open. */
let measurer: HTMLElement | null = null;
function measured(view: DmView | null, text: string): { size: number; places: readonly TextPlace[]; long: boolean } {
  if (!measurer) {
    measurer = h('div', { class: 'ho-measure', 'aria-hidden': 'true' });
    document.body.append(measurer);
  }
  const screen = tableScreen(view);
  const places = textPlaces(screen, videoCorner(view), view?.textBothSides ?? true);
  const size = fitText(measurer, text, places[0].box);
  return { size, places, long: text !== '' && size < minLetterPx(screen) };
}

type Content =
  | { kind: 'text'; text: string }
  | { kind: 'picture'; url: string; w: number; h: number; turn: QuarterTurn }
  | null;

function place(element: HTMLElement, { left, top, w, h: height }: Box): void {
  Object.assign(element.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${height}px` });
}

/** The table's light as a small black screen, with the handout as it will lie there. */
function createPreview(): { element: HTMLElement; set(view: DmView, content: Content): void } {
  const stage = h('div', { class: 'ho-stage' });
  const screen = h('div', { class: 'ho-screen' }, stage);
  const element = h('div', { class: 'ho-preview', role: 'img', 'aria-label': 'Preview of the table' },
    h('span', { class: 'ho-top' }, 'TOP'), screen);
  let width = 1;
  const scale = (): void => {
    if (screen.clientWidth > 0) stage.style.transform = `scale(${screen.clientWidth / width})`;
  };
  new ResizeObserver(scale).observe(screen);
  let drawn = '';
  return {
    element,
    set(view, content) {
      const size = tableScreen(view);
      const corner = videoCorner(view);
      const key = JSON.stringify([size, corner, content, view.textBothSides]);
      if (key === drawn) return;
      drawn = key;
      width = size.w;
      Object.assign(stage.style, { width: `${size.w}px`, height: `${size.h}px` });
      screen.style.aspectRatio = `${size.w} / ${size.h}`;
      stage.replaceChildren();
      if (content?.kind === 'text') {
        const { size: letters, places } = measured(view, content.text);
        for (const { box, isTurned } of places) {
          const words = h('div', { dir: 'auto' });
          words.textContent = content.text;
          const holder = h('div', { class: isTurned ? 'ho-words ho-turned' : 'ho-words' }, words);
          place(holder, box);
          holder.style.fontSize = `${letters}px`;
          stage.append(holder);
        }
      } else if (content) {
        const box = pictureBox(size, content, content.turn, corner);
        const image = h('img', { alt: '', draggable: 'false' });
        image.src = content.url;
        // It is turned about its middle, so for a quarter turn its sides are the box's the other way round.
        const sideways = content.turn === 90 || content.turn === 270;
        const own = sideways ? { w: box.h, h: box.w } : box;
        place(image, { left: box.left + (box.w - own.w) / 2, top: box.top + (box.h - own.h) / 2, w: own.w, h: own.h });
        image.style.transform = `rotate(${content.turn}deg)`;
        stage.append(image);
      }
      scale();
    },
  };
}

interface TextArea { box: HTMLElement; input: HTMLTextAreaElement; fail(text: string): void }

function textArea(): TextArea {
  const error = errorLine();
  const input = h('textarea', { id: uid(), rows: 6, dir: 'auto', 'aria-describedby': error.id });
  const box = h('div', { class: 'pn-field' }, h('label', { for: input.id }, 'Text'), input, error);
  limitText(input, INFO_LIMITS.handoutText);
  return {
    box,
    input,
    fail(text) {
      setText(error, text);
      if (text === '') input.removeAttribute('aria-invalid');
      else input.setAttribute('aria-invalid', 'true');
    },
  };
}

const nameOf = (value: string): string | null => cleanName(tidy(value), INFO_LIMITS.handoutName);
const bodyOf = (value: string): string => cleanText(value, INFO_LIMITS.handoutText) ?? '';

// ---- Adding

export function createAddHandout(ctx: DmContext, o: {
  isFull(): boolean; back(): void; added(handoutId: string, name: string): void;
}): {
  element: HTMLElement; open(): void; update(): void;
  /** Something was chosen or typed and not added. */
  unsaved(): boolean;
} {
  const title = screenTitle('Add handout', 'Handouts', () => o.back());
  const kind = choice<'picture' | 'text'>('Kind',
    [{ value: 'picture', text: 'Picture' }, { value: 'text', text: 'Text' }], 'pn-segments', () => {
      setText(problem, '');
      update();
    });
  const problem = errorLine();

  // Picture
  const accept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
  const picker = h('input', { type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true', accept });
  const camera = h('input', {
    type: 'file', class: 'pn-file', tabindex: -1, 'aria-hidden': 'true', accept: 'image/*', capture: 'environment',
  });
  const pick = pressButton('Choose a picture', { icon: 'upload', look: 'primary' }, () => picker.click());
  const photo = pressButton('Take a photo', { icon: 'camera' }, () => camera.click());
  const hasCamera = window.matchMedia('(pointer: coarse)');
  const pickHint = h('p', { class: 'pn-hint', id: uid() }, 'PNG, JPEG or WebP, up to 30 MB.');
  pick.setAttribute('aria-describedby', pickHint.id);
  const pickBox = h('div', { class: 'ho-pick' }, pick, pickHint, photo);

  const thumb = h('img', { class: 'ho-chosen', alt: 'The chosen picture' });
  const pictureName = textField('Name', 'Only you see this.', {}, INFO_LIMITS.handoutName);
  const upload = pressButton('Add', { look: 'primary', submit: true });
  const fileActions = h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => {
    clearFile();
    setText(problem, '');
    update();
    pick.focus();
  }), upload);
  const stage = h('p', { class: 'pn-progress-text' });
  const bar = h('progress', { max: 100, 'aria-label': 'Upload' });
  const cancelUpload = pressButton('Cancel', {}, () => sending?.cancel());
  const progress = h('div', { class: 'pn-progress' }, stage, bar, h('div', { class: 'pn-actions' }, cancelUpload));
  const fileForm = h('form', { novalidate: true, class: 'pn-card' }, thumb, pictureName.box, fileActions, progress);
  const pictureBoxes = h('div', {}, pickBox, fileForm, picker, camera);

  let file: File | null = null;
  let sending: HandoutUpload | null = null;

  function clearFile(): void {
    file = null;
    if (thumb.src.startsWith('blob:')) URL.revokeObjectURL(thumb.src);
    thumb.removeAttribute('src');
  }

  for (const input of [picker, camera]) {
    input.addEventListener('change', async () => {
      const [chosen] = input.files ?? [];
      input.value = ''; // so that the same file can be chosen again
      if (!chosen || sending) return;
      clearFile();
      setText(problem, '');
      const wrong = o.isFull() ? TOO_MANY_HANDOUTS : await checkFile(chosen);
      if (wrong) {
        setText(problem, wrong);
        update();
        pick.focus();
        return;
      }
      file = chosen;
      thumb.src = URL.createObjectURL(chosen);
      const taken = `Photo ${backupTime(new Date().toISOString())}`;
      pictureName.input.value = input === camera ? taken : nameFromFile(chosen.name, INFO_LIMITS.handoutName, taken);
      pictureName.fail('');
      update();
      pictureName.input.focus();
    });
  }

  fileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!file || sending || !ctx.live()) return;
    const name = nameOf(pictureName.input.value);
    if (name === null) {
      pictureName.fail(NO_NAME);
      pictureName.input.focus();
      return;
    }
    setText(problem, '');
    const percent = (done: number): void => {
      bar.value = done;
      setText(stage, `Uploading… ${done}%`);
    };
    percent(0);
    sending = startHandoutUpload(file, name, percent, () => {
      bar.removeAttribute('value');
      setText(stage, PREPARING);
      announce(PREPARING);
    });
    announce('Uploading…');
    update();
    cancelUpload.focus();
    const end = await sending.end;
    const hadFocus = document.activeElement === cancelUpload;
    sending = null;
    if (end.kind === 'done') {
      clearFile();
      update();
      o.added(end.id, name);
      return;
    }
    if (end.kind === 'failed') setText(problem, end.text);
    else announce('Upload cancelled.');
    update();
    if (hadFocus) upload.focus();
  });

  // Text
  const textName = textField('Name', 'Only you see this.', {}, INFO_LIMITS.handoutName);
  const body = textArea();
  const addText = pressButton('Add', { look: 'primary', submit: true });
  const textForm = h('form', { novalidate: true }, textName.box, body.box,
    h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => {
      clearText();
      o.back();
    }), addText));
  function clearText(): void {
    textName.input.value = '';
    textName.fail('');
    body.input.value = '';
    body.fail('');
  }
  body.input.addEventListener('input', () => {
    body.fail('');
    update();
  });
  const submitText = oneAtATime(async () => {
    const name = nameOf(textName.input.value);
    const words = bodyOf(body.input.value);
    if (name === null) {
      textName.fail(NO_NAME);
      textName.input.focus();
      return;
    }
    if (words === '' || measured(ctx.view(), words).long) {
      body.fail(words === '' ? NO_TEXT : TOO_LONG);
      body.input.focus();
      return;
    }
    if (o.isFull()) {
      setText(problem, TOO_MANY_HANDOUTS);
      return;
    }
    if (!ctx.live()) return;
    setText(problem, '');
    const result = await ctx.send({ name: 'handout.text', text: name, body: words });
    if (!result.ok) {
      setText(problem, errorText(result.error, { limit: TOO_MANY_HANDOUTS, 'bad-name': NO_NAME }));
      return;
    }
    clearText();
    if (result.id !== undefined) o.added(result.id, name);
  });
  textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitText();
  });

  const element = h('div', {}, title.element, kind.element, problem, pictureBoxes, textForm);

  function update(): void {
    const isText = kind.value() === 'text';
    textForm.hidden = !isText;
    pictureBoxes.hidden = isText;
    pickBox.hidden = file !== null;
    photo.hidden = !hasCamera.matches;
    fileForm.hidden = file === null;
    pictureName.input.readOnly = sending !== null;
    fileActions.hidden = sending !== null;
    progress.hidden = sending === null;
    upload.disabled = !ctx.live();
    const long = measured(ctx.view(), bodyOf(body.input.value)).long;
    if (long) body.fail(TOO_LONG);
    else if (body.input.getAttribute('aria-invalid') !== null && bodyOf(body.input.value) !== '') body.fail('');
    addText.disabled = !ctx.live() || long;
  }

  return {
    element,
    unsaved: () => file !== null || textName.input.value.trim() !== '' || body.input.value.trim() !== '',
    open() {
      setText(problem, '');
      update();
      title.heading.focus();
    },
    update() {
      if (!element.hidden) update();
    },
  };
}

// ---- One handout

/** What was typed for a handout that is not on the screen, and not saved. */
interface Draft { saved: HandoutInfo; conflict: HandoutInfo | null; name: string; body: string }

export function createHandoutPage(ctx: DmContext, store: HandoutStore, o: {
  back(handoutId: string): void; deleted(name: string): void;
}): {
  element: HTMLElement; open(handoutId: string): void; focus(): void; update(): void;
  /** Drops everything that was typed. */
  forget(): void;
  /** Something typed for a handout that still exists is not saved. */
  unsaved(): boolean;
} {
  let id = '';
  const drafts = new Map<string, Draft>();
  /** What the server last said, which the fields started from. Null until the list has it. */
  let saved: HandoutInfo | null = null;
  /** The other device's text, while this one has typed something else. */
  let conflict: HandoutInfo | null = null;
  /** A turn that has not been answered yet, so that presses add up. */
  let turning: QuarterTurn | null = null;
  let turns = 0;

  const title = screenTitle('Handout', 'Handouts', () => o.back(id));
  const gone = h('p', { class: 'pn-warning' });
  const loading = h('p', { class: 'pn-empty' }, 'Loading handouts…');
  const failed = h('div', { class: 'pn-empty' }, h('p', {}, 'The handouts did not load.'),
    pressButton('Try again', { icon: 'again' }, () => store.load(true)));
  const preview = createPreview();
  const problem = errorLine();
  const missing = h('p', { class: 'pn-warning', id: uid() }, icon('warn'), MISSING);
  const blocked = h('p', { class: 'pn-hint', id: uid() });
  const toggle = pressButton('Show at table', { icon: 'screen', look: 'primary' }, oneAtATime(async () => {
    setText(problem, '');
    setText(problem, await showOrHide(ctx, id, ctx.view()?.handouts.up?.id === id));
  }));
  toggle.classList.add('ho-main');
  const turn = pressButton('Turn', { icon: 'turn' }, async () => {
    if (!saved || !ctx.live()) return;
    const from = turning ?? saved.turn;
    turning = from === 0 ? 90 : from === 90 ? 180 : from === 180 ? 270 : 0;
    turns += 1;
    setText(problem, '');
    update();
    const result = await ctx.send({ name: 'handout.turn', handoutId: id, turn: turning });
    turns -= 1;
    if (!result.ok) {
      turning = null;
      setText(problem, errorText(result.error));
    }
    update();
  });
  const turnBox = h('div', { class: 'ho-turn' }, turn, h('p', { class: 'pn-hint' }, 'Turn it to face someone.'));
  const pictureHint = h('p', { class: 'pn-hint' },
    'Small writing may be hard to read at the table. Add it as a text instead.');

  const name = textField('Name', 'Only you see this.', {}, INFO_LIMITS.handoutName);
  const body = textArea();
  const atTable = h('p', { class: 'pn-hint' }, 'It is at the table. Saving changes it there.');
  const state = h('p', { class: 'pn-hint ho-saved', role: 'status' });
  const save = pressButton('Save', { icon: 'save', look: 'primary', submit: true });
  const useTheirs = pressButton('Use that one', {}, () => {
    if (!conflict) return;
    fill(conflict);
    body.input.focus();
    update();
  });
  const keepMine = pressButton('Keep mine', {}, () => {
    if (!conflict) return;
    saved = conflict;
    conflict = null;
    body.input.focus();
    submit();
    update();
  });
  const clash = h('div', { class: 'pn-warning nt-clash' }, h('p', {}, CHANGED),
    h('div', { class: 'pn-actions' }, useTheirs, keepMine));
  const form = h('form', { novalidate: true }, name.box, body.box, atTable, clash,
    h('div', { class: 'pn-actions' }, state, save));
  for (const input of [name.input, body.input]) {
    input.addEventListener('input', () => {
      setText(state, '');
      if (input === body.input) body.fail('');
      update();
    });
  }

  const remove = pressButton('Delete', { icon: 'remove', look: 'danger' }, oneAtATime(async () => {
    if (!saved) return;
    const { name: was } = saved;
    const handoutId = id;
    const up = ctx.view()?.handouts.up?.id === handoutId;
    const inScenes = scenesWithHandout(ctx.view(), handoutId);
    const question = `Delete "${was}"? This cannot be undone.${up ? ' It is at the table now and will be taken down.' : ''}`
      + `${inScenes && ` ${inScenes}`}`;
    if (!(await ask(question, 'Keep', 'Delete'))) return;
    const result = await ctx.send({ name: 'handout.delete', handoutId });
    if (!result.ok && result.error !== 'unknown-handout') {
      setText(problem, errorText(result.error));
      return;
    }
    store.load(true);
    drafts.delete(handoutId);
    // Another one may have been opened since.
    if (id === handoutId) {
      saved = null;
      id = '';
    }
    o.deleted(was);
  }));

  const content = h('div', { class: 'ho-page' }, preview.element, toggle, blocked, missing, problem, turnBox,
    pictureHint, form, h('div', { class: 'pn-end ho-end' }, remove));
  const element = h('div', {}, title.element, gone, failed, loading, content);

  const nameChanged = (): boolean => saved !== null && tidy(name.input.value) !== saved.name;
  const bodyChanged = (): boolean => !!saved?.text && bodyOf(body.input.value) !== saved.text.body;
  const isUnsaved = (): boolean => nameChanged() || bodyChanged();

  function fill(from: HandoutInfo): void {
    saved = from;
    conflict = null;
    name.input.value = from.name;
    name.fail('');
    body.input.value = from.text?.body ?? '';
    body.fail('');
  }

  /** Leaves this handout. What was typed and not saved is kept for when it is opened again. */
  function keep(): void {
    if (saved && isUnsaved()) drafts.set(id, { saved, conflict, name: name.input.value, body: body.input.value });
    saved = null;
    conflict = null;
    turning = null;
    followed = null;
    name.input.value = '';
    body.input.value = '';
  }
  function restore(): void {
    const draft = drafts.get(id);
    if (!draft) return;
    drafts.delete(id);
    fill(draft.saved);
    conflict = draft.conflict;
    name.input.value = draft.name;
    body.input.value = draft.body;
  }
  /** A save was answered after its handout had left the screen. */
  function settle(handoutId: string, newName: string, words: string | null): void {
    const draft = drafts.get(handoutId);
    if (!draft) return;
    const { text } = draft.saved;
    // The new version comes with the list, once it is opened again.
    draft.saved = { ...draft.saved, name: newName, text: text && words !== null ? { ...text, body: words } : text };
    if (tidy(draft.name) === newName && (words === null || bodyOf(draft.body) === words)) drafts.delete(handoutId);
  }

  /** Takes what has changed elsewhere into the fields that were not typed in. */
  function follow(now: HandoutInfo): void {
    if (!saved) {
      fill(now);
      return;
    }
    const keepBody = bodyChanged();
    if (!nameChanged()) name.input.value = now.name;
    // What the server has may be what was typed here, saved by a try whose answer was lost.
    const isMine = now.text?.body === bodyOf(body.input.value);
    if (keepBody && !isMine && now.text && saved.text && now.text.body !== saved.text.body) {
      // The base stays, so that Save cannot go over a text that was not seen.
      conflict = now;
      saved = { ...now, text: saved.text };
      return;
    }
    if (!keepBody) body.input.value = now.text?.body ?? '';
    saved = now;
    conflict = null;
  }

  const submit = oneAtATime(async () => {
    if (!saved || !ctx.live()) return;
    const newName = nameOf(name.input.value);
    const words = saved.text ? bodyOf(body.input.value) : null;
    if (newName === null) {
      name.fail(NO_NAME);
      name.input.focus();
      return;
    }
    if (words !== null && (words === '' || measured(ctx.view(), words).long)) {
      body.fail(words === '' ? NO_TEXT : TOO_LONG);
      body.input.focus();
      return;
    }
    setText(problem, '');
    const handoutId = id;
    const result = await ctx.send({
      name: 'handout.edit', handoutId, text: newName, body: words, base: saved.text?.version ?? null,
    });
    if (handoutId !== id) {
      if (result.ok) settle(handoutId, newName, words);
      return;
    }
    if (!result.ok) {
      if (result.error === 'stale') store.load(true);
      setText(problem, result.error === 'stale' ? CHANGED : errorText(result.error, { 'bad-name': NO_NAME }));
      return;
    }
    setText(state, 'Saved.');
    // The new version arrives with the list. Until then the fields are what is saved.
    if (saved) {
      saved = { ...saved, name: newName, text: saved.text && words !== null ? { ...saved.text, body: words } : saved.text };
      name.input.value = newName;
    }
    store.load(true);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });

  /** The list's copy that was followed last, so that an old one does not undo what was just saved. */
  let followed: HandoutInfo | null = null;

  function update(): void {
    const view = ctx.view();
    if (!view || element.hidden || id === '') return;
    const now = store.get(id);
    if (now && now !== followed) {
      followed = now;
      follow(now);
      // Once every press is answered, the list says how it lies.
      if (turns === 0) turning = null;
    }
    const isGone = saved !== null && store.all() !== null && !now;
    content.hidden = saved === null;
    loading.hidden = saved !== null || store.failed();
    failed.hidden = saved !== null || !store.failed();
    gone.hidden = !isGone;
    setText(gone, isGone ? DELETED : '');
    if (!saved) return;

    const live = ctx.live() && !isGone;
    const up = view.handouts.up?.id === id;
    const { picture } = saved;
    const isMissing = picture?.missing === true;
    const words = bodyOf(body.input.value);
    setText(title.heading, saved.name);
    preview.set(view, saved.text ? { kind: 'text', text: words }
      : picture && !isMissing
        ? { kind: 'picture', url: picture.pictureUrl, w: picture.widthPx, h: picture.heightPx, turn: turning ?? saved.turn }
        : null);
    setText(toggle.lastElementChild ?? toggle, up ? 'Take down' : 'Show at table');
    toggle.setAttribute('aria-label', `${up ? 'Take down' : 'Show at table'}: ${saved.name}`);
    const why = up ? '' : showBlocked(view);
    setText(blocked, why);
    missing.hidden = !isMissing;
    toggle.disabled = !live || why !== '' || (!up && isMissing);
    const reason = why !== '' ? blocked : !up && isMissing ? missing : null;
    if (reason) toggle.setAttribute('aria-describedby', reason.id);
    else toggle.removeAttribute('aria-describedby');
    turnBox.hidden = picture === null || isMissing;
    turn.disabled = !live;
    pictureHint.hidden = picture === null;
    body.box.hidden = saved.text === null;
    atTable.hidden = !up;
    clash.hidden = conflict === null;
    const long = saved.text !== null && measured(view, words).long;
    if (long) body.fail(TOO_LONG);
    else if (body.input.getAttribute('aria-invalid') !== null && words !== '') body.fail(''); // the table has changed
    save.disabled = !live || long || conflict !== null;
    useTheirs.disabled = !live;
    keepMine.disabled = !live;
    remove.disabled = !live;
  }

  /** Of a handout that was deleted, only what is still on the screen can be copied. */
  const isLost = (handoutId: string): boolean => store.all() !== null && !store.get(handoutId);
  const hasUnsaved = (): boolean =>
    (isUnsaved() && (!isLost(id) || isOnScreen(element))) || ![...drafts.keys()].every(isLost);
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsaved()) return;
    e.preventDefault();
    e.returnValue = '';
  });

  return {
    element,
    unsaved: hasUnsaved,
    open(handoutId) {
      // What was typed for this one and not saved is still here.
      if (handoutId !== id || !isUnsaved()) {
        keep();
        id = handoutId;
        restore();
        setText(title.heading, store.get(id)?.name ?? 'Handout');
      }
      setText(problem, '');
      setText(state, '');
      update();
    },
    focus: () => title.heading.focus(),
    update,
    forget() {
      drafts.clear();
      id = '';
      saved = null;
      keep();
    },
  };
}
