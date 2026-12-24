# Phase 1 technical design

## Summary

One Node process serves two plain TypeScript pages, the DM page at `/` and the table display at `/table`, and holds a WebSocket to each. The server owns all state. After every change it sends each screen a complete view, built for that screen's role by naming the allowed fields. There are no partial updates, so reconnecting, hiding things and later phases all use the same mechanism. The table page draws the map with ordinary HTML elements under one CSS `matrix3d`, computed from four corners.

What the screens show and say is in [phase-1-interface.md](phase-1-interface.md). All message types and the role table are in [`src/shared/protocol.ts`](../../src/shared/protocol.ts), which is the source of truth.

## Assumptions

- One DM, one table display, one map and one token. A few DM devices may be connected at once.
- When two DM devices move the same token, the last move the server receives wins.
- A drag sends one move, on drop. Live dragging is not shown on the table.
- The sample map is 40 x 22 squares, which leaves a dark margin on a 48 x 27 inch table.
- The map is centred on the marked rectangle, not on the edge of the light.
- An unfinished table fit survives a sleeping phone but not a server restart.
- The table display runs on a Raspberry Pi 4 at 1080p. It may be too slow for YouTube, so the load test can run with or without the video. If only the run without it passes, phase 3 plays YouTube on the DM's computer.
- Nothing in the app depends on the Raspberry Pi: any computer with a current Chromium-based browser can show the table page. Only `pi/setup-kiosk.sh` is specific to Raspberry Pi OS.
- HTTPS needs two flags, `--cert` and `--key`.

## Stack

| Choice | Decision |
|---|---|
| Node | `engines: ">=22.18"`. The server runs `.ts` files directly. |
| Runtime packages | `ws`, `esbuild` |
| Development packages | `typescript`, `@types/node`, `@types/ws`, `playwright` (1.63.0) |
| Browser pages | No framework |
| Bundler | esbuild, two entry points, run before every start |
| Tests | `node:test`, using Playwright as a library for browser tests |

esbuild is a runtime package because `npm start` builds the pages. The DM runs `npm install` once, then `npm start`. Options go after `--`, for example `npm start -- --port 3001`.

```json
"scripts": {
  "prestart": "node --disable-warning=ExperimentalWarning scripts/build.ts",
  "start": "node --disable-warning=ExperimentalWarning src/server/main.ts",
  "typecheck": "tsc --noEmit",
  "test": "node --disable-warning=ExperimentalWarning --test \"test/unit/*.test.ts\" \"test/server/*.test.ts\"",
  "test:e2e": "node --disable-warning=ExperimentalWarning scripts/build.ts && node --disable-warning=ExperimentalWarning --test \"test/e2e/*.test.ts\""
}
```

TypeScript settings: `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`. Use `.ts` import extensions, no enums and no parameter properties.

## Layout

```
scripts/build.ts            bundles the pages into dist/web, writes the build hash
src/shared/protocol.ts      all message types, permission table, constants
src/shared/parse.ts         runtime validation of client messages
src/shared/fit.ts           table fit maths
src/shared/youtube.ts       link to video id
src/shared/loadtest.ts      samples to verdict
src/server/main.ts          flags, terminal text, exit codes
src/server/app.ts           createApp: joins the parts below
src/server/http.ts          request guard, headers, static files, join API
src/server/auth.ts          join code, rate limit, remembered devices
src/server/sockets.ts       connections, heartbeat, broadcast
src/server/session.ts       state, commands, applyMove; no network code
src/server/views.ts         dmView and tableView
src/server/store.ts         load and save files
src/web/common/connection.ts   reconnecting client
src/web/dm/*                DM page
src/web/table/*             table page, load test runner, fit overlay
assets/maps/sample.png      original artwork, 2000 x 1100 (50 px per square)
pi/setup-kiosk.sh
test/{unit,server,e2e}/
data/                       created at run time, git-ignored
```

