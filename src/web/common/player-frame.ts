/** The iframe with the page around YouTube's player, which is served on the next port. */
import { originAt } from '../../shared/player-origin.ts';
import { parseFromPlayer } from './video-messages.ts';
import type { FromPlayer, ToPlayer } from './video-messages.ts';

export interface PlayerFrame {
  send(message: ToPlayer): void;
  remove(): void;
}

/** Adds a frame to `host`. It takes messages once it has said `ready`. */
export function createPlayerFrame(host: HTMLElement, onMessage: (message: FromPlayer) => void): PlayerFrame {
  const origin = originAt(window.location.protocol, window.location.host, 1);
  const frame = document.createElement('iframe');
  frame.title = 'YouTube video';
  frame.allow = 'autoplay';
  // allow-same-origin gives the page its own origin, not this one: another port is another origin.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.src = `${origin}/player`;

  const receive = (e: MessageEvent): void => {
    if (e.origin !== origin || e.source !== frame.contentWindow) return;
    const message = parseFromPlayer(e.data);
    if (message) onMessage(message);
  };
  window.addEventListener('message', receive);
  host.append(frame);

  return {
    send: (message) => frame.contentWindow?.postMessage(message, origin),
    remove() {
      window.removeEventListener('message', receive);
      frame.remove();
    },
  };
}
