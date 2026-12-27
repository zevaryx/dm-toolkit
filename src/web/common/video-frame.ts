/** Plays the one YouTube video: its frame, its volume, and what has become of it. */
import type { OutVideo, PlayProblem, PlayState, SoundStatus, Volumes } from '../../shared/protocol.ts';
import { createPlayerFrame } from './player-frame.ts';
import type { PlayerFrame } from './player-frame.ts';
import type { FromPlayer } from './video-messages.ts';

const NO_PLAYER_MS = 10_000;
const NOT_STARTED_MS = 15_000;
const STUCK_MS = 10_000;
const RISE_MS = 3000;
const VOLUME_MS = 200;

export interface VideoFrame {
  /** Null: no video. `leaveMs`: how long a video that ends fades. */
  update(video: OutVideo | null, volumes: Volumes, leaveMs: number): void;
  /** Whether it may play yet. Until then nothing is loaded. */
  allow(allowed: boolean): void;
  /** Fades to silence, or back. */
  silence(on: boolean): void;
  status(): SoundStatus['video'];
}

export interface VideoFrameDeps {
  /** Hidden while it is empty. */
  host: HTMLElement;
  after(ms: number, run: () => void): () => void;
  now(): number;
  onChange(): void;
  /** The player has said where it is. */
  onMoved(): void;
}

interface Shown {
  playId: string; videoId: string; loop: boolean; frame: PlayerFrame;
  state: PlayState; why: PlayProblem | null; ended: boolean;
  /** The last place that is known, and when that was. */
  atMs: number; atTime: number;
  /** The end of the first rise, once it has played. */
  risenAt: number | null;
  cancelLimit(): void;
}

const none = (): void => undefined;

function problemOf(code: number): PlayProblem {
  if (code === 2 || code === 100) return 'gone';
  return code === 101 || code === 150 ? 'no-embed' : 'player-error';
}

export function createVideoFrame({ host, after, now, onChange, onMoved }: VideoFrameDeps): VideoFrame {
  let wanted: OutVideo | null = null;
  let level = 0;
  let isAllowed = false;
  let isSilent = false;
  let shown: Shown | null = null;
  /** An old video is fading out. */
  let isLeaving = false;
  host.hidden = true;

  function setState(s: Shown, state: PlayState, why: PlayProblem | null = null): void {
    s.state = state;
    s.why = why;
    onChange();
  }

  function load(s: Shown): void {
    s.frame.send({ t: 'load', videoId: s.videoId, atSec: s.atMs / 1000, loop: s.loop });
  }

  /** What it changes to if nothing is heard from the player before then. */
  function limit(s: Shown, ms: number, why: PlayProblem): void {
    s.cancelLimit();
    s.cancelLimit = after(ms, () => setState(s, 'failed', why));
  }

  /** For failures that waiting does not put right. The others keep the player, which may go on. */
  function giveUp(s: Shown, why: PlayProblem): void {
    s.cancelLimit();
    s.frame.remove();
    host.hidden = true;
    setState(s, 'failed', why);
  }

  function setVolume(s: Shown, ms: number): void {
    if (s.risenAt === null) return; // it rises when it first plays
    s.frame.send({ t: 'volume', to: isSilent ? 0 : level, ms: Math.max(ms, s.risenAt - now()) });
  }

  function receive(s: Shown, message: FromPlayer): void {
    switch (message.t) {
      case 'ready':
        load(s);
        limit(s, NOT_STARTED_MS, 'not-started');
        return;
      case 'no-script': return giveUp(s, 'no-internet');
      case 'error': return giveUp(s, problemOf(message.code));
      case 'blocked':
        s.cancelLimit();
        return setState(s, 'blocked');
      case 'state': break;
    }
    // Until it plays it says 0, wherever it was asked to start.
    if (s.risenAt !== null || message.state === 'playing') {
      s.atMs = message.atSec * 1000;
      s.atTime = now();
      onMoved();
    }
    switch (message.state) {
      case 'playing':
        s.cancelLimit();
        if (s.risenAt === null) {
          s.risenAt = now() + RISE_MS;
          setVolume(s, RISE_MS);
        }
        return setState(s, 'playing');
      case 'paused':
        s.cancelLimit();
        return setState(s, 'paused');
      case 'buffering':
        // Before it has played, the limit for starting goes on.
        if (s.risenAt !== null && s.state !== 'failed') limit(s, STUCK_MS, 'stuck');
        return onChange();
      case 'ended':
        s.cancelLimit();
        s.ended = true;
        return onChange();
      case 'looped': return onChange();
    }
  }

  function open(video: OutVideo): void {
    const s: Shown = {
      playId: video.playId, videoId: video.videoId, loop: video.loop, state: 'starting', why: null, ended: false,
      atMs: video.atMs, atTime: now(), risenAt: null, cancelLimit: none,
      frame: createPlayerFrame(host, (message) => receive(s, message)),
    };
    shown = s;
    // The frame says `ready` as soon as its own page has loaded, before anything comes from YouTube.
    s.cancelLimit = after(NO_PLAYER_MS, () => giveUp(s, 'no-player'));
    host.hidden = false;
    onChange();
  }

  function close(s: Shown, ms: number): void {
    shown = null;
    s.cancelLimit();
    const finish = (): void => {
      s.frame.remove();
      isLeaving = false;
      host.hidden = true;
      bringInLine(0);
      onChange();
    };
    const fadeMs = isSilent || s.ended || s.state !== 'playing' ? 0 : ms;
    if (fadeMs === 0) return finish();
    s.frame.send({ t: 'volume', to: 0, ms: fadeMs });
    isLeaving = true;
    after(fadeMs, finish);
  }

  function bringInLine(leaveMs: number): void {
    if (shown && shown.playId !== wanted?.playId) {
      if (wanted && wanted.videoId === shown.videoId && shown.state === 'paused') {
        // Continue: the same video goes on in the same player.
        shown.playId = wanted.playId;
        shown.loop = wanted.loop;
        load(shown);
        limit(shown, NOT_STARTED_MS, 'not-started');
        setState(shown, 'starting');
      } else {
        close(shown, leaveMs);
      }
    } else if (shown && wanted && shown.loop !== wanted.loop) {
      shown.loop = wanted.loop;
      load(shown);
    }
    // Two players never run at once, so a new video waits for the old one to fade.
    if (wanted && !shown && !isLeaving && isAllowed) open(wanted);
  }

  return {
    update(video, volumes, leaveMs) {
      wanted = video;
      const next = video ? (volumes[video.group] * video.volume) / 100 : level;
      const isNew = next !== level;
      level = next;
      bringInLine(leaveMs);
      if (shown && isNew) setVolume(shown, VOLUME_MS);
    },
    allow(allowed) {
      isAllowed = allowed;
      bringInLine(0);
    },
    silence(on) {
      if (isSilent === on) return;
      isSilent = on;
      if (shown) setVolume(shown, RISE_MS);
    },
    status() {
      if (!wanted) return null;
      const { playId } = wanted;
      if (shown?.playId !== playId) {
        return { playId, state: isAllowed ? 'starting' : 'blocked', why: null, atMs: wanted.atMs, ended: false };
      }
      const { state, why, ended, atMs, atTime } = shown;
      return { playId, state, why, ended, atMs: Math.round(atMs + (state === 'playing' ? now() - atTime : 0)) };
    },
  };
}
