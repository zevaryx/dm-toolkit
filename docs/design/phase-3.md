# Phase 3 technical design: sound

Figures marked (est.) are estimates. Behaviour marked (unproven) needs an early try on real devices.

## 1. Summary

The server remembers what plays; one chosen device makes the sound. The output device gets a small, nameless `SoundOut` inside its normal view and brings its audio in line with it. The library lives in `campaign.db` and is fetched over HTTP only when it changes, so views stay small. YouTube's script runs only in a tiny page on its own port, framed by the table and DM pages. No new packages. What the screens say is in [phase-3-interface.md](phase-3-interface.md). Whole views, the role table and one transaction per saved change stay as in [phase-2.md](phase-2.md).

## 2. Assumptions

- What plays, **Bring back**, the output for sounds and the laptop for videos are kept in memory. After a restart nothing plays, the output is the table and there is no laptop yet. Volumes and the video corner are saved.
- `This device` means this browser tab. Its `clientId` moves to `sessionStorage` (DM page only), so it survives a reload. A second tab is another device. A duplicated tab copies the id and takes over; the old one shows `Not connected`.
- With several tables, the one connected longest plays.
- A sound that has played may be fetched whole by a table client until the server restarts, the sound is deleted or a backup is restored.
- The library belongs to the app, not to a campaign. Restoring a backup keeps the current library.
- Starter files are free to redistribute and MP3, since Ogg needs Apple 18.4 or later.

**Changes to the interface design**
1. **Quick effects are not loaded ahead on the table.** That would give any `/table` client sounds nobody has heard. They are loaded ahead on a DM device. On the table the first play fetches the file (about 150 ms for 100 KB, est.), and later plays use memory. A first play over about 500 KB may miss 250 ms.
2. `Not sent. Try again.` covers the way from the DM device to the server. An effect that then reaches the output too late is dropped without a message.
3. Streamed music may have a short gap where it loops. Ambience and short sounds do not.

## 3. Components

| File | Job | State | Package |
|---|---|---|---|
| `src/shared/protocol.ts`, `parse.ts` | Types, roles, validation | changed | A |
| `src/shared/player-origin.ts` | Address of the page on the next port | new | A |
| `src/shared/table-view.ts` | Adds `videoArea` | changed | A |
| `src/server/sound-format.ts` | Type, length and title removal, from bytes | new | A |
| `src/server/sound-files.ts` | `data/sounds`: keep, open, sweep | new | A |
| `src/server/sound-library.ts` | Rows and rules, SQL only | new | A |
| `src/server/sound-desk.ts` | What plays, outputs, positions, addresses | new | A |
| `src/server/starter-sounds.ts` | Starter list. Not shared, so it is never bundled into a page | new | A |
| `src/server/upload-http.ts` | Receiving a file, moved out of `pictures-http.ts` | moved | A |
| `src/server/sounds-http.ts` | Upload, library list, audio files | new | A |
| `src/server/player-http.ts` | The second listener | new | A |
| `src/server/video-check.ts` | Checks a YouTube link | new | A |
| `src/server/{schema,db,campaign-check,session,table-feed,views,sockets,http,setup,app,main}.ts` | Wiring, version 2, ports | changed | A |
| `src/web/common/connection.ts` | Adds lateness, server time, stable DM id | changed | B |
| `src/web/common/{output,audio-engine,loop-points,video-frame,video-messages}.ts` | Making the sound | new | B |
| `src/web/player/{index.html,main.ts,style.css}` | The page around YouTube's player | new | B |
| `src/web/table/*`, `scripts/build.ts` | Table page; `youtube-player.ts` goes | changed | B |
| `src/web/dm/*` | Sound tab, player place, outline, banners | changed | C |
| `assets/sounds/*` | Starter files and `CREDITS.md` | new | D |

`pi/setup-kiosk.sh` does not change. It already allows sound, and the table page works out the player address itself.

## 4. Storage

`data/sounds/<fileId>`: one file per upload, 22-character id, no extension, mode 0600, never changed. Starter sounds are played from `assets/sounds/<id>.<format>` and are not copied.

**Schema, version 2**
```sql
CREATE TABLE sound (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('music','ambience','effect')),
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL CHECK (source IN ('file','starter','youtube')),
  ref TEXT NOT NULL,                     -- file id, starter id or video id
  format TEXT CHECK (format IN ('mp3','m4a','ogg','wav')), duration_ms INTEGER,
  volume INTEGER NOT NULL DEFAULT 100 CHECK (volume BETWEEN 10 AND 100),
  loop INTEGER NOT NULL DEFAULT 1, quick INTEGER UNIQUE CHECK (quick BETWEEN 0 AND 8),
  CHECK ((source = 'youtube') = (format IS NULL) AND (source = 'youtube') = (duration_ms IS NULL)),
  CHECK (source <> 'youtube' OR kind <> 'effect'), CHECK (quick IS NULL OR kind = 'effect')
) STRICT;
CREATE TABLE sound_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  music INTEGER NOT NULL DEFAULT 50, ambience INTEGER NOT NULL DEFAULT 40, effects INTEGER NOT NULL DEFAULT 60,
  corner TEXT NOT NULL DEFAULT 'bottom-right', starters_added INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO sound_settings (id) VALUES (1);
```

