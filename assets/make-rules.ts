/**
 * Makes assets/rules/2014.json and 2024.json from the raw files of the Open5e API (documents srd-2014 and
 * srd-2024). Run by hand, never by the app or its build: `node assets/make-rules.ts <folder with the raw files>`.
 * It stops at anything that it does not know, so that nothing is dropped silently.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONDITIONS, TOKEN_SIZES, type Edition } from '../src/shared/protocol.ts';
import type { Block, Inline, RulesEntry } from '../src/shared/rules.ts';
import { ARMOR_BONUS_RARITY, CLASSES_2014, DEVIL_SIGHT, FIXES, FOLDS, IMMUNITIES, MEDIUM_OR_SMALL, RESISTANCES,
  SHAPECHANGE_NOTE, SPELL_NOTES, TINY, VULNERABILITIES, type ItemFix } from './rules-fixes.ts';

// ----- The raw files, as far as they are used -----

interface Named { name: string }
interface Keyed extends Named { key: string }
interface RawFeature extends Named {
  desc: string; action_type?: string; order_in_statblock?: number;
  legendary_action_cost?: number | null; limited_to_form?: string | null;
  usage_limits?: { type: string; param?: number } | null;
}
type Scores = Record<'strength' | 'dexterity' | 'constitution' | 'intelligence' | 'wisdom' | 'charisma', number>;
interface RawCreature extends Keyed {
  type: Named; size: Named; alignment: string; languages: { as_string: string };
  armor_class: number; armor_detail: string; hit_points: number; hit_dice: string;
  challenge_rating: number; experience_points: number; initiative_bonus: number; passive_perception: number;
  ability_scores: Scores; modifiers: Scores; saving_throws: Partial<Scores>; saving_throws_all: Scores;
  skill_bonuses: Record<string, number>;
  speed: { walk?: number; burrow?: number; climb?: number; fly?: number; swim?: number; hover?: boolean };
  darkvision_range: number | null; blindsight_range: number | null; tremorsense_range: number | null;
  truesight_range: number | null;
  resistances_and_immunities: {
    damage_immunities_display: string; damage_resistances_display: string;
    damage_vulnerabilities_display: string; condition_immunities_display: string;
  };
  actions: RawFeature[]; traits: RawFeature[];
}
interface RawSpell extends Keyed {
  desc: string; higher_level: string; level: number; school: Named; classes: Named[]; range_text: string;
  ritual: boolean; concentration: boolean; casting_time: string; reaction_condition: string | null;
  verbal: boolean; somatic: boolean; material: boolean; material_specified: string; duration: string;
}
interface RawItem extends Keyed {
  desc: string; category: Named; cost: string; weight: string;
  weapon: Keyed | null; armor: Keyed | null;
  rarity?: Named; requires_attunement?: boolean; attunement_detail?: string | null;
}
interface RawWeapon extends Keyed {
  damage_dice: string; damage_type: Named | null; is_simple: boolean; range: number; long_range: number;
  properties: { property: { name: string; type: string | null; desc: string }; detail: string | null }[];
}
interface RawArmor extends Keyed {
  ac_display: string; category: string; strength_score_required: number | null;
  grants_stealth_disadvantage: boolean;
}
interface RawCondition extends Keyed { descriptions: { desc: string; document: string }[] }

/** Joins pieces of plain text that stand side by side. */
function joined(line: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const piece of line) {
    const last = out.at(-1);
    if (typeof piece === 'string' && typeof last === 'string') out[out.length - 1] = last + piece;
    else if (piece !== '') out.push(piece);
  }
  return out;
}
function tidy(block: Block): Block {
  if ('p' in block) return { p: joined(block.p) };
  if ('list' in block) return { list: block.list.map(joined) };
  return block;
}

/** "… any of its properties: Cast Spell. You can …" */
const RUN_IN = new RegExp('(^|[.:!)] )((?:[A-Z][\\w\'’/-]*)(?: (?:[A-Z][\\w\'’/-]*|of|the|and|or|a|an|to|from|with|in|on|for|by))*'
  + '(?: \\([^)]*\\))?\\.) (?=[A-Z])', 'g');

class Stop extends Error {}
const stop = (where: string, what: string): never => { throw new Stop(`${where}: ${what}`); };

