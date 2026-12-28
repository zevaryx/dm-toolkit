/** Writes the campaign into a file while it is sent. */
import type { Readable } from 'node:stream';
import type { CampaignFileInfo } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';
import type { Db } from './db.ts';
import type { SoundFiles } from './sound-files.ts';

export interface CampaignExport {
  info(): Promise<CampaignFileInfo>;
  /** The campaign as it is now. `body` has exactly `bytes` bytes, or fails. Throws Refused or SaveFailed. */
  open(): Promise<{ bytes: number; body: Readable }>;
}

export interface CampaignExportOptions { dataDir: string; db: Db; soundFiles: SoundFiles }

// Stub: package F.
export function createCampaignExport(_o: CampaignExportOptions): CampaignExport {
  const notYet = async (): Promise<never> => {
    throw new Refused('not-allowed');
  };
  return { info: notYet, open: notYet };
}
