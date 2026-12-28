/**
 * What each screen may see. Every object is built from named fields, down to the points, so a
 * field added to the state later stays private until someone names it here.
 */
import type {
  BackupInfo, Corners, DmActivity, DmFight, DmHandouts, DmPhones, DmSound, DmToken, DmView, FightEntry, Fit,
  FitDraft, GameView, Grid, Hp, HpChange, MapSummary, Measure, OpenMap, Point, PlayerToken, SoundOut, Square, TableActivity,
  TableHandout, TableScreen, TableStatus, TableToken, TableTurn, TableView, TestResult,
} from '../shared/protocol.ts';
import { isBloodied } from '../shared/hit-points.ts';
import { countSquares, encodeSet, hasSquare } from '../shared/squares.ts';
import { tableTurn, whyUnseen } from './campaign-fight.ts';
import { inHiddenArea } from './campaign.ts';
import type { CampaignState, MapRow, TokenRow } from './campaign.ts';

const point = (p: Point): Point => ({ x: p.x, y: p.y });
const square = (s: Square): Square => ({ col: s.col, row: s.row });
const corners = ([a, b, c, d]: Corners): Corners => [point(a), point(b), point(c), point(d)];
const measure = (m: Measure): Measure => ({ from: square(m.from), to: square(m.to) });
const grid = (g: Grid): Grid => ({
  x0: g.x0, y0: g.y0, cellW: g.cellW, cellH: g.cellH, cols: g.cols, rows: g.rows,
});

const fit = (f: Fit): Fit => ({
  screen: { w: f.screen.w, h: f.screen.h },
  corners: corners(f.corners),
  widthIn: f.widthIn, heightIn: f.heightIn, savedAt: f.savedAt,
});

const draft = (d: FitDraft): FitDraft => ({
  step: d.step,
  screen: { w: d.screen.w, h: d.screen.h },
  corners: corners(d.corners),
  widthIn: d.widthIn, heightIn: d.heightIn, selected: d.selected,
});

const testResult = (r: TestResult): TestResult => ({
  verdict: r.verdict, reasons: [...r.reasons], withVideo: r.withVideo,
  averageFps: r.averageFps, lowestFps: r.lowestFps,
  videoStalls: r.videoStalls, finishedAt: r.finishedAt,
});

const status = (s: TableStatus): TableStatus => ({
  screen: { w: s.screen.w, h: s.screen.h, dpr: s.screen.dpr },
  audioReady: s.audioReady, map: s.map, handout: s.handout && { id: s.handout.id, state: s.handout.state },
});

function tableActivity(a: TableActivity): TableActivity {
  switch (a.kind) {
    case 'play': return { kind: 'play' };
    case 'fit': return { kind: 'fit', draft: draft(a.draft) };
    case 'test': return { kind: 'test', phase: a.phase, videoId: a.videoId, endsInMs: a.endsInMs };
  }
}

function dmActivity(a: DmActivity): DmActivity {
  switch (a.kind) {
    case 'play': return { kind: 'play' };
    case 'fit': return { kind: 'fit', draft: draft(a.draft) };
    case 'test':
      return {
        kind: 'test', phase: a.phase, withVideo: a.withVideo, endsInMs: a.endsInMs, fps: a.fps,
      };
  }
}

/** For a device that makes no sound. The same whatever plays elsewhere. */
export function silentOut(): SoundOut {
  return {
    volumes: { music: 50, ambience: 40, effect: 60 },
    music: null, ambience: [], effects: [], video: null, warm: [],
  };
}

// ---- The table

export interface TableParts {
  rev: number;
  /** The map at the table. */
  map: MapRow;
  key: string; tiles: readonly (string | null)[];
  /** Visible tokens only, each with its public id. */
  tokens: readonly { publicId: string; token: TokenRow }[];
  /** On the map at the table, or null. */
  measure: Measure | null;
  playersMayMove: boolean; fit: Fit | null; activity: TableActivity; textBothSides: boolean;
  /** From the sound desk, which builds it from named fields. */
  sound: SoundOut;
  showBloodied: boolean;
  /** With the public id. */
  turn: TableTurn | null;
  handout: TableHandout | null;
}

const tableToken = (id: string, t: TokenRow, showBloodied: boolean): TableToken => ({
  id, kind: t.kind, label: t.label, art: t.art, size: t.size, conditions: [...t.conditions],
  col: t.at.col, row: t.at.row, movable: t.kind === 'player',
  bloodied: showBloodied && isBloodied(t.hp),
});

