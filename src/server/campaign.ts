/** Stub, replaced on merge. */
import type { ErrorCode } from '../shared/protocol.ts';

export class Refused extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}
