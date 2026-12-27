/** Stands in for the picture jobs: makes the right files at once, without looking at the picture. */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ImageFailure } from '../../src/server/images.ts';
import type { ImageError, Images } from '../../src/server/images.ts';
import { STARTER_MAPS } from '../../src/shared/starters.ts';

const newId = (): string => randomBytes(16).toString('base64url');

export interface FakeImages extends Images {
  /** Jobs wait for this. */
  hold: Promise<void> | null;
  fail: ImageError | null;
  swept: number;
}

export function fakeImages(dataDir: string): FakeImages {
  const home = join(dataDir, 'pictures');
  async function begin(): Promise<void> {
    await images.hold;
    if (images.fail) throw new ImageFailure(images.fail, null);
  }
  const images: FakeImages = {
    hold: null, fail: null, swept: 0,
    async prepare(file) {
      await begin();
      const pictureId = newId();
      await mkdir(join(home, pictureId), { recursive: true });
      for (const name of ['original', 'picture.jpg', 'thumb.jpg']) {
        await writeFile(join(home, pictureId, name), basename(file));
      }
      const starter = STARTER_MAPS.find((m) => `${m.id}.png` === basename(file));
      return { pictureId, widthPx: (starter?.cols ?? 40) * 50, heightPx: (starter?.rows ?? 22) * 50 };
    },
    async cut({ pictureId }) {
      await begin();
      const gridId = newId();
      await writeFile(join(home, pictureId, `${gridId}.tiles`), 'tiles');
      return { gridId, tilePx: 48 };
    },
    async read(pictureId, file) {
      await images.hold;
      return readFile(join(home, pictureId, file)).catch(() => null);
    },
    has: (pictureId) => stat(join(home, pictureId, 'picture.jpg')).then((info) => info.size > 0, () => false),
    cleanTile: () => Promise.reject(new Error('no tiles in this test')),
    async remove(pictureId, gridId) {
      await rm(join(home, pictureId, gridId === undefined ? '' : `${gridId}.tiles`), { recursive: true });
    },
    async sweep({ pictureIds, gridIds }) {
      images.swept += 1;
      for (const id of await readdir(home).catch(() => [])) {
        if (!pictureIds.has(id)) await rm(join(home, id), { recursive: true });
        else {
          for (const file of await readdir(join(home, id))) {
            if (file.endsWith('.tiles') && !gridIds.has(file.slice(0, -6))) await rm(join(home, id, file));
          }
        }
      }
    },
    close: () => Promise.resolve(),
  };
  return images;
}