const root = join(import.meta.dirname, '..');
const folder = process.argv[2];
if (!folder) stop('make-rules', 'name the folder with the raw files');
/** The files are checked by what the converter does with them: it stops at a value that it does not know. */
function read<T>(name: string): T[] {
  const parsed: T[] | { results: T[] } = JSON.parse(readFileSync(join(String(folder), `${name}.json`), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed.results;
}

const ARTS = new Set(readdirSync(join(root, 'assets/tokens')).map((file) => file.replace(/\.svg$/, '')));
const words = (list: string): string[] => list.split(' ');
const slug = (name: string): string => name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '');
const keyOf = (raw: Keyed): string => raw.key.slice(raw.key.indexOf('_') + 1);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const titled = (text: string): string => text.replace(/(^|[ (/-])([a-z])/g,
  (_all, before: string, letter: string) => before + letter.toUpperCase());
const signed = (value: number): string => (value < 0 ? `−${-value}` : `+${value}`);

function convert(edition: Edition): RulesEntry[] {
  const modern = edition === '2024';
  const fixes = FIXES[edition];
  const dropped = new Set(words(fixes.drop));
  const load = <T extends Keyed>(name: string): T[] =>
    read<T>(`srd-${edition}-${name}`).filter((raw) => !dropped.has(keyOf(raw)));
  const usedText = new Set<number>();
  const usedCut = new Set<string>();

  // ----- Text -----

  /** Straight quotes, the game master by the document's name, and the corrections. */
  function clean(key: string, raw: string): string {
    let text = raw.replace(/\r\n?/g, '\n').replace(/[’‘]/g, '\'').replace(/[“”]/g, '"');
    fixes.text.forEach(([of, wrong, right], at) => {
      if (of !== key || !text.includes(wrong)) return;
      usedText.add(at);
      text = text.replaceAll(wrong, () => right);
    });
    const cut = fixes.cut[key];
    if (cut !== undefined && text.includes(cut)) {
      usedCut.add(key);
      text = text.slice(0, text.lastIndexOf(cut));
    }
    // A hyphen that became a star: "a 5* foot radius".
    text = text.replace(/(\w)\* (?=(?:level|use|foot|wide)\b)/g, '$1-');
    // Tables of which the lines ran together.
    text = text.replace(/ Table: ([^|\n]+?) \|(?=.*\| \|-)/g, '\nTable: $1\n|');
    text = text.split('\n').map((line) => (/^\|.*\| \|-/.test(line) ? line.replace(/\| \|/g, '|\n|')
      .replace(/\|[^|\n]*$/, (rest) => `|\n${rest.slice(1)}`) : line)).join('\n');
    text = text.replace(/\bDM\b/g, 'GM').replace(/(\d) x (?=\d)/g, '$1 × ');
    if (modern) {
      text = text
        // Links of another tool: [word|book|what to show], of which only pieces are left.
        .replace(/(?:Short Rest|[A-Z][a-z]+(?: \[Area of Effect\])?)\|XPHB\|/g, '')
        .replace(/\[(hover)\]/g, '($1)')
        .replace(/\bHitom ?The /g, '_Hit or Miss:_ The ')
        .replace(/\b(First|Second) Failure The /g, '_$1 Failure:_ The ')
        // Headings that ran into the text: a sentence of capitalized words only.
        .replace(RUN_IN, (all, before: string, name: string) =>
          (/^Ability: /.test(raw) ? all : `${before}\n**${name}** `))
        // The raw data has no "Hit:".
        .replace(/(Attack Roll: \+\d.*? (?:ft|feet)\. )(?=\d|The target)/g, '$1_Hit:_ ');
    }
    return text;
  }

  const conditionName = CONDITIONS.map((id) => id).join('|');
  const beforeCondition = new RegExp(
    `\\b(?:${conditionName})\\b(?=(?:,? (?:(?:and|or|and/or) )?(?:the )?(?:${conditionName})\\b|,)*,? conditions?\\b)`, 'gi');
  const spellIds = new Map<string, string>();

  /** The condition that is being made: it has no links to itself. */
  let own = '';
  /** Links every condition whose name stands before the word "condition". */
  function withConditions(text: string): Inline[] {
    const parts: Inline[] = [];
    let at = 0;
    for (const match of text.matchAll(beforeCondition)) {
      if (`c-${match[0].toLowerCase()}` === own) continue;
      if (match.index > at) parts.push(text.slice(at, match.index));
      parts.push({ to: `c-${match[0].toLowerCase()}`, text: match[0] });
      at = match.index + match[0].length;
    }
    if (at < text.length) parts.push(text.slice(at));
    return parts;
  }

  const spellId = (name: string): string | undefined => spellIds.get(slug(name));
  const MARKS = [/\*\*\*(.+?)\*\*\*/s, /\*\*_(.+?)_\*\*/s, /\*\*(.+?)\*\*/s, /(?<![\w*])\*(?![\s*])(.+?)\*(?!\*)/s,
    /(?<!\w)_(?!\s)(.+?)_(?!\w)/s];

  function inline(where: string, raw: string): Inline[] {
    const text = raw.replaceAll('\\*', '\u0001');
    let first: { at: number; length: number; inner: string; mark: number } | null = null;
    MARKS.forEach((mark, index) => {
      const match = mark.exec(text);
      if (match && (!first || match.index < first.at)) {
        first = { at: match.index, length: match[0].length, inner: match[1] ?? '', mark: index };
      }
    });
    return first ? around(where, text, first) : plain(where, text);
  }
  function around(where: string, text: string,
    { at, length, inner, mark }: { at: number; length: number; inner: string; mark: number }): Inline[] {
    const link = mark > 2 ? spellId(inner) : undefined;
    const content: Inline[] = link ? [{ to: link, text: inner }] : inline(where, inner);
    const marked: Inline = mark < 2 ? { b: [{ i: content }] } : mark === 2 ? { b: content } : { i: content };
    return [...inline(where, text.slice(0, at)), marked, ...inline(where, text.slice(at + length))];
  }
  function plain(where: string, text: string): Inline[] {
    const odd = /[*_|<>`#[\]{}\\]|&\w+;|XPHB|https?:/.exec(text);
    if (odd) stop(where, `does not know "${odd[0]}" in "${text.slice(Math.max(0, odd.index - 40), odd.index + 40)}"`);
    return withConditions(text.replaceAll('\u0001', '*'));
  }

  /** 'At Will: Light, Fireball (level 5 version)' becomes a bold label and links. */
  const SPELL_LIST = new RegExp('^(?:\\*\\*)?((?:At will|\\d/day(?: each)?|Cantrips? \\([^)]*\\)|'
    + '\\d(?:st|nd|rd|th)[ -]level \\([^)]*\\)|1st-5th level \\([^)]*\\)))(?::\\*\\*|:) *(.+)$', 'i');
  function spellList(where: string, line: string): Inline[] | null {
    const match = SPELL_LIST.exec(line);
    if (!match) return null;
    const notes = SPELL_NOTES.find(([monster]) => modern && monster === where.split(' ')[1])?.[1] ?? {};
    const out: Inline[] = [{ b: [`${match[1]}:`] }, ' '];
    // Commas inside brackets do not part two spells.
    (match[2] ?? '').replace(/[*_]/g, '').split(/, *(?![^(]*\))/).forEach((item, index) => {
      const [, name = '', rest = ''] = /^(.*?)( \(.*\)|\*)?$/.exec(item.trim()) ?? [];
      const to = spellId(name) ?? stop(where, `no spell "${name}"`);
      const note = notes[name] ?? (modern && name === 'Shapechange' ? SHAPECHANGE_NOTE : null);
      if (note) usedNotes.add(`${where.split(' ')[1]} ${name}`);
      out.push(...(index ? [', '] : []), { to, text: name });
      const after = rest + (note ? ` (${note})` : '');
      if (after) out.push(...plain(where, after));
    });
    return out;
  }
  const usedNotes = new Set<string>();

  function blocks(where: string, raw: string): Block[] {
    const out: Block[] = [];
    const lines = raw.replace(/\n>/g, '\n').replace(/^>/, '').split('\n').map((line) => line.trim());
    let name = '';
    for (let at = 0; at < lines.length; at++) {
      const line = lines[at] ?? '';
      const last = out.at(-1);
      if (line === '') continue;
      const spells = spellList(where, line.replace(/^[-*] /, ''));
      const bullet = /^[-*•] (.+)$/.exec(line);
      const heading = /^#{1,6} (.+)$/.exec(line);
      const caption = /^(?:Table: (.+)|\*\*([^*]+?)(?: \(table\))?\*\*)$/.exec(line);
      if (spells) {
        if (last && 'list' in last) last.list.push(spells); else out.push({ list: [spells] });
      } else if (line.startsWith('|')) {
        const rows: string[][] = [];
        for (; (lines[at] ?? '').startsWith('|'); at++) {
          rows.push((lines[at] ?? '').replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
        }
        at--;
        const [head = [], rule = [], ...body] = rows;
        if (!rule.every((cell) => /^:?-+:?$/.test(cell))) stop(where, 'a table without a line under its head');
        for (const row of body) if (row.length !== head.length) stop(where, `a table row of ${row.length} cells`);
        const cells = (row: string[]): Inline[][] => row.map((cell) => inline(where, cell));
        out.push({ table: { name, head: cells(head), rows: body.map(cells) } });
        name = '';
      } else if (caption && nextText(lines, at).startsWith('|')) {
        name = (caption[1] ?? caption[2] ?? '').replace(/ \(table\)$/, '');
      } else if (heading) {
        out.push({ h: heading[1] ?? '' });
      } else if (bullet) {
        // In 2024 a point of a condition begins with its name.
        const named = where.startsWith('condition') && modern
          ? (bullet[1] ?? '').replace(/^([A-Z][^.]*\.) /, '**$1** ') : bullet[1] ?? '';
        const item = inline(where, named);
        if (last && 'list' in last) last.list.push(item); else out.push({ list: [item] });
      } else {
        out.push({ p: inline(where, line) });
      }
    }
    if (name) stop(where, `no table after "${name}"`);
    return out;
  }
  const nextText = (lines: string[], at: number): string => lines.slice(at + 1).find((line) => line !== '') ?? '';

  // ----- Conditions -----

  function conditions(): RulesEntry[] {
    return CONDITIONS.map((id) => {
      const raw = read<RawCondition>('conditions').find((one) => one.key === id) ?? stop(id, 'no such condition');
      const text = raw.descriptions.find((one) => one.document === `srd-${edition}`)?.desc ?? stop(id, 'no text');
      own = `c-${id}`;
      const body = blocks(`condition ${id}`, clean(id, text));
      own = '';
      return { id: `c-${id}`, kind: 'condition', name: raw.name, line: 'Condition', facts: [], body };
    });
  }

  // ----- Spells -----

  const times: Record<string, string> = modern
    ? { action: 'Action', 'bonus-action': 'Bonus Action', reaction: 'Reaction' }
    : { action: '1 action', 'bonus-action': '1 bonus action', reaction: '1 reaction' };
  const schools = new Set(['Abjuration', 'Conjuration', 'Divination', 'Enchantment', 'Evocation', 'Illusion',
    'Necromancy', 'Transmutation']);

  function spells(): RulesEntry[] {
    const raws = load<RawSpell>('spells');
    const classes = new Map(modern ? [] : CLASSES_2014.flatMap(([list, keys]) => words(keys).map((key) => [key, list])));
    for (const key of [...Object.keys(fixes.spells), ...classes.keys()]) {
      if (!raws.some((raw) => keyOf(raw) === key)) stop(key, 'a correction for a spell that is not there');
    }
    return raws.map((raw) => {
      const key = keyOf(raw);
      const fix = fixes.spells[key] ?? {};
      const where = `spell ${key}`;
      const units = /^(\d+) ?(minute|hour)s?$/.exec(raw.casting_time);
      let time = fix.time ?? times[raw.casting_time]
        ?? (units ? `${units[1]} ${units[2]}${units[1] === '1' ? '' : 's'}` : stop(where, `time ${raw.casting_time}`));
      if (raw.ritual) time += modern ? ' or Ritual' : ' or ritual';
      const condition = fix.condition ?? raw.reaction_condition;
      if (condition) time += `, ${clean(key, condition)}`;
      const material = clean(key, fix.material ?? raw.material_specified).replace(/\.$/, '');
      const parts = [raw.verbal && 'V', raw.somatic && 'S', raw.material && 'M'].filter(Boolean).join(', ');
      if (raw.material && !material) stop(where, 'no material');
      const duration = fix.duration ?? raw.duration;
      const school = fix.school ?? raw.school.name;
      if (!schools.has(school)) stop(where, `school ${school}`);
      const level = raw.level === 0 ? 'Cantrip' : `Level ${raw.level}`;
      const body = blocks(where, clean(key, raw.desc));
      if (raw.higher_level) {
        const label = raw.level === 0 ? 'Cantrip Upgrade.' : modern ? 'Using a Higher-Level Spell Slot.' : 'At Higher Levels.';
        const [first, ...rest] = blocks(where, clean(key, raw.higher_level));
        if (!first || !('p' in first)) return stop(where, 'higher levels without a paragraph');
        body.push(modern || raw.level > 0 ? { p: [{ b: [label] }, ' ', ...first.p] } : first, ...rest);
      }
      return { id: `s-${key}`, kind: 'spell', name: clean(key, raw.name), line: `Spell · ${level}`,
        facts: [
          ['School', [school]], ['Casting time', [time]], ['Range', [fix.range ?? capital(raw.range_text)]],
          ['Components', [parts + (material ? ` (${material.charAt(0).toLowerCase()}${material.slice(1)})` : '')]],
          ['Duration', [raw.concentration ? `Concentration, up to ${duration}` : capital(duration)]],
          ['Classes', [classes.get(key) ?? raw.classes.map((one) => one.name).sort().join(', ')]],
        ], body };
    });
  }

  // ----- Monsters -----

  const many = (list: [string, string][], key: string): string | undefined =>
    modern ? list.find(([, keys]) => words(keys).includes(key))?.[0] : undefined;
  const LAIR_FREE = new Set(['solar', 'tarrasque', 'unicorn']);
  /** With 0 as challenge the raw data has no experience at all; these few have none in the document either. */
  const NO_XP = new Set(modern ? ['giant-fly', 'seahorse', 'shrieker-fungus'] : ['frog', 'sea-horse']);
  const SECTIONS: [type: string, heading: string][] = [['TRAIT', modern ? 'Traits' : ''], ['ACTION', 'Actions'],
    ['BONUS_ACTION', 'Bonus Actions'], ['REACTION', 'Reactions'], ['LEGENDARY_ACTION', 'Legendary Actions']];

  function monsters(): RulesEntry[] {
    const raws = load<RawCreature>('creatures');
    const known = new Set(raws.map(keyOf));
    const listed = [...Object.keys(fixes.monsters), ...(modern ? [TINY, MEDIUM_OR_SMALL, DEVIL_SIGHT,
      ...[...RESISTANCES, ...VULNERABILITIES, ...IMMUNITIES].map(([, keys]) => keys)].flatMap(words) : [])];
    for (const key of listed) if (!known.has(key)) stop(key, 'a correction for a monster that is not there');
    return raws.map(monster);
  }

  /** The names of conditions in a list become links; the rest stays. */
  function immunities(text: string): Inline[] {
    const out: Inline[] = [];
    let at = 0;
    for (const match of text.matchAll(new RegExp(`\\b(?:${conditionName})\\b`, 'gi'))) {
      if (match.index > at) out.push(text.slice(at, match.index));
      out.push({ to: `c-${match[0].toLowerCase()}`, text: match[0] });
      at = match.index + match[0].length;
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
  }

  function monster(raw: RawCreature): RulesEntry {
    const key = keyOf(raw);
    const fix = fixes.monsters[key] ?? {};
    const where = `monster ${key}`;
    const either = modern && words(MEDIUM_OR_SMALL).includes(key);
    const sizeName = modern && words(TINY).includes(key) ? 'Tiny' : either ? 'Medium' : raw.size.name;
    const size = TOKEN_SIZES.find((one) => one === sizeName.toLowerCase()) ?? stop(where, `size ${sizeName}`);
    const alignment = fix.alignment ?? raw.alignment;
    const type = modern ? raw.type.name : raw.type.name.toLowerCase();
    const kind = `${either ? 'Medium or Small' : sizeName} ${type}, ${modern ? titled(alignment) : alignment}`;

    const { walk = 0, burrow = 0, climb = 0, fly = 0, swim = 0, hover = false } = raw.speed;
    const other = (name: string, feet: number, after = ''): string[] =>
      feet ? [`${modern ? capital(name) : name} ${feet} ft.${after}`] : [];
    const speed = fix.speed ?? [`${walk} ft.`, ...other('burrow', burrow), ...other('climb', climb),
      ...other('fly', fly, hover ? ' (hover)' : ''), ...other('swim', swim)].join(', ');

    const sense = (name: string, feet: number | null): string[] =>
      feet ? [`${modern ? capital(name) : name} ${feet} ft.${name === 'darkvision' && modern
        && words(DEVIL_SIGHT).includes(key) ? ' (unimpeded by magical darkness)' : ''}`] : [];
    const senses = [...(fix.senses ? [fix.senses] : [
      ...sense('blindsight', raw.blindsight_range), ...sense('darkvision', raw.darkvision_range),
      ...sense('tremorsense', raw.tremorsense_range), ...sense('truesight', raw.truesight_range)]),
    `${modern ? 'Passive' : 'passive'} Perception ${fix.passive ?? raw.passive_perception}`].join(modern ? '; ' : ', ');

    const short: [keyof Scores, string][] = [['strength', 'Str'], ['dexterity', 'Dex'], ['constitution', 'Con'],
      ['intelligence', 'Int'], ['wisdom', 'Wis'], ['charisma', 'Cha']];
    // A few animals have every save and every skill at 0, which means none.
    const bonuses = (list: [string, number][]): string =>
      list.length > 5 && list.every(([, value]) => value === 0) ? '' : list.map(([name, value]) => `${name} ${signed(value)}`).join(', ');
    // In 2024 every ability has a save: only those that differ from the modifier are worth a line.
    const saves = fix.saves ?? bonuses(modern
      ? short.filter(([ability]) => raw.saving_throws_all[ability] !== raw.modifiers[ability])
        .map(([ability, name]) => [name, raw.saving_throws_all[ability]])
      : short.flatMap(([ability, name]): [string, number][] => {
        const value = raw.saving_throws[ability];
        return value === undefined ? [] : [[name, value]];
      }));
    const skills = fix.skills ?? bonuses(Object.entries(raw.skill_bonuses)
      .map(([name, value]): [string, number] => [titled(name.replaceAll('_', ' ')).replace(' Of ', ' of '), value]).sort());

    const lists = raw.resistances_and_immunities;
    const cased = (text: string): string => clean(key, modern ? titled(text) : /^were|^horned-devil|^night-hag/.test(key) ? text
      : text.replace(/not made with (silvered|adamantine) weapons/, 'that aren\'t $1'));
    const immune = many(IMMUNITIES, key) ?? fix.immune ?? (modern
      ? [lists.damage_immunities_display, lists.condition_immunities_display].filter(Boolean).map(cased).join('; ')
      : cased(lists.damage_immunities_display));
    const challenge = fix.cr ?? raw.challenge_rating;
    const fractions: Record<string, string> = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' };
    const rating = fractions[challenge] ?? (Number.isInteger(challenge) ? String(challenge) : stop(where, 'challenge'));
    const xp = fix.xp ?? (challenge === 0 && !NO_XP.has(key) ? 10 : raw.experience_points);
    const facts: [string, Inline[]][] = [
      ['Saving throws', [saves]], ['Skills', [skills]],
      ['Vulnerabilities', [many(VULNERABILITIES, key) ?? fix.vulnerable ?? cased(lists.damage_vulnerabilities_display)]],
      ['Resistances', [many(RESISTANCES, key) ?? fix.resist ?? cased(lists.damage_resistances_display)]],
      ['Immunities', immunities(immune)],
      ['Condition immunities', modern ? [] : immunities(fix.conditions ?? lists.condition_immunities_display)],
      ['Senses', [senses]], ['Languages', [clean(key, fix.languages ?? raw.languages.as_string) || 'None']],
      ['Challenge', [`${rating} (${xp.toLocaleString('en-US')} XP)`]],
    ];

    const detail = modern && raw.armor_detail === 'natural armor' ? '' : raw.armor_detail.replaceAll('_', '');
    const ac = /^\d/.test(detail) ? detail.startsWith(String(raw.armor_class)) ? detail : `${raw.armor_class} (${detail})`
      : `${fix.ac ?? raw.armor_class}${detail ? ` (${detail})` : ''}`;
    const hp = fix.hp ?? raw.hit_points;
    if (!(hp >= 1 && hp <= 999)) stop(where, `${hp} hit points`);
    const dice = (fix.dice ?? raw.hit_dice).replace(/\s*([+-])\s*/, (_all, sign: string) => ` ${sign === '-' ? '−' : '+'} `);
    const initiative = modern ? raw.initiative_bonus : raw.modifiers.dexterity;
    if (!Number.isInteger(initiative) || initiative < -10 || initiative > 20) stop(where, `initiative ${initiative}`);
    const scores = raw.ability_scores;
    return {
      id: `m-${key}`, kind: 'monster', name: clean(key, raw.name), line: `Monster · Challenge ${rating}`,
      facts: facts.filter(([, value]) => value.length > 0 && value[0] !== ''),
      body: features(raw, key, where),
      monster: { kind, ac, hp, dice, speed, initiative, size, art: picture(raw),
        abilities: [scores.strength, scores.dexterity, fix.con ?? scores.constitution, scores.intelligence,
          scores.wisdom, scores.charisma] },
    };
  }

  function features(raw: RawCreature, key: string, where: string): Block[] {
    const fix = fixes.monsters[key] ?? {};
    const left = new Set([...Object.keys(fix.limits ?? {}), ...Object.keys(fix.rename ?? {}), ...(fix.drop ?? [])]);
    const all = [...raw.traits.map((trait) => ({ ...trait, action_type: 'TRAIT' })), ...raw.actions]
      .filter((one) => !fix.drop?.includes(one.name) || !left.delete(one.name));
    for (const one of all) {
      if (!SECTIONS.some(([type]) => type === one.action_type)) stop(where, `kind of action ${one.action_type}`);
    }
    const out: Block[] = [];
    for (const [type, heading] of SECTIONS) {
      const group = all.filter((one) => one.action_type === type)
        .sort((a, b) => (a.order_in_statblock ?? 0) - (b.order_in_statblock ?? 0));
      if (!group.length) continue;
      if (heading) out.push({ h: heading });
      // The raw data has the options only, without the rule for them.
      if (type === 'LEGENDARY_ACTION') {
        out.push({ p: modern ? [{ b: [`Legendary Action Uses: 3${LAIR_FREE.has(key) ? '' : ' (4 in Lair)'}.`] },
          ' Immediately after another creature\'s turn, it can expend a use to take one of the following actions. '
          + 'It regains all expended uses at the start of each of its turns.']
          : ['It can take 3 legendary actions, choosing from the options below. Only one legendary action option can '
          + 'be used at a time and only at the end of another creature\'s turn. It regains spent legendary actions at '
          + 'the start of its turn.'] });
      }
      for (const one of group) {
        const limit = one.usage_limits;
        const notes = [
          // Some names have it already.
          !limit || /\(Recharge/.test(one.name) ? null : limit.type === 'PER_DAY' ? `${limit.param}/Day`
            : limit.type === 'RECHARGE' || limit.type === 'RECHARGE_ON_ROLL'
              ? limit.param === 6 ? 'Recharge 6' : `Recharge ${limit.param}–6` : stop(where, `limit ${limit.type}`),
          type === 'LEGENDARY_ACTION' ? null : fix.limits?.[one.name],
          one.limited_to_form,
          (one.legendary_action_cost ?? 1) > 1 ? `Costs ${one.legendary_action_cost} Actions` : null,
        ].filter(Boolean);
        const name = (fix.rename?.[one.name] ?? clean(key, one.name.trim())).replace(/(\d)-(\d)/, '$1–$2');
        left.delete(one.name);
        const [first, ...rest] = blocks(where, clean(key, one.desc));
        const title: Inline[] = [{ b: [`${name}${notes.length ? ` (${notes.join('; ')})` : ''}.`] }, ' '];
        if (first && 'p' in first) out.push({ p: [...title, ...first.p] }, ...rest);
        else out.push({ p: title }, ...(first ? [first] : []), ...rest);
      }
    }
    if (left.size) stop(where, `no feature "${[...left].join('", "')}"`);
    return out;
  }

  const byName: [RegExp, string][] = [
    [/goblin|bugbear|kobold/, 'goblin'], [/\borc\b|gnoll|grimlock|lizardfolk|sahuagin/, 'orc'],
    [/skeleton|lich|avatar/, 'skeleton'], [/zombie|ghoul|ghast|mummy|wight|vampire/, 'zombie'],
    [/ghost|specter|wraith|shadow|wisp|stalker|banshee/, 'ghost'], [/\bbats?\b|bat$/, 'bat'],
    [/bear(?!d)/, 'bear'], [/spider|scorpion|centipede|beetle|insect|ettercap|ankheg|wasp|crab|crawling/, 'spider'],
    [/\brats?\b|wererat|weasel|badger|mole/, 'rat'], [/wolf|dog|hound|jackal|hyena|mastiff|worg/, 'wolf'],
    [/guard|knight|gladiator|veteran|infantry|soldier/, 'guard'], [/mage|cultist|cult fanatic/, 'wizard'],
    [/priest|acolyte/, 'cleric'], [/druid|scout/, 'ranger'], [/berserker|tribal/, 'barbarian'],
    [/assassin|spy/, 'rogue'],
  ];
  const byType: Record<string, string> = {
    aberration: 'slime', beast: 'wolf', celestial: 'paladin', construct: 'guard', dragon: 'dragon',
    elemental: 'ghost', fey: 'goblin', fiend: 'orc', giant: 'ogre', humanoid: 'bandit', monstrosity: 'bear',
    ooze: 'slime', plant: 'slime', undead: 'skeleton', 'swarm of tiny beasts': 'rat',
  };
  function picture(raw: RawCreature): string {
    const name = raw.name.toLowerCase();
    const type = raw.type.name.toLowerCase();
    const art = (type === 'dragon' ? undefined : byName.find(([pattern]) => pattern.test(name))?.[1])
      ?? byType[type] ?? stop(raw.key, `no picture for the type ${type}`);
    if (!ARTS.has(art)) stop(raw.key, `no picture ${art}`);
    return art;
  }

  // ----- Items -----

  const weapons = new Map(load<RawWeapon>('weapons').map((one) => [one.key, one]));
  const armors = new Map(load<RawArmor>('armor').map((one) => [one.key, one]));
  const gold = modern ? ['GP', 'SP', 'CP'] : ['gp', 'sp', 'cp'];
  function money(cost: number): string {
    const [amount, coin] = cost >= 1 ? [cost, gold[0]] : cost >= 0.1 ? [cost * 10, gold[1]] : [cost * 100, gold[2]];
    return `${(Math.round(amount * 100) / 100).toLocaleString('en-US')} ${coin}`;
  }
  function pounds(weight: number): string {
    const part = { 0: '', 0.25: '1/4', 0.5: '1/2' }[weight % 1] ?? stop('items', `weight ${weight}`);
    return `${[Math.floor(weight) || '', part].filter(Boolean).join(' ')} lb.`;
  }
  const NOTHING = 'The rules have no more about this item.';
  /** "A battleaxe.", "One cow.", "1lb of pepper.": words of the raw data that say nothing. */
  const FILLER = /^(?:(?:An?|One|1 ?lb|1 pound|1 square yard|Some|Half) ?(?:of )?[\w' -]{1,40}[.]?|Ammunition for weapons.*|(?:A w|W)aterborne vehicle.*)$/i;

  function item(raw: RawItem): RulesEntry {
    const key = keyOf(raw);
    const fix: ItemFix = fixes.items[key] ?? {};
    const where = `item ${key}`;
    const facts: [string, Inline[]][] = [];
    const weapon = raw.weapon && weapons.get(raw.weapon.key);
    const armor = raw.armor && armors.get(raw.armor.key);
    let category = fix.category ?? raw.category.name;
    let text = fix.text ?? clean(key, raw.desc);
    const extra: Block[] = [];
    const isWeapon = category === 'Weapon';
    if (isWeapon && !weapon) stop(where, 'a weapon without its numbers');
    if (weapon && isWeapon) {
      const mastery = weapon.properties.filter(({ property }) => property.type === 'Mastery');
      const rest = weapon.properties.filter(({ property }) => property.type !== 'Mastery');
      facts.push(['Kind', [`${weapon.is_simple ? 'Simple' : 'Martial'} weapon`]]);
      if (weapon.damage_dice && weapon.damage_dice !== '0') {
        const kind = weapon.damage_type?.name ?? stop(where, 'damage without a kind');
        facts.push(['Damage', [`${weapon.damage_dice} ${modern ? kind : kind.toLowerCase()}`]]);
      }
      const list = rest.map(({ property, detail }) => `${property.name}${detail ? ` (${detail})` : ''}`).join(', ');
      if (list) facts.push(['Properties', [modern ? list : capital(list.toLowerCase())]]);
      if (mastery.length) facts.push(['Mastery', [mastery.map(({ property }) => property.name).join(', ')]]);
      for (const { property } of [...rest, ...mastery]) {
        const [first, ...more] = blocks(where, clean(key, property.desc));
        if (first && 'p' in first) extra.push({ p: [{ b: [`${property.name}.`] }, ' ', ...first.p] }, ...more);
      }
    }
    if (armor) {
      const shield = /shield/i.test(raw.name);
      if (!shield) facts.push(['Kind', [`${capital(armor.category)} armor`]]);
      facts.push(['Armor class', [shield ? '+2' : armor.ac_display]]);
      if (armor.strength_score_required) facts.push(['Strength', [String(armor.strength_score_required)]]);
      if (armor.grants_stealth_disadvantage) facts.push(['Stealth', ['Disadvantage']]);
      category = 'Armor';
    } else if (raw.name === 'Shield') facts.push(['Armor class', ['+2']]);
    const rarity = fix.rarity;
    if (rarity) facts.push(['Kind', [category]], ['Rarity', [rarity + (fix.attunement ? ' (requires attunement)' : '')]]);
    const cost = fix.cost ?? Number(raw.cost);
    const weight = fix.weight ?? Number(raw.weight);
    if (cost) facts.push(['Cost', [money(cost)]]);
    if (weight) facts.push(['Weight', [pounds(weight)]]);
    // "Ability: Intelligence. Utilize: … Craft: …" and "Capacity: …" are lines of a table.
    if (/^Ability: /.test(text)) {
      for (const part of text.split(/\.? (?=(?:Utilize|Craft): )/)) {
        const [label = '', ...rest] = part.split(': ');
        facts.push([label, inline(where, rest.join(': ').replace(/\.$/, ''))]);
      }
      text = '';
    }
    const speed = /^.*waterborne vehicle\. Speed(?: is)? ([\d.]+) ?mph\.?$/i.exec(text);
    if (speed) facts.push(['Speed', [`${speed[1]} mph`]]);
    text = text.replace(/\s*Capacity: ([^\n]+?)\.?(?: of gear\.?)?$/, (_all, much: string) => {
      facts.push(['Holds', [much]]);
      return '';
    });
    const stored = /Typically stored in an? ([\w ]+)\./.exec(text);
    if (stored) facts.push(['Kept in', [capital(stored[1] ?? '')]]);
    text = text.split('\n').filter((line) => !FILLER.test(line.trim())).join('\n').trim();
    const name = fix.name ?? clean(key, raw.name);
    const vehicle = /^(Land|Waterborne|Airborne) Vehicle$/.test(category) || category === 'Mount' || category === 'Trade Good';
    const body = [...(vehicle ? [] : blocks(where, text)), ...extra];
    return { id: `i-${fix.name ? slug(fix.name) : key}`, kind: 'item', name, line: `Item · ${rarity ? 'Rarity varies' : category}`,
      facts, body: body.length ? body : [{ p: [NOTHING] }] };
  }

  const bare = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

  function magicItems(): RulesEntry[] {
    const groups = new Map<string, RawItem[]>();
    for (const raw of load<RawItem>('magicitems')) {
      const same = bare(raw.desc);
      groups.set(same, [...groups.get(same) ?? [], raw]);
    }
    const out: RulesEntry[] = [];
    const left = new Set(Object.keys(FOLDS[edition]));
    for (const group of groups.values()) {
      const raw = group[0] ?? stop('magic items', 'an empty group');
      const key = keyOf(raw);
      const fix = fixes.items[key] ?? {};
      const folded = FOLDS[edition][key];
      left.delete(key);
      if (group.length > 1 && !folded) stop(`item ${key}`, `${group.length} items with one text and no name for them`);
      const name = folded ?? fix.name ?? clean(key, raw.name);
      const rarityOf = (one: RawItem): string => fixes.items[keyOf(one)]?.rarity ?? one.rarity?.name ?? stop(one.key, 'no rarity');
      const rarities = [...new Set(group.map(rarityOf))];
      const order = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact'];
      rarities.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      if (rarities.some((one) => !order.includes(one))) stop(`item ${key}`, `rarity ${rarities.join()}`);
      const attuned = group.find((one) => fixes.items[keyOf(one)]?.attunement ?? one.requires_attunement);
      const detail = attuned?.attunement_detail?.replace(/^Requires Attunement /i, '') ?? '';
      const bonus = /, \+1, \+2, or \+3$/.test(name);
      const kinds: string[] = [];
      if (group.length > 1) {
        const bases = [...new Set(group.flatMap((one) => one.weapon?.name ?? one.armor?.name ?? []))];
        const whole = raw.weapon ? weapons.size : raw.armor ? armorCount() : 0;
        if (/Shield|Ammunition,/.test(name) || (bonus && !bases.length)) kinds.push('+1', '+2', '+3');
        else if (rarities.length === 1 && bases.length === whole) kinds.push(raw.weapon ? 'Any weapon' : 'Any armor');
        else if (bonus) kinds.push(raw.weapon ? 'Any weapon' : 'Any armor');
        else if (bases.length > 1) kinds.push(...bases);
        else {
          kinds.push(...group.map((one) => {
            const kind = clean(key, one.name).replace(`${name} (`, '').replace(/^([^(]*)\)$/, '$1');
            return capital(kind) + (rarities.length > 1 ? ` (${rarityOf(one).toLowerCase()})` : '');
          }));
        }
      }
      out.push(magic(`i-${folded ?? fix.name ? slug(name) : key}`, name, fix.category ?? raw.category.name,
        name === 'Armor, +1, +2, or +3' ? ARMOR_BONUS_RARITY
          : bonus ? rarities.map((one, at) => `${at === rarities.length - 1 ? 'or ' : ''}${one} (+${at + 1})`).join(', ')
            : rarities.length > 1 ? 'Varies' : rarities.join(), attuned ? detail : null, kinds, clean(key, raw.desc)));
    }
    if (left.size) stop('magic items', `no group begins with ${[...left].join(', ')}`);
    for (const one of fixes.added) {
      out.push(magic(`i-${one.key}`, one.name, one.category, one.rarity, one.attunement, [], one.text));
    }
    return out;
  }
  const armorCount = (): number => [...armors.values()].filter((one) => !/shield/i.test(one.name)).length;

  function magic(id: string, name: string, category: string, rarity: string, attunement: string | null,
    kinds: string[], text: string): RulesEntry {
    const attuned = attunement === null ? '' : ` (requires attunement${attunement ? ` ${attunement}` : ''})`;
    return { id, kind: 'item', name,
      line: `Item · ${/^(?:Varies|.*\(\+1\).*)$/.test(rarity) ? 'Rarity varies' : rarity}`,
      facts: [['Kind', [category]], ['Rarity', [rarity + attuned]],
        ...(kinds.length ? [['Variants', [kinds.join(', ')]] satisfies [string, Inline[]]] : [])],
      body: blocks(`item ${id.slice(2)}`, text) };
  }

  // ----- All of them -----

  for (const raw of load<RawSpell>('spells')) spellIds.set(slug(raw.name), `s-${keyOf(raw)}`);
  const items = load<RawItem>('items').map(item);
  const entries = [...monsters(), ...spells(), ...conditions(), ...items, ...magicItems()];

  fixes.text.forEach(([key, raw], at) => { if (!usedText.has(at)) stop(key, `the raw data does not have "${raw}"`); });
  for (const [key, cut] of Object.entries(fixes.cut)) if (!usedCut.has(key)) stop(key, `no "${cut}" to cut at`);
  if (modern) {
    for (const [monsterKey, notes] of SPELL_NOTES) {
      for (const spell of Object.keys(notes)) {
        if (!usedNotes.has(`${monsterKey} ${spell}`)) stop(monsterKey, `no ${spell} in its list`);
      }
    }
  }
  for (const key of Object.keys(fixes.items)) {
    if (![...load<RawItem>('items'), ...load<RawItem>('magicitems')].some((raw) => keyOf(raw) === key)) {
      stop(key, 'a correction for an item that is not there');
    }
  }
  const ids = new Set<string>();
  for (const { id } of entries) { if (ids.has(id)) stop(id, 'twice'); ids.add(id); }
  // Every link was made from a table of ids; this is the proof.
  JSON.stringify(entries, (name, value: unknown) => {
    if (name === 'to' && !ids.has(String(value))) stop(String(value), 'a link to nothing');
    return value;
  });
  const kindOrder = ['monster', 'spell', 'condition', 'item'];
  for (const entry of entries) entry.body = entry.body.map(tidy);
  return entries.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || (a.id < b.id ? -1 : 1));
}

process.on('uncaughtException', (error) => {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = 1;
});
mkdirSync(join(root, 'assets/rules'), { recursive: true });
for (const edition of ['2014', '2024'] as const) {
  const entries = convert(edition);
  writeFileSync(join(root, `assets/rules/${edition}.json`),
    `{"version":1,"edition":"${edition}","entries":[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]}\n`);
  const count = (kind: string): number => entries.filter((entry) => entry.kind === kind).length;
  console.log(edition, `${count('monster')} monsters, ${count('spell')} spells, ${count('condition')} conditions, `
    + `${count('item')} items`);
}
