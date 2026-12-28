# Phase 6 technical design: Rules and session prep

Figures marked (est.) are estimates. Behaviour marked (unproven) needs an early try.

## 1. Summary

The rules are two committed JSON files, one per edition, which the server hands to the DM page entry by entry. Monsters keep a reference to an entry, players gain a row of details and a portrait, and a scene is a row that points to a map, sounds and a handout. A campaign file is JSON rows followed by the original pictures and sounds. An import builds a fresh database from them and swaps it in the way a restore does. What the screens say is in [phase-6-interface.md](phase-6-interface.md). Whole views, the role table, the turn rules and the leak rules stay as in [phase-2.md](phase-2.md) to [phase-5.md](phase-5.md).

There are no new npm packages.

## 2. Assumptions

- "The same monsters" are the monster tokens on the same map whose private name is equal without its number at the end: `Goblin 1`, `Goblin 2`.
- **Use this** changes only the stat block. Hit points and modifier stay, since a fight may be using them.
- Initiative stays in `token.modifier` and maximum hit points in `token.hp_max`, for players too. Each number has one place.
- A scene start and its Undo live in memory. After a restart there is no `Now` and no Undo.
- The checksums in a campaign file find damage, not tampering. So every value is checked as if a stranger had sent it.

**Changes to the interface design.** Where the two differ, this list counts.
1. **Export is one step.** **Export campaign** starts the download at once, because the file is sent while it is read. `Making the file…`, `Ready`, **Cancel**, the hour, and the messages about space and failure are dropped. The browser shows the progress. If it fails there, the DM presses again.
2. **Maps without a picture are not exported**, since such a map could not be opened anywhere: `2 maps have no picture any more and are not in the file.` Other missing pictures use the words of the interface.
3. **An export over 2 GB is off:** `The campaign is 2.3 GB. A file can hold 2 GB. Delete maps you no longer need.` So is one with more players than a file can hold, which only an older campaign has: `This campaign has 104 players. A file can hold 100. Delete some first.`
4. **A portrait is placed first and uploaded after Use this.** `Uploading… 40%` stands below the round window. The picture is cut once and nothing is left over after **Cancel**.
5. **The PDF is on disk while it is read**, in `data/tmp` like every upload, and is deleted before the answer is sent. The hint `The PDF is not kept.` stays true.
6. **The optional link is left out.** The PDF alone was chosen (2026-12-28). `CharacterDraft` (section 5) is the place where a link would join.
7. **Undo is off while the table view is locked**, if it would change the table's map (`started.undoMovesTable`): `Unlock the table view first.`
8. **Forms follow other devices.** Edit of a character and of a scene takes over what another device or a restore changed, except where the DM typed. In a scene that was touched: `This scene was changed on another device. Save replaces that.` Deleted meanwhile: `This scene was deleted. Save adds it again.`
9. **Signing out asks** when the form for a scene or a new player has something in it: `The scene or player that is not saved yet will be lost.`

## 3. Components

| File | Job | State | Package |
|---|---|---|---|
| `src/shared/protocol.ts`, `parse.ts` | Views, commands, limits, `artUrl` | changed | A |
| `src/shared/rules.ts` | Types of the rules, search, the two credits | new | A types, R |
| `src/shared/character.ts` | Draft, details, limits, class to starter picture | new | A |
| `src/server/schema.ts` | Version 5 | changed | A |
| `src/server/{session,app,views,campaign,rows}.ts` | Wiring, empty values | changed | A |
| `assets/make-rules.ts` | Developer only: raw files to rules files | new | R |
| `assets/rules/{2014,2024}.json` | The rules | new | R |
| `src/server/{rules,rules-http}.ts` | Load, index, entry; routes | new | R |
| `src/server/pdf.ts` | Bytes of a PDF to form fields. Pure | new | P |
| `src/server/{sheet-reader,sheet-worker}.ts` | Fields to draft; runs both in a child process | new | P |
| `src/server/{characters,character-http}.ts` | `character.save`, `token.portrait`; the two uploads | new | P |
| `src/server/portraits.ts` | Portraits for table and phones, with addresses | new | P |
| `src/server/{images,image-job,table-feed,phones}.ts` | Portrait job; art in views | changed | P |
| `src/server/{scenes,scene-desk}.ts` | Rows and commands; start and undo | new | S |
| `src/server/{sound-desk,handout-desk,shown-handout,campaign-tokens,campaign-maps}.ts` | Mix, swap, placing | changed | S |
| `src/server/{campaign-file,campaign-export,campaign-import}.ts` | Format; writing; reading and replacing | new | F |
| `src/server/{db,backup-files,campaign-check}.ts` | Shared swap, new reason, new checks | changed | F |
| `src/web/dm/{rules,rules-entry,add-monster}.ts`, `rules.css` | Rules screens, stat block, monster form | new | R |
| `src/web/dm/{map,hp-sheet,tokens-panel}.ts` | Buttons and rows | changed | R |
| `src/web/dm/{character,portrait,add-player}.ts`, `character.css` | Character screens, player form | new | P |
| `src/web/common/art.ts` | Portraits on demand | changed | P |
| `src/web/dm/{scenes,scene-form}.ts`, `scenes.css`, `maps-panel.ts` | Scenes | new, changed | S |
| `src/web/dm/campaign-file.ts`, `campaign-panel.ts` | Export and import; restore question | new, changed | F |

