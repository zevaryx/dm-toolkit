import type { CharacterDetails } from './character.ts';
import { STARTER_TOKENS } from './starters.ts';

export type Role = 'dm' | 'table' | 'player';
export interface Point { x: number; y: number }
/** Integers from 0; shown to people as +1. */
export interface Square { col: number; row: number }
/** Mark 1 is top left, then clockwise. */
export type Corners = [Point, Point, Point, Point];
export type CornerIndex = 0 | 1 | 2 | 3;

export type Edition = '2024' | '2014';
export type TokenKind = 'player' | 'monster';
export const TOKEN_SIZES = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'] as const;
export type TokenSize = (typeof TOKEN_SIZES)[number];
export const CONDITIONS = ['blinded', 'charmed', 'deafened', 'exhaustion', 'frightened', 'grappled',
  'incapacitated', 'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained',
  'stunned', 'unconscious'] as const;
export type Condition = (typeof CONDITIONS)[number];
/** Table inches per square. */
export const SCALES = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
export type Scale = (typeof SCALES)[number];
export const LIMITS = {
  uploadBytes: 30 * 1024 * 1024, sidePx: 12000, pixels: 100_000_000,
  squares: 200, maps: 100, tokensOnMap: 200, players: 100, addAtOnce: 20, undo: 20,
  name: 12, privateName: 40, mapName: 60,
  scenes: 100, sceneName: 60, sceneAmbience: 6, pdfBytes: 20 * 1024 * 1024, campaignFileBytes: 2 * 1024 ** 3,
  classLevel: 60, speed: 40, fullName: 100,
} as const;
export const INFO_LIMITS = {
  entries: 200, line: 40, minScore: -20, maxScore: 99, minModifier: -10, maxModifier: 20, hp: 999, targets: 200,
  note: 5000, handouts: 200, handoutName: 60, handoutText: 600,
} as const;

/** The id of an entry in the rules. */
export const RULES_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
export interface RulesRef { edition: Edition; id: string }

/** A portrait, as players and as the DM get it. */
const PORTRAIT_PATH = /^(?:portrait\/[A-Za-z0-9_-]{22}|pictures\/[A-Za-z0-9_-]{22}\/picture\.jpg)$/;
/**
 * From a starter id, or the path of a portrait. The only function that makes a picture address from `art`.
 * Anything else gives a starter picture, so that no value can name another address.
 */
export function artUrl(art: string): string {
  if (PORTRAIT_PATH.test(art)) return `/${art}`;
  return `/art/${STARTER_TOKENS.some(({ id }) => id === art) ? art : 'fighter'}.svg`;
}

/** In picture pixels. Square (c, r) starts at (x0 + c*cellW, y0 + r*cellH). */
export interface Grid { x0: number; y0: number; cellW: number; cellH: number; cols: number; rows: number }
export interface Measure { from: Square; to: Square }

export type SoundGroup = 'music' | 'ambience' | 'effect';
export type ScreenCorner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';
/** 0..100, steps of 10. */
export interface Volumes { music: number; ambience: number; effect: number }
export const SOUND_LIMITS = {
  bytes: 50 * 1024 * 1024, sounds: 500, ambience: 6, effects: 12, quick: 9,
  effectMs: 60_500, lateMs: 2000, name: 40, tags: 10, tag: 20,
} as const;

/** All an output device is told. No names, tags or library ids. */
export interface OutItem {
  playId: string; url: string;               // /sound/<address>
  volume: number; loop: boolean; durationMs: number;
  atMs: number;                              // position now. Used only to start a playId not playing yet
}
export interface OutEffect { playId: string; url: string; volume: number; ageMs: number }  // since the tap
export interface OutVideo {
  playId: string; videoId: string; group: 'music' | 'ambience'; volume: number; loop: boolean;
  atMs: number; corner: ScreenCorner;
}
export interface SoundOut {
  volumes: Volumes; music: OutItem | null; ambience: OutItem[]; effects: OutEffect[]; video: OutVideo | null;
  /** Quick effects to load ahead. Always [] for a table. */
  warm: string[];
}

export type PlayState = 'starting' | 'playing' | 'paused' | 'waiting' | 'blocked' | 'failed';
export type PlayProblem = 'cannot-play' | 'missing'                       // files
  | 'no-embed' | 'gone' | 'no-internet' | 'no-player' | 'not-started' | 'stuck' | 'player-error';  // YouTube
