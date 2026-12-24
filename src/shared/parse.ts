import type { ClientMessage, Command, CommandName, CornerIndex, TableStatus, TestSample } from './protocol.ts';

const MAX_ID_LENGTH = 64;
const MAX_LINK_LENGTH = 500;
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

type Fields = Record<string, unknown>;
type CommandOf<K extends CommandName> = Extract<Command, { name: K }>;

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

function parseStatus(v: unknown): TableStatus | null {
  if (!isFields(v) || !isFields(v.screen)) return null;
  const { w, h, dpr } = v.screen;
  const { audioReady, map } = v;
  if (!isIntIn(w, MIN_SCREEN, MAX_SCREEN) || !isIntIn(h, MIN_SCREEN, MAX_SCREEN)) return null;
  if (!isNumIn(dpr, MIN_DPR, MAX_DPR)) return null;
  if (typeof audioReady !== 'boolean') return null;
  if (map !== 'loading' && map !== 'ready' && map !== 'failed') return null;
  return { screen: { w, h, dpr }, audioReady, map };
}

function parseSample(v: unknown): TestSample | null {
  if (!isFields(v)) return null;
  const { second, frames, videoStalls, soundOk } = v;
  if (!isIntIn(second, 0, LAST_SECOND)) return null;
  if (!isIntIn(frames, 0, MAX_SAMPLE_COUNT) || !isIntIn(videoStalls, 0, MAX_SAMPLE_COUNT)) return null;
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
