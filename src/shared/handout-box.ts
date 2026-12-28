/** Where a handout lies on the table's screen, flat to it, in CSS pixels. Used by the preview too. */
import type { Size } from './camera.ts';
import type { QuarterTurn, ScreenCorner } from './protocol.ts';
import { VIDEO } from './table-view.ts';

/** Free at the screen's edges, beside the video and between the two texts. */
const GAP = 40;

export interface Box { left: number; top: number; w: number; h: number }

/** The screen without its edges. A side that has no room is 0. */
function between(left: number, top: number, right: number, bottom: number): Box {
  return { left, top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

/** Free of the video, on the side of it that is farther from its corner. */
function beside({ w, h }: Size, corner: ScreenCorner | null): Box {
  const taken = corner === null ? 0 : VIDEO.margin + VIDEO.w;
  return corner?.endsWith('left')
    ? between(taken + GAP, GAP, w - GAP, h - GAP)
    : between(GAP, GAP, w - taken - GAP, h - GAP);
}

function aboveOrBelow({ w, h }: Size, corner: ScreenCorner): Box {
  const taken = VIDEO.margin + VIDEO.h;
  return corner.startsWith('top')
    ? between(GAP, taken + GAP, w - GAP, h - GAP)
    : between(GAP, GAP, w - GAP, h - taken - GAP);
}

/** The picture as it lies: for a quarter turn the box is as wide as the picture is high. */
export function pictureBox(
  screen: Size, picture: Size, turn: QuarterTurn, corner: ScreenCorner | null,
): Box {
  const lying = turn === 90 || turn === 270 ? { w: picture.h, h: picture.w } : picture;
  const scaleIn = (room: Box): number => Math.min(room.w / lying.w, room.h / lying.h);
  let room = beside(screen, corner);
  if (corner !== null) {
    const other = aboveOrBelow(screen, corner);
    if (scaleIn(other) > scaleIn(room)) room = other;
  }
  const scale = scaleIn(room);
  const w = lying.w * scale;
  const h = lying.h * scale;
  return { left: room.left + (room.w - w) / 2, top: room.top + (room.h - h) / 2, w, h };
}

/** A text lies there twice, once for each long side of the table. */
export function textBoxes(screen: Size, corner: ScreenCorner | null): { upper: Box; lower: Box } {
  const { left, top, w, h } = beside(screen, corner);
  const half = Math.max(0, (h - GAP) / 2);
  return { upper: { left, top, w, h: half }, lower: { left, top: top + half + GAP, w, h: half } };
}

export interface TextPlace { box: Box; isTurned: boolean }

/** Where a text lies: for both long sides, or once on the whole free area. All boxes are the same size. */
export function textPlaces(
  screen: Size, corner: ScreenCorner | null, bothSides: boolean,
): readonly [TextPlace, ...TextPlace[]] {
  if (!bothSides) return [{ box: beside(screen, corner), isTurned: false }];
  const { upper, lower } = textBoxes(screen, corner);
  return [{ box: upper, isTurned: true }, { box: lower, isTurned: false }];
}

/** Smaller letters are too hard to read at the table. */
export const minLetterPx = (screen: Size): number => screen.h / 36;
