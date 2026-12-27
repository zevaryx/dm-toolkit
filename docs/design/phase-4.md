# Phase 4 technical design: DM information

Figures marked (est.) are estimates. Behaviour marked (unproven) needs an early try on real devices.

## 1. Summary

The fight, hit points, notes and handouts are rows in `campaign.db`, changed by commands in one transaction each. The table is told three new things, each a named field: the last turn players could see, the word Bloodied, and the handout that is up. Notes and the handout list travel over HTTP, so views stay small. No new packages. What the screens say is in [phase-4-interface.md](phase-4-interface.md). Whole views, the role table and the leak rules stay as in [phase-2.md](phase-2.md) and [phase-3.md](phase-3.md).

## 2. Assumptions

- The fight, hit points, notes, modifiers and handouts belong to the campaign, so a restore brings them back as they were. Which handout is up and the undo of hit points are kept in memory only.
- The last turn shown is saved. In memory only, a missing mark after a restart would tell of a hidden turn.
- A group in **New fight** is what one row sends. A kind split into two rows makes two rolls.
- Lines without a token come after monsters in a tie.
- Changing a name, an initiative number, a maximum or temporary points: the later device wins, as with names today. Notes and handout texts never overwrite unseen.

**Changes to the interface design**
1. **A player in a hidden area or off the map gets the turn words only if players could already see that token under that name.** Otherwise it counts as hidden. A player token can stand for an ally still waiting in the dark, and the words would announce it. For the usual case, a known character who walks into the dark, nothing changes. Renaming starts this again.
2. **A mark whose creature was hidden comes back with it**, if no other visible turn came meanwhile. During the creature's own turn it must come back, so if it did not during a hidden turn, players could tell the two apart.
3. **Undo for several tokens** leaves those that were changed again since, and says which. Putting them back too would lose the newer change.
4. **Text handouts may get smaller than 1/36** at the table when a video appears, or when its font is wider than the DM's. The other choice is cut text.
5. **Add to fight** needs the fight's map open, since only its tokens are in the view. Otherwise it offers **Open map**. **Add a line** always works.

## 3. Components

| File | Job | State | Package |
|---|---|---|---|
| `src/shared/protocol.ts`, `parse.ts` | Types, roles, validation, `cleanText` | changed | A |
| `src/shared/hit-points.ts` | Pure hit point rules | new | A |
| `src/shared/handout-box.ts` | Where a handout lies, for table and preview | new | A |
| `src/server/fight.ts` | Pure fight rules, no SQL | new | A |
| `src/server/campaign-fight.ts` | Fight rows, rolls, the turn players see | new | A |
| `src/server/campaign-hp.ts` | Hit point rows and undo | new | A |
| `src/server/campaign-notes.ts`, `campaign-handouts.ts` | Their rows | new | A |
| `src/server/shown-handout.ts` | The handout that is up, its address | new | A |
| `src/server/notes-http.ts`, `handouts-http.ts` | Their routes | new | A |
| `src/server/{schema,db,campaign,campaign-maps,campaign-tokens,campaign-check,session,setup,table-feed,views,images,image-job,pictures-http,http,app}.ts` | Wiring, version 4 | changed | A |
| `src/web/common/fit-text.ts` | Largest letters that fit a box | new | B |
| `src/web/table/{turn,handout}.ts` and existing files | Arrowheads, words, handout layer | new, changed | B |
| `src/web/dm/{fight-panel,fight-new,fight-order,turn-strip,hp-sheet,several,sheet}.ts` | Fight and hit points | new | C1 |
| `src/web/dm/{note-sheet,notes,handouts,handout-edit,handout-bar}.ts` | Notes and handouts | new | C2 |

Reading of fight, hit points and note versions is in `campaign.ts`; the `campaign-*.ts` files hold the changes, as now.

## 4. Storage

