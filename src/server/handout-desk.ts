/** The commands for handouts: the list, which is kept in memory too, and the one that is up. */
import type { DatabaseSync } from 'node:sqlite';
import { CODE_ID } from '../shared/protocol.ts';
import type { Command, ErrorCode, QrCode, Result } from '../shared/protocol.ts';
import { addHandout, deleteHandout, editHandout, readHandouts, turnHandout } from './campaign-handouts.ts';
import type { HandoutRow, NewHandout } from './campaign-handouts.ts';
import { newId } from './campaign.ts';
import type { Db } from './db.ts';
import type { Images } from './images.ts';
import { createShownHandout } from './shown-handout.ts';
import type { HandoutContent, ReadyHandout, ShownHandout } from './shown-handout.ts';
import { messageOf } from './store.ts';

export type HandoutCommand = Extract<Command, { name: `handout.${string}` }>;
export const isHandoutCommand = (cmd: Command): cmd is HandoutCommand => cmd.name.startsWith('handout.');

export interface HandoutDesk extends Pick<ShownHandout, 'up' | 'picture'> {
  run(cmd: HandoutCommand): Result | Promise<Result>;
  /** Returns the id. Throws SaveFailed or Refused. The caller sends the views. */
  add(handout: NewHandout): string;
  /** `list` changes with the rows. */
  all(): { list: string; rows: HandoutRow[] };
  /** Also ends a show that is still loading. False if none was up. */
  takeDown(): boolean;
  /** The code for phones is another one: puts it up again if it is up. The caller sends the views. */
  refreshCode(): void;
  /** Reads the rows of another database. */
  reload(): void;
  /** Reads the picture, so that `swap` need not wait. Shows nothing. */
  prepare(handoutId: string): Promise<ReadyHandout | ErrorCode>;
  /** As `swap` would put it up: how it is saved now. Null if it is gone. */
  renewed(handout: ReadyHandout | null): ReadyHandout | null;
  /**
   * Puts this one up instead of what is up, and returns that, also if it is the code. Null, or one that is
   * gone: nothing is up then. The same handout stays up as it is. The caller sends the views.
   */
  swap(next: ReadyHandout | null): ReadyHandout | null;
}

export interface HandoutDeskOptions {
  db: Pick<Db, 'change'>; images: Pick<Images, 'read'>;
  /** Table fit or the load test is open. */
  isBusy(): boolean;
  /** The code for phones. Null: no network. */
  code(): QrCode | null;
  /** Runs work that a restore must not begin during. */
  withJob<T>(work: () => Promise<T>): Promise<T>;
  /** Sends the views. */
  changed(): void;
  log(line: string): void;
}

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