export interface ItemStatus { playId: string; state: PlayState; why: PlayProblem | null }
export interface SoundStatus {
  /** The browser allows sound. */
  ready: boolean;
  /** The page is wide enough for the YouTube player. */
  hasRoom: boolean;
  items: ItemStatus[];                       // music and ambience, at most 7
  video: (ItemStatus & { atMs: number; ended: boolean }) | null;
}

export interface PlayingRow extends ItemStatus { soundId: string; name: string }
export type OutputState = 'ready' | 'blocked' | 'away';
export interface OutputInfo { where: 'table' | 'here' | 'other'; state: OutputState }
export interface DmSound {
  /** Changes when GET /api/sounds would answer differently. */
  library: string;
  quick: { place: number; id: string; name: string; missing: boolean }[];
  volumes: Volumes; music: PlayingRow | null; ambience: PlayingRow[];
  video: (PlayingRow & {
    group: 'music' | 'ambience'; onTable: boolean; corner: ScreenCorner;
    /** Where it lies at the table. Null for a video on the laptop. */
    area: Corners | null;
  }) | null;
  /** Ids of sounds that are sounding. */
  effects: string[];
  stopped: boolean; canBringBack: boolean;
  packs: PackState[];
  /** All sounds in the library, also those of packs that are off. */
  librarySize: number;
  outputs: {
    sounds: OutputInfo;
    /** The table that plays, whatever is chosen for the sounds. */
    table: OutputState;
    /** The DM device that plays YouTube, or would do so now. */
    laptop: { where: 'here' | 'other' | 'none'; ready: boolean };
  };
  /** Only on a DM device that is an output. */
  out: SoundOut | null;
}
/** One pack of built-in sounds. Its name is in sound-packs.ts. */
export interface PackState {
  id: string; on: boolean; total: number; inLibrary: number;
  /** It was on before, so switching it on adds nothing more. */
  filled: boolean;
  /** Of all its sounds, also those that are not in the library. */
  filesMissing: number;
  /** Its sounds among the quick effects. They stay when it is off. */
  quickCount: number;
}
/** From GET /api/sounds. */
export interface SoundInfo {
  id: string; name: string; group: SoundGroup; tags: string[]; durationMs: number | null;
  videoId: string | null;
  /** A video that plays at the table. All others play on the laptop. */
  onTable: boolean;
  volume: number; loop: boolean; quick: number | null; missing: boolean;
  /** The pack of a built-in sound. The list has those of packs that are off too. */
  pack: string | null;
}

export interface Hp { now: number; max: number; temp: number }
export type HpAction = 'damage' | 'heal' | 'temp' | 'max';
/** The newest change to one token. `fromTemp`: the part of the damage that temporary points took. */
export interface HpChange { id: string; what: HpAction; amount: number; half: boolean; fromTemp: number }

/** The turn as a DM device sees it, so that two of them cannot skip someone. */
export interface Turn { round: number; entryId: string }
export interface FightEntry {
  id: string; name: string; score: number | null; out: boolean;
  /** Null for a line without a token. */
  token: null | {
    id: string; kind: TokenKind; art: string; conditions: Condition[];
    /** `note` is the note's version. */
    hp: Hp | null; lastHpChange: HpChange | null; note: string | null;
    /** Why players do not see it at the table now. Null: they do. */
    unseen: null | 'not-shown' | 'hidden-area' | 'off-map' | 'other-map';
    rules: RulesRef | null;
    /** As in DmToken. */
    modifier: number;
  };
}
export interface DmFight {
  id: string; mapId: string;
  /** 0: not started. */
  round: number;
  turnId: string | null;
  /** In order, with those that are out. */
  entries: FightEntry[];
  /** The entry whose turn the table shows. */
  shownId: string | null;
}
/** Monsters without a score are rolled once for the group; players then have no number yet. */
export interface FightGroup {
  tokenIds: string[]; score: number | null;
  /** Null: leave it as it is. */
  modifier: number | null;
}
/** An entry without a token. */
export interface FightLine { text: string; score: number }

/** What a note belongs to. */
export interface NotePlace { kind: 'token' | 'map'; id: string }

export type QuarterTurn = 0 | 90 | 180 | 270;
export type HandoutState = 'loading' | 'shown' | 'failed';
/** The id of the code for phones among handouts. */
export const CODE_ID = 'code';
export interface DmHandouts {
  /** Changes when GET /api/handouts would answer differently. */
  list: string;
  /** `waiting`: there is no table. For the code, `id` is CODE_ID and `name` is empty. */
  up: { id: string; name: string; state: HandoutState | 'waiting' } | null;
}
/** From GET /api/handouts. */
export interface HandoutInfo {
  id: string; name: string; turn: QuarterTurn;
  picture: { thumbUrl: string; pictureUrl: string; widthPx: number; heightPx: number; missing: boolean } | null;
  text: { body: string; version: string } | null;
}