The build expects `src/web/{dm,table}/{index.html,main.ts,style.css}` and writes `dist/web/{dm,table}.{html,js,css}` and `dist/web/build.txt`. The HTML refers to `/web/dm.js`, `/web/dm.css`, and the same names for `table`. The server describes the sample map as `/maps/sample.png`, 2000 x 1100 px, 40 x 22 squares.

## Interfaces

### Runtime validation (`src/shared/parse.ts`)

```ts
export function parseClientMessage(raw: string): ClientMessage | null;
```

Validation is handwritten, with one parser per command in a record keyed by `CommandName`, so a missing one is a compile error. Each parser builds a new object from named fields. Numbers must be finite, ids at most 64 characters and links at most 500. `null` closes the connection with 4400. 

Look up command names with `Object.hasOwn`; unknown names return `null`. Ranges: screen width and height are whole numbers from 200 to 16384; `dpr` is 0.25 to 8; corner coordinates are -16384 to 16384; `second` is a whole number from 0 to 119, stored once per second; `frames` and `videoStalls` are 0 to 1000; `client` is 1 to 64 characters of `[A-Za-z0-9_-]`. Test messages are refused outside the matching test phase.

The server limits messages to 4 KB through the `ws` option `maxPayload`, and to 60 per second per connection. It allows an address 20 new WebSockets in 10 s and answers more with 429, except for the DM's own computer. Every accepted upgrade counts, including one later closed with 4401 or refused with 503; only those refused by this limit do not, so a screen that keeps retrying always gets back in; a normal one makes about 7 in that time. It allows at most 16 table sockets, 4 per address, and 16 signed-in DM sockets, counted separately. DM sockets without a valid cookie are closed at once and use no DM slot.

At most 1000 connections may be open, 50 per address. Neither limit applies to the DM's own computer, so the server checks them itself instead of using `maxConnections`.

No guest input may stop the server. Every WebSocket and raw upgrade socket has an `error` listener. Message and HTTP handlers catch all errors, sync and async, and close that connection or return a plain 500.

### Server core

```ts
// session.ts
export interface Actor { kind: 'screen'; role: Role; connId: string }  // phase 4+ may add a tracker
export interface MoveRequest { actor: Actor; input: MoveInput; tokenId: string; to: Square }
export interface ServerToken { id: string; name: string; col: number; row: number }
export interface SessionState {
  rev: number; map: MapInfo; tokens: ServerToken[]; fit: Fit | null; lastTest: TestResult | null;
}
export function mayMoveToken(actor: Actor, token: ServerToken): boolean;   // phase 1: role is 'dm'
export function applyMove(state: SessionState, req: MoveRequest): Result;

export interface Session {
  handle(actor: Actor, cmd: Command): Promise<Result>;
  tableJoined(connId: string): void;
  tableLeft(connId: string): void;
  viewFor(actor: Actor): View;
  onChange(listener: (urgency: 'now' | 'soon') => void): void;   // sockets.ts then sends every screen its view
}

// views.ts: object literals with named fields only; never spread or copy a state object
export function tableView(state: SessionState, activity: TableActivity): TableView;
export function dmView(state: SessionState, extra: Omit<DmView,
  'role' | 'rev' | 'map' | 'tokens' | 'lastTest'>): DmView;

// app.ts
export interface AppOptions {
  port: number; dataDir: string; host?: string;             // tests use port 0 and 127.0.0.1
  tls?: { cert: Buffer; key: Buffer; port: number };
  joinCode?: string;                                        // tests only
  log(line: string): void;
}
export function createApp(o: AppOptions): Promise<{ port: number; joinCode: string; close(): Promise<void> }>;
```

**The token-move path.** `applyMove` is the only code that changes a token's position:

1. The socket's role gives the `Actor`.
2. `COMMAND_ROLES` is checked.
3. The token must exist.
4. `mayMoveToken` must agree.
5. The target must be whole numbers inside the map.
6. The position changes, `rev` goes up by one, every screen gets a view, and a save is scheduled.

