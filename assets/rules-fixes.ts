/**
 * Mistakes in the raw rules data, put right from the official PDFs (System Reference Document 5.1 and 5.2.1).
 * Only `make-rules.ts` reads this. It stops when a line here no longer fits the raw data.
 */
import type { Edition } from '../src/shared/protocol.ts';

/** [value, 'the keys that get it']. */
type Many = [value: string, keys: string][];

export interface MonsterFix {
  ac?: number; hp?: number; dice?: string; xp?: number; cr?: number; con?: number;
  alignment?: string; speed?: string; languages?: string; passive?: number;
  saves?: string; skills?: string; senses?: string;
  /** 2014 lists. Those of 2024 are below, since many monsters share one. */
  resist?: string; immune?: string; vulnerable?: string; conditions?: string;
  /** Feature name in the raw data to what stands in brackets after it. */
  limits?: Record<string, string>;
  rename?: Record<string, string>;
  drop?: string[];
}
export interface SpellFix {
  time?: string; condition?: string; range?: string; material?: string; duration?: string;
  school?: string;
}
export interface ItemFix {
  name?: string; category?: string; cost?: number; weight?: number; rarity?: string; attunement?: boolean;
  /** The text of the raw data is not from the document. */
  text?: string;
}
export interface AddedItem {
  key: string; name: string; category: string; rarity: string; attunement: string | null; text: string;
}
export interface Fixes {
  monsters: Record<string, MonsterFix>;
  spells: Record<string, SpellFix>;
  items: Record<string, ItemFix>;
  /** Wrong passages: key of the entry, the raw words, the right words. */
  text: [key: string, raw: string, right: string][];
  /** Pieces of the next chapter at the end of a text: what they begin with. */
  cut: Record<string, string>;
  /** Raw entries that are not in the document, or twice in the data. */
  drop: string;
  added: AddedItem[];
}

const SWARM = 'Charmed, Frightened, Grappled, Paralyzed, Petrified, Prone, Restrained, Stunned';

// ----- 2024: whole columns that the raw data lacks -----

/** The raw data has no size below Small. */
export const TINY = 'homunculus imp pseudodragon quasit sphinx-of-wonder sprite stirge will-o-wisp badger bat '
  + 'cat crab flying-snake frog hawk lizard owl piranha rat raven scorpion seahorse spider venomous-snake weasel';
/** Printed as "Medium or Small"; the raw data has Small only. The form takes Medium. */
export const MEDIUM_OR_SMALL = 'assassin bandit bandit-captain berserker commoner cultist cultist-fanatic druid '
  + 'gladiator guard guard-captain knight mage archmage mummy mummy-lord noble pirate pirate-captain '
  + 'priest-acolyte priest scout spy tough tough-boss vampire-familiar vampire-spawn vampire warrior-infantry '
  + 'warrior-veteran werebear wereboar wererat weretiger werewolf wraith';
/** Darkvision "(unimpeded by magical darkness)". */
export const DEVIL_SIGHT = 'barbed-devil bearded-devil bone-devil chain-devil horned-devil imp lemure';
/** Damage from weapons, and everything on creatures without a list in the raw data, is missing there. */
export const RESISTANCES: Many = [
  ['Bludgeoning, Lightning, Piercing, Slashing', 'air-elemental'],
  ['Piercing', 'awakened-shrub'],
  ['Bludgeoning, Piercing', 'awakened-tree treant'],
  ['Bludgeoning, Cold, Piercing, Slashing', 'chain-devil'],
  ['Bludgeoning, Piercing, Slashing', 'clay-golem couatl swarm-of-crawling-claws fire-elemental '
    + 'invisible-stalker tarrasque swarm-of-bats swarm-of-insects swarm-of-piranhas swarm-of-rats '
    + 'swarm-of-ravens swarm-of-venomous-snakes'],
  ['Acid, Bludgeoning, Cold, Fire, Lightning, Piercing, Slashing, Thunder', 'ghost specter'],
  ['Damage type chosen for the Draconic Origin trait below', 'half-dragon'],
  ['Cold', 'horned-devil'],
  ['Acid, Bludgeoning, Cold, Fire, Necrotic, Piercing, Slashing', 'will-o-wisp'],
  ['Acid, Bludgeoning, Cold, Fire, Piercing, Slashing', 'wraith'],
];
export const VULNERABILITIES: Many = [
  ['Fire', 'awakened-shrub awakened-tree dust-mephit ice-mephit mummy mummy-lord treant'],
  ['Thunder', 'earth-elemental'],
  ['Cold', 'magma-mephit salamander'],
  ['Piercing damage from weapons wielded by creatures under the effect of a Bless spell', 'rakshasa'],
  ['Radiant', 'shadow'],
  ['Bludgeoning', 'skeleton warhorse-skeleton minotaur-skeleton'],
];
export const IMMUNITIES: Many = [
  ['Acid, Cold, Lightning, Slashing; Charmed, Deafened, Exhaustion, Frightened, Grappled, Prone, Restrained',
    'black-pudding'],
  ['Lightning, Slashing; Charmed, Deafened, Exhaustion, Frightened, Grappled, Prone, Restrained', 'ochre-jelly'],
  ['Frightened', 'cloaker knight'],
  ['Petrified', 'cockatrice'],
  ['Blinded, Charmed, Deafened, Frightened, Stunned, Unconscious', 'death-dog ettin hydra'],
  ['Charmed, Exhaustion, Frightened', 'deva planetar'],
  ['Charmed', 'doppelganger night-hag'],
  ['Blinded, Charmed, Deafened, Frightened', 'shrieker-fungus violet-fungus'],
  ['Prone', 'gibbering-mouther'],
  ['Exhaustion, Petrified', 'gorgon'],
  ['Blinded, Charmed, Deafened, Exhaustion, Frightened, Grappled, Prone, Restrained', 'gray-ooze'],
  ['Psychic; Charmed (with Mind Blank)', 'archmage'],
  ['Charmed, Frightened', 'rakshasa'],
  ['Charmed (except from its vampire master)', 'vampire-familiar'],
  [SWARM, 'swarm-of-bats swarm-of-insects swarm-of-piranhas swarm-of-rats swarm-of-ravens '
    + 'swarm-of-venomous-snakes'],
];
/** What the raw spell lists of monsters leave out: monster, spell, the words after it. */
export const SPELL_NOTES: [monster: string, notes: Record<string, string>][] = [
  ['adult-black-dragon', { 'Acid Arrow': 'level 3 version' }],
  ['ancient-black-dragon', { 'Acid Arrow': 'level 4 version', 'Vitriolic Sphere': 'level 5 version' }],
  ['ancient-blue-dragon', { Shatter: 'level 3 version' }],
  ['ancient-brass-dragon', { 'Scorching Ray': 'level 3 version' }],
  ['adult-bronze-dragon', { 'Guiding Bolt': 'level 2 version' }],
  ['ancient-bronze-dragon', { 'Guiding Bolt': 'level 2 version' }],
  ['adult-copper-dragon', { 'Mind Spike': 'level 4 version' }],
  ['ancient-copper-dragon', { 'Mind Spike': 'level 5 version' }],
  ['adult-gold-dragon', { 'Guiding Bolt': 'level 2 version' }],
  ['ancient-gold-dragon', { 'Guiding Bolt': 'level 4 version', 'Flame Strike': 'level 6 version' }],
  ['adult-green-dragon', { 'Mind Spike': 'level 3 version' }],
  ['ancient-green-dragon', { 'Mind Spike': 'level 5 version' }],
  ['adult-red-dragon', { Command: 'level 2 version' }],
  ['ancient-red-dragon', { Command: 'level 2 version', 'Scorching Ray': 'level 3 version',
    Fireball: 'level 6 version' }],
  ['adult-silver-dragon', { 'Ice Storm': 'level 5 version' }],
  ['ancient-silver-dragon', { 'Ice Knife': 'level 2 version', 'Ice Storm': 'level 7 version' }],
  ['archmage', { 'Mage Armor': 'included in AC', 'Lightning Bolt': 'level 7 version',
    'Cone of Cold': 'level 9 version', 'Mind Blank': 'cast before combat' }],
  ['mage', { 'Mage Armor': 'included in AC', Fireball: 'level 4 version' }],
  ['djinni', { 'Create Food and Water': 'can create wine instead of water' }],
  ['dryad', { 'Charm Monster': 'lasts 24 hours; ends early if the dryad casts the spell again' }],
  ['efreeti', { 'Wall of Fire': 'level 7 version' }],
  ['green-hag', { 'Disguise Self': '24-hour duration', 'Ray of Sickness': 'level 3 version',
    Invisibility: 'self only, and the hag leaves no tracks while Invisible' }],
  ['guardian-naga', { 'Cure Wounds': 'level 6 version', 'Flame Strike': 'level 6 version' }],
  ['lamia', { 'Disguise Self': 'can appear as a Large or Medium biped' }],
  ['lich', { Fireball: 'level 5 version', 'Lightning Bolt': 'level 5 version' }],
  ['mummy-lord', { 'Insect Plague': 'level 7 version' }],
  ['night-hag', { 'Magic Missile': 'level 4 version', 'Plane Shift': 'self only' }],
  ['oni', { 'Charm Person': 'level 2 version' }],
  ['spirit-naga', { 'Hold Person': 'level 3 version', 'Lightning Bolt': 'level 4 version' }],
];
/** Raw magic items with one text become one entry: the first raw key of the group, and the document's name. */
export const FOLDS: Record<Edition, Record<string, string>> = {
  2024: {
    'adamantine-armor-breastplate': 'Adamantine Armor',
    'ammunition-of-aberration-slaying': 'Ammunition of Slaying',
    'ammunition-plus-one': 'Ammunition, +1, +2, or +3',
    'armor-of-resistance-breastplate': 'Armor of Resistance',
    'armor-of-vulnerability-breastplate': 'Armor of Vulnerability',
    'battleaxe-plus-1': 'Weapon, +1, +2, or +3',
    'belt-of-giant-strength-cloud': 'Belt of Giant Strength',
    'berserker-battleaxe': 'Berserker Axe',
    'breastplate-plus-1': 'Armor, +1, +2, or +3',
    'dancing-greatsword': 'Dancing Sword',
    defender: 'Defender',
    'demon-breastplate': 'Demon Armor',
    'dwarven-half-plate': 'Dwarven Plate',
    'feather-token-anchor': 'Feather Token',
    'flame-tongue-battleaxe': 'Flame Tongue',
    'frost-brand-glaive': 'Frost Brand',
    'giant-slayer-battleaxe': 'Giant Slayer',
    'glaive-of-life-stealing': 'Sword of Life Stealing',
    'glaive-of-sharpness': 'Sword of Sharpness',
    'glaive-of-wounding': 'Sword of Wounding',
    'half-plate-armor-of-etherealness': 'Plate Armor of Etherealness',
    'hammer-of-thunderbolts-maul': 'Hammer of Thunderbolts',
    'holy-avenger': 'Holy Avenger',
    'luck-blade-glaive': 'Luck Blade',
    'mithral-armor-breastplate': 'Mithral Armor',
    'nine-lives-stealer-battleaxe': 'Nine Lives Stealer',
    'oathbow-longbow': 'Oathbow',
    'shield-plus-1': 'Shield, +1, +2, or +3',
    'vicious-battleaxe': 'Vicious Weapon',
    'vorpal-glaive': 'Vorpal Sword',
    'wand-of-the-war-mage-plus-1': 'Wand of the War Mage, +1, +2, or +3',
    'weapon-of-warning-battleaxe': 'Weapon of Warning',
  },
  2014: {
    'adamantine-armor-breastplate': 'Adamantine Armor',
    'armor-of-resistance-breastplate': 'Armor of Resistance',
    'battleaxe-1': 'Weapon, +1, +2, or +3',
    'belt-of-cloud-giant-strength': 'Belt of Giant Strength',
    'dancing-sword-greatsword': 'Dancing Sword',
    'defender-greatsword': 'Defender',
    'dragon-slayer-greatsword': 'Dragon Slayer',
    'flame-tongue-greatsword': 'Flame Tongue',
    'frost-brand-greatsword': 'Frost Brand',
    'giant-slayer-battleaxe': 'Giant Slayer',
    'holy-avenger-greatsword': 'Holy Avenger',
    'horn-of-valhalla-brass': 'Horn of Valhalla',
    'luck-blade-greatsword': 'Luck Blade',
    'mithral-armor-breastplate': 'Mithral Armor',
    'nine-lives-stealer-greatsword': 'Nine Lives Stealer',
    'potion-of-cloud-giant-strength': 'Potion of Giant Strength',
    'potion-of-greater-healing': 'Potion of Healing',
    'spell-scroll-1st-level': 'Spell Scroll',
    'sword-of-life-stealing-greatsword': 'Sword of Life Stealing',
    'sword-of-sharpness-greatsword': 'Sword of Sharpness',
    'sword-of-wounding-greatsword': 'Sword of Wounding',
    'vicious-weapon-battleaxe': 'Vicious Weapon',
    'vorpal-sword-greatsword': 'Vorpal Sword',
    'wand-of-the-war-mage-1': 'Wand of the War Mage, +1, +2, or +3',
  },
};
/** Armor with a bonus is one step rarer than the raw data of 2024 says. */
export const ARMOR_BONUS_RARITY = 'Rare (+1), Very Rare (+2), or Legendary (+3)';
/** The same words after Shapechange in every list of 2024. */
export const SHAPECHANGE_NOTE = 'Beast or Humanoid form only, no Temporary Hit Points gained from the spell, and no '
  + 'Concentration or Temporary Hit Points required to maintain the spell';

