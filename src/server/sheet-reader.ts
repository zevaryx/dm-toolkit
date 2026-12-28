/** Reads a character out of the PDF that D&D Beyond exports, in a child process, since the file is a stranger's. */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ABILITIES, abilityModifier, CHARACTER_LIMITS } from '../shared/character.ts';
import type { Abilities, CharacterDraft } from '../shared/character.ts';
import { cleanName, cleanText } from '../shared/parse.ts';
import { INFO_LIMITS, LIMITS } from '../shared/protocol.ts';
import { PdfRefused } from './pdf.ts';

const JOB_FILE = fileURLToPath(new URL('./sheet-worker.ts', import.meta.url));
const JOB_TIMEOUT_MS = 5000;
const JOB_MEMORY_MB = 256;

/** The path of the PDF is sent to the child, which answers with one of these. */
export type SheetReply = { ok: true; draft: CharacterDraft } | { ok: false; reason: PdfRefused['reason'] };

const NUMBERS = {
  ac: [CHARACTER_LIMITS.minAc, CHARACTER_LIMITS.maxAc], passive: [CHARACTER_LIMITS.minPassive, CHARACTER_LIMITS.maxPassive],
  maxHp: [1, INFO_LIMITS.hp], initiative: [INFO_LIMITS.minModifier, INFO_LIMITS.maxModifier],
  score: [CHARACTER_LIMITS.minScore, CHARACTER_LIMITS.maxScore],
} as const;
const TEXTS = { fullName: LIMITS.fullName, classLevel: LIMITS.classLevel, speed: LIMITS.speed } as const;

// ---- From fields to a draft

/** The names in the file, compared without case and with runs of spaces as one. */
const NAME = 'charactername';
const [CLASS, HP, AC, SPEED, INITIATIVE, PASSIVE] = ['class level', 'maxhp', 'ac', 'speed', 'init', 'passive1'] as const;
const PAIRS = ABILITIES.map((ability) => [ability, `${ability}mod`] as const);
const OTHERS: readonly string[] = [CLASS, HP, AC, SPEED, INITIATIVE, PASSIVE, ...PAIRS.flat()];
const MIN_OTHERS = 4;

const isSigned = (text: string): boolean => /^[+\-\u2212]/.test(text);

/** Null if it is no whole number within the limits. */
function toNumber(text: string, [min, max]: readonly [number, number]): number | null {
  const typed = text.replace('\u2212', '-');
  const n = /^[+-]?\d{1,4}$/.test(typed) ? Number(typed) + 0 : NaN;
  return n >= min && n <= max ? n : null;
}

/** One line, cut to what the app keeps. Null if nothing shows. */
function toLine(text: string, max: number): string | null {
  const line = (cleanText(text, Infinity) ?? '').replace(/\s+/g, ' ').trim();
  return line === '--' ? null : cleanName([...line].slice(0, max).join(''), max);
}

/**
 * The score of an ability. The sheet may have it in either of the two fields: the modifier is the one with
 * a sign, or without signs the one that follows from the other.
 */
function toScore(a: string, b: string): number | null {
  if (isSigned(a) !== isSigned(b)) return toNumber(isSigned(a) ? b : a, NUMBERS.score);
  if (isSigned(a)) return null;
  const isScoreOf = (score: string, modifier: string): boolean => {
    const n = toNumber(score, NUMBERS.score);
    return n !== null && String(abilityModifier(n)) === modifier;
  };
  return isScoreOf(a, b) ? toNumber(a, NUMBERS.score) : isScoreOf(b, a) ? toNumber(b, NUMBERS.score) : null;
}

/** `30 ft. (Walking)` is only `30 ft.`, unless there is another way to move. */
function toSpeed(text: string): string | null {
  const [, walking] = /^([^()]*)\(walking\)\s*$/i.exec(text) ?? [];
  return toLine(walking ?? text, TEXTS.speed);
}