**Version 3** adds where a video plays. Links from before play on the laptop.
```sql
ALTER TABLE sound ADD COLUMN on_table INTEGER NOT NULL DEFAULT 0
  CHECK (on_table = 0 OR (on_table = 1 AND source = 'youtube'));
```

- **Starters.** The migration makes only tables. After opening, and after a restore, if `starters_added` is 0 the app inserts the starter rows and sets it to 1 in one transaction. One path covers first start, update and restore. **Put back** inserts listed starters with no row, up to 500 sounds.
- **Note, 2026-12-29: sound packs.** The starter sounds are now the pack **Basics**, one of 16 packs with 181 built-in sounds. The bullet above and `sound.starters` and `startersMissing` below describe the design before packs. Schema version 6 adds `sound_pack` (which packs are on, and which were ever filled: only the first time on adds sounds, and an import or a restore keeps what this library says about that), `sound.pack` and `sound.putBack` replace `sound.starters`, and the view lists each pack in place of `startersMissing`. See `src/shared/sound-packs.ts` and `src/server/sound-library.ts`.
- **Backups.** `filesInUse()` also returns `soundIds`. A backup without a `sound` table names none; any other read error still means nothing is swept.
- **Sweep.** At start only. Removes files that neither the live data nor any backup names. Delete and restore never remove a file.
- **Restore.** If the live library can be read, also one of version 2 that the updated app has not opened yet, `prepareNext` replaces `sound` and `sound_settings` in the migrated copy with the live rows. If it cannot be read (`--restore` on damaged data), the backup's own library is used. `checkCampaign` checks ids, names, tags and ranges. A missing sound file is not an error; the row shows `File missing`.
- **Saving a file:** write in `data/tmp`, check, clean, flush, rename, then commit the row. Free space is kept as for pictures.

## 5. Sound files: type, length, titles

**Choice.** Small parsers on the server, in TypeScript. A package would be one more thing to trust. Measuring in the browser trusts the client and fails for formats that browser lacks. The parsers prove the container, codec and length, not that every frame decodes. If decoding fails, the output reports `cannot-play`.

```ts
// sound-format.ts
export type SoundFormat = 'mp3' | 'm4a' | 'ogg' | 'wav';
export interface Patch { at: number; bytes: Uint8Array }          // same length as what it replaces
export interface SoundFacts { format: SoundFormat; durationMs: number; patches: Patch[] }
export class SoundRefused extends Error { code: 'not-a-sound' | 'damaged' }
export interface Bytes { size: number; read(at: number, length: number): Promise<Buffer> }  // short at the end
export function sniff(head: Buffer): SoundFormat | null;          // first 12 bytes
export function inspect(file: Bytes, signal: AbortSignal): Promise<SoundFacts>;
export function oggCrc(page: Uint8Array): number;                 // checksum field zeroed
```

**Limits that prevent a hang:** at most 64 KB per read except `moov` and Ogg comments; every loop moves forward by at least 1 byte and has a fixed step limit; no recursion; sizes are checked against the file before use; 10 s in total. One check at a time. Buffers are memory-safe, so no child process.

| Format | Accepted | Length | Titles removed in place |
|---|---|---|---|
| MP3 | Layer III. Three matching headers in the first 64 KB after ID3v2, then every header is walked. More than 10% unreadable is `damaged`. | Sum of samples / rate | ID3v2 content, ID3v1 and APEv2: zeroed |
| WAV | PCM 8 to 32 bit, float 32, or extensible with those | `data` bytes / byte rate | Chunks other than `fmt ` and `data` become `JUNK`, zeroed |
| M4A | `ftyp`, one `moov` up to 8 MB, a sound track `mp4a` with AAC. `drms`, `enca`, ALAC and fragmented files are `damaged`. | `mdhd` duration / timescale | `udta`, `meta`, `uuid` and tracks that are not sound become `free`, zeroed |
| Ogg | First page is Vorbis or Opus | Last page of that stream | Comment packet becomes an empty one plus zeros; page checksums redone |

Everything is patched at the same length, so offsets stay valid. Chapter titles stored in the media data of an M4A may stay; accepted.

| Vector | Result |
|---|---|
| MP3 header `FF FB 90 00` | 417 bytes, 1152 samples, 44100 Hz; 1000 frames are 26122 ms |
| MP3 header `FF F3 40 00` | 104 bytes, 576 samples, 22050 Hz |
| WAV, 176400 bytes/s, 352800 data bytes | 2000 ms |
| M4A, timescale 44100, duration 441000 | 10000 ms |
| Vorbis 48000 Hz, last granule 96000 | 2000 ms |
| Opus, pre-skip 312, last granule 96312 | 2000 ms |
| `oggCrc("123456789")` | `0x89A1897F` |

An effect over 60.5 s is refused.

## 6. Protocol

