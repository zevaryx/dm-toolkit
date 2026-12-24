import type { TestReason, TestResult, TestSample } from './protocol.ts';

const TEST_SECONDS = 120;
const IGNORED_SECONDS = 10;
const MIN_AVERAGE_FPS = 30;
const MIN_LOWEST_FPS = 24;

/** Verdict for a test that ran to the end. The first 10 seconds are ignored. */
export function summarise(
  samples: TestSample[],
  smooth: boolean,
  withVideo: boolean,
  finishedAt: string,
): TestResult {
  // A second with no sample counts as 0 frames.
  const frames = new Array<number>(TEST_SECONDS - IGNORED_SECONDS).fill(0);
  let videoStalls = 0;
  let soundOk = true;
  for (const s of samples) {
    if (s.second < IGNORED_SECONDS || s.second >= TEST_SECONDS) continue;
    frames[s.second - IGNORED_SECONDS] = s.frames;
    if (withVideo) videoStalls = Math.max(videoStalls, s.videoStalls);
    soundOk &&= s.soundOk;
  }
  const averageFps = frames.reduce((sum, n) => sum + n, 0) / frames.length;
  const lowestFps = Math.min(...frames);
  const measured = { withVideo, averageFps, lowestFps, videoStalls, finishedAt };

  if (!soundOk) return { verdict: 'not-finished', reasons: ['no-sound'], ...measured };

  const reasons: TestReason[] = [];
  if (averageFps < MIN_AVERAGE_FPS || lowestFps < MIN_LOWEST_FPS) reasons.push('slow-picture');
  if (videoStalls > 0) reasons.push('video-stalls');
  if (!smooth) reasons.push('stutter-reported');
  return { verdict: reasons.length === 0 ? 'pass' : 'fail', reasons, ...measured };
}
