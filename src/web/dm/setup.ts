/** The Setup panel: screens, join code, table fit entry, which way the table's words face, load test. */
import type { DmView, TestReason, TestResult } from '../../shared/protocol.ts';
import { parseYouTubeId } from '../../shared/youtube.ts';
import { announce, button, byId, el, input, setText } from './dom.ts';
import type { Ask } from './fit.ts';
import { errorLine, errorText, h, toggle, uid } from './panel-ui.ts';
import { UNLOCK_FIRST } from './tools.ts';

const TWO_TABLES = 'Two table displays are open. Close one.';

export interface SetupPanel {
  update(view: DmView, live: boolean): void;
}

function reasonText(reason: TestReason, result: TestResult): string {
  const texts: Record<TestReason, string> = {
    'slow-picture': 'picture was slow',
    'video-stalls': `video stopped to load ${result.videoStalls} ${result.videoStalls === 1 ? 'time' : 'times'}`,
    'stutter-reported': 'you saw or heard stutter',
    'video-not-loaded': 'video could not load (is there internet?)',
    'no-sound': 'sound did not play',
    'table-disconnected': 'table disconnected',
    'second-table': 'a second table display connected',
    stopped: 'you stopped it',
  };
  return texts[reason];
}

function verdictText(result: TestResult): string {
  if (result.verdict === 'pass') return 'Pass. The table display can handle it.';
  const reasons = result.reasons.map((r) => reasonText(r, result)).join(', ');
  return result.verdict === 'fail' ? `Fail. The table display struggled: ${reasons}.` : `Not finished: ${reasons}`;
}

