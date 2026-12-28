/** The commands for a player's details and portrait. */
import type { DatabaseSync } from 'node:sqlite';
import { withMaxHp } from '../shared/character.ts';
import type { CharacterDetails } from '../shared/character.ts';
import type { Command, CommandOf, DmCharacter, NewPlayer, Result } from '../shared/protocol.ts';
import { readTokenInfo, Refused } from './campaign.ts';
import type { Actor, AddPart, CampaignState, CampaignStore, TokenInfo } from './campaign.ts';
import type { NewPortraits } from './character-http.ts';
import type { Portraits } from './portraits.ts';
import { int, intOrNull, text, textOrNull } from './rows.ts';
import type { Row } from './rows.ts';

export type CharacterCommand = Extract<Command, { name: 'character.save' | 'token.portrait' }>;

export interface CharacterDesk {
  /** Throws Refused or SaveFailed. */
  run(actor: Actor, cmd: CharacterCommand): Result | Promise<Result>;
  /** What `token.add` writes for a player. Throws Refused. */
  addPart(player: NewPlayer): Promise<AddPart>;
  /** Called after every change: lets go of the portraits that no player has, and tries again those that are missing. */
  look(): void;
}

export interface CharacterDeskOptions {
  store: CampaignStore; portraits: Portraits; newPortraits: NewPortraits;
  state(): CampaignState;
  /** The map this DM has open. Throws Refused. */
  openMap(actor: Actor): string;
  /** Its last change of hit points can no longer be undone. */
  forgetHpChange(tokenId: string): void;
  /** Runs work that a restore must not begin during. */
  withJob<T>(work: () => Promise<T>): Promise<T>;
  /** Sends the views. */
  changed(): void;
}

function toCharacter(row: Row): DmCharacter {
  return {
    tokenId: text(row, 'token_id'), modifier: int(row, 'modifier'), updatedAt: text(row, 'updated_at'),
    fullName: textOrNull(row, 'full_name'), classLevel: textOrNull(row, 'class_level'), speed: textOrNull(row, 'speed'),
    ac: intOrNull(row, 'ac'), passive: intOrNull(row, 'passive'),
    abilities: {
      str: intOrNull(row, 'str'), dex: intOrNull(row, 'dex'), con: intOrNull(row, 'con'),
      int: intOrNull(row, 'int'), wis: intOrNull(row, 'wis'), cha: intOrNull(row, 'cha'),
    },
  };
}

/** Players with details, in the order of the Tokens tab. Read after every change. */
export function readCharacters(sql: DatabaseSync): DmCharacter[] {
  return sql.prepare(`SELECT character.*, token.modifier FROM character
    JOIN token ON token.id = character.token_id ORDER BY token.rowid`).all().map(toCharacter);
}

/** On whatever map the player stands, or on none, since a fight goes on without the open map. */
function knownPlayer(sql: DatabaseSync, tokenId: string): TokenInfo {
  const token = readTokenInfo(sql, tokenId);
  if (!token) throw new Refused('unknown-token');
  if (token.kind !== 'player') throw new Refused('not-allowed');
  return token;
}

function saveDetails(sql: DatabaseSync, tokenId: string, details: CharacterDetails): void {
  const { fullName, classLevel, speed, ac, passive, abilities: { str, dex, con, int: mind, wis, cha } } = details;
  sql.prepare(`INSERT OR REPLACE INTO character
    (token_id, updated_at, full_name, class_level, speed, ac, passive, str, dex, con, int, wis, cha)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tokenId, new Date().toISOString(), fullName, classLevel, speed, ac, passive, str, dex, con, mind, wis, cha);
}

function saveModifier(sql: DatabaseSync, tokenId: string, modifier: number): void {
  sql.prepare('UPDATE token SET modifier = ? WHERE id = ?').run(modifier, tokenId);
}

/** Edit and Update alike. True if the hit points changed. */
function saveCharacter(sql: DatabaseSync, { tokenId, details, modifier, hp }: CommandOf<'character.save'>): boolean {
  const before = knownPlayer(sql, tokenId).hp;
  if (hp && (before?.max ?? null) !== hp.seen) throw new Refused('stale');
  saveDetails(sql, tokenId, details);
  saveModifier(sql, tokenId, modifier);
  if (!hp || hp.max === hp.seen) return false;
  const after = withMaxHp(before, hp.max);
  sql.prepare('UPDATE token SET hp_max = ?, hp_now = ?, hp_temp = ? WHERE id = ?')
    .run(after?.max ?? null, after?.now ?? null, after?.temp ?? 0, tokenId);
  return true;
}

export function createCharacterDesk(o: CharacterDeskOptions): CharacterDesk {
  /** Being read for a player who does not have them yet. */
  const coming = new Set<string>();
  const sync = (): Promise<boolean> =>
    o.portraits.sync([...o.state().players.flatMap(({ portraitId }) => portraitId ?? []), ...coming]);

  /** So that the first view with it has its address. */
  async function load(portraitId: string): Promise<void> {
    if (!o.newPortraits.has(portraitId)) throw new Refused('unknown-portrait');
    coming.add(portraitId);
    try {
      await sync();
    } finally {
      coming.delete(portraitId);
    }
  }
  /** Asked again right before the commit: each is accepted once. */
  function stillNew(portraitId: string | null): void {
    if (portraitId !== null && !o.newPortraits.has(portraitId)) throw new Refused('unknown-portrait');
  }

  async function setPortrait({ tokenId, portraitId, art }: CommandOf<'token.portrait'>): Promise<Result> {
    if (portraitId !== null) await load(portraitId);
    o.store.change((sql) => {
      knownPlayer(sql, tokenId);
      stillNew(portraitId);
      sql.prepare('UPDATE token SET portrait_id = ?, art = ? WHERE id = ?').run(portraitId, art, tokenId);
    });
    if (portraitId !== null) o.newPortraits.use(portraitId);
    o.changed();
    return { ok: true };
  }

  return {
    run(_actor, cmd) {
      if (cmd.name === 'token.portrait') return o.withJob(() => setPortrait(cmd));
      if (o.store.change((sql) => saveCharacter(sql, cmd))) o.forgetHpChange(cmd.tokenId);
      o.changed();
      return { ok: true };
    },
    async addPart({ details, modifier, portraitId }) {
      if (portraitId !== null) await load(portraitId);
      return {
        write(sql, tokenIds) {
          stillNew(portraitId);
          for (const id of tokenIds) {
            if (details) saveDetails(sql, id, details);
            saveModifier(sql, id, modifier);
            if (portraitId !== null) sql.prepare('UPDATE token SET portrait_id = ? WHERE id = ?').run(portraitId, id);
          }
        },
        saved() {
          if (portraitId !== null) o.newPortraits.use(portraitId);
        },
      };
    },
    // Mostly there is nothing to read. A portrait that could not be read before, or had no room, may come now.
    look: () => void sync().then((isNew) => {
      if (isNew) o.changed();
    }),
  };
}
