/** Scenes as rows. Changes run inside a transaction the caller opened, and throw Refused. */
import type { DatabaseSync } from 'node:sqlite';
import type { CommandOf, DmScene, SceneSound, SoundInfo } from '../shared/protocol.ts';
import { Refused } from './campaign.ts';

export interface SceneRow {
  id: string; name: string; mapId: string | null; handoutId: string | null;
  /** With ids that may not be in the library any more. */
  sound: SceneSound | null;
}

// Stub: package S.

/** In the DM's order. Read after every change. */
export function readScenes(_sql: DatabaseSync): SceneRow[] {
  return [];
}

/** For the view: without the sounds that are gone or in another group, which are counted. */
export function dmScenes(_rows: readonly SceneRow[], _library: readonly SoundInfo[]): DmScene[] {
  return [];
}

/** Returns the id. */
export function addScene(_sql: DatabaseSync, _cmd: CommandOf<'scene.add'>): string {
  throw new Refused('not-allowed');
}
export function editScene(_sql: DatabaseSync, _cmd: CommandOf<'scene.edit'>): void {
  throw new Refused('not-allowed');
}
export function moveScene(_sql: DatabaseSync, _cmd: CommandOf<'scene.move'>): void {
  throw new Refused('not-allowed');
}
export function deleteScene(_sql: DatabaseSync, _sceneId: string): void {
  throw new Refused('not-allowed');
}
