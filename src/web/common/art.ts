/** The token pictures. All are fetched once at the start, so no request ever tells which one is in play. */
import { artUrl } from '../../shared/protocol.ts';
import { STARTER_TOKENS } from '../../shared/starters.ts';

const RETRY_MS = 3000;

export interface Art {
  /** Null until the picture has been fetched. */
  url(id: string): string | null;
}

export function loadArt(onLoad: () => void): Art {
  const urls = new Map<string, string>();

  async function load(id: string): Promise<boolean> {
    try {
      const response = await fetch(artUrl(id));
      if (!response.ok) return false;
      urls.set(id, URL.createObjectURL(await response.blob()));
      return true;
    } catch {
      return false; // offline: tried again below
    }
  }

  async function loadAll(ids: readonly string[]): Promise<void> {
    const loaded = await Promise.all(ids.map(load));
    if (loaded.includes(true)) onLoad();
    const missing = ids.filter((_, i) => !loaded[i]);
    if (missing.length > 0) window.setTimeout(() => void loadAll(missing), RETRY_MS);
  }

  void loadAll(STARTER_TOKENS.map(({ id }) => id));
  return { url: (id) => urls.get(id) ?? null };
}
