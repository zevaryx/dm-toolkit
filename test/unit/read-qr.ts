import { Buffer } from 'node:buffer';
import jsqr from 'jsqr';

/** What another program reads from a picture of a QR code, or null. `pixels`: RGBA. */
export function readQr(pixels: Uint8Array, width: number, height: number): string | null {
  const found = jsqr.default(Uint8ClampedArray.from(pixels), width, height);
  // From the bytes: its own text leaves out what it cannot read.
  return found && Buffer.from(found.binaryData).toString('utf8');
}
