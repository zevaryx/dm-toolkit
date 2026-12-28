/** Press, drag, pinch and wheel on a map with its own pan and zoom. */
import { panBy, zoomAt } from '../../shared/camera.ts';
import type { Camera, Size } from '../../shared/camera.ts';
import type { Point } from '../../shared/protocol.ts';

/** A press that travels further than this is a drag. */
const DRAG_PX = 8;
const WHEEL_LINE_PX = 16;
const WHEEL_SPEED = 0.0015;
/** A trackpad pinch arrives as small wheel steps with Ctrl. */
const PINCH_SPEED = 0.01;

/** What one finger or the mouse does. All points are CSS px from the top left of the host. */
export interface Gesture {
  /** Without `drag`, dragging pans the map. */
  drag?: { move(at: Point): void; drop(at: Point): void; cancel(): void };
  tap(at: Point): void;
}

export interface GestureOptions {
  /** Has `data-moving` during a drag or a pan. */
  host: HTMLElement;
  /** Selector of the parts of the host that are not the map. */
  ignore: string;
  isReady(): boolean;
  choose(at: Point): Gesture;
  size(): Size; picture(): Size; camera(): Camera;
  setCamera(next: Camera): void;
  /** Zoom works around the middle of the host, not around the pointer. */
  zoomFromMiddle(): boolean;
  /** After a pan, or a pinch that also panned. */
  onPanEnd(): void;
}

export interface Gestures {
  /** A finger or the mouse button is down on the map. */
  isPressed(): boolean;
  /** True if there was one. A pan goes back to where it began. */
  cancelDrag(): boolean;
  /** Ends a press that would act on what is gone. A pan goes on. */
  dropPress(): void;
  /** Every finger that is down does nothing more. */
  spend(): void;
  /** Call after setting the camera for another picture. A pan goes on from there, and a pinch ends. */
  newPicture(): void;
}

type Active =
  | { kind: 'press'; pointer: number; from: Point; gesture: Gesture; dragging: boolean; camera: Camera }
  | { kind: 'pinch'; from: Point; middle: Point; spread: number; panned: boolean }
  /** Waits until every finger is up, so that the last one of a pinch does nothing. */
  | { kind: 'spent' };

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const between = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const clamp = (n: number, min: number, max: number): number => Math.min(Math.max(n, min), max);

export function createGestures(o: GestureOptions): Gestures {
  const { host } = o;
  const pointers = new Map<number, Point>();
  let active: Active | null = null;

  const pointOf = (e: MouseEvent): Point => {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const zoomed = (factor: number, at: Point): Camera => {
    const { w, h } = o.size();
    return zoomAt(o.camera(), o.size(), o.picture(), o.zoomFromMiddle() ? { x: w / 2, y: h / 2 } : at, factor);
  };

  host.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!o.isReady()) return;
    const px = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : WHEEL_LINE_PX);
    o.setCamera(zoomed(Math.exp(-clamp(px, -300, 300) * (e.ctrlKey ? PINCH_SPEED : WHEEL_SPEED)), pointOf(e)));
  }, { passive: false });

  function stopMoving(): void {
    delete host.dataset['moving'];
  }
  function cancelDrag(): boolean {
    if (active?.kind !== 'press' || !active.dragging) return false;
    const { gesture, camera: before } = active;
    active = { kind: 'spent' };
    stopMoving();
    if (gesture.drag) gesture.drag.cancel();
    else o.setCamera(before);
    return true;
  }

  function startPinch(): void {
    const drag = active?.kind === 'press' && active.dragging ? active.gesture : null;
    drag?.drag?.cancel();
    stopMoving();
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const from = between(a, b);
    active = { kind: 'pinch', from, middle: from, spread: distance(a, b), panned: drag !== null && !drag.drag };
  }

  function pinch(now: Extract<Active, { kind: 'pinch' }>): void {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const at = between(a, b);
    const spread = distance(a, b);
    let camera = now.spread > 0 && spread > 0 ? zoomed(spread / now.spread, at) : o.camera();
    // While the table follows, fingers that only spread must not count as a pan.
    now.panned ||= distance(at, now.from) > DRAG_PX;
    if (now.panned || !o.zoomFromMiddle()) {
      camera = panBy(camera, at.x - now.middle.x, at.y - now.middle.y, o.picture());
    }
    now.middle = at;
    now.spread = spread;
    o.setCamera(camera);
  }

  host.addEventListener('pointerdown', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (e.button !== 0 || !o.isReady() || target?.closest(o.ignore)) return;
    // The first finger, or the mouse: whatever is still known has gone without a word.
    if (e.isPrimary) for (const id of [...pointers.keys()]) release(id, null);
    if (pointers.size === 0) active = null;
    if (pointers.size >= 2) return;
    const at = pointOf(e);
    pointers.set(e.pointerId, at);
    host.setPointerCapture(e.pointerId);
    if (pointers.size === 2) startPinch();
    else active = { kind: 'press', pointer: e.pointerId, from: at, gesture: o.choose(at), dragging: false, camera: o.camera() };
  });
  host.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const at = pointOf(e);
    pointers.set(e.pointerId, at);
    if (active?.kind === 'pinch') {
      pinch(active);
      return;
    }
    if (active?.kind !== 'press' || active.pointer !== e.pointerId) return;
    if (!active.dragging && distance(at, active.from) <= DRAG_PX) return;
    active.dragging = true;
    host.dataset['moving'] = '';
    if (active.gesture.drag) active.gesture.drag.move(at);
    else o.setCamera(panBy(active.camera, at.x - active.from.x, at.y - active.from.y, o.picture()));
  });
  /** `at` is null when the press was cancelled. */
  function release(pointer: number, at: Point | null): void {
    if (!pointers.delete(pointer)) return;
    const was = active;
    active = pointers.size > 0 ? { kind: 'spent' } : null;
    stopMoving();
    if (was?.kind === 'pinch') {
      if (was.panned) o.onPanEnd();
    } else if (was?.kind === 'press' && was.pointer === pointer) {
      const { drag, tap } = was.gesture;
      if (was.dragging && !drag) o.onPanEnd();
      else if (!at) drag?.cancel();
      else if (was.dragging) drag?.drop(at);
      else tap(at);
    }
  }
  host.addEventListener('pointerup', (e) => release(e.pointerId, pointOf(e)));
  host.addEventListener('pointercancel', (e) => release(e.pointerId, null));
  host.addEventListener('lostpointercapture', (e) => {
    if (e.target === host) release(e.pointerId, null);
  });
  // A long press must not open a menu in the middle of a drag.
  host.addEventListener('contextmenu', (e) => {
    if (pointers.size > 0) e.preventDefault();
  });

  return {
    isPressed: () => pointers.size > 0,
    cancelDrag,
    dropPress() {
      if (active?.kind !== 'press' || (active.dragging && !active.gesture.drag)) return;
      if (!cancelDrag()) active = { kind: 'spent' };
    },
    spend() {
      if (!active) return;
      if (active.kind === 'press') active.gesture.drag?.cancel();
      active = { kind: 'spent' };
      stopMoving();
    },
    newPicture() {
      if (active?.kind === 'press') active.camera = o.camera();
      else if (active) active = { kind: 'spent' };
    },
  };
}