```ts
export type SoundGroup = 'music' | 'ambience' | 'effect';
export type ScreenCorner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';
export interface Volumes { music: number; ambience: number; effect: number }   // 0..100, steps of 10
export const SOUND_LIMITS = {
  bytes: 50 * 1024 * 1024, sounds: 500, ambience: 6, effects: 12, quick: 9,
  effectMs: 60_500, lateMs: 2000, name: 40, tags: 10, tag: 20,
} as const;

/** All an output device is told. No names, tags or library ids. */
export interface OutItem {
  playId: string; url: string;               // /sound/<address>
  volume: number; loop: boolean; durationMs: number;
  atMs: number;                              // position now. Used only to start a playId not playing yet
}
export interface OutEffect { playId: string; url: string; volume: number; ageMs: number }  // since the tap
export interface OutVideo {
  playId: string; videoId: string; group: 'music' | 'ambience'; volume: number; loop: boolean;
  atMs: number; corner: ScreenCorner;
}
export interface SoundOut {
  volumes: Volumes; music: OutItem | null; ambience: OutItem[]; effects: OutEffect[]; video: OutVideo | null;
  warm: string[];                            // quick effects to load ahead. Always [] for a table
}

export type PlayState = 'starting' | 'playing' | 'paused' | 'waiting' | 'blocked' | 'failed';
export type PlayProblem = 'cannot-play' | 'missing'                       // files
  | 'no-embed' | 'gone' | 'no-internet' | 'no-player' | 'not-started' | 'stuck' | 'player-error';  // YouTube
export interface ItemStatus { playId: string; state: PlayState; why: PlayProblem | null }
export interface SoundStatus {
  ready: boolean;                            // the browser allows sound
  hasRoom: boolean;                          // wide enough for the player, 900 px on the DM page
  items: ItemStatus[];                       // music and ambience, at most 7
  video: (ItemStatus & { atMs: number; ended: boolean }) | null;
}

export interface PlayingRow extends ItemStatus { soundId: string; name: string }
export type OutputState = 'ready' | 'blocked' | 'away';
export interface OutputInfo { where: 'table' | 'here' | 'other'; state: OutputState }
export interface DmSound {
  library: string;                           // changes when GET /api/sounds would answer differently
  quick: { place: number; id: string; name: string; missing: boolean }[];
  volumes: Volumes; music: PlayingRow | null; ambience: PlayingRow[];
  video: (PlayingRow & {
    group: 'music' | 'ambience'; onTable: boolean; corner: ScreenCorner; area: Corners | null;
  }) | null;
  effects: string[];                         // ids of sounds that are sounding
  stopped: boolean; canBringBack: boolean; startersMissing: number;
  outputs: {
    sounds: OutputInfo; table: OutputState;
    laptop: { where: 'here' | 'other' | 'none'; ready: boolean };
  };
  out: SoundOut | null;                      // only on a DM device that is an output
}
export interface SoundInfo {                 // from GET /api/sounds
  id: string; name: string; group: SoundGroup; tags: string[]; durationMs: number | null;
  videoId: string | null; onTable: boolean; volume: number; loop: boolean; quick: number | null; missing: boolean;
}
```
`DmView` gains `sound: DmSound`, `TableView` gains `sound: SoundOut`.

| Command | Rule |
|---|---|
| `{ name: 'sound.play'; soundId: string; at: number }` | `at` is server time at the tap. Over 2 s old: `late`. Music or ambience that already plays: ok, no change. |
| `{ name: 'sound.stop'; playId: string }` | Unknown id: ok |
| `sound.stopEffects`, `sound.stopAll`, `sound.back`, `sound.starters` | No fields |
| `{ name: 'sound.volume'; group: SoundGroup; volume: number }` | Final value, not a step |
| `{ name: 'sound.output'; to: 'table' \| 'here' }` | All but YouTube. `here` is the sender |
| `sound.laptop` | The sender plays the videos that are not on the table. It must have room |
| `{ name: 'sound.onTable'; soundId: string; on: boolean }` | YouTube only, else `not-allowed`. Saved, and moves the video if it plays |
| `sound.again` | The video, for **Try again** and **Continue** |
| `{ name: 'sound.corner'; corner: ScreenCorner }` | Saved |
| `{ name: 'sound.edit'; soundId: string; text: string; group: SoundGroup; tags: string[] }` | A new group stops the sound and clears `quick` |
| `{ name: 'sound.own'; soundId: string; volume: number }` | 10 to 100 |
| `{ name: 'sound.loop'; soundId: string; loop: boolean }` | Music only |
| `{ name: 'sound.quick'; soundId: string; on: boolean }` | First free place |
| `{ name: 'sound.delete'; soundId: string }` | Stops it if it plays |
| `{ name: 'sound.youtube'; url: string; text: string; group: 'music' \| 'ambience'; tags: string[]; onTable: boolean }` | Checked first |
| `{ name: 'sound.status'; status: SoundStatus }` | The only one with roles `['dm', 'table']` |

All others have role `['dm']`. Every page sends `sound.status`, so that the server knows which can play. Its items count only from the device that plays them, and unknown play ids are dropped.