`input` comes from the client, so use it for diagnostics and never for permission. Phase 2 lets the table move tokens by changing `COMMAND_ROLES` and `mayMoveToken`.

**Ordering.** On one connection, the view containing a change is always sent before that command's `result`. The one exception is `table.status`: views caused by it, or by a screen joining or leaving, are grouped and sent at most once per 50 ms, so that guests cannot flood the other screens. A new screen gets its own first view at once. The DM page shows its own move at once, then drops that override when the `result` arrives. `rev` rises with every change, including fit and test changes, and restarts at 0 with the server. Clients reset it on `welcome` and ignore a lower `rev` within a connection.

### HTTP

| Route | Behaviour |
|---|---|
| `GET /`, `GET /table`, `/web/*`, `/maps/*` | Looked up in a fixed list made at startup. Request paths are never joined to a folder path. |
| `GET /api/session` | `{ signedIn: boolean, reason?: 'none' \| 'expired' }`. A cookie that is present but not valid is `expired`. |
| `POST /api/join` | Body `{ code: string, remember: boolean }`. 200 `{ ok: true }` and a cookie; 401 `{ error: 'wrong-code' }`; 429 `{ error: 'locked', retryAfterSec: number }` |
| `POST /api/signout` | 200. Deletes this device's credential, clears the cookie, closes its sockets with 4401. |
| `GET /ws?role=dm\|table&client=<id>` | WebSocket. A DM without a valid cookie is accepted, then closed with 4401 before any data. |

POST bodies must be `application/json`, at most 1 KB.

### Browser connection (`src/web/common/connection.ts`)

```ts
export type ConnStatus =
  | { state: 'connecting' } | { state: 'connected' }
  | { state: 'lost'; since: number }         // Date.now() of the last message heard
  | { state: 'signed-out' } | { state: 'replaced' };
export interface Connection {
  request(cmd: Command): Promise<Result | { ok: false; error: 'lost' }>;
  retryNow(): void;
  close(): void;
}
export function connect<R extends Role>(o: {
  role: R;
  onView(view: Extract<View, { role: R }>): void;
  onStatus(status: ConnStatus): void;
}): Connection;
```

`request` resolves with `lost` when the connection drops or was not open. Nothing is queued or resent.

### Storage

```ts
export interface StateFile {
  version: 1; tokens: { id: string; col: number; row: number }[];
  fit: Fit | null; lastTest: TestResult | null;
}
export interface DevicesFile {
  version: 1; devices: { id: string; tokenHash: string; secure: boolean; expiresAt: string }[];
}
```

Phase 1 uses two small JSON files, `data/state.json` and `data/devices.json`. SQLite would add a schema and migrations for about four values. Phase 2 can import the state file when it brings SQLite in.

Write to a temporary file, then rename, one write at a time. Retry a failed read or rename briefly on `EBUSY`, `EPERM` and `EACCES`, because Windows virus scanners can hold files. Token saves wait 250 ms to group changes. `fit.save` waits for the disk and returns `save-failed` on error, keeping the draft. A file whose content is not valid (or a folder in its place) is renamed with a `.bad` suffix, reported in the terminal, and replaced by defaults. Any other read error stops the start with a clear message, because the saved data may be good.

## Joining and security

**Who we defend against:** other people on the home Wi-Fi, players included, and hostile websites open in the DM's browser.

