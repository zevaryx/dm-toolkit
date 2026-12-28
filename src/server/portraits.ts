/** The portraits of players, in memory, and the random addresses under which table and phones get them. */
import { newId } from './campaign.ts';
import type { Images } from './images.ts';

export interface Portraits {
  /** Reads what is new, forgets what no player has. Call after the start, a change of portrait and a restore. */
  sync(pictureIds: readonly string[]): Promise<void>;
  /** 'portrait/<22 characters>', or null when missing or not read yet. */
  artFor(pictureId: string): string | null;
  state(pictureId: string): 'ok' | 'missing';
  /** Null for unknown and dead addresses alike. */
  get(address: string): Buffer | null;
  /** After a restore or an import: all addresses die. */
  forgetAll(): void;
}

/** More are not kept: the rest show their starter picture. */
const MAX_PORTRAITS = 100;
const MAX_BYTES = 20 * 1024 * 1024;

interface Kept { address: string; jpeg: Buffer }

export function createPortraits(o: { images: Pick<Images, 'read'>; log(line: string): void }): Portraits {
  let wanted: ReadonlySet<string> = new Set();
  /** By picture id. Null: it was looked for and is not there, or there is no room. */
  const known = new Map<string, Kept | null>();
  const byAddress = new Map<string, Buffer>();

  function drop(pictureId: string): void {
    const kept = known.get(pictureId);
    if (kept) byAddress.delete(kept.address);
    known.delete(pictureId);
  }

  async function read(pictureId: string): Promise<Buffer | null> {
    try {
      return await o.images.read(pictureId, 'picture.jpg');
    } catch {
      o.log('A portrait could not be read.');
      return null;
    }
  }

  function keep(pictureId: string, jpeg: Buffer | null): void {
    const bytes = [...byAddress.values()].reduce((sum, { length }) => sum + length, 0);
    const hasRoom = byAddress.size < MAX_PORTRAITS && bytes + (jpeg?.length ?? 0) <= MAX_BYTES;
    if (!jpeg || jpeg.length === 0 || !hasRoom) return void known.set(pictureId, null);
    const address = newId();
    known.set(pictureId, { address, jpeg });
    byAddress.set(address, jpeg);
  }

  return {
    async sync(pictureIds) {
      wanted = new Set(pictureIds);
      for (const id of [...known.keys()]) if (!wanted.has(id)) drop(id);
      for (const id of wanted) {
        if (known.has(id)) continue;
        const jpeg = await read(id);
        // Another call may have been faster, or no player has it any more.
        if (wanted.has(id) && !known.has(id)) keep(id, jpeg);
      }
    },
    artFor(pictureId) {
      const kept = known.get(pictureId);
      return kept ? `portrait/${kept.address}` : null;
    },
    state: (pictureId) => (known.get(pictureId) ? 'ok' : 'missing'),
    get: (address) => byAddress.get(address) ?? null,
    forgetAll() {
      wanted = new Set();
      known.clear();
      byAddress.clear();
    },
  };
}
