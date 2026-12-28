/** Sending the campaign as a file, and taking one in. */
import type { ErrorCode } from '../shared/protocol.ts';
import type { CampaignExport } from './campaign-export.ts';
import type { CampaignImports } from './campaign-import.ts';
import type { Routes } from './http.ts';
import type { Uploads } from './upload-http.ts';

export interface CampaignFileRoutesOptions {
  dataDir: string; uploads: Uploads;
  campaignExport: CampaignExport; imports: Pick<CampaignImports, 'take'>;
  /** An export is a job too, so that no restore starts during it. Null while one runs. */
  beginJob(): (() => void) | null;
  /** Why no file may be taken in now, or null. */
  whyNoImport(): ErrorCode | null;
}

// Stub: package F. An address that no routes know is answered with 404.
export function createCampaignFileRoutes(_o: CampaignFileRoutesOptions): Routes {
  return { handle: async () => false };
}