| Threat | Defence |
|---|---|
| Guessing the join code | `crypto.randomInt`, new at each start, compared in constant time. Five wrong tries in 60 s locks that address for 60 s. More than 30 wrong tries a minute in total locks joining for 60 s, except from the DM's own computer. A code must match `/^[0-9]{6}$/` before the comparison; anything else counts as a wrong try. After the body is read, checking the limits, comparing the code and counting a failure happen in one synchronous step. |
| Stealing a stored credential | 32 random bytes in the cookie. Only the SHA-256 hash is on disk, in a file with mode 0600 where supported. Expires 180 days after joining. |
| A website opening a WebSocket (cross-site hijacking) | Every WebSocket and POST must carry an `Origin` whose scheme, host and port equal the listener's scheme and the request's full `Host` header. The same guard function runs for `request` and `upgrade` events, before anything else. Cookies are `HttpOnly; SameSite=Strict; Path=/`. No CORS headers. |
| DNS rebinding | Every request's `Host` name must be `localhost`, an IPv4 address, or this computer's own name with or without `.local`. Anything else gets 403. The port is not checked against this list of allowed names. |
| Framing, script injection | `frame-ancestors 'none'`, a strict Content-Security-Policy, `nosniff`. Pages insert text with `textContent`. |

The CSP allows only this server, plus `blob:` images. `/table` also allows scripts and frames from `https://www.youtube.com`. Send `Referrer-Policy: strict-origin-when-cross-origin`, because YouTube needs it. Listen on `0.0.0.0` by default. Use the socket's address for rate limits and ignore forwarding headers. "The DM's own computer" means the socket's remote address is in 127.0.0.0/8 or equals its local address, never the `Host` header.

If **Remember this device** is off, the cookie has no expiry and the credential stays in server memory. Remembered cookies last 400 days, longer than the credential, so the server can tell "expired" from "never joined". To sign out every remembered device, stop the app and delete `data/devices.json`.

**The table role needs no code.** It gets only `TableView` and may send only the commands marked `table`.
- Any number of tables may watch, but no table command except `table.status` works unless exactly one is connected. Fit and test commands from the DM return `two-tables` or `no-table`, except cancel, stop and `test.answer`.
- A new table never pushes out an existing one.
- Each page load makes a random `client` id. A reconnect with the same id and role (and, for a DM, the same credential) replaces its old socket at once with 4409, so the Pi is not counted twice.
- Corner commands from the table work only at step 2 of an open fit.
- YouTube's script must not share a browser with a DM sign-in. `test.start` with a video returns `table-signed-in` if the table's upgrade request carried a valid DM cookie, and the table page reloads after a test with video.

**Accepted risks**
- Without HTTPS, someone skilled on the same Wi-Fi can read or alter traffic. A copied remembered cookie gives DM access for up to 180 days, even after a restart, until that device signs out or `data/devices.json` is deleted.
- Anyone on the Wi-Fi can open `/table`. They see what players already see, but can block fit and load test until they close it, or pose as the display while the Pi is off. Someone using several addresses can fill the table slots and keep the Pi out, but not the DM.
- Someone using many addresses can use up all connections and keep a DM phone out. The DM's own computer always gets in.
- A guest can trigger the overall join lock. Remembered devices and the DM's computer still work.
- YouTube's script runs in the table page. It loads only during a load test with video.

## Connection and recovery

**Heartbeat.** Every 2 s the server sends a WebSocket ping, which browsers answer without page code, and a `beat` message. The server drops a client after 6 s without a pong or message. The client treats 5 s of silence as a dead connection.

**Retry.** Waits are 250 ms, 500 ms, 1 s, 2 s, then 3 s forever, each varied by up to 20%. A connection attempt is abandoned after 4 s. Once Wi-Fi returns, recovery should take under 8 s.

**Resume.** Each connection gets `welcome`, then a full view. Nothing is replayed. The table then sends `table.status`, and sends it again on any change.

**Phone wake.** On `visibilitychange` to visible, `pageshow` or `online`: if nothing was heard for 2.5 s, drop the socket, reset the waits and connect at once.

**Server restart.** Clients reconnect the same way. If `build` differs from the loaded page's, the page reloads once for that build. Remembered DMs stay signed in.

**Table during a loss.** It keeps its last picture and shows the reconnecting frame 3 s after `since`, or as soon as a silent loss is detected at 5 s.

