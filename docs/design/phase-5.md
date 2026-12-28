# Phase 5 technical design: Player phones

Figures marked (est.) are estimates. Behaviour marked (unproven) needs an early try on real devices.

## 1. Summary

A phone opens `/play`, trades the key in the code for a cookie, asks for a character over the WebSocket, and waits for a DM. Approvals and the allowed table live in `phones.json`, outside the campaign, so the database does not change. The code at the table is one more kind of handout. The phone draws the map with the table's own drawing code, moved to `src/web/common`. What the screens say is in [phase-5-interface.md](phase-5-interface.md). Whole views, the role table and the leak rules stay as in [phase-2.md](phase-2.md) to [phase-4.md](phase-4.md).

**Names.** `player.html`, `/player` and `src/web/player` already mean the page around YouTube's player. The new page is `phone` in file names and `/play` in the address. The role is `player`.

## 2. Assumptions

- An approval belongs to one browser at one address of the laptop. If the laptop's address changes, the cookie is not sent, and the DM approves again.
- Every player token that is not **Hidden from players** is offered to phones, if it is `known` (players could see it before, [phase-4.md](phase-4.md) section 7) or if no player token is known yet. So everyone can be picked before the first reveal, and later the name of an ally who waits in the dark is not given away.
- The laptop's network addresses are read once at the start, as for the table address now.

**Changes to the interface design.** Where the two differ, this list counts.
1. **No table may move tokens until the DM presses Allow, once.** Remembering the first one by itself would let a player who opens `/table` early take that place. The choice is kept across restarts.
2. **Phones lists the names it offers** (`Phones can pick: Kira, Tom.`), with `A new character is offered once players can see it on the map.` when some player tokens are left out.
3. **Each table has a two-digit number**, unique among those connected. A table that may not move shows it small at the bottom edge, `Screen 47: the mouse is off until the DM allows it.` The banner says `Screen 47 is new. Its mouse cannot move tokens yet.` **Allow**, and asks `Allow screen 47? Check that the screen at your table shows 47.` **Not now** (default) / **Allow**. Setup rows carry the number too. Size or address would not do, since a player's page can claim any size.
4. **The header button is hidden during table fit and the grid steps.** Requests wait. A second way to open the sheet is not worth it.
5. **No Undo of an approval.** **Remove** covers a mistake. The message is `Phone 47 now plays Kira.` alone.
6. **`Mac or iPad`** replaces `iPad` where an iPad calls itself a Mac.
7. **A map that fails is tried again by itself**, as at the table: `The map did not load. Trying again.` No button.
8. **At most 24 phones are approved**, so that they always fit in the 24 pages.
9. **A waiting request whose phone is away gives way** to a new one from the same network address. Otherwise closing a private tab would shut a player out for 10 minutes.
10. **New code**, a button under the code: `Make a new code? The old one stops working. Phones you approved keep playing.` **Keep** (default) / **New code**. It drops all waiting phones, for when someone who should not have the code keeps asking.
11. **The 30 seconds count for the network address too**, except on the laptop itself, or a private tab would get round them.
12. **The action bar grows** when its words need more room, as with text at 200%. The map keeps at least 200 px.
13. **When no name is offered and some are left out**, Phones says `No character can be picked yet. Open the table page and reveal a character once.`
14. **Words at the table can show once, upright, for a TV** (section 11).

## 3. Components

| File | Job | State | Package |
|---|---|---|---|
| `src/shared/protocol.ts`, `parse.ts` | Role, views, commands | changed | A |
| `src/shared/qr.ts` | QR encoder, one size only | new | A |
| `src/server/phones.ts` | Who a phone is, requests, approvals. No timers, files or sockets | new | A |
| `src/server/table-pass.ts` | The one table that may move tokens | new | A |
| `src/server/phone-desk.ts` | Commands of both, saving, the code and its address | new | A |
| `src/server/play-http.ts` | `POST /api/play` | new | A |
| `src/server/{auth,http,sockets,session,app,store,views,table-feed,campaign,shown-handout,handout-desk,setup,main}.ts` | Wiring | changed | A |
| `scripts/build.ts` | Page `phone`; `common/map.css` goes into `table` and `phone` | changed | A |
| `src/web/common/{board,tokens,art,turn,dom}.ts` | Moved from `table/` | moved | A, then B |
| `src/web/common/pad.ts` | Moved from `dm/` | moved | A, then B |
| `src/web/common/gestures.ts` | Press, drag, pinch and wheel, taken out of `dm/stage.ts` | new | A, then B |
| `src/web/common/qr-picture.ts`, `map.css` | Draws a code; styles of tokens and labels, from `table/style.css` | new | A, then B |
| `src/web/common/connection.ts` | `full` state | changed | B |
| `src/web/phone/{index.html,style.css,main,join,before,map-view,move}.ts` | The player page | new | B |
| `src/web/dm/phones.ts`, `phones.css` | Phones screen, header button | new | C |
| `src/web/dm/{main,context,setup,handout-bar,tokens-panel,stage}.ts`, `index.html` | Wiring | changed | C |
| `src/web/table/{handout,hold,main}.ts`, `style.css` | The code; a refused mouse | changed | C |

