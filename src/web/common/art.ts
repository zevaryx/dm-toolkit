/**
 * The token pictures. The starter set is fetched once at the start, so no request ever tells which one of them is in
 * play. A portrait is fetched when it is first drawn, and forgotten when no view names it any more.
 */
import { artUrl } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';

const RETRY_MS = 3000;
const PORTRAIT = /^portrait\/[A-Za-z0-9_-]{22}$/;

export interface Art {
  /** Null until the picture has been fetched. */
  url(id: string): string | null;
  /** Call with all that a new view names. */
  keepOnly(ids: readonly string[]): void;
}

/** `dead`: the address is unknown to the server, and stays so. */
async function fetchPicture(id: string): Promise<string | 'dead' | 'offline'> {
  try {
    const response = await fetch(artUrl(id));
    if (!response.ok) return response.status === 404 ? 'dead' : 'offline';
    return URL.createObjectURL(await response.blob());
  } catch {
    return 'offline';
  }
}

export function loadArt(onLoad: () => void): Art {
  const urls = new Map<string, string>();
  /** By address. Null while it is fetched, and for one that is dead. */
  const portraits = new Map<string, string | null>();

  async function load(id: string): Promise<boolean> {
    const url = await fetchPicture(id);
    if (url === 'dead' || url === 'offline') return false; // tried again below
    urls.set(id, url);
    return true;
  }

  async function loadAll(ids: readonly string[]): Promise<void> {
    const loaded = await Promise.all(ids.map(load));
    if (loaded.includes(true)) onLoad();
    const missing = ids.filter((_, i) => !loaded[i]);
    if (missing.length > 0) window.setTimeout(() => void loadAll(missing), RETRY_MS);
  }

  async function loadPortrait(id: string): Promise<void> {
    const url = await fetchPicture(id);
    const isWanted = portraits.get(id) === null;
    if (url === 'offline') {
      if (isWanted) window.setTimeout(() => portraits.has(id) && void loadPortrait(id), RETRY_MS);
    } else if (url !== 'dead') {
      if (!isWanted) return URL.revokeObjectURL(url);
      portraits.set(id, url);
      onLoad();
    }
  }

  void loadAll(STARTER_TOKENS.map(({ id }) => id));
  return {
    url(id) {
      if (!PORTRAIT.test(id)) return urls.get(id) ?? null;
      const known = portraits.get(id);
      if (known !== undefined) return known;
      portraits.set(id, null);
      void loadPortrait(id);
      return null;
    },
    keepOnly(ids) {
      for (const [id, url] of portraits) {
        if (ids.includes(id)) continue;
        portraits.delete(id);
        if (url !== null) URL.revokeObjectURL(url);
      }
    },
  };
}