On plain HTTP, `crypto.randomUUID` and `navigator.wakeLock` do not exist in browsers. Use `crypto.getRandomValues` for ids and check for wake lock before requesting it.

## Table fit

### Coordinate spaces

| Space | Unit and origin |
|---|---|
| Projector | Device pixels, from the top left of the page, y down. Saved corners use this. |
| Table | Inches, from corner mark 1, x toward mark 2, y toward mark 4 |
| Map | Squares, 1 per inch. The map's top left is at table point `(W/2 - cols/2, H/2 - rows/2)`. |
| Board | Local CSS pixels, 40 per inch (`BOARD_PX_PER_IN`) |

`W` and `H` are the marked rectangle's true size in inches.

### The matrix

Points are column vectors. `H` maps table inches to projector pixels, is stored row by row, and has its last entry equal to 1:

```
H = [a b c d e f g h 1]
X = (a*x + b*y + c) / w,   Y = (d*x + e*y + f) / w,   w = g*x + h*y + 1
```

With corners `(x0,y0)..(x3,y3)` for marks 1 to 4, compute for a unit square:

```
dx1 = x1-x2   dx2 = x3-x2   sx = x0-x1+x2-x3
dy1 = y1-y2   dy2 = y3-y2   sy = y0-y1+y2-y3
D = dx1*dy2 - dx2*dy1
g = (sx*dy2 - dx2*sy)/D       h = (dx1*sy - sx*dy1)/D
a = x1-x0+g*x1   b = x3-x0+h*x3   c = x0
d = y1-y0+g*y1   e = y3-y0+h*y3   f = y0
```

Then divide `a, d, g` by the rectangle width and `b, e, h` by its height.

For CSS, `M = scale(1/dpr) * H * scale(1/40)`. With `M` normalised so its last entry is 1, and `transform-origin: 0 0`:

```
matrix3d(a,d,0,g,  b,e,0,h,  0,0,1,0,  c,f,0,1)
```

The same matrix covers the whole projector, not only the rectangle. The map, tokens, outline and test grid are all children of the one transformed board element.

```ts
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export function homography(corners: Corners, widthIn: number, heightIn: number): Mat3;
export function invert(m: Mat3): Mat3;
export function project(m: Mat3, p: Point): Point;
export function toCss(h: Mat3, dpr: number): string;
export function defaultCorners(screen: { w: number; h: number }, widthIn: number, heightIn: number): Corners;
export function checkFit(f: Pick<Fit, 'screen' | 'corners' | 'widthIn' | 'heightIn'>):
  'ok' | 'bad-size' | 'corners-cross' | 'out-of-reach';
export function rescale(widthIn: number, heightIn: number, acrossIn: number, downIn: number):
  { widthIn: number; heightIn: number } | null;
export function mapOrigin(widthIn: number, heightIn: number, cols: number, rows: number): Point;
export function mapOverflows(f: Fit, cols: number, rows: number): boolean;
```

**Default corners.** Centre the rectangle at `s = min(w/48, h/27, 0.92*w/W, 0.92*h/H)` pixels per inch. With no saved fit, or when the screen differs from the saved one by more than 1 px, the table draws with the default corners for 44 x 24.

**Validation**, in this order:
1. Both sizes are from 10 to 100 inches, else `bad-size`.
2. Every corner is inside the screen, else `out-of-reach`.
3. Every edge is at least 40 px, and at each corner the cross product of the two edge directions (as unit vectors, going clockwise) is at least 0.1. Otherwise `corners-cross`. This also rejects a mirrored order.
4. The last component of `inverse(H)` applied to each of the four screen corners has the same sign as at the rectangle's centre, else `corners-cross`. Without this, part of the screen lies beyond the horizon.

**Rescale.** If 10 squares measure `m` inches across, the new width is `W * m / 10`; height works the same way. Corners do not move. Measurements must be from 8 to 12 inches. Clear both fields after each use, because the correction builds on the last one.