/** Null: not such a sheet. */
export function toDraft(fields: Map<string, string>): CharacterDraft | null {
  const known = new Map<string, string>();
  for (const [name, value] of fields) {
    const key = name.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!known.has(key)) known.set(key, value.trim());
  }
  if (!known.has(NAME) || OTHERS.filter((name) => known.has(name)).length < MIN_OTHERS) return null;
  const read = (name: string): string => known.get(name) ?? '';
  const abilities: Abilities = { str: null, dex: null, con: null, int: null, wis: null, cha: null };
  for (const [ability, other] of PAIRS) abilities[ability] = toScore(read(ability), read(other));
  return {
    fullName: toLine(read(NAME), TEXTS.fullName),
    classLevel: toLine(read(CLASS).replace(/\s+\/\s+/g, ', '), TEXTS.classLevel),
    speed: toSpeed(read(SPEED)),
    ac: toNumber(read(AC), NUMBERS.ac), passive: toNumber(read(PASSIVE), NUMBERS.passive),
    maxHp: toNumber(read(HP), NUMBERS.maxHp), initiative: toNumber(read(INITIATIVE), NUMBERS.initiative),
    abilities,
  };
}

// ---- The child process

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null;

/** Undefined if it is neither null nor a whole number within the limits. */
function numberIn(v: unknown, [min, max]: readonly [number, number]): number | null | undefined {
  if (v === null) return null;
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
}
/** Undefined if it is neither null nor a text as `cleanName` gives it. */
function textIn(v: unknown, max: number): string | null | undefined {
  if (v === null) return null;
  return typeof v === 'string' && cleanName(v, max) === v ? v : undefined;
}

/** The child has handled an untrusted file, so its reply is not trusted either. */
export function checkReply(reply: unknown): SheetReply | null {
  if (!isFields(reply)) return null;
  const { reason, draft } = reply;
  if (reply.ok === false) {
    return reason === 'not-a-pdf' || reason === 'damaged' || reason === 'not-a-character' ? { ok: false, reason } : null;
  }
  if (reply.ok !== true || !isFields(draft) || !isFields(draft.abilities)) return null;
  const fullName = textIn(draft.fullName, TEXTS.fullName);
  const classLevel = textIn(draft.classLevel, TEXTS.classLevel);
  const speed = textIn(draft.speed, TEXTS.speed);
  const ac = numberIn(draft.ac, NUMBERS.ac);
  const passive = numberIn(draft.passive, NUMBERS.passive);
  const maxHp = numberIn(draft.maxHp, NUMBERS.maxHp);
  const initiative = numberIn(draft.initiative, NUMBERS.initiative);
  if (fullName === undefined || classLevel === undefined || speed === undefined) return null;
  if (ac === undefined || passive === undefined || maxHp === undefined || initiative === undefined) return null;
  const abilities: Abilities = { str: null, dex: null, con: null, int: null, wis: null, cha: null };
  for (const ability of ABILITIES) {
    const score = numberIn(draft.abilities[ability], NUMBERS.score);
    if (score === undefined) return null;
    abilities[ability] = score;
  }
  return { ok: true, draft: { fullName, classLevel, speed, ac, passive, maxHp, initiative, abilities } };
}

/** Settles once the child is gone. It gets nothing of this process's environment. */
function runJob(path: string, signal: AbortSignal): Promise<CharacterDraft> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const { SystemRoot } = process.env; // Windows programs do not start without it
    const child = fork(JOB_FILE, {
      execArgv: [`--max-old-space-size=${JOB_MEMORY_MB}`], env: SystemRoot === undefined ? {} : { SystemRoot },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let reply: unknown = null;
    const kill = (): void => void child.kill('SIGKILL');
    const timer = setTimeout(kill, JOB_TIMEOUT_MS);
    const stopWaiting = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
    };
    signal.addEventListener('abort', kill, { once: true });
    child.on('message', (message) => {
      reply = message;
      kill();
    });
    child.on('error', () => {
      if (child.pid !== undefined) return; // `exit` follows
      stopWaiting();
      reject(new Error('The PDF reader could not start.'));
    });
    child.on('exit', () => {
      stopWaiting();
      const checked = checkReply(reply);
      if (signal.aborted) reject(signal.reason);
      else if (!checked) reject(new PdfRefused('damaged')); // it crashed, or was too slow or too large
      else if (!checked.ok) reject(new PdfRefused(checked.reason));
      else resolve(checked.draft);
    });
    child.send(path, (error) => {
      if (error) kill(); // `exit` reports it
    });
  });
}

let last: Promise<unknown> = Promise.resolve();

/** Runs `readFields` and `toDraft` in a child process, one at a time. Rejects with PdfRefused. */
export function readSheet(path: string, signal: AbortSignal): Promise<CharacterDraft> {
  const result = last.then(() => runJob(path, signal));
  last = result.catch(() => undefined);
  return result;
}
