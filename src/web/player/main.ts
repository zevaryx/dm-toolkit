/**
 * The page around YouTube's player. YouTube's script runs here, on a port of its own, where it can
 * reach nothing of the app. Only the documented player API is used:
 * https://developers.google.com/youtube/iframe_api_reference
 */
import { originAt } from '../../shared/player-origin.ts';
import { parseToPlayer } from '../common/video-messages.ts';
import type { FromPlayer, ToPlayer } from '../common/video-messages.ts';

const STATE = { ended: 0, playing: 1, paused: 2, buffering: 3 } as const;
const STEP_MS = 50;

interface Player {
  playVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(o: { videoId: string; startSeconds: number }): void;
  setVolume(percent: number): void;
  unMute(): void;
  getCurrentTime(): number;
  getPlayerState(): number;
}

interface PlayerOptions {
  width: string; height: string; videoId: string;
  playerVars: Record<string, string | number>;
  events: {
    onReady(): void;
    onStateChange(e: { data: number }): void;
    onError(e: { data: number }): void;
    onAutoplayBlocked(): void;
  };
}

declare global {
  interface Window {
    YT?: { Player: new (host: HTMLElement, options: PlayerOptions) => Player };
    onYouTubeIframeAPIReady?: () => void;
  }
}

type Load = Extract<ToPlayer, { t: 'load' }>;

const appOrigin = originAt(window.location.protocol, window.location.host, -1);

let wanted: Load | null = null;
let player: Player | null = null;
/** The player takes calls only after its first event. */
let isReady = false;
/** Silent until the page that frames this one asks for sound. */
let volume = 0;
let stepping = 0;

function say(message: FromPlayer): void {
  window.parent.postMessage(message, appOrigin);
}

function position(): number {
  const at = player?.getCurrentTime() ?? 0;
  return Number.isFinite(at) ? Math.max(0, at) : 0;
}

function setVolume(percent: number): void {
  volume = percent;
  if (isReady) player?.setVolume(Math.round(percent));
}

function glide(to: number, ms: number): void {
  window.clearInterval(stepping);
  if (ms <= 0) return setVolume(to);
  const from = volume;
  const began = performance.now();
  stepping = window.setInterval(() => {
    const share = Math.min(1, (performance.now() - began) / ms);
    if (share === 1) window.clearInterval(stepping);
    setVolume(from + (to - from) * share);
  }, STEP_MS);
}

function onStateChange({ data }: { data: number }): void {
  switch (data) {
    case STATE.playing: return say({ t: 'state', state: 'playing', atSec: position() });
    case STATE.paused: return say({ t: 'state', state: 'paused', atSec: position() });
    case STATE.buffering: return say({ t: 'state', state: 'buffering', atSec: position() });
    case STATE.ended:
      if (!wanted?.loop) return say({ t: 'state', state: 'ended', atSec: position() });
      player?.seekTo(0, true);
      player?.playVideo();
      return say({ t: 'state', state: 'looped', atSec: 0 });
    default: // not started, or cued
  }
}

function build(): void {
  const host = document.getElementById('player');
  if (player || !wanted || !window.YT || !host) return;
  const { videoId, atSec } = wanted;
  player = new window.YT.Player(host, {
    width: '100%', height: '100%', videoId,
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, start: Math.floor(atSec), origin: window.location.origin },
    events: {
      onReady() {
        isReady = true;
        player?.unMute();
        setVolume(volume);
        // Another video may have been asked for while the player was being made.
        if (wanted && wanted.videoId !== videoId) show(wanted);
        else player?.playVideo();
      },
      onStateChange,
      onError: ({ data }) => say({ t: 'error', code: data }),
      onAutoplayBlocked: () => say({ t: 'blocked' }),
    },
  });
}

function show({ videoId, atSec }: Load): void {
  player?.loadVideoById({ videoId, startSeconds: atSec });
}

function load(next: Load): void {
  const before = wanted;
  wanted = next;
  if (!before) {
    window.onYouTubeIframeAPIReady = build;
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.addEventListener('error', () => say({ t: 'no-script' }));
    document.head.append(script);
    return;
  }
  if (!isReady) return; // onReady looks at `wanted`
  if (before.videoId !== next.videoId) return show(next);
  switch (player?.getPlayerState()) {
    case STATE.paused: return player?.playVideo();
    case STATE.playing:
    case STATE.buffering: return; // only `loop` can be new
    default: show(next);
  }
}

window.addEventListener('message', (e) => {
  if (e.origin !== appOrigin || e.source !== window.parent) return;
  const message = parseToPlayer(e.data);
  if (message?.t === 'load') load(message);
  else if (message) glide(message.to, message.ms);
});

if (window.parent !== window) say({ t: 'ready' });
