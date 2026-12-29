/** Adding sounds: files one after another, a YouTube link, and sounds of packs that were deleted. */
import { cleanName, cleanTags } from '../../shared/parse.ts';
import { SOUND_LIMITS } from '../../shared/protocol.ts';
import type { SoundGroup } from '../../shared/protocol.ts';
import { parseYouTubeId } from '../../shared/youtube.ts';
import { announce, setText } from './dom.ts';
import {
  choice, errorLine, errorText, h, icon, isOnScreen, isWide, oneAtATime, pressButton, screenTitle, textField, tidy, uid,
} from './panel-ui.ts';
import type { Field } from './panel-ui.ts';
import type { SoundStore } from './sound-library.ts';
import { canPress, countSounds, GROUPS, isTesting, NO_ROOM, NOT_IN_TEST, putBackWords, setOff, tableBox } from './sound-parts.ts';
import type { SoundParts } from './sound-parts.ts';
import { checkSound, nameFromFile, NO_NAME, startSoundUpload, TOO_MANY_SOUNDS } from './upload.ts';
import type { SoundUpload } from './upload.ts';

const CHECKING = 'Checking the sound…';
const CHECKING_VIDEO = 'Checking the video…';
const NOT_A_LINK = 'That is not a YouTube video link.';
const BAD_TAGS = `Use up to ${SOUND_LIMITS.tags} tags of up to ${SOUND_LIMITS.tag} characters.`;
const LOST = 'The connection was lost. Check the library before you try again.';

export const nameField = (): Field => textField('Name', '', {}, SOUND_LIMITS.name);
export const tagsField = (): Field => textField('Tags', 'Separate with commas, for example: tavern, calm.');

/** Null after pointing at the field. */
export function readTags(field: Field): string[] | null {
  const tags = cleanTags(tidy(field.input.value).split(',').map((t) => t.trim()).filter(Boolean));
  if (tags) return tags;
  field.fail(BAD_TAGS);
  field.input.focus();
  return null;
}

const were = (count: number): string => (count === 1 ? 'was' : 'were');

interface Refused { name: string; text: string }

export interface AddScreen { element: HTMLElement; heading: HTMLElement; open(group: SoundGroup): void; update(): void }