const turn = (t: TableTurn): TableTurn => ('name' in t ? { name: t.name } : { tokenId: t.tokenId });

function handout(h: TableHandout): TableHandout {
  switch (h.kind) {
    case 'text': return { id: h.id, kind: 'text', text: h.text };
    case 'picture': return { id: h.id, kind: 'picture', w: h.w, h: h.h, turn: h.turn };
    case 'code': return { id: h.id, kind: 'code', code: { size: h.code.size, modules: h.code.modules } };
  }
}

/** The measurement, if the table may see both ends. */
export function shownMeasure(map: MapRow, m: Measure | null): Measure | null {
  if (!m || !map.play) return null;
  const { revealed, grid: { cols } } = map.play;
  return hasSquare(revealed, cols, m.from) && hasSquare(revealed, cols, m.to) ? measure(m) : null;
}

export function tableView(p: TableParts): TableView {
  const { play } = p.map;
  if (!play) throw new Error('The map at the table has no grid.');
  return {
    role: 'table',
    rev: p.rev,
    map: {
      key: p.key, cols: play.grid.cols, rows: play.grid.rows, tilePx: play.tilePx,
      tiles: [...p.tiles], revealed: encodeSet(play.revealed),
      centre: point(play.centre), scale: play.scale, gridLines: play.drawLines,
    },
    // Sorted by random id, so the order tells nothing.
    tokens: p.tokens.map(({ publicId, token }) => tableToken(publicId, token, p.showBloodied))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    measure: shownMeasure(p.map, p.measure),
    playersMayMove: p.playersMayMove,
    fit: p.fit && fit(p.fit),
    activity: tableActivity(p.activity),
    sound: p.sound,
    textBothSides: p.textBothSides,
    turn: p.turn && turn(p.turn), handout: p.handout && handout(p.handout),
  };
}

// ---- A phone

const playerToken = (id: string, t: TokenRow, showBloodied: boolean): PlayerToken => ({
  id, kind: t.kind, label: t.label, art: t.art, size: t.size, conditions: [...t.conditions],
  col: t.at.col, row: t.at.row, bloodied: showBloodied && isBloodied(t.hp),
});

/** What hides the map from phones. The code does not: whoever plays has scanned it. */
export function coverOf(activity: TableActivity, up: TableHandout | null): GameView['cover'] {
  if (activity.kind !== 'play') return 'setup';
  return up && up.kind !== 'code' ? 'handout' : null;
}

export function gameView(
  p: Omit<TableParts, 'rev' | 'sound'>, own: { publicId: string | null; name: string; art: string; hasTurn: boolean },
): Omit<GameView, 'rev'> {
  const { play } = p.map;
  if (!play) throw new Error('The map at the table has no grid.');
  const cover = coverOf(p.activity, p.handout);
  const { name, art } = own;
  if (cover) {
    return {
      role: 'player', stage: 'playing', me: { name, art, tokenId: null }, cover,
      map: null, tokens: [], turn: null, playersMayMove: p.playersMayMove,
    };
  }
  return {
    role: 'player', stage: 'playing', me: { name, art, tokenId: own.publicId }, cover,
    map: {
      key: p.key, cols: play.grid.cols, rows: play.grid.rows, tilePx: play.tilePx,
      tiles: [...p.tiles], revealed: encodeSet(play.revealed), gridLines: play.drawLines,
    },
    tokens: p.tokens.map(({ publicId, token }) => playerToken(publicId, token, p.showBloodied))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    turn: p.turn && { ...turn(p.turn), mine: own.hasTurn }, playersMayMove: p.playersMayMove,
  };
}

// ---- The DM

const summary = ({ id, name, picture, play, note }: MapRow): MapSummary => ({
  id, name,
  thumbUrl: `/pictures/${picture.pictureId}/thumb.jpg`,
  pictureUrl: `/pictures/${picture.pictureId}/picture.jpg`,
  widthPx: picture.widthPx, heightPx: picture.heightPx,
  size: play && { cols: play.grid.cols, rows: play.grid.rows },
  revealedCount: play ? countSquares(play.revealed) : 0,
  note,
});

const hitPoints = (hp: Hp): Hp => ({ now: hp.now, max: hp.max, temp: hp.temp });
const hpChange = (c: HpChange): HpChange => ({
  id: c.id, what: c.what, amount: c.amount, half: c.half, fromTemp: c.fromTemp,
});