`network.ts`, `tiles.ts`, the database schema and `pi/setup-kiosk.sh` do not change.

**Encoder: our own.** The longest address, `http://192.168.100.200:65534/play#` and 8 characters, has 42 bytes. Version 4 at level Q holds 46. So one size (33 x 33) is enough, and there are no version tables. That is about 130 lines (est.) that never change, against a dependency to follow. An independent decoder, `jsqr`, is a dev dependency for the tests. If it cannot be used, any decoder that takes RGBA pixels will do.

## 4. Storage

`data/phones.json`, written like `devices.json` (mode 0600, replaced in one step, `.bad` if unreadable):

```ts
export interface PhonesFile {
  version: 1;
  /** Hash of the allowed table's cookie. */
  table: string | null;
  /** The players have seen a character at least once. Missing in an older file: false. False again when no player token is left. */
  seen: boolean;
  phones: PhoneRecord[];
}
export interface PhoneRecord {
  id: string; tokenHash: string; secure: boolean; number: number; device: DeviceWord;
  tokenId: string; expiresAt: string;                  // 180 days after the approval
}
// store.ts gains
loadPhones(): Promise<PhonesFile | null>;              // null: no phones and no allowed table
savePhonesNow(file: () => PhonesFile, commit: () => void): Promise<void>;   // as saveStateNow
savePhonesSoon(file: () => PhonesFile): void;          // as saveStateSoon; a failure is tried again by flush
```

- **Only hashes are saved**, as for DM devices. Requests, refusals, phones that are not approved and the key are in memory only.
- **What gives a right is on disk first:** approve and allow use `savePhonesNow`, and on failure nothing happened (`save-failed`). **What takes one away counts at once** and is saved soon: remove, release, a deleted character.
- **Restore** changes only `seen`, to false, also with `--restore` on the command line. Afterwards, and at every start, a phone whose token is not in the campaign loses its approval and picks again.
- **Deleting the file** forgets all phones and the table.

`state.json` gains `textBothSides: boolean`, beside `fit` because it too belongs to the table's hardware. Missing: true. A restore does not touch it.

## 5. Protocol

```ts
export type Role = 'dm' | 'table' | 'player';
/** `modules` is encodeSet of size x size squares; a set bit is dark. Without the quiet zone. */
export interface QrCode { size: number; modules: string }
/** The id of the code among handouts. */
export const CODE_ID = 'code';
export const PHONE_LIMITS = { pages: 24, approved: 24, waiting: 8, askAgainMs: 30_000, awayMs: 600_000 } as const;
export type DeviceWord = 'iPhone' | 'iPad' | 'Android' | 'Mac or iPad' | 'Computer' | null;

export type PlayerToken = Omit<TableToken, 'movable'>;
export type PlayerMap = Omit<TableMap, 'centre' | 'scale'>;
export interface PickRow { id: string; name: string; art: string; taken: boolean }     // id: random, for this run
/** Why this phone has no character. `gone`: deleted or hidden while it waited. `deleted`: while it played. */
export interface PlayerNews {
  id: number; kind: 'refused' | 'removed' | 'given' | 'gone' | 'moved' | 'deleted'; name: string;
}
export interface GuestView {
  role: 'player'; rev: number; stage: 'guest';
  characters: PickRow[];                               // in the order of the Tokens tab
  asked: { name: string; phone: number } | null;
  /** Stays until the next request. The page hides one that was dismissed. */
  news: PlayerNews | null;
  /** Server time from which it may ask. 0: now. */
  mayAskAt: number;
}
export interface GameView {
  role: 'player'; rev: number; stage: 'playing';
  /** tokenId is the public id, in `tokens`. Null: not visible, whatever the reason. */
  me: { name: string; art: string; tokenId: string | null };
  /** Not null: map null, no tokens, no turn, no tokenId. */
  cover: 'handout' | 'setup' | null;
  map: PlayerMap | null; tokens: PlayerToken[]; turn: PlayerTurn | null; playersMayMove: boolean;
}
/** `mine`: the shown turn is this phone's character's, also while its token is out of sight. Names can be shared, so the server decides. */
export type PlayerTurn = TableTurn & { mine: boolean };
export type PlayerView = GuestView | GameView;
export type View = DmView | TableView | PlayerView;

export interface WaitingPhone {
  id: string;                                          // of the request: new with every choice
  tokenId: string; name: string; art: string; number: number; device: DeviceWord;
  /** The phone that has this character now. */
  current: { id: string; number: number } | null;
}
export interface PlayingPhone {
  id: string; tokenId: string; name: string; art: string; number: number; device: DeviceWord; connected: boolean;
}
export interface DmPhones {
  waiting: WaitingPhone[];                             // oldest first
  playing: PlayingPhone[];                             // in the order of the Tokens tab
  offered: string[];                                   // names that phones can pick
  leftOut: boolean;                                    // some player token is shown to players but not offered
  code: { qr: QrCode; address: number; addresses: number } | null;      // address from 0. Null: no network
}
/** `number`: also in that connection's `welcome`. */
export interface TableScreen { id: string; number: number; mayMove: boolean }
```