`Result` becomes `{ ok: true; id?: string; count?: number; unchecked?: true } | { ok: false; error }`.

New errors: `unknown-sound`, `no-output` (away or blocked; `sound.play`, `sound.back`, `sound.again`), `no-laptop` and `laptop-blocked` (the same for a video on the laptop), `late`, `ambience-full`, `quick-full`, `too-long`, `file-missing`, `video-no-embed`, `video-gone`. Reused: `limit`, `bad-name`, `bad-link`, `not-allowed` (YouTube as an effect), `busy` (load test or restore; all but `sound.status`). `table-signed-in` goes, because YouTube no longer runs in the table page.

**Server time.** `view` and `beat` messages gain `now: number`, a server clock that only goes forward.
```ts
// connection.ts
onView(view, lateMs: number): void;
interface Connection { serverNow(): number; /* rest unchanged */ }
```
`offset` is the smallest `clientNow - now` of the last 30 messages, cleared on `welcome`. `lateMs = clientNow - now - offset` and `serverNow = clientNow - offset`. Vector, (client, server): (1000, 500), (3100, 2500), (9000, 6000) gives late 0, 100, 2500; then `serverNow` at client 10000 is 9500.

**View size:** `DmSound` is about 2 to 4 KB, the full library about 110 KB (est.), a `sound.status` under 1 KB, inside the table's 4 KB limit.

## 7. Server interfaces

```ts
// sound-library.ts: run inside db.change; refusals throw Refused
export type SoundSource =
  | { kind: 'file'; fileId: string; format: SoundFormat; durationMs: number }
  | { kind: 'starter'; starterId: string; format: SoundFormat; durationMs: number }
  | { kind: 'youtube'; videoId: string; onTable: boolean };
export interface SoundRow {
  id: string; name: string; group: SoundGroup; tags: string[]; source: SoundSource;
  volume: number; loop: boolean; quick: number | null;
}
export interface NewSound { name: string; group: SoundGroup; tags: string[]; source: SoundSource }
export function readSounds(sql: DatabaseSync): SoundRow[];
export function addSound(sql: DatabaseSync, s: NewSound): string;
export function addStarters(sql: DatabaseSync): number;
export function copySounds(from: DatabaseSync, to: DatabaseSync): void;
// parse.ts: trimmed, no duplicates ignoring case. Null if one is not usable or there are too many
export function cleanTags(v: unknown): string[] | null;

// sound-files.ts
export interface SoundFiles {
  /** Checks, cleans and moves a finished upload. Rejects with SoundRefused or SaveFailed, leaving nothing. */
  keep(tmpFile: string, signal: AbortSignal): Promise<{ fileId: string; format: SoundFormat; durationMs: number }>;
  open(s: SoundSource): Promise<{ file: FileHandle; size: number; type: string } | null>;
  isMissing(s: SoundSource): boolean;                 // looked up at start, after a restore and on a failed open
  remove(fileId: string): Promise<void>;              // only for an upload that was refused
  sweep(inUse: Set<string>): Promise<void>;
}

// sound-desk.ts
export interface SoundDesk {
  run(actor: Actor, cmd: SoundCommand): Result | Promise<Result>;
  joined(actor: Actor): void; left(connId: string): void;
  outFor(actor: Actor): SoundOut;                     // silent if this device is not an output
  dmPart(actor: Actor): DmSound;
  library(): { library: string; sounds: SoundInfo[] };
  add(s: NewSound): string;                           // for uploads
  /** fit: ends a video at the table. test, restore: ends everything, with nothing to bring back. */
  interrupt(by: 'fit' | 'test' | 'restore'): void;
  reload(): void;                                     // after a restore; all addresses die
  byAddress(address: string): SoundSource | null; byId(soundId: string): SoundSource | null;
  onChange(listener: (urgency: Urgency) => void): void; close(): void;
}
export function createSoundDesk(o: {
  db: Db; files: SoundFiles; now(): number;
  checkVideo(videoId: string): Promise<'ok' | 'no-embed' | 'gone' | 'unknown'>;
  isBusy(): boolean;
}): SoundDesk;

// player-origin.ts, for the CSP of both listeners and for both sides of the frame
export function originAt(protocol: string, host: string, step: 1 | -1): string;
// table-view.ts: 356 x 200 CSS px, 16 from the edges, in inches from the table centre
export function videoArea(f: Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'>, dpr: number, c: ScreenCorner): Corners;
```
Vectors:
- `originAt('http:', 'localhost:3000', 1)` is `http://localhost:3001`; `('https:', '192.168.1.20:3443', 1)` is `https://192.168.1.20:3444`; `('http:', 'pc.local', 1)` is `http://pc.local:81`; `('http:', 'pc.local:81', -1)` is `http://pc.local`.
- `videoArea` with phase 1 fit vector 1, dpr 1, bottom right: (14.7, 8.1), (23.6, 8.1), (23.6, 13.1), (14.7, 13.1).

