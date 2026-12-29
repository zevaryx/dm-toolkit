/**
 * The packs of built-in sounds, in the order of the Sound packs screen. Which sounds each has is in
 * server/starter-sounds.ts. Only the server and the DM page may use this: players get no pack names.
 */
export interface SoundPack {
  id: string; name: string;
  /** As long as no DM has chosen. */
  on: boolean;
}

export const PACK_GROUPS: readonly { heading: string; packs: readonly SoundPack[] }[] = [
  { heading: 'Other worlds', packs: [
    { id: 'space', name: 'Space and sci-fi', on: false },
    { id: 'horror', name: 'Gothic horror', on: false },
    { id: 'sea', name: 'Sea and pirates', on: false },
  ] },
  { heading: 'High fantasy', packs: [
    { id: 'basics', name: 'Basics', on: true },
    { id: 'tavern', name: 'Busy tavern', on: true },
    { id: 'town', name: 'Town and market', on: true },
    { id: 'wilds', name: 'Wilds and weather', on: true },
    { id: 'crypt', name: 'Crypt and undead', on: true },
    { id: 'monsters', name: 'Monsters', on: true },
    { id: 'spells', name: 'Spells', on: true },
    { id: 'dungeon', name: 'Dungeon and traps', on: true },
    { id: 'temple', name: 'Temple and cult', on: true },
  ] },
  { heading: 'Modern and future', packs: [
    { id: 'mystery', name: '1920s mystery', on: false },
    { id: 'modern', name: 'Modern and spy', on: false },
    { id: 'cyberpunk', name: 'Cyberpunk', on: false },
  ] },
  { heading: 'Any game', packs: [
    { id: 'table', name: 'Table moments', on: true },
  ] },
];

export const SOUND_PACKS: readonly SoundPack[] = PACK_GROUPS.flatMap(({ packs }) => packs);
/** The sounds that there were before there were packs. */
export const FIRST_PACK = 'basics';
