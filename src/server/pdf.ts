/** The form fields of a PDF from a stranger. Decodes nothing else, and follows no script or link. */

export class PdfRefused extends Error {
  readonly reason: 'not-a-pdf' | 'damaged';
  constructor(reason: PdfRefused['reason']) {
    super(`The PDF could not be read: ${reason}`);
    this.reason = reason;
  }
}

// Stub: package P.

/** Field name, trimmed, to its value. The first field of a name wins. Throws PdfRefused. */
export function readFields(_file: Uint8Array): Map<string, string> {
  throw new PdfRefused('damaged');
}
