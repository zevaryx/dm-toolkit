const SILENT_BELOW = 0.001;
const MOST_SKIPPED_S = 0.06;

/**
 * Where a loop starts and ends, in seconds, without the silence that MP3 encoders add at both ends.
 * More than 60 ms is taken for a pause that belongs to the sound.
 */
export function loopPoints(channels: readonly Float32Array[], rate: number): { start: number; end: number } {
  const length = channels[0]?.length ?? 0;
  const most = Math.round(MOST_SKIPPED_S * rate);
  const isSilent = (i: number): boolean => channels.every((samples) => Math.abs(samples[i] ?? 0) < SILENT_BELOW);
  let first = 0;
  while (first < most && isSilent(first)) first += 1;
  let last = length;
  while (last > length - most && isSilent(last - 1)) last -= 1;
  return first < last ? { start: first / rate, end: last / rate } : { start: 0, end: length / rate };
}