**Drafts.** `fit.open` starts from the saved fit if the screen matches, otherwise from the defaults, and joins a draft that is already open. A new size recomputes the corners only if nobody has moved them. While a corner is carried by mouse, the table draws it locally and sends `fit.corner` on drop. If the screen size changes mid-draft, corners reset and the draft returns to step 2. `TOP` marks the edge of the light at `y = 0`; up is always a smaller `y`.

### Test vectors

1. Screen 1920 x 1080, rectangle 44 x 24, corners `(80,60) (1840,60) (1840,1020) (80,1020)`: `H = [40,0,80, 0,40,60, 0,0,1]`. These are also the default corners.
2. Rectangle 40 x 20, corners `(100,50) (1360,40) (1360,680) (100,850)`: `H = [40,0,100, 0,40,50, 0.00625,0,1]`. Table point `(20,10)` lands on `(800,400)`.
3. With vector 1 and a 40 x 22 map, the origin is `(2,1)` and the centre of square `(0,0)` lands on `(180,120)`.
4. Width 44 with 10 squares measuring 9.8 becomes 43.12.

**Properties to test** on random valid corners: each mark maps to its corner; `invert` undoes `project` within 0.001 px; crossed, mirrored and beyond-horizon shapes are rejected. In Chromium, check `toCss` at dpr 1 and 2 by comparing `getBoundingClientRect` of small marker elements with `project`, within 0.5 px.

## Load test

`test.start` checks the link (unless it is `null`), one table, sound unlocked and nothing else active. The table then:

1. Draws a 4096 x 2304 map on a canvas, converts it to an image, and shows it under the saved fit. A marker moves on every animation frame.
2. Starts a quiet generated sound with Web Audio, so no sound file is needed.
3. If a video was asked for, loads the official YouTube player at 480 x 270 as a sibling of the board, outside the transform. Nothing may overlap it.
4. Sends `test.running` once the audio clock advances and the video, if any, reports playing. The server allows 20 s, then records `video-not-loaded`, or `no-sound` without a video. `onAutoplayBlocked` or a player error also counts as `video-not-loaded`.

The server times 120 s from `test.running`. The table counts `requestAnimationFrame` calls in fixed one-second buckets by clock time, so a freeze shows as zeros, and sends one `test.sample` per second. A stall is a change to buffering after the first 10 s, except within 3 s of looping a short video. `soundOk` means the audio clock advanced in that second.

```ts
export function summarise(samples: TestSample[], smooth: boolean, withVideo: boolean, finishedAt: string): TestResult;
export function parseYouTubeId(url: string): string | null;   // 11 characters; youtube.com, youtu.be
```

`summarise` ignores seconds 0 to 9. The average is total frames over 110 s and a missing second counts as 0. It passes at average >= 30, lowest >= 24, no stalls and `smooth`. Any `soundOk: false` gives `no-sound`. Until the DM is asked for the answer, losing the table ends the test as `table-disconnected`, and a second table joining ends it as `second-table`. Once the DM is asked, all samples are in: tables may come and go, and `test.answer` works without one.

Frame counts show how often the page drew, not frames dropped inside the video. The DM's Yes or No answer covers that gap. Prefill the link field with the sample video from YouTube's player documentation.

## Optional HTTPS

With `--cert` and `--key`, the app also listens on `port + 443` (3443 by default). Plain HTTP stays on, so the Pi needs no certificate, but it serves DM functions only to the DM's own computer. For other addresses, `GET /` redirects to HTTPS, `POST /api/join` returns 403, and `role=dm` sockets close with 4401. Each credential records `secure`, and each listener accepts only its own kind. One flag without the other, or an unreadable file, is a startup error. The HTTPS cookie is `__Host-dmtk` with `Secure`; the HTTP cookie is `dmtk`. Different names stop them clashing, since cookies ignore ports. The README explains making a certificate with mkcert, installing only `rootCA.pem` on the phone, and never copying the key. Ignore `*.pem` in git.

