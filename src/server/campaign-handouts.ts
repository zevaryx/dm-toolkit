/** Handouts as rows. Everything here runs inside a transaction the caller opened. */
import type { DatabaseSync } from 'node:sqlite';
import { cleanName, cleanText } from '../shared/parse.ts';
import { INFO_LIMITS } from '../shared/protocol.ts';
import type { CommandOf, QuarterTurn } from '../shared/protocol.ts';
import { newId, readCampaign, Refused } from './campaign.ts';
import type { PreparedPicture } from './images.ts';
import { int, oneOf, text } from './rows.ts';
import type { Row } from './rows.ts';

export type HandoutRow = { id: string; name: string; turn: QuarterTurn } & (
  | { picture: PreparedPicture; text: null }
  | { picture: null; text: { body: string; version: string } }
);
export type NewHandout = { name: string } & ({ picture: PreparedPicture } | { body: string });

function toHandout(row: Row): HandoutRow {
  const base = {
    id: text(row, 'id'), name: text(row, 'name'), turn: oneOf([0, 90, 180, 270] as const, row.turn, 'turn'),
  };
  if (row.picture_id === null) {
    return { ...base, picture: null, text: { body: text(row, 'body'), version: text(row, 'version') } };
  }
  const picture = {
    pictureId: text(row, 'picture_id'), widthPx: int(row, 'width_px'), heightPx: int(row, 'height_px'),
  };
  return { ...base, picture, text: null };
}

/** Newest first. */
export function readHandouts(sql: DatabaseSync): HandoutRow[] {
  return sql.prepare('SELECT * FROM handout ORDER BY created_at DESC, rowid DESC').all().map(toHandout);
}

function need(sql: DatabaseSync, id: string): HandoutRow {
  const row = sql.prepare('SELECT * FROM handout WHERE id = ?').get(id);
  if (!row) throw new Refused('unknown-handout');
  return toHandout(row);
}

function goodName(name: string): string {
  const clean = cleanName(name, INFO_LIMITS.handoutName);
  if (clean === null) throw new Refused('bad-name');
  return clean;
}
function goodBody(body: string): string {
  const clean = cleanText(body, INFO_LIMITS.handoutText);
  if (clean === null || clean.trim() === '') throw new Refused('bad-text');
  return clean;
}

/** Returns the id. */
export function addHandout(sql: DatabaseSync, handout: NewHandout): string {
  const name = goodName(handout.name);
  const body = 'body' in handout ? goodBody(handout.body) : null;
  const picture = 'picture' in handout ? handout.picture : null;
  const count = sql.prepare('SELECT count(*) AS n FROM handout').get()?.n;
  if (Number(count) >= INFO_LIMITS.handouts) throw new Refused('limit');
  const id = newId();
  sql.prepare(`INSERT INTO handout (id, campaign_id, created_at, name, picture_id, width_px, height_px, version, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, readCampaign(sql).id, new Date().toISOString(), name,
    picture?.pictureId ?? null, picture?.widthPx ?? null, picture?.heightPx ?? null, body === null ? null : newId(), body);
  return id;
}

/** The same text as saved is no conflict, so that an edit sent again after a lost answer is accepted. */
export function editHandout(sql: DatabaseSync, cmd: CommandOf<'handout.edit'>): void {
  const { text: saved } = need(sql, cmd.handoutId);
  const name = goodName(cmd.text);
  if ((saved === null) !== (cmd.body === null)) throw new Refused('not-allowed');
  if (saved !== null && cmd.body !== null) {
    const body = goodBody(cmd.body);
    if (body !== saved.body) {
      if (cmd.base !== saved.version) throw new Refused('stale');
      sql.prepare('UPDATE handout SET body = ?, version = ? WHERE id = ?').run(body, newId(), cmd.handoutId);
    }
  }
  sql.prepare('UPDATE handout SET name = ? WHERE id = ?').run(name, cmd.handoutId);
}

export function turnHandout(sql: DatabaseSync, id: string, turn: QuarterTurn): void {
  if (!need(sql, id).picture) throw new Refused('not-allowed');
  sql.prepare('UPDATE handout SET turn = ? WHERE id = ?').run(turn, id);
}

/** The picture files stay, because a backup may name them. */
export function deleteHandout(sql: DatabaseSync, id: string): void {
  need(sql, id);
  sql.prepare('DELETE FROM handout WHERE id = ?').run(id);
}