`http.ts`, `auth.ts`, `store.ts`, `tiles.ts`, `package.json` and `src/web/dm/setup.ts` change only if there is no other way.

## 4. Storage

```sql
-- version 5
ALTER TABLE token ADD COLUMN rules_edition TEXT CHECK (rules_edition IN ('2014','2024'));
ALTER TABLE token ADD COLUMN rules_id TEXT
  CHECK ((rules_id IS NULL) = (rules_edition IS NULL) AND (rules_id IS NULL OR kind = 'monster'));
ALTER TABLE token ADD COLUMN portrait_id TEXT CHECK (portrait_id IS NULL OR kind = 'player');
CREATE TABLE character (
  token_id TEXT PRIMARY KEY REFERENCES token(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL, full_name TEXT, class_level TEXT, speed TEXT,
  ac INTEGER CHECK (ac BETWEEN 1 AND 50), passive INTEGER CHECK (passive BETWEEN 1 AND 50),
  str INTEGER CHECK (str BETWEEN 1 AND 30), dex INTEGER CHECK (dex BETWEEN 1 AND 30),
  con INTEGER CHECK (con BETWEEN 1 AND 30), int INTEGER CHECK (int BETWEEN 1 AND 30),
  wis INTEGER CHECK (wis BETWEEN 1 AND 30), cha INTEGER CHECK (cha BETWEEN 1 AND 30)
) STRICT;
CREATE TABLE scene (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  name TEXT NOT NULL, place INTEGER NOT NULL UNIQUE,
  map_id TEXT REFERENCES map(id) ON DELETE SET NULL,
  handout_id TEXT REFERENCES handout(id) ON DELETE SET NULL,
  music_id TEXT, ambience TEXT NOT NULL DEFAULT '[]',        -- sound ids, no foreign key
  music_volume INTEGER CHECK (music_volume BETWEEN 0 AND 100),
  ambience_volume INTEGER CHECK (ambience_volume BETWEEN 0 AND 100),  -- both null: leave the sound as it is
  CHECK ((music_volume IS NULL) = (ambience_volume IS NULL)),
  CHECK (music_volume IS NOT NULL OR (music_id IS NULL AND ambience = '[]'))
) STRICT;
```

- `token.art` stays a starter picture, also with a portrait. It is what shows when the portrait is missing.
- **Scenes have no foreign key to `sound`**, because a restore empties and refills that table. An id that is not in the library, or is in another group, is left out when the view is built, and counted.
- A portrait is `pictures/<id>/picture.jpg` alone, 384 px square, without the original.
- `filesInUse` also reads `token.portrait_id` where the column exists, in the live database and in every backup. Sweeps still run only at the start, so an uploaded portrait that nobody used goes then.
- Older databases and backups migrate as always, after a `before-update` backup.

**`checkCampaign` is split:**

```ts
/** Everything that needs no file. Also run on an import before its files are unpacked. */
export function checkRows(sql: DatabaseSync): void;
export function checkFiles(sql: DatabaseSync, dataDir: string): ...;    // as now
export function checkCampaign(sql: DatabaseSync, dataDir: string): ...; // both
```

`checkRows` gains: `rules_id` matches `RULES_ID`; `portrait_id`, `scene.id` and the sound ids of a scene are 22-character ids; texts of characters and scenes are clean and within their limits; at most 100 scenes, with places 0 to n-1; at most 6 ambience sounds, none twice. A missing portrait, or a rules id that the app does not know, does not stop a restore.

**Backups and restore.** Characters, scenes, portrait ids and stat blocks are in the database, so they go with every backup. The restore question's words name characters and scenes too. The reason `before-import` joins `BACKUP_NAME`, `BackupInfo.reason` and the page's `REASONS`. `--restore latest` may choose it, and still skips `before-restore`.

## 5. Protocol

