/**
 * What each screen may see. Every object is built from named fields, down to the points, so a
 * field added to the state later stays private until someone names it here.
 */
import type {
  BackupInfo, Corners, DmActivity, DmSound, DmToken, DmView, Fit, FitDraft, Grid, MapSummary, Measure,
  OpenMap, Point, SoundOut, Square, TableActivity, TableStatus, TableToken, TableView, TestResult,
} from '../shared/protocol.ts';
import { countSquares, encodeSet, hasSquare } from '../shared/squares.ts';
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
  playersMayMove: boolean; fit: Fit | null; activity: TableActivity;
  /** From the sound desk, which builds it from named fields. */
  sound: SoundOut;
}

const tableToken = (id: string, t: TokenRow): TableToken => ({
  id, kind: t.kind, label: t.label, art: t.art, size: t.size, conditions: [...t.conditions],
  col: t.at.col, row: t.at.row, movable: t.kind === 'player',
  bloodied: false,
});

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
    tokens: p.tokens.map(({ publicId, token }) => tableToken(publicId, token))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    measure: shownMeasure(p.map, p.measure),
    playersMayMove: p.playersMayMove,
    fit: p.fit && fit(p.fit),
    activity: tableActivity(p.activity),
    sound: p.sound,
    turn: null, handout: null,
  };
}

// ---- The DM

const summary = ({ id, name, picture, play }: MapRow): MapSummary => ({
  id, name,
  thumbUrl: `/pictures/${picture.pictureId}/thumb.jpg`,
  pictureUrl: `/pictures/${picture.pictureId}/picture.jpg`,
  widthPx: picture.widthPx, heightPx: picture.heightPx,
  size: play && { cols: play.grid.cols, rows: play.grid.rows },
  revealedCount: play ? countSquares(play.revealed) : 0,
  note: null,
});

const dmToken = (t: TokenRow, map: MapRow): DmToken => ({
  id: t.id, kind: t.kind, name: t.name, label: t.label, art: t.art, size: t.size,
  conditions: [...t.conditions], col: t.at.col, row: t.at.row,
  shown: t.shown, inHiddenArea: inHiddenArea(t, map),
  hp: null, lastHpChange: null, modifier: 0, note: null,
});

export interface DmParts {
  rev: number; state: CampaignState;
  open: MapRow; tableMap: MapRow;
  lastAreaChange: OpenMap['lastAreaChange'];
  following: DmView['tableView']['following']; lit: Corners | null;
  measure: Measure | null; backups: readonly BackupInfo[]; storageFailed: boolean;
  joinCode: string; tableUrl: string; otherDmCount: number; tableCount: number;
  table: TableStatus | null; fitState: DmView['fitState'];
  activity: DmActivity; lastTest: TestResult | null;
  /** From the sound desk, which builds it from named fields. */
  sound: DmSound;
}

export function dmView(p: DmParts): DmView {
  const { state: { campaign, maps, players, tokens }, open, tableMap, lastAreaChange } = p;
  const here = tokens.get(open.id) ?? [];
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
      tokens: here.map((t) => dmToken(t, open)),
      playersElsewhere: players.filter((t) => !placed.has(t.id)).map(({ id, name }) => ({ id, name })),
      lastAreaChange: lastAreaChange && { id: lastAreaChange.id, action: lastAreaChange.action },
    },
    campaign: { edition: campaign.edition, playersMayMove: campaign.playersMayMove, showBloodied: false },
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
    activity: dmActivity(p.activity),
    lastTest: p.lastTest && testResult(p.lastTest),
    sound: p.sound,
    fight: null, handouts: { list: '', up: null },
  };
}
