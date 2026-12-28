/** Checks a campaign file, keeps it until the DM decides, and puts it in place of the campaign. */
import type { ImportInfo, Result } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';
import type { Db } from './db.ts';
import type { Images } from './images.ts';
import type { SoundFiles } from './sound-files.ts';

export interface CampaignImports {
  /** Checks an uploaded file and moves it to where it waits, in place of the one before. */
  take(path: string, signal: AbortSignal): Promise<ImportInfo>;
  has(importId: string): boolean;
  /** Removes the waiting file, if it is this one. */
  forget(importId: string): Promise<void>;
  /**
   * Swaps the campaign. The caller has stopped all changes, and reads the new database afterwards.
   * `count` is the number of sounds left out. Throws StorageLost; any other error counts as 'import-failed'.
   */
  replace(importId: string, onPercent: (percent: number) => void): Promise<Result>;
}

export interface CampaignImportsOptions {
  dataDir: string; db: Db; images: Images; soundFiles: SoundFiles; log(line: string): void;
}

// Stub: package F.
export function createCampaignImports(_o: CampaignImportsOptions): CampaignImports {
  return {
    async take() {
      throw new Refused('not-allowed');
    },
    has: () => false,
    forget: async () => undefined,
    replace: async () => ({ ok: false, error: 'unknown-import' }),
  };
}
