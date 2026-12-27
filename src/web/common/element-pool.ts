/**
 * The <audio> elements for long files. They are made once, inside a tap, because iOS lets only
 * elements that a tap has started play later on.
 */
import type { AudioEnv } from './audio-engine.ts';

const POOL_SIZE = 10;
const RATE = 8000;
const SILENT_SAMPLES = 400;

export interface Slot {
  readonly element: HTMLAudioElement;
  readonly node: MediaElementAudioSourceNode;
  /** Stops the element and gives it back. */
  release(): void;
  /** Fading out: may be taken by another sound that has no element. */
  leaving: boolean;
}

export interface ElementPool {
  /** Call inside a tap. */
  prime(): void;
  /** `force`: cuts off a sound that is fading out if no element is free. */
  take(force: boolean): Slot | null;
}

function silentWav(): ArrayBuffer {
  const bytes = SILENT_SAMPLES * 2;
  const wav = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) wav.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  wav.setUint32(4, 36 + bytes, true);
  text(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // one channel
  wav.setUint32(24, RATE, true);
  wav.setUint32(28, RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  text(36, 'data');
  wav.setUint32(40, bytes, true);
  return wav.buffer;
}

interface Place { element: HTMLAudioElement; node: MediaElementAudioSourceNode; primed: boolean; slot: Slot | null }

export function createElementPool(env: AudioEnv, context: AudioContext): ElementPool {
  const silence = env.objectUrl(silentWav());
  const places: Place[] = Array.from({ length: POOL_SIZE }, () => {
    const element = env.element();
    element.src = silence;
    return { element, node: context.createMediaElementSource(element), primed: false, slot: null };
  });

  function occupy(place: Place): Slot {
    const { element, node } = place;
    const slot: Slot = {
      element, node, leaving: false,
      release() {
        if (place.slot !== slot) return;
        place.slot = null;
        element.onended = element.ontimeupdate = element.onerror = element.onloadedmetadata = null;
        element.pause();
        element.loop = false;
        element.src = silence; // lets go of the file
        node.disconnect();
      },
    };
    place.slot = slot;
    return slot;
  }

  return {
    prime() {
      for (const place of places) {
        if (place.primed || place.slot) continue;
        place.element.play().then(() => {
          place.primed = true;
          if (!place.slot) place.element.pause();
        }, () => undefined); // not inside a tap: tried again at the next one
      }
    },
    take(force) {
      const free = places.find((p) => !p.slot);
      if (free) return occupy(free);
      const leaving = force ? places.find((p) => p.slot?.leaving) : undefined;
      if (!leaving) return null;
      leaving.slot?.release();
      return occupy(leaving);
    },
  };
}
