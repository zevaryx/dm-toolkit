/** Makes the sound of an output device. Silent for now: nothing is played or reported. */
import type { SoundOut, SoundStatus } from '../../shared/protocol.ts';

export interface Output {
  /** Call inside a tap. Resolves to whether sound is allowed, within 500 ms. */
  unlock(): Promise<boolean>;
  ready(): boolean;
  update(out: SoundOut | null, lateMs: number): void;    // null: not an output any more
  lost(sinceMs: number | null): void;                    // time since the server was last heard; null: back
  audio(): AudioContext | null;                          // for the load test
}

export function createOutput(_o: {
  videoHost: HTMLElement; send(status: SoundStatus): void; onChange(): void;
}): Output {
  let allowed = false;
  return {
    unlock() {
      allowed = true;
      return Promise.resolve(true);
    },
    ready: () => allowed,
    update: () => undefined,
    lost: () => undefined,
    audio: () => null,
  };
}
