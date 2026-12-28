/** The commands for phones and for the table that may move, saving both, and the code that phones scan. */
import type { Command, DmPhones, ErrorCode, QrCode, Result, TableScreen } from '../shared/protocol.ts';
import { encodeQr } from '../shared/qr.ts';
import { Refused } from './campaign.ts';
import type { Actor } from './campaign.ts';
import { createPhones, newPhoneKey } from './phones.ts';
import type { Phones, PhonesOptions } from './phones.ts';
import type { Urgency } from './setup.ts';
import type { PhonesFile, Store } from './store.ts';
import { createTablePass } from './table-pass.ts';
import type { TablePass } from './table-pass.ts';

const TIDY_MS = 60_000;
const MAX_ASK_LINES_PER_MINUTE = 5;

type PhoneName = Extract<Command['name'],
  `phone.${string}` | 'table.allow' | 'player.ask' | 'player.cancel' | 'player.release'>;
export type PhoneCommand = Extract<Command, { name: PhoneName }>;
export const isPhoneCommand = (cmd: Command): cmd is PhoneCommand =>
  cmd.name.startsWith('phone.') || cmd.name === 'table.allow' ||
  (cmd.name.startsWith('player.') && cmd.name !== 'player.move');

export interface PhoneDesk extends Pick<Phones,
  'admit' | 'check' | 'isKnown' | 'isApproved' | 'joined' | 'left' | 'tokenOf' | 'guest' | 'forgetSeen'> {
  pass: Pick<TablePass, 'joined' | 'left' | 'mayMove' | 'isAllowed'>;
  /** It waits for an answer. */
  hasAsked(phoneId: string): boolean;
  run(actor: Actor, cmd: PhoneCommand): Result | Promise<Result>;
  /** As in Phones, and saves what is left. The caller sends the views. */
  tidy(): boolean;
  /** Null: no network. */
  code(): QrCode | null;
  dmPart(): DmPhones;
  tables(): TableScreen[];
  onChange(listener: (urgency: Urgency) => void): void;
  close(): void;
}

export interface PhoneDeskOptions extends Omit<PhonesOptions, 'saved' | 'seen'> {
  saved: PhonesFile | null;
  store: Pick<Store, 'savePhonesNow' | 'savePhonesSoon'>;
  /** This computer's, the best one first. */
  addresses: readonly string[];
  /** Of the plain HTTP server. */
  port(): number;
  /** Runs work that a restore must not begin during. */
  withJob<T>(work: () => Promise<T>): Promise<T>;
  /** The code is another one. Called before onChange. */
  codeChanged(): void;
  log(line: string): void;
}

const OK: Result = { ok: true };
const no = (error: ErrorCode): Result => ({ ok: false, error });

