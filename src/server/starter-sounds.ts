/** The sounds a new library begins with. Each id names a file: assets/sounds/<id>.<format>. */
import type { SoundGroup } from '../shared/protocol.ts';
import type { SoundFormat } from './sound-format.ts';

export interface StarterSound {
  id: string; name: string; group: SoundGroup; tags: readonly string[];
  format: SoundFormat; durationMs: number;
  /** Its place among the quick effects, from 0. Only for effects. */
  quick: number | null;
}

export const STARTER_SOUNDS: readonly StarterSound[] = [
  { id: 'tavern-evening', name: 'Tavern evening', group: 'music', tags: ['tavern', 'town'], format: 'mp3', durationMs: 50024, quick: null },
  { id: 'quiet-travel', name: 'Quiet travel', group: 'music', tags: ['travel', 'calm'], format: 'mp3', durationMs: 234580, quick: null },
  { id: 'quiet-ruins', name: 'Quiet ruins', group: 'music', tags: ['sad', 'calm'], format: 'mp3', durationMs: 144065, quick: null },
  { id: 'dark-forest', name: 'Dark forest', group: 'music', tags: ['forest', 'spooky'], format: 'mp3', durationMs: 93127, quick: null },
  { id: 'dark-dungeon', name: 'Dark dungeon', group: 'music', tags: ['dungeon', 'spooky'], format: 'mp3', durationMs: 206054, quick: null },
  { id: 'battle', name: 'Battle', group: 'music', tags: ['fight'], format: 'mp3', durationMs: 95922, quick: null },
  { id: 'boss-battle', name: 'Boss battle', group: 'music', tags: ['fight'], format: 'mp3', durationMs: 108069, quick: null },
  { id: 'victory', name: 'Victory', group: 'music', tags: ['calm'], format: 'mp3', durationMs: 56790, quick: null },
  { id: 'rain', name: 'Rain', group: 'ambience', tags: ['weather'], format: 'mp3', durationMs: 42057, quick: null },
  { id: 'wind', name: 'Wind', group: 'ambience', tags: ['weather'], format: 'mp3', durationMs: 54073, quick: null },
  { id: 'birds', name: 'Birds', group: 'ambience', tags: ['forest'], format: 'mp3', durationMs: 48065, quick: null },
  { id: 'night-insects', name: 'Night insects', group: 'ambience', tags: ['forest'], format: 'mp3', durationMs: 10527, quick: null },
  { id: 'campfire', name: 'Campfire', group: 'ambience', tags: ['camp', 'tavern'], format: 'mp3', durationMs: 27324, quick: null },
  { id: 'cave-drips', name: 'Cave drips', group: 'ambience', tags: ['dungeon'], format: 'mp3', durationMs: 19122, quick: null },
  { id: 'waves', name: 'Waves', group: 'ambience', tags: ['water'], format: 'mp3', durationMs: 47073, quick: null },
  { id: 'sword-hit', name: 'Sword hit', group: 'effect', tags: ['fight'], format: 'mp3', durationMs: 1097, quick: 0 },
  { id: 'fireball', name: 'Fireball', group: 'effect', tags: ['magic'], format: 'mp3', durationMs: 1985, quick: 1 },
  { id: 'thunder', name: 'Thunder', group: 'effect', tags: ['weather'], format: 'mp3', durationMs: 5329, quick: 2 },
  { id: 'roar', name: 'Roar', group: 'effect', tags: ['monster'], format: 'mp3', durationMs: 7288, quick: 3 },
  { id: 'magic', name: 'Magic', group: 'effect', tags: ['magic'], format: 'mp3', durationMs: 1672, quick: 4 },
  { id: 'door-creak', name: 'Door creak', group: 'effect', tags: ['door'], format: 'mp3', durationMs: 2847, quick: 5 },
  { id: 'door-slam', name: 'Door slam', group: 'effect', tags: ['door'], format: 'mp3', durationMs: 784, quick: null },
  { id: 'bell', name: 'Bell', group: 'effect', tags: ['town'], format: 'mp3', durationMs: 1855, quick: null },
  { id: 'horn', name: 'Horn', group: 'effect', tags: ['fight'], format: 'mp3', durationMs: 5224, quick: null },
  { id: 'coins', name: 'Coins', group: 'effect', tags: ['treasure'], format: 'mp3', durationMs: 914, quick: null },
  { id: 'glass-breaks', name: 'Glass breaks', group: 'effect', tags: ['tavern'], format: 'mp3', durationMs: 444, quick: null },
  { id: 'footsteps', name: 'Footsteps', group: 'effect', tags: ['stealth'], format: 'mp3', durationMs: 3370, quick: null },
];
