/** Straight fades of one audio setting. They run on the audio clock, so a slow page cannot disturb them. */
export interface Fader {
  /** Goes on from wherever a running fade is. `wait`: seconds until it starts. */
  to(value: number, seconds: number, wait?: number): void;
  /** The value now. */
  now(): number;
}

export function createFader(param: AudioParam, context: BaseAudioContext, first: number): Fader {
  // Kept here, because browsers do not agree on what `param.value` says during a fade.
  let fade = { from: first, to: first, start: 0, end: 0 };
  param.setValueAtTime(first, context.currentTime);

  function now(): number {
    const { from, to, start, end } = fade;
    const t = context.currentTime;
    if (t >= end) return to;
    return t <= start ? from : from + ((to - from) * (t - start)) / (end - start);
  }

  return {
    now,
    to(value, seconds, wait = 0) {
      const from = now();
      const start = context.currentTime + wait;
      const end = start + seconds;
      fade = { from, to: value, start, end };
      param.cancelScheduledValues(context.currentTime);
      param.setValueAtTime(from, context.currentTime);
      if (wait > 0) param.setValueAtTime(from, start);
      if (seconds > 0) param.linearRampToValueAtTime(value, end);
      else param.setValueAtTime(value, start);
    },
  };
}
