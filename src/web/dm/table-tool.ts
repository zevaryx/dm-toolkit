/** Table tool: which part of the map the table shows, at what scale, following and the lock. */
import { SCALES } from '../../shared/protocol.ts';
import type { Corners, Point, Scale } from '../../shared/protocol.ts';
import { snapCentre, tableToSquare } from '../../shared/table-view.ts';
import { buildPad } from '../common/pad.ts';
import type { DmContext } from './context.ts';
import { announce, ask, button, el, focusMap, setText } from './dom.ts';
import { pair, squaresGroup } from './marks.ts';
import { errorText } from './panel-ui.ts';
import { placeLabel } from './stage.ts';
import { isAtTable, NOT_AT_TABLE, NOT_SENT, UNLOCK_FIRST } from './tools.ts';
import type { MapParts, Tool } from './tools.ts';

const FAR = 5;
const LABEL_GAP_PX = 6;
/** Button and key pans come in bursts; the table moves once, after the last. */
const PAN_REST_MS = 300;
const EMPTY_AT_TABLE = 'Everything on this map is hidden. Use Areas to reveal part of it.';
const SCALE_WORDS: Record<Scale, string> = {
  0.25: '1/4 inch', 0.5: '1/2 inch', 0.75: '3/4 inch', 1: '1 inch', 1.5: '1 1/2 inches', 2: '2 inches',
};

/** Asks, then changes the map at the table. Null after "Not yet", otherwise what to tell the DM. */
export async function showAtTable(ctx: DmContext, mapId: string): Promise<{ ok: boolean; text: string } | null> {
  const view = ctx.view();
  const next = view?.maps.find((m) => m.id === mapId);
  const now = view?.maps.find((m) => m.id === view.tableView.mapId);
  if (!next?.size || !now) return null;
  const revealed = next.revealedCount === 0 ? 'Nothing is revealed yet, so the table will be black.'
    : `${next.revealedCount} of ${next.size.cols * next.size.rows} squares are revealed.`;
  if (!await ask(`Show "${next.name}" at the table instead of "${now.name}"?\n${revealed}`, 'Not yet', 'Show')) return null;
  const result = await ctx.send({ name: 'table.show', mapId });
  if (!result.ok) return { ok: false, text: errorText(result.error) };
  const text = next.revealedCount === 0 ? EMPTY_AT_TABLE : `"${next.name}" is now at the table.`;
  return { ok: true, text: ctx.view()?.handouts.up ? `${text} The handout still covers it.` : text };
}

