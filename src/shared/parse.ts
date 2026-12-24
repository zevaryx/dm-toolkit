import type { ClientMessage, Command, CommandName, CornerIndex, TableStatus, TestSample } from './protocol.ts';

const MAX_ID_LENGTH = 64;
const MAX_LINK_LENGTH = 500;
const MAX_NUDGE = 20;
const LAST_SECOND = 119;

type Fields = Record<string, unknown>;
type CommandOf<K extends CommandName> = Extract<Command, { name: K }>;

function isFields(v: unknown): v is Fields {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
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

function parseStatus(v: unknown): TableStatus | null {
  if (!isFields(v) || !isFields(v.screen)) return null;
  const { w, h, dpr } = v.screen;
  const { audioReady, map } = v;
  if (!isNum(w) || !isNum(h) || !isNum(dpr) || w <= 0 || h <= 0 || dpr <= 0) return null;
  if (typeof audioReady !== 'boolean') return null;
  if (map !== 'loading' && map !== 'ready' && map !== 'failed') return null;
  return { screen: { w, h, dpr }, audioReady, map };
}

function parseSample(v: unknown): TestSample | null {
  if (!isFields(v)) return null;
  const { second, frames, videoStalls, soundOk } = v;
  if (!isIntIn(second, 0, LAST_SECOND) || !isCount(frames) || !isCount(videoStalls)) return null;
  if (typeof soundOk !== 'boolean') return null;
  return { second, frames, videoStalls, soundOk };
}

/** One parser per command. Each builds a new object from named fields only. */
const parsers: { [K in CommandName]: (c: Fields) => CommandOf<K> | null } = {
  'token.move': ({ tokenId, to, input }) => {
    if (typeof tokenId !== 'string' || tokenId === '' || tokenId.length > MAX_ID_LENGTH) return null;
    // Whole numbers and map bounds are applyMove's job, so it can answer 'off-map'.
    if (!isFields(to) || !isNum(to.col) || !isNum(to.row)) return null;
    if (input !== 'drag' && input !== 'tap' && input !== 'keys' && input !== 'pad') return null;
    return { name: 'token.move', tokenId, to: { col: to.col, row: to.row }, input };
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
    isCorner(corner) && isFields(to) && isNum(to.x) && isNum(to.y)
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
};

function isCommandName(v: unknown): v is CommandName {
  // hasOwn, so that names such as 'toString' are not found on the prototype.
  return typeof v === 'string' && Object.hasOwn(parsers, v);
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