export function createHandoutDesk(o: HandoutDeskOptions): HandoutDesk {
  const shown = createShownHandout();
  let rows = o.db.change(readHandouts);
  let list = newId();
  /** Rises with every show and hide, so that one which is still loading can tell that it is late. */
  let latest = 0;

  function save<T>(work: (sql: DatabaseSync) => T): T {
    const saved = o.db.change((sql) => ({ result: work(sql), rows: readHandouts(sql) }));
    rows = saved.rows;
    list = newId();
    return saved.result;
  }
  const byId = (id: string): HandoutRow | undefined => rows.find((row) => row.id === id);

  function takeDown(): boolean {
    latest += 1;
    return shown.takeDown();
  }

  async function readPicture(pictureId: string): Promise<Buffer | null> {
    try {
      return await o.images.read(pictureId, 'picture.jpg');
    } catch (error) {
      o.log(`The picture of a handout could not be read: ${messageOf(error)}`);
      return null;
    }
  }

  async function show(handoutId: string): Promise<Result> {
    if (o.isBusy()) return no('busy');
    const row = byId(handoutId);
    if (!row) return no('unknown-handout');
    latest += 1;
    const mine = latest;
    const { picture } = row;
    const jpeg = picture && (await o.withJob(() => readPicture(picture.pictureId)));
    // No `await` from here on.
    if (o.isBusy()) return no('busy');
    const now = byId(handoutId);
    if (mine !== latest || !now) return no('stale');
    const content = contentOf(now, jpeg);
    if (!content) return no('file-missing');
    shown.put(now, content);
    o.changed();
    return OK;
  }

  async function prepare(handoutId: string): Promise<ReadyHandout | ErrorCode> {
    const row = byId(handoutId);
    if (!row) return 'unknown-handout';
    const { picture } = row;
    const jpeg = picture && (await o.withJob(() => readPicture(picture.pictureId)));
    const content = contentOf(row, jpeg);
    return content ? { id: row.id, name: row.name, content } : 'file-missing';
  }

  function renewed(handout: ReadyHandout | null): ReadyHandout | null {
    if (!handout) return null;
    const { id, name, content } = handout;
    if (content.kind === 'code') {
      const code = o.code();
      return code && { id, name, content: { kind: 'code', code } };
    }
    const row = byId(id);
    const next = row && contentOf(row, content.kind === 'picture' ? content.jpeg : null);
    return next ? { id, name: row.name, content: next } : null;
  }

  function swap(next: ReadyHandout | null): ReadyHandout | null {
    latest += 1; // one that is still loading gives way
    const before = shown.now();
    const put = renewed(next);
    if (!put) shown.takeDown();
    else if (put.id !== before?.id) shown.put(put, put.content);
    return before;
  }

  /** Null: the picture could not be read. */
  function contentOf(row: HandoutRow, jpeg: Buffer | null): HandoutContent | null {
    if (row.text) return { kind: 'text', text: row.text.body };
    const { widthPx: w, heightPx: h } = row.picture;
    return jpeg && { kind: 'picture', w, h, turn: row.turn, jpeg };
  }

  function putCode(code: QrCode): void {
    shown.put({ id: CODE_ID, name: '' }, { kind: 'code', code });
  }
  function showCode(): Result {
    if (o.isBusy()) return no('busy');
    const code = o.code();
    if (!code) return no('no-network');
    latest += 1; // a picture that is still loading gives way
    putCode(code);
    o.changed();
    return OK;
  }

  function hide(handoutId: string): Result {
    const up = shown.up();
    if (up && up.id !== handoutId) return no('stale');
    if (takeDown()) o.changed();
    return OK;
  }

  return {
    up: shown.up, picture: shown.picture, takeDown, prepare, renewed, swap,
    all: () => ({ list, rows }),
    add: (handout) => save((sql) => addHandout(sql, handout)),
    refreshCode() {
      const code = shown.up()?.id === CODE_ID ? o.code() : null;
      if (code) putCode(code); // one that is still loading comes up after it
    },
    reload() {
      takeDown();
      save(() => undefined);
    },
    run(cmd) {
      switch (cmd.name) {
        case 'handout.show': return show(cmd.handoutId);
        case 'handout.hide': return hide(cmd.handoutId);
        case 'handout.code': return showCode();
        case 'handout.text': {
          const id = save((sql) => addHandout(sql, { name: cmd.text, body: cmd.body }));
          o.changed();
          return { ok: true, id };
        }
        case 'handout.edit': {
          save((sql) => editHandout(sql, cmd));
          const row = byId(cmd.handoutId);
          if (row) shown.update(row.id, { name: row.name, ...(row.text ? { text: row.text.body } : {}) });
          break;
        }
        case 'handout.turn':
          save((sql) => turnHandout(sql, cmd.handoutId, cmd.turn));
          shown.update(cmd.handoutId, { turn: cmd.turn });
          break;
        case 'handout.delete':
          save((sql) => deleteHandout(sql, cmd.handoutId));
          if (shown.up()?.id === cmd.handoutId) takeDown();
          break;
      }
      o.changed();
      return OK;
    },
  };
}
