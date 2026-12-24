/** The DM's pan and zoom. Private to one device. */
import type { Point } from './protocol.ts';

const MAX_ZOOM = 8;

export interface Size { w: number; h: number }
/** `x, y` is the picture point at the middle of the view; `zoom` is CSS px per picture pixel. */
export interface Camera { x: number; y: number; zoom: number }

const clamp = (n: number, min: number, max: number): number => Math.min(Math.max(n, min), max);

export function wholeMap(view: Size, picture: Size): Camera {
  return { x: picture.w / 2, y: picture.h / 2, zoom: Math.min(view.w / picture.w, view.h / picture.h) };
}

export function toScreen(c: Camera, view: Size, p: Point): Point {
  return { x: view.w / 2 + (p.x - c.x) * c.zoom, y: view.h / 2 + (p.y - c.y) * c.zoom };
}

export function toPicture(c: Camera, view: Size, p: Point): Point {
  return { x: c.x + (p.x - view.w / 2) / c.zoom, y: c.y + (p.y - view.h / 2) / c.zoom };
}

/** Moves the map by `dx, dy` CSS pixels, as a drag does. The middle of the view stays on the picture. */
export function panBy(c: Camera, dx: number, dy: number, picture: Size): Camera {
  return {
    x: clamp(c.x - dx / c.zoom, 0, picture.w),
    y: clamp(c.y - dy / c.zoom, 0, picture.h),
    zoom: c.zoom,
  };
}

/** Zooms so that the picture point at screen point `at` stays there, unless the centre would leave. */
export function zoomAt(c: Camera, view: Size, picture: Size, at: Point, factor: number): Camera {
  const min = wholeMap(view, picture).zoom;
  const zoom = clamp(c.zoom * factor, min, Math.max(MAX_ZOOM, min));
  const held = toPicture(c, view, at);
  return {
    x: clamp(held.x - (at.x - view.w / 2) / zoom, 0, picture.w),
    y: clamp(held.y - (at.y - view.h / 2) / zoom, 0, picture.h),
    zoom,
  };
}