```ts
// LIMITS gains
scenes: 100, sceneName: 60, sceneAmbience: 6, pdfBytes: 20 MB, campaignFileBytes: 2 * 1024 ** 3,
classLevel: 60, speed: 40, fullName: 100
export const RULES_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

export interface RulesRef { edition: '2014' | '2024'; id: string }

/** A starter id, or the path of a portrait. The only function that makes a picture address from `art`. */
export function artUrl(art: string): string;   // has '/': '/' + art, else '/art/' + art + '.svg'

// character.ts
export interface Abilities { str: number | null; dex: number | null; con: number | null;
  int: number | null; wis: number | null; cha: number | null }
export interface CharacterDetails {
  fullName: string | null; classLevel: string | null; ac: number | null; speed: string | null;
  passive: number | null; abilities: Abilities;
}
/** What a source could find. Null: not found. A later source fills the same type. */
export interface CharacterDraft extends CharacterDetails { maxHp: number | null; initiative: number | null }

// DM view
DmToken      += { rules: RulesRef | null; portrait: 'none' | 'ok' | 'missing' }
FightEntry.token += { rules: RulesRef | null; modifier: number }
MapSummary   += { players: string[]; monsters: number; monstersShown: number }   // who is on it
DmView       += { characters: DmCharacter[]; scenes: DmScenes; importing: { importId: string; percent: number; cancelled: boolean } | null;
  campaignKey: string }   // another one after a restore or import, so that the page does not call a map deleted
export interface DmCharacter extends CharacterDetails { tokenId: string; modifier: number; updatedAt: string }
export interface SceneSound { musicId: string | null; ambienceIds: string[]; musicVolume: number; ambienceVolume: number }
export interface DmScene { id: string; name: string; mapId: string | null; handoutId: string | null;
  sound: SceneSound | null; missingSounds: number }
export interface DmScenes { list: DmScene[];
  started: { id: string; sceneId: string; name: string; at: string; canUndo: boolean; undoMovesTable: boolean } | null }

// Result, ok, gains
start?: { cameAlong: string[]; hidden: string[]; tooBig: string[]; noRoom: string[];
  sound: 'unchanged' | 'changed' | ErrorCode; missingSounds: number; handoutMissing: boolean }
undo?: { sound: 'unchanged' | 'changed' | ErrorCode; missingSounds: number }
```

Table and phone types do not change. Their `art` can now be `portrait/<address>`. For the DM it can be `pictures/<id>/picture.jpg`.

**Commands**, all for the DM only:

| Command | Rules and errors |
|---|---|
| `token.add {…as now, rules: RulesRef or null, player: {details: CharacterDetails or null, modifier, portraitId or null} or null}` | `rules` only for a monster, `player` only for a player, else the parser refuses. The server takes the modifier from the entry. `unknown-rules`, `unknown-portrait` |
| `token.rules {tokenId, rules: RulesRef}` | Sets it for the same monsters on the open map; `count` in the result. `unknown-token`, `not-allowed` for a player, `unknown-rules` |
| `token.portrait {tokenId, portraitId or null, art}` | Portrait, or a starter picture with null. Player only. `unknown-portrait` |
| `character.save {tokenId, details, modifier, hp: {seen: number or null, max: number or null} or null}` | Edit and Update alike. `hp` null: hit points untouched. `stale` if `hp_max` is not `seen` |
| `scene.add {name, mapId, handoutId, sound}`, `scene.edit {sceneId, …the same}` | `limit`, `bad-name`, `unknown-map`, `unknown-handout`, `unknown-sound`, `two-videos` |
| `scene.move {sceneId, beforeId or null}` | null: to the end. `unknown-scene` |
| `scene.delete {sceneId}` | `unknown-scene` |
| `scene.start {sceneId, leaveFight: fightId or null}` | Section 8 |
| `scene.undo {startId}` | `stale` when it can no longer be undone; `table-locked`, `busy` |
| `campaign.import {importId}` | Section 9. `unknown-import`, `table-locked`, `busy`, `no-space`, `backup-failed`, `import-failed` |
| `campaign.import-forget {importId}` | Removes the waiting file. Always ok |

Existing error codes are reused where they fit. All are refused with `busy` while a restore or an import runs. The page merges the ticked rows of an update into the details it already has, so the server knows one command only. `fullName` is filled by an update only while it is null.

**Hit points in `character.save`,** decided on the server:
- No maximum before: `now = max`. New maximum null: hit points are removed.
- `now` is 0: it stays 0. Higher maximum: `now += max - seen`. Lower: `now = min(now, max)`.
- Temporary points stay. The token's Undo for hit points is dropped, since it would bring back a number of the old maximum.

## 6. Rules

**File**, one per edition: `{"version":1,"edition":"2024","entries":[` with one entry per line, so that a diff can be read. About 2 MB each (est.).

```ts
export type RulesKind = 'monster' | 'spell' | 'condition' | 'item';
export type Inline = string | { b: Inline[] } | { i: Inline[] } | { to: string; text: string };  // to: an entry id
export type Block =
  | { h: string }                                              // a heading inside the entry
  | { p: Inline[] }
  | { list: Inline[][] }
  | { table: { name: string; head: Inline[][]; rows: Inline[][][] } };
export interface RulesEntry {
  id: string; kind: RulesKind; name: string;
  line: string;                                                // 'Monster · Challenge 1/4'
  facts: [label: string, value: Inline[]][];                   // spell: casting time, range …; monster: skills, senses …
  body: Block[];
  monster?: {
    kind: string;                                              // 'Small Fey, Chaotic Neutral'
    ac: string; hp: number; dice: string; speed: string;
    initiative: number; abilities: [number, number, number, number, number, number];
    size: TokenSize; art: string;                              // for the form: largest size, starter picture
  };
}
export interface RulesIndex { edition: '2014' | '2024'; rows: [id: string, name: string, kind: RulesKind, line: string][] }

export function searchRules(rows: RulesIndex['rows'], typed: string, kind: RulesKind | null): RulesIndex['rows'];
export const RULES_CREDITS: { edition: string; text: string; links: string[] }[];
```

`rules-entry.ts` has one function that turns blocks into elements with `createElement` and `textContent`. Nothing in the format is HTML, and links are ids only.

