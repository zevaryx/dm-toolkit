/** PLACEHOLDER with the interface from the design. Replaced by the real file on merge. */
import type { Grid } from '../shared/protocol.ts';

export type ImageError = 'not-a-picture' | 'too-many-pixels' | 'damaged' | 'save-failed' | 'cancelled';
export class ImageFailure extends Error {
  code: ImageError;
  size: { w: number; h: number } | null;
  constructor(code: ImageError, size: { w: number; h: number } | null = null) {
    super(code);
    this.code = code;
    this.size = size;
  }
}
export interface PreparedPicture { pictureId: string; widthPx: number; heightPx: number }
export interface Images {
  prepare(file: string, signal?: AbortSignal): Promise<PreparedPicture>;
  cut(picture: PreparedPicture, grid: Grid): Promise<{ gridId: string; tilePx: number }>;
  read(pictureId: string, file: 'picture.jpg' | 'thumb.jpg'): Promise<Buffer | null>;
  cleanTile(pictureId: string, gridId: string, index: number): Promise<Buffer>;
  sweep(inUse: { pictureIds: Set<string>; gridIds: Set<string> }): Promise<void>;
  close(): Promise<void>;
}
export function createImages(_dataDir: string): Images {
  const missing = (): Promise<never> => Promise.reject(new Error('images.ts is a placeholder.'));
  const nothing = (): Promise<void> => Promise.resolve();
  return { prepare: missing, cut: missing, read: missing, cleanTile: missing, sweep: nothing, close: nothing };
}
