/** Decoded effects, kept in memory up to a limit. The least recently used go first. */
const MOST_BYTES = 64 * 1024 * 1024;
const BYTES_PER_SAMPLE = 4;

export interface EffectStore {
  /** The sound, if it is in memory. Counts as a use. */
  get(url: string): AudioBuffer | null;
  /** From memory, or fetched and decoded. One request at a time for each address. */
  load(url: string): Promise<AudioBuffer>;
  /** Fetches these one after another, for as long as they fit beside what is there. */
  warm(urls: readonly string[]): void;
  /** Gives up what is on its way, and tries again what could not be loaded ahead. */
  restart(): void;
}

const sizeOf = (b: AudioBuffer): number => b.length * b.numberOfChannels * BYTES_PER_SAMPLE;

export function createEffectStore(fetchSound: (url: string, signal: AbortSignal) => Promise<AudioBuffer>): EffectStore {
  const kept = new Map<string, AudioBuffer>(); // in order of use
  const loading = new Map<string, { sound: Promise<AudioBuffer>; stop: AbortController }>();
  const notAhead = new Set<string>();
  let wanted: readonly string[] = [];
  let isWarming = false;
  let bytes = 0;

  function keep(url: string, added: AudioBuffer): void {
    const size = sizeOf(added);
    if (size > MOST_BYTES || kept.has(url)) return;
    for (const [oldest, sound] of kept) {
      if (bytes + size <= MOST_BYTES) break;
      kept.delete(oldest);
      bytes -= sizeOf(sound);
    }
    kept.set(url, added);
    bytes += size;
  }

  function get(url: string): AudioBuffer | null {
    const sound = kept.get(url);
    if (!sound) return null;
    kept.delete(url);
    kept.set(url, sound);
    return sound;
  }

  function fetchOnce(url: string): Promise<AudioBuffer> {
    const running = loading.get(url);
    if (running) return running.sound;
    const stop = new AbortController();
    const entry = {
      stop,
      sound: fetchSound(url, stop.signal).finally(() => {
        if (loading.get(url) === entry) loading.delete(url);
      }),
    };
    loading.set(url, entry);
    return entry.sound;
  }

  async function warmAll(): Promise<void> {
    if (isWarming) return;
    isWarming = true;
    for (;;) {
      const url = wanted.find((u) => !kept.has(u) && !notAhead.has(u));
      if (url === undefined) break;
      notAhead.add(url); // asked for once, whatever comes of it
      try {
        const sound = await fetchOnce(url);
        if (bytes + sizeOf(sound) <= MOST_BYTES) keep(url, sound);
      } catch {
        // Not needed yet. Playing it fetches it again.
      }
    }
    isWarming = false;
  }

  return {
    get,
    async load(url) {
      const sound = get(url) ?? await fetchOnce(url);
      keep(url, sound);
      return sound;
    },
    warm(urls) {
      wanted = urls;
      void warmAll();
    },
    restart() {
      for (const { stop } of loading.values()) stop.abort();
      loading.clear();
      notAhead.clear();
    },
  };
}