- **Search** compares in lower case without accents and apostrophes. Order: the name begins with it, a word does, it is inside; then by name.
- **Ids** are `m-`, `s-`, `c-`, `i-` and the part of the raw key after `_`: `srd-2024_goblin-warrior` becomes `m-goblin-warrior`. A condition has the same id in both editions, `c-prone`. A test keeps a list of all released ids (`test/data/rules-ids.txt`) and fails when one is gone.
- **Server:** a file is read at the first request for its edition and kept in memory. A broken or missing file gives 503 and the page says `The rules did not load.` The rest of the app runs.
- **Page:** the index is kept until the page is reloaded, entries in a `Map` without a limit. The list of a token's edition that is not the campaign's loads when needed.

**`assets/make-rules.ts <folder with raw files>`** is run by hand and never by the app or the build. It:
- reads creatures, spells, magic items, items, weapons, armor and conditions. Of a condition's `descriptions` it takes the document of the edition. The `rules` files are not used.
- turns the Markdown in use (bold, italic, lists, `|` tables, `\r\n`) into blocks. It stops at anything it does not know, so nothing is dropped silently.
- makes links where a condition's name stands before `condition`, and where a whole italic text or an item of a spell list is the name of a spell.
- leaves out `armor_detail: "natural armor"` in 2024, folds magic items whose text is the same into one entry with its variants in a fact, and joins weapon and armor numbers to their items.
- chooses the picture from the monster's type and name.
- stops when a target of a link, a size or a picture does not exist, when initiative is outside -10 to 20, or hit points are outside 1 to 999.

The raw files come from the public Open5e API (`api.open5e.com/v2`), documents `srd-2024` and `srd-2014`. The official PDFs are used once, by hand: compare the counts per kind and 20 entries per edition.

## 7. Characters and portraits

**Reading a PDF.** We use an own reader. The export is plain: ordinary objects, fields as widgets with `/T` and `/V`. A general PDF library would bring far more code that meets a stranger's file. About 300 lines (est.).

```ts
// pdf.ts
export class PdfRefused extends Error { reason: 'not-a-pdf' | 'damaged' }
/** Field name, trimmed, to its value. The first field of a name wins. */
export function readFields(file: Uint8Array): Map<string, string>;
// sheet-reader.ts
export function toDraft(fields: Map<string, string>): CharacterDraft | null;   // null: not such a sheet
/** Runs both in a worker thread, one at a time. */
export function readSheet(path: string, signal: AbortSignal): Promise<CharacterDraft>;
```

- **Way:** scan once for `n g obj`, without trusting the cross-reference table. Parse dictionaries, names, numbers, arrays, references, literal and hex strings. Also open object streams, only with `FlateDecode` and no predictor. Text is PDFDocEncoding, or UTF-16BE with its mark. `/Encrypt` counts as damaged. Nothing else is decoded, no script or link is followed.
- **Limits:** 20 MB, 50,000 objects, 16 levels, 4 references in a row, 5,000 fields, 2,000 characters per value, 20 MB unpacked in all (`maxOutputLength`). Each byte is visited a fixed number of times. The worker has 256 MB and 5 s, then it is ended: `damaged`. That a worker starts a `.ts` file as the server does is (unproven); the other way is a child process as in `image-job.ts`.
- **Fields:** `CharacterName`, `CLASS  LEVEL` (runs of spaces count as one), `MaxHP`, `AC`, `Speed`, `Init`, `Passive1`, and the pairs `STR`/`STRmod` to `CHA`/`CHamod`, compared without case. In a pair, the value with a sign is the modifier and the one without, from 1 to 30, the score. If neither has a sign, the score is the one for which `floor((score - 10) / 2)` gives the other. Otherwise null.
- `--`, empty, or a number outside its limits is null. Texts go through `cleanText`.
- It is a D&D Beyond character if there is a `CharacterName` field and at least four of the others.

**Portrait.** `images.prepare` gains `use: 'portrait'` and a square in fractions of the upright picture. The same child process, limits and timeout apply. It writes a new JPEG, so nothing of the old file survives. Ids that were uploaded but not used are held in memory by `character-http.ts`; only those are accepted, once.

```ts
// portraits.ts
export interface Portraits {
  /** Reads what is new, forgets what no player has. Call after the start, a change of portrait and a restore. */
  sync(pictureIds: string[]): Promise<void>;
  /** 'portrait/<22 characters>', or null when missing or not read yet. */
  artFor(pictureId: string): string | null;
  state(pictureId: string): 'ok' | 'missing';
  get(address: string): Buffer | null;
  forgetAll(): void;                                           // restore, import: all addresses die
}
```

- **At most as many portraits as player tokens, about 40 KB each (est.)**, so all stay in memory and `GET` never touches the disk.
- An address is random, belongs to one picture, and lasts until the picture is gone or the app stops. It is given only where the table or a phone already gets that player's token or name: visible tokens, the pick list, the phone's own character.
- `characters()` for phones gets a function for `art`, so that `phones.ts` knows nothing about pictures. The DM's view uses the DM path, others the address, and a missing one falls back to the starter picture.
- `common/art.ts` fetches a portrait when it is first drawn, shows the starter circle without a picture until then, and drops it when no view names it any more.

