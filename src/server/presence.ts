/** What the server remembers only while DM screens are connected. */
import type { Measure, Square } from '../shared/protocol.ts';

/** A short connection loss keeps Follow on. */
const FOLLOW_AWAY_MS = 60_000;

interface ShownMeasure extends Measure { mapId: string; connId: string }
interface Screen { clientId: string; openMapId: string }

export interface Presence {
  join(connId: string, clientId: string, openMapId: string): void;
  /** False if the connection was not known. */
  leave(connId: string): boolean;
  count(): number;
  open(connId: string, mapId: string): void;
  openMapOf(connId: string): string | null;
  openMaps(): string[];
  /** Moves screens from maps that are gone to another one. */
  leaveMissing(exists: (mapId: string) => boolean, fallback: string): void;

  follow(clientId: string | null): void;
  isFollowed(clientId: string): boolean;
  followingFor(clientId: string): 'me' | 'other' | 'none';

  measure(m: ShownMeasure): void;
  measureOn(mapId: string): { from: Square; to: Square } | null;
  /** Without a map, whatever it is on. False if there was none. */
  dropMeasure(mapId?: string): boolean;
  close(): void;
}

export function createPresence(onFollowLost: () => void): Presence {
  const screens = new Map<string, Screen>();
  let followed: string | null = null;
  let away: NodeJS.Timeout | null = null;
  let shown: ShownMeasure | null = null;

  function stopWaiting(): void {
    if (away) clearTimeout(away);
    away = null;
  }
  function follow(clientId: string | null): void {
    stopWaiting();
    followed = clientId;
  }
  const isHere = (clientId: string): boolean =>
    [...screens.values()].some((screen) => screen.clientId === clientId);

  return {
    join(connId, clientId, openMapId) {
      screens.set(connId, { clientId, openMapId });
      if (clientId === followed) stopWaiting();
    },
    leave(connId) {
      const screen = screens.get(connId);
      if (!screen) return false;
      screens.delete(connId);
      if (shown?.connId === connId) shown = null;
      if (screen.clientId === followed && !isHere(screen.clientId)) {
        stopWaiting();
        away = setTimeout(() => {
          follow(null);
          onFollowLost();
        }, FOLLOW_AWAY_MS);
      }
      return true;
    },
    count: () => screens.size,
    open(connId, mapId) {
      const screen = screens.get(connId);
      if (screen) screen.openMapId = mapId;
      if (shown?.connId === connId && shown.mapId !== mapId) shown = null;
    },
    openMapOf: (connId) => screens.get(connId)?.openMapId ?? null,
    openMaps: () => [...screens.values()].map((screen) => screen.openMapId),
    leaveMissing(exists, fallback) {
      for (const screen of screens.values()) {
        if (!exists(screen.openMapId)) screen.openMapId = fallback;
      }
    },
    follow,
    isFollowed: (clientId) => followed === clientId,
    followingFor: (clientId) => (followed === null ? 'none' : followed === clientId ? 'me' : 'other'),
    measure(m) {
      shown = m;
    },
    measureOn: (mapId) => (shown?.mapId === mapId ? { from: shown.from, to: shown.to } : null),
    dropMeasure(mapId) {
      if (!shown || (mapId !== undefined && shown.mapId !== mapId)) return false;
      shown = null;
      return true;
    },
    close: stopWaiting,
  };
}
