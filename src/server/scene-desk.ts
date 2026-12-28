/** Starting a scene and undoing that: the map at the table, the players, the handout and the sound. */
import type { DmScenes, ErrorCode, Result, Square } from '../shared/protocol.ts';
import { showMap } from './campaign-maps.ts';
import { bringPlayers, takeBack, whoComesAlong } from './campaign-tokens.ts';
import { newId } from './campaign.ts';
import type { Actor, CampaignState, CampaignStore } from './campaign.ts';
import type { HandoutDesk } from './handout-desk.ts';
import type { Presence } from './presence.ts';
import type { SceneRow } from './scenes.ts';
import type { ReadyHandout } from './shown-handout.ts';
import type { Mix, SoundDesk } from './sound-desk.ts';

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

interface Started {
  id: string; sceneId: string; at: string;
  /** The scene's, at the table since. */
  mapId: string;
  /** Who came along, and to where. Also with a later start of the same scene. */
  came: { tokenId: string; at: Square }[];
  before: {
    tableMapId: string; handout: ReadyHandout | null;
    /** Null if the scene did not change the sound. */
    sound: Mix | null;
    /** The devices that started the scene, and the map each had open. */
    openMaps: ReadonlyMap<string, string | null>;
  };
}

const no = (error: ErrorCode, id?: string): Result => ({ ok: false, error, ...(id === undefined ? {} : { id }) });