**Rules of the desk**
- **Position:** `now - startedAt`, modulo the length when looping. Length 10000, started 1000, now 36000 gives 5000. A video uses its last reported `atMs` plus the time since, while playing.
- **Ends:** music without loop leaves by a server timer after its length, a video when its status says `ended`. An effect leaves `DmSound.effects` after its length, but `SoundOut` 2.5 s later, so an output that got it late still plays it out. Stopping removes it from both at once.
- **13th effect** removes the oldest. A video as ambience counts towards the 6.
- **Video as music:** the old music stays until the status says `playing`. If the video fails, it stays. A new video replaces the old one.
- **Bring back** holds the music, ambience, video and positions of the last **Stop all**. Playing music or ambience clears it, an effect does not. Sounds deleted since are left out. New play ids.
- **The laptop** is one `clientId`. Each play, **Bring back** and **Try again** of a laptop video chooses it: the sender if it has room, else the present one if it is connected and has room, else the newest DM page with room, first of all one that is `ready`. A page that already has this video keeps it when it is made narrow, but gets no other. A blocked page never takes a video from another one. It becomes the laptop, so that it asks for the tap, only while no laptop video plays; otherwise the answer is `no-laptop`. Any other refusal changes nothing. Whether a page has room is remembered by `clientId`, so a reloaded laptop keeps its place before it reports.
- **Volumes for the table:** a group's volume is not sent while a video of that group plays on the laptop, until the table next plays that group. Sounds that come back to the table bring only the volume of the effects and of the groups that play there.
- **Changing output** keeps play ids. The new device starts at `atMs`, the old one gets silence. A chosen DM device that leaves stays chosen, as `away`.
- **Addresses** are 16 random bytes per sound, made at its first play (or for `warm`), and stay the same until the end described in section 2. Unknown and dead ones get the same 404 as tiles.
- `sound.play` and `sound.stop` write nothing, so there is no disk flush between a tap and the sound.

**Table feed.** `atMs` and `ageMs` are left out of the comparison, like `endsInMs`. There are two versions of the table view: with sound for the playing table, with silence for the others. Each takes the next number of one shared counter when its own content changes, and the sounding one also when another table takes over. So other tables get no message when sound changes, and nobody sees `rev` go down.

**Link check.** `GET https://www.youtube.com/oembed?format=json&url=<fixed address with the 11-character id>`, status only: no redirects, 5 s, body dropped. 200 is `ok`, 401 `no-embed`, 400, 403 and 404 `gone`, anything else `unknown`, saved with `unchecked`. One at a time, only on a DM's **Add**. Playing reports the real answer anyway.

## 8. HTTP

| Route on the main port | Behaviour |
|---|---|
| `POST /api/sounds?name=&group=&tags=` | Raw file, one per request, same checks and time limits as `/api/maps`. `tags` is comma separated. 200 `{ soundId }`; 400 `bad-name` or `bad-request`; 401 `signed-out`; 409 `limit`; 413 `too-large`; 415 `not-a-sound`; 422 `damaged` or `{ error: 'too-long', durationMs }`; 503 `busy`; 507 `save-failed` |
| `GET /api/sounds` | DM only. `{ library, sounds: SoundInfo[] }`, `no-store` |
| `GET /api/sounds/<soundId>/file` | DM only, for **Listen**. `private, no-cache` |
| `GET /sound/<address>` | No sign-in. `private, max-age=86400, immutable` |

Strangers get the plain 404 on the DM routes. No GET has a side effect.

**Audio answers** have exactly `audio/mpeg`, `audio/mp4`, `audio/ogg` or `audio/wav`, `nosniff`, `Cross-Origin-Resource-Policy: same-origin` and `Accept-Ranges: bytes`, and no file name. They are streamed. At most 16 at once per address and 128 in total, else 503.

| `Range`, size 1000 | Answer |
|---|---|
| `bytes=0-` | 206, `0-999/1000` |
| `bytes=900-2000`, `bytes=-100` | 206, `900-999/1000` |
| `bytes=1000-`, `bytes=-0` | 416, `*/1000` |
| `bytes=5-2`, `bytes=0-1,5-6`, other units | 200, whole file |

**CSP of both pages:** adds `media-src 'self' blob:` and `frame-src <originAt(host, 1)>`. YouTube leaves the table page's CSP.

## 9. The YouTube frame

**A separate listener on port + 1** (3001). With HTTPS also port + 444 (3444), same certificate, because an HTTPS page may not frame HTTP. The player port is always the page's own port plus 1, so nothing has to be sent or set. The host name is the one in use, so `localhost`, a LAN address and `name.local` all work; IPv6 stays refused.

It serves `GET /player`, `/web/player.js` and `/web/player.css`, checks `Host`, never reads cookies, answers 404 to the rest and closes upgrades. CSP: `default-src 'none'; script-src 'self' https://www.youtube.com; style-src 'self'; frame-src https://www.youtube.com; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <originAt(host, -1)>`. Same `Referrer-Policy` as now, so YouTube gets a referer.

**Why this keeps the sign-in safe**

