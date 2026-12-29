import { ABILITIES, CHARACTER_LIMITS } from './character.ts';
import type { Abilities, CharacterDetails } from './character.ts';
import { CONDITIONS, INFO_LIMITS, LIMITS, RULES_ID, SCALES, SOUND_LIMITS, TOKEN_SIZES } from './protocol.ts';
import type {
  ClientMessage, CommandName, CommandOf, CornerIndex, FightGroup, FightLine, Grid, HandoutState, HpAction,
  ItemStatus, MaxHpChange, MoveInput, NewPlayer, PlayProblem, PlayState, Point, QuarterTurn, RulesRef, SceneFields,
  SceneSound, ScreenCorner, SoundGroup, SoundStatus, Square,
  TableStatus, TestSample, Turn,
} from './protocol.ts';
import { STARTER_MAPS, STARTER_TOKENS } from './starters.ts';

const MAX_LINK_LENGTH = 500;
/** One piece of music and the ambience loops. */
const MAX_STATUS_ITEMS = 1 + SOUND_LIMITS.ambience;
const MIN_OWN_VOLUME = 10;
const PACK_ID = /^[a-z0-9-]{1,40}$/;
const SOUND_GROUPS: readonly SoundGroup[] = ['music', 'ambience', 'effect'];
const CORNERS: readonly ScreenCorner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const PLAY_STATES: readonly PlayState[] = ['starting', 'playing', 'paused', 'waiting', 'blocked', 'failed'];
const PLAY_PROBLEMS: readonly PlayProblem[] = ['cannot-play', 'missing', 'no-embed', 'gone',
  'no-internet', 'no-player', 'not-started', 'stuck', 'player-error'];
const HP_ACTIONS: readonly HpAction[] = ['damage', 'heal', 'temp', 'max'];
const QUARTER_TURNS: readonly QuarterTurn[] = [0, 90, 180, 270];
const MOVE_INPUTS: readonly MoveInput[] = ['drag', 'tap', 'keys', 'pad'];
const HANDOUT_STATES: readonly HandoutState[] = ['loading', 'shown', 'failed'];
const MAX_NUDGE = 20;
const LAST_SECOND = 119;
const MIN_SCREEN = 200;
const MAX_SCREEN = 16384;
const MIN_DPR = 0.25;
const MAX_DPR = 8;
const MAX_CORNER = 16384;
/** Highest frames or video stalls in one sample. */
const MAX_SAMPLE_COUNT = 1000;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A backup's id may be its file name, so dots are allowed, but not first. */
const BACKUP_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;
/** Control characters, and halves of a surrogate pair on their own. */
const UNPRINTABLE = /[\p{Cc}\p{Cs}]/u;
/** Every way to end a line. */
const LINE_END = /\r\n|[\r\u0085\u2028\u2029]/g;
/** What UNPRINTABLE has, but for line ends and tabs. */
const UNPRINTABLE_IN_TEXT = /(?![\n\t])[\p{Cc}\p{Cs}]/gu;
/** Zero-width characters and bidirectional controls, except where they build an emoji. */
const INVISIBLE = new RegExp(
  '(?!' + [
    '(?<=\\p{Extended_Pictographic})[\\uFE0E\\uFE0F]',
    '(?<=[#*0-9])\\uFE0F(?=\\u20E3)', // keycaps
    '(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}]\\uFE0F?)\\u200D(?=\\p{Extended_Pictographic})',
  ].join('|') + ')\\p{Default_Ignorable_Code_Point}', 'gu');
/** Not a space, a lone accent, a format character or the empty braille cell. */
const VISIBLE = /[^\s\p{Cf}\p{M}\u2800]/u;
/** Base64 of the largest square set. */
const MAX_SET_LENGTH = 4 * Math.ceil(Math.ceil((LIMITS.squares * LIMITS.squares) / 8) / 3);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type Fields = Record<string, unknown>;

function isFields(v: unknown): v is Fields {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isNumIn(v: unknown, min: number, max: number): v is number {
  return isNum(v) && v >= min && v <= max;
}
function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}
function isCount(v: unknown): v is number {
  return isIntIn(v, 0, Number.MAX_SAFE_INTEGER);
}
function isCorner(v: unknown): v is CornerIndex {
  return v === 0 || v === 1 || v === 2 || v === 3;
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && ID.test(v);
}
function isBool(v: unknown): v is boolean {
  return typeof v === 'boolean';
}
function oneOf<T>(list: readonly T[], v: unknown): v is T {
  return (list as readonly unknown[]).includes(v);
}
function isSquareSetText(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_SET_LENGTH && v.length % 4 === 0 && BASE64.test(v);
}