export function createSceneDesk(o: SceneDeskOptions): SceneDesk {
  const { store, handouts, sound, presence } = o;
  let last: Started | null = null;
  /** A start waits for the picture of its handout. */
  let isStarting = false;

  const sceneOf = (id: string): SceneRow | undefined => o.scenes().find((scene) => scene.id === id);
  const hasMap = (id: string): boolean => o.state().maps.some((map) => map.id === id);
  const isCover = (handout: ReadyHandout | null): boolean => handout !== null && handout.content.kind !== 'code';

  /** The scene and its map, or why it cannot start now. */
  function check(sceneId: string, leaveFight: string | null): { scene: SceneRow; mapId: string } | { refusal: Result } {
    const refuse = (error: ErrorCode, id?: string): { refusal: Result } => ({ refusal: no(error, id) });
    const { campaign: { tableMapId, tableLocked }, maps, fight } = o.state();
    const scene = sceneOf(sceneId);
    if (!scene) return refuse('unknown-scene');
    const map = maps.find(({ id }) => id === scene.mapId);
    if (!map) return refuse('unknown-map');
    if (!map.play) return refuse('no-grid');
    if (o.isBusy()) return refuse('busy');
    if (map.id !== tableMapId) {
      if (tableLocked) return refuse('table-locked');
      if (fight && fight.round > 0 && fight.mapId === tableMapId && fight.id !== leaveFight) {
        return refuse('fight-running', fight.id);
      }
    }
    return { scene, mapId: map.id };
  }

  async function start(actor: Actor, sceneId: string, leaveFight: string | null): Promise<Result> {
    const first = check(sceneId, leaveFight);
    if ('refusal' in first) return first.refusal;
    if (isStarting) return no('busy');
    isStarting = true;
    try {
      const { handoutId } = first.scene;
      const prepared = handoutId === null ? null : await handouts.prepare(handoutId);
      // No `await` from here on, so that nobody sees a scene that is half there.
      const now = check(sceneId, leaveFight);
      if ('refusal' in now) return now.refusal;
      if (now.scene.handoutId !== handoutId) return no('stale'); // edited meanwhile
      return startNow(actor, now, typeof prepared === 'string' ? null : handouts.renewed(prepared));
    } finally {
      isStarting = false;
    }
  }

  /**
   * This scene is on already, started by two devices at once or once more later. Then the way back
   * still leads to what was there before the first start.
   */
  function goingOn(sceneId: string, mapId: string): Started | null {
    const isOn = last?.sceneId === sceneId && last.mapId === mapId && o.state().campaign.tableMapId === mapId;
    return isOn && last && hasMap(last.before.tableMapId) ? last : null;
  }

  function startNow(
    actor: Actor, { scene, mapId }: { scene: SceneRow; mapId: string }, handout: ReadyHandout | null,
  ): Result {
    const state = o.state();
    const { tableMapId } = state.campaign;
    const openMapId = presence.openMapOf(actor.connId);
    const soundBefore = sound.snapshot();
    const first = goingOn(scene.id, mapId);
    const brought = store.change((sql) => {
      if (tableMapId !== mapId) showMap(sql, mapId);
      return bringPlayers(sql, state, mapId, whoComesAlong(state));
    }, { covered: isCover(handout) });

    // Saved. Nothing below can fail.
    const handoutBefore = handouts.swap(handout);
    presence.open(actor.connId, mapId);
    const placed = new Set(brought.placed);
    const mixed = scene.sound && sound.mix(actor, scene.sound);
    const came = (o.state().tokens.get(mapId) ?? []).filter(({ id }) => placed.has(id)).map(({ id, at }) => ({ tokenId: id, at }));
    const soundNow = mixed?.sound === 'changed' ? soundBefore : null;
    last = first ? {
      ...first, came: [...first.came.filter(({ tokenId }) => !placed.has(tokenId)), ...came],
      before: {
        ...first.before, sound: first.before.sound ?? soundNow,
        openMaps: new Map([[actor.clientId, openMapId], ...first.before.openMaps]), // what a device had first counts
      },
    } : {
      id: newId(), sceneId: scene.id, at: new Date().toISOString(), mapId, came,
      before: { tableMapId, handout: handoutBefore, sound: soundNow, openMaps: new Map([[actor.clientId, openMapId]]) },
    };
    o.changed();
    const namesOf = (ids: readonly string[]): string[] =>
      state.players.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
    return {
      ok: true, id: last.id,
      start: {
        cameAlong: namesOf(brought.placed), hidden: namesOf(brought.hidden),
        tooBig: namesOf(brought.tooBig), noRoom: namesOf(brought.noRoom),
        sound: mixed?.sound ?? 'unchanged', missingSounds: mixed?.missing ?? 0,
        handoutMissing: scene.handoutId !== null && handout === null,
      },
    };
  }

  function undo(actor: Actor, startId: string): Result {
    if (last?.id !== startId || !hasMap(last.before.tableMapId)) return no('stale');
    if (o.isBusy() || isStarting) return no('busy');
    const { mapId, came, before } = last;
    const { tableMapId } = before;
    if (tableMapId !== mapId && o.state().campaign.tableLocked) return no('table-locked');
    const openNow = presence.openMapOf(actor.connId);
    const openBefore = before.openMaps.get(actor.clientId) ?? null;
    const openMapId = openBefore !== null && hasMap(openBefore) ? openBefore : openNow;
    // Before the change, which reads the tokens of the maps that are open.
    if (openMapId !== null) presence.open(actor.connId, openMapId);
    const handout = handouts.renewed(before.handout);
    try {
      store.change((sql) => {
        if (tableMapId !== mapId) showMap(sql, tableMapId);
        for (const { tokenId, at } of came) takeBack(sql, mapId, tokenId, at);
      }, { covered: isCover(handout) });
    } catch (error) {
      if (openNow !== null) presence.open(actor.connId, openNow);
      throw error;
    }
    last = null;
    handouts.swap(handout);
    // The rest is back already, so what is wrong with the sound is only told.
    const mixed = before.sound && sound.mix(actor, before.sound);
    o.changed();
    return { ok: true, undo: { sound: mixed?.sound ?? 'unchanged', missingSounds: mixed?.missing ?? 0 } };
  }

  return {
    start, undo,
    started() {
      const scene = last && sceneOf(last.sceneId);
      if (!last || !scene) return null;
      const { id, at, mapId, before: { tableMapId } } = last;
      return { id, sceneId: scene.id, name: scene.name, at, canUndo: hasMap(tableMapId), undoMovesTable: tableMapId !== mapId };
    },
    look() {
      if (last && (last.mapId !== o.state().campaign.tableMapId || !sceneOf(last.sceneId))) last = null;
    },
    forget() {
      last = null;
    },
  };
}
