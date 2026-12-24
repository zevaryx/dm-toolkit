/**
 * What each screen may see. Every object is built from named fields, down to the points, so a
 * field added to the state later stays private until someone names it here.
 */
import type {
  Corners, DmActivity, DmView, Fit, FitDraft, MapInfo, Point, TableActivity, TableStatus, TableView,
  TestResult, TokenView,
} from '../shared/protocol.ts';
import type { ServerToken, SessionState } from './session.ts';

const point = (p: Point): Point => ({ x: p.x, y: p.y });
const corners = ([a, b, c, d]: Corners): Corners => [point(a), point(b), point(c), point(d)];

const map = (m: MapInfo): MapInfo => ({
  id: m.id, url: m.url, widthPx: m.widthPx, heightPx: m.heightPx, cols: m.cols, rows: m.rows,
});

const token = (t: ServerToken): TokenView => ({ id: t.id, name: t.name, col: t.col, row: t.row });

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
  audioReady: s.audioReady, map: s.map,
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

export function tableView(state: SessionState, activity: TableActivity): TableView {
  return {
    role: 'table',
    rev: state.rev,
    map: map(state.map),
    tokens: state.tokens.map(token),
    fit: state.fit && fit(state.fit),
    activity: tableActivity(activity),
  };
}

export function dmView(
  state: SessionState,
  extra: Omit<DmView, 'role' | 'rev' | 'map' | 'tokens' | 'lastTest'>,
): DmView {
  return {
    role: 'dm',
    rev: state.rev,
    map: map(state.map),
    tokens: state.tokens.map(token),
    joinCode: extra.joinCode,
    tableUrl: extra.tableUrl,
    otherDmCount: extra.otherDmCount,
    tableCount: extra.tableCount,
    table: extra.table && status(extra.table),
    fitState: extra.fitState,
    mapOverflows: extra.mapOverflows,
    activity: dmActivity(extra.activity),
    lastTest: state.lastTest && testResult(state.lastTest),
  };
}