| Type | Gains |
|---|---|
| `DmView` | `phones: DmPhones; tables: TableScreen[]; textBothSides: boolean` |
| `TableView` | `textBothSides: boolean`. Phones do not get it |
| `TableHandout` | `{ id: string; kind: 'code'; code: QrCode }` |
| `DmHandouts.up` | For the code: `id` is `CODE_ID`, `name` is empty |
| `CLOSE` | `full: 4429` |
| `welcome` message | `screen: number \| null`: the table's number, null for other roles |
| `TableStatus` | nothing |
| A new message to a table, `{ t: 'mouse'; allowed: boolean }` | Sent after `welcome` and when it changes. Not in `TableView`, which all tables share |

| Command | Role | Rule |
|---|---|---|
| `{ name: 'player.ask'; characterId: string }` | player | The checks, in order: playing already, `not-allowed`; id not on its list, `unknown-character`; too early, for the phone or its address, `wait`; the same character as now, ok; 8 waiting or another connected phone at its address waiting, `limit`. After the third new request in 30 s, from the phone or its address, `mayAskAt` is set as after a refusal, so the fourth gets `wait`. Cancelling does not lower the count. A new choice replaces the old one, with a new request id, at the end of the queue |
| `{ name: 'player.cancel' }` | player | Nothing asked: ok. Being approved this moment: `stale` |
| `{ name: 'player.release' }` | player | Gives up its character. Not playing: ok |
| `{ name: 'player.move'; key: string; from: Square; to: Square; input: MoveInput }` | player | Section 7 |
| `{ name: 'phone.approve'; requestId: string; replaces: string \| null }` | dm | `replaces` is `current.id` as the DM saw it; `stale` if it changed. Ended request: `answered` or `cancelled`. 24 approved: `limit` |
| `{ name: 'phone.refuse'; requestId: string }` | dm | As above |
| `{ name: 'phone.remove'; phoneId: string }` | dm | Not playing: ok |
| `{ name: 'phone.address'; index: number }` | dm | The final value, not a step. Out of range: `stale`. Changes the code at the table too |
| `{ name: 'phone.newCode' }` | dm | A new key, at once. All guests and requests are dropped (closed with 4401); approved phones stay |
| `{ name: 'table.allow'; tableId: string }` | dm | Gone: `stale`. That browser has no cookie: `not-allowed`. The DM page says `Screen 47 has no cookie. Reload that page, and allow cookies there.` |
| `{ name: 'table.text'; bothSides: boolean }` | dm | At any time, also with a fight, a handout or the code up. On disk before it counts, else `save-failed` |
| `{ name: 'handout.code' }` | dm | Shows the code. `busy` during fit or the load test, `no-network` without an address |
| `handout.hide` with `CODE_ID` | dm | Takes it down, as any handout |

New errors: `mouse-off` (a table that is not the allowed one), `unknown-character`, `wait`, `answered`, `cancelled`, `no-network`. Every existing command keeps its roles, so a player gets `not-allowed` for all of them, `token.move` too.

**Message size.** A phone may send 1 KB. A view for a phone is at most about 65 KB (est., 200 x 200 squares, 200 tokens).

## 6. Who a phone is

**Three cookies, three stores.** None is looked up in another's store, so a DM cookie never counts as a player, nor the reverse.

| Cookie | Over HTTPS | Set by | Known as |
|---|---|---|---|
| `dmtk` | `__Host-dmtk` | `/api/join` | A DM |
| `dmtk-player` | `__Host-dmtk-player` | `/api/play` | A phone |
| `dmtk-table` | `__Host-dmtk-table` | `POST /api/table`, if the request has no well-formed one | The allowed table, if the hash matches |

All are 32 random bytes, `HttpOnly`, `SameSite=Strict`, 400 days. The player's cookie is made when the key is accepted. An approval only saves its hash, so nothing has to be set over the WebSocket.

| State of a phone | Held in | WebSocket |
|---|---|---|
| Unknown: no cookie, or one from before a restart | nowhere | Accepted, then closed with 4401. The page says to scan the code |
| Guest: the key was accepted since the start, or it had a character since | memory, at most 64. An address (not the laptop) with 8 guests that are neither connected nor waiting loses its own oldest one first | `GuestView`. `asked` makes it a waiting one |
| Approved | memory and file | `GameView`, the same connection when the answer comes |

