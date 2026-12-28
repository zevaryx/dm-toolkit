/** The grid steps: matching the squares of a picture, or entering how many there are. */
import { wholeMap } from '../../shared/camera.ts';
import type { Size } from '../../shared/camera.ts';
import { DEFAULT_HEIGHT_IN, DEFAULT_WIDTH_IN } from '../../shared/fit.ts';
import { countBetween, farCrossing, isUneven, matchGrid, numberGrid, sizeFromName } from '../../shared/grid.ts';
import { LIMITS } from '../../shared/protocol.ts';
import type { Corners, Grid, MapSummary, Point } from '../../shared/protocol.ts';
import { fitsTable } from '../../shared/table-view.ts';
import { buildPad } from '../common/pad.ts';
import type { DmContext } from './context.ts';
import { announce, ask, setText } from './dom.ts';
import { createGridMarks, MARK_NAMES } from './grid-marks.ts';
import type { MarkIndex } from './grid-marks.ts';
import {
  errorLine, errorText, h, icon, isWide, LOCKED, MAP_DELETED, oneAtATime, pressButton, textField, uid,
} from './panel-ui.ts';

const REPLACED = 'The campaign was replaced, so the grid was not saved.';
const BOX_SQUARES = 3;
/** The share of the view that the 3 by 3 box fills at first. */
const BOX_SHARE = 0.42;
const MIN_BOX_PX = 12;
const MAX_ZOOM = 8;
const COARSE_PX = 10;
const PREPARING = 'Preparing the map…';
const NOT_USABLE = 'The marks do not give a usable grid. Check both marks.';
const FAILED = 'Could not save. Your changes are still here. Try again.';

type Step = 'start' | 'first' | 'second' | 'number' | 'check';
const TITLES: Record<Step, string> = {
  start: 'Set the grid', first: 'Match 1 of 2', second: 'Match 2 of 2', number: 'Enter the number', check: 'Check',
};

export interface GridJob {
  mapId: string;
  /** Of a picture that was just uploaded. */
  fileName: string | null;
}
export interface GridSteps { start(job: GridJob): void }

const keepCount = (n: number): number => Math.min(LIMITS.squares, Math.max(1, n));
const sameGrid = (a: Grid, b: Grid): boolean => a.x0 === b.x0 && a.y0 === b.y0
  && a.cellW === b.cellW && a.cellH === b.cellH && a.cols === b.cols && a.rows === b.rows;

/** The most squares across that still fit the table, so that the picture fills it. */
function suggestAcross(picture: Size, lit: Corners | null): number {
  const x = DEFAULT_WIDTH_IN / 2;
  const y = DEFAULT_HEIGHT_IN / 2;
  const table: Corners = lit ?? [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }];
  for (let across: number = LIMITS.squares; across > 1; across -= 1) {
    const grid = numberGrid(picture, across);
    if (grid && fitsTable(table, grid.cols, grid.rows)) return across;
  }
  return 1;
}

