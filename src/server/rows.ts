/** Reads values out of database rows, which may come from a file somebody changed. */
import type { SQLOutputValue } from 'node:sqlite';
import { COMMAND } from './command.ts';

export type Row = Record<string, SQLOutputValue>;

export const UNREADABLE = 'The saved campaign could not be read. Nothing was deleted. ' +
  `To use the last backup, run: ${COMMAND} --restore latest`;

export class Unreadable extends Error {
  constructor(cause: unknown) {
    super(UNREADABLE, { cause });
  }
}

function wrong(name: string): Unreadable {
  return new Unreadable(new Error(`unexpected value in ${name}`));
}

export function text(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== 'string') throw wrong(name);
  return value;
}
export function textOrNull(row: Row, name: string): string | null {
  return row[name] === null ? null : text(row, name);
}
export function num(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw wrong(name);
  return value;
}
export function int(row: Row, name: string): number {
  const value = num(row, name);
  if (!Number.isSafeInteger(value)) throw wrong(name);
  return value;
}
export function intOrNull(row: Row, name: string): number | null {
  return row[name] === null ? null : int(row, name);
}
export function flag(row: Row, name: string): boolean {
  const value = num(row, name);
  if (value !== 0 && value !== 1) throw wrong(name);
  return value === 1;
}
export function bytes(row: Row, name: string): Uint8Array {
  const value = row[name];
  if (!(value instanceof Uint8Array)) throw wrong(name);
  return value;
}
export function oneOf<T>(allowed: readonly T[], value: unknown, name: string): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined) throw wrong(name);
  return found;
}