## 8. Scenes

```ts
// scene-desk.ts
export interface SceneDesk {
  start(actor: DmActor, sceneId: string, leaveFight: string | null): Promise<Result>;
  undo(actor: DmActor, startId: string): Result;
  started(): DmScenes['started'];
  /** Called after every change: forgets the start when the table's map is another one or its scene is gone. */
  look(): void;
  forget(): void;                                              // restore, import
}
// sound-desk.ts gains
export interface Mix { music: PlayingSound | null; ambience: PlayingSound[]; volumes: { music: number; ambience: number } }
snapshot(): Mix;                                               // with the positions
mix(actor: DmActor, wanted: SceneSound | Mix): { sound: 'changed' | ErrorCode; missing: number };
// handout-desk.ts gains
prepare(handoutId: string): Promise<ReadyHandout | ErrorCode>;  // reads the picture, as a job
swap(next: ReadyHandout | null): ReadyHandout | null;           // synchronous; returns what was shown, also the code
// campaign-tokens.ts gains
bringPlayers(sql, state, mapId, tokenIds): { placed: string[]; hidden: string[]; tooBig: string[]; noRoom: string[] };
```

**Start:**
1. Check: `unknown-scene`; `unknown-map`; `no-grid`; `busy` during table fit, the load test, or another start; `table-locked` unless its map is already at the table; `fight-running` with the fight's id if a started fight's map is at the table, would leave it, and `leaveFight` is not that id.
2. `prepare` the handout. Missing: go on without it, `handoutMissing`.
3. **From here without `await`.** Check step 1 again. Remember the table's map, this device's open map, the shown handout and `snapshot()`.
4. One `store.change`: the table's map, and `bringPlayers`. If it fails, nothing has changed (`save-failed`).
5. `swap` the handout, `presence.open` for this device, forget the old start and keep the new one (but see below for the same scene again).
6. `mix`. Then one view goes to everybody.

**Who comes along:** player tokens on the table's map before the start that have no place on the scene's map. If no player token was on that map, all player tokens. They are placed shown ones first, then in the order of the Tokens tab, as many as fit. The start square is beside a player who is there, else the middle of the table view, and the nearest free revealed square is taken before a hidden one.

**`known`.** `keepTableTurn` marks players as known when somebody can see the map. If only phones are connected and the scene's handout will cover the map, nobody sees it in step 4. So `store.change` takes `{ covered: true }`, which makes `isSeen` false for phones. When the handout goes, `changed()` runs `look()` as now. In the opposite case, a handout that is taken down by the start, the same `look()` marks them.

**The fight** is not touched. On another map it behaves as [phase-4.md](phase-4.md) says. A fight that is only prepared asks nothing.

**`mix`** uses the desk's own `start`, `end` and `tellVolume`:
- A sound in both the old and the new mix goes on. Others end with their fade, new ones begin. Effects are not touched.
- `problemWith` is asked first. If the output is missing, nothing changes, not even the volumes, and its error is in `result.start.sound`. A single sound that cannot play is left out and counted.
- A video in the mix takes the video slot by the desk's rule. `two-videos` is refused when the scene is saved, and checked again here because a sound can change its group.
- `sound: null` in the scene: `mix` is not called, `unchanged`.

**Undo:** one `store.change` with the old map at the table, and without the places of those who came along, where col and row are still the ones given. Then `swap` back (under a new address), this device's map, and `mix(snapshot)`, each only if it still exists. The result says in `undo` what became of the sound. If the old map was deleted, `stale`. `known` stays, since players may have seen them. The press within 0.6 s is ignored by the page.

**Started again while it is on** (the same scene, and its map at the table), as by two devices at once: the start keeps its id, its time and its first `before`, so the Undo of each device works and leads back to before the first start. Those who are placed now are added to those who came along. For the sound, the first mix that a start replaced counts. The open map from before is kept for each device. If the map from before was deleted meanwhile, it is a new start.

**Deleting** a map, sound or handout needs no new code on the server. The page counts the scenes in its view for the question.

## 9. Campaign file

**An own container, no database file and no zip.** SQLite's own advice is not to open a stranger's database without care: a file can bring triggers, views and damaged pages. Rows as JSON meet only our own `INSERT`. A zip would need a reader for untrusted input, and pictures and sounds do not get smaller.

```
8 bytes   "DMTKCAMP"
4 bytes   format, 1 (all numbers big-endian, unsigned)
4 bytes   length of the header, at most 32 MB
header    JSON, UTF-8          then its SHA-256, 32 bytes
each file in the order of the header: its bytes, then its SHA-256
nothing after the last one
```

```ts
export interface FileHeader {
  schema: number; madeAt: string;
  /** Per table the columns, then the rows in rowid order. BLOB as base64. */
  tables: Record<string, { columns: string[]; rows: (string | number | null)[][] }>;
  files: { kind: 'map' | 'handout' | 'portrait' | 'sound'; id: string; bytes: number }[];   // id: picture_id, or sound.ref
}
```