function showResult(result: TestResult | null): void {
  el('test-result').hidden = result === null;
  if (!result) return;
  setText(el('result-verdict'), verdictText(result));
  const advice = result.verdict !== 'fail' ? ''
    : 'Check its cooling and Wi-Fi, then run it again.'
      + (result.withVideo
        ? ' Run it again without YouTube. If that passes, leave Show on the table off for your videos, so that they play on your laptop.'
        : '');
  setText(el('result-advice'), advice);
  const { averageFps, lowestFps, withVideo, finishedAt } = result;
  const numbers = averageFps === null || lowestFps === null ? ''
    : `Average ${Math.round(averageFps)} frames per second, lowest ${lowestFps}. `;
  setText(el('result-numbers'), `${numbers}${withVideo ? 'With YouTube.' : 'Without YouTube.'}`);
  const when = new Date(finishedAt);
  setText(el('result-when'), `Last test: ${when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`);
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function createSetup(send: Ask, onTestShown: () => void): SetupPanel {
  const video = input('test-video');
  const link = input('test-link');
  let lastFinished: string | null | undefined;
  let endsAt = 0;
  let ticker = 0;
  let phase: string | null = null;
  let usable = false;
  let withVideo = true;

  function about(): void {
    setText(el('test-about'), video.checked
      ? 'Plays a large map, sound and a YouTube video together for 2 minutes. Watch and listen at the table. The test stops all sound first.'
      : 'Plays a large map and sound together for 2 minutes. The test stops all sound first.');
    link.disabled = !video.checked;
    if (!video.checked) setText(el('test-error'), '');
  }
  video.addEventListener('change', about);
  about();

  byId('test-form', HTMLFormElement).addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = video.checked ? link.value.trim() : null;
    if (url !== null && !parseYouTubeId(url)) {
      setText(el('test-error'), 'That is not a YouTube video link.');
      link.focus();
      return;
    }
    setText(el('test-error'), '');
    const result = await send({ name: 'test.start', url });
    if (result.ok) return;
    const texts: Partial<Record<typeof result.error, string>> = {
      'bad-link': 'That is not a YouTube video link.',
      'no-table': 'Connect the table display first.',
      'two-tables': TWO_TABLES,
      'sound-locked': 'Press Start session on the table first.',
      'table-locked': UNLOCK_FIRST,
    };
    setText(el('test-error'), texts[result.error] ?? 'Not sent. Try again.');
  });
  button('test-stop').addEventListener('click', () => void send({ name: 'test.stop' }));
  async function answer(smooth: boolean): Promise<void> {
    setText(el('answer-error'), '');
    const result = await send({ name: 'test.answer', smooth });
    if (!result.ok) setText(el('answer-error'), 'Not sent. Try again.');
  }
  button('test-yes').addEventListener('click', () => void answer(true));
  button('test-no').addEventListener('click', () => void answer(false));

  const textError = errorLine();
  const textHint = h('p', { class: 'pn-hint', id: uid() },
    'Turn this off for a TV on a wall or stand. Text then shows once, upright.');
  const bothSides = toggle('Table text faces both sides', async (on) => {
    setText(textError, '');
    const result = await send({ name: 'table.text', bothSides: on });
    if (!result.ok) setText(textError, errorText(result.error));
  });
  bothSides.element.setAttribute('aria-describedby', textHint.id);
  el('table-words').append(bothSides.element, textHint, textError);

  const tick = (): void => {
    setText(el('test-time'), phase === 'running' ? `Load test ${clock(endsAt - Date.now())} left` : 'Starting the test…');
  };

  function screens(view: DmView): string[] {
    const list = ['DM (this device)'];
    for (let i = 0; i < view.otherDmCount; i++) list.push('DM (another device)');
    if (view.tableCount === 0) {
      list.push(`Table display: not connected. On the table computer, open ${view.tableUrl}`);
    } else if (view.tableCount === 1) {
      list.push(view.table?.audioReady ? 'Table display: ready' : 'Table display: waiting for Start session');
    } else {
      list.push(TWO_TABLES);
    }
    return list;
  }

  return {
    update(view, live) {
      const items = screens(view);
      const list = el('screens');
      if (list.textContent !== items.join('')) {
        list.replaceChildren(...items.map((text) => {
          const li = document.createElement('li');
          li.textContent = text;
          return li;
        }));
      }
      setText(el('join-code'), view.joinCode.replace(/^(\d{3})(\d{3})$/, '$1 $2'));

      const { activity } = view;
      const testing = activity.kind === 'test';
      const tableProblem = view.tableCount === 0 ? 'Connect the table display first.'
        : view.tableCount > 1 ? TWO_TABLES : view.tableView.locked && !testing ? UNLOCK_FIRST : '';
      setText(el('fit-state'), view.fitState === 'done' ? 'Done' : 'Not done');
      const stopsVideo = view.sound.video?.onTable === true;
      const up = view.handouts.up !== null;
      const fitTakes = [stopsVideo ? 'stops the video at the table' : '', up ? 'takes the handout down' : '']
        .filter(Boolean).join(' and ');
      setText(el('fit-why'), tableProblem || (fitTakes ? `Table fit ${fitTakes}.` : ''));
      button('fit-open').disabled = !live || testing || tableProblem !== '';
      bothSides.set(view.textBothSides);
      bothSides.element.disabled = !live;

      const soundProblem = tableProblem || (view.table?.audioReady ? '' : 'Press Start session on the table first.');
      setText(el('test-why'), soundProblem || (up && !testing ? 'The load test takes the handout down.' : ''));
      usable = live && soundProblem === '';
      button('test-start').disabled = !usable;

      // Read before hiding: a focused button that disappears leaves the keyboard nowhere.
      const hadFocus = ['test-run', 'test-ask'].some((id) => el(id).contains(document.activeElement));
      el('test-form').hidden = testing;
      el('test-run').hidden = !testing || activity.phase === 'asking';
      el('test-ask').hidden = !testing || activity.phase !== 'asking';
      const before = phase;
      phase = testing ? activity.phase : null;
      window.clearInterval(ticker);
      if (testing) {
        withVideo = activity.withVideo;
        endsAt = Date.now() + activity.endsInMs;
        tick();
        ticker = window.setInterval(tick, 250);
        setText(el('test-fps'), activity.fps === null ? '' : `${activity.fps} frames per second`);
        setText(el('test-question'), withVideo
          ? 'Did the video and sound play smoothly?' : 'Did the picture and sound play smoothly?');
        for (const id of ['test-stop', 'test-yes', 'test-no']) button(id).disabled = !live;
        if (before !== phase && phase === 'asking') {
          setText(el('answer-error'), '');
          announce(el('test-question').textContent ?? '');
        }
      }
      showResult(testing ? null : view.lastTest);
      // Last, so that what is scrolled to is already in place.
      const started = before === null && phase !== null;
      const asked = before !== 'asking' && phase === 'asking';
      const answered = before === 'asking' && phase === null;
      if (started || asked || answered) onTestShown();
      else if (hadFocus && before !== phase) el('test-heading').focus({ preventScroll: true });
      const finished = view.lastTest?.finishedAt ?? null;
      if (lastFinished !== undefined && finished !== lastFinished && view.lastTest) {
        announce(verdictText(view.lastTest));
      }
      lastFinished = finished;
    },
  };
}