export interface MapSummary {
  id: string; name: string; thumbUrl: string; pictureUrl: string; widthPx: number; heightPx: number;
  size: { cols: number; rows: number } | null;   // null: grid not set
  revealedCount: number;
  /** Who is on it: the names of the players, in the order of the Tokens tab, and how many monsters. */
  players: string[]; monsters: number;
  /** Of the monsters, those not hidden from players. */
  monstersShown: number;
  /** The version of its note, or null without one. */
  note: string | null;
}
export interface DmToken {
  id: string; kind: TokenKind; name: string; label: string; art: string; size: TokenSize;
  conditions: Condition[]; col: number; row: number;
  shown: boolean; inHiddenArea: boolean;
  hp: Hp | null; lastHpChange: HpChange | null;
  /** Added to an initiative roll. */
  modifier: number;
  /** The version of its note, or null without one. */
  note: string | null;
  /** Its stat block. Always null for a player. */
  rules: RulesRef | null;
  /** While it is missing, `art` is a starter picture. Always none for a monster. */
  portrait: 'none' | 'ok' | 'missing';
}
export interface DmCharacter extends CharacterDetails { tokenId: string; modifier: number; updatedAt: string }

export interface SceneSound { musicId: string | null; ambienceIds: string[]; musicVolume: number; ambienceVolume: number }
export interface DmScene {
  id: string; name: string;
  /** Null: it was deleted. */
  mapId: string | null;
  handoutId: string | null;
  /** Null: Start leaves the sound as it is. */
  sound: SceneSound | null;
  /** Sounds that were left out of `sound`, because they were deleted or are in another group now. */
  missingSounds: number;
}
export interface DmScenes {
  /** In the DM's order. */
  list: DmScene[];
  /** The one started last, while its map is at the table. `undoMovesTable`: Undo needs a table view that is not locked. */
  started: { id: string; sceneId: string; name: string; at: string; canUndo: boolean; undoMovesTable: boolean } | null;
}
/** From GET /api/campaign-file/info. */
export interface CampaignFileInfo {
  bytes: number; sounds: number; missingPictures: number; mapsLeftOut: number; freeBytes: number;
  /** A campaign from before the limit may have more than a file can hold. */
  players: number;
  /** An export and an upload are refused until this device has given the password again. */
  needsPassword: boolean;
}
/** From POST /api/campaign-file. */
export interface ImportInfo {
  importId: string; madeAt: string; maps: number; tokens: number; handouts: number; scenes: number;
}
export interface OpenMap {
  id: string;
  /** Null until the grid is set; then there are no tokens and no areas. */
  play: null | { gridId: string; grid: Grid; drawLines: boolean; revealed: string };
  tokens: DmToken[];
  playersElsewhere: { id: string; name: string }[];
  lastAreaChange: { id: string; action: 'reveal' | 'hide' } | null;
}
export interface BackupInfo {
  id: string; madeAt: string; reason: 'before-update' | 'before-restore' | 'before-import' | 'made-by-you';
}

/** Projector (device) pixels: round(innerWidth * devicePixelRatio), same for height. */
export interface Screen { w: number; h: number; dpr: number }
export interface Fit {
  screen: { w: number; h: number };
  /** Projector pixels. */
  corners: Corners;
  /** True size of the marked rectangle. */
  widthIn: number; heightIn: number;
  /** ISO 8601. */
  savedAt: string;
}
export interface FitDraft {
  step: 1 | 2 | 3; screen: { w: number; h: number };
  corners: Corners; widthIn: number; heightIn: number;
  selected: CornerIndex;
}

export type TestPhase = 'starting' | 'running' | 'asking';
export type TestReason =
  | 'slow-picture' | 'video-stalls' | 'stutter-reported' // fail
  | 'video-not-loaded' | 'no-sound' | 'table-disconnected' | 'second-table' | 'stopped'; // not finished
export interface TestResult {
  verdict: 'pass' | 'fail' | 'not-finished'; reasons: TestReason[];
  withVideo: boolean;
  averageFps: number | null; lowestFps: number | null;
  videoStalls: number; finishedAt: string;
}
export interface TestSample {
  /** 0..119 since the test entered 'running'. */
  second: number;
  frames: number;
  /** Running total, first 10 s excluded. */
  videoStalls: number;
  soundOk: boolean;
}