| YouTube's script could try to | Stopped by |
|---|---|
| Read the cookie | `HttpOnly` |
| Send a POST or open a WebSocket on the main port. The browser would attach the cookie, because ports do not separate cookies or sites | Its CSP has no `connect-src`; the main port requires its own exact `Origin`, port included |
| Load pictures or sounds from the main port | Its CSP; `Cross-Origin-Resource-Policy` |
| Read the DM page | Another port is another origin |
| Frame the DM page or send it elsewhere | `frame-ancestors 'none'`; `sandbox` without top navigation |
| Send false messages | They can only set the video's state, checked below |

**Left over:** it can set cookies for this host name, so at worst it can sign the DM out or block signing in, and it can draw anything inside its box.

The frame: `<iframe title="YouTube video" allow="autoplay" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox">`. `allow-same-origin` keeps the referer. The player inside the sandbox is (unproven). If YouTube refuses it, drop `sandbox` first; the other lines still hold.

```ts
// video-messages.ts
export type ToPlayer =
  | { t: 'load'; videoId: string; atSec: number; loop: boolean }   // the same video while paused: goes on
  | { t: 'volume'; to: number; ms: number };                       // 0..100, stepped inside the frame
export type FromPlayer =
  | { t: 'ready' } | { t: 'no-script' } | { t: 'blocked' } | { t: 'error'; code: number }
  | { t: 'state'; state: 'playing' | 'paused' | 'buffering' | 'ended' | 'looped'; atSec: number };
export function parseToPlayer(v: unknown): ToPlayer | null;
export function parseFromPlayer(v: unknown): FromPlayer | null;
```
Both sides send to an exact origin and accept only the expected `event.origin` and `event.source`. The frame uses only the documented player API.

- Volume starts at 0 and rises over 3 s from the first `playing`. A stop fades, then the page removes the iframe. On an iPad the volume calls do nothing.
- No message within 10 s: `no-player` (`The video player could not load. Allow port 3001 in the firewall of the computer running the app.`, with the real port). `no-script`: `no-internet`. Not playing after 15 s: `not-started`. Buffering for 10 s: `stuck`.
- Codes 2 and 100: `gone`. 101 and 150: `no-embed`. 5, 153 and others: `player-error`. `blocked` is a state, not a failure.
- The iframe is never moved in the page tree, only by CSS.

**Load test:** uses the same frame at 480 x 270. The page reload afterwards and the check for a DM sign-in go away.

**Ports:** `--port` can be at most 65534, or 65091 with HTTPS. A used port stops the start with `The app needs ports 3000 and 3001. Port 3001 is already in use...`, suggesting a port 10 higher. With port 0 (tests) the app tries again until both are free. The README adds 3001 and 3444 to the firewall lines and drops the private window advice.

## 10. Audio engine

```ts
// output.ts: all that a page uses
export interface Output {
  /** Call inside a tap. Resolves to whether sound is allowed, within 500 ms. */
  unlock(): Promise<boolean>;
  ready(): boolean;
  update(out: SoundOut | null, lateMs: number): void;    // null: not an output any more
  lost(sinceMs: number | null): void;                    // time since the server was last heard; null: back
  audio(): AudioContext | null;                          // for the load test
}
export function createOutput(o: {
  videoHost: HTMLElement; send(status: SoundStatus): void; onChange(): void;
}): Output;

// audio-engine.ts
export interface AudioEnv {                              // tests pass their own
  context(): AudioContext; element(): HTMLAudioElement;
  fetch(url: string, signal: AbortSignal): Promise<ArrayBuffer>;
  objectUrl(bytes: ArrayBuffer): string; freeUrl(url: string): void;
  after(ms: number, run: () => void): () => void;
}
export function gainOf(percent: number): number;         // (percent / 100)^2
export function loopPoints(channels: readonly Float32Array[], rate: number): { start: number; end: number };
```

**Graph:** item gain, group gain, master gain, limiter (`DynamicsCompressorNode`), output. Item gain is `gainOf(own) * fade`. Vectors: 50% is 0.25; group 60% and own 80% is 0.2304. For YouTube the level is `group * own / 100`.

| Sound | How it plays |
|---|---|
| Effects; music and ambience up to 60 s | Decoded buffer. A loop uses `loopPoints`. |
| Longer | Whole file fetched, then an `<audio>` element on a `blob:` address through `createMediaElementSource` |

