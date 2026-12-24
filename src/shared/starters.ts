/**
 * The starter set. Each id names a file: assets/maps/<id>.png, at 50 px a square, or
 * assets/tokens/<id>.svg.
 */
export const STARTER_MAPS: readonly { id: string; name: string; cols: number; rows: number }[] = [
  { id: 'sample', name: 'Sample map', cols: 40, rows: 22 },
  { id: 'forest-road', name: 'Forest road', cols: 40, rows: 22 },
  { id: 'cave', name: 'Cave', cols: 30, rows: 22 },
  { id: 'temple', name: 'Ruined temple', cols: 24, rows: 18 },
];

export const STARTER_TOKENS: readonly { id: string; name: string }[] = [
  { id: 'fighter', name: 'Fighter' },
  { id: 'wizard', name: 'Wizard' },
  { id: 'cleric', name: 'Cleric' },
  { id: 'rogue', name: 'Rogue' },
  { id: 'ranger', name: 'Ranger' },
  { id: 'barbarian', name: 'Barbarian' },
  { id: 'bard', name: 'Bard' },
  { id: 'paladin', name: 'Paladin' },
  { id: 'goblin', name: 'Goblin' },
  { id: 'orc', name: 'Orc' },
  { id: 'skeleton', name: 'Skeleton' },
  { id: 'zombie', name: 'Zombie' },
  { id: 'bandit', name: 'Bandit' },
  { id: 'ogre', name: 'Ogre' },
  { id: 'wolf', name: 'Wolf' },
  { id: 'bear', name: 'Bear' },
  { id: 'spider', name: 'Spider' },
  { id: 'rat', name: 'Rat' },
  { id: 'bat', name: 'Bat' },
  { id: 'dragon', name: 'Dragon' },
  { id: 'guard', name: 'Guard' },
  { id: 'ghost', name: 'Ghost' },
  { id: 'slime', name: 'Slime' },
];