**Schema, version 4**
```sql
ALTER TABLE campaign ADD COLUMN show_bloodied INTEGER NOT NULL DEFAULT 0;
ALTER TABLE token ADD COLUMN hp_max INTEGER CHECK (hp_max BETWEEN 1 AND 999);
ALTER TABLE token ADD COLUMN hp_now INTEGER
  CHECK ((hp_now IS NULL) = (hp_max IS NULL) AND hp_now BETWEEN 0 AND hp_max);
ALTER TABLE token ADD COLUMN hp_temp INTEGER NOT NULL DEFAULT 0 CHECK (hp_temp BETWEEN 0 AND 999);
ALTER TABLE token ADD COLUMN modifier INTEGER NOT NULL DEFAULT 0 CHECK (modifier BETWEEN -10 AND 20);
ALTER TABLE token ADD COLUMN known INTEGER NOT NULL DEFAULT 0;   -- a player whom players could see under this name
CREATE TABLE fight_entry (
  id TEXT PRIMARY KEY, token_id TEXT UNIQUE REFERENCES token(id), name TEXT,
  score INTEGER CHECK (score BETWEEN -20 AND 99),     -- null: no number yet
  out INTEGER NOT NULL DEFAULT 0, place INTEGER NOT NULL UNIQUE,
  CHECK ((token_id IS NULL) <> (name IS NULL))
) STRICT;
CREATE TABLE fight (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL UNIQUE REFERENCES campaign(id),
  map_id TEXT NOT NULL REFERENCES map(id),
  round INTEGER NOT NULL DEFAULT 0 CHECK (round >= 0),  -- 0: order made, not started
  turn_id TEXT REFERENCES fight_entry(id),              -- null: not started, or everyone is out
  shown_id TEXT REFERENCES fight_entry(id)              -- the last turn players could see
) STRICT;
CREATE TABLE note (
  token_id TEXT UNIQUE REFERENCES token(id) ON DELETE CASCADE,
  map_id TEXT UNIQUE REFERENCES map(id) ON DELETE CASCADE,
  version TEXT NOT NULL, body TEXT NOT NULL,
  CHECK ((token_id IS NULL) <> (map_id IS NULL))
) STRICT;
CREATE TABLE handout (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, name TEXT NOT NULL, turn INTEGER NOT NULL DEFAULT 0 CHECK (turn IN (0,90,180,270)),
  picture_id TEXT, width_px INTEGER, height_px INTEGER, version TEXT, body TEXT,
  CHECK ((picture_id IS NULL) = (width_px IS NULL) AND (picture_id IS NULL) = (height_px IS NULL)),
  CHECK ((picture_id IS NULL) <> (body IS NULL)), CHECK ((body IS NULL) = (version IS NULL))
) STRICT;
```

- **Existing data** gets no fight, hit points or notes, and Bloodied off. The `before-update` backup is made as always.
- **The fight's references do not cascade, as a guard.** `deleteToken` removes the entry first and `deleteMap` ends a fight on that map first, in the same transaction. Code that forgets it fails loudly.
- **State is read after every command**, so it never selects `note.body` or any handout.
- **Picture files.** Handouts share `data/pictures`. `filesInUse()` adds `handout.picture_id` where that table exists, so the sweep keeps files that the live data or any backup names. `isLivePicture` also looks in `handout`.
- **Restore** takes the handout down before it starts, and clears the undo of hit points. A missing handout picture does not refuse it, unlike a map's; the list says `missing`.
- **`checkCampaign`** adds: the new ids and versions (22 characters); at most 200 entries, places 0 to n-1; monsters of the fight on its map; no entries without a fight; round 0 has no turn; `turn_id` and `shown_id` not out, and `shown_id` with a token; ranges, names, lengths; at most 200 handouts.

## 5. Protocol

```ts
export interface Hp { now: number; max: number; temp: number }
export type HpAction = 'damage' | 'heal' | 'temp' | 'max';
/** The newest change to one token. `fromTemp`: the part of the damage that temporary points took. */
export interface HpChange { id: string; what: HpAction; amount: number; half: boolean; fromTemp: number }
export type QuarterTurn = 0 | 90 | 180 | 270;

export interface Turn { round: number; entryId: string }
export interface FightEntry {
  id: string; name: string; score: number | null; out: boolean;
  /** Null for a line without a token. */
  token: null | {
    id: string; kind: TokenKind; art: string; conditions: Condition[];
    hp: Hp | null; lastHpChange: HpChange | null; note: string | null;
    /** Why players do not see it at the table now. Null: they do. */
    unseen: null | 'not-shown' | 'hidden-area' | 'off-map' | 'other-map';
  };
}
export interface DmFight {
  id: string; mapId: string; round: number;            // 0: not started
  turnId: string | null; entries: FightEntry[];        // in order, with those that are out
  /** The entry whose turn the table shows. */
  shownId: string | null;
}
export type HandoutState = 'loading' | 'shown' | 'failed';
export interface DmHandouts {
  list: string;                                        // changes when GET /api/handouts would answer differently
  up: { id: string; name: string; state: HandoutState | 'waiting' } | null;   // waiting: no table
}
export interface HandoutInfo {                         // from GET /api/handouts
  id: string; name: string; turn: QuarterTurn;
  picture: { thumbUrl: string; pictureUrl: string; widthPx: number; heightPx: number; missing: boolean } | null;
  text: { body: string; version: string } | null;
}
export type TableTurn = { tokenId: string } | { name: string };          // name: a known player out of sight
export type TableHandout =
  | { id: string; kind: 'picture'; w: number; h: number; turn: QuarterTurn }   // GET /handout/<id>
  | { id: string; kind: 'text'; text: string };
export const INFO_LIMITS = {
  entries: 200, line: 40, minScore: -20, maxScore: 99, minModifier: -10, maxModifier: 20, hp: 999, targets: 200,
  note: 5000, handouts: 200, handoutName: 60, handoutText: 600,
} as const;
```

