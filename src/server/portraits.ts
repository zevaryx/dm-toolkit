/** The portraits of players, in memory, and the random addresses under which table and phones get them. */
import { newId } from './campaign.ts';
import type { Images } from './images.ts';

export interface Portraits {
  /**
   * Reads what is new, forgets what no player has. Call after the start, a change of portrait and a restore.
   * True if it read a portrait that has an address now, which no view had yet.
   */
  sync(pictureIds: readonly string[]): Promise<boolean>;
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
  /** By picture id. Null: it was looked for and is not there, or there is no room. One that could not be read is not in it. */
  const known = new Map<string, Kept | null>();
  /** Those there was no room for. */
  const noRoom = new Set<string>();
  /** Said once each, since every change tries again. */
  const unreadable = new Set<string>();
  const byAddress = new Map<string, Buffer>();

  function drop(pictureId: string): void {
    const kept = known.get(pictureId);
    if (kept) byAddress.delete(kept.address);
    known.delete(pictureId);
    noRoom.delete(pictureId);
    if (!kept) return;
    for (const id of noRoom) known.delete(id); // there may be room now
    noRoom.clear();
  }

  /** Undefined: it is there and could not be read this time. */
  async function read(pictureId: string): Promise<Buffer | null | undefined> {
    try {
      return await o.images.read(pictureId, 'picture.jpg');
    } catch {
      if (!unreadable.has(pictureId)) o.log('A portrait could not be read.');
      unreadable.add(pictureId);
      return undefined;
    }
  }

  /** True if it has an address now. */
  function keep(pictureId: string, jpeg: Buffer | null): boolean {
    const bytes = [...byAddress.values()].reduce((sum, { length }) => sum + length, 0);
    const hasRoom = byAddress.size < MAX_PORTRAITS && bytes + (jpeg?.length ?? 0) <= MAX_BYTES;
    if (jpeg?.length && !hasRoom) noRoom.add(pictureId);
    if (!jpeg?.length || !hasRoom) {
      known.set(pictureId, null);
      return false;
    }
    const address = newId();
    known.set(pictureId, { address, jpeg });
    byAddress.set(address, jpeg);
    return true;
  }

  return {
    async sync(pictureIds) {
      wanted = new Set(pictureIds);
      let isNew = false;
      for (const id of [...known.keys()]) if (!wanted.has(id)) drop(id);
      for (const id of wanted) {
        if (known.has(id)) continue;
        const jpeg = await read(id);
        // Another call may have been faster, or no player has it any more.
        if (jpeg !== undefined && wanted.has(id) && !known.has(id) && keep(id, jpeg)) isNew = true;
      }
      return isNew;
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
      noRoom.clear();
      byAddress.clear();
    },
  };
}