- **The key** is 8 characters of `ABCDEFGHJKMNPQRSTVWXYZ23456789`, new at each start and with **New code**, compared in constant time, and never logged.
- **Wrong keys:** 5 a minute lock that address for a minute. They are counted apart from join codes. There is no lock on everyone: 39 bits do not need it, and one guest could shut out all phones.
- **One connection for one phone.** A new one closes the old with `replaced`, whatever its `client` value, so two tabs cannot both play.
- **Numbers** are 10 to 99, random, unique among known phones, given with the first request.

**The table's permission**
- `token.move` from a table is refused with `mouse-off` unless its cookie is the allowed one. This is checked before anything else about the move, so the answer tells nothing.
- **Only Allow gives it**, and it replaces the old one. After this update the table's mouse is off until the DM has pressed it once.
- **The cookie:** the table page sends `POST /api/table` before it connects. The server sets a cookie only if none came. A `GET` must not set it: browsers leave a `SameSite=Strict` cookie out when a link on another site opens the page, and the good one would be overwritten. If the request fails, the page connects anyway, asks again every 5 s, and connects once more when it has the cookie, since the server reads it only then.
- **Only `token.move` has the gate.** `fit.*` and `test.*` from tables work only while exactly one table is connected and the DM has opened them, and they move no token. `table.status` and `sound.status` must work for every table, or the DM page could not describe a second one. The cost: a stranger's `/table` can still block fit, as the README says now.
- **Existing tests:** `Client` in `test/server/helpers.ts` sends one fixed table cookie by default, and the test apps start with a `phones.json` that allows it (browser tests: a cookie in the context). Tests of the gate start without.

## 7. Server interfaces

```ts
// auth.ts exports what it has for the DM's cookie, for the other two
export function deviceCookie(kind: 'player' | 'table', secure: boolean): {
  /** Hashes of the well-formed values. */
  read(header: string | undefined): string[];
  make(): { hash: string; header: string };
};

// phones.ts. Refusals throw Refused
export interface Character { id: string; name: string; art: string; shown: boolean; known: boolean }
export interface PhonesOptions {
  saved: readonly PhoneRecord[]; seen: boolean; key: string;
  now(): number;                                       // the clock that clients are told
  characters(): readonly Character[];                  // all players, in the order of the Tokens tab
}
export type AdmitResult =
  | { ok: true; cookie: string | null }                // null: it has one already
  | { ok: false; error: 'wrong-key' | 'full' } | { ok: false; error: 'locked'; retryAfterSec: number };
export interface Phones {
  admit(o: { cookies: string | undefined; secure: boolean; address: string; own: boolean; key: unknown; userAgent: string | undefined }): AdmitResult;
  check(cookies: string | undefined, secure: boolean): string | null;                  // the phone's id
  isKnown(phoneId: string): boolean; isApproved(phoneId: string): boolean;
  joined(phoneId: string, address: string, own: boolean): void; left(phoneId: string): void;
  /** The private id of its character. The only source of it. */
  tokenOf(phoneId: string): string | null;
  ask(phoneId: string, characterId: string): void; cancel(phoneId: string): void; release(phoneId: string): void;
  /** Checks and holds the request. `records` is called when the write starts, so that two overlapping saves lose nothing. `commit` throws 'stale' if the character has gone. */
  approve(requestId: string, replaces: string | null): { records(): PhoneRecord[]; commit(): void; giveUp(): void };
  /** Drops all guests and requests. Gives their ids. */
  newKey(key: string): string[];
  refuse(requestId: string): void; remove(phoneId: string): void;
  /** Call after every change of the campaign, and each minute. Drops what is out of date. True if anything changed. */
  tidy(): boolean;
  guest(phoneId: string): Omit<GuestView, 'rev'>;
  dmPart(): Pick<DmPhones, 'waiting' | 'playing' | 'offered' | 'leftOut'>;
  records(): PhoneRecord[];
  /** The players have seen a character at least once, and there still is a player token. Saved in the file. */
  hasSeen(): boolean;
}

// table-pass.ts
export interface TablePass {
  joined(connId: string, hash: string | null): { number: number };
  left(connId: string): void; mayMove(connId: string): boolean;
  hashOf(connId: string): string | null;               // for allow
  set(hash: string): void;
  part(): Pick<PhonesFile, 'table'>;
}

// phone-desk.ts
export type PhoneCommand = Extract<Command, { name: `phone.${string}` | 'table.allow' | 'player.ask' | 'player.cancel' | 'player.release' }>;
export interface PhoneDesk extends Pick<Phones, 'admit' | 'check' | 'isKnown' | 'isApproved' | 'joined' | 'left' | 'tokenOf' | 'guest' | 'tidy'> {
  pass: Pick<TablePass, 'joined' | 'left' | 'mayMove'>;
  run(actor: Actor, cmd: PhoneCommand): Result | Promise<Result>;
  code(): QrCode | null;                               // http://<address>:<plain port>/play#<key>
  dmPart(): DmPhones;
  onChange(listener: (urgency: Urgency) => void): void; close(): void;
}

// session.ts. For a player, Actor.clientId is the phone's id, never what the page sent
tableJoined(connId: string, clientId: string, address: string, tableHash: string | null): void;
playerJoined(connId: string, phoneId: string, address: string, own: boolean): void;
playerLeft(connId: string, phoneId: string): void;
readonly phones: Pick<PhoneDesk, 'admit' | 'check' | 'isKnown' | 'isApproved'>;

// table-feed.ts gains
player(own: { tokenId: string; name: string; art: string }): Omit<GameView, 'rev'>;
mapKey(): string;
// views.ts: named fields only, like tableView, and never made from a TableView
export function gameView(p: Omit<TableParts, 'rev' | 'sound'>, own: { publicId: string | null; name: string; art: string }): Omit<GameView, 'rev'>;
// campaign.ts: MoveRequest gains `from?: Square`; readPlayers gives Character[]
// handout-desk.ts: options gain `code(): QrCode | null`; HandoutDesk gains
refreshCode(): void;                                   // another address: put again if it is up. Cancels no handout on its way
// shared/qr.ts: byte mode, version 4, level Q, the mask with the lowest penalty. Throws above 46 bytes
export function encodeQr(text: string): QrCode;
// app.ts: AppOptions.phoneKey (tests only), App.phoneKey
```

