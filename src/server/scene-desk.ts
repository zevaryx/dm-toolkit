/** Starting a scene and undoing that: the map at the table, the players, the handout and the sound. */
import type { DmScenes, Result } from '../shared/protocol.ts';
import type { Actor, CampaignState, CampaignStore } from './campaign.ts';
import type { HandoutDesk } from './handout-desk.ts';
import type { Presence } from './presence.ts';
import type { SceneRow } from './scenes.ts';
import type { SoundDesk } from './sound-desk.ts';

export interface SceneDesk {
  start(actor: Actor, sceneId: string, leaveFight: string | null): Promise<Result>;
  undo(actor: Actor, startId: string): Result;
  started(): DmScenes['started'];
  /** Called after every change: forgets the start when the table's map is another one or its scene is gone. */
  look(): void;
  /** After a restore or an import. */
  forget(): void;
}

export interface SceneDeskOptions {
  store: CampaignStore; handouts: HandoutDesk; sound: SoundDesk;
  presence: Pick<Presence, 'open' | 'openMapOf'>;
  state(): CampaignState;
  scenes(): readonly SceneRow[];
  /** Table fit or the load test is open. */
  isBusy(): boolean;
  /** Sends the views. */
  changed(): void;
}

// Stub: package S.
export function createSceneDesk(_o: SceneDeskOptions): SceneDesk {
  return {
    start: async () => ({ ok: false, error: 'not-allowed' }),
    undo: () => ({ ok: false, error: 'not-allowed' }),
    started: () => null, look: () => undefined, forget: () => undefined,
  };
}