/** `added` leaves this screen for the list, unless the DM has already gone elsewhere. */
export function createAddScreen(
  { ctx, toast }: SoundParts, store: SoundStore, back: () => void, added: (group: SoundGroup, text: string) => void,
): AddScreen {
  const title = screenTitle('Add sound', 'Sound', back);
  const testing = h('p', { class: 'pn-warning' }, NOT_IN_TEST);
  const isFull = (): boolean => (store.all()?.length ?? 0) >= SOUND_LIMITS.sounds;

  // ---- Files

  const picker = h('input', {
    type: 'file', multiple: true, class: 'pn-file', tabindex: -1, 'aria-hidden': 'true',
    accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,.mp3,.m4a,.ogg,.wav',
  });
  const pick = pressButton('Upload files', { icon: 'upload', look: 'primary' }, () => picker.click());
  const pickHint = h('p', { class: 'pn-hint', id: uid() },
    `MP3, M4A, OGG or WAV, up to ${SOUND_LIMITS.bytes / (1024 * 1024)} MB each. You can choose several.`);
  pick.setAttribute('aria-describedby', pickHint.id);
  const pickBox = h('div', {}, pick, pickHint);
  const fileError = errorLine();
  const outcome = h('p', { class: 'snd-outcome' });
  const refusedList = h('ul', { class: 'snd-refused' });

  const fileName = h('span', { class: 'pn-name' });
  const fileSize = h('span', { class: 'pn-detail' });
  const name = nameField();
  const manyNames = h('p', { class: 'pn-hint' }, 'Names come from the file names. You can change them later.');
  const group = choice<SoundGroup>('Group', GROUPS, 'pn-segments', () => setText(fileError, ''));
  const tags = tagsField();
  const send = pressButton('Upload', { icon: 'upload', look: 'primary', submit: true });
  const fileActions = h('div', { class: 'pn-actions' }, pressButton('Cancel', {}, () => {
    files = [];
    refused = [];
    clearOutcome();
    update();
    pick.focus();
  }), send);
  const stage = h('p', { class: 'pn-progress-text' });
  const bar = h('progress', { max: 100, 'aria-label': 'Upload' });
  const keepOpen = h('p', { class: 'pn-hint' }, 'Keep this phone unlocked until the upload ends.');
  const cancelUpload = pressButton('Cancel', {}, () => {
    cancelled = true;
    upload?.cancel();
  });
  const progress = h('div', { class: 'pn-progress' }, stage, bar, keepOpen, h('div', { class: 'pn-actions' }, cancelUpload));
  const form = h('form', { novalidate: true, class: 'pn-card' },
    h('div', { class: 'pn-file-line' }, icon('speaker'), h('span', { class: 'pn-row-text' }, fileName, fileSize)),
    name.box, manyNames, group.element, tags.box, fileActions, progress);

  let files: File[] = [];
  /** Of the files chosen, those that the page or the server would not take. */
  let refused: Refused[] = [];
  let upload: SoundUpload | null = null;
  let sending = false;
  let cancelled = false;

  function clearOutcome(): void {
    setText(fileError, '');
    setText(outcome, '');
    refusedList.replaceChildren();
  }
  function showOutcome(text: string): void {
    setText(outcome, text);
    refusedList.replaceChildren(...refused.map((r) =>
      h('li', {}, h('span', { class: 'pn-name' }, r.name), h('span', { class: 'pn-detail' }, r.text))));
  }

  picker.addEventListener('change', async () => {
    const chosen = [...picker.files ?? []];
    picker.value = ''; // so that the same files can be chosen again
    if (chosen.length === 0 || sending) return;
    clearOutcome();
    files = [];
    refused = [];
    const stop = (text: string): void => {
      setText(fileError, text);
      update();
      pick.focus();
    };
    if (isFull()) {
      stop(TOO_MANY_SOUNDS);
      return;
    }
    const checked = await Promise.all(chosen.map(async (file) => ({ file, wrong: await checkSound(file) })));
    const [only] = checked;
    if (checked.length === 1 && only?.wrong) {
      stop(only.wrong);
      return;
    }
    files = checked.filter((c) => c.wrong === null).map((c) => c.file);
    refused = checked.flatMap((c) => (c.wrong === null ? [] : [{ name: c.file.name, text: c.wrong }]));
    if (files.length === 0) {
      showOutcome('No sounds were added:');
      announce('No sounds were added.');
      update();
      pick.focus();
      return;
    }
    const [first] = files;
    if (first) name.input.value = nameFromFile(first.name, SOUND_LIMITS.name, 'Sound');
    name.fail('');
    update();
    (chosen.length === 1 ? name.input : send).focus();
  });

  /** Sends the files in turn. Those not sent stay in the card. */
  async function sendAll(about: { group: SoundGroup; tags: string[] }, oneName: string | null): Promise<void> {
    const total = files.length;
    let done = 0;
    /** Why no more files are sent. */
    let stopped: string | null = null;
    for (let i = 1; files.length > 0 && !cancelled && stopped === null; i += 1) {
      const [file] = files;
      if (!file) break;
      const which = total === 1 ? 'Uploading… ' : `Uploading ${i} of ${total}… `;
      const percent = (value: number): void => {
        bar.value = value;
        setText(stage, `${which}${value}%`);
      };
      percent(0);
      upload = startSoundUpload(file, { ...about, name: oneName ?? nameFromFile(file.name, SOUND_LIMITS.name, 'Sound') },
        percent, () => {
          bar.removeAttribute('value');
          setText(stage, CHECKING);
        });
      const end = await upload.end;
      upload = null;
      if (end.kind === 'cancelled') break;
      if (end.kind === 'lost') stopped = '';
      else if (end.kind === 'stopped') stopped = end.text;
      else {
        files = files.slice(1);
        if (end.kind === 'done') done += 1;
        else if (total === 1 && refused.length === 0) {
          // The card stays, so that another group can be chosen.
          files = [file];
          stopped = end.text;
        } else refused = [...refused, { name: file.name, text: end.text }];
      }
    }
    finish(about.group, done, total, stopped);
  }

  function finish(to: SoundGroup, done: number, total: number, stopped: string | null): void {
    const hadFocus = document.activeElement === cancelUpload;
    const isHere = isOnScreen(title.element);
    sending = false;
    let text = '';
    if (cancelled) {
      text = done === 0 ? 'Upload cancelled.' : `Upload cancelled. ${countSounds(done)} ${were(done)} added.`;
      files = [];
      showOutcome(text);
    } else if (stopped !== null) {
      if (stopped === '') {
        text = done === 0 ? 'The upload stopped. Nothing was added. Try again.'
          : `The upload stopped. ${countSounds(done)} ${were(done)} added. Try again with the rest.`;
      } else {
        text = total === 1 || done === 0 ? stopped : `${countSounds(done)} ${were(done)} added. ${stopped}`;
      }
      setText(fileError, text);
      showOutcome('');
    } else if (refused.length > 0) {
      const not = refused.length;
      text = `${done === 0 ? 'No sounds' : countSounds(done)} added. ${not} ${were(not)} not:`;
      showOutcome(text);
    }
    update();
    if (text === '') {
      tags.input.value = '';
      text = `${countSounds(done)} added.`;
      if (link.input.value === '') {
        added(to, text);
        return;
      }
      // The DM is filling in the YouTube form meanwhile.
      showOutcome(text);
    }
    if (!isHere) toast.say(text.replace(/:$/, '.'));
    else announce(text);
    if (hadFocus) (files.length > 0 ? send : pick).focus();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (files.length === 0 || sending || !canPress(ctx)) return;
    const oneName = files.length === 1 && refused.length === 0 ? cleanName(tidy(name.input.value), SOUND_LIMITS.name) : '';
    if (oneName === null) {
      name.fail(NO_NAME);
      name.input.focus();
      return;
    }
    const allTags = readTags(tags);
    if (!allTags) return;
    if (isFull()) {
      setText(fileError, TOO_MANY_SOUNDS);
      return;
    }
    const already = refused;
    clearOutcome();
    refused = already;
    sending = true;
    cancelled = false;
    announce('Uploading…');
    update();
    cancelUpload.focus();
    void sendAll({ group: group.value(), tags: allTags }, oneName === '' ? null : oneName);
  });

  // ---- YouTube

  const link = textField('YouTube link',
    'Needs internet. YouTube may show ads. Videos play on your laptop.', { type: 'url' });
  const videoName = nameField();
  const videoGroup = choice<'music' | 'ambience'>('Group',
    [{ value: 'music', text: 'Music' }, { value: 'ambience', text: 'Ambience' }], 'pn-segments', () => undefined);
  const videoTags = tagsField();
  const videoOnTable = tableBox();
  const videoError = errorLine();
  const checking = h('p', { class: 'pn-hint snd-saved' });
  const addVideo = pressButton('Add', { look: 'primary', submit: true });
  const videoForm = h('form', { novalidate: true }, link.box, videoName.box, videoGroup.element, videoTags.box,
    videoOnTable.element, videoError,
    h('div', { class: 'pn-actions' }, checking, addVideo));
  const sendVideo = oneAtATime(async () => {
    if (!canPress(ctx)) return;
    setText(videoError, '');
    const url = link.input.value.trim();
    if (!parseYouTubeId(url)) {
      link.fail(NOT_A_LINK);
      link.input.focus();
      return;
    }
    const text = cleanName(tidy(videoName.input.value), SOUND_LIMITS.name);
    if (text === null) {
      videoName.fail(NO_NAME);
      videoName.input.focus();
      return;
    }
    const allTags = readTags(videoTags);
    if (!allTags) return;
    setText(checking, CHECKING_VIDEO);
    announce(CHECKING_VIDEO);
    const to = videoGroup.value();
    const result = await ctx.send({ name: 'sound.youtube', url, text, group: to, tags: allTags, onTable: videoOnTable.isOn() });
    setText(checking, '');
    if (result.ok) {
      for (const field of [link, videoName, videoTags]) field.input.value = '';
      videoOnTable.set(false);
      added(to, result.unchecked ? 'Added, but not checked: the app could not reach YouTube.' : `"${text}" added.`);
      return;
    }
    const words = errorText(result.error, { 'bad-link': NOT_A_LINK, limit: TOO_MANY_SOUNDS, 'bad-name': NO_NAME, lost: LOST });
    if (result.error === 'bad-link' || result.error === 'video-gone' || result.error === 'video-no-embed') link.fail(words);
    else setText(videoError, words);
  });
  videoForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendVideo();
  });

  // ---- Sounds of packs

  const packText = h('p', { class: 'snd-outcome', tabindex: -1 });
  const packError = errorLine();
  const putBack = pressButton('Put back', { icon: 'again' }, oneAtATime(async () => {
    setText(packText, '');
    setText(packError, '');
    const hadFocus = document.activeElement === putBack;
    const result = await ctx.send({ name: 'sound.putBack', packId: null });
    if (!result.ok) {
      setText(packError, errorText(result.error, { limit: NO_ROOM, lost: LOST }));
      return;
    }
    const text = putBackWords(result);
    setText(packText, text);
    update();
    if (putBack.hidden && hadFocus) packText.focus();
    announce(text);
  }));
  const packBox = h('section', {}, h('h3', {}, 'Pack sounds'), putBack, packText, packError);
  /** Of the packs that are on. */
  const countDeleted = (): number => (ctx.view()?.sound.packs ?? [])
    .reduce((sum, { on, total, inLibrary }) => sum + (on ? total - inLibrary : 0), 0);

  function update(): void {
    const off = !canPress(ctx);
    const isOne = files.length === 1 && refused.length === 0;
    const [first] = files;
    testing.hidden = !isTesting(ctx);
    pickBox.hidden = files.length > 0;
    form.hidden = files.length === 0;
    if (first) {
      setText(fileName, isOne ? first.name : `${files.length} ${files.length === 1 ? 'file' : 'files'}`);
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      setText(fileSize, `${Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)} MB`);
    }
    name.box.hidden = !isOne;
    manyNames.hidden = isOne;
    for (const field of [name, tags]) field.input.readOnly = sending;
    for (const input of group.inputs) input.disabled = sending;
    fileActions.hidden = sending;
    progress.hidden = !sending;
    keepOpen.hidden = isWide();
    for (const b of [pick, send, addVideo, putBack]) setOff(b, off);
    const deleted = countDeleted();
    putBack.hidden = deleted === 0;
    if (deleted > 0) setText(putBack.lastElementChild ?? putBack, `Put back ${deleted} missing ${deleted === 1 ? 'sound' : 'sounds'}`);
    packBox.hidden = putBack.hidden && packText.textContent === '';
  }

  return {
    element: h('div', {}, title.element, testing,
      h('section', {}, h('h3', {}, 'Your own files'), pickBox, form, fileError, outcome, refusedList),
      h('section', {}, h('h3', {}, 'YouTube link'), videoForm), packBox, picker),
    heading: title.heading,
    open(to) {
      if (files.length === 0) {
        group.set(to);
        clearOutcome();
      }
      videoGroup.set(to === 'effect' ? 'music' : to);
      setText(packText, '');
      setText(packError, '');
      update();
    },
    update,
  };
}