**Tables:** campaign, map, token, placement, character, note, handout, fight, fight_entry, scene, and `sound` with only the sounds that scenes use. `sound_settings` stays on each computer, and so does every other file in the data folder (sign-ins, phones, password, table fit).

**Export.** `VACUUM INTO` a file in `data/tmp`, open it, delete maps without a picture (with their fight) and unused sounds there, read the rows, remove it. Then the length of the answer is known: `Content-Length` is set, and the files are piped one after the other through a hash. Pictures are the `original`, or `picture.jpg` if that is gone. The header is the only part in memory. The export counts as a job, so no restore can start. If a file is gone meanwhile, the connection is cut and the browser reports a failed download.

**Upload and check** (`POST /api/campaign-file`):
1. Space: `2 x Content-Length` on top of the 500 MB that stay free, else 507 with both numbers.
2. Read in pieces of 1 MB: magic, format, header length, header hash, parse. A newer format or `schema` than ours: `newer`.
3. `files`: known kinds, ids by `isId`, no id twice, each `bytes` within the upload limit of its kind, at most 1 portrait per player, 1 picture per map and handout, and 500 sounds. The sum with the hashes must be exactly the size of the file. This finds a cut file at once. Then all hashes are checked.
4. **Trial:** a database in memory with `MIGRATIONS.slice(0, schema)`. The tables and columns it has are the only ones allowed, and each must be there (`PRAGMA table_info`), so an older file needs no list of its own. No text in a row is longer than 20,000 UTF-16 units. Insert with bound values in one transaction with `defer_foreign_keys`, then the later migrations, then `checkRows`. Every picture a map names must be in `files`.
5. The file waits in `data/tmp` under a random id. One at a time; it goes after an hour, with the next upload, with `import-forget`, and at the next start.

**Replace** (`campaign.import`), refused while the table view is locked, a job runs, or during table fit or the load test:
1. Set the `restoring` flag, so all changes give `busy`. The view shows `importing`. Check space again: the size of the file and twice the database. Only then the handout is taken down and the sound stops (`interrupt('restore')`). After `no-space` and `backup-failed`, and when the import was refused before that (`busy`, `table-locked`), the file waits on, so that the DM can press again. `import-forget` stops an import that runs, up to the swap. Any DM device can send it, since `importing` names the import; `cancelled` then says so to all.
2. Copy each file out to `data/tmp` by its place in the container, then treat it as an upload: `images.prepare` and `cut` for maps, `prepare` for handouts and portraits (whole square), `inspect` and `soundFiles.keep` for sounds. So every picture and grid id is new, nothing names a path, and prepared tiles are never taken from the file. A map whose picture gets another width or height than its row is `import-failed`.
3. A sound is already there if the library has the same starter id, the same video id and group, or a file of the same size and SHA-256. No room (`roomForSound`): left out and counted.
4. Swap, by the code that restore uses:

```ts
// db.ts. restore(id) becomes one caller of it, campaign-import.ts the other.
/** Makes campaign.db.new with `build`, migrates, checkCampaign, backup(reason), puts it in place, opens it. */
replaceWith(reason: 'before-restore' | 'before-import', build: (next: DatabaseSync, live: DatabaseSync) => void): Promise<void>;
```

   `build` of an import inserts the rows as in the trial, with the new ids for pictures and grids, empties the grid columns of a map without a grid and writes the conditions anew, since nothing else has checked those bytes, copies the library with `copySounds`, adds the new sounds, and writes their ids into the scenes.
5. `startOver()`, as after a restore. A phone keeps its character if the token id is in the new campaign. The result has the number of sounds left out in `count`.

**Failure** before the swap: the live database was only read. New picture and sound files are removed, and after a crash the sweep at the next start does it, since nothing names them. The swap itself is the atomic rename of a restore, so a crash leaves the old or the new campaign. **The old pictures** are named by the backup `Before import`, so `filesInUse` keeps them.

## 10. HTTP

| Route | Who | Limit | Answer |
|---|---|---|---|
| `GET /api/rules/<edition>` | DM | | 200 `RulesIndex`, `ETag`, `no-cache`; 503 |
| `GET /api/rules/<edition>/<id>` | DM | | 200 `RulesEntry`; 404 |
| `POST /api/characters/read` | DM | 20 MB, one at a time | 200 `{draft}`; 415 `not-a-pdf`; 422 `damaged`, `not-a-character` |
| `POST /api/portraits?x&y&side` | DM | 30 MB | 200 `{portraitId}`; 415, 422 as for maps |
| `GET /portrait/<address>` | anyone | | 200 JPEG, headers as `/handout/`; 404 |
| `GET /api/campaign-file/info` | DM | | `{bytes, sounds, missingPictures, mapsLeftOut, freeBytes, players, needsPassword}` |
| `POST /api/campaign-file/export` | DM | one at a time, 2 GB | 200 attachment `campaign-<date>.dmtoolkit`, `no-store`; 403 without the password ([phase 7](phase-7.md), section 6); 409 `busy`, 413 |
| `POST /api/campaign-file` | DM | 2 GB, 10 minutes | 200 `{importId, madeAt, maps, tokens, handouts, scenes}`; 415 `not-ours`; 422 `damaged`, `newer`; 507 `{needBytes, freeBytes}`; 409 `busy`, `table-locked`; 403 `confirm-password` |