**A phone's view.** The session answers `viewFor` with `phones.guest(...)`, or with `feed.player(...)` for an approved one.
- **Its own token.** The approval holds the private id. The feed translates it into the public id in the same step that names the tokens, so `me.tokenId` always belongs to that view. When the token is hidden the public id dies and `me.tokenId` is null. When it returns there is a new one. The phone never stores it.
- **Reused:** public ids, tile addresses, map key, turn. A tile address needs no sign-in, as at the table, and dies on a hide.
- **`cover`** is `setup` unless the activity is `play`, else `handout` if one is up that is not the code.
- **`rev`** is a number of the connection. Sockets compare the text of the view with the last one sent there and send nothing if it is the same. So a private change makes no message and no gap in the numbers.
- **Seen by players:** an approved phone counts like a connected table for `known` ([phase-4.md](phase-4.md), section 7). Otherwise the turn words would fail while no table is on. It counts only while `cover` is null, and `keepTableTurn` runs again when the cover ends, so that an ally revealed and hidden again behind a handout does not become known. Tables count as before.

**`player.move`**, in one step without `await`:
1. No approved character: `not-allowed`. Covered: `cannot-move`. `key` is not the map key now: `stale`.
2. `applyMove` with the token from the approval, on the table's map. Its checks stay in order: `moves-off`, then visible, on the map, revealed, all as `cannot-move`. New, for players only and after "visible": `from` is not where the token is, `stale`. `campaign.ts` turns every other refusal into `cannot-move`; this one must get through, and only from there. So a late **Move here** cannot undo what the DM just did.

`applyMove` stays the only code that moves a token.

**Roles.** Several places treat every role but `dm` as a table (`viewFor`, `forget`, `upgrade`, `logConnected`). Each becomes an exhaustive `switch` on `Role`, so that a missing case does not compile.

**Connections and limits**

| Limit | Value |
|---|---|
| Player pages | 24, counted apart from tables and DMs. An approved phone that finds it full takes the place of a guest, one without a request first |
| Guest pages from one address | 4. The laptop itself is exempt |
| New WebSockets | 20 in 10 s for each address, in a bucket of its own for players |
| Commands of one phone | 5 a second, else `busy` |
| New requests | 3 in 30 s for each phone and each address. The laptop itself: for each phone only |
| Moves of all phones | The first move of each phone in a second always passes. Further ones share 10 a second, else `busy`. A guest's is refused before it is counted. The DM has no limit |
| Moves of tables | As now, but only those of the allowed table are counted: `mouse-off` is answered before the count |
| Table pages | 16 as now. When they are full, the allowed table takes the place of another |
| Unsent bytes, grouping | 256 KB, 50 ms, as a table |
| TCP connections | Unchanged. A phone uses at most 7 of the 50 for its address |

**Order at an upgrade with `role=player`:** the guard (403), path (404), role and client (400), rate (429), cookie, then room. An unknown cookie or no room is accepted first and closed with 4401 or 4429, since a browser cannot read a refused upgrade. `mayActAsDm` is not asked, so phones work over plain HTTP with HTTPS on. The heartbeat closes a phone with 4401 once `isKnown` is false.

## 8. HTTP