export type TableActivity =
  | { kind: 'play' }
  | { kind: 'fit'; draft: FitDraft }
  /** videoId is null when the test runs without YouTube. */
  | { kind: 'test'; phase: TestPhase; videoId: string | null; endsInMs: number };
export type DmActivity =
  | { kind: 'play' }
  | { kind: 'fit'; draft: FitDraft }
  | { kind: 'test'; phase: TestPhase; withVideo: boolean; endsInMs: number; fps: number | null };

export interface TableToken {
  id: string; kind: TokenKind; label: string; art: string; size: TokenSize;
  conditions: Condition[]; col: number; row: number; movable: boolean;
  /** Always false while the DM does not show it to players. */
  bloodied: boolean;
}
/** Whose turn players saw last. `name`: a known player out of sight. */
export type TableTurn = { tokenId: string } | { name: string };
/** `modules` is encodeSet of size x size squares; a set bit is dark. Without the quiet zone. */
export interface QrCode { size: number; modules: string }
/** The picture is at /handout/<id>. `code`: the one that phones scan to join. */
export type TableHandout =
  | { id: string; kind: 'picture'; w: number; h: number; turn: QuarterTurn }
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'code'; code: QrCode };
export interface TableMap {
  /** Random. Changes with the map or its grid. */
  key: string;
  cols: number; rows: number; tilePx: number;
  /** Row by row, TILE_SQUARES each way. Null: nothing revealed there. Address: /tiles/<id> */
  tiles: (string | null)[];
  revealed: string; centre: Point; scale: Scale; gridLines: boolean;
}
export interface TableView {
  role: 'table'; rev: number; map: TableMap; tokens: TableToken[]; measure: Measure | null;
  playersMayMove: boolean; fit: Fit | null; activity: TableActivity; sound: SoundOut;
  /** Words lie there twice, for both long sides. False for a TV that stands or hangs: once, upright. */
  textBothSides: boolean;
  turn: TableTurn | null; handout: TableHandout | null;
}
export const TILE_SQUARES = 8;
export interface TableStatus {
  screen: Screen; audioReady: boolean; map: 'loading' | 'ready' | 'failed';
  handout: { id: string; state: HandoutState } | null;
}

export const PHONE_LIMITS = { pages: 24, approved: 24, waiting: 8, askAgainMs: 30_000, awayMs: 600_000 } as const;
export type DeviceWord = 'iPhone' | 'iPad' | 'Android' | 'Mac or iPad' | 'Computer' | null;

export type PlayerToken = Omit<TableToken, 'movable'>;
/** `mine`: of the phone's own character, also while its token is out of sight. Two of them can share a name. */
export type PlayerTurn = TableTurn & { mine: boolean };
export type PlayerMap = Omit<TableMap, 'centre' | 'scale'>;
/** `id` is random, for this run of the app. */
export interface PickRow { id: string; name: string; art: string; taken: boolean }
/** Why this phone has no character. `gone`: deleted or hidden while it waited. `deleted`: while it played. */
export interface PlayerNews {
  id: number; kind: 'refused' | 'removed' | 'given' | 'gone' | 'moved' | 'deleted'; name: string;
}
export interface GuestView {
  role: 'player'; rev: number; stage: 'guest';
  /** In the order of the Tokens tab. */
  characters: PickRow[];
  asked: { name: string; phone: number } | null;
  /** Stays until the next request. The page hides one that was dismissed. */
  news: PlayerNews | null;
  /** Server time from which it may ask. 0: now. */
  mayAskAt: number;
}
export interface GameView {
  role: 'player'; rev: number; stage: 'playing';
  /** `tokenId` is the public id, in `tokens`. Null: not visible, whatever the reason. */
  me: { name: string; art: string; tokenId: string | null };
  /** Not null: `map` is null, and there are no tokens, no turn and no `me.tokenId`. */
  cover: 'handout' | 'setup' | null;
  map: PlayerMap | null; tokens: PlayerToken[]; turn: PlayerTurn | null; playersMayMove: boolean;
}
export type PlayerView = GuestView | GameView;

