/** The commands for a player's details and portrait. */
import type { DatabaseSync } from 'node:sqlite';
import type { Command, DmCharacter, NewPlayer, Result } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';
import type { Actor, AddPart, CampaignState, CampaignStore } from './campaign.ts';
import type { NewPortraits } from './character-http.ts';
import type { Portraits } from './portraits.ts';

export type CharacterCommand = Extract<Command, { name: 'character.save' | 'token.portrait' }>;

export interface CharacterDesk {
  /** Throws Refused or SaveFailed. */
  run(actor: Actor, cmd: CharacterCommand): Result | Promise<Result>;
  /** What `token.add` writes for a player. Throws Refused. */
  addPart(player: NewPlayer): Promise<AddPart>;
  /** Called after every change: lets go of the portraits that no player has. */
  look(): void;
}

export interface CharacterDeskOptions {
  store: CampaignStore; portraits: Portraits; newPortraits: NewPortraits;
  state(): CampaignState;
  /** The map this DM has open. Throws Refused. */
  openMap(actor: Actor): string;
  /** Its last change of hit points can no longer be undone. */
  forgetHpChange(tokenId: string): void;
  /** Runs work that a restore must not begin during. */
  withJob<T>(work: () => Promise<T>): Promise<T>;
  /** Sends the views. */
  changed(): void;
}

// Stub: package P.

/** Players with details, in the order of the Tokens tab. Read after every change. */
export function readCharacters(_sql: DatabaseSync): DmCharacter[] {
  return [];
}

export function createCharacterDesk(_o: CharacterDeskOptions): CharacterDesk {
  return {
    run: () => ({ ok: false, error: 'not-allowed' }),
    async addPart() {
      throw new Refused('not-allowed');
    },
    look: () => undefined,
  };
}