- **Whole file, not streaming.** Browsers open at most 6 connections to one host, and 7 long streams would hold up tiles and effects. A fetched file also survives a Wi-Fi drop and loops without the network. The price is the download first: about 1 s for 5 MB, 10 s for a 50 MB WAV (est.). The old music plays on meanwhile, for at most 10 s.
- At most 2 music or ambience downloads at once; effects do not wait for them. A failed one is tried again on reconnect and after 3 s, three times, then `failed`.
- `loopPoints` skips samples below 0.001 at each end, at most 60 ms, which covers MP3 padding. Vector: rate 1000, 1000 samples, only 30 to 959 loud: 0.03 and 0.96. 100 silent samples first: start 0.06.
- Longer ambience: a second element starts 2 s before the end, overlapping. Longer music uses `loop`.
- **Elements** come from a pool of 10, made and briefly played silent inside the tap, because iOS allows only elements started by one.
- **Decoded effects** stay in memory up to 64 MB, least recently used out first.
- An effect plays once per play id, and only if `ageMs + lateMs <= 2000` when ready to start.
- **Fades** use `AudioParam` only; timers just clean up. Music in 3 s, ambience in 1 s, volume 0.2 s. Leaving takes 1 s, or 3 s when other music or a video takes over.
- **Losing the server:** the master fade is scheduled ahead on the audio clock, 60 s after the server was last heard, and cancelled on return. If it had already faded, it rises over 3 s. Items stopped meanwhile end first. The page fades the video by the same rule.
- Nothing is created before `unlock()`, so a phone that is only a remote control stays light. Set `navigator.audioSession.type = 'playback'` where it exists.
- **Listen on this device** is a plain `<audio>` in the Sound tab, not the engine.

## 11. Data flow

- **Effect:** tap, `sound.play` with `serverNow()`, the server looks it up in memory, sends views at once, the output plays it, then the DM gets the result. If the phone's connection was stuck, the server answers `late` and nothing plays.
- **Music while other music plays:** one view swaps the item. The output fetches, starts, then crossfades. If two devices choose at once, the later one stays.
- **Phone locks:** its socket ends. State and output are untouched.
- **Output drops for 15 s:** it plays on. The reconnect view has the same play ids, so nothing restarts.
- **Table page reloads:** new page, same play ids, starts at `atMs` with a fade. Old effects are over 2 s old and skipped.
- **Choosing This device:** the tap calls `output.unlock()` first, then `sound.output`. A press that may start a video on this laptop does the same. `unlock` reports the status first, so the server knows before the command. After a reload `out` is set but `ready()` is false, so the banner asks for a tap. On a page at least 900 px wide any click or key press calls `unlock()` while `ready()` is false.
- **Upload of 12 files:** one POST after another. **Cancel** aborts the current one; the earlier ones stay. The DM page fetches the library again when `library` changes and the tab is visible, one request at a time.
- **Load test, table fit, restore:** the session calls `interrupt` once the command is accepted; for a restore, before it starts.

### What a table client can learn

| It gets | It does not get |
|---|---|
| Random play ids, addresses of sounds played there, volumes, loop, length, position | Names, tags, group sizes, library ids, quick effects, anything played on a DM device, that a video plays there |
| Video id and corner while a video plays there | Links saved but not playing, videos on the laptop |
| File bytes without title tags | File names, upload dates, whether an address ever existed |

**Accepted:** recognising the same sound again, fetching the rest of a sound that has started, server run time from `now`, and a guest who opens `/table` first becoming the output, which the two tables warning shows.

## 12. Work packages

**First, so that all can start:** `protocol.ts`, `parse.ts` with every new command, `player-origin.ts`, silent `sound` fields in both views, `now` in messages, and `output.ts` as a silent stub with the signatures above. The typecheck and the existing tests must pass.

| Package | Owns | Needs |
|---|---|---|
| **A. Server** | `src/shared/*`, `src/server/*`, `test/server/*`, their unit tests | - |
| **B. Making sound** | `src/web/common/*`, `src/web/player/*`, `src/web/table/*`, `scripts/build.ts`, `test/e2e/table*.test.ts`, their unit tests | First commit |
| **C. DM page** | `src/web/dm/*`, `test/e2e/dm*.test.ts` | First commit. Real sound once A and B are in |
| **D. Starter files** | `assets/sounds/*`, `CREDITS.md`, `starter-sounds.ts` | - |

Shared end-to-end tests (latency, drops, leak) come after A and B.

**B in detail:** `build.ts` gets a third page, `player`. The table gets `#youtube`, fixed, outside the board, above the messages, which move aside by `body[data-video="<corner>"]`.

**C in detail:** new `sound-panel.ts` (`createSoundPanel(host, ctx, output): void`), `sound-library.ts`, `sound-edit.ts`, `sound-add.ts`, `sound-output.ts`, `sound.css`. `Tab` gains `'sound'`. `DmContext` gains `serverNow(): number`. `main.ts` creates the one `Output` with `#youtube` directly under `#app`, outside `#play`, so tabs and table fit do not touch it. `upload.ts` gets a shared sender for maps and sounds. The video outline is drawn like the `Table` frame, from `video.area`.

## 13. Automated checks