/**
 * True for a name as cleanName gives it, and also for one saved before it removed invisible
 * characters.
 */
export function isSavedName(name: string, max: number, min: 0 | 1 = 1): boolean {
  const length = [...name].length;
  return name === name.trim() && length >= min && length <= max && !UNPRINTABLE.test(name);
}

/**
 * The name without invisible characters and outer spaces, or null if it is not text, has control
 * characters, shows nothing, or its length in code points is outside `min` to `max`.
 */
export function cleanName(v: unknown, max: number, min: 0 | 1 = 1): string | null {
  if (typeof v !== 'string') return null;
  const name = v.replace(INVISIBLE, '').trim();
  if (name !== '' && !VISIBLE.test(name)) return null;
  return isSavedName(name, max, min) ? name : null;
}

/**
 * A text of several lines: line ends become \n, tabs stay, other control characters and lone
 * surrogates go, and the end is trimmed. Null if it is not text or then has more than `max` code points.
 */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const text = v.replace(LINE_END, '\n').replace(UNPRINTABLE_IN_TEXT, '').trimEnd();
  return [...text].length <= max ? text : null;
}

function parseSquare(v: unknown): Square | null {
  if (!isFields(v)) return null;
  const { col, row } = v;
  if (typeof col !== 'number' || typeof row !== 'number') return null;
  return Number.isSafeInteger(col) && Number.isSafeInteger(row) ? { col, row } : null;
}

function parsePoint(v: unknown): Point | null {
  return isFields(v) && isNum(v.x) && isNum(v.y) ? { x: v.x, y: v.y } : null;
}

/** Only that the numbers are finite. Whether the grid suits the picture is isGoodGrid's job. */
function parseGrid(v: unknown): Grid | null {
  if (!isFields(v)) return null;
  const { x0, y0, cellW, cellH, cols, rows } = v;
  if (!isNum(x0) || !isNum(y0) || !isNum(cellW) || !isNum(cellH) || !isNum(cols) || !isNum(rows)) {
    return null;
  }
  return { x0, y0, cellW, cellH, cols, rows };
}

function parseShownHandout(v: unknown): TableStatus['handout'] {
  if (!isFields(v)) return null;
  const { id, state } = v;
  return isId(id) && oneOf(HANDOUT_STATES, state) ? { id, state } : null;
}

function parseStatus(v: unknown): TableStatus | null {
  if (!isFields(v) || !isFields(v.screen)) return null;
  const { w, h, dpr } = v.screen;
  const { audioReady, map } = v;
  const handout = v.handout === null ? null : parseShownHandout(v.handout);
  if (!isIntIn(w, MIN_SCREEN, MAX_SCREEN) || !isIntIn(h, MIN_SCREEN, MAX_SCREEN)) return null;
  if (!isNumIn(dpr, MIN_DPR, MAX_DPR)) return null;
  if (typeof audioReady !== 'boolean') return null;
  if (map !== 'loading' && map !== 'ready' && map !== 'failed') return null;
  if (v.handout !== null && !handout) return null;
  return { screen: { w, h, dpr }, audioReady, map, handout };
}

function parseSample(v: unknown): TestSample | null {
  if (!isFields(v)) return null;
  const { second, frames, videoStalls, soundOk } = v;
  if (!isIntIn(second, 0, LAST_SECOND)) return null;
  if (!isIntIn(frames, 0, MAX_SAMPLE_COUNT) || !isIntIn(videoStalls, 0, MAX_SAMPLE_COUNT)) return null;
  if (typeof soundOk !== 'boolean') return null;
  return { second, frames, videoStalls, soundOk };
}

/** Trimmed, without repeats ignoring case. Null if one is not usable or there are too many. */
export function cleanTags(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const tags = new Map<string, string>();
  for (const item of v) {
    const tag = cleanName(item, SOUND_LIMITS.tag);
    if (tag === null) return null;
    const key = tag.toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
    if (tags.size > SOUND_LIMITS.tags) return null;
  }
  return [...tags.values()];
}

function parseItemStatus(v: unknown): ItemStatus | null {
  if (!isFields(v)) return null;
  const { playId, state, why } = v;
  if (!isId(playId) || !oneOf(PLAY_STATES, state)) return null;
  if (why !== null && !oneOf(PLAY_PROBLEMS, why)) return null;
  return { playId, state, why };
}