| Route | Behaviour |
|---|---|
| `GET /play`, `/web/phone.js`, `/web/phone.css` | No sign-in, on both ports, the same page headers |
| `POST /api/play` | `{ key: string \| null }`, at most 1 KB |
| `POST /api/table` | `{}`, at most 1 KB, no sign-in, both ports. The checks of `/api/play` before the key. 200, with `Set-Cookie` if the request had no well-formed table cookie |

**Order of checks on `POST /api/play`:** Host and `Origin` (403); method (405); size, type, JSON (413, 415, 400); **a known cookie, guest or approved: 200, and the key is not looked at**; address locked (429 `{ error: 'locked', retryAfterSec }`); wrong key (401 `wrong-key`); 64 guests that are all connected or waiting (503 `full`); else 200 with `Set-Cookie`.

## 9. Races

| Case | Result |
|---|---|
| Two DMs answer one request | The first counts. The second gets `answered` |
| Two DMs approve two phones for one character | The second gets `stale`, since `replaces` no longer fits, and sees the first |
| Cancel, or another choice, before Approve arrives | `cancelled` |
| Cancel while the approval is being written | The phone gets `stale`, then the map. It can release |
| The character is deleted while the approval is being written | `stale`. The phone gets `gone`, and the file is written again |
| Approve when others wait for that character | They get `given` |
| DM moves the token as the player presses **Move here** | `stale` if the DM was first, else the DM's move is the last |
| Remove as a move is on its way | One of them is first. After the remove: `not-allowed` |
| Restart with the old code on a screen | Old key: 401. An approved phone is let in by its cookie |
| Restart during an approval | On disk: approved. Not on disk: scan again |
| Two tabs | The newer one plays. The older says so and does not try again by itself |
| A handout as another DM shows the code | The later one is up |
| Any command during a restore | `busy`. Views stay as they were until it ends |

## 10. Player page

```ts
// common/connection.ts: ConnStatus gains { state: 'full' }, after 4429. It goes on trying by itself.
// Connection gains reconnect(): connects again although all is well, for a new cookie
// common/gestures.ts: moved out of stage.ts with no change in behaviour. Points: CSS px from the host's top left
export interface Gesture {
  drag?: { move(at: Point): void; drop(at: Point): void; cancel(): void };             // without it, dragging pans
  tap(at: Point): void;
}
export interface GestureOptions {
  host: HTMLElement; ignore: string;                   // selector of parts that are not the map
  isReady(): boolean; choose(at: Point): Gesture;
  size(): Size; picture(): Size; camera(): Camera; setCamera(next: Camera): void;
  zoomFromMiddle(): boolean; onPanEnd(): void;
}
export interface Gestures {
  isPressed(): boolean; cancelDrag(): boolean;
  /** Ends a press that would act on what is gone. A pan goes on. */
  dropPress(): void;
  /** Every finger that is down does nothing more. */
  spend(): void;
}
export function createGestures(o: GestureOptions): Gestures;
// common/tokens.ts: null at the table, with labels for both long sides. A phone has them once
export interface PhoneTokens { own(): string | null; name(token: PlayerToken): string; press(tokenId: string): void }
export function createTokenLayer(host: HTMLElement, art: Art, phone: PhoneTokens | null): TokenLayer;   // draws PlayerToken
// common/qr-picture.ts: white, with a quiet zone of 4 modules. The caller sets its size
export function qrPicture(code: QrCode, label: string): SVGSVGElement;
/** The largest side in CSS px, at most `max`, at which a module is a whole number of screen pixels. */
export function qrSide(code: QrCode, max: number, dpr: number): number;
// phone/move.ts: pure, so that it is tested without a browser
export type Moving = { state: 'off' } | { state: 'choosing' | 'sending'; key: string; from: Square; to: Square | null };
export function followView(now: Moving, view: GameView): { next: Moving; wasMoved: boolean };
```

**Start:** with a key in the address, `POST /api/play`, then `history.replaceState` once it is accepted, then connect. Without one, connect at once. 4401 right after an accepted key means that cookies are blocked. 4401 after a view of this page load means a restart. Otherwise the page says to scan.

**Map: what is shared and what is new**
- **Pan and zoom:** `shared/camera.ts` and `common/gestures.ts`, the same code as the DM page. The phone's "picture" has 12 units a square, so the camera's greatest zoom, 8, is the 96 px a square that the design asks for.
- **Tiles:** `common/board.ts`, as at the table. It draws the tiles in view into one canvas and frees each one, so no tile stays in memory. The phone passes the map with `scale: 1` and `centre` as the middle of its area. `lit` is the view and half a view more on each side, rounded out to 4 squares.
- **When it is drawn again:** when the view leaves that area, or the zoom changes by a factor of 1.4 from the last drawing. In between, the canvas is only moved and scaled with CSS. Tokens too are drawn again 100 ms after a zoom ends, not in each frame.
- **Memory:** `pxPerIn` is limited so that a canvas has at most 6 million pixels: 24 MB, 48 MB while two exist, whatever the map. The whole 200 x 200 map asks for up to 625 tiles once, 5 at a time.
- **One change in `board.ts`:** when the detail differs, the old canvas is drawn scaled as a stand-in under the new one, black squares included, and the tiles still load. The table gets this too.
- **New:** `map-view.ts` joins these, centres, follows and draws the outline.