const dmToken = (t: TokenRow, map: MapRow, lastHpChange: HpChange | null): DmToken => ({
  id: t.id, kind: t.kind, name: t.name, label: t.label, art: t.art, size: t.size,
  conditions: [...t.conditions], col: t.at.col, row: t.at.row,
  shown: t.shown, inHiddenArea: inHiddenArea(t, map),
  hp: t.hp && hitPoints(t.hp), lastHpChange: lastHpChange && hpChange(lastHpChange),
  modifier: t.modifier, note: t.note,
});

function dmFight(state: CampaignState, lastHpChange: DmParts['lastHpChange']): DmFight | null {
  const { fight, fightTokens } = state;
  if (!fight) return null;
  const entryToken = (id: string): FightEntry['token'] => {
    const t = fightTokens.get(id);
    if (!t) throw new Error('A token of the fight is missing.');
    const last = lastHpChange(id);
    return {
      id: t.id, kind: t.kind, art: t.art, conditions: [...t.conditions],
      hp: t.hp && hitPoints(t.hp), lastHpChange: last && hpChange(last), note: t.note,
      unseen: whyUnseen(state, t),
    };
  };
  return {
    id: fight.id, mapId: fight.mapId, round: fight.round, turnId: fight.turnId,
    entries: fight.entries.map((e) => ({
      id: e.id, name: e.name ?? fightTokens.get(e.tokenId ?? '')?.name ?? '', score: e.score, out: e.out,
      token: e.tokenId === null ? null : entryToken(e.tokenId),
    })),
    shownId: tableTurn(state) ? fight.shownId : null,
  };
}

export interface DmParts {
  rev: number; state: CampaignState;
  open: MapRow; tableMap: MapRow;
  lastAreaChange: OpenMap['lastAreaChange'];
  following: DmView['tableView']['following']; lit: Corners | null;
  measure: Measure | null; backups: readonly BackupInfo[]; storageFailed: boolean;
  joinCode: string; tableUrl: string; otherDmCount: number; tableCount: number;
  table: TableStatus | null; fitState: DmView['fitState']; textBothSides: boolean;
  activity: DmActivity; lastTest: TestResult | null;
  /** From the sound desk, which builds it from named fields. */
  sound: DmSound;
  lastHpChange(tokenId: string): HpChange | null;
  handouts: DmHandouts;
  /** From the phone desk, which builds both from named fields. */
  phones: DmPhones; tables: TableScreen[];
}

export function dmView(p: DmParts): DmView {
  const { state: { campaign, maps, players, tokens }, open, tableMap, lastAreaChange } = p;
  const here = tokens.get(open.id) ?? [];
  const { up } = p.handouts;
  const placed = new Set(here.map((t) => t.id));
  return {
    role: 'dm',
    rev: p.rev,
    maps: maps.map(summary),
    open: {
      id: open.id,
      play: open.play && {
        gridId: open.play.gridId, grid: grid(open.play.grid),
        drawLines: open.play.drawLines, revealed: encodeSet(open.play.revealed),
      },
      tokens: here.map((t) => dmToken(t, open, p.lastHpChange(t.id))),
      playersElsewhere: players.filter((t) => !placed.has(t.id)).map(({ id, name }) => ({ id, name })),
      lastAreaChange: lastAreaChange && { id: lastAreaChange.id, action: lastAreaChange.action },
    },
    campaign: {
      edition: campaign.edition, playersMayMove: campaign.playersMayMove, showBloodied: campaign.showBloodied,
    },
    tableView: {
      mapId: tableMap.id,
      centre: point(tableMap.play?.centre ?? { x: 0, y: 0 }), scale: tableMap.play?.scale ?? 1,
      locked: campaign.tableLocked, following: p.following, lit: p.lit && corners(p.lit),
    },
    measure: shownMeasure(tableMap, p.measure),
    backups: p.backups.map(({ id, madeAt, reason }) => ({ id, madeAt, reason })),
    storageFailed: p.storageFailed,
    joinCode: p.joinCode,
    tableUrl: p.tableUrl,
    otherDmCount: p.otherDmCount,
    tableCount: p.tableCount,
    table: p.table && status(p.table),
    fitState: p.fitState,
    textBothSides: p.textBothSides,
    activity: dmActivity(p.activity),
    lastTest: p.lastTest && testResult(p.lastTest),
    sound: p.sound,
    fight: dmFight(p.state, p.lastHpChange),
    handouts: { list: p.handouts.list, up: up && { id: up.id, name: up.name, state: up.state } },
    phones: p.phones, tables: p.tables,
  };
}