function parseVideoStatus(v: unknown): SoundStatus['video'] {
  const item = parseItemStatus(v);
  if (!item || !isFields(v)) return null;
  const { atMs, ended } = v;
  return isNumIn(atMs, 0, Number.MAX_SAFE_INTEGER) && isBool(ended) ? { ...item, atMs, ended } : null;
}

function parseSoundStatus(v: unknown): SoundStatus | null {
  if (!isFields(v)) return null;
  const { ready, hasRoom, items } = v;
  if (!isBool(ready) || !isBool(hasRoom) || !Array.isArray(items) || items.length > MAX_STATUS_ITEMS) return null;
  const parsed: ItemStatus[] = [];
  for (const item of items) {
    const status = parseItemStatus(item);
    if (!status) return null;
    parsed.push(status);
  }
  const video = v.video === null ? null : parseVideoStatus(v.video);
  if (v.video !== null && !video) return null;
  return { ready, hasRoom, items: parsed, video };
}

const isScore = (v: unknown): v is number => isIntIn(v, INFO_LIMITS.minScore, INFO_LIMITS.maxScore);

/**
 * At most as many tokens as a fight has entries, none of them twice. Whether they and the lines fit
 * together is for the server to answer, with 'limit', and that there are none with 'not-allowed'.
 */
function parseGroups(v: unknown): FightGroup[] | null {
  if (!Array.isArray(v)) return null;
  const known = new Set<string>();
  const groups: FightGroup[] = [];
  for (const item of v) {
    if (!isFields(item)) return null;
    const { tokenIds, score, modifier } = item;
    if (!Array.isArray(tokenIds) || tokenIds.length === 0) return null;
    if (score !== null && !isScore(score)) return null;
    if (modifier !== null && !isModifier(modifier)) return null;
    const ids: string[] = [];
    for (const id of tokenIds) {
      if (!isId(id) || known.has(id) || known.size === INFO_LIMITS.entries) return null;
      known.add(id);
      ids.push(id);
    }
    groups.push({ tokenIds: ids, score, modifier });
  }
  return groups;
}

function parseLines(v: unknown): FightLine[] | null {
  if (!Array.isArray(v) || v.length > INFO_LIMITS.entries) return null;
  const lines: FightLine[] = [];
  for (const item of v) {
    if (!isFields(item)) return null;
    const text = cleanName(item.text, INFO_LIMITS.line);
    if (text === null || !isScore(item.score)) return null;
    lines.push({ text, score: item.score });
  }
  return lines;
}

/** Only a fight that has started has a turn, so the round is at least 1. */
function parseTurn(v: unknown): Turn | null {
  if (!isFields(v)) return null;
  const { round, entryId } = v;
  return isIntIn(round, 1, Number.MAX_SAFE_INTEGER) && isId(entryId) ? { round, entryId } : null;
}

function parseTargets(v: unknown, mayHalve: boolean): { id: string; half: boolean }[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > INFO_LIMITS.targets) return null;
  const targets = new Map<string, { id: string; half: boolean }>();
  for (const item of v) {
    if (!isFields(item)) return null;
    const { id, half } = item;
    if (!isId(id) || targets.has(id) || !isBool(half) || (half && !mayHalve)) return null;
    targets.set(id, { id, half });
  }
  return [...targets.values()];
}

const isModifier = (v: unknown): v is number => isIntIn(v, INFO_LIMITS.minModifier, INFO_LIMITS.maxModifier);
const isStarterArt = (v: unknown): v is string => typeof v === 'string' && STARTER_TOKENS.some((t) => t.id === v);
const isMix = (v: unknown): v is number => isIntIn(v, 0, 100) && v % 10 === 0;

function parseRulesRef(v: unknown): RulesRef | null {
  if (!isFields(v)) return null;
  const { edition, id } = v;
  if (edition !== '2014' && edition !== '2024') return null;
  return typeof id === 'string' && RULES_ID.test(id) ? { edition, id } : null;
}

/** Null if one of the six is missing, or is neither null nor a score. */
function parseAbilities(v: unknown): Abilities | null {
  if (!isFields(v)) return null;
  const abilities: Abilities = { str: null, dex: null, con: null, int: null, wis: null, cha: null };
  for (const name of ABILITIES) {
    const score = v[name];
    if (score === null) continue;
    if (!isIntIn(score, CHARACTER_LIMITS.minScore, CHARACTER_LIMITS.maxScore)) return null;
    abilities[name] = score;
  }
  return abilities;
}