/** `notify` shows a message whichever tool is on. */
export function createTableTool(
  { ctx, stage }: MapParts, isOn: () => boolean, notify: (text: string) => void,
): Tool {
  const main = el('table-main');
  const text = el('table-text').querySelector('p') ?? el('table-text');
  const follow = button('follow');
  const lock = button('lock');
  const light = el('frame-label');
  const frame = pair(squaresGroup(stage, 'frame'), 'polygon', 'frame-dark', 'frame-light');
  const videoLabel = el('video-label');
  const video = pair(squaresGroup(stage, 'frame'), 'polygon', 'video-dark', 'video-light');
  /** Where this device has put the frame, until the server has answered. */
  let wanted: Point | null = null;
  let dragged: Point | null = null;
  let wantedScale: Scale | null = null;
  let moving = false;
  let message = '';
  let wasLocked: boolean | null = null;
  let wasFollowing: string | null = null;
  let panTimer = 0;

  const table = () => ctx.view()?.tableView ?? null;
  const centre = (): Point => dragged ?? wanted ?? table()?.centre ?? { x: 0, y: 0 };
  const scale = (): Scale => wantedScale ?? table()?.scale ?? 1;
  const canMove = (): boolean => ctx.live() && stage.ready() && isAtTable(ctx) && table()?.locked === false;

  /** In the middle of what is in sight of the outline. */
  function placeVideoLabel(shown: Point[]): void {
    const { w, h } = stage.viewport();
    const middle = (values: number[], room: number): number | null => {
      const from = Math.max(0, Math.min(...values));
      const to = Math.min(room, Math.max(...values));
      return from < to ? (from + to) / 2 : null;
    };
    const x = middle(shown.map((p) => p.x), w);
    const y = middle(shown.map((p) => p.y), h);
    placeLabel(videoLabel, 'Video', x === null || y === null ? null : { x, y });
  }

  function draw(): void {
    const lit = isAtTable(ctx) && stage.grid() ? table()?.lit : null;
    if (!lit) {
      frame(null);
      video(null);
      placeLabel(light, '', null);
      placeLabel(videoLabel, '', null);
      return;
    }
    const at = centre();
    const onMap = (inches: Corners): Point[] => inches.map((p) => {
      const s = tableToSquare({ x: 0, y: 0 }, scale(), p);
      return { x: s.x + at.x, y: s.y + at.y };
    });
    const points = (shape: Point[]): string => shape.map((p) => `${p.x},${p.y}`).join(' ');
    const corners = onMap(lit);
    frame({ points: points(corners) });
    const area = ctx.view()?.sound.video?.area;
    const covered = area ? onMap(area) : null;
    video(covered && { points: points(covered) });
    const shown = corners.map(stage.toView);
    const { w, h } = stage.viewport();
    const left = Math.min(...shown.map((p) => p.x));
    const top = Math.min(...shown.map((p) => p.y));
    const right = Math.max(...shown.map((p) => p.x));
    const bottom = Math.max(...shown.map((p) => p.y));
    placeVideoLabel(covered?.map(stage.toView) ?? []);
    const outside = right < 0 || bottom < 0 || left > w || top > h;
    // Kept in sight: when the frame is larger than the screen, everything here is lit.
    placeLabel(light, 'Table', outside ? null : {
      x: Math.max(left, 0) + LABEL_GAP_PX, y: Math.max(top, 0) + LABEL_GAP_PX,
    });
  }
  stage.onDraw(draw);

  /** One command at a time; a held button never outruns the connection. */
  async function move(to: Point): Promise<void> {
    const view = ctx.view();
    const g = stage.grid();
    if (!view || !g || !canMove()) return;
    window.clearTimeout(panTimer);
    wanted = snapCentre(to, g.cols, g.rows);
    message = '';
    render();
    if (moving) return;
    moving = true;
    for (;;) {
      const sent: Point = wanted ?? to;
      const result = await ctx.send({ name: 'table.move', mapId: view.open.id, centre: sent, follow: false });
      if (!result.ok) say(errorText(result.error));
      if (result.ok && wanted !== null && wanted !== sent) continue;
      break;
    }
    moving = false;
    wanted = null;
    render();
  }
  function step(dx: number, dy: number, size = 1): void {
    const from = centre();
    void move({ x: from.x + dx * size, y: from.y + dy * size });
  }

  async function setScale(to: Scale): Promise<void> {
    const view = ctx.view();
    if (!view || !canMove()) return;
    wantedScale = to;
    message = '';
    render();
    const result = await ctx.send({ name: 'table.scale', mapId: view.open.id, scale: to });
    // A later press has its own answer coming.
    if (wantedScale === to) wantedScale = null;
    if (!result.ok) say(errorText(result.error));
    else announce(el('scale-text').textContent ?? '');
    render();
  }

  function say(words: string): void {
    message = words;
    announce(words);
  }

  function render(): void {
    const t = table();
    const locked = t?.locked === true;
    const following = t?.following ?? 'none';
    const atTable = isAtTable(ctx);
    const index = SCALES.indexOf(scale());
    if (t) {
      if (wasLocked !== null && wasLocked !== locked) {
        message = '';
        announce(locked ? 'Table locked' : 'Table unlocked');
      } else if (wasFollowing !== null && wasFollowing !== following && following === 'other') {
        announce('The table follows another device.');
      }
      wasLocked = locked;
      wasFollowing = following;
    }
    // In every tool while the table follows: the middle of this screen must stay put.
    stage.setZoomFromMiddle(following === 'me');
    setText(el('scale-text'), `1 square = ${SCALE_WORDS[scale()]}`);
    button('scale-down').disabled = !canMove() || index <= 0;
    button('scale-up').disabled = !canMove() || index >= SCALES.length - 1;
    button('scale-inch').hidden = scale() === 1 || !atTable || locked;
    button('scale-inch').disabled = !canMove();
    button('bring').disabled = !canMove();
    for (const b of padButtons) b.disabled = !canMove();
    follow.setAttribute('aria-pressed', String(following === 'me'));
    follow.disabled = !ctx.live() || locked;
    lock.setAttribute('aria-pressed', String(locked));
    lock.disabled = !ctx.live();

    const testing = ctx.view()?.activity.kind === 'test';
    const words = message || (locked ? UNLOCK_FIRST : !atTable ? NOT_AT_TABLE
      : following === 'other' ? 'The table follows another device.' : '');
    if (testing) lock.disabled = true;
    setText(text, testing ? 'Stop the load test first.' : words);
    text.classList.toggle('error', message !== '');
    main.toggleAttribute('data-inch', !button('scale-inch').hidden);
    main.toggleAttribute('data-text', text.textContent !== '');

    draw();
  }

  const padButtons = buildPad(el('table-pad'), (dx, dy) => step(dx, dy), { repeat: false });
  const middle = document.createElement('span');
  middle.className = 'pad-middle';
  middle.setAttribute('aria-hidden', 'true');
  const icon = document.querySelector('#tools [data-tool="table"] svg')?.cloneNode(true);
  if (icon) middle.append(icon);
  el('table-pad').append(middle);
  for (const [id, by] of [['scale-down', -1], ['scale-up', 1]] as const) {
    button(id).addEventListener('click', () => {
      const next = SCALES[SCALES.indexOf(scale()) + by];
      if (next !== undefined) void setScale(next);
    });
  }
  button('scale-inch').addEventListener('click', () => {
    void setScale(1);
    focusMap(); // this button is about to go
  });
  button('bring').addEventListener('click', () => void move(stage.centreInSquares()));

  follow.addEventListener('click', async () => {
    const on = table()?.following !== 'me';
    window.clearTimeout(panTimer);
    message = '';
    const result = await ctx.send({
      name: 'table.follow', on, centre: on && isAtTable(ctx) ? stage.centreInSquares() : null,
    });
    if (!result.ok) say(errorText(result.error));
    render();
  });
  lock.addEventListener('click', async () => {
    message = '';
    const result = await ctx.send({ name: 'table.lock', locked: table()?.locked !== true });
    if (!result.ok) say(NOT_SENT);
    render();
  });

  /** `to` is where the pan ended: a zoom since then must not move the table. */
  async function followTo(mapId: string, to: Point): Promise<void> {
    if (stage.isPressed()) {
      // Perhaps the start of another pan.
      panTimer = window.setTimeout(() => void followTo(mapId, to), PAN_REST_MS);
      return;
    }
    if (ctx.view()?.open.id !== mapId || table()?.following !== 'me' || !canMove()) return;
    message = '';
    const result = await ctx.send({ name: 'table.move', mapId, centre: to, follow: true });
    // After another device has taken over, the line about that says enough.
    if (!result.ok && table()?.following === 'me') {
      if (isOn()) say(errorText(result.error));
      else notify(errorText(result.error));
    }
    render();
  }
  stage.onPanEnd((mayGoOn) => {
    window.clearTimeout(panTimer);
    const view = ctx.view();
    if (view?.tableView.following !== 'me') return;
    const { id } = view.open;
    const to = stage.centreInSquares();
    panTimer = window.setTimeout(() => void followTo(id, to), mayGoOn ? PAN_REST_MS : 0);
  });
  stage.onGridMode(() => window.clearTimeout(panTimer));

  return {
    press(from) {
      const start = centre();
      const grab = stage.toSquares(from);
      return {
        drag: {
          move(at) {
            const g = stage.grid();
            if (!g || !canMove() || !table()?.lit) return;
            const to = stage.toSquares(at);
            dragged = snapCentre({ x: start.x + to.x - grab.x, y: start.y + to.y - grab.y }, g.cols, g.rows);
            draw();
          },
          drop() {
            const to = dragged;
            dragged = null;
            if (to) void move(to);
            draw();
          },
          cancel() {
            dragged = null;
            draw();
          },
        },
        tap: () => undefined,
      };
    },
    arrow: (dx, dy, shift) => step(dx, dy, shift ? FAR : 1),
    clear: () => false,
    leave() {
      dragged = null;
      message = '';
    },
    render,
  };
}