export interface WaitingPhone {
  /** Of the request: new with every choice. */
  id: string;
  tokenId: string; name: string; art: string; number: number; device: DeviceWord;
  /** The phone that has this character now. */
  current: { id: string; number: number } | null;
}
export interface PlayingPhone {
  id: string; tokenId: string; name: string; art: string; number: number; device: DeviceWord; connected: boolean;
}
export interface DmPhones {
  /** Oldest first. */
  waiting: WaitingPhone[];
  /** In the order of the Tokens tab. */
  playing: PlayingPhone[];
  /** Names that phones can pick. */
  offered: string[];
  /** Some player token is shown to players but not offered. */
  leftOut: boolean;
  /** `address` counts from 0. Null: no network. */
  code: { qr: QrCode; address: number; addresses: number } | null;
}
/** `number` is also in that connection's `welcome`. */
export interface TableScreen { id: string; number: number; mayMove: boolean }

export interface DmView {
  role: 'dm'; rev: number;
  /** Another one after a restore, an import and a start of the app: what is missing now was not deleted. */
  campaignKey: string;
  maps: MapSummary[]; open: OpenMap;
  campaign: { edition: Edition; playersMayMove: boolean; showBloodied: boolean };
  tableView: {
    mapId: string; centre: Point; scale: Scale; locked: boolean;
    following: 'me' | 'other' | 'none';
    /** Corners of the projector's light in inches from the table centre. Null with no fit and no table. */
    lit: Corners | null;
  };
  measure: Measure | null;                        // the one shown at the table
  backups: BackupInfo[]; storageFailed: boolean;
  joinCode: string; tableUrl: string;
  /** Not counting this connection. */
  otherDmCount: number;
  tableCount: number;
  /** Only when tableCount is 1. */
  table: TableStatus | null;
  fitState: 'none' | 'done' | 'screen-changed';
  /** As in TableView. */
  textBothSides: boolean;
  activity: DmActivity; lastTest: TestResult | null; sound: DmSound;
  fight: DmFight | null; handouts: DmHandouts;
  phones: DmPhones; tables: TableScreen[];
  /** Players with details. */
  characters: DmCharacter[];
  scenes: DmScenes;
  /** Not null: a campaign file takes the place of this campaign, and all changes are refused. */
  /** `cancelled`: it was told to stop, which may come too late. */
  importing: { importId: string; percent: number; cancelled: boolean } | null;
}
export type View = DmView | TableView | PlayerView;

export type MoveInput = 'drag' | 'tap' | 'keys' | 'pad'; // later: 'camera'

/** What `token.add` takes for a player besides the fields of every token. */
export interface NewPlayer {
  details: CharacterDetails | null; modifier: number;
  /** From POST /api/portraits. */
  portraitId: string | null;
}
/** `seen`: the maximum that the DM saw, so that damage made meanwhile counts. */
export interface MaxHpChange { seen: number | null; max: number | null }
/** `text` is the scene's name. */
export interface SceneFields { text: string; mapId: string; handoutId: string | null; sound: SceneSound | null }