/** Every field must be there. Null in one of them means that it is not known. */
function parseDetails(v: unknown): CharacterDetails | null {
  if (!isFields(v)) return null;
  const { ac, passive } = v;
  const fullName = v.fullName === null ? null : cleanName(v.fullName, LIMITS.fullName);
  const classLevel = v.classLevel === null ? null : cleanName(v.classLevel, LIMITS.classLevel);
  const speed = v.speed === null ? null : cleanName(v.speed, LIMITS.speed);
  if ((v.fullName !== null && fullName === null) || (v.classLevel !== null && classLevel === null)) return null;
  if (v.speed !== null && speed === null) return null;
  if (ac !== null && !isIntIn(ac, CHARACTER_LIMITS.minAc, CHARACTER_LIMITS.maxAc)) return null;
  if (passive !== null && !isIntIn(passive, CHARACTER_LIMITS.minPassive, CHARACTER_LIMITS.maxPassive)) return null;
  const abilities = parseAbilities(v.abilities);
  return abilities && { fullName, classLevel, ac, speed, passive, abilities };
}

function parseNewPlayer(v: unknown): NewPlayer | null {
  if (!isFields(v)) return null;
  const { modifier, portraitId } = v;
  const details = v.details === null ? null : parseDetails(v.details);
  if ((v.details !== null && !details) || !isModifier(modifier)) return null;
  return portraitId === null || isId(portraitId) ? { details, modifier, portraitId } : null;
}

function parseMaxHp(v: unknown): MaxHpChange | null {
  if (!isFields(v)) return null;
  const { seen, max } = v;
  const isMax = (hp: unknown): hp is number | null => hp === null || isIntIn(hp, 1, INFO_LIMITS.hp);
  return isMax(seen) && isMax(max) ? { seen, max } : null;
}

/** Whether the sounds exist and fit together is for the server to answer. */
function parseSceneSound(v: unknown): SceneSound | null {
  if (!isFields(v)) return null;
  const { musicId, ambienceIds, musicVolume, ambienceVolume } = v;
  if (musicId !== null && !isId(musicId)) return null;
  if (!Array.isArray(ambienceIds) || ambienceIds.length > LIMITS.sceneAmbience) return null;
  if (!ambienceIds.every(isId) || new Set(ambienceIds).size !== ambienceIds.length) return null;
  if (!isMix(musicVolume) || !isMix(ambienceVolume)) return null;
  return { musicId, ambienceIds: [...ambienceIds], musicVolume, ambienceVolume };
}

function parseScene(c: Fields): SceneFields | null {
  const { mapId, handoutId } = c;
  const text = cleanName(c.text, LIMITS.sceneName);
  const sound = c.sound === null ? null : parseSceneSound(c.sound);
  if (text === null || !isId(mapId) || (c.sound !== null && !sound)) return null;
  return handoutId === null || isId(handoutId) ? { text, mapId, handoutId, sound } : null;
}