// ----- 2014: the class lists -----

/** The raw data adds spells of subclasses and leaves the Paladin out. */
export const CLASSES_2014: Many = [
  ['Sorcerer, Wizard', 'blink blur burning-hands cloudkill cone-of-cold haste lightning-bolt scorching-ray '
    + 'slow telekinesis web'],
  ['Cleric, Paladin', 'aid bless command create-food-and-water death-ward detect-evil-and-good '
    + 'dispel-evil-and-good revivify shield-of-faith'],
  ['Bard, Sorcerer, Wizard', 'detect-thoughts disguise-self dominate-person greater-invisibility seeming '
    + 'sleep stinking-cloud'],
  ['Wizard', 'acid-arrow arcane-eye black-tentacles fire-shield passwall'],
  ['Druid, Ranger', 'barkskin pass-without-trace spike-growth tree-stride wind-wall'],
  ['Sorcerer, Warlock, Wizard', 'darkness gaseous-form mirror-image misty-step spider-climb'],
  ['Bard, Sorcerer, Warlock, Wizard', 'dimension-door hold-monster invisibility shatter suggestion'],
  ['Druid, Sorcerer, Wizard', 'gust-of-wind ice-storm sleet-storm wall-of-fire'],
  ['Paladin', 'branding-smite divine-favor find-steed'],
  ['Bard, Druid, Sorcerer, Wizard', 'confusion polymorph thunderwave'],
  ['Cleric', 'divination flame-strike hallow'],
  ['Bard, Wizard', 'hideous-laughter identify modify-memory'],
  ['Cleric, Paladin, Warlock, Wizard', 'magic-circle protection-from-evil-and-good remove-curse'],
  ['Bard, Cleric, Sorcerer, Wizard', 'blindnessdeafness clairvoyance'],
  ['Bard, Cleric, Druid, Paladin, Ranger', 'cure-wounds lesser-restoration'],
  ['Cleric, Druid, Paladin, Ranger', 'detect-poison-and-disease protection-from-poison'],
  ['Druid, Ranger, Sorcerer, Wizard', 'fog-cloud stoneskin'],
  ['Bard, Cleric, Druid, Paladin, Ranger, Wizard', 'locate-creature locate-object'],
  ['Bard, Druid, Ranger', 'plant-growth speak-with-animals'],
  ['Bard, Cleric, Paladin', 'raise-dead zone-of-truth'],
  ['Cleric, Paladin, Sorcerer, Warlock, Wizard', 'banishment'],
  ['Druid', 'call-lightning'],
  ['Bard, Cleric', 'calm-emotions'],
  ['Bard, Druid, Sorcerer, Warlock, Wizard', 'charm-person'],
  ['Cleric, Druid, Paladin, Ranger, Sorcerer', 'daylight'],
  ['Bard, Cleric, Druid, Paladin, Ranger, Sorcerer, Wizard', 'detect-magic'],
  ['Bard, Cleric, Druid, Paladin, Sorcerer, Warlock, Wizard', 'dispel-magic'],
  ['Druid, Sorcerer', 'dominate-beast'],
  ['Bard, Warlock, Wizard', 'dream'],
  ['Bard, Druid', 'faerie-fire'],
  ['Druid, Wizard', 'flaming-sphere'],
  ['Bard, Cleric, Druid, Paladin, Wizard', 'geas'],
  ['Bard, Paladin', 'heroism'],
  ['Paladin, Wizard', 'magic-weapon'],
  ['Bard, Ranger, Wizard', 'nondetection'],
  ['Cleric, Druid, Sorcerer, Warlock, Wizard', 'plane-shift'],
  ['Cleric, Druid, Paladin', 'purify-food-and-drink'],
  ['Bard, Cleric, Wizard', 'sending'],
  ['Bard, Cleric, Ranger', 'silence'],
];

// ----- Entry by entry -----

