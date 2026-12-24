/** Moving the corners by mouse and keys, while the DM has step 2 of the table fit open. */
import { checkFit, withCorner } from '../../shared/fit.ts';
import type { Command, CornerIndex, Corners, ErrorCode, FitDraft, Point, Screen } from '../../shared/protocol.ts';
import type { Connection } from '../common/connection.ts';

/** The most one fit.nudge may move a corner each way. */
const MAX_NUDGE_PX = 20;
/** How near a click must be to pick up a corner, in CSS px. */
const PICK_PX = 60;

export interface CornerDeps {
  /** Null unless step 2 is open. */
  draft(): FitDraft | null;
  screen(): Screen;
  request: Connection['request'];
  send(cmd: Command): void;
  showError(error: ErrorCode): void;
  redraw(): void;
}

export interface CornerControl {
  /** The draft's corners, with the one that is being carried. */
  corners(draft: FitDraft): Corners;
  /** Puts a carried corner back. */
  letGo(): void;
}

const cornerIndex = (n: number): CornerIndex | null =>
  n === 0 || n === 1 || n === 2 || n === 3 ? n : null;

export function createCornerControl(deps: CornerDeps): CornerControl {
  let carry: { corner: CornerIndex; at: Point; grab: Point; dropped: boolean } | null = null;

  /** Selections and nudges not yet sent, in order. A step of 0, 0 only selects. */
  let queued: { corner: CornerIndex; dx: number; dy: number }[] = [];
  let nudging = false;

  /** One nudge at a time, so a held key never outruns the connection. */
  async function sendQueued(): Promise<void> {
    if (nudging) return;
    nudging = true;
    for (let head = queued[0]; head && deps.draft(); head = queued[0]) {
      const { corner } = head;
      const clamp = (n: number): number => Math.min(Math.max(n, -MAX_NUDGE_PX), MAX_NUDGE_PX);
      const dx = clamp(head.dx);
      const dy = clamp(head.dy);
      head.dx -= dx;
      head.dy -= dy;
      if (head.dx === 0 && head.dy === 0) queued.shift();
      if (dx === 0 && dy === 0) {
        deps.send({ name: 'fit.select', corner });
        continue;
      }
      const result = await deps.request({ name: 'fit.nudge', corner, dx, dy });
      if (result.ok) continue;
      if (result.error === 'lost') break;
      deps.showError(result.error);
    }
    queued = [];
    nudging = false;
  }

  /** Moves made while one is on its way are added together. */
  function queueCorner(corner: CornerIndex, dx = 0, dy = 0): void {
    const last = queued.at(-1);
    if (last?.corner === corner) {
      last.dx += dx;
      last.dy += dy;
    } else {
      queued.push({ corner, dx, dy });
    }
    void sendQueued();
  }

  document.addEventListener('click', (e) => {
    const draft = deps.draft();
    if (!draft || e.detail === 0) return;
    if (carry) {
      if (carry.dropped) return;
      const dropped = carry;
      dropped.dropped = true;
      void deps.request({ name: 'fit.corner', corner: dropped.corner, to: dropped.at }).then((result) => {
        if (carry === dropped) carry = null;
        deps.redraw();
        if (!result.ok && result.error !== 'lost') deps.showError(result.error);
      });
      return;
    }
    const { dpr } = deps.screen();
    const near = draft.corners
      .map((p, i) => ({ i, p, distance: Math.hypot(p.x / dpr - e.clientX, p.y / dpr - e.clientY) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!near || near.distance > PICK_PX) return;
    const corner = cornerIndex(near.i);
    if (corner === null) return;
    carry = {
      corner, at: near.p, dropped: false,
      grab: { x: near.p.x - e.clientX * dpr, y: near.p.y - e.clientY * dpr },
    };
    queueCorner(corner);
  });

  document.addEventListener('pointermove', (e) => {
    const draft = deps.draft();
    if (!draft || !carry || carry.dropped) return;
    const screen = deps.screen();
    const clamp = (n: number, max: number): number => Math.min(Math.max(n, 0), max);
    const at = {
      x: clamp(e.clientX * screen.dpr + carry.grab.x, screen.w),
      y: clamp(e.clientY * screen.dpr + carry.grab.y, screen.h),
    };
    const corners = withCorner(draft.corners, carry.corner, at);
    // An impossible shape is not drawn: the corner stays at the last good place.
    if (checkFit({ screen, corners, widthIn: draft.widthIn, heightIn: draft.heightIn }) !== 'ok') return;
    carry.at = at;
    deps.redraw();
  });

  document.addEventListener('keydown', (e) => {
    const draft = deps.draft();
    if (!draft || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      carry = null;
      deps.redraw();
      return;
    }
    const corner = cornerIndex(Number(e.key) - 1);
    if (corner !== null) {
      // Remembered at once, so an arrow pressed before the next view moves this corner.
      draft.selected = corner;
      queueCorner(corner);
      return;
    }
    const delta = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    }[e.key];
    if (!delta) return;
    e.preventDefault();
    const step = e.shiftKey ? 20 : 1;
    const [dx = 0, dy = 0] = delta;
    // A selection still waiting to be sent is newer than the view.
    queueCorner(queued.at(-1)?.corner ?? draft.selected, dx * step, dy * step);
  });

  return {
    corners: (draft) => (carry ? withCorner(draft.corners, carry.corner, carry.at) : draft.corners),
    letGo() {
      carry = null;
    },
  };
}
