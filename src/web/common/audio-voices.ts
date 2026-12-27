/** One sound that is heard: a decoded buffer, or a long file in an <audio> element. */
import type { ElementPool, Slot } from './element-pool.ts';
import { createFader } from './fader.ts';
import type { Fader } from './fader.ts';
import { loopPoints } from './loop-points.ts';

const VOLUME_S = 0.2;
/** How long the end and the start of a long ambience sound overlap. */
const OVERLAP_S = 2;
/** Cleaning up waits a little longer than the fade. */
const CLEAN_UP_MS = 100;

/** The loudness of a volume setting of 0 to 100. */
export function gainOf(percent: number): number {
  return (percent / 100) ** 2;
}

export interface Voice {
  /** The sound's own volume, 0 to 100. */
  volume(percent: number): void;
  loop(on: boolean): void;
  /** Fades out and ends. */
  leave(seconds: number): void;
}

export interface VoiceSettings {
  context: AudioContext; to: AudioNode;
  volume: number; loop: boolean;
  /** Where to start, in seconds. */
  at: number; fadeIn: number;
}

function gain(context: AudioContext, to: AudioNode, first: number): { node: GainNode; fader: Fader } {
  const node = context.createGain();
  const fader = createFader(node.gain, context, first);
  node.connect(to);
  return { node, fader };
}

export function playBuffer(buffer: AudioBuffer, s: VoiceSettings): Voice {
  const { context } = s;
  const level = gain(context, s.to, gainOf(s.volume));
  const fade = gain(context, level.node, s.fadeIn > 0 ? 0 : 1);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(fade.node);
  source.onended = () => level.node.disconnect();
  let at = s.at;
  if (s.loop) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const { start, end } = loopPoints(channels, buffer.sampleRate);
    source.loopStart = start;
    source.loopEnd = end;
    at = at < start ? start : start + ((at - start) % (end - start));
  }
  source.loop = s.loop;
  source.start(0, at);
  if (s.fadeIn > 0) fade.fader.to(1, s.fadeIn);
  return {
    volume: (percent) => level.fader.to(gainOf(percent), VOLUME_S),
    loop: (on) => void (source.loop = on),
    leave(seconds) {
      fade.fader.to(0, seconds);
      source.stop(context.currentTime + seconds);
    },
  };
}

export interface FileSettings extends VoiceSettings {
  pool: ElementPool; url: string; durationS: number;
  /** Repeats by overlapping the end with the start, instead of with the element's own `loop`. */
  overlap: boolean;
  after(ms: number, run: () => void): () => void;
  onPlaying(): void;
  onFailed(why: 'blocked' | 'cannot-play'): void;
  /** Nothing uses the file any more. */
  onGone(): void;
}

/** Null if every element is in use. */
export function playFile(s: FileSettings): Voice | null {
  const { context } = s;
  const level = gain(context, s.to, gainOf(s.volume));
  let isLooping = s.loop;
  let isOver = false;
  let using = 0;
  let current: { slot: Slot; fade: Fader } | null = null;

  function letGo(slot: Slot): void {
    slot.release();
    using -= 1;
    if (using > 0) return;
    level.node.disconnect();
    s.onGone();
  }

  function fadeOut(part: { slot: Slot; fade: Fader }, seconds: number): void {
    part.slot.leaving = true;
    part.fade.to(0, seconds);
    s.after(seconds * 1000 + CLEAN_UP_MS, () => letGo(part.slot));
  }

  function start(slot: Slot, at: number, fadeIn: number): void {
    const { element, node } = slot;
    const { node: fadeNode, fader } = gain(context, level.node, 0);
    node.connect(fadeNode);
    using += 1;
    current = { slot, fade: fader };
    const isCurrent = (): boolean => !isOver && current?.slot === slot;
    const fail = (why: 'blocked' | 'cannot-play'): void => {
      if (isCurrent()) s.onFailed(why);
    };

    function startAgain(): void {
      if (!isCurrent() || !isLooping || !s.overlap) return;
      const next = s.pool.take(false);
      if (next) {
        fadeOut({ slot, fade: fader }, OVERLAP_S);
        start(next, 0, OVERLAP_S);
      } else if (element.ended) {
        element.currentTime = 0;
        play();
      }
    }
    function play(): void {
      element.play().then(() => {
        if (!isCurrent()) return;
        fader.to(1, fadeIn);
        s.onPlaying();
      }, (error: unknown) => {
        const name = error instanceof Error ? error.name : '';
        // AbortError: the element was stopped before it began.
        if (name !== 'AbortError') fail(name === 'NotAllowedError' ? 'blocked' : 'cannot-play');
      });
    }

    element.loop = isLooping && !s.overlap;
    element.onloadedmetadata = () => {
      if (at > 0) element.currentTime = at;
    };
    element.ontimeupdate = () => {
      if (s.durationS - element.currentTime <= OVERLAP_S) startAgain();
    };
    element.onended = startAgain;
    element.onerror = () => fail('cannot-play');
    element.src = s.url;
    play();
  }

  const first = s.pool.take(true);
  if (!first) return null;
  start(first, s.at, s.fadeIn);
  return {
    volume: (percent) => level.fader.to(gainOf(percent), VOLUME_S),
    loop(on) {
      isLooping = on;
      if (current) current.slot.element.loop = on && !s.overlap;
    },
    leave(seconds) {
      if (isOver) return;
      isOver = true;
      if (current) fadeOut(current, seconds);
    },
  };
}
