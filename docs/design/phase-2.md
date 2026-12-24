# Phase 2 technical design: playable map

Figures marked (est.) are estimates, not measurements.

## 1. Summary

The campaign moves into one SQLite file through `node:sqlite`. The database is the state: a command is one transaction, and views are read back after the commit. The table never gets a picture with hidden parts. It gets square tiles that the server blacks out before encoding, each under a random address that stops working the moment it is out of date. Untrusted pictures are opened only in a short-lived child process. Whole views, the role table and the single `applyMove` path stay as in [phase-1.md](phase-1.md); what the screens say is in [phase-2-interface.md](phase-2-interface.md).

One new runtime package: `sharp`.

## 2. Assumptions

- Table fit and the last load test belong to the projector, not the campaign. They stay in `data/state.json`, format unchanged, so restoring a backup cannot touch them. `data/devices.json` is unchanged too.
- DM commands without a `mapId` act on the map that DM connection has open. Those that place or move something on it carry a `mapId`, and a mismatch returns `stale`, because another device may have deleted the map meanwhile. Table commands act on the map at the table.
- Any connected table may move player tokens, even if two are open. Blocking would let a guest stop play by opening `/table`.
- The table may know which squares are hidden, because it shows them black.
- Limits: 100 maps, 200 tokens on one map, 200 x 200 squares, 30 MB, 12000 px longest side, 100 million pixels.

## 3. Components

| File | Job | State |
|---|---|---|
| `src/shared/protocol.ts`, `parse.ts` | Types, role table, validation | changed |
| `src/shared/squares.ts` | Square sets, token footprints, distance | new |
| `src/shared/grid.ts` | Picture to squares, grid matching | new |
| `src/shared/table-view.ts` | Squares to table inches, lit area | new |
| `src/shared/camera.ts` | DM pan and zoom maths | new |
| `src/shared/starters.ts` | Lists of starter maps and token pictures | new |
| `src/server/db.ts` | Open, migrate, transactions, backup, restore | new |
| `src/server/campaign.ts` | Rows and rules: maps, tokens, areas, table view | new |
| `src/server/setup.ts` | Fit and load test, moved out of `session.ts` unchanged | moved |
| `src/server/session.ts` | Role check, dispatch, per-connection state, views | shrinks |
| `src/server/views.ts` | Named-field views | changed |
| `src/server/files.ts` | Flushing, and renaming a file another program holds | new |
| `src/server/images.ts` | Runs image jobs, picture files, sweep | new |
| `src/server/image-job.ts` | The child process: decode, resize, cut tiles | new |
| `src/server/tiles.ts` | Masked tiles and their addresses | new |
| `src/server/pictures-http.ts` | Upload, DM pictures, tile routes | new |
| `src/server/{app,http,sockets,main,store}.ts` | Wiring, limits, `--restore` | changed |
| `src/web/dm/*`, `src/web/table/*` | See section 12 | changed |
| `assets/make-starters.ts` | Draws starter art, replaces `assets/maps/make-sample.ts` | new |

## 4. Storage

**Choice.** `node:sqlite`: no package, real transactions, one file. `better-sqlite3` adds a native build for the same result. JSON files would need their own transactions and migrations. The module is still marked experimental, so only `db.ts` and `campaign.ts` import it.