/** `onEnd` gets what to tell the DM, or nothing after Cancel. */
export function createGridSteps(host: HTMLElement, ctx: DmContext, onEnd: (text: string) => void): GridSteps {
  const { stage } = ctx;
  let job: GridJob | null = null;
  /** Null while waiting for the map to be open here. */
  let step: Step | null = null;
  let picture: Size = { w: 1, h: 1 };
  let before: { grid: Grid; drawLines: boolean } | null = null;
  let seen = false;
  /** Of the campaign that the map was in. */
  let campaignKey = '';
  let saving = false;

  let marks: [Point, Point] = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  let selected: MarkIndex = 0;
  let rough: Grid | null = null;
  /** What the DM added to the counts of the app. */
  let extra = { across: 0, down: 0 };
  let coarse = false;
  let grid: Grid | null = null;
  let checkedFrom: Step = 'start';

  // ---- The page

  const title = h('h2', { tabindex: -1 });
  const mapName = h('p', { class: 'pn-detail' });
  const waiting = h('p', { role: 'status' }, 'Loading map…');

  const startBox = h('div', { class: 'pn-start' }, h('p', { class: 'pn-ask' }, 'Does the picture have squares drawn on it?'),
    pressButton('Yes, match them', { icon: 'grid', look: 'primary' }, () => {
      placeFirstMarks();
      go('first');
    }),
    pressButton('No, or I know how many', { icon: 'edit' }, () => {
      const lit = ctx.view()?.tableView.lit ?? null;
      across.input.value = String(before?.grid.cols ?? suggestAcross(picture, lit));
      go('number');
    }));

  const howTo = h('p', { class: 'pn-ask' });
  const markButtons = MARK_NAMES.map((name, i) => pressButton(name, {}, () => {
    select(i === 0 ? 0 : 1);
    overlay.reveal(selected);
  }));
  const coarseButton = pressButton('Coarse', {}, () => {
    coarse = !coarse;
    coarseButton.setAttribute('aria-pressed', String(coarse));
  });
  coarseButton.setAttribute('aria-pressed', 'false');
  const pad = h('div', { class: 'pn-pad', role: 'group', 'aria-label': 'Move mark' });
  buildPad(pad, (dx, dy) => {
    const by = coarse ? COARSE_PX : 1;
    const at = marks[selected];
    move(selected, { x: at.x + dx * by, y: at.y + dy * by });
    overlay.reveal(selected);
  }, { repeat: true });

  function counter(side: 'across' | 'down'): { element: HTMLElement; value: HTMLElement } {
    const value = h('span', { class: 'pn-count-value' });
    const change = (by: number) => (): void => {
      if (saving) return;
      // From the shown count, so that presses past a limit need no presses back.
      extra = { ...extra, [side]: keepCount(counted()[side] + by) - countedByApp()[side] };
      update();
      announce(value.textContent ?? '');
    };
    const less = pressButton('−', {}, change(-1));
    const more = pressButton('+', {}, change(1));
    less.setAttribute('aria-label', `One fewer ${side}`);
    more.setAttribute('aria-label', `One more ${side}`);
    return { element: h('div', { class: 'pn-counter' }, less, value, more), value };
  }
  const countAcross = counter('across');
  const countDown = counter('down');
  const counts = h('div', { class: 'pn-counts', role: 'group', 'aria-label': 'Squares between the marks' },
    h('p', {}, 'Squares between the marks:'), countAcross.element, countDown.element);
  const matchBox = h('div', {}, howTo, h('div', { class: 'pn-match' },
    h('div', { class: 'pn-mark-buttons', role: 'group', 'aria-label': 'Mark to move' }, ...markButtons, coarseButton),
    pad), counts);

  const across = textField('Squares across', '', { inputmode: 'numeric', maxlength: 4 });
  const result = across.box.querySelector('.pn-hint') ?? across.box;
  across.input.addEventListener('input', () => update());

  const drawLines = h('input', { type: 'checkbox', id: uid() });
  const checkSize = h('p', { class: 'pn-ask' });
  const checkBox = h('div', {}, checkSize,
    h('p', {}, 'Do the lines match everywhere? Zoom in to check the corners and the middle.'),
    h('label', { class: 'pn-check' }, drawLines, h('span', {}, 'Draw grid lines at the table')));

  const warning = h('p', { class: 'pn-warning', role: 'status' });
  const error = errorLine();
  const back = pressButton('Back', { icon: 'back' }, () => goBack());
  const cancel = pressButton('Cancel', {}, () => {
    if (!saving) end('');
  });
  const next = pressButton('Next', { look: 'primary', submit: true });
  const nextWords = next.querySelector('span') ?? next;
  const form = h('form', { novalidate: true }, h('div', { class: 'pn-steps-head' }, title, mapName), waiting,
    h('div', { class: 'pn-steps-body' }, startBox, matchBox, across.box, checkBox, warning, error),
    h('div', { class: 'pn-actions pn-steps-actions' }, back, cancel, next));
  host.append(form);
  host.hidden = true;

  const overlay = createGridMarks(stage, select, (mark, to) => move(mark, { x: Math.round(to.x), y: Math.round(to.y) }));

  // ---- Marks

  function select(mark: MarkIndex): void {
    if (selected === mark) return;
    selected = mark;
    update();
  }

  /** Marks stay on the picture, and the second one stays right of and below the first. */
  function move(mark: MarkIndex, to: Point): void {
    if (saving) return;
    const [a, b] = marks;
    const keep = (n: number, min: number, max: number): number => Math.max(min, Math.min(n, max));
    marks = mark === 0
      ? [{ x: keep(to.x, 0, b.x - MIN_BOX_PX), y: keep(to.y, 0, b.y - MIN_BOX_PX) }, b]
      : [a, { x: keep(to.x, a.x + MIN_BOX_PX, picture.w), y: keep(to.y, a.y + MIN_BOX_PX, picture.h) }];
    update();
  }

  function placeFirstMarks(): void {
    if (rough) return; // the DM came back from a later step
    const squares = suggestAcross(picture, ctx.view()?.tableView.lit ?? null);
    const cell = Math.max(MIN_BOX_PX, Math.round(Math.min(picture.w / squares, picture.w / 5, picture.h / 5)));
    marks = [{ x: cell, y: cell }, { x: cell * (1 + BOX_SQUARES), y: cell * (1 + BOX_SQUARES) }];
    selected = 0;
  }

  /** Centres the view on `at`, with 3 squares filling a good part of it. */
  function lookAt(at: Point, cell: number): void {
    const view = stage.viewport();
    const whole = wholeMap(view, picture).zoom;
    const zoom = (Math.min(view.w, view.h) * BOX_SHARE) / (BOX_SQUARES * cell);
    stage.setCamera({ ...at, zoom: Math.max(whole, Math.min(zoom, MAX_ZOOM)) });
  }

  function frame(): void {
    if (!job) return;
    const [a, b] = marks;
    if (step === 'first') {
      lookAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.max(b.x - a.x, b.y - a.y) / BOX_SQUARES);
    } else if (step === 'second') {
      lookAt(b, rough?.cellW ?? 50);
    } else {
      stage.setCamera(wholeMap(stage.viewport(), picture));
    }
  }

  const countedByApp = (): { across: number; down: number } =>
    (rough ? countBetween(marks[0], marks[1], rough) : { across: 1, down: 1 });
  function counted(): { across: number; down: number } {
    const app = countedByApp();
    return { across: keepCount(app.across + extra.across), down: keepCount(app.down + extra.down) };
  }

  // ---- Steps

  const typedAcross = (): number | null => {
    const text = across.input.value.trim();
    const n = /^\d+$/.test(text) ? Number(text) : 0;
    return n >= 1 && n <= LIMITS.squares ? n : null;
  };

  function gridNow(): Grid | null {
    if (step === 'second') {
      const { across: x, down: y } = counted();
      return matchGrid(picture, marks[0], marks[1], x, y);
    }
    if (step === 'number') {
      const n = typedAcross();
      return n === null ? null : numberGrid(picture, n);
    }
    return step === 'check' ? grid : null;
  }

  function sizeText({ cols, rows }: Grid): string {
    const lit = ctx.view()?.tableView.lit ?? null;
    const fits = !lit ? '' : fitsTable(lit, cols, rows) ? ' It fits.'
      : ' It is bigger than the table. You choose which part shows.';
    return `${cols} x ${rows} squares, ${cols} x ${rows} inches at the table.${fits}`;
  }

  function go(to: Step): void {
    step = to;
    setText(error, '');
    across.fail('');
    update();
    title.focus({ preventScroll: true });
    host.scrollTop = 0;
    frameSoon();
  }

  /** After the layout, since the steps differ in height and the map takes the rest. */
  function frameSoon(): void {
    requestAnimationFrame(() => requestAnimationFrame(frame));
  }

  function check(from: Step, checked: Grid, lines: boolean): void {
    grid = checked;
    checkedFrom = from;
    drawLines.checked = lines;
    go('check');
  }

  function goBack(): void {
    if (saving) return;
    if (step === null || step === 'start') end('');
    else if (step === 'second') {
      const [a] = marks;
      const cell = rough ?? { cellW: MIN_BOX_PX, cellH: MIN_BOX_PX };
      marks = [a, { x: Math.round(a.x + BOX_SQUARES * cell.cellW), y: Math.round(a.y + BOX_SQUARES * cell.cellH) }];
      go('first');
    }
    else go(step === 'check' ? checkedFrom : 'start');
  }

  function goNext(): void {
    if (saving || !job) return;
    setText(error, '');
    if (step === 'first') {
      const found = matchGrid(picture, marks[0], marks[1], BOX_SQUARES, BOX_SQUARES);
      if (!found) {
        setText(error, NOT_USABLE);
        return;
      }
      rough = found;
      extra = { across: 0, down: 0 };
      const far = farCrossing(picture, marks[0], found);
      marks = [marks[0], { x: Math.min(far.x, picture.w), y: Math.min(far.y, picture.h) }];
      selected = 1;
      go('second');
    } else if (step === 'second') {
      const found = gridNow();
      if (found) check('second', found, false);
      else setText(error, NOT_USABLE);
    } else if (step === 'number') {
      const found = gridNow();
      if (found) {
        check('number', found, true);
        return;
      }
      across.fail(typedAcross() === null ? `Enter a whole number from 1 to ${LIMITS.squares}.`
        : 'That is too many squares for this picture. Enter a smaller number.');
      across.input.focus();
    } else if (step === 'check') {
      save();
    }
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    goNext();
  });

  const save = oneAtATime(async () => {
    const map = currentMap();
    if (!job || !grid || !map || !ctx.live()) return;
    const saved = job;
    // Another device may have changed it since the steps opened.
    const open = ctx.view()?.open;
    const now = open?.id === job.mapId ? open.play : null;
    const changes = !now || !sameGrid(now.grid, grid);
    if (changes && map.revealedCount > 0
      && !(await ask('Change the grid? The whole map will be hidden again.', 'Keep', 'Change'))) return;
    if (job !== saved) return;
    saving = true;
    update();
    announce(PREPARING);
    const answer = await ctx.send({ name: 'map.grid', mapId: job.mapId, grid, drawLines: drawLines.checked });
    saving = false;
    if (job !== saved) return;
    if (answer.ok) {
      end('Grid saved.');
      return;
    }
    update();
    setText(error, answer.error === 'table-locked' ? errorText(answer.error) : FAILED);
  });

  function end(text: string): void {
    job = null;
    step = null;
    overlay.draw(null);
    host.hidden = true;
    stage.setGridMode(false);
    onEnd(text);
  }

  // ---- What the server says

  const currentMap = (): MapSummary | undefined => ctx.view()?.maps.find((m) => m.id === job?.mapId);

  /** The map is open here: takes its picture and picks the first step. */
  function begin(map: MapSummary): void {
    if (!job) return;
    picture = { w: map.widthPx, h: map.heightPx };
    const play = ctx.view()?.open.play ?? null;
    before = play && { grid: play.grid, drawLines: play.drawLines };
    const named = play ? null : sizeFromName(job.fileName ?? map.name, picture);
    const fromName = named && numberGrid(picture, named.cols);
    if (before) check('start', before.grid, before.drawLines);
    else if (fromName) {
      across.input.value = String(fromName.cols);
      check('number', fromName, true);
    } else go('start');
  }

  function update(): void {
    if (!job) return;
    const view = ctx.view();
    const map = currentMap();
    if (!view) return;
    if (map) {
      seen = true;
      campaignKey = view.campaignKey;
    }
    else if (seen) {
      saving = false;
      end(view.campaignKey === campaignKey ? MAP_DELETED : REPLACED);
      return;
    }
    const isOpen = view.open.id === job.mapId;
    if (step === null && isOpen && map) {
      begin(map);
      return;
    }
    render(isOpen);
  }

  function render(isOpen: boolean): void {
    const view = ctx.view();
    setText(title, step ? TITLES[step] : 'Set the grid');
    setText(mapName, currentMap()?.name ?? '');
    waiting.hidden = step !== null;
    startBox.hidden = step !== 'start';
    const matching = step === 'first' || step === 'second';
    matchBox.hidden = !matching;
    counts.hidden = step !== 'second';
    across.box.hidden = step !== 'number';
    checkBox.hidden = step !== 'check';
    // From the first step there is nowhere to go back to but the list, which is what Cancel does.
    back.hidden = step === null || step === 'start';
    next.hidden = step === null || step === 'start';

    const shown = gridNow();
    setText(howTo, step === 'first' ? 'Put the box around 3 by 3 squares.' : 'Put the mark where lines cross.');
    markButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === selected)));
    if (step === 'second') {
      const { across: x, down: y } = counted();
      setText(countAcross.value, `${x} across`);
      setText(countDown.value, `${y} down`);
    }
    if (step === 'number') setText(result, shown ? sizeText(shown) : '');
    if (step === 'check' && shown) setText(checkSize, `${shown.cols} x ${shown.rows} squares`);
    const locked = step === 'check' && view?.tableView.locked === true && view.tableView.mapId === job?.mapId;
    const warn = locked ? LOCKED : step === 'second' && !shown ? NOT_USABLE
      : (step === 'second' || step === 'check') && shown && isUneven(shown)
        ? 'The squares are not even. Check both marks.' : '';
    if (warning.textContent !== warn) warning.replaceChildren(...(warn ? [icon('warn'), h('span', {}, warn)] : []));

    setText(nextWords, saving ? PREPARING : step === 'check' ? 'Save' : 'Next');
    next.disabled = step === 'check' && !saving && (!ctx.live() || locked);
    for (const control of [back, cancel, next]) {
      if (saving) control.setAttribute('aria-disabled', 'true');
      else control.removeAttribute('aria-disabled');
    }
    drawLines.disabled = saving;
    overlay.draw(step === null || !isOpen ? null : {
      picture, marks: matching ? marks : null, selected, box: step === 'first', lines: shown,
    });
  }

  ctx.onChange(update);

  return {
    start(next) {
      job = next;
      step = null;
      seen = false;
      rough = null;
      grid = null;
      before = null;
      extra = { across: 0, down: 0 };
      setText(error, '');
      host.hidden = false;
      stage.setGridMode(true);
      if (!isWide()) ctx.showTab('map');
      if (ctx.view()?.open.id !== next.mapId) ctx.openMap(next.mapId);
      update();
      title.focus({ preventScroll: true });
    },
  };
}
