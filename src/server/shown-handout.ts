/** The handout that is up. In memory only and synchronous, so its address dies in the step that takes it down. */
import type { QrCode, QuarterTurn, TableHandout } from '../shared/protocol.ts';
import { newId } from './campaign.ts';

export type HandoutContent =
  | { kind: 'text'; text: string }
  | { kind: 'code'; code: QrCode }
  | { kind: 'picture'; w: number; h: number; turn: QuarterTurn; jpeg: Buffer };

/** Ready to be put up without waiting. */
export interface ReadyHandout { id: string; name: string; content: HandoutContent }

export interface ShownHandout {
  /** Always with a new address. */
  put(handout: { id: string; name: string }, content: HandoutContent): void;
  /** Keeps the address. Does nothing if another handout is up. */
  update(handoutId: string, change: { name?: string; text?: string; turn?: QuarterTurn }): void;
  /** False if none was up. */
  takeDown(): boolean;
  /** `view.id` is the address. The id and the name are for the DM only. */
  up(): { id: string; name: string; view: TableHandout } | null;
  /** The one that is up, to put it up again later. */
  now(): ReadyHandout | null;
  /** Null for unknown and dead addresses alike, and for a text. */
  picture(address: string): Buffer | null;
}

export function createShownHandout(): ShownHandout {
  let shown: { id: string; name: string; address: string; content: HandoutContent } | null = null;

  function view(address: string, content: HandoutContent): TableHandout {
    switch (content.kind) {
      case 'text': return { id: address, kind: 'text', text: content.text };
      case 'code': return { id: address, kind: 'code', code: content.code };
      case 'picture': return { id: address, kind: 'picture', w: content.w, h: content.h, turn: content.turn };
    }
  }

  return {
    put({ id, name }, content) {
      shown = { id, name, address: newId(), content };
    },
    update(handoutId, { name, text, turn }) {
      if (shown?.id !== handoutId || shown.content.kind === 'code') return;
      const { content } = shown;
      shown = {
        ...shown, name: name ?? shown.name,
        content: content.kind === 'text'
          ? { ...content, text: text ?? content.text }
          : { ...content, turn: turn ?? content.turn },
      };
    },
    takeDown() {
      const wasUp = shown !== null;
      shown = null;
      return wasUp;
    },
    up: () => shown && { id: shown.id, name: shown.name, view: view(shown.address, shown.content) },
    now: () => shown && { id: shown.id, name: shown.name, content: shown.content },
    picture: (address) =>
      (shown?.address === address && shown.content.kind === 'picture' ? shown.content.jpeg : null),
  };
}