**Settings at open:** `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, `trusted_schema=OFF`, `locking_mode=EXCLUSIVE` (a second copy of the app on the same data gets a clear error). `FULL` means one disk flush per accepted command: about 1 to 10 ms on an SSD, 30 ms on an old hard disk (est.), inside the 250 ms limit.

**Files**
```
data/campaign.db
data/state.json, data/devices.json      as in phase 1
data/pictures/<pictureId>/original      the upload, private, never served
data/pictures/<pictureId>/picture.jpg   DM picture, longest side up to 4096
data/pictures/<pictureId>/thumb.jpg     longest side 160
data/pictures/<pictureId>/<gridId>.tiles
data/backups/2026-05-03T19-40-12-345Z.made-by-you.db
data/tmp/                               emptied at start
```

**Schema, version 1.** All ids are 16 random bytes as base64url (22 characters).
```sql
CREATE TABLE campaign (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT '2024' CHECK (edition IN ('2014','2024')),
  players_move INTEGER NOT NULL DEFAULT 1,
  table_map_id TEXT REFERENCES map(id) DEFERRABLE INITIALLY DEFERRED,
  table_locked INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE map (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, name TEXT NOT NULL,
  picture_id TEXT NOT NULL, width_px INTEGER NOT NULL, height_px INTEGER NOT NULL,
  -- all null until the grid is set
  grid_id TEXT, tile_px INTEGER, x0 REAL, y0 REAL, cell_w REAL, cell_h REAL,
  cols INTEGER, rows INTEGER, revealed BLOB, centre_x REAL, centre_y REAL,
  draw_lines INTEGER NOT NULL DEFAULT 0, scale REAL NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE token (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('player','monster')),
  name TEXT NOT NULL, label TEXT NOT NULL, art TEXT NOT NULL, size TEXT NOT NULL,
  conditions TEXT NOT NULL DEFAULT '[]', shown INTEGER NOT NULL
) STRICT;
CREATE TABLE placement (
  token_id TEXT NOT NULL REFERENCES token(id) ON DELETE CASCADE,
  map_id TEXT NOT NULL REFERENCES map(id) ON DELETE CASCADE,
  col INTEGER NOT NULL, row INTEGER NOT NULL, PRIMARY KEY (token_id, map_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX placement_map ON placement(map_id);
```
A monster has one placement. Deleting a map deletes its monsters first, in the same transaction. For a player `label` equals `name`.

**Picture files never change.** A new grid writes a new `.tiles` file. Files are written and flushed under a temporary name, then renamed, before the row that names them is committed. Deleting a map deletes rows only. If a starter map, a grid or an upload is refused after its files were made, they are removed at once. After a failed save they stay for the sweep, because a commit that reached the WAL can be replayed after a crash. At start, `images.sweep` removes files that neither the live database nor any backup names. If any backup cannot be read, nothing is swept. So a backup is a small database copy, and it still works after its maps are deleted. The price: deleted pictures keep using disk while a backup names them. The README says to delete old files in `data/backups` and restart to free the space.

**Backup.** `VACUUM INTO` a temporary file, `PRAGMA quick_check`, flush, rename. The reason is part of the file name. Backups are never deleted by the app; the view lists the newest 50. Uploads, starter maps and new grids are refused with `save-failed` if less than 500 MB would remain free, so that a full disk does not stop a Hide.

**Migration.** `PRAGMA user_version` holds the version. If it is lower than the app's, make a `before-update` backup, then run each step and its new version number in one transaction. If the backup fails, exit without updating. If the version is higher, exit with a message. Migrations never edit picture files.

**First start.** No database, or one with version 0: prepare the sample map through the normal image job, then create everything in one transaction. If a valid phase 1 `state.json` exists, the sample map is fully revealed and gets a player `Token` at the saved square. Otherwise there are no tokens. The app keeps writing the old `tokens` list back to `state.json` unchanged, so nothing from phase 1 is lost.

**Restore**, one path for the button and the flag:
1. Copy the backup to `campaign.db.new`, migrate the copy, check it, check every id, grid range and `revealed` length, and check that every picture file it names exists. Then checkpoint the copy, switch it to `journal_mode=DELETE`, close it and flush it, so that nothing is left in its own `-wal` file.
2. Back up the current data as `before-restore`. If the current file is unreadable (flag only), copy it and its `-wal` file to `data/unreadable-<time>/`, which the sweep ignores.
3. Close the live database. If a `-wal` or `-shm` file remains, keep a copy with the old database, then delete it before the rename: SQLite does not tie a WAL file to its database and could replay old changes onto the restored one. Rename over `campaign.db`, flush the folder, open again. Renames are tried again for a short time while a virus scanner holds a file. If the rename fails, reopen the old file. Once it succeeded the restore is done: a failed flush is only logged. If neither file opens, or the open one cannot be read, stop the app with a message.

A locked database means the app is running: `--restore` exits and changes nothing. Only corruption counts as unreadable. `--restore` takes `latest` or an exact name from the backup listing, never a path. `latest` skips `before-restore` files, so running it twice does not undo it.

Restore refuses to start while an upload or image job is active, and new ones and all other commands get `busy` until it ends. After reopening it is a map switch: new `key`, all tile addresses dead, all public token ids new, then `tiles.show`, then views. Undo history, measurement and following are cleared. All of this also happens when the restore failed but the database was closed and opened again.

**Private files.** `data/` is mode 0700 and its files 0600 where supported. All SQL values are bound, including the `VACUUM INTO` path.

## 5. Server interfaces

```ts
// db.ts
export type BackupReason = 'before-update' | 'before-restore' | 'made-by-you';
export class SaveFailed extends Error {}
export interface Db {
  /** The open database. Replaced by restore, so never keep a reference. */
  readonly sql: DatabaseSync;
  /** One BEGIN IMMEDIATE..COMMIT. Rolls back if `work` throws. A disk error becomes SaveFailed. */
  change<T>(work: (sql: DatabaseSync) => T): T;
  /** True from a SaveFailed until the next successful change. */
  readonly storageFailed: boolean;
  backups(): BackupInfo[];                         // newest first
  backup(reason: BackupReason): Promise<BackupInfo>;
  /** `id` must be in backups(). Even when it rejects, `sql` may be a new one. */
  restore(id: string): Promise<void>;
  /** Files named by the live data or any backup. Null if a backup cannot be read. */
  filesInUse(): { pictureIds: Set<string>; gridIds: Set<string> } | null;
  close(): void;
}
export function openDb(o: {
  dataDir: string; log(line: string): void;
  /** Tests pass a longer list. */
  migrations?: readonly ((sql: DatabaseSync) => void)[];
}): Promise<{ db: Db; isNew: boolean }>;
/** `which` is 'latest' or a file name. */
export function restoreOffline(dataDir: string, which: string, o?: { log?(line: string): void }): Promise<void>;

// images.ts
export type ImageError = 'not-a-picture' | 'too-many-pixels' | 'damaged' | 'save-failed' | 'cancelled';
export class ImageFailure extends Error { code: ImageError; size: { w: number; h: number } | null }
export interface PreparedPicture { pictureId: string; widthPx: number; heightPx: number }
export interface Images {
  /** Jobs run one at a time. Rejects with ImageFailure and leaves no files. */
  prepare(file: string, signal?: AbortSignal): Promise<PreparedPicture>;
  /** `grid` is in picture.jpg pixels. */
  cut(picture: PreparedPicture, grid: Grid): Promise<{ gridId: string; tilePx: number }>;
  read(pictureId: string, file: 'picture.jpg' | 'thumb.jpg'): Promise<Buffer | null>;
  /** One clean JPEG from a .tiles file. */
  cleanTile(pictureId: string, gridId: string, index: number): Promise<Buffer>;
  /** For a picture, or the tiles of one grid, that no map came to use. */
  remove(pictureId: string, gridId?: string): Promise<void>;
  sweep(inUse: { pictureIds: Set<string>; gridIds: Set<string> }): Promise<void>;
  close(): Promise<void>;                          // kills a running job
}
export function createImages(dataDir: string): Images;
export function tilePxFor(cellPx: number, cols: number, rows: number): number;

// tiles.ts
export interface ShownMap {
  mapId: string; pictureId: string; gridId: string;
  cols: number; rows: number; tilePx: number; revealed: SquareSet;
}
export interface Tiles {
  /**
   * Synchronous. Tiles whose mask did not change keep their address. All other old addresses are
   * dead when this returns. A new key for another map or grid. Copies `revealed`: each address owns its
   * fixed mask, picture and grid, so a caller that changes its array later cannot keep one alive.
   */
  show(map: ShownMap): { key: string; tiles: (string | null)[] };
  /** Null for unknown and dead ids alike. Checks again after encoding. */
  get(id: string): Promise<Buffer | null>;
}
export function createTiles(images: Pick<Images, 'cleanTile'>): Tiles;

// pictures-http.ts, called by http.ts after the request guard
export interface PictureRoutes {
  /** False if the path is not one of its own. */
  handle(req: IncomingMessage, res: ServerResponse, isDm: () => boolean): Promise<boolean>;
}
export function createPictureRoutes(o: {
  dataDir: string; images: Images; tiles: Tiles;
  /** Commits the new map. Throws SaveFailed, or Refused('limit'). */
  addMap(picture: PreparedPicture, name: string): { mapId: string };
  /** Lets a restore know of the upload; the result ends it. Null while a restore runs. */
  beginUpload(): (() => void) | null;
}): PictureRoutes;

// campaign.ts: every write goes through db.change; a refusal throws Refused, so nothing is half done
export class Refused extends Error { code: ErrorCode }
export interface MapRow {
  id: string; name: string; picture: PreparedPicture;
  play: null | {
    gridId: string; tilePx: number; grid: Grid; drawLines: boolean;
    revealed: SquareSet; centre: Point; scale: Scale;
  };
}
export interface TokenRow {
  id: string; kind: TokenKind; name: string; label: string; art: string; size: TokenSize;
  conditions: Condition[]; shown: boolean; at: Square;
}
export function isVisible(token: TokenRow, map: MapRow): boolean;   // shown, and no covered square hidden
export function mayMoveToken(actor: Actor, token: TokenRow, map: MapRow, playersMayMove: boolean): boolean;
/** Still the only code that moves one token. */
export function applyMove(db: Db, req: MoveRequest & { mapId: string }): Result;

// session.ts
export interface Actor { kind: 'screen'; role: Role; connId: string; clientId: string }
```
`Session` keeps its phase 1 shape. `createSession` takes `{ db, images, tiles, setup, joinCode, tableUrl }`. It holds in memory: open map per DM connection, who is followed (by `clientId`, dropped after 60 s away), the shown measurement (dropped when its connection closes), undo lists, and public token ids. `addMap` is a method of the session, so the new map is broadcast.

**Order of one change:** commit, `tiles.show`, build the table view, send views, send the result.

**When a screen gets a view.** A DM gets one after every change, but status, join and leave updates reach DMs at most 4 times a second. A table gets one only if its content differs from the last, compared without `endsInMs`: passing time alone never causes a send. This also holds for delayed broadcasts and during table fit and the load test. `TableView.rev` is a separate counter that rises only then.

**Backpressure.** Each connection has at most one view waiting to be sent. Newer views replace it, and the latest goes out when the socket drains. A result is sent only after a view that contains its change. A connection with 120 results waiting for that is dropped.

**Limits in `sockets.ts`:** two `WebSocketServer` objects, so a table keeps the 4 KB limit and a DM gets 16 KB. Unsent bytes: 256 KB for a table, 1 MB for a DM. Table moves are limited to 5 a second per address and 10 in total, then `busy`, because each accepted one costs a disk flush. A move to the same square succeeds without a write or a broadcast. Once the app is closing, new WebSockets get 503.

## 6. Protocol

`MapInfo`, `TokenView` and `DmView.mapOverflows` go. New and changed parts of `protocol.ts`:

```ts
export type Edition = '2024' | '2014';
export type TokenKind = 'player' | 'monster';
export const TOKEN_SIZES = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'] as const;
export type TokenSize = (typeof TOKEN_SIZES)[number];
export const CONDITIONS = ['blinded', 'charmed', 'deafened', 'exhaustion', 'frightened', 'grappled',
  'incapacitated', 'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained',
  'stunned', 'unconscious'] as const;
export type Condition = (typeof CONDITIONS)[number];
/** Table inches per square. */
export const SCALES = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
export type Scale = (typeof SCALES)[number];
export const LIMITS = {
  uploadBytes: 30 * 1024 * 1024, sidePx: 12000, pixels: 100_000_000,
  squares: 200, maps: 100, tokensOnMap: 200, addAtOnce: 20, undo: 20,
  name: 12, privateName: 40, mapName: 60,
} as const;

/** In picture pixels. Square (c, r) starts at (x0 + c*cellW, y0 + r*cellH). */
export interface Grid { x0: number; y0: number; cellW: number; cellH: number; cols: number; rows: number }
export interface Measure { from: Square; to: Square }

export interface MapSummary {
  id: string; name: string; thumbUrl: string; pictureUrl: string; widthPx: number; heightPx: number;
  size: { cols: number; rows: number } | null;   // null: grid not set
  revealedCount: number;
}
export interface DmToken {
  id: string; kind: TokenKind; name: string; label: string; art: string; size: TokenSize;
  conditions: Condition[]; col: number; row: number;
  shown: boolean; inHiddenArea: boolean;
}
export interface OpenMap {
  id: string;
  /** Null until the grid is set; then there are no tokens and no areas. */
  play: null | { gridId: string; grid: Grid; drawLines: boolean; revealed: string };
  tokens: DmToken[];
  playersElsewhere: { id: string; name: string }[];
  lastAreaChange: { id: string; action: 'reveal' | 'hide' } | null;
}
export interface BackupInfo { id: string; madeAt: string; reason: 'before-update' | 'before-restore' | 'made-by-you' }

export interface DmView {
  role: 'dm'; rev: number;
  maps: MapSummary[]; open: OpenMap;
  campaign: { edition: Edition; playersMayMove: boolean };
  tableView: {
    mapId: string; centre: Point; scale: Scale; locked: boolean;
    following: 'me' | 'other' | 'none';
    /** Corners of the projector's light in inches from the table centre. Null with no fit and no table. */
    lit: Corners | null;
  };
  measure: Measure | null;                        // the one shown at the table
  backups: BackupInfo[]; storageFailed: boolean;
  // unchanged from phase 1:
  joinCode: string; tableUrl: string; otherDmCount: number; tableCount: number;
  table: TableStatus | null; fitState: 'none' | 'done' | 'screen-changed';
  activity: DmActivity; lastTest: TestResult | null;
}

export interface TableToken {
  id: string; kind: TokenKind; label: string; art: string; size: TokenSize;
  conditions: Condition[]; col: number; row: number; movable: boolean;
}
export interface TableMap {
  /** Random. Changes with the map or its grid. */
  key: string;
  cols: number; rows: number; tilePx: number;
  /** Row by row, TILE_SQUARES each way. Null: nothing revealed there. Address: /tiles/<id> */
  tiles: (string | null)[];
  revealed: string; centre: Point; scale: Scale; gridLines: boolean;
}
export interface TableView {
  role: 'table'; rev: number; map: TableMap; tokens: TableToken[]; measure: Measure | null;
  playersMayMove: boolean; fit: Fit | null; activity: TableActivity;
}
export const TILE_SQUARES = 8;
```

New commands (phase 1 commands stay):
```ts
  // a DM must send mapId, a table must not
  | { name: 'token.move'; mapId?: string; tokenId: string; to: Square; input: MoveInput }
  | { name: 'map.open'; mapId: string }
  | { name: 'map.starter'; starterId: string }                  // result has the new map's id
  | { name: 'map.rename'; mapId: string; text: string }
  | { name: 'map.grid'; mapId: string; grid: Grid; drawLines: boolean }
  | { name: 'map.delete'; mapId: string }
  | { name: 'token.add'; mapId: string; kind: TokenKind; art: string; text: string; label: string;
      size: TokenSize; count: number; near: Square }
  | { name: 'token.edit'; tokenId: string; text: string; label: string; size: TokenSize }
  | { name: 'token.shown'; tokenId: string; shown: boolean }
  | { name: 'token.condition'; tokenId: string; condition: Condition; on: boolean }
  | { name: 'token.place'; mapId: string; near: Square }                 // all players missing here who fit
  | { name: 'token.takeOff'; mapId: string; tokenId: string }  // players only
  | { name: 'token.delete'; tokenId: string }
  | { name: 'areas.set'; gridId: string; action: 'reveal' | 'hide'; squares: string }
  | { name: 'areas.undo'; gridId: string; changeId: string }
  | { name: 'table.show'; mapId: string }
  | { name: 'table.move'; mapId: string; centre: Point; follow: boolean }  // follow: sent after a pan
  | { name: 'table.scale'; mapId: string; scale: Scale }
  | { name: 'table.follow'; on: boolean; centre: Point | null }
  | { name: 'table.lock'; locked: boolean }
  | { name: 'measure.show'; mapId: string; from: Square; to: Square }
  | { name: 'measure.clear' }
  | { name: 'campaign.edition'; edition: Edition }
  | { name: 'campaign.moves'; allowed: boolean }
  | { name: 'backup.make' }
  | { name: 'backup.restore'; backupId: string }

export type Result = { ok: true; id?: string } | { ok: false; error: ErrorCode };
```
Every new command has role `['dm']`. `token.move` becomes `['dm', 'table']`.

| New error | When |
|---|---|
| `cannot-move` | The table's only refusal: unknown, hidden or monster token, map edge, hidden square |
| `moves-off` | Table move while the DM has turned moves off. Checked first. |
| `table-locked` | Locked: `table.show/move/scale`, `table.follow` on, `map.grid` of the table's map, `backup.restore`, `fit.open`, `test.start` |
| `stale` | Wrong `gridId`, `changeId`, `mapId` or not the followed device |
| `unknown-map`, `at-table`, `no-grid`, `bad-grid`, `bad-name`, `limit` | As named |
| `not-a-picture`, `too-many-pixels`, `damaged` | `map.starter` and `map.grid` image jobs |

`table.lock` returns `busy` while fit or the load test is open.

**Rules worth stating**
- `areas.set` keeps only the squares that really change, stores that set as the undo entry, and does nothing if it is empty. Undo flips exactly those squares and removes the entry.
- A measurement stores its map. The table gets it only while that map is at the table and both ends are revealed.
- `map.grid` with the same numbers only saves `drawLines` and hides nothing. Otherwise it refuses a grid with less room than a token on the map needs (`bad-grid`), cuts tiles, then in one transaction checks the lock and the map again, and that the map still has the `gridId` it had at the start (else `stale`), hides everything, moves tokens to the nearest square, and sets the view to the middle at 1 inch.
- `token.add` with a count above 1 adds ` 1`, ` 2` to the name and to a non-empty label. The numbered label must still fit 12 characters.
- `token.condition` turns one condition on or off, so two devices ticking different ones at once both count.
- `token.place` leaves out players too big for the map. It returns `off-map` only if there were players to place and none fits.
- A token must fit on the map, else `off-map`. Making it bigger near an edge shifts it inwards.
- Names are trimmed, and length counts code points. Control characters and names that show nothing are refused. Zero-width characters and bidirectional controls are removed, except the zero-width joiners and variation selectors that build an emoji. A backup with older names that have them can still be restored.

**Square sets.** One bit per square, `i = row * cols + col`, stored in byte `i >> 3` as `1 << (i & 7)`, sent as base64. A 200 x 200 map is 5000 bytes, 6668 characters. Decoding refuses a wrong length or a set padding bit.

**View size.** With 200 x 200 squares and 100 tokens, a DM view is about 35 KB, or 55 KB with 100 maps as well (est.). Partial updates are not worth it.

```ts
// squares.ts
export type SquareSet = Uint8Array;
export function emptySet(cols: number, rows: number): SquareSet;
export function hasSquare(set: SquareSet, cols: number, at: Square): boolean;
export function putSquare(set: SquareSet, cols: number, at: Square, on: boolean): void;
export function countSquares(set: SquareSet): number;
export function encodeSet(set: SquareSet): string;
export function decodeSet(text: string, cols: number, rows: number): SquareSet | null;
export function sizeInSquares(size: TokenSize): 1 | 2 | 3 | 4;       // tiny covers 1
export function footprint(at: Square, size: TokenSize): Square[];
export function distanceFt(m: Measure): number;                      // 5 * max(columns, rows)
```
Vector: 3 x 3 with (0,0), (2,0) and (2,2) set is bytes `05 01`, text `BQE=`. Distance (2,3) to (9,5) is 35 ft.

## 7. Masked pictures

**Why tiles.** One whole masked picture means encoding and sending several MB for each reveal, and it either breaks the 4096 px limit or is blurred. With tiles of 8 x 8 squares, a room touches 1 to 6 tiles.

| Step | Cost (est.) |
|---|---|
| Decode, black out, encode one 384 px tile | about 10 ms |
| Room of 6 x 5 squares: up to 4 tiles, 60 KB each | well under 200 ms on Wi-Fi |
| Whole table view at 1 inch: 35 tiles, about 2 MB | about 500 ms at 40 Mbit/s |

**Cutting, once per grid.** Working from `original`, a source pixel belongs to the one square that contains its centre. Each tile pixel averages only pixels of its own square, or takes the nearest one in its square when enlarging. Outside the picture is black. Every square becomes exactly `tilePx` pixels, a multiple of 8, so squares start on encoder block edges. Tiles are JPEG quality 85 with `4:4:4` colour, so colour is not shared across blocks.

`tilePx = max(8, min(48, 8*ceil(cell/8), 8*floor(sqrt(24e6/v)/8)))`, where `cell` is the larger cell side in original pixels and `v = min(cols,192) * min(rows,108)`. Vectors: (50, 40, 22) is 48; (20, 40, 22) is 24; (70, 100, 100) is 48; (41, 200, 200) is 32. The projector shows 40 px per inch, so only maps above about 15000 squares lose sharpness.

**`.tiles` file:** `n + 1` little-endian uint32 offsets from the start of the file, then `n` JPEGs, row by row.

**Serving a tile.** Null if no square is revealed. If all are, the clean JPEG is sent. Otherwise: decode, fill hidden squares with black in raw pixels, encode. Hidden pixels never reach the encoder. The encoded result is kept in memory while its address is alive. After the last "still alive" check the response is written without another `await`.

**Load.** Requests for one address share one job. At most 2 encodes run at once. Each client IP may have 8 tile requests waiting, served in turn between clients; more get 503, decided before the id is looked up. The page retries a 503. Queued work for dead addresses is skipped. In the main process `sharp` allows only the JPEG buffer loader and reads only `.tiles` data.

**Addresses.** 16 random bytes, new whenever that tile's mask changes and at every start. A dead or unknown address gives the same 404. Tiles are sent with `Cache-Control: no-store`, no ETag and no metadata.

**Hide at once.** The view carries `revealed`, so the page paints black squares immediately, before any tile arrives. This also holds for a held picture (section 11).

**Browser memory.** The table draws tiles on one canvas that covers only the visible squares, at `K = min(tilePx, floor(4096 / visible columns), floor(4096 / visible rows))` pixels per square. That is at most 4096 px a side and usually about 2350 x 1350. Each decoded tile is closed after drawing. The canvas also avoids the hairline gaps that separate warped images show.

### What an untrusted table client can learn

| Channel | Closed by |
|---|---|
| Hidden pixels in files, resizing or block edges | Per-square cutting, black before encoding |
| Original pictures, thumbnails, map names, sizes | `/pictures/*` needs a DM sign-in and gives strangers a plain 404. The public `/maps/sample.png` route is removed. |
| Hidden tokens in views, order or counts | Not sent. Tokens are sorted by public id. |
| Token ids | A random public id each time a token becomes visible. A returning token cannot be matched by id. |
| Revision numbers and message timing | No message and no new `rev` unless the table's content changed |
| Refused moves | One error, one code path, no write |
| Old addresses, caches, file metadata, errors | Dead at once, `no-store`, re-encoded, fixed texts |

**Accepted:** the shape of hidden areas, including telling "hidden" from black artwork; that a shown token stands clear of hidden squares; that something revealed outside the light changed; tile file size, which depends only on revealed squares; tiny delays while the server is busy; anything already sent before a hide; numbered labels that give away a count ("Goblin 5"); and faint traces of a hidden neighbour that the compression of an uploaded JPEG already left inside a revealed square.

**Also accepted:** a decoder bug in `sharp`. The child process contains crashes and memory use, but it is not a sandbox. Keep `sharp` up to date and run `npm audit` before a release.

## 8. Uploads

`POST /api/maps?name=<text>` with the raw file as body. Same `Origin` check as other POSTs, plus a DM sign-in. The page uses `XMLHttpRequest`, since `fetch` cannot report progress.

| Status | Body |
|---|---|
| 200 | `{ mapId }` |
| 400 / 401 / 409 / 507 | `{ error: 'bad-name' }` / `'signed-out'` / `'limit'` / `'save-failed'` |
| 503 | `{ error: 'busy' }`: two uploads are running, or a restore |
| 413 | `{ error: 'too-large' }`, from `Content-Length` or while counting bytes |
| 415 | `{ error: 'not-a-picture' }` |
| 422 | `{ error: 'damaged' }` or `{ error: 'too-many-pixels', widthPx, heightPx }` |

- **Receiving:** streamed to `data/tmp`, never held in memory. Dropped after 30 s without data. A closed connection removes the file and kills the job, so Cancel is just aborting the request. If the map was committed just before the connection broke, it stays in the list.
- **Checks first:** Origin, DM sign-in (through `mayActAsDm`, so the HTTPS rule holds), name, map limit, free space and `Content-Length`, before any file is made. At most 2 uploads at once. The sign-in is checked again before `addMap`.
- **Timeouts:** every request starts with a 10 s limit for its body, whatever its method, path or answer. Only an upload that passed the checks above gets 10 minutes. A refusal sends `Connection: close` and closes the socket shortly after, even if the body is unfinished.
- **Type:** check the first bytes for PNG, JPEG or WebP before `sharp` sees the file. In the child, block every loader and allow only `VipsForeignLoadJpegFile`, `VipsForeignLoadPngFile` and `VipsForeignLoadWebpFile`.
- **Decoding:** read the size first and refuse over the limits, then use `limitInputPixels: LIMITS.pixels`, `failOn: 'error'`, `pages: 1`, `autoOrient`, flatten on black, sRGB, 8 bit.
- **Output:** `picture.jpg` and `thumb.jpg` are newly encoded without metadata. `original` keeps its bytes and is never served.
- **Isolation:** `image-job.ts` runs with `fork`, one job per process, one at a time, killed after 60 s. A crash in the image library reports `damaged` and cannot stop the game. The event loop is not blocked, and memory returns to the system at exit. The child has a minimal environment, empty `execArgv`, no inherited output, no `sharp` cache and one thread. The parent checks the shape and limits of its reply.
- **Paths:** `images.ts` accepts only ids matching `^[A-Za-z0-9_-]{22}$` before building a path. The sweep touches only names in the app's own format and does not follow links.

```ts
export type ImageJob =
  | { kind: 'prepare'; file: string; outDir: string }
  | { kind: 'cut'; file: string; out: string; pictureWidthPx: number; grid: Grid; tilePx: number };
export type ImageJobReply =
  | { ok: true; widthPx: number; heightPx: number }
  | { ok: false; error: ImageError; size: { w: number; h: number } | null };
```

| Other route | Behaviour |
|---|---|
| `GET /tiles/<id>` | Table picture, no sign-in |
| `GET /pictures/<pictureId>/picture.jpg`, `thumb.jpg` | DM sign-in, strict pattern, only pictures of maps in the live database. `private, no-cache` with an ETag; the sign-in is checked before a 304. Refused and unknown give the same 404. |
| `GET /art/<id>.svg` | Token pictures from the fixed list. The table loads all of them at start, so requests say nothing. |

Tiles, pictures and art are sent with their exact type, `nosniff` and `Cross-Origin-Resource-Policy: same-origin`. The phase 1 Content-Security-Policy needs no change.

## 9. Maths

**Table view.** With the marked rectangle `W x H` and square point `s`:
```
table inches = (W/2, H/2) + scale * (s - centre)
```
Then the phase 1 homography gives projector pixels. `mapOrigin` and `mapOverflows` leave `fit.ts`.
```ts
// table-view.ts
export function viewOrigin(widthIn: number, heightIn: number, centre: Point, scale: number): Point;
export function squareToTable(origin: Point, scale: number, s: Point): Point;
export function tableToSquare(origin: Point, scale: number, p: Point): Point;
export function litArea(f: Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'>): Corners; // from the centre
export function snapCentre(target: Point, cols: number, rows: number): Point;
export function fitsTable(lit: Corners, cols: number, rows: number): boolean;   // centred, 1 inch squares
```
`snapCentre` gives `cols/2 + clamp(round(x - cols/2), -floor(cols/2), floor(cols/2))`, same for rows. The server always applies it, so every move is a whole number of squares.

Vectors use phase 1 fit vector 1 (44 x 24, 40 px per inch) and a 40 x 22 map:

| Centre, scale | Origin | Check |
|---|---|---|
| (20,11), 1 | (2,1) | centre of square (0,0) at px (180,120), as in phase 1 |
| (25,11), 1 | (-3,1) | centre of square (0,0) at px (-20,120) |
| (20,11), 0.5 | (12,6.5) | centre of square (0,0) at px (570,330) |
| (20,11), 2 | (-18,-10) | centre of square (19,10) at px (920,500) |

- Phase 1 fit vector 2, centre (20,11), scale 1: origin (0,-1); square point (20,11) at px (800,400); (30,11) at px (1094.737, 378.947).
- `litArea` of vector 1: (-24,-13.5), (24,-13.5), (24,13.5), (-24,13.5).
- `snapCentre((23.4,10.6), 40, 22)` is (23,11). With 41 columns, x 23.4 gives 23.5 and x -5 gives 0.5.

**DM camera.** `x, y` is the picture point at the middle of the view; `zoom` is CSS px per picture pixel.
```ts
// camera.ts
export interface Size { w: number; h: number }
export interface Camera { x: number; y: number; zoom: number }
export function wholeMap(view: Size, picture: Size): Camera;
export function toScreen(c: Camera, view: Size, p: Point): Point;
export function toPicture(c: Camera, view: Size, p: Point): Point;
export function panBy(c: Camera, dx: number, dy: number, picture: Size): Camera; // CSS px, centre stays on the picture
export function zoomAt(c: Camera, view: Size, picture: Size, at: Point, factor: number): Camera;
```
Zoom runs from the whole-map zoom to 8, or to the whole-map zoom if that is higher. Vectors, view 800 x 600, picture 2000 x 1100: `wholeMap` is (1000, 550, 0.4); picture (0,0) is at screen (0,80); `zoomAt((0,80), 2)` is (500, 275, 0.8); `panBy(100, 0)` from the whole map gives x 750.

**Grid.**
```ts
// grid.ts
export function pictureToSquare(g: Grid, p: Point): Point;
export function squareToPicture(g: Grid, s: Point): Point;
/** `a` and `b` are line crossings with this many squares between them. Null if not usable. */
export function matchGrid(picture: Size, a: Point, b: Point, across: number, down: number): Grid | null;
export function countBetween(a: Point, b: Point, rough: Grid): { across: number; down: number };
/** The crossing nearest the bottom right, for step 2. */
export function farCrossing(picture: Size, a: Point, rough: Grid): Point;
export function numberGrid(picture: Size, across: number): Grid | null;
export function isUneven(g: Grid): boolean;                 // sides differ by more than 3%
export function sizeFromName(name: string, picture: Size): { cols: number; rows: number } | null;
export function isGoodGrid(picture: Size, g: Grid): boolean; // the server's check
```
- `matchGrid`: `cellW = (b.x - a.x) / across`; squares left of `a` are `floor(a.x/cellW + 0.9)`; squares right are `floor((W - a.x)/cellW + 0.9)`; `x0 = a.x - left * cellW`. Same downwards. So a part square of at least a tenth counts, and a thinner strip is cut off.
- `numberGrid`: `cellW = W/across`, `R = H/cellW`. If `R` is within 0.1 of a whole number `r >= 1`, use `r` rows and `cellH = H/r`. Otherwise `cellH = cellW` and `ceil(R)` rows.
- `isGoodGrid`: finite numbers, cells at least 4 px, 1 to 200 squares each way, at most 0.1 of a square of picture left uncovered at any edge, and no empty column or row.

| Input | Result (x0, y0, cellW, cellH, cols, rows) |
|---|---|
| match 2000 x 1100, (100,50) to (1950,1050), 37 x 20 | 0, 0, 50, 50, 40, 22 |
| match 1000 x 800, (130,90) to (830,690), 10 x 10 | -10, -30, 70, 60, 15, 14; uneven |
| match 1000 x 700, (5,0) to (705,700), 10 x 10 | 5, 0, 70, 70, 15, 10 |
| number 2000 x 1100, 40 | 0, 0, 50, 50, 40, 22 |
| number 2000 x 1104, 40 | 0, 0, 50, 50.1818, 40, 22 |
| number 2000 x 1120, 40 | 0, 0, 50, 50, 40, 23 |

## 10. Starter art

`assets/make-starters.ts` builds SVG text and uses `sharp` to write the maps. It uses a fixed seed and no fonts, and its output is committed. Maps: the phase 1 sample plus a forest road, a cave and a ruined temple, in `assets/maps/<id>.png`, 50 px per square. Adding one runs the same image jobs as an upload, with the grid filled in and everything hidden. Tokens: about 20 round pictures in `assets/tokens/<id>.svg`, readable at 40 px. Names are common words only (goblin, wolf, fighter), nothing taken from a publisher.
```ts
// starters.ts
export const STARTER_MAPS: readonly { id: string; name: string; cols: number; rows: number }[];
export const STARTER_TOKENS: readonly { id: string; name: string }[];
```

## 11. Data flow

- **Player move:** the page shows it at once and sends the public token id. The server checks moves are on, finds the token among visible ones, checks every covered square, commits, sends views, sends the result. On any refusal the token goes back.
- **Reveal:** commit, affected tiles get new addresses, the table view goes out, the page fetches only new tiles inside the light. Those squares stay black until drawn.
- **Hide:** commit, old addresses die, the view goes out, the page paints black at once, then fetches the changed tiles.
- **Table view change:** the page keeps the old picture and old tokens until the new tiles are ready, at most 2 s, then switches in one step. Holding never delays removal: with the same `key`, newly hidden squares go black and missing tokens go at once on the held picture too. When `key` changes, the table goes black and drops its old tokens at once.
- **Save fails:** the transaction rolls back, the result is `save-failed`, `storageFailed` appears on every DM page, and nothing changes on the table.
- **Reconnect or restart:** the page remembers which map it wants. If the first view has another map open and the wanted one still exists, it sends `map.open`. Tools stay off until that map is open.

## 12. Browser modules

`scripts/build.ts` joins every `*.css` file in a page's folder by name, so two authors can work on the DM page.
```ts
// src/web/dm/context.ts
export type Tab = 'map' | 'tokens' | 'maps' | 'setup';
export interface Stage {
  viewport(): Size; camera(): Camera; setCamera(c: Camera): void;
  onDraw(run: () => void): void;            // after each camera, size or view change
  readonly overlay: SVGSVGElement;          // covers the viewport, CSS px, for the grid steps
  setGridMode(on: boolean): void;           // hides tokens, areas and tools
}
export interface DmContext {
  send: Ask; view(): DmView | null; live(): boolean;
  onChange(run: () => void): void;          // new view, or live changed
  openMap(mapId: string): void;             // remembers the wanted map
  middleSquare(): Square;                   // nearest square to the middle of this screen
  showTab(tab: Tab): void;
  stage: Stage;
}
```

| Part | Files and exports |
|---|---|
| Map area | `main.ts`, `index.html`, `style.css`, `stage.ts`, `map.ts`, `tools.ts`, `areas.ts`, `measure.ts`, `table-tool.ts`. Provides `DmContext` and empty hosts `#tokens`, `#maps`, `#grid-steps`, `#campaign`, `#backups`. |
| Panels | `panels.css`, `tokens-panel.ts`: `createTokensPanel(host, ctx): { open(tokenId: string): void }`; `maps-panel.ts`: `createMapsPanel(host, gridHost, ctx): void`; `grid-steps.ts`, `upload.ts`; `campaign-panel.ts`: `createCampaignPanel(campaignHost, backupsHost, ctx): void` |
| Table page | `src/web/table/*`: `main.ts` (connection, messages), `board.ts` (geometry, canvas), `tokens.ts`, `hold.ts`, `measure.ts`, and `corners.ts` moved out of `main.ts` |

Hooks for tests: table tokens keep `data-col` and `data-row` and add `data-label`; `#board` has `data-picture="ready"` when every needed tile is drawn.

## 13. Automated checks

| Goal | Check |
|---|---|
| Upload | PNG, JPEG with rotation, and WebP show on both pages. SVG, GIF, text named `.png`, cut-short, over 30 MB, over 12000 px, over 100 million pixels, and an abort halfway: right error, no new row, no new files. |
| Grid | All grid vectors; property test that random grids are recovered from two marks. Browser: canvas lines match squares drawn in the test map, within 1 px, at all corners. |
| Table view | Camera and table vectors; every command refused while locked, from two devices; follow moves only after a pan. |
| Measuring | Distance vectors; line absent if either end is hidden, and gone on disconnect. |
| Tokens | Every token command from the DM; every command from the table role; the same refusal bytes for unknown, hidden, monster, edge and hidden square. |
| Nothing hidden leaks | **Leak test**, below. |
| Updates and backups | Edition kept after restart. A fake extra migration makes a backup first; a failing one changes nothing. Restore after the map was deleted and the app restarted. Phase 1 `state.json` imported with its fit. |
| Nothing lost | **kill -9**, below. A full disk (injected `SaveFailed`) rolls back. |
| Starter set | Starter files exist, match their stated size, and load with the network blocked. |
| Phase 1 still holds | Phase 1 latency, recovery and load tests. Moves under 250 ms, hide under 250 ms and reveal under 1 s, read from canvas pixels, on a 200 x 200 map with 100 tokens and 40 ms delay each way. |

**Leak test.** Run one script of commands on two servers. The campaigns differ only in hidden things: noise in hidden pixels, hidden tokens, private names, map names, and moves of hidden tokens. Do this in play, fit and load test modes with a fixed clock, from PNG originals. Record everything a table client receives: every message, and every HTTP status, header and body, tiles included. Replace random ids by order of appearance, sort tokens by square, drop the `Date` header. The two records must be byte for byte equal, including the number of messages. Then search both for planted marker words. Also request every dead tile address, every DM address and random ids, and expect identical 404s.

**kill -9 test.** A small child script calls `createApp` with a temporary data folder. The test sends random commands without waiting, kills it with `SIGKILL` at a random moment, starts it again and compares. Everything answered `ok` must be there. A sent command that was never answered may be there or not, but never in part. Repeat 20 times. Add one kill during `map.grid` and one between each step of a restore.

By hand: a Pi 4 with a large map at 1/4 scale, a real phone upload, and marker lines after moving the view away and back.

## 14. Risks and trade-offs

- **Whole-table reveal on weak Wi-Fi** may pass 1 s. First lower tile quality to 75, then `tilePx` to 40.
- **Pi drawing speed** is untested with a canvas under `matrix3d`. If slow, lower `K` before changing the approach.
- **`node:sqlite` is experimental.** Its use is limited to two files, so switching to `better-sqlite3` would be contained.
- **Each command flushes the disk on the main thread.** On a very slow disk every move waits. Accepted for the promise that nothing is lost.
- **`EXCLUSIVE` locking, `VACUUM INTO` and the rename on Windows** need an early test on Windows.
- **`sharp` is 30 MB** and needs a prebuilt file for the computer. Without one the app cannot start, and says so in the terminal.
- **Several `/table` pages can move player tokens.** Anyone on the Wi-Fi could do it. The DM sees the "two tables" banner and can turn moves off.

**Cut:** partial updates, cleaning up old backups in the app, uploaded token pictures (each would need its own masking of who may fetch it), a second tile resolution for small scales, deleting files at once when a map is deleted, progress for the "preparing" step, and keyboard play on the table page (the DM can move any token by keyboard).