| Type | Gains |
|---|---|
| `DmToken` | `hp: Hp \| null; lastHpChange: HpChange \| null; modifier: number; note: string \| null` (the note's version) |
| `MapSummary` | `note: string \| null` |
| `DmView` | `fight: DmFight \| null; handouts: DmHandouts` |
| `DmView.campaign` | `showBloodied: boolean` |
| `TableToken` | `bloodied: boolean`, always false while the setting is off |
| `TableView` | `turn: TableTurn \| null; handout: TableHandout \| null` |
| `TableStatus` | `handout: { id: string; state: HandoutState } \| null` |

All new commands have role `['dm']`. Except `fight.make` and `fight.add`, they work whichever map the sender has open.

| Command | Rule |
|---|---|
| `{ name: 'fight.make'; mapId: string; groups: FightGroup[]; lines: FightLine[] }` | A fight exists: `stale`. Nobody: `not-allowed` |
| `{ name: 'fight.add'; fightId: string; groups; lines }` | Tokens of the fight's map, not yet in it; else `unknown-token` or `stale` |
| `{ name: 'fight.start'; fightId: string }` | Started already: ok. Everyone out: `not-allowed` |
| `{ name: 'fight.next'; seen: Turn }`, `fight.previous` | `stale` unless `seen` is the turn now |
| `{ name: 'fight.score'; entryId: string; score: number }` | Moves only this entry |
| `{ name: 'fight.move'; entryId: string; beforeId: string \| null }` | Null: to the end. A place, not a step, so a repeated press does no harm |
| `{ name: 'fight.out'; entryId: string; out: boolean }` | Take out, bring back |
| `{ name: 'fight.end'; fightId: string }` | No fight: ok. Another one: `stale` |
| `{ name: 'hp.change'; what: HpAction; amount: number; targets: { id: string; half: boolean }[] }` | 1 to 200, no repeats. `half` for damage only. Amount 1 to 999, `temp` from 0. Result `id` is the change. Tokens without hit points are left out, except for `max`; if all are, `no-hp`. An unknown token: nothing changes |
| `{ name: 'hp.undo'; changeId: string }` | Result `count` is how many were put back; none: `stale` |
| `{ name: 'campaign.bloodied'; shown: boolean }` | |
| `{ name: 'handout.text'; text: string; body: string }` | Adds a text handout named `text`. Result `id` |
| `{ name: 'handout.edit'; handoutId: string; text: string; body: string \| null; base: string \| null }` | `body` and `base` are null for a picture. `stale` if `base` is not the saved version, unless `body` is the saved text |
| `{ name: 'handout.turn'; handoutId: string; turn: QuarterTurn }` | Pictures only. The final value, not a step |
| `{ name: 'handout.show'; handoutId: string }` | Also for **Try again**. `busy` during fit or the load test |
| `{ name: 'handout.hide'; handoutId: string }` | `stale` if another is up; ok if none is |
| `{ name: 'handout.delete'; handoutId: string }` | Takes it down too |

```ts
/** Monsters without a score are rolled once for the group; players then have no number yet. */
export interface FightGroup { tokenIds: string[]; score: number | null; modifier: number | null }   // null: leave it
export interface FightLine { text: string; score: number }
```
`token.add` gains `hp: number | null`. An entry that is gone gives `stale`. New errors: `no-fight`, `no-hp`, `unknown-handout`, `bad-text`. Reused: `stale`, `limit`, `not-allowed`, `unknown-token`, `file-missing`, `bad-name`, `busy`.

**Message size.** A DM may send 16 KB (a table 4 KB). The largest new command is a change to 200 tokens, about 10 KB. A handout text is at most about 3 KB. A note can reach 20 KB, so it goes over HTTP.

**View size.** 20 entries add about 6 KB. At worst, 200 tokens and 200 entries add about 100 KB (est.), against a limit of 1 MB.

```ts
// parse.ts. Null if it is not text or too long, counted in code points
export function cleanText(v: unknown, max: number): string | null;
```
Line ends become `\n`; tabs stay; other control characters and lone surrogates are removed; the end is trimmed. Vector: `"a\r\nb\tc\u0000  "` gives `"a\nb\tc"`.

## 6. Server interfaces

```ts
// fight.ts: pure. Refusals throw Refused. The same object comes back when nothing changes.
export interface Entry {
  id: string; tokenId: string | null; name: string | null; score: number | null; out: boolean;
  rank: 0 | 1 | 2;                                     // player, monster, line. Read from the token, not saved
}
export interface Fight {
  id: string; mapId: string; round: number; turnId: string | null; shownId: string | null; entries: readonly Entry[];
}
export function inOrder(entries: readonly Entry[]): Entry[];     // for a new fight. Stable
export function insert(fight: Fight, entries: readonly Entry[]): Fight;
export function start(fight: Fight): Fight;
export function next(fight: Fight, seen: Turn): Fight;
export function previous(fight: Fight, seen: Turn): Fight;
export function setScore(fight: Fight, entryId: string, score: number): Fight;
export function moveBefore(fight: Fight, entryId: string, beforeId: string | null): Fight;
export function setOut(fight: Fight, entryId: string, out: boolean): Fight;
export function removeToken(fight: Fight, tokenId: string): Fight;                  // the token is deleted

// campaign-fight.ts: inside a transaction. `roll` gives 1 to 20: crypto.randomInt, or a test's own
export function makeFight(sql: DatabaseSync, cmd: CommandOf<'fight.make'>, roll: () => number): void;
export function addToFight(sql: DatabaseSync, cmd: CommandOf<'fight.add'>, roll: () => number): void;
export function changeFight(sql: DatabaseSync, change: (fight: Fight) => Fight | null): void;   // null ends it
/** Section 7. Returns the state with what it saved. */
export function keepTableTurn(sql: DatabaseSync, state: CampaignState): CampaignState;
export function tableTurn(state: CampaignState): { tokenId: string } | { name: string } | null;  // private id

// shared/hit-points.ts
export function changeHp(hp: Hp | null, what: HpAction, amount: number, half: boolean): { hp: Hp; fromTemp: number } | null;
export function isBloodied(hp: Hp | null): boolean;                                  // now * 2 <= max

// campaign-hp.ts
export function changeTokens(sql: DatabaseSync, cmd: CommandOf<'hp.change'>): HpStep[];
export interface HpStep { tokenId: string; before: Hp | null; change: Omit<HpChange, 'id'> }
export interface HpHistory {                           // one change per token
  add(steps: readonly HpStep[]): string;               // after the commit
  last(tokenId: string): HpChange | null;
  /** The tokens for which this is still the newest change, with what they had. */
  toUndo(changeId: string): { tokenId: string; before: Hp | null }[];
  drop(tokenIds: readonly string[]): void; clear(): void;
}

// campaign-notes.ts
export type NotePlace = { kind: 'token' | 'map'; id: string };
export interface NoteText { version: string | null; text: string }                    // no note: null and ''
export function readNote(sql: DatabaseSync, at: NotePlace): NoteText | null;          // null: no such token or map
/** Writes only if `base` is the saved version. The same text as saved counts as saved. */
export function saveNote(sql: DatabaseSync, at: NotePlace, text: string, base: string | null):
  { saved: true; version: string | null } | { saved: false; now: NoteText };

// campaign-handouts.ts
export type NewHandout = { name: string } & ({ picture: PreparedPicture } | { body: string });
export function readHandouts(sql: DatabaseSync): HandoutRow[];                        // newest first
export function addHandout(sql: DatabaseSync, handout: NewHandout): string;
// editHandout, turnHandout, deleteHandout(sql, ...): void, as the commands

// shown-handout.ts: memory only, synchronous
export type HandoutContent =
  | { kind: 'text'; text: string } | { kind: 'picture'; w: number; h: number; turn: QuarterTurn; jpeg: Buffer };
export interface ShownHandout {
  put(handout: { id: string; name: string }, content: HandoutContent): void;         // always a new address
  update(handoutId: string, change: { name?: string; text?: string; turn?: QuarterTurn }): void;   // same address
  takeDown(): boolean;                                                                // false if none was up
  up(): { id: string; name: string; view: TableHandout } | null;
  picture(address: string): Buffer | null;                                            // null for unknown and dead alike
}

// images.ts
prepare(file: string, signal?: AbortSignal, use?: 'map' | 'handout'): Promise<PreparedPicture>;   // default map
has(pictureId: string): Promise<boolean>;

// setup.ts: `failed` if any table says so, else `loading` if any does, else `shown`. Null without a table
handoutState(address: string): HandoutState | null;

// session.ts gains. All throw Refused('busy') during a restore
note(at: NotePlace): NoteText | null;
saveNote(at: NotePlace, text: string, base: string | null): ReturnType<typeof saveNote>;
handouts(): { list: string; rows: HandoutRow[] }; addHandout(handout: NewHandout): string; canAddHandout(): boolean;
handoutPicture(address: string): Buffer | null;
```

**Fight rules**
- **First order:** score, highest first, no number last; then players, monsters, lines; then the order of the Tokens tab.
- **Never sorted again.** A new or re-scored entry goes before the first entry that would come after it by that rule, else to the end. All others stay where they are.
- **The turn stays with its entry**, wherever it moves. Out entries keep their place and are passed over.
- **Taking out or deleting the current one** starts the next one, with a new round if it was the last. With nobody left there is no turn, and the round stays. Whoever is then brought back or added first gets the turn.
- `previous` is `not-allowed` in round 1 if nobody still in the fight comes before.

Vectors. Lair (line) 20, Kira (player) 15, Goblin 1 and 2 (monsters) 15, Tom (player) without a number. Each row starts from the made order.

| Step | Result |
|---|---|
| Make | Lair, Kira, Goblin 1, Goblin 2, Tom |
| Tom gets 15 | Lair, Kira, Tom, Goblin 1, Goblin 2 |
| Goblin 2 before Kira, then Wolf (monster) 17 added | Lair, Wolf, Goblin 2, Kira, Goblin 1, Tom |
| Start, `next`, and `next` again with the first `seen` | Lair; Kira; `stale` |
| `next` from Tom, round 1; then `previous` | Lair, round 2; Tom, round 1 |
| Kira out in her turn, then back | Goblin 1; Kira in her old place, turn still Goblin 1 |
| Tom out in his turn, round 1 | Lair, round 2 |
| Lair out, `previous` from Kira, round 1 | `not-allowed` |
| Goblin 1 deleted in its turn | Goblin 2 |
| All out in round 3, then Goblin 1 back | No turn; Goblin 1, round 3 |

Hit point vectors, as now/max/temp:

| From | Change | Result |
|---|---|---|
| 12/12/5 | damage 8 | 9/12/0, `fromTemp` 5 |
| 20/30/0 | damage 7, half | 17/30/0 |
| 4/30/0 | damage 9 | 0/30/0 |
| 25/30/2 | heal 10 | 30/30/2 |
| 20/30/5 | temp 3 | 20/30/3 |
| none | max 12; damage 3 | 12/12/0; left out |
| 20/30/5 | max 15; max 40 | 15/15/5; 20/40/5 |
| Bloodied | 15/30, 15/31, 0/8 | yes |
| Bloodied | 16/31, 1/1, none | no |

**Showing a handout.** The session reads the file or text first, as a job, so a restore cannot begin meanwhile. Then, without another `await`, it checks that the handout still exists, that fit and the load test are closed, and that no later show or hide came. If so it calls `put`, else it answers `stale` or `busy`. The bytes stay in memory while it is up, so an address dies in the same step as the hide. `setup.onOpen` and a restore call `takeDown`.

## 7. The turn players see

**State:** `fight.shown_id`. An entry **can be shown** if its token is visible at the table (`isVisible`, on the table's map), or if it is a player, `shown` and `known`. What the table gets depends only on the entry in `shown_id`:

| That entry's token | `TableView.turn` |
|---|---|
| Visible at the table | `{ tokenId }`, its public id. The page makes the words from the label |
| A player that is `shown` and `known`, but in the dark or not on this map | `{ name }`. The same for both reasons. A player set to **Hidden from players** gives `null`, even if known |
| Anything else, or no entry | `null` |

**One place.** The session's `store.change` calls `keepTableTurn` after every transaction, inside it:
1. Players visible at the table become `known`, but only while at least one table is connected. `tableJoined` runs the same step before that table's first view. It writes only if a value changes, a failed save does not refuse the table, and it is skipped during a restore. `token.edit` clears `known` when the name changes.
2. If the entry with the turn can be shown, `shown_id` becomes that entry. Otherwise it stays.

So reveal, hide, move, table map, grid and restore need no code of their own, and none can be forgotten. The feed compares whole table views, so when nothing changed there is no message and no new `rev`.

| Event | What the table gets |
|---|---|
| Next or Previous to a hidden creature, a line, or a player not known | Nothing at all |
| Next or Previous to one that can be shown | The mark moves |
| Order made; start with a hidden one first | Nothing, so not even that a fight began |
| The one with the turn is revealed or moves into sight | Token and mark in one view |
| The marked one is hidden | Token and mark go. Known players in the dark keep the words |
| It comes back before another visible turn | Token, under a new public id, and mark in one view, whoever has the turn |
| Another map at the table | Worked out again by the table above. Going back brings the mark back |
| A hidden one is taken out, brought back or deleted | Nothing, unless the turn passes to one that can be shown |
| The marked one is taken out or deleted **in its own turn** | The mark moves to the next one, or goes if that one cannot be shown |
| The same **during a hidden turn** | `shown_id` becomes null, and the mark goes. One message, caused by the DM's act on a creature players see. Nothing follows until the next visible turn, also if it is brought back |
| Fight ended, or its map deleted | The mark goes, if there was one |
| Restart | The same as before |

**Accepted, as the interface says:** a mark that goes and is not replaced means a hidden turn or the end of the fight. The two give the same bytes, and the leak test proves it. Also accepted: the order in which visible creatures act, and that a long wait may be a hidden turn. "Known" means the token could be seen at the table, even if the light did not reach it.

### What a table client can learn

| It gets | It does not get |
|---|---|
| Whose visible turn it was last, by public id or known player's name | Order, numbers, round, entries, lines, that a fight runs before a visible turn |
| `bloodied` of visible tokens while the setting is on | Numbers, that a token has hit points, changes that do not cross half |
| A handout while it is up: random address, size, turn, pixels or text | Names, ids, how many there are, metadata, the original |
| Nothing about notes | That notes exist |

## 8. HTTP

The request guard checks `Origin` only for POST. **Every write here is therefore a POST**, never PUT or DELETE.

| Route | Behaviour |
|---|---|
| `GET /api/notes/<token\|map>/<id>` | DM only. `{ version, text }`, `no-store` |
| `POST` to the same | `{ text, base }`, at most 24 KB. 200 `{ version }`; 400 `bad-text`; 401 `signed-out`; 404 `gone`; 409 `{ error: 'changed', version, text }`; 413; 503 `busy`; 507 `save-failed` |
| `GET /api/handouts` | DM only. `{ list, handouts: HandoutInfo[] }`, `no-store` |
| `POST /api/handouts?name=` | Raw picture, checks and answers as for `/api/maps`, at most 200. 200 `{ handoutId }` |
| `GET /handout/<address>` | No sign-in. JPEG from memory. Dead, unknown and text addresses give the same 404 as tiles |

- Strangers and unknown ids get the plain 404 on the DM's GET routes. No GET has a side effect.
- **A version** is a new random 22-character id at every save. After a restore an old version still means exactly that text, which a counter would not. An empty note deletes the row, and its version is null.
- **`list`** is a random id, new at every start, handout change and restore.
- **Order of checks on a write:** `isDm()` before the body is read and before any lookup (401), and again right before the save, as uploads do.
- `http.ts` exports its body reader with the size as a parameter. Join keeps 1 KB.
- **`/handout/*` headers:** exactly `image/jpeg`, `nosniff`, `no-store`, `Cross-Origin-Resource-Policy: same-origin`, no ETag, no name. The page CSP needs no change.

**Pictures.** Same upload code, child process, type check and limits as maps. `autoOrient` applies the EXIF direction before resizing, and the new JPEG carries no metadata, so no place or date. For `use: 'handout'` two things differ: the longest side of `picture.jpg` is 1920, since 4096 px would cost a Pi about 64 MB to decode (est.), and transparent parts become white, since dark writing on a clear background would vanish on black. File names and sweep stay the same. The original is kept, private, as for maps.

## 9. Two DM devices

| Case | Result |
|---|---|
| Both press Next at once | One step. The second gets `stale` and sees the new turn |
| One presses Next or Previous within 1000 ms after the other did | `stale`, since the press was most likely meant for the turn before. Counted from the last step that Next or Previous made, in memory only. The device that made that step is not held up |
| Both deal damage to one token | Both count |
| Undo after a newer change to some of the tokens | Those stay, the others go back |
| Both type in one note | The second gets 409 with the other text and chooses. **Keep mine** saves on the new version |
| Answer to a note or a handout's text lost, sent again | The same text counts as saved, so there is no false conflict |
| A takes down X as B shows Y | `stale`, Y stays |
| Both make a fight | The second gets `stale` and sees the first |
| Answer to a command lost | Never sent again by itself. The next view shows whether it counted |

## 10. Table page

```ts
// shared/handout-box.ts: CSS px, 40 free at the screen's edges and beside the video
export interface Box { left: number; top: number; w: number; h: number }
export function pictureBox(screen: Size, picture: Size, turn: QuarterTurn, corner: ScreenCorner | null): Box;  // as it lies
export function textBoxes(screen: Size, corner: ScreenCorner | null): { upper: Box; lower: Box };               // 40 apart
export const minLetterPx = (screen: Size): number => screen.h / 36;
// web/common/fit-text.ts: the largest whole size up to 96 at which the text fits. Never below 8
export function fitText(host: HTMLElement, text: string, box: Pick<Box, 'w' | 'h'>): number;
// web/table/handout.ts
export interface HandoutLayer {
  update(handout: TableHandout | null, corner: ScreenCorner | null, canShow: boolean): void;
  status(): TableStatus['handout'];
  isUp(): boolean;                                     // it covers the map now
}
```

**Turn**
- **Arrowheads:** one element, `#turn-mark`, over the tokens in the map layer, moved like a token. A new turn moves it and draws no token again. White with a black edge, at least 14 px at every scale, no animation.
- **Words:** `#turn-top` (turned) and `#turn-bottom` (upright), 40 px, no pointer events. Hidden while a message shows, a handout covers the map, or fit or the load test runs. They use the messages' rules for keeping clear of the video.
- **Bloodied** is the first word of the conditions line, counted like a condition. It adds no dashed ring.
- A change of turn or Bloodied never ends a hold.

**Handout**
- **Layer:** `#handout`, fixed, black, flat to the screen, outside the warped board, under the messages, **Start session**, `Reconnecting…` and the video. While it is up the board is `visibility: hidden` but goes on updating, so a hide still blacks out squares at once.
- **Clear of the video.** It uses the `VIDEO` size behind `videoArea`, in CSS pixels, since both lie flat to the screen. There are two free rectangles: beside the video, and above or below it. The one that shows the picture larger wins; beside wins a tie and for texts. A video that fades out still counts.

| Screen 1920 x 1080 | Left, top, w, h |
|---|---|
| Picture 1600 x 900, no video | 71.1, 40, 1777.8, 1000 |
| The same, video bottom right | 40, 127.1, 1468, 825.75 |
| The same, turned 90, video bottom right | 492.75, 40, 562.5, 1000 |
| Text, no video | upper 40, 40, 1840, 480; lower 40, 560, 1840, 480 |
| Text, video bottom left | upper 412, 40, 1468, 480; lower 412, 560, 1468, 480 |

- **Text:** `textContent` only, `pre-wrap`, `dir="auto"`, twice, the upper one turned. One size for both.
- **Loading.** `fetch`, a `blob:` address, `img.decode()`, then the layer changes in one step. Until then, and if it fails, the table keeps what it showed before, the last handout too. **Take down removes everything at once.** A new turn, text or box for the same address needs no loading.
- **Load order.** The board keeps at most 5 tile requests instead of 6, so one of the browser's 6 connections is free for the handout.
- **State:** `loading`; `shown` once the layer is visible; `failed` after a 404 (no retry for that address) or a network error (again every 3 s). It goes out with `table.status` at once. The server drops states for other addresses and stores nothing of them. Any device on the network can send a state, so it decides only what the DM reads. It calls `changed('soon')` only if the combined state changes, at most once per 250 ms in total, with the last state always delivered, and it never runs `updateTable`.
- **Held tokens:** a handout that appears ends the hold with no message, and nothing can be picked up while it is up.

## 11. DM page

```ts
// context.ts: Tab gains 'fight', after 'tokens'
openHitPoints(tokenIds: readonly string[], halfIds?: readonly string[]): void;
openNote(at: NotePlace): void;
// sheet.ts: a dialog from the bottom on a phone, the panel's content on a laptop. One at a time
export function openSheet(o: { title: string; content: HTMLElement; onClose(): void }): { close(): void; setTitle(text: string): void };
// Panels and parts
export function createFightPanel(host: HTMLElement, ctx: DmContext): void;
export function createTurnStrip(host: HTMLElement, ctx: DmContext): void;
export function createHpSheet(ctx: DmContext): { open(tokenIds: readonly string[], halfIds: readonly string[]): void };
export function createSeveral(ctx: DmContext, back: () => void): { element: HTMLElement; shown(): void };
export function createNoteSheet(ctx: DmContext): { open(at: NotePlace): void };
export function createHandouts(ctx: DmContext): { element: HTMLElement; shown(): void };
export function createHandoutBar(host: HTMLElement, ctx: DmContext): void;
// notes.ts
export function noteText(at: NotePlace, version: string): Promise<string | null>;     // kept in memory by version
export function saveNote(at: NotePlace, text: string, base: string | null): Promise<
  { kind: 'saved'; version: string | null } | { kind: 'changed'; version: string | null; text: string } | { kind: 'gone' | 'failed' }>;
```
- **First lines of a note.** The fight list calls `noteText` for the current entry only, and token details for the open token. A version always means the same text, so it is fetched once. Nothing is shown until it is there.
- **Saving a note.** One save at a time, 1 s after typing stops. The next uses the version just returned. Failures are tried again every 3 s, and at once when the connection returns, which also gives up a save that still hangs. The browser may hold up to six connections that died with the network, so the first six tries after that are given up after 1 s instead of 10 s. A text that is too long is not tried again until it is changed. After a 401 nothing is sent until the DM has signed in again. `beforeunload` warns while something is unsaved.
- **Result messages** come from the new view: every token whose `lastHpChange.id` is the result's `id` was changed, the rest were left out.
- **Preview** uses `pictureBox`, `textBoxes` and `fitText` for the table's screen, else the saved fit's, else 1920 x 1080, with the corner of a video at the table. `Too long to read` appears if `fitText` gives less than `minLetterPx`, and then **Add** and **Save** are off.
- **A handout's unsaved text and name** stay in memory by handout until they are saved, and `beforeunload` warns about them too.
- **Signing out** forgets notes, drafts and cached texts, and loads the page again. When a sign-in only expires, the drafts stay.
- **The handout list** is fetched when `handouts.list` changes and the list is on screen, one request at a time.

## 12. Work packages

**First commit, by A, so that all can start.** Typecheck and all existing tests must pass.
- `protocol.ts`, `parse.ts` with every new command, `shared/hit-points.ts`, `shared/handout-box.ts` with its vectors.
- Empty values for every new view field; new commands answer `not-allowed`; `hp: null` and `handout: null` wherever `token.add` and a table status are built, in tests too.
- Hosts, tab, buttons and icons in both `index.html` files; stubs with the signatures above and their calls in `main.ts`, `map.ts`, `tokens-panel.ts` and `maps-panel.ts`; error texts; empty `fight.css` and `handouts.css`. `sheet.ts` is finished here, since C1 and C2 both need it.

After that no file has two owners:

| Package | Owns | Tests |
|---|---|---|
| **A. Server and shared** | `src/shared/*`, `src/server/*`, `README.md`, `test/e2e/dm-client.ts` | `test/server/*`, `test/unit/{parse,hit-points,handout-box}.test.ts` |
| **B. Table page** | `src/web/table/*`, `src/web/common/*` | `test/e2e/table-info.test.ts`, existing `table*.test.ts` |
| **C1. Fight, hit points** | Its new files, `src/web/dm/{tokens-panel,map,tools,main,context,panel-ui}.ts`, `index.html`, `style.css`, `fight.css` | `test/e2e/dm-fight.test.ts`, existing `dm.test.ts`, `dm-map.test.ts` |
| **C2. Notes, handouts** | Its new files, `src/web/dm/{maps-panel,upload,campaign-panel,setup,fit,table-tool}.ts`, `handouts.css`, `panels.css` | `test/e2e/dm-notes.test.ts`, `dm-handouts.test.ts`, existing `dm-panels.test.ts` |

B, C1 and C2 need only the first commit to start, and A's server for their end-to-end tests. C2's preview needs B's `fitText`; until then the stub returns `minLetterPx`. C1 is the largest.

### Automated checks

| Goal | Check |
|---|---|
| Fight | All vectors. Property test: after random steps no entry is lost, only the named one moved, and the turn is never out. Two devices press Next at once: one step. One roll for each group, modifier remembered |
| Hit points | All vectors; 200 tokens in one change; undo in full, in part, after a deletion, cleared by restore |
| Notes | 409 returns the other text and writes nothing. 5,000 four-byte characters saved, 5,001 refused. Wrong `Origin` refused. Save on an old version after a restore |
| Handouts | JPEGs turned by EXIF, a clear PNG on white, 1920 px, no metadata; every upload error; abort halfway leaves no file; hide during show |
| Files, update | A deleted handout's picture stays while a backup names it. Restore with it missing. Versions 1 to 3 update, nothing else changes |
| Nothing lost | The kill -9 test adds `fight.next`, `hp.change` and note saves |
| Table page | Nothing overlaps the video in any corner; a hold survives a turn and ends with a handout; a failed handout leaves the old one; take down removes both |
| Speed | Turn change and take down within 250 ms, handout within 1 s, on a 200 x 200 map with 100 tokens |

**Leak test.** Both campaigns run the same visible fight with typed numbers. The busy one also has hidden creatures and lines, so its DM presses Next more often. As before, the records must be equal byte for byte, including the number of messages.

| Secret | Step added |
|---|---|
| Hidden turn | Order made; start with a hidden one first; Next and Previous through hidden creatures, lines and an unknown player, singly and in a row; in play, fit and load test |
| Reveal and hide | The marked token is hidden and shown again, in its own turn (quiet) and in a hidden one (busy) |
| Player in the dark | Kira in a hidden area (quiet) or off the map (busy): the same words. She is moved about there: nothing |
| **Marked one taken out in a hidden turn** | Quiet: the fight ends. Busy: Rat 1 is taken out while a hidden creature has the turn, and later turns are hidden. One equal message in both. Then both go on with Kira's turn, quiet in a new fight. The same with deleting it |
| Hidden ones out, back, deleted | With and without the turn |
| Table map | To a map without the marked token and back, during a hidden turn |
| Hit points | Every change on hidden tokens; on a visible one without crossing half; crossing it with the setting off |
| Notes, handouts | Marker words; handouts added, edited, turned and deleted without being shown |
| A shown handout | Same pixels, other name and EXIF text. Its address afterwards, the DM's ids and random ids all give the tile 404 |
| More tables | A second table that connects and one that reconnects during a hidden turn: their first view equals the connected table's, `rev` included |
| Not known | A known player set to hidden while marked; a rename in the dark; a player placed in the light with no table connected, then moved into the dark |
| Restart | A separate test: stop and start during a hidden turn. The views before and after are equal but for ids |

By hand: a Pi 4 with a handout over a large map, photos from an iPhone and an Android phone, reading a text from both long sides.

## 13. Risks and trade-offs

- **`keepTableTurn` runs after every change.** A write that goes round the session's store would break it, so none may.
- **`known` is one more hidden rule for the DM.** The fight list says what the table shows, so a missing turn is at least visible there. To drop it, treat every unseen player as hidden.
- **Fonts differ** between the DM's device and the table, so the preview is close, not exact (unproven).
- **Memory on a Pi 4** with a handout over the map canvas is (unproven). If slow, use 1600 px.
- **Notes save every second while typing**, each with a disk flush and a view to every DM. If that is felt on a slow disk, wait 2 s.
- **A sheet, a strip and a taller action bar** in one release touch most of the phone layout. Try C1 on a 320 px phone early.

**Security review:** the note and handout routes (sign-in, `Origin`, sizes), the handout address, untrusted pictures through the new `use` option, text shown as text only, `{ name }` in the turn, and the leak test.

**Room for later.** Phase 5 adds a role and its own view; nothing here reaches a role that is not named. Phase 6 can fill `hp_max` and `modifier` when it adds a token.

**Cut:** undo of hit points after a restart; more than one undo per token; a history of the fight; note texts in views; handout texts through the notes route; a saved handout that is up; a second size of each handout picture; partial updates; drafts that survive a reload.