| Goal | Check |
|---|---|
| Music, ambience and effects together | Chromium: a script added before the page loads joins an analyser to the audio output. Three test tones at different pitches are all heard; each volume changes only its own. |
| Phone locks | The DM page is closed; the tone at the table goes on and a new DM page shows it. |
| 250 ms | 50 effects from tap to sound, the first plays included, also with 40 ms delay each way. |
| Late effects | Connection held 3 s in each direction: no sound. Lateness vectors with a fake clock. |
| Wi-Fi drop | Blocked 15 s: no gap. Blocked 70 s: silent after 60 s, fades in on return, but not if stopped meanwhile. |
| Engine | Fake `AudioEnv`: recorded fades, pool, cache limit, downloads, loop points, no timer needed for a fade. |
| Files | All vectors. A real file of each type with a marker title: accepted, still decodes, marker gone. Cut short, random and hostile files (zero sizes, huge sizes, 100,000 boxes): refused in under 1 s without blocking other requests. |
| Upload | Every status; abort halfway; no row and no file left. All range vectors. |
| Several DMs | Two music commands at once leave one piece. Seventh ambience, tenth quick effect. |
| Storage | Version 1 updates with a backup and gets the starters once. Restore of versions 1 and 2 keeps the current library, also with a missing file, and with kill -9. A deleted sound's file stays while a backup names it. |
| Nothing leaks | The phase 2 leak test plus: marker names and tags, library edits, quick effects, play on a DM device, a second table. `now` is replaced; everything else must be equal byte for byte. |
| YouTube | Fake script in the frame: every state and error, wrong origin and source ignored, one frame at a time. The frame's page cannot POST, connect, load a picture or a sound from the main port, or be framed elsewhere. HTTPS too. |
| Phase 1 and 2 | All earlier tests, and the load test with and without video. |

By hand: a Pi with real YouTube, an iPhone and iPad (tap, locking, Ogg), Windows firewall, 10 MB music on weak Wi-Fi.

## 14. Risks and trade-offs

- **YouTube on a plain HTTP LAN address, in a sandbox, two frames deep** is (unproven).
- **YouTube on the Pi** is still unsolved. It plays on the laptop unless ticked.
- **Music starts after its download.** If about 1 s feels slow, stream the current music only and keep fetching the rest.
- **iOS** may still refuse an element started outside a tap, even from the pool. Then longer music fails there; the table is the default for this reason.
- **Own parsers** may refuse odd but playable files. The message says to save as MP3.
- **A second port** can be blocked or in use. Only YouTube depends on it, but a used one stops the start, so that the cause is seen at once.
- **Memory on a 2 GB Pi:** at worst about 64 MB of effects, 160 MB of short loops and the fetched files (est.).

**Cut:** loading effects ahead on the table; telling the DM that the output dropped a late effect; a child process for parsing; streaming playback; partial updates of the library; a saved output choice; seamless loops for long music; reading titles from files or YouTube.

## 15. Rules from the security review

These win over anything above that says otherwise.

1. **Titles.** Keep only what is needed to play and zero the rest. MP3: everything outside a walked frame. WAV: everything outside the `fmt ` fields and `data`, also after the RIFF end. M4A: an allowlist of boxes stays, all others, including `free` and `skip`, become zeroed `free`, and the name in `hdlr` is zeroed. Ogg: more than one logical stream is `damaged`.
2. **Declared lengths.** The length must agree with the audio data within 10%, else `damaged`, and be a whole number from 1 ms to 24 h. WAV: byte rate = rate x channels x bytes per sample, 1 to 8 channels, 8 to 192 kHz. M4A: `stsz` sample count x samples per frame / rate. Opus: the sum of packet durations. Vorbis: packets x largest block / 2 is an upper bound; if that bound is over 4 minutes, refuse the file as an effect and never decode it into a buffer.
3. **Parser memory.** `Patch` is `{ at; bytes }` or `{ at; zero }`, zeros are written in 64 KB pieces and neighbours are merged. At most 10,000 boxes or chunks, 1 MB for the Ogg comment packet, and a bounded number of Ogg checksum tries. Yield to the event loop and check the deadline and `signal` at least every 64 KB of work.
4. **Audio answers.** At most 16 at once per client IP and 128 in total, decided before the address is looked up. The DM's own computer is exempt. An answer that moves no bytes for 30 s is destroyed. The file handle is closed on every way out: end, abort, error, 416 and `HEAD`.
5. **Which table plays.** The table output is remembered by `clientId`, which the table page keeps in `sessionStorage`. A reconnect keeps its place. While that table is away, no other table takes over until 60 s have passed or the DM chooses **Table computer**. A table page from the same IP address takes over at once, so that a restarted table computer is heard straight away. One that was already open when the playing page left waits 3 s first, because that page may only be reconnecting. A table's `clientId` is never put in a view.
6. **Player listeners** share the main server's connection limit (one count), timeouts, body limit and error listeners. Every answer, also 403, 404 and 405, carries the full CSP and `nosniff`.
7. **Sign-in cookies.** `auth.check` tries every cookie with the right name, at most 10, and accepts the first valid one.
8. **`sound.status`** changes use urgency `soon`, and an unchanged status sends nothing.
9. **Restore.** The link check counts as a job, and `restoring` is checked again before its commit. `checkCampaign` checks `ref` by source: file `^[A-Za-z0-9_-]{22}$`, starter `^[a-z0-9-]{1,40}$`, YouTube `^[A-Za-z0-9_-]{11}$`; also `format`, length and the limit of 500. `SoundFiles.open` checks again before it builds a path.
10. **Sandbox.** If YouTube refuses it, first add single permissions, never `allow-top-navigation*`. Dropping it is the last step.

Accepted: the script on the player port can still fill the cookie store and so end the sign-in.