- The three uploads are `UploadKind`s, with the statuses 400, 401, 409, 413, 503 and 507 as they are.
- To somebody without a sign-in, the `GET` routes for the DM answer 404 as for an unknown address.
- `isLivePicture` also accepts portraits, for `/pictures/<id>/picture.jpg` only.
- Names, notes, file names and draft values are never logged.

## 11. Page

- **Groundwork prepares the seams.** `DmContext` gains `openRules(ref | null)`, `openStatBlock(tokenId)`, `openCharacter(tokenId)`, `addMonster(ref)`. Before the packages are in, each is a function that does nothing, and its button is hidden.
- `tokens-panel.ts` keeps the list and the details. The add form moves out: `add-monster.ts` and `add-player.ts`, each `open(host, prefill, onDone)`. Details get rows by `characterRow(token)`, `portraitRow(token)` and `statBlockRow(token)`, so P does not edit the panel.
- Rules is one sheet with its own stack of screens (list, entry, about). From Hit points the typed number travels with the stack and is put back.
- **Last opened** and the chosen tab are in `localStorage`; nothing else is.
- **Portrait placing** is done with a local object URL and CSS transform. The page sends `x`, `y`, `side` as fractions. HEIC is refused as for maps.
- During an import every page shows the notice from `importing`; the page that loses the connection shows the words of the interface.

## 12. Work packages

**A, groundwork,** is merged first: protocol, parser with tests, schema 5, `character.ts` and the types in `rules.ts`, all wiring in session, app, context and `index.html`, stubs of each new server module with the signatures above (they answer `not-allowed` or empty values), `artUrl` in all places that build a picture address, the split of the add form, the new edition hint. The app then works as in phase 5.

**R, P, S and F** then run at the same time and do not depend on each other. Two joints use agreed values only: P's `token.add` part and R's are separate functions called by A's handler, and F exports whatever columns version 5 has.

| Shared file | Owner | Others may |
|---|---|---|
| `protocol.ts`, `parse.ts`, `schema.ts` | A | ask for a change; nobody edits alone |
| `session.ts`, `app.ts`, `context.ts`, `index.html` | A | S: `{ covered }` in `store.change`; F: `importing` and the flag. Replace own stub lines |
| `views.ts` | P | R: `rules`; S: `scenes`, `MapSummary` |
| `campaign-tokens.ts` | S | R, P: nothing; their parts are in own files |
| `tokens-panel.ts`, `map.ts`, `hp-sheet.ts` | R | P: nothing; uses the row functions |
| `images.ts`, `image-job.ts` | P | F: only calls |
| `sound-desk.ts`, `handout-desk.ts` | S | F: only calls |
| `db.ts`, `campaign-check.ts`, `backup-files.ts` | F | |
| `leak.test.ts` | P | S adds the scene steps after P is merged |
| `README.md` | after the packages | |

Phase 7 changes `http.ts`, `app.ts`, `main.ts`, `auth.ts`, `setup.ts`, `README.md` and `package.json` too, so this phase keeps its edits there small.

**Automated checks**
- **A:** a version 4 database migrates and keeps everything; each `CHECK`; every new command with wrong types, extra fields, too long texts.
- **R:** both files load; every link, picture and size is valid; all released ids exist; counts per kind are fixed numbers; search order, accents, apostrophes; a monster added has the hit points sent and the modifier of the entry; `token.rules` changes `Goblin 1` to `3` but not `Goblin Boss 1` or another map; an entry with `<script>` as text shows as text; the credits equal the README.
- **P:** a PDF made in the test, with invented values: both orders of score and modifier, hex strings, UTF-16, object stream, trailing spaces. Hostile ones: cut off, endless nesting, a reference to itself, a stream that unpacks to 1 GB, 50,001 objects, encrypted; each ends in under 6 s and the server keeps answering. Hit point rules as a table, with damage made between reading and saving. A portrait has no metadata; its address dies after a change; missing file gives the starter picture.
- **S:** each check of Start; players come along by the three rules; full map; failed save changes nothing; a sound in both mixes does not restart; no output; Undo after a moved player, after another map, after a deleted map; `known` with phones only and a handout.
- **F:** export then import gives equal rows apart from new ids; file from each older schema version (made in the test); cut at many places; one changed byte in each part; unknown table, column and kind; an id with `../`; wrong counts; header of 33 MB; a picture bomb; no space; failure at every step leaves the old campaign; Restore of `Before import` shows its pictures; the memory of the process grows less than 100 MB with a 500 MB file.

**Leak test.** Table and phone records of the quiet and the busy campaign must stay byte-equal, and the busy one has in addition:

| Step in the busy campaign | Must not show |
|---|---|
| Stat blocks on hidden and shown monsters, `token.rules`, Rules opened | Any rules id, edition or name |
| Details and updates for all players, with full name | Details, full name, an extra view |
| Portrait for a player who is hidden and not known | An address, a `GET /portrait` that works |
| The same portraits for visible players in both | Picture ids, crop, file size of the original |
| Scenes added, moved, edited, deleted | Names, counts, an extra view |
| Scene start, against the same change by hand in the quiet one | More than one step, names, who came along |
| Export, upload of a file, `import-forget` | Any message |