export function createPhoneDesk(o: PhoneDeskOptions): PhoneDesk {
  const phones = createPhones({
    saved: o.saved?.phones ?? [], seen: o.saved?.seen ?? false, key: o.key, now: o.now, characters: o.characters,
  });
  const pass = createTablePass(o.saved?.table ?? null);
  const listeners: ((urgency: Urgency) => void)[] = [];
  let key = o.key;
  let address = 0;
  /** The last one, by its text. */
  let drawn: { text: string; qr: QrCode } | null = null;
  let linesSince = -Infinity;
  let lines = 0;

  function changed(urgency: Urgency): void {
    for (const listener of listeners) listener(urgency);
  }
  const file = (): PhonesFile => ({ version: 1, ...pass.part(), seen: phones.hasSeen(), phones: phones.records() });
  const saveSoon = (): void => o.store.savePhonesSoon(file);

  function code(): QrCode | null {
    const host = o.addresses[address];
    if (host === undefined) return null;
    const text = `http://${host}:${o.port()}/play#${key}`;
    if (drawn?.text !== text) drawn = { text, qr: encodeQr(text) };
    return drawn.qr;
  }

  /** Phones that keep asking must not flood the terminal. */
  function logAsked(): void {
    if (o.now() - linesSince >= 60_000) {
      linesSince = o.now();
      lines = 0;
    }
    lines += 1;
    if (lines <= MAX_ASK_LINES_PER_MINUTE) o.log('A phone asks to join.');
  }

  /** What gives a right is on disk before it counts. `commit` may throw Refused. */
  async function save(next: () => PhonesFile, commit: () => void, giveUp: () => void): Promise<Result> {
    try {
      await o.withJob(() => o.store.savePhonesNow(next, commit));
      return OK;
    } catch (error) {
      if (error instanceof Refused) {
        saveSoon(); // the file has what was refused
        return no(error.code);
      }
      giveUp(); // the store has told the cause
      return no('save-failed');
    } finally {
      changed('now');
    }
  }

  function approve(requestId: string, replaces: string | null): Promise<Result> {
    const approval = phones.approve(requestId, replaces);
    return save(() => ({ ...file(), phones: approval.records() }), approval.commit, approval.giveUp);
  }

  function allow(tableId: string): Result | Promise<Result> {
    const hash = pass.hashOf(tableId);
    if (hash === undefined) return no('stale');
    if (hash === null) return no('not-allowed');
    return save(() => ({ ...file(), table: hash }), () => pass.set(hash), () => undefined);
  }

  /** For the DM. What takes a right away counts at once. */
  function done(): Result {
    saveSoon();
    changed('now');
    return OK;
  }

  function newCode(): Result {
    key = newPhoneKey();
    phones.newKey(key);
    o.codeChanged();
    changed('now');
    return OK;
  }

  function setAddress(index: number): Result {
    if (index >= o.addresses.length) return no('stale');
    if (index === address) return OK;
    address = index;
    o.codeChanged();
    changed('now');
    return OK;
  }

  function tidy(): boolean {
    const wasSeen = phones.hasSeen();
    const isChanged = phones.tidy();
    if (isChanged || phones.hasSeen() !== wasSeen) saveSoon();
    return isChanged;
  }
  const timer = setInterval(() => {
    if (tidy()) changed('soon');
  }, TIDY_MS).unref();

  return {
    admit: phones.admit, check: phones.check, isKnown: phones.isKnown, isApproved: phones.isApproved,
    joined: phones.joined, left: phones.left, tokenOf: phones.tokenOf, guest: phones.guest,
    forgetSeen() {
      phones.forgetSeen();
      saveSoon();
    },
    hasAsked: (phoneId) => phones.guest(phoneId).asked !== null,
    pass, tidy, code,
    run({ clientId }, cmd) {
      switch (cmd.name) {
        // A phone can cause these at will. Its own view goes out with the answer.
        case 'player.ask': {
          const before = phones.guest(clientId).asked;
          phones.ask(clientId, cmd.characterId);
          if (!before) logAsked();
          changed('soon');
          return OK;
        }
        case 'player.cancel':
          phones.cancel(clientId);
          changed('soon');
          return OK;
        case 'player.release':
          if (!phones.isApproved(clientId)) return OK;
          phones.release(clientId);
          saveSoon();
          changed('soon');
          return OK;
        case 'phone.approve': return approve(cmd.requestId, cmd.replaces);
        case 'phone.refuse':
          phones.refuse(cmd.requestId);
          changed('now');
          return OK;
        case 'phone.remove':
          phones.remove(cmd.phoneId);
          return done();
        case 'phone.address': return setAddress(cmd.index);
        case 'phone.newCode': return newCode();
        case 'table.allow': return allow(cmd.tableId);
      }
    },
    dmPart() {
      const qr = code();
      return { ...phones.dmPart(), code: qr && { qr, address, addresses: o.addresses.length } };
    },
    tables: pass.screens,
    onChange: (listener) => void listeners.push(listener),
    close: () => clearInterval(timer),
  };
}