/** One parser per command. Each builds a new object from named fields only. */
const parsers: { [K in CommandName]: (c: Fields) => CommandOf<K> | null } = {
  'token.move': ({ mapId, tokenId, to, input }) => {
    // Map bounds are applyMove's job, so it can answer 'off-map'. Who must send mapId is too.
    const square = parseSquare(to);
    if (!isId(tokenId) || !square || !oneOf(MOVE_INPUTS, input)) return null;
    if (mapId === undefined) return { name: 'token.move', tokenId, to: square, input };
    return isId(mapId) ? { name: 'token.move', mapId, tokenId, to: square, input } : null;
  },
  'fit.open': () => ({ name: 'fit.open' }),
  'fit.size': ({ widthIn, heightIn }) =>
    isNum(widthIn) && isNum(heightIn) ? { name: 'fit.size', widthIn, heightIn } : null,
  'fit.step': ({ step }) =>
    step === 1 || step === 2 || step === 3 ? { name: 'fit.step', step } : null,
  'fit.select': ({ corner }) => (isCorner(corner) ? { name: 'fit.select', corner } : null),
  'fit.nudge': ({ corner, dx, dy }) =>
    isCorner(corner) && isIntIn(dx, -MAX_NUDGE, MAX_NUDGE) && isIntIn(dy, -MAX_NUDGE, MAX_NUDGE)
      ? { name: 'fit.nudge', corner, dx, dy }
      : null,
  'fit.corner': ({ corner, to }) =>
    isCorner(corner) && isFields(to) &&
    isNumIn(to.x, -MAX_CORNER, MAX_CORNER) && isNumIn(to.y, -MAX_CORNER, MAX_CORNER)
      ? { name: 'fit.corner', corner, to: { x: to.x, y: to.y } }
      : null,
  'fit.reset': () => ({ name: 'fit.reset' }),
  'fit.rescale': ({ acrossIn, downIn }) =>
    isNum(acrossIn) && isNum(downIn) ? { name: 'fit.rescale', acrossIn, downIn } : null,
  'fit.save': () => ({ name: 'fit.save' }),
  'fit.cancel': () => ({ name: 'fit.cancel' }),
  'test.start': ({ url }) =>
    url === null || (typeof url === 'string' && url.length <= MAX_LINK_LENGTH)
      ? { name: 'test.start', url }
      : null,
  'test.stop': () => ({ name: 'test.stop' }),
  'test.answer': ({ smooth }) =>
    typeof smooth === 'boolean' ? { name: 'test.answer', smooth } : null,
  'table.status': (c) => {
    const status = parseStatus(c.status);
    return status && { name: 'table.status', status };
  },
  'test.running': () => ({ name: 'test.running' }),
  'test.sample': (c) => {
    const sample = parseSample(c.sample);
    return sample && { name: 'test.sample', sample };
  },
  'test.failed': ({ reason }) =>
    reason === 'video-not-loaded' || reason === 'no-sound' ? { name: 'test.failed', reason } : null,
  'map.open': ({ mapId }) => (isId(mapId) ? { name: 'map.open', mapId } : null),
  'map.starter': ({ starterId }) =>
    typeof starterId === 'string' && STARTER_MAPS.some((m) => m.id === starterId)
      ? { name: 'map.starter', starterId }
      : null,
  'map.rename': ({ mapId, text }) => {
    const name = cleanName(text, LIMITS.mapName);
    return isId(mapId) && name !== null ? { name: 'map.rename', mapId, text: name } : null;
  },
  'map.grid': (c) => {
    const { mapId, drawLines } = c;
    const grid = parseGrid(c.grid);
    return isId(mapId) && grid && isBool(drawLines)
      ? { name: 'map.grid', mapId, grid, drawLines }
      : null;
  },
  'map.delete': ({ mapId }) => (isId(mapId) ? { name: 'map.delete', mapId } : null),
  'token.add': (c) => {
    const { mapId, kind, art, size, count, hp } = c;
    if (kind !== 'player' && kind !== 'monster') return null;
    const text = cleanName(c.text, kind === 'player' ? LIMITS.name : LIMITS.privateName);
    const label = cleanName(c.label, LIMITS.name, 0);
    const near = parseSquare(c.near);
    if (!isId(mapId) || text === null || label === null || !near) return null;
    if (!isStarterArt(art)) return null;
    if (!oneOf(TOKEN_SIZES, size) || !isIntIn(count, 1, LIMITS.addAtOnce)) return null;
    if (hp !== null && !isIntIn(hp, 1, INFO_LIMITS.hp)) return null;
    const rules = c.rules === null ? null : parseRulesRef(c.rules);
    if (c.rules !== null && (!rules || kind !== 'monster')) return null;
    const player = c.player === null ? null : parseNewPlayer(c.player);
    if (c.player !== null && (!player || kind !== 'player')) return null;
    return { name: 'token.add', mapId, kind, art, text, label, size, count, near, hp, rules, player };
  },
  'token.rules': (c) => {
    const { tokenId } = c;
    const rules = parseRulesRef(c.rules);
    return isId(tokenId) && rules ? { name: 'token.rules', tokenId, rules } : null;
  },
  'token.portrait': ({ tokenId, portraitId, art }) =>
    isId(tokenId) && (portraitId === null || isId(portraitId)) && isStarterArt(art)
      ? { name: 'token.portrait', tokenId, portraitId, art }
      : null,
  'character.save': (c) => {
    const { tokenId, modifier } = c;
    const details = parseDetails(c.details);
    const hp = c.hp === null ? null : parseMaxHp(c.hp);
    if (!isId(tokenId) || !details || !isModifier(modifier) || (c.hp !== null && !hp)) return null;
    return { name: 'character.save', tokenId, details, modifier, hp };
  },
  'scene.add': (c) => {
    const fields = parseScene(c);
    return fields && { name: 'scene.add', ...fields };
  },
  'scene.edit': (c) => {
    const { sceneId } = c;
    const fields = parseScene(c);
    return isId(sceneId) && fields ? { name: 'scene.edit', sceneId, ...fields } : null;
  },
  'scene.move': ({ sceneId, beforeId }) =>
    isId(sceneId) && (beforeId === null || isId(beforeId)) ? { name: 'scene.move', sceneId, beforeId } : null,
  'scene.delete': ({ sceneId }) => (isId(sceneId) ? { name: 'scene.delete', sceneId } : null),
  'scene.start': ({ sceneId, leaveFight }) =>
    isId(sceneId) && (leaveFight === null || isId(leaveFight)) ? { name: 'scene.start', sceneId, leaveFight } : null,
  'scene.undo': ({ startId }) => (isId(startId) ? { name: 'scene.undo', startId } : null),
  'campaign.import': ({ importId }) => (isId(importId) ? { name: 'campaign.import', importId } : null),
  'campaign.import-forget': ({ importId }) =>
    isId(importId) ? { name: 'campaign.import-forget', importId } : null,
  'token.edit': (c) => {
    // The kind is not sent, so the server holds a player's name to the shorter limit.
    const { tokenId, size } = c;
    const text = cleanName(c.text, LIMITS.privateName);
    const label = cleanName(c.label, LIMITS.name, 0);
    return isId(tokenId) && text !== null && label !== null && oneOf(TOKEN_SIZES, size)
      ? { name: 'token.edit', tokenId, text, label, size }
      : null;
  },
  'token.shown': ({ tokenId, shown }) =>
    isId(tokenId) && isBool(shown) ? { name: 'token.shown', tokenId, shown } : null,
  'token.condition': ({ tokenId, condition, on }) =>
    isId(tokenId) && oneOf(CONDITIONS, condition) && isBool(on)
      ? { name: 'token.condition', tokenId, condition, on }
      : null,
  'token.place': (c) => {
    const { mapId } = c;
    const near = parseSquare(c.near);
    return isId(mapId) && near ? { name: 'token.place', mapId, near } : null;
  },
  'token.takeOff': ({ mapId, tokenId }) =>
    isId(mapId) && isId(tokenId) ? { name: 'token.takeOff', mapId, tokenId } : null,
  'token.delete': ({ tokenId }) => (isId(tokenId) ? { name: 'token.delete', tokenId } : null),
  'areas.set': ({ gridId, action, squares }) =>
    isId(gridId) && (action === 'reveal' || action === 'hide') && isSquareSetText(squares)
      ? { name: 'areas.set', gridId, action, squares }
      : null,
  'areas.undo': ({ gridId, changeId }) =>
    isId(gridId) && isId(changeId) ? { name: 'areas.undo', gridId, changeId } : null,
  'table.show': ({ mapId }) => (isId(mapId) ? { name: 'table.show', mapId } : null),
  'table.move': (c) => {
    const { mapId, follow } = c;
    const centre = parsePoint(c.centre);
    return isId(mapId) && centre && isBool(follow)
      ? { name: 'table.move', mapId, centre, follow }
      : null;
  },
  'table.scale': ({ mapId, scale }) =>
    isId(mapId) && oneOf(SCALES, scale) ? { name: 'table.scale', mapId, scale } : null,
  'table.follow': (c) => {
    const { on } = c;
    const centre = c.centre === null ? null : parsePoint(c.centre);
    if (!isBool(on) || (c.centre !== null && !centre)) return null;
    return { name: 'table.follow', on, centre };
  },
  'table.lock': ({ locked }) => (isBool(locked) ? { name: 'table.lock', locked } : null),
  'table.text': ({ bothSides }) => (isBool(bothSides) ? { name: 'table.text', bothSides } : null),
  'measure.show': (c) => {
    const { mapId } = c;
    const from = parseSquare(c.from);
    const to = parseSquare(c.to);
    return isId(mapId) && from && to ? { name: 'measure.show', mapId, from, to } : null;
  },
  'measure.clear': () => ({ name: 'measure.clear' }),
  'campaign.edition': ({ edition }) =>
    edition === '2024' || edition === '2014' ? { name: 'campaign.edition', edition } : null,
  'campaign.moves': ({ allowed }) =>
    isBool(allowed) ? { name: 'campaign.moves', allowed } : null,
  'campaign.bloodied': ({ shown }) =>
    isBool(shown) ? { name: 'campaign.bloodied', shown } : null,
  'fight.make': (c) => {
    const { mapId } = c;
    const groups = parseGroups(c.groups);
    const lines = parseLines(c.lines);
    return isId(mapId) && groups && lines ? { name: 'fight.make', mapId, groups, lines } : null;
  },
  'fight.add': (c) => {
    const { fightId } = c;
    const groups = parseGroups(c.groups);
    const lines = parseLines(c.lines);
    return isId(fightId) && groups && lines ? { name: 'fight.add', fightId, groups, lines } : null;
  },
  'fight.start': ({ fightId }) => (isId(fightId) ? { name: 'fight.start', fightId } : null),
  'fight.next': (c) => {
    const seen = parseTurn(c.seen);
    return seen && { name: 'fight.next', seen };
  },
  'fight.previous': (c) => {
    const seen = parseTurn(c.seen);
    return seen && { name: 'fight.previous', seen };
  },
  'fight.score': ({ entryId, score }) =>
    isId(entryId) && isScore(score) ? { name: 'fight.score', entryId, score } : null,
  'fight.move': ({ entryId, beforeId }) =>
    isId(entryId) && (beforeId === null || isId(beforeId)) ? { name: 'fight.move', entryId, beforeId } : null,
  'fight.out': ({ entryId, out }) =>
    isId(entryId) && isBool(out) ? { name: 'fight.out', entryId, out } : null,
  'fight.end': ({ fightId }) => (isId(fightId) ? { name: 'fight.end', fightId } : null),
  'hp.change': (c) => {
    const { what, amount } = c;
    if (!oneOf(HP_ACTIONS, what) || !isIntIn(amount, what === 'temp' ? 0 : 1, INFO_LIMITS.hp)) return null;
    const targets = parseTargets(c.targets, what === 'damage');
    return targets && { name: 'hp.change', what, amount, targets };
  },
  'hp.undo': ({ changeId }) => (isId(changeId) ? { name: 'hp.undo', changeId } : null),
  'handout.text': (c) => {
    // An empty body is for the server to answer, with 'bad-text'.
    const text = cleanName(c.text, INFO_LIMITS.handoutName);
    const body = cleanText(c.body, INFO_LIMITS.handoutText);
    return text !== null && body !== null ? { name: 'handout.text', text, body } : null;
  },
  'handout.edit': (c) => {
    const { handoutId, base } = c;
    const text = cleanName(c.text, INFO_LIMITS.handoutName);
    if (!isId(handoutId) || text === null) return null;
    if (c.body === null && base === null) return { name: 'handout.edit', handoutId, text, body: null, base };
    const body = cleanText(c.body, INFO_LIMITS.handoutText);
    return body !== null && isId(base) ? { name: 'handout.edit', handoutId, text, body, base } : null;
  },
  'handout.turn': ({ handoutId, turn }) =>
    isId(handoutId) && oneOf(QUARTER_TURNS, turn) ? { name: 'handout.turn', handoutId, turn } : null,
  'handout.show': ({ handoutId }) => (isId(handoutId) ? { name: 'handout.show', handoutId } : null),
  'handout.hide': ({ handoutId }) => (isId(handoutId) ? { name: 'handout.hide', handoutId } : null),
  'handout.delete': ({ handoutId }) => (isId(handoutId) ? { name: 'handout.delete', handoutId } : null),
  'handout.code': () => ({ name: 'handout.code' }),
  'player.ask': ({ characterId }) => (isId(characterId) ? { name: 'player.ask', characterId } : null),
  'player.cancel': () => ({ name: 'player.cancel' }),
  'player.release': () => ({ name: 'player.release' }),
  'player.move': (c) => {
    const { key, input } = c;
    const from = parseSquare(c.from);
    const to = parseSquare(c.to);
    return isId(key) && from && to && oneOf(MOVE_INPUTS, input) ? { name: 'player.move', key, from, to, input } : null;
  },
  'phone.approve': ({ requestId, replaces }) =>
    isId(requestId) && (replaces === null || isId(replaces)) ? { name: 'phone.approve', requestId, replaces } : null,
  'phone.refuse': ({ requestId }) => (isId(requestId) ? { name: 'phone.refuse', requestId } : null),
  'phone.remove': ({ phoneId }) => (isId(phoneId) ? { name: 'phone.remove', phoneId } : null),
  // How many addresses there are is for the server to answer, with 'stale'.
  'phone.address': ({ index }) => (isCount(index) ? { name: 'phone.address', index } : null),
  'phone.newCode': () => ({ name: 'phone.newCode' }),
  'table.allow': ({ tableId }) => (isId(tableId) ? { name: 'table.allow', tableId } : null),
  'backup.make': () => ({ name: 'backup.make' }),
  'backup.restore': ({ backupId }) =>
    typeof backupId === 'string' && BACKUP_ID.test(backupId)
      ? { name: 'backup.restore', backupId }
      : null,
  'sound.play': ({ soundId, at }) =>
    isId(soundId) && isNum(at) ? { name: 'sound.play', soundId, at } : null,
  'sound.stop': ({ playId }) => (isId(playId) ? { name: 'sound.stop', playId } : null),
  'sound.stopEffects': () => ({ name: 'sound.stopEffects' }),
  'sound.stopAll': () => ({ name: 'sound.stopAll' }),
  'sound.back': () => ({ name: 'sound.back' }),
  // Which packs there are is for the server to answer, with 'not-allowed'.
  'sound.pack': ({ packId, on }) =>
    typeof packId === 'string' && PACK_ID.test(packId) && isBool(on) ? { name: 'sound.pack', packId, on } : null,
  'sound.putBack': ({ packId }) =>
    packId === null || (typeof packId === 'string' && PACK_ID.test(packId)) ? { name: 'sound.putBack', packId } : null,
  'sound.volume': ({ group, volume }) =>
    oneOf(SOUND_GROUPS, group) && isIntIn(volume, 0, 100) && volume % 10 === 0
      ? { name: 'sound.volume', group, volume }
      : null,
  'sound.output': ({ to }) => (to === 'table' || to === 'here' ? { name: 'sound.output', to } : null),
  'sound.laptop': () => ({ name: 'sound.laptop' }),
  'sound.again': () => ({ name: 'sound.again' }),
  'sound.corner': ({ corner }) =>
    oneOf(CORNERS, corner) ? { name: 'sound.corner', corner } : null,
  'sound.edit': (c) => {
    const { soundId, group } = c;
    const text = cleanName(c.text, SOUND_LIMITS.name);
    const tags = cleanTags(c.tags);
    return isId(soundId) && text !== null && oneOf(SOUND_GROUPS, group) && tags
      ? { name: 'sound.edit', soundId, text, group, tags }
      : null;
  },
  'sound.own': ({ soundId, volume }) =>
    isId(soundId) && isIntIn(volume, MIN_OWN_VOLUME, 100)
      ? { name: 'sound.own', soundId, volume }
      : null,
  'sound.loop': ({ soundId, loop }) =>
    isId(soundId) && isBool(loop) ? { name: 'sound.loop', soundId, loop } : null,
  'sound.quick': ({ soundId, on }) =>
    isId(soundId) && isBool(on) ? { name: 'sound.quick', soundId, on } : null,
  'sound.onTable': ({ soundId, on }) =>
    isId(soundId) && isBool(on) ? { name: 'sound.onTable', soundId, on } : null,
  'sound.delete': ({ soundId }) => (isId(soundId) ? { name: 'sound.delete', soundId } : null),
  'sound.youtube': (c) => {
    // Whether it is a YouTube link is for the server to answer, with 'bad-link'.
    const { url, group, onTable } = c;
    const text = cleanName(c.text, SOUND_LIMITS.name);
    const tags = cleanTags(c.tags);
    if (typeof url !== 'string' || url.length > MAX_LINK_LENGTH) return null;
    if (text === null || (group !== 'music' && group !== 'ambience') || !tags || !isBool(onTable)) return null;
    return { name: 'sound.youtube', url, text, group, tags, onTable };
  },
  'sound.status': (c) => {
    const status = parseSoundStatus(c.status);
    return status && { name: 'sound.status', status };
  },
};

function isCommandName(v: unknown): v is CommandName {
  // hasOwn, so that names such as 'toString' are not found on the prototype.
  return typeof v === 'string' && Object.hasOwn(parsers, v);
}

/** True for a usable `client` value from the WebSocket address. */
export function isClientId(v: string | null): v is string {
  return v !== null && CLIENT_ID.test(v);
}

/** Returns null for anything that is not a well-formed client message. Unknown keys are dropped. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null; // not JSON: the caller closes the connection
  }
  if (!isFields(data) || data.t !== 'cmd' || !isCount(data.id) || !isFields(data.cmd)) return null;
  const { name } = data.cmd;
  if (!isCommandName(name)) return null;
  const cmd = parsers[name](data.cmd);
  return cmd && { t: 'cmd', id: data.id, cmd };
}