## Raspberry Pi kiosk

`pi/setup-kiosk.sh http://192.168.1.20:3000/table` is one script, safe to run again:

1. Refuse to run as root. Accept only an `http(s)://host[:port]/table` address, where host contains only `[A-Za-z0-9.-]` and port is 1 to 5 digits, and quote it everywhere. Never use `--no-sandbox`, `--disable-web-security`, `--ignore-certificate-errors` or a remote debugging port.
2. Check for `chromium`, `curl`, `raspi-config` and a running labwc session. If any is missing, stop and say what to do.
3. Write a launcher that waits until the server answers, starts Chromium full screen with sound allowed and its own profile folder, and starts it again if it exits.
4. Add one marked block to `~/.config/labwc/autostart`, replacing any earlier block.
5. Turn on desktop autologin and turn off screen blanking with `raspi-config`.
6. Print how to undo it and ask for a restart.

The README recommends a reserved address for the laptop on the router. If the address changes, run the script again. The page keeps its **Start session** button when sound is blocked.

## Data flow

**A move:** DM drops the token, the page shows it there, `token.move` goes to the server, `applyMove` runs, both screens get views, the DM gets `result`, and the save follows. If rejected or lost, the token returns to the server's position with `Move not sent. Try again.` A move that was applied just before a drop appears in the next view.

**A dropped table:** silence, reconnecting frame, retries, `welcome`, full view, frame removed. The page never reloads unless the build changed.

## Automated checks for the goals

- **250 ms.** Chromium opens both pages. Make 50 moves on the DM page, and measure from input to the token resting in its new place on the table page, glide included. The glide is at most 100 ms. Fail if any move takes 250 ms or more. Repeat through a proxy adding 40 ms each way.
- **Wi-Fi drop.** The table connects through a small TCP proxy that can stop passing data without closing. Block it for 15 s, move the token meanwhile, unblock, and expect the new position within 8 s. A variable set on `window` must survive, proving there was no reload. Repeat with a server restart on the same port.
- **Phone wake.** Test `connection.ts` with a fake clock and socket.
- **Role privacy.** Plant marked extra fields throughout the state, and check that neither they nor the join code appear in anything sent to a table.
- **Security.** Check wrong `Host`, wrong or missing `Origin`, no cookie, an expired credential, both rate limits, malformed and oversized messages, a command named `constructor`, a short join code, an `Origin` with the right host and wrong port, connection limits, and every command from the wrong role.

Real Wi-Fi, the Pi, the ruler and iPhone warnings need checking by hand.

## Risks and trade-offs

- **The Pi may be too slow** with a warped map and software video decoding. The load test exists to find out. If it fails, run it without YouTube, then try a smaller map or a lower resolution before changing the renderer.
- **Projector behaviour.** Lens distortion or a table that is not flat cannot be fixed by four corners. The projector's own keystone should be off, and overscan disabled, before fitting.
- **YouTube on a plain HTTP private address** and **sound without a click inside its frame** are unproven. Try both early.
- **The kiosk script is untested on a Pi**, and other desktop versions ignore the labwc file.
- **iOS may show a warning for plain HTTP** on a private address. HTTPS is the fallback.
- **Full views** cost more data than partial updates. They are small now. Reconsider if a typical view passes about 50 KB.
- **Map images can leak hidden areas.** From phase 2, when areas can be hidden, the server must make a masked image for the table and give it a separate URL. Covering the original in the browser would break the rule. `/maps/*` will then need a role check.

## Left out of phase 1

- SQLite, until phase 2.
- A `player` role, hidden tokens, and any map or token management.
- Partial updates, offline queues and move conflict handling.
- Live dragging on the table.
- Approving each display from the DM page. Reconsider if guests interfere.
- A page for managing remembered devices.
- HTTPS on the Pi.
