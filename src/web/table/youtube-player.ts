/** The official YouTube player. Its script is fetched only for a load test with video. */
export const YT_STATE = { ended: 0, playing: 1, buffering: 3 } as const;

export interface Player {
  playVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  destroy(): void;
}

export interface PlayerEvents {
  onState(state: number, player: Player): void;
  onFailed(): void;
}

interface PlayerOptions {
  width: string; height: string; videoId: string;
  playerVars: Record<string, string | number>;
  events: {
    onReady(e: { target: Player }): void;
    onStateChange(e: { target: Player; data: number }): void;
    onError(): void;
    onAutoplayBlocked(): void;
  };
}

declare global {
  interface Window {
    YT?: { Player: new (host: HTMLElement, options: PlayerOptions) => Player };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let loaded = false;

/** True once YouTube's script has been added to this page. */
export const scriptLoaded = (): boolean => loaded;

/**
 * YouTube's script runs with this page's origin, so it must never run where it could use a DM's
 * sign-in. Anything but a clear "not signed in" counts as unsafe.
 */
async function signedOut(): Promise<boolean> {
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    const body: unknown = await response.json();
    return response.ok && typeof body === 'object' && body !== null && 'signedIn' in body
      && body.signedIn === false;
  } catch {
    return false; // reported by the caller as a video that could not load
  }
}

/** Puts a player into `container`. Returns a function that removes it. */
export function createPlayer(container: HTMLElement, videoId: string, on: PlayerEvents): () => void {
  let player: Player | null = null;
  let removed = false;

  const build = (): void => {
    if (removed || !window.YT) return;
    const host = document.createElement('div'); // replaced by the iframe
    container.replaceChildren(host);
    player = new window.YT.Player(host, {
      width: '480',
      height: '270',
      videoId,
      playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: window.location.origin },
      events: {
        onReady: (e) => e.target.playVideo(),
        onStateChange: (e) => {
          if (!removed) on.onState(e.data, e.target);
        },
        onError: () => {
          if (!removed) on.onFailed();
        },
        onAutoplayBlocked: () => {
          if (!removed) on.onFailed();
        },
      },
    });
  };

  const load = async (): Promise<void> => {
    const safe = await signedOut();
    if (removed) return;
    if (!safe) {
      on.onFailed();
      return;
    }
    loaded = true;
    window.onYouTubeIframeAPIReady = build;
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.addEventListener('error', () => {
      if (!removed) on.onFailed();
    });
    document.head.append(script);
  };

  if (window.YT) build();
  else void load();

  return () => {
    removed = true;
    player?.destroy();
    container.replaceChildren();
  };
}