Also: `/api/rules`, `/api/campaign-file`, `/pictures/<portrait>` give 404 with a phone's cookie, the same as an unknown address.

**By hand:** an own export from D&D Beyond; portrait placing on an iPhone and an Android phone; a scene start with the real table, sound and a phone; export on one computer and import on another.

## 13. Risks

- **The D&D Beyond export can change.** Then fields are `Not found` and the DM types them. Only `sheet-reader.ts` would change.
- **The rules data has mistakes** or a form the converter does not know. It stops instead of guessing, and the check against the PDFs finds the rest. If folding magic items proves unclear, keep the variants as rows.
- **An import is slow**, because every picture is prepared again. A few seconds per large map on a Raspberry Pi (est.). Worth it: no prepared file from a stranger is trusted.
- **Another version of sharp could size a picture differently**, and the import would be refused. The size rule in `image-job.ts` must therefore not change without a new `format`.
- **The scene start crosses four modules.** Steps 3 to 6 must stay without `await`. A test starts a scene and moves a token in the same tick.
- **An import doubles the pictures on disk** as long as the backup `Before import` exists.
- **2 GB in 10 minutes** needs about 27 Mbit/s, so a very large import over slow Wi-Fi can time out. Importing on the laptop itself has no such limit in practice.

## 14. After the security review

Where this section and the ones above differ, this one counts.

**Campaign file, reading**
1. **The header is parsed, and the trial runs, in a child process,** started like `image-job.ts` with an empty environment, `--max-old-space-size=256` and 30 s, then SIGKILL: `damaged`. The server parses the header itself only after the child has accepted it.
2. `schema` is a whole number from 1 to ours. Tables come from the fixed list of section 9, cut to those of that version. `sound_settings`, `sqlite_*` and any other table are refused. Own keys only, no column twice, each row as long as `columns`. `placement` is sorted by its key, since it has no rowid.
3. **Totals:** at most 100 players, 20,000 tokens, 100 maps, 200 handouts and 100 portraits. `token.add` keeps the limit of 100 players too. `cols` and `rows` are at most 200 before any area is allocated. Dates are ISO 8601, at most 30 characters. Names go through `cleanName`.
4. **What the file itself says wins over its row.** A sound's format and length, and a handout's size, come from `inspect` and `prepare`, and the limits of its group are checked again. Every `picture_id`, `grid_id`, `portrait_id` and file `ref` is replaced; one that is not in `files` gets a new random id and shows as missing. An entry in `files` that no row names is `damaged`.
5. **An import can end.** `campaign.import-forget` also stops a running import before the swap, and after 30 minutes it stops itself: `import-failed`.
6. The rows are inserted at the file's schema, then migrated, and only then get their sounds and scenes, since `copySounds` needs version 3 and scenes need version 5.
7. Errors of an import or a PDF are logged as fixed words, never with the message of the cause, which can quote the file.

**Campaign file, writing**

8. **`POST /api/campaign-file/export`,** sent by a form, so that the check of `Origin` applies. 401 without a sign-in, 405 for `GET` and `HEAD`. `Content-Disposition: attachment`, `Cross-Origin-Resource-Policy: same-origin`, `no-store`. The connection is cut after 30 s without progress and when that device signs out.
9. Handouts are exported as `picture.jpg`, which has no camera data. Maps are exported as uploaded, so the hint gains: `Photos of maps may say where they were taken.`
10. The temporary copy has mode 0600 and is removed in `finally`.

**Tokens and pictures**

11. `checkRows` checks name, label, art, size and conditions of every token, placed or not. `token.art` is always a starter id, without `/`.
12. `artUrl` accepts a starter id, `portrait/<22 characters>` or `pictures/<22 characters>/picture.jpg`. Anything else gives a starter picture.
13. `portraits.sync` keeps at most 100 portraits and 20 MB. The rest show the starter picture.
14. `x`, `y` and `side` are finite, from 0 to 1, `side` above 0, and the square lies inside the picture, checked before the body is read.

**PDF**

15. It is read in a child process, not a worker: a worker's memory limit does not cover buffers. Its reply is checked field by field. Searching for `endstream` never goes back over bytes already searched.

**Since phase 7,** export and import need the password again while there is one, so that a stolen cookie alone cannot take or replace the whole campaign in one step with a file. What it can still do is in section 6 of [phase-7.md](phase-7.md). Over a public address they are always HTTPS.

## 15. Cut

- **The link to D&D Beyond.** Its terms forbid tools like it. `CharacterDraft` stays as the seam.
- **Making an export in advance**, with progress, Cancel and an hour of keeping. Streaming needs none of it.
- **The general rules chapters** of the documents. The goals name four kinds of entry.
- **Search on the server**, and full-text search. The index is small enough for the page.
- **Rules in the database.** They are the same for everybody and would only enlarge every backup.
- **Saving a scene start** across restarts, and a longer history of Undo.
- **The original of a portrait.** To place it anew, the DM chooses the file again.