export type Command =
  // a DM must send mapId, a table must not
  | { name: 'token.move'; mapId?: string; tokenId: string; to: Square; input: MoveInput }
  | { name: 'fit.open' }
  | { name: 'fit.size'; widthIn: number; heightIn: number } // step 1 to 2
  | { name: 'fit.step'; step: 1 | 2 | 3 }
  | { name: 'fit.select'; corner: CornerIndex }
  | { name: 'fit.nudge'; corner: CornerIndex; dx: number; dy: number } // integers, -20..20
  | { name: 'fit.corner'; corner: CornerIndex; to: Point }
  | { name: 'fit.reset' }
  | { name: 'fit.rescale'; acrossIn: number; downIn: number } // measured length of 10 squares
  | { name: 'fit.save' }
  | { name: 'fit.cancel' }
  | { name: 'test.start'; url: string | null } // null: without YouTube
  | { name: 'test.stop' }
  | { name: 'test.answer'; smooth: boolean }
  | { name: 'table.status'; status: TableStatus }
  | { name: 'test.running' } // sound, and the video if included, are playing
  | { name: 'test.sample'; sample: TestSample }
  | { name: 'test.failed'; reason: 'video-not-loaded' | 'no-sound' }
  | { name: 'map.open'; mapId: string }
  | { name: 'map.starter'; starterId: string }                  // result has the new map's id
  | { name: 'map.rename'; mapId: string; text: string }
  | { name: 'map.grid'; mapId: string; grid: Grid; drawLines: boolean }
  | { name: 'map.delete'; mapId: string }
  | { name: 'token.add'; mapId: string; kind: TokenKind; art: string; text: string; label: string;
      size: TokenSize; count: number; near: Square; hp: number | null;
      rules: RulesRef | null;                                 // monsters only. Their modifier comes from the entry
      player: NewPlayer | null }                              // players only
  | { name: 'token.rules'; tokenId: string; rules: RulesRef } // for the same monsters on the map. Result has the count
  | { name: 'token.portrait'; tokenId: string; portraitId: string | null; art: string }  // art: a starter id
  | { name: 'character.save'; tokenId: string; details: CharacterDetails; modifier: number; hp: MaxHpChange | null }
  | { name: 'scene.add' } & SceneFields                         // result has the id
  | { name: 'scene.edit'; sceneId: string } & SceneFields
  | { name: 'scene.move'; sceneId: string; beforeId: string | null }  // null: to the end
  | { name: 'scene.delete'; sceneId: string }
  | { name: 'scene.start'; sceneId: string; leaveFight: string | null }  // the fight that the DM agreed to leave
  | { name: 'scene.undo'; startId: string }                     // the id in DmScenes.started
  | { name: 'campaign.import'; importId: string }               // result has how many sounds were left out
  | { name: 'campaign.import-forget'; importId: string }
  | { name: 'token.edit'; tokenId: string; text: string; label: string; size: TokenSize }
  | { name: 'token.shown'; tokenId: string; shown: boolean }
  | { name: 'token.condition'; tokenId: string; condition: Condition; on: boolean }
  | { name: 'token.place'; mapId: string; near: Square }                 // all players missing here who fit
  | { name: 'token.takeOff'; mapId: string; tokenId: string }  // players only
  | { name: 'token.delete'; tokenId: string }
  | { name: 'areas.set'; gridId: string; action: 'reveal' | 'hide'; squares: string }
  | { name: 'areas.undo'; gridId: string; changeId: string }
  | { name: 'table.show'; mapId: string }
  | { name: 'table.move'; mapId: string; centre: Point; follow: boolean }  // follow: sent after a pan
  | { name: 'table.scale'; mapId: string; scale: Scale }
  | { name: 'table.follow'; on: boolean; centre: Point | null }
  | { name: 'table.lock'; locked: boolean }
  | { name: 'table.text'; bothSides: boolean }                  // kept with the table fit, not in the campaign
  | { name: 'measure.show'; mapId: string; from: Square; to: Square }
  | { name: 'measure.clear' }
  | { name: 'campaign.edition'; edition: Edition }
  | { name: 'campaign.moves'; allowed: boolean }
  | { name: 'campaign.bloodied'; shown: boolean }
  | { name: 'fight.make'; mapId: string; groups: FightGroup[]; lines: FightLine[] }
  | { name: 'fight.add'; fightId: string; groups: FightGroup[]; lines: FightLine[] }
  | { name: 'fight.start'; fightId: string }
  | { name: 'fight.next'; seen: Turn }
  | { name: 'fight.previous'; seen: Turn }
  | { name: 'fight.score'; entryId: string; score: number }
  | { name: 'fight.move'; entryId: string; beforeId: string | null }  // null: to the end
  | { name: 'fight.out'; entryId: string; out: boolean }
  | { name: 'fight.end'; fightId: string }
  // half: for damage only. Result has the change's id
  | { name: 'hp.change'; what: HpAction; amount: number; targets: { id: string; half: boolean }[] }
  | { name: 'hp.undo'; changeId: string }                       // result has how many were put back
  | { name: 'handout.text'; text: string; body: string }        // text: its name. Result has the id
  // body and base are null for a picture. base: the version that was edited
  | { name: 'handout.edit'; handoutId: string; text: string; body: string | null; base: string | null }
  | { name: 'handout.turn'; handoutId: string; turn: QuarterTurn }
  | { name: 'handout.show'; handoutId: string }
  | { name: 'handout.hide'; handoutId: string }
  | { name: 'handout.delete'; handoutId: string }
  | { name: 'handout.code' }                                    // handout.hide with CODE_ID takes it down
  | { name: 'player.ask'; characterId: string }                 // the id of a PickRow
  | { name: 'player.cancel' }
  | { name: 'player.release' }
  // key: of the map. from: where the phone saw its token
  | { name: 'player.move'; key: string; from: Square; to: Square; input: MoveInput }
  | { name: 'phone.approve'; requestId: string; replaces: string | null }  // replaces: current.id as the DM saw it
  | { name: 'phone.refuse'; requestId: string }
  | { name: 'phone.remove'; phoneId: string }
  | { name: 'phone.address'; index: number }                    // the final value, not a step
  | { name: 'phone.newCode' }
  | { name: 'table.allow'; tableId: string }                    // the id of a TableScreen
  | { name: 'backup.make' }
  | { name: 'backup.restore'; backupId: string }
  | { name: 'sound.play'; soundId: string; at: number }        // at: server time at the tap
  | { name: 'sound.stop'; playId: string }
  | { name: 'sound.stopEffects' }
  | { name: 'sound.stopAll' }
  | { name: 'sound.back' }
  | { name: 'sound.pack'; packId: string; on: boolean }         // result has added and notAdded
  | { name: 'sound.putBack'; packId: string | null }            // null: all packs that are on. Result as above
  | { name: 'sound.volume'; group: SoundGroup; volume: number }
  | { name: 'sound.output'; to: 'table' | 'here' }              // all but YouTube. here: the sender
  | { name: 'sound.laptop' }                                    // the sender plays YouTube
  | { name: 'sound.again' }                                     // the video: try again, continue
  | { name: 'sound.corner'; corner: ScreenCorner }
  | { name: 'sound.edit'; soundId: string; text: string; group: SoundGroup; tags: string[] }
  | { name: 'sound.own'; soundId: string; volume: number }      // 10 to 100
  | { name: 'sound.loop'; soundId: string; loop: boolean }      // music only
  | { name: 'sound.quick'; soundId: string; on: boolean }
  | { name: 'sound.onTable'; soundId: string; on: boolean }     // YouTube only
  | { name: 'sound.delete'; soundId: string }
  | { name: 'sound.youtube'; url: string; text: string; group: 'music' | 'ambience'; tags: string[]; onTable: boolean }
  | { name: 'sound.status'; status: SoundStatus };