const REST = 'Recharges after a Short or Long Rest';
const BLIND = '(blind beyond this radius)';
/** What the document says of the attack that a smite follows. */
const SMITE = 'which you take immediately after hitting a target with a Melee weapon or an Unarmed Strike';

const HOLY_SYMBOL = 'A Holy Symbol takes one of these forms and is bejeweled or painted to channel divine magic: '
  + 'an amulet (worn or held), an emblem (borne on fabric or a Shield), or a reliquary (held). A Cleric or Paladin can '
  + 'use a Holy Symbol as a Spellcasting Focus.';
const DRUIDIC_FOCUS = 'A Druidic Focus takes one of these forms and is carved, tied with ribbon, or painted to channel '
  + 'primal magic: a sprig of mistletoe, a wooden staff (also a Quarterstaff), or a yew wand. A Druid or Ranger can use '
  + 'such an object as a Spellcasting Focus.';

export const FIXES: Record<Edition, Fixes> = {
  2024: {
    monsters: {
      archmage: { xp: 8000 },
      'blink-dog': { languages: 'Blink Dog; understands Elvish and Sylvan but can\'t speak them' },
      'black-pudding': { rename: { Parry: 'Split' } },
      djinni: { alignment: 'neutral' },
      mage: { languages: 'Common plus three other languages' },
      mastiff: { saves: 'Wis +3' },
      octopus: { con: 11 },
      panther: { skills: 'Perception +4, Stealth +7' },
      'swarm-of-insects': { speed: '20 ft., Climb or Fly 20 ft. (GM\'s choice)' },
      'swarm-of-rats': { saves: 'Dex +2' },
      werebear: { speed: '30 ft., 40 ft. (bear form only), Climb 30 ft. (bear form only)' },
      wereboar: { speed: '30 ft., 40 ft. (boar form only)' },
      weretiger: { speed: '30 ft., 40 ft. (tiger form only)' },
      werewolf: { speed: '30 ft., 40 ft. (wolf form only)' },
    },
    spells: {
      // The raw data has 1 minute or 1 hour for all of these.
      awaken: { time: '8 hours' }, clairvoyance: { time: '10 minutes' }, contingency: { time: '10 minutes' },
      'control-weather': { time: '10 minutes' }, fabricate: { time: '10 minutes' }, hallow: { time: '24 hours' },
      'hallucinatory-terrain': { time: '10 minutes' }, 'heroes-feast': { time: '10 minutes' },
      'legend-lore': { time: '10 minutes' }, 'mirage-arcane': { time: '10 minutes' },
      'planar-ally': { time: '10 minutes' }, 'prayer-of-healing': { time: '10 minutes' },
      'private-sanctum': { time: '10 minutes' }, scrying: { time: '10 minutes' }, simulacrum: { time: '12 hours' },
      'plant-growth': { time: 'Action (Overgrowth) or 8 hours (Enrichment)' },
      'divine-smite': { condition: SMITE }, 'searing-smite': { condition: SMITE },
      'ensnaring-strike': { condition: 'which you take immediately after hitting a creature with a weapon' },
      'shining-smite': { condition: SMITE.replace('a target', 'a creature') },
      etherealness: { duration: 'up to 8 hours' }, prestidigitation: { duration: 'up to 1 hour' },
      thaumaturgy: { duration: 'up to 1 minute' }, jump: { material: 'a grasshopper\'s hind leg' },
    },
    items: {
      // Things to throw or to burn that the raw data calls weapons.
      acid: { category: 'Adventuring Gear' }, 'alchemists-fire': { category: 'Adventuring Gear' },
      'holy-water': { category: 'Adventuring Gear' }, net: { category: 'Adventuring Gear' },
      oil: { category: 'Adventuring Gear' }, torch: { category: 'Adventuring Gear' },
      backpack: { category: 'Adventuring Gear' }, antitoxin: { category: 'Adventuring Gear' },
      'case-map-or-scroll': { category: 'Adventuring Gear' }, airship: { category: 'Airborne Vehicle' },
      'bottle-glass': { text: 'A Glass Bottle holds up to 1 1/2 pints.' },
      'ioun-stone': { category: 'Wondrous Item', rarity: 'Varies', attunement: true },
      'potion-of-giant-strength': { category: 'Potion', rarity: 'Varies' },
      'potions-of-healing': { category: 'Potion', rarity: 'Varies' },
      'potion-of-healing': { category: 'Adventuring Gear' },
      'figurine-of-wondrous-power-obsidian-stead': { name: 'Figurine of Wondrous Power (Obsidian Steed)' },
      'elven-chain-mail': { name: 'Elven Chain' },
      'holy-symbol-amulet': { text: HOLY_SYMBOL }, 'holy-symbol-emblem': { text: HOLY_SYMBOL },
      'holy-symbol-reliquary': { text: HOLY_SYMBOL }, 'druidic-focus-sprig-of-mistletoe': { text: DRUIDIC_FOCUS },
      'druidic-focus-wooden-staff': { text: DRUIDIC_FOCUS }, 'druidic-focus-yew-wand': { text: DRUIDIC_FOCUS },
      // The document's text for these is a price and no more; the raw data has words of its own.
      'feed-per-day': { text: '' }, 'saddle-exotic': { text: '' }, 'saddle-military': { text: '' },
      'saddle-riding': { text: '' },
    },
    text: [
      ['figurine-of-wondrous-power-ebony-fly', '#### **Giant Fly**', '#### Giant Fly'],
      ['figurine-of-wondrous-power-ebony-fly', '15 (3d10 + 3)', '19 (3d10 + 3)'],
      ['figurine-of-wondrous-power-ebony-fly', 'Speed 30 ft.', '30 ft.'],
      ['awakened-tree', '13 (2d8 + 4)', '14 (3d6 + 4)'],
      ['axe-beak', '5 (1d6 + 2)', '6 (1d8 + 2)'],
      ['bandit-captain', 'The captain adds 2 to its AC against one melee attack that would hit it. To do so, the '
        + 'captain must see the attacker and be wielding a melee weapon.', '_Trigger:_ The bandit is hit by a melee '
        + 'attack roll while holding a weapon. _Response:_ The bandit adds 2 to its AC against that attack, '
        + 'possibly causing it to miss.'],
      ['basilisk', 'reflection within the Cone', 'reflection in the Cone'],
      ['adult-black-dragon', 'The dragon can move up to', 'The dragon moves up to'],
      ['bat', '+4 to hit,', '+4,'],
      ['cultist-fanatic', '- **1/Day Each:** Hold Person\n- **2/Day Each:** Command',
        '- **2/Day:** Command\n- **1/Day:** Hold Person'],
      ['fire-elemental', 'start Hitazard burning', 'start burning'],
      ['imp', 'Its statistics are', 'Its game statistics are'],
      ['incubus', 'equipment it\'s wearing', 'equipment it is wearing'],
      ['succubus', 'equipment it\'s wearing', 'equipment it is wearing'],
      ['succubus', 'shape-shifts to resemble a Medium or Small Humanoid or back into its true form',
        'shape-shifts into a Medium or Small Humanoid, or it returns to its true form'],
      ['ancient-gold-dragon', '+17 to hit', '+17'],
      ['adult-gold-dragon', 'Strength-based D20 Test ', 'Strength-based D20 Tests '],
      ['ancient-gold-dragon', 'Strength-based D20 Test ', 'Strength-based D20 Tests '],
      ['gold-dragon-wyrmling', 'Strength-based D20 Test ', 'Strength-based D20 Tests '],
      ['young-gold-dragon', 'Strength-based D20 Test ', 'Strength-based D20 Tests '],
      ['owl', 'provoke Opportunity Attacks', 'provoke an Opportunity Attack'],
      ['rat', 'provoke Opportunity Attacks', 'provoke an Opportunity Attack'],
      // Lists of a single spell, where the raw data says "Each".
      ['adult-green-dragon', '1/Day Each:** Geas', '1/Day:** Geas'],
      ['adult-red-dragon', '1/Day Each:** Fireball', '1/Day:** Fireball'],
      ['giant-owl', '1/Day Each:** Clairvoyance', '1/Day:** Clairvoyance'],
      ['storm-giant', '1/Day Each:** Control Weather', '1/Day:** Control Weather'],
      // Spell lists that the document does not have: the spell is in the sentence before.
      ['doppelganger', '\n\n- **At Will:** Detect Thoughts', ''],
      ['ghost', '\n\n- **At Will:** Etherealness', ''],
      ['ice-devil', '\n\n- **At Will:**', ''],
      ['ice-mephit', '\n\n- **At Will:**\n- **1/Day Each:** Fog Cloud', ''],
      ['imp', '\n\n- **At Will:** Invisibility', ''],
      ['night-hag', '\n\n- **At Will:**\n- **1/Day Each:** Dream, Protection from Evil and Good, Magic Circle', ''],
      ['oni', '- **At Will:**\n', ''],
      ['pit-fiend', '\n\n- **At Will:**', ''],
      ['deck-of-illusions', 'Illusion* ', 'Illusion\\* '], ['staff-of-charming', 'Enchantment.*', 'Enchantment.'],
      ['elven-chain-mail', 'training with Heavy', 'training with Medium or Heavy'],
      ['wand-of-the-war-mage-plus-1', ' (Uncommon +1, Rare +2, Very Rare +3)', ''],
      ['djinni', '5 feet. 12', '5 ft. 12'], ['djinni', '120 feet. 13', '120 ft. 13'],
      ['eagle', '5 feet. 4', '5 ft. 4'], ['giant-rat', '5 feet. 5', '5 ft. 5'],
      ['figurine-of-wondrous-power-ivory-goats', '**_Golden Lions (Rare)._** These gold statuettes of lions are always '
        + 'created in pairs. You can use one figurine or both simultaneously. Each can become a **Lion** for up to 1 '
        + 'hour. Once a lion has been used, it can\'t be used again until 7 days have passed.', '**_Ivory Goats (Rare)._** '
        + 'These ivory statuettes of goats are always created in sets of three. Each goat looks unique and functions '
        + 'differently from the others. Their properties are as follows.'],
      ...['dragonchess', 'playing-cards', 'three-dragon-ante'].map((kind): [string, string, string] =>
        [`gaming-set-${kind}`, 'Discern an opponent\'s mood and intentions (DC 15)',
          'Discern whether someone is cheating (DC 10)']),
      ['gaming-set-dragonchess', 'Ability: Intelligence', 'Ability: Wisdom'],
      ['gaming-set-playing-cards', 'Ability: Charisma', 'Ability: Wisdom'],
      ['gaming-set-three-dragon-ante', 'Ability: Charisma', 'Ability: Wisdom'],
      ...['bagpipes', 'drum', 'dulcimer', 'flute', 'horn', 'lute', 'lyre', 'pan-flute', 'shawm', 'viol']
        .map((kind): [string, string, string] => [`musical-instrument-${kind}`, 'Identify a musical piece (DC 15)',
          'Play a known tune (DC 10), or improvise a song (DC 15)']),
      ['herbalism-kit', 'plant (DC 15)', 'plant (DC 10)'],
      ['herbalism-kit', 'Antitoxin, Potion', 'Antitoxin, Candle, Healer\'s Kit, Potion'],
      ['navigators-tools', 'course (DC 15), or determine position (DC 15)',
        'course (DC 10), or determine position by stargazing (DC 15)'],
      ['antitoxin', ' for 1 hour. abo', ' for 1 hour.'],
    ],
    cut: { tsunami: ' ### U-Z Spells' },
    // The items have a short form of the scroll; the full one is below. Elven Chain is one item.
    drop: 'spell-scroll elven-chain-shirt',
    // Missing from the raw data.
    added: [
      { key: 'bead-of-nourishment', name: 'Bead of Nourishment', category: 'Wondrous Item', rarity: 'Common',
        attunement: null,
        text: 'This flavorless, gelatinous bead dissolves on your tongue and provides as much nourishment as 1 '
          + 'day of Rations.' },
      { key: 'cloak-of-invisibility', name: 'Cloak of Invisibility', category: 'Wondrous Item', rarity: 'Legendary',
        attunement: '',
        text: 'This cloak has 3 charges and regains 1d3 expended charges daily at dawn. While wearing the '
          + 'cloak, you can take a Magic action to pull its hood over your head and expend 1 charge to give '
          + 'yourself the Invisible condition for 1 hour. The effect ends early if you pull the hood down (no '
          + 'action required) or cease wearing the cloak.' },
      { key: 'elixir-of-health', name: 'Elixir of Health', category: 'Potion', rarity: 'Rare',
        attunement: null,
        text: 'When you drink this potion, you are cured of all magical contagions. In addition, the following '
          + 'conditions end on you: Blinded, Deafened, Paralyzed, and Poisoned.\n\n'
          + 'The clear, red liquid has tiny bubbles of light in it.' },
      { key: 'energy-bow', name: 'Energy Bow', category: 'Weapon (Longbow or Shortbow)', rarity: 'Very Rare',
        attunement: '',
        text: 'You gain a +1 bonus to attack rolls and damage rolls made with this magic weapon, which has no '
          + 'string. Each time you pull your arm back in a firing motion, a magical arrow made of golden '
          + 'energy appears nocked and ready to fire. An arrow produced by this weapon deals Force damage '
          + 'instead of Piercing damage on a hit, and it disappears after it hits or misses its target. Until '
          + 'it disappears, the arrow emits Bright Light in a 20-foot radius and Dim Light for an additional '
          + '20 feet.\n\n'
          + 'This weapon has the following additional properties.\n\n'
          + '**Arrow of Restraint.** Whenever you use this weapon to make a ranged attack against a creature, '
          + 'you can try to restrain the target instead of dealing damage to it. If the arrow hits, the '
          + 'target must succeed on a DC 15 Strength saving throw or have the Restrained condition for 1 '
          + 'minute. As an action, a creature Restrained by an arrow can make a DC 20 Strength (Athletics) '
          + 'check to try to break the restraint, ending the effect on itself on a successful check.\n\n'
          + '**Arrow of Transport.** As a Magic action, you can fire one energy arrow from this weapon at a '
          + 'target you can see within 60 feet of yourself. The target can be either a willing Medium or '
          + 'smaller creature or an object that isn\'t being worn or carried, provided the object is small '
          + 'enough to fit inside a 5-foot Cube. The arrow teleports the target to an unoccupied space you '
          + 'can see within 10 feet of you.\n\n'
          + '**Energy Ladder.** As a Magic action, you can loose a flurry of energy arrows from this weapon '
          + 'at a wall up to 60 feet away from yourself. The arrows become glowing rungs that stick out of '
          + 'the wall, forming a magical ladder up to 60 feet long on the wall. This ladder lasts for 1 '
          + 'minute before disappearing.' },
      { key: 'gloves-of-thievery', name: 'Gloves of Thievery', category: 'Wondrous Item', rarity: 'Uncommon',
        attunement: null,
        text: 'These gloves are imperceptible while worn. While wearing them, you gain a +5 bonus to Dexterity '
          + '(Sleight of Hand) checks.' },
      { key: 'hat-of-many-spells', name: 'Hat of Many Spells', category: 'Wondrous Item', rarity: 'Very Rare',
        attunement: 'by a Wizard',
        text: 'This pointed hat has the following properties.\n\n'
          + '**Spellcasting Focus.** While holding the hat, you can use it as a Spellcasting Focus for your '
          + 'Wizard spells. Any spell you cast using the hat gains a special Somatic component: you must '
          + 'reach into the hat and "pull" the spell out of it.\n\n'
          + '**Unknown Spell.** While holding the hat, you can try to cast a level 1+ spell you don\'t know. '
          + 'The spell must be on the Wizard spell list, it must be of a level you can cast, and it can\'t '
          + 'have Material components costing more than 1,000 GP. Once you decide on the spell, you must '
          + 'expend a spell slot of the spell\'s level. Then, to determine whether you cast the spell, make '
          + 'an Intelligence (Arcana) check (DC 10 plus the spell\'s level). On a successful check, you cast '
          + 'the spell using its normal casting time, and you can\'t use this property again until you finish '
          + 'a Short or Long Rest. On a failed check, you fail to cast the spell and a random effect occurs '
          + 'instead, determined by rolling on the following table.\n\n'
          + 'Any spell you cast from the hat uses your spell save DC and spell attack bonus.\n\n'
          + '| 1d100 | Effect |\n'
          + '|---|---|\n'
          + '| 01–50 | You cast a random spell determined by rolling 1d10: on a 1, Enlarge/Reduce (enlarge '
          + 'effect); on a 2, Enlarge/Reduce (reduce effect); on a 3, Faerie Fire; on a 4, Fireball; on a 5, '
          + 'Gust of Wind; on a 6, Invisibility (cast on yourself); on a 7, Lightning Bolt; on an 8, '
          + 'Phantasmal Force; on a 9, Polymorph; on a 10, Stinking Cloud. |\n'
          + '| 51–55 | You have the Stunned condition until the end of your next turn, believing something '
          + 'awesome just happened. |\n'
          + '| 56–60 | A harmless swarm of butterflies fills a 10-foot Cube within 30 feet of yourself. The '
          + 'swarm disperses after 1 minute. |\n'
          + '| 61–65 | You pull a nonmagical object out of the hat. Roll 1d4 to determine the object: on a 1, '
          + 'a vial of Acid; on a 2, a flask of Alchemist\'s Fire; on a 3, a Crowbar; on a 4, a lit Torch. |\n'
          + '| 66–70 | You suffer a bout of "magic sickness" and have the Poisoned condition for 1 hour. |\n'
          + '| 71–75 | You have the Petrified condition until the end of your next turn. |\n'
          + '| 76–80 | You pull a nonmagical object out of the hat. Roll 1d4 to determine the object: on a 1, '
          + 'a Dagger; on a 2, a Rope with a Grappling Hook tied to one end; on a 3, a bag of Caltrops; on a '
          + '4, a gem worth 50 GP. |\n'
          + '| 81–85 | A creature appears in an unoccupied space as close to you as possible. The creature '
          + 'isn\'t under your control and acts as it normally would, and it disappears after 1 hour or when '
          + 'it drops to 0 Hit Points. Roll 1d4 to determine the creature: on a 1, a Camel; on a 2, a '
          + 'Constrictor Snake; on a 3, an Elephant; on a 4, a Mule. |\n'
          + '| 86–90 | A Hostile Swarm of Bats flies out of the hat, occupies your space, and attacks you. |\n'
          + '| 91–95 | A vertical, 10-foot-diameter, two-way portal to another plane of existence opens in an '
          + 'unoccupied space within 30 feet of you and remains open until the end of your next turn. The GM '
          + 'determines where it leads. |\n'
          + '| 96–00 | You pull a magic item out of the hat. Roll 1d6 to determine the item\'s rarity: on a '
          + '1–3, Common; on a 4–5, Uncommon; on a 6, Rare. The GM chooses the item, which disappears after 1 '
          + 'hour if it\'s not consumed or destroyed before then. |' },
      { key: 'potion-of-invulnerability', name: 'Potion of Invulnerability', category: 'Potion', rarity: 'Rare',
        attunement: null,
        text: 'For 1 minute after you drink this potion, you have Resistance to all damage.\n\n'
          + 'This potion\'s syrupy liquid looks like liquefied iron.' },
      { key: 'potion-of-longevity', name: 'Potion of Longevity', category: 'Potion', rarity: 'Very Rare',
        attunement: null,
        text: 'When you drink this potion, your physical age is reduced by 1d6 + 6 years, to a minimum of 13 '
          + 'years. Each time you subsequently drink a Potion of Longevity, there is 10 percent cumulative '
          + 'chance that you instead age by 1d6 + 6 years.\n\n'
          + 'Suspended in this amber liquid is a tiny heart that, against all reason, is still beating. These '
          + 'ingredients vanish when the potion is opened.' },
      { key: 'potion-of-vitality', name: 'Potion of Vitality', category: 'Potion', rarity: 'Very Rare',
        attunement: null,
        text: 'When you drink this potion, it removes any Exhaustion levels you have and ends the Poisoned '
          + 'condition on you. For the next 24 hours, you regain the maximum number of Hit Points for any Hit '
          + 'Point Die you spend.\n\n'
          + 'This potion\'s crimson liquid regularly pulses with dull light, calling to mind a heartbeat.' },
      { key: 'quarterstaff-of-the-acrobat', name: 'Quarterstaff of the Acrobat', category: 'Weapon (Quarterstaff)', rarity: 'Very Rare',
        attunement: '',
        text: 'You have a +2 bonus to attack rolls and damage rolls made with this magic weapon.\n\n'
          + 'While holding this weapon, you can cause it to emit green Dim Light out to 10 feet, either as a '
          + 'Bonus Action or after you roll Initiative, or you can extinguish the light as a Bonus Action.\n\n'
          + 'While holding this weapon, you can take a Bonus Action to alter its form, turning it into a '
          + '6-inch rod (for ease of storage) or a 10-foot pole, or reverting it to a Quarterstaff; the '
          + 'weapon will elongate only as far as the surrounding space allows.\n\n'
          + 'In certain forms, the weapon has the following additional properties.\n\n'
          + '**Acrobatic Assist (Quarterstaff and 10-Foot Pole Forms Only).** While holding this weapon, you '
          + 'have Advantage on Dexterity (Acrobatics) checks.\n\n'
          + '**Attack Deflection (Quarterstaff Form Only).** When you are hit by an attack while holding the '
          + 'weapon, you can take a Reaction to twirl the weapon around you, gaining a +5 bonus to your Armor '
          + 'Class against the triggering attack, potentially causing the attack to miss you. You can\'t use '
          + 'this property again until you finish a Short or Long Rest.\n\n'
          + '**Ranged Weapon (Quarterstaff Form Only).** This weapon has the Thrown property with a normal '
          + 'range of 30 feet and a long range of 120 feet. Immediately after you make a ranged attack with '
          + 'the weapon, it flies back to your hand.' },
      { key: 'rod-of-resurrection', name: 'Rod of Resurrection', category: 'Rod', rarity: 'Legendary',
        attunement: '',
        text: 'The rod has 5 charges. While you hold it, you can cast one of the following spells from it: Heal '
          + '(expends 1 charge) or Resurrection (expends 5 charges).\n\n'
          + 'The rod regains 1 expended charge daily at dawn. If you expend the last charge, roll 1d20. On a '
          + '1, the rod disappears in a harmless burst of radiance.' },
      { key: 'sending-stones', name: 'Sending Stones', category: 'Wondrous Item', rarity: 'Uncommon',
        attunement: null,
        text: 'Sending Stones come in pairs, with each stone carved to match the other so the pairing is easily '
          + 'recognized. While you touch one stone, you can cast Sending from it. The target is the bearer of '
          + 'the other stone. If no creature bears the other stone, you know that fact as soon as you use the '
          + 'stone, and you don\'t cast the spell.\n\n'
          + 'Once Sending is cast using either stone, the stones can\'t be used again until the next dawn. If '
          + 'one of the stones in a pair is destroyed, the other one becomes nonmagical.' },
      { key: 'sentinel-shield', name: 'Sentinel Shield', category: 'Armor (Shield)', rarity: 'Uncommon',
        attunement: null,
        text: 'While holding this Shield, you have Advantage on Initiative rolls and Wisdom (Perception) '
          + 'checks. The Shield is emblazoned with a symbol of an eye.' },
      { key: 'shield-of-the-cavalier', name: 'Shield of the Cavalier', category: 'Armor (Shield)', rarity: 'Very Rare',
        attunement: '',
        text: 'While holding this Shield, you have a +2 bonus to Armor Class. This bonus is in addition to the '
          + 'Shield\'s normal bonus to AC.\n\n'
          + 'The Shield has the following additional properties that you can use while holding it.\n\n'
          + '**Forceful Bash.** When you take the Attack action, you can make one of the attack rolls using '
          + 'the Shield against a target within 5 feet of yourself. Apply your Proficiency Bonus and Strength '
          + 'modifier to the attack roll. On a hit, the Shield deals Force damage to the target equal to 2d6 '
          + '+ 2 plus your Strength modifier, and if the target is a creature, you can push it up to 10 feet '
          + 'directly away from yourself. If the creature is your size or smaller, you can also knock it '
          + 'down, giving it the Prone condition.\n\n'
          + '**Protective Field.** As a Reaction, when you or an ally you can see within 5 feet of you is '
          + 'targeted by an attack or makes a saving throw against an area of effect, you can use the Shield '
          + 'to create an immobile 5-foot Emanation originating from you. When the Emanation appears, any '
          + 'creatures or objects not fully contained within it are pushed into the nearest unoccupied spaces '
          + 'outside it. The attack or area of effect that triggered the Reaction has no effect on creatures '
          + 'and objects inside the Emanation, which lasts as long as you maintain Concentration, up to 1 '
          + 'minute. Nothing can pass into or out of the Emanation. A creature or object inside the Emanation '
          + 'can\'t be damaged by attacks or effects originating from outside, nor can a creature inside the '
          + 'Emanation damage anything outside it. Once this property is used, it can\'t be used again until '
          + 'the next dawn.' },
      { key: 'spell-scroll', name: 'Spell Scroll', category: 'Scroll', rarity: 'Varies',
        attunement: null,
        text: 'A Spell Scroll bears the words of a single spell, written in a mystical cipher. If the spell is '
          + 'on your spell list, you can read the scroll and cast its spell without Material components. '
          + 'Otherwise, the scroll is unintelligible. Casting the spell by reading the scroll requires the '
          + 'spell\'s normal casting time. Once the spell is cast, the scroll crumbles to dust. If the '
          + 'casting is interrupted, the scroll isn\'t lost.\n\n'
          + 'If the spell is on your spell list but of a higher level than you can normally cast, you make an '
          + 'ability check using your spellcasting ability to determine whether you cast the spell. The DC '
          + 'equals 10 plus the spell\'s level. On a failed check, the spell disappears from the scroll with '
          + 'no other effect.\n\n'
          + 'The level of the spell on the scroll determines the spell\'s saving throw DC and attack bonus, '
          + 'as well as the scroll\'s rarity, as shown in the following table.\n\n'
          + '| Spell Level | Rarity | Save DC | Attack Bonus |\n'
          + '|---|---|---|---|\n'
          + '| Cantrip | Common | 13 | +5 |\n'
          + '| 1 | Common | 13 | +5 |\n'
          + '| 2 | Uncommon | 13 | +5 |\n'
          + '| 3 | Uncommon | 15 | +7 |\n'
          + '| 4 | Rare | 15 | +7 |\n'
          + '| 5 | Rare | 17 | +9 |\n'
          + '| 6 | Very Rare | 17 | +9 |\n'
          + '| 7 | Very Rare | 18 | +10 |\n'
          + '| 8 | Very Rare | 18 | +10 |\n'
          + '| 9 | Legendary | 19 | +11 |\n\n'
          + '**Copying a Scroll into a Spellbook.** A Wizard spell on a Spell Scroll can be copied into a '
          + 'spellbook. When a spell is copied in this way, the copier must succeed on an Intelligence '
          + '(Arcana) check with a DC equal to 10 plus the spell\'s level. On a successful check, the spell '
          + 'is copied. Whether the check succeeds or fails, the Spell Scroll is destroyed.' },
      { key: 'thunderous-greatclub', name: 'Thunderous Greatclub', category: 'Weapon (Greatclub)', rarity: 'Very Rare',
        attunement: '',
        text: 'While you are attuned to this magic weapon, your Strength is 20 unless your Strength is already '
          + 'equal to or greater than that score. The weapon deals an extra 1d8 Thunder damage to any '
          + 'creature it hits and an extra 3d8 Thunder damage to objects it hits that aren\'t being worn or '
          + 'carried.\n\n'
          + 'The weapon has the following additional properties.\n\n'
          + '**Clap of Thunder.** As a Magic action, you can strike the weapon against a hard surface to '
          + 'create a loud clap of thunder audible out to 300 feet. You also create a 30-foot Cone of '
          + 'thunderous energy. Each creature in the Cone must succeed on a DC 15 Strength saving throw or '
          + 'have the Prone condition. Nonmagical objects in the Cone that aren\'t being worn or carried take '
          + '3d8 Thunder damage.\n\n'
          + '**Earthquake.** As a Magic action, you can strike the weapon against the ground to create an '
          + 'intense seismic disturbance in a 50-foot-radius circle centered on the point of impact. '
          + 'Structures in contact with the ground in that area take 50 Bludgeoning damage, and each creature '
          + 'on the ground in that area must succeed on a DC 20 Dexterity saving throw or have the Prone '
          + 'condition. If that creature is also concentrating, it must succeed on a DC 20 Constitution '
          + 'saving throw, or its Concentration is broken. In addition, you can cause a 30-foot-deep, '
          + '10-foot-wide fissure to open up on the ground anywhere in the area. Any creature on a spot where '
          + 'the fissure opens must make a DC 20 Dexterity saving throw, falling into the fissure on a failed '
          + 'save or moving with the fissure\'s edge on a successful one. Any structure on a spot where the '
          + 'fissure opens collapses into the fissure. Once you use this property, it can\'t be used again '
          + 'until the next dawn.' },
    ],
  },
  2014: {
    monsters: {
      'adult-brass-dragon': { speed: '40 ft., burrow 30 ft., fly 80 ft.' },
      'young-blue-dragon': { speed: '40 ft., burrow 20 ft., fly 80 ft.' },
      'air-elemental': { limits: { Whirlwind: 'Recharge 4–6' } },
      'animated-armor': { senses: `blindsight 60 ft. ${BLIND}` },
      'flying-sword': { senses: `blindsight 60 ft. ${BLIND}` },
      'rug-of-smothering': { senses: `blindsight 60 ft. ${BLIND}` },
      'violet-fungus': { senses: `blindsight 30 ft. ${BLIND}` },
      shrieker: { senses: `blindsight 30 ft. ${BLIND}` },
      'black-pudding': { senses: `blindsight 60 ft. ${BLIND}` },
      'gelatinous-cube': { senses: `blindsight 60 ft. ${BLIND}` },
      'gray-ooze': { senses: `blindsight 60 ft. ${BLIND}` },
      'ochre-jelly': { senses: `blindsight 60 ft. ${BLIND}` },
      'shambling-mound': { senses: `blindsight 60 ft. ${BLIND}` },
      grimlock: { senses: 'blindsight 30 ft. or 10 ft. while deafened (blind beyond this radius)' },
      'hunter-shark': { senses: 'blindsight 30 ft.' },
      wererat: { senses: 'darkvision 60 ft. (rat form only)' },
      ankheg: { limits: { 'Acid Spray': 'Recharge 6' } },
      'black-bear': { skills: 'Perception +3' },
      'blink-dog': { passive: 13, limits: { Teleport: 'Recharge 4–6' } },
      'bone-devil': { passive: 12 },
      'chain-devil': { passive: 11, cr: 8, xp: 3900, limits: { 'Animate Chains': REST } },
      'clay-golem': { limits: { Haste: 'Recharge 5–6' } },
      cloaker: { limits: { Phantasms: REST } },
      crocodile: { speed: '20 ft., swim 30 ft.' },
      'cult-fanatic': { hp: 33 },
      'dragon-turtle': { limits: { 'Steam Breath': 'Recharge 5–6' } },
      duergar: { limits: { Enlarge: REST, Invisibility: REST } },
      'dust-mephit': { limits: { 'Blinding Breath': 'Recharge 6' } },
      // "Variant" features are not in the document, so its licence does not cover them.
      erinyes: { drop: ['Variant: Rope of Entanglement'] },
      ettercap: { drop: ['Variant: Web Garrote'], limits: { Web: 'Recharge 5–6' } },
      'giant-lizard': { drop: ['Variant: Hold Breath', 'Variant: Spider Climb'] },
      satyr: { drop: ['Variant: Panpipes'] },
      ghast: { rename: { 'Turn Defiance': 'Turning Defiance' } },
      ghost: { limits: { Possession: 'Recharge 6' } },
      'giant-eagle': { languages: 'Giant Eagle, understands Common and Auran but can\'t speak them' },
      'giant-elk': { ac: 14, languages: 'Giant Elk, understands Common, Elvish, and Sylvan but can\'t speak them' },
      'giant-owl': { languages: 'Giant Owl, understands Common, Elvish, and Sylvan but can\'t speak them' },
      'giant-octopus': { limits: { 'Ink Cloud': REST } },
      octopus: { limits: { 'Ink Cloud': REST } },
      'giant-spider': { limits: { Web: 'Recharge 5–6' } },
      'gibbering-mouther': { limits: { 'Blinding Spittle': 'Recharge 5–6' } },
      gorgon: { limits: { 'Petrifying Breath': 'Recharge 5–6' } },
      'ice-devil': { immune: 'cold, fire, poison', limits: { 'Wall of Ice': 'Recharge 6' } },
      'ice-mephit': { limits: { 'Frost Breath': 'Recharge 6' } },
      imp: { resist: 'cold; bludgeoning, piercing, and slashing from nonmagical attacks that aren\'t silvered' },
      archmage: { resist: 'damage from spells; nonmagical bludgeoning, piercing, and slashing (from stoneskin)' },
      knight: { limits: { Leadership: REST } },
      manticore: { languages: 'Common' },
      'mummy-lord': { vulnerable: 'fire' },
      nalfeshnee: { limits: { 'Horror Nimbus': 'Recharge 5–6' } },
      priest: { skills: 'Medicine +7, Persuasion +3, Religion +4' },
      quasit: { rename: { Claw: 'Claws' } },
      'reef-shark': { dice: '4d8+4' },
      shadow: { skills: 'Stealth +4 (+6 in dim light or darkness)' },
      skeleton: { languages: 'understands all languages it knew in life but can\'t speak' },
      spider: { passive: 10 },
      spy: { skills: 'Deception +5, Insight +4, Investigation +5, Perception +6, Persuasion +5, '
        + 'Sleight of Hand +4, Stealth +4' },
      'steam-mephit': { limits: { 'Steam Breath': 'Recharge 6' } },
      'stone-golem': { limits: { Slow: 'Recharge 5–6' } },
      'storm-giant': { limits: { 'Lightning Strike': 'Recharge 5–6' } },
      'swarm-of-ravens': { skills: 'Perception +5' },
      assassin: { rename: { 'Sneak Attack (1/Turn)': 'Sneak Attack' } },
      vrock: { limits: { Spores: 'Recharge 6' } },
      'water-elemental': { limits: { Whelm: 'Recharge 4–6' } },
      werebear: { speed: '30 ft. (40 ft., climb 30 ft. in bear or hybrid form)' },
      wereboar: { speed: '30 ft. (40 ft. in boar form)' },
      weretiger: { speed: '30 ft. (40 ft. in tiger form)' },
      werewolf: { speed: '30 ft. (40 ft. in wolf form)' },
      wight: { resist: 'necrotic; bludgeoning, piercing, and slashing from nonmagical attacks that aren\'t silvered',
        immune: 'poison', conditions: 'exhaustion, poisoned' },
      zombie: { immune: 'poison' },
    },
    spells: {
      'antilife-shell': { range: 'Self (10-foot radius)' },
      'antimagic-field': { range: 'Self (10-foot-radius sphere)' },
      'burning-hands': { range: 'Self (15-foot cone)' }, 'color-spray': { range: 'Self (15-foot cone)' },
      'cone-of-cold': { range: 'Self (60-foot cone)' }, 'control-weather': { range: 'Self (5-mile radius)' },
      fear: { range: 'Self (30-foot cone)' }, 'globe-of-invulnerability': { range: 'Self (10-foot radius)' },
      'gust-of-wind': { range: 'Self (60-foot line)' }, 'lightning-bolt': { range: 'Self (100-foot line)' },
      'prismatic-spray': { range: 'Self (60-foot cone)' }, 'speak-with-plants': { range: 'Self (30-foot radius)' },
      'spirit-guardians': { range: 'Self (15-foot radius)' }, sunbeam: { range: 'Self (60-foot line)' },
      thunderwave: { range: 'Self (15-foot cube)' }, 'tiny-hut': { range: 'Self (10-foot-radius hemisphere)' },
      etherealness: { duration: 'up to 8 hours' }, prestidigitation: { duration: 'up to 1 hour' },
      thaumaturgy: { duration: 'up to 1 minute' }, 'find-the-path': { duration: '1 day' },
      'project-image': { duration: '1 day' }, forbiddance: { duration: '1 day' },
      'mass-cure-wounds': { school: 'Evocation' }, 'mass-heal': { school: 'Evocation' },
      revivify: { school: 'Necromancy' },
      confusion: { material: 'three nut shells' }, 'detect-thoughts': { material: 'a copper piece' },
      enlargereduce: { material: 'a pinch of powdered iron' },
      'feather-fall': { material: 'a small feather or piece of down' },
      'fire-shield': { material: 'a bit of phosphorus or a firefly' },
      'hold-monster': { material: 'a small, straight piece of iron' },
      'illusory-script': { material: 'a lead-based ink worth at least 10 gp, which the spell consumes' },
      'legend-lore': { material: 'incense worth at least 250 gp, which the spell consumes, and four ivory strips '
        + 'worth at least 50 gp each' },
      'see-invisibility': { material: 'a pinch of talc and a small sprinkling of powdered silver' },
      shatter: { material: 'a chip of mica' },
      'spike-growth': { material: 'seven sharp thorns or seven small twigs, each sharpened to a point' },
      'stone-shape': { material: 'soft clay, which must be worked into roughly the desired shape of the stone object' },
      'water-breathing': { material: 'a short reed or piece of straw' },
      'water-walk': { material: 'a piece of cork' },
    },
    items: {
      // Sold in packs; the raw data has the price of one.
      'arrow-bow': { name: 'Arrows (20)', cost: 1, weight: 1, text: '' },
      'blowgun-needles': { name: 'Blowgun Needles (50)', cost: 1, weight: 1, text: '' },
      'crossbow-bolt': { name: 'Crossbow Bolts (20)', cost: 1, weight: 1.5, text: '' },
      'sling-bullets': { name: 'Sling Bullets (20)', cost: 0.04, weight: 1.5, text: '' },
      'spike-iron': { name: 'Spikes, Iron (10)', cost: 1, weight: 5, text: '' },
      rod: { category: 'Adventuring Gear' }, staff: { category: 'Adventuring Gear' },
      wand: { category: 'Adventuring Gear' }, 'yew-wand': { category: 'Adventuring Gear' },
      'signet-ring': { category: 'Adventuring Gear', text: '' }, shield: { category: 'Armor' },
      // Their special property says the same.
      net: { text: '' }, lance: { text: '' },
      'wooden-staff': { category: 'Adventuring Gear' },
      'poison-basic': { category: 'Adventuring Gear' },
      // The document has no words of its own for these.
      abacus: { text: '' }, 'clothes-costume': { text: '' }, 'clothes-fine': { text: '' },
      'clothes-travelers': { text: '' }, 'grappling-hook': { text: '' }, 'hammer-sledge': { text: '' },
      hourglass: { text: '' }, 'ink-pen': { text: '' }, 'ladder-10-foot': { text: '' }, 'mirror-steel': { text: '' },
      'paper-one-sheet': { text: '' }, 'parchment-one-sheet': { text: '' }, 'pick-miners': { text: '' },
      piton: { text: '' }, robes: { text: '' }, 'sealing-wax': { text: '' }, shovel: { text: '' },
      'signal-whistle': { text: '' }, soap: { text: '' }, whetstone: { text: '' },
      'animated-shield': { category: 'Armor' }, 'arrow-catching-shield': { category: 'Armor' },
      'shield-of-missile-attraction': { category: 'Armor' }, 'spellguard-shield': { category: 'Armor' },
      'arrow-of-slaying': { category: 'Weapon' },
      'figurine-of-wondrous-power-ebony-fly': { attunement: false },
      'horn-of-valhalla-silver': { attunement: false },
      'ioun-stone-agility': { rarity: 'Very Rare' },
      'staff-of-swarming-insects': { rarity: 'Rare' }, 'staff-of-the-python': { rarity: 'Uncommon' },
    },
    text: [
      ['adult-silver-dragon', 'DC 22 Dexterity', 'DC 21 Dexterity'],
      ['assassin', 'The assassin deals an extra 13 (4d6)', 'Once per turn, the assassin deals an extra 14 (4d6)'],
      ['black-bear', '+4 to hit', '+3 to hit'], ['brown-bear', '+6 to hit', '+5 to hit'],
      ['purple-worm', '+14 to hit', '+9 to hit'], ['kraken', '+7 to hit', '+17 to hit'],
      ['druid', 'bludgeoning damage, or 6 (1d8 + 2) bludgeoning damage with shillelagh or if wielded with two hands',
        'bludgeoning damage, 4 (1d8) bludgeoning damage if wielded with two hands, or 6 (1d8 + 2) bludgeoning '
        + 'damage with shillelagh'],
      ['efreeti', 'equipment the djinni', 'equipment the efreeti'],
      ['efreeti', '3/day each:', '3/day:'],
      ['ettercap', 'The effect ends if', 'The effect also ends if'],
      ['doppelganger', 'The doppelganger has advantage on attack rolls',
        'In the first round of a combat, the doppelganger has advantage on attack rolls'],
      ['gladiator', 'reach 5 ft. or range', 'reach 5 ft. and range'],
      ['harpy', 'the must move on its turn toward the harpy by the most direct route.',
        'the target must move on its turn toward the harpy by the most direct route, trying to get within 5 feet.'],
      ['harpy', 'other than the harpy, a target can repeat the saving throw. A creature can also repeat',
        'other than the harpy, the target can repeat the saving throw. A charmed target can also repeat'],
      ['harpy', 'If a creature\'s saving throw', 'If the saving throw'],
      ['magmin', 'Until a target takes', 'Until a creature takes'],
      ['marilith', 'every turn in combat', 'every turn in a combat'],
      ['marilith', 'The marilith can make seven', 'The marilith makes seven'],
      ['shield-guardian', 'at least 1 hit. point', 'at least 1 hit point'],
      ['solar', 'spell casting ability', 'spellcasting ability'], ['solar', '190 hit points', '100 hit points'],
      ['weasel', 'one creature', 'one target'], ['werebear', 'were bear lycanthropy', 'werebear lycanthropy'],
      ['werewolf', 'two with its spear (humanoid form) or one with its bite and one with its claws (hybrid form)',
        'one with its bite and one with its claws or spear'],
      ['wolf', 'advantage on an attack roll against', 'advantage on attack rolls against'],
      ['blight', 'successful one. The spell', 'successful one. This spell'],
      ['blight', '5th level of higher', '5th level or higher'],
      ['conjure-animals', '7th-level, and', '7th-level slot, and'],
      ['control-water', 'dry land. instead create', 'dry land.\n\nIf you choose an area in a large body of water, '
        + 'you instead create'],
      ['create-or-destroy-water', 'cube within range\n', 'cube within range, extinguishing exposed flames in the '
        + 'area.\n'],
      ['disguise-self', 'apperance', 'appearance'],
      ['divine-word', '50hp or less', '50 hit points or fewer'],
      ['divine-word', '40 hp or less', '40 hit points or fewer'],
      ['divine-word', '30 hp or less: blinded, deafened and dazed',
        '30 hit points or fewer: blinded, deafened, and stunned'],
      ['divine-word', '20 hp or less: killed instantly. Regardless',
        '20 hit points or fewer: killed instantly\n\nRegardless'],
      ['entangle', 'starting form', 'starting from'],
      ['find-steed', 'that you choose, such as a warhorse', 'that you choose: a warhorse'],
      ['floating-disk', 'you. If can', 'you. It can'],
      ['hallow', 'such as ores', 'such as orcs'],
      ['floating-disk', '100 feet away from', '100 feet from'],
      ['hideous-laughter', 'The target had advantage', 'The target has advantage'],
      ['speak-with-animals', 'but at a minimum', 'but at minimum'],
      ['wish', 'ten creatures you can see resistance', 'ten creatures that you can see resistance'],
      ['longstrider', 'for each spell slot above', 'for each slot level above'],
      ['mending', 'such as a broken key', 'such as a broken chain link, two halves of a broken key'],
      ['mending', 'no longer than 1 foot', 'no larger than 1 foot'],
      ['mirror-image', 'illusionary', 'illusory'],
      ['mirror-image', 'roll a d20 to determine  roll a d20 to determine', 'roll a d20 to determine'],
      ['phantasmal-killer', 'At the start of each', 'At the end of each'],
      ['weird', 'At the start of each', 'At the end of each'],
      ['polymorph', 'A shapechanger automatically succeeds on this saving throw.',
        'The spell has no effect on a shapechanger or a creature with 0 hit points.'],
      ['see-invisibility', 'For the duration of the spell, you', 'For the duration, you'],
      ['see-invisibility', 'through Ethereal. The ethereal objects and creatures appear ghostly translucent',
        'into the Ethereal Plane. Ethereal creatures and objects appear ghostly and translucent'],
      ['shillelagh', 'club or a quarterstaff', 'club or quarterstaff'],
      ['spike-growth', 'The development of land', 'The transformation of the ground'],
      ['spike-growth', 'does not see the area when the spell is spell casts must',
        'can\'t see the area at the time the spell is cast must'],
      ['spiritual-weapon', 'above the 2nd', 'above 2nd'], ['unseen-servant', 'pouring wind', 'pouring wine'],
      ['zone-of-truth', 'aware of the fate and can avoid answering questions she would normally have responded with a '
        + 'lie. Such a creature can remain evasive in his answers as they remain within the limits of truth',
      'aware of the spell and can thus avoid answering questions to which it would normally respond with a lie. '
        + 'Such a creature can be evasive in its answers as long as it remains within the boundaries of the truth'],
      ['teleport', 'consults the table.', 'consults the table.\n\n'
        + '| Familiarity | Mishap | Similar Area | Off Target | On Target |\n|---|---|---|---|---|\n'
        + '| Permanent circle | — | — | — | 01–100 |\n| Associated object | — | — | — | 01–100 |\n'
        + '| Very familiar | 01–05 | 06–13 | 14–24 | 25–100 |\n| Seen casually | 01–33 | 34–43 | 44–53 | 54–100 |\n'
        + '| Viewed once | 01–43 | 44–53 | 54–73 | 74–100 |\n| Description | 01–43 | 44–53 | 54–73 | 74–100 |\n'
        + '| False destination | 01–50 | 51–100 | — | — |'],
      ['spell-scroll-1st-level', 'you can use an action to read the scroll and cast its spell without having to provide '
        + 'any of the spell\'s components. Otherwise, the scroll is unintelligible.', 'you can read the scroll and cast '
        + 'its spell without providing any material components. Otherwise, the scroll is unintelligible. Casting the '
        + 'spell by reading the scroll requires the spell\'s normal casting time. Once the spell is cast, the words on '
        + 'the scroll fade, and it crumbles to dust. If the casting is interrupted, the scroll is not lost.'],
      ['spell-scroll-1st-level', ' Once the spell is cast, the words on the scroll fade, and the scroll itself '
        + 'crumbles to dust.', ''],
      ['belt-of-cloud-giant-strength', 'Legendary |"', 'Legendary |'],
      ['bag-of-tricks', 'corresponds to the bag\'s color.', 'corresponds to the bag\'s color. The creature vanishes at '
        + 'the next dawn or when it is reduced to 0 hit points.'],
      ['ioun-stone-absorption', '**_Fortitude (Very Rare)_**. Your Constitution score increases by 2, to a maximum '
        + 'of 20, while this pink rhomboid orbits your head.', '**_Absorption (Very Rare)_**. While this pale lavender '
        + 'ellipsoid orbits your head, you can use your reaction to cancel a spell of 4th level or lower cast by a '
        + 'creature you can see and targeting only you.\n\nOnce the stone has canceled 20 levels of spells, it burns '
        + 'out and turns dull gray, losing its magic. If you are targeted by a spell whose level is higher than the '
        + 'number of spell levels the stone has left, the stone can\'t cancel it.'],
    ],
    cut: { 'deck-of-many-things': '\n\n#', 'wings-of-flying': '## Sentient Magic Items' },
    drop: 'donkey elf-drow gnome-deep-svirfneblin acid-vial copper-piece silver-piece electrum-piece gold-piece '
      + 'platinum-piece',
    // Missing from the raw data.
    added: [
      { key: 'ammunition-1-2-or-3', name: 'Ammunition, +1, +2, or +3', category: 'Weapon (any ammunition)', rarity: 'Uncommon (+1), Rare (+2), or Very Rare (+3)',
        attunement: null,
        text: 'You have a bonus to attack and damage rolls made with this piece of magic ammunition. The bonus '
          + 'is determined by the rarity of the ammunition. Once it hits a target, the ammunition is no '
          + 'longer magical.' },
      { key: 'armor-1-2-or-3', name: 'Armor, +1, +2, or +3', category: 'Armor (light, medium, or heavy)', rarity: 'Rare (+1), Very Rare (+2), or Legendary (+3)',
        attunement: null,
        text: 'You have a bonus to AC while wearing this armor. The bonus is determined by its rarity.' },
      { key: 'berserker-axe', name: 'Berserker Axe', category: 'Weapon (any axe)', rarity: 'Rare',
        attunement: '',
        text: 'You gain a +1 bonus to attack and damage rolls made with this magic weapon. In addition, while '
          + 'you are attuned to this weapon, your hit point maximum increases by 1 for each level you have '
          + 'attained.\n\n'
          + '**Curse.** This axe is cursed, and becoming attuned to it extends the curse to you. As long as '
          + 'you remain cursed, you are unwilling to part with the axe, keeping it within reach at all times. '
          + 'You also have disadvantage on attack rolls with weapons other than this one, unless no foe is '
          + 'within 60 feet of you that you can see or hear.\n\n'
          + 'Whenever a hostile creature damages you while the axe is in your possession, you must succeed on '
          + 'a DC 15 Wisdom saving throw or go berserk. While berserk, you must use your action each round to '
          + 'attack the creature nearest to you with the axe. If you can make extra attacks as part of the '
          + 'Attack action, you use those extra attacks, moving to attack the next nearest creature after you '
          + 'fell your current target. If you have multiple possible targets, you attack one at random. You '
          + 'are berserk until you start your turn with no creatures within 60 feet of you that you can see '
          + 'or hear.' },
      { key: 'ioun-stone-fortitude', name: 'Ioun Stone (Fortitude)', category: 'Wondrous Item', rarity: 'Very Rare',
        attunement: '',
        text: 'An Ioun stone is named after Ioun, a god of knowledge and prophecy revered on some worlds. Many '
          + 'types of Ioun stone exist, each type a distinct combination of shape and color.\n\n'
          + 'When you use an action to toss one of these stones into the air, the stone orbits your head at a '
          + 'distance of 1d3 feet and confers a benefit to you. Thereafter, another creature must use an '
          + 'action to grasp or net the stone to separate it from you, either by making a successful attack '
          + 'roll against AC 24 or a successful DC 24 Dexterity (Acrobatics) check. You can use an action to '
          + 'seize and stow the stone, ending its effect.\n\n'
          + 'A stone has AC 24, 10 hit points, and resistance to all damage. It is considered to be an object '
          + 'that is being worn while it orbits your head.\n\n'
          + '**_Fortitude (Very Rare)_**. Your Constitution score increases by 2, to a maximum of 20, while '
          + 'this pink rhomboid orbits your head.' },
      { key: 'shield-1-2-or-3', name: 'Shield, +1, +2, or +3', category: 'Armor (shield)', rarity: 'Uncommon (+1), Rare (+2), or Very Rare (+3)',
        attunement: null,
        text: 'While holding this shield, you have a bonus to AC determined by the shield\'s rarity. This bonus '
          + 'is in addition to the shield\'s normal bonus to AC.' },
    ],
  },
};