**Browser rules (iOS Safari 16.0, Android Chrome, plain HTTP)**
- No `crypto.randomUUID`, wake lock, clipboard, vibration or service worker. No CSS nesting in `map.css` or `phone/style.css`.
- **The page must not import `shared/parse.ts` or `shared/grid.ts`.** Their regular expressions look behind, which Safari before 16.4 cannot read, and the whole script would fail. A unit test searches the built `phone.js` for `(?<=` and `(?<!`.
- `touch-action: none` on the map only. `gesturestart` is prevented there. Heights use `100dvh`.

## 11. DM page and table page

```ts
// context.ts
openPhones(): void;
// dm/phones.ts: the screen in openSheet, the header button, the row in Setup, the messages
export function createPhones(ctx: DmContext): { open(): void };
// handout-bar.ts: showOrHide(ctx, CODE_ID, up) sends handout.code or handout.hide
```
- **Table:** the code is a kind of content in `table/handout.ts`. So it already covers the map, ends a hold, hides the turn words, comes down for fit, the load test and a restore, and is gone after a restart. It ignores the video's corner. Each square is `qrSide(code, innerHeight / 3, dpr)`, centred at 20% and 80%. On a 768 px high screen a module is 6 px.
- **`hold.ts`** shows `This screen cannot move tokens.` for `mouse-off`.
- **Banner with Allow:** when no connected table may move, for each of the first two. Otherwise only the rows in Setup.
- **Messages:** `answered`, `cancelled`, `stale` and `limit` have words of their own. For `limit`: `24 phones are approved. Remove one first.`
- **README** (A): joining, removing, a new laptop address, `phones.json`, the table's permission, plain HTTP, that a handout covers the map on the screens but is no lock (revealed squares behind it still reach the table page), and that names on the list are told to anyone with the code.

### Words at the table once, for a TV

The switch in Setup sends `table.text`. When it is off, every text at the table shows once and upright.
- **Drawn once:** token labels and numbers (`common/tokens.ts`), the measured distance (`table/measure.ts`), text handouts and the words of the code (`table/handout.ts`).
- **Hidden by the page's styles:** the turned copies `#turn-top`, `#message-bottom` and `#lost-bottom`, by `body[data-text="once"]`.
- **Text handouts:** `textPlaces` in `shared/handout-box.ts` gives the boxes to the table page and to the preview on the DM page, so `Too long to read` always matches. Once: one box on the whole area that is clear of the video. Letters still end at 96 px.
- **Before the first view** the table page uses what the last view said, from its `localStorage`, for `Waiting for the DM's computer…`.

**A late table cookie:** the page connects again for it, but waits while a load test measures.

## 12. Work packages

**First commit, by A, so that all can start.** Typecheck and all existing tests must pass.
- Types, `parse.ts` with every new command, `COMMAND_ROLES`, `encodeQr`, `qr-picture.ts`, both finished and tested.
- Empty values: `welcome.screen`, no `mouse` message yet, `phones: { waiting: [], playing: [], offered: [], code: null }`, `tables: []`. New commands answer `not-allowed`. `role=player` is closed with 4401. The table gate is off.
- The moves into `common`, and `gestures.ts` with `stage.ts` using it. This is a pure refactoring; the existing browser tests prove it. `test/unit/turn.test.ts` gets the new path.
- `scripts/build.ts`, `/play`, a stub of each new page file, hosts and stubs in `dm/index.html`, `dm/main.ts` and `table/handout.ts`, empty `phones.css`, `jsqr` in `package.json`, `phone` in `fakePages`.

After that no file has two owners:

| Package | Owns | Tests |
|---|---|---|
| **A. Server and shared** | `src/shared/*`, `src/server/*`, `scripts/build.ts`, `package.json`, `README.md`, `docs/table-test.md` | `test/server/*`, `test/unit/*` but B's two, `test/e2e/{helpers,real-helpers,dm-client,phone-client,phones-real.test}.ts` |
| **B. Player page** | `src/web/phone/*`, `src/web/common/*` | `test/unit/{phone-move,connection}.test.ts`, `test/e2e/phone*.test.ts` but A's two |
| **C. DM and table page** | `src/web/dm/*`, `src/web/table/*` | `test/e2e/{dm-phones,table-code}.test.ts`, all other existing browser tests |