export type CommandName = Command['name'];
export type CommandOf<K extends CommandName> = Extract<Command, { name: K }>;
export type SoundCommand = Extract<Command, { name: `sound.${string}` }>;

/** The only role table. A connection's role comes from the server, never from a message. */
export const COMMAND_ROLES: Record<CommandName, readonly Role[]> = {
  'token.move': ['dm', 'table'],
  'fit.open': ['dm'], 'fit.size': ['dm'], 'fit.step': ['dm'],
  'fit.select': ['dm', 'table'], 'fit.nudge': ['dm', 'table'], 'fit.corner': ['dm', 'table'],
  'fit.reset': ['dm'], 'fit.rescale': ['dm'], 'fit.save': ['dm'], 'fit.cancel': ['dm'],
  'test.start': ['dm'], 'test.stop': ['dm'], 'test.answer': ['dm'],
  'table.status': ['table'], 'test.running': ['table'],
  'test.sample': ['table'], 'test.failed': ['table'],
  'map.open': ['dm'], 'map.starter': ['dm'], 'map.rename': ['dm'], 'map.grid': ['dm'],
  'map.delete': ['dm'],
  'token.add': ['dm'], 'token.edit': ['dm'], 'token.shown': ['dm'], 'token.condition': ['dm'],
  'token.rules': ['dm'], 'token.portrait': ['dm'], 'character.save': ['dm'],
  'scene.add': ['dm'], 'scene.edit': ['dm'], 'scene.move': ['dm'], 'scene.delete': ['dm'],
  'scene.start': ['dm'], 'scene.undo': ['dm'],
  'campaign.import': ['dm'], 'campaign.import-forget': ['dm'],
  'token.place': ['dm'], 'token.takeOff': ['dm'], 'token.delete': ['dm'],
  'areas.set': ['dm'], 'areas.undo': ['dm'],
  'table.show': ['dm'], 'table.move': ['dm'], 'table.scale': ['dm'], 'table.follow': ['dm'],
  'table.lock': ['dm'], 'table.text': ['dm'],
  'measure.show': ['dm'], 'measure.clear': ['dm'],
  'campaign.edition': ['dm'], 'campaign.moves': ['dm'], 'campaign.bloodied': ['dm'],
  'fight.make': ['dm'], 'fight.add': ['dm'], 'fight.start': ['dm'], 'fight.next': ['dm'],
  'fight.previous': ['dm'], 'fight.score': ['dm'], 'fight.move': ['dm'], 'fight.out': ['dm'], 'fight.end': ['dm'],
  'hp.change': ['dm'], 'hp.undo': ['dm'],
  'handout.text': ['dm'], 'handout.edit': ['dm'], 'handout.turn': ['dm'], 'handout.show': ['dm'],
  'handout.hide': ['dm'], 'handout.delete': ['dm'], 'handout.code': ['dm'],
  'player.ask': ['player'], 'player.cancel': ['player'], 'player.release': ['player'], 'player.move': ['player'],
  'phone.approve': ['dm'], 'phone.refuse': ['dm'], 'phone.remove': ['dm'], 'phone.address': ['dm'],
  'phone.newCode': ['dm'], 'table.allow': ['dm'],
  'backup.make': ['dm'], 'backup.restore': ['dm'],
  'sound.play': ['dm'], 'sound.stop': ['dm'], 'sound.stopEffects': ['dm'], 'sound.stopAll': ['dm'],
  'sound.back': ['dm'], 'sound.pack': ['dm'], 'sound.putBack': ['dm'], 'sound.volume': ['dm'], 'sound.output': ['dm'],
  'sound.again': ['dm'], 'sound.corner': ['dm'], 'sound.edit': ['dm'], 'sound.own': ['dm'],
  'sound.laptop': ['dm'], 'sound.onTable': ['dm'],
  'sound.loop': ['dm'], 'sound.quick': ['dm'], 'sound.delete': ['dm'], 'sound.youtube': ['dm'],
  'sound.status': ['dm', 'table'],
};

export type ErrorCode =
  | 'not-allowed' | 'unknown-token' | 'off-map'
  | 'no-table' | 'two-tables' | 'busy' | 'wrong-step'
  | 'bad-size' | 'corners-cross' | 'out-of-reach' | 'bad-link'
  | 'sound-locked' | 'save-failed'
  | 'cannot-move' // the table's only refusal of a move
  | 'moves-off' | 'table-locked' | 'stale'
  | 'unknown-map' | 'at-table' | 'no-grid' | 'bad-grid' | 'bad-name' | 'limit'
  | 'not-a-picture' | 'too-many-pixels' | 'damaged'
  | 'unknown-sound' | 'no-output' | 'late' | 'ambience-full' | 'quick-full' | 'too-long'
  | 'file-missing' | 'video-no-embed' | 'video-gone'
  | 'no-laptop' | 'laptop-blocked'
  | 'no-fight' | 'no-hp' | 'unknown-handout' | 'bad-text'
  | 'mouse-off' // a table that is not the allowed one
  | 'unknown-character' | 'wait' | 'answered' | 'cancelled' | 'no-network'
  | 'unknown-rules' | 'unknown-portrait'
  | 'unknown-scene' | 'two-videos' | 'fight-running'
  | 'unknown-import' | 'no-space' | 'backup-failed' | 'import-failed';
/** What Start did besides the map. The first four hold names of players. */
export interface StartReport {
  cameAlong: string[]; hidden: string[]; tooBig: string[]; noRoom: string[];
  sound: 'unchanged' | 'changed' | ErrorCode; missingSounds: number; handoutMissing: boolean;
}
/** What became of the sound when a start was undone. */
export type UndoReport = Pick<StartReport, 'sound' | 'missingSounds'>;
export type Result =
  | {
    ok: true; id?: string; count?: number; unchecked?: true; start?: StartReport; undo?: UndoReport;
    /** Sounds of packs. `notAdded`: those that did not fit. If none did, the answer is 'limit'. */
    added?: number; notAdded?: number;
  }
  /** `id`: of the fight, with 'fight-running'. */
  | { ok: false; error: ErrorCode; id?: string };

export interface ClientMessage { t: 'cmd'; id: number; cmd: Command }
export type ServerMessage =
  /** `screen`: the table's number. Null for other roles. */
  | { t: 'welcome'; role: Role; build: string; screen: number | null }
  /** To a table, after `welcome` and when it changes. Not in TableView, which all tables share. */
  | { t: 'mouse'; allowed: boolean }
  /** `now` is a server clock that only goes forward, in ms. */
  | { t: 'view'; view: View; now: number }
  | { t: 'result'; id: number; result: Result }
  | { t: 'beat'; now: number };

export const CLOSE = { badMessage: 4400, signedOut: 4401, replaced: 4409, full: 4429 } as const;
export const TIMING = {
  beatMs: 2000, clientDeadMs: 5000, serverDeadMs: 6000,
  connectTimeoutMs: 4000, retryMs: [250, 500, 1000, 2000, 3000], wakeStaleMs: 2500,
} as const;