B and C need only the first commit to start, each in its own worktree, and A's server for their end-to-end tests. If C needs a change in `common`, B makes it. `phones-real.test.ts` needs all three and comes last.

### Automated checks

| Goal | Check |
|---|---|
| 1. Scan | `phones-real`: a JPEG screenshot of the real table page (the server's process lets sharp read only JPEG), each half decoded alone by `jsqr`, both the same address. A new browser context opens it and shows the list. The same for the DM page. `encodeQr`: 200 random texts of 1 to 46 bytes decoded; 47 throws; format bits of level Q, mask 0 `011010101011111` and mask 7 `010101111101101` |
| 2. Approve, refuse, remove | Every row of section 9. Every check of `player.ask`. A failed write approves nobody. Removed: the next message has no map |
| 3. Own token only | A phone sends every command in `COMMAND_ROLES`: all but its own are `not-allowed`. `player.move` with an extra `tokenId` or `mapId` moves its own. Another cookie on `/ws?role=table`: `mouse-off`, before and after a restart, until **Allow**. The allowed mouse moves while two other tables send moves without pause, and gets in when 16 others are connected. `POST /api/table` keeps a cookie that came. **New code**: old key 401, approved phones stay. A DM cookie as a player and the reverse: 4401. The lock, `from` and `key` |
| 4. Return | Stop and start the server, block and unblock the proxy, close and open the page: the same character, no press. After a restore without the token: `deleted` |
| 5. Nothing hidden | The leak test below |
| 6. Speed | Move on a phone page to DM page, table page and second phone within 250 ms, 200 x 200 squares, 100 tokens, 24 phones |
| Nobody starves | 24 phones that reconnect and move at the limit: table and DM connect, and a DM's move takes under 250 ms |
| HTTPS | With a certificate, a phone joins and moves over plain HTTP, and the DM page there is still refused |
| Small and old | 320 px, text at 200%, landscape; the built script has no look-behind |

**Leak test.** A recorder like the table's for each phone, in the same two campaigns. The table's record goes on as now. New random values (cookies, phone ids, `news.id`, the code's modules, since the ports differ) are replaced by their order.

| Client | Steps |
|---|---|
| **Approved phone, playing Kira** | Connected from the first step to the last, through play, fight, handouts, fit, load test and the other map. Records equal byte for byte, numbers and count of messages too. Own token in the dark (quiet) and off the map (busy): the same bytes. In every covered step: no map, no tokens |
| **Guest with the key** | From "hidden ones left" to the end, since until then the busy campaign has a player whom the list names by design. Equal records, and no message at all from private steps |
| **Guest, all of the script** | A separate test in the busy campaign only: every message is a beat or a list whose rows are exactly the players that are not hidden, and has only the fields of `GuestView` |
| **No key, wrong key** | Equal answers to `/api/play`, then 4401 and nothing else |
| **Moves** | To a hidden square, off the map, while hidden, while covered, with a wrong `from` while hidden, with an old `key` while covered: one equal answer |
| **Only a phone, no table** | Reveal and hide an ally behind a handout, then give it the turn: no name |
| **Guest on the list** | A player token added in the dark, once another is known: nothing is sent |
| **Removed phone** | After the step in which it is removed: no tile address, token or turn |
| **Ids** | No id that the DM page got, tokens above all, is in what any phone received. The table's record has no name, number or id of a phone |

By hand: iPhone and Android scanning from every seat under the projector; lock and wake; a private tab; an iPhone on iOS 16; Chrome with "Always use secure connections"; the Pi after a power cut.

## 13. Risks and trade-offs

- **One press of Allow after the update.** A DM who does not read the banner finds the mouse off. The table page says so itself.
- **Plain HTTP.** Someone with the skill on the Wi-Fi can copy a phone's cookie and move that character until it is removed. They cannot see more than the phone does.
- **The gestures move out of `stage.ts`** in the first commit, and a slip breaks the DM page. If the browser tests find trouble, copy nothing: stop and mend it there.
- **Loading the whole of a large map** on a slow phone is (unproven). If slow, start the whole-map view at 8 px a square.
- **A cookie set over plain HTTP to an IP address** and kept for months on iOS is (unproven). If it is lost, the DM approves again.
- **The Pi's browser writes cookies a little late.** A power cut in the first half minute can lose the table's cookie, and it needs **Allow**.
- **A remove whose save fails** counts until the restart only. It is tried again at every change and at exit.
- **24 views are made for each change.** About 1.6 MB for the largest map (est.). If the speed check fails, make the shared part once.

**Security review:** the key and its limits, the three cookies, the table's permission, `player.move`, the pick list, `gameView`, and the leak test.

**Cut:** a database change; a dependency for the code; other code sizes; a second drawing or panning module; the header button during fit; undo of an approval; the gate on fit and status messages; a longer life of an approval by use; requests that survive a restart; a list of blocked phones; partial updates.
