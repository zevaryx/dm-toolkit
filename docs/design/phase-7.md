# Phase 7 technical design: Sharing and self-hosting

Figures marked (est.) are estimates. Behaviour marked (unproven) needs an early try on real devices.

## 1. Summary

The app gets a data folder setting, a password, and a third kind of listener for a proxy on the same computer. Which listener a request came in on decides what it may do, never an address or a header. One script makes self-contained packages for five systems. An NSIS installer and `install.sh` put them in place beside the old version and then switch. The Docker image holds the same app folder and runs with host networking, with Caddy as an option. The database, the backup format and the WebSocket protocol do not change. What the screens say is in [phase-7-interface.md](phase-7-interface.md).

## 2. Assumptions

- The home listeners stay IPv4 only (`0.0.0.0`), as today.
- The proxy runs on the same computer as the app, or shares its network namespace.
- Supported: Windows 10 or newer on x64, macOS 13.5 or newer, Linux with glibc 2.28 or newer on x64 and arm64. Alpine and 32-bit are refused.
- Asset names have no version in them, so that `releases/latest/download/<name>` always works.

## 3. Components

| File | Job | State | Package |
|---|---|---|---|
| `src/shared/access.ts` | Types and limits of section 6 | new | A |
| `src/server/password.ts` | Hash and check a password, with a short queue | new | A |
| `src/server/access-http.ts` | `POST /api/password`, `/api/confirm`, `/api/setup`, `/api/welcome` | new | A |
| `src/server/public-door.ts` | What the public listener lets through. Pure | new | A |
| `src/server/running.ts` | `running.json`, the local key, opening the browser | new | A |
| `src/server/{auth,network,http,sockets,player-http,app,main,store,rows}.ts` | Wiring, flags, banner | changed | A |
| `package.json`, lock | `esbuild` becomes a dev dependency | changed | A |
| `src/web/dm/{password,welcome}.ts`, `access.css` | Password section; welcome | new | B |
| `src/web/dm/{join,main,setup}.ts`, `index.html` | Forms, keys, version, hiding the code row | small changes | B |
| `scripts/package.ts` | Makes the packages and the app folder | new | C |
| `packaging/node.json` | Node version and SHA-256 of its five downloads | new | C |
| `packaging/{launch.sh,launch.cmd,check.mjs,windows.nsi}` | Launchers, self-check, installer | new | C |
| `install.sh` | Installs and updates on macOS and Linux | new | C |
| `.gitattributes` | `*.cmd` and `*.nsi` with CRLF, `*.sh` with LF | changed | C |
| `Dockerfile`, `.dockerignore`, `compose.yaml`, `env.example` | Image and compose file | new | D |
| `.github/workflows/{installers,release}.yml` | Section 11 | new | E |
| `docs/install.md`, `docs/self-host.md`, `README.md` | Guides | new, changed | last |

`session.ts`, `protocol.ts`, `parse.ts`, `schema.ts`, `db.ts` and `setup.ts` (server) do not change.

## 4. Command line and environment (A; used by C and D)

| Setting | Meaning |
|---|---|
| `--data <folder>`, else `DMTK_DATA` | Data folder, relative to the current folder. Default: `data` in the program folder, as today |
| `--public-url <url>`, else `DMTK_PUBLIC_URL` | `https://name` or `https://name:port`. No path, user, query or IP address; port at most 65534 |
| `--open` | Opens the DM page in the browser. If this data is already in use by a running app, opens that one and exits 0 |
| `--reset-password` | Removes `password.json` and `devices.json`, also damaged ones, then stops. Refuses while the app runs, by the same lock on the data as `--restore` |
| `DMTK_HOME_ADDRESS` | IPv4 address for the table address and the phones' code. Replaces what the app finds |
| `DMTK_DOCKER=1` | Set in the image. Allows the learned address (section 5) and changes the banner |
| `DMTK_COMMAND` | What messages tell people to type. Default `npm start --`, so today's texts stay the same |

- An empty variable counts as not set. A flag wins over its variable. A bad value stops the start with a message.
- `--restore` uses the same data folder. `readFlags(args, env = {})` stays pure.
- **Ports:** home `port` and `port + 1`; with a certificate also `+ 443` and `+ 444`; with a public address also `+ 80` and `+ 81` (3080 and 3081), on 127.0.0.1 only.

## 5. Doors: who may do what

```ts
// network.ts. A mark on the socket, so that code which knows nothing of doors stays safe
export function markPublic(socket: Socket, host: string): void;       // on 'connection' of the public servers
export function publicHostOf(socket: object): string | null;          // null: a home door
/** Unchanged signature. For a public socket: { address: 'internet', own: false }. */
export function callerOf(socket: { remoteAddress?: string; localAddress?: string }): Caller | null;
/** As callerOf, but on a public socket the address is the last value of X-Forwarded-For. */
export function callerFrom(req: IncomingMessage): Caller | null;      // used by http.ts and sockets.ts only
/** 10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, 127/8. False for anything else, also IPv6. */
export function isHomeAddress(address: string): boolean;

// public-door.ts
export type PublicAnswer = 'pass' | 'signed-out' | 'home-only' | 'not-found';
/** `path` is the raw path that the routes compare, never a decoded one. */
export function publicAnswer(o: { method: string; path: string; signedIn: boolean }): PublicAnswer;
```

**`secure`,** which every route gets, is true on the public door, because the browser's side is HTTPS. So the cookie is `__Host-dmtk`, `Origin` must be `https://`, and `check` refuses a credential made over plain HTTP. It is set for each server when that is made, not by its place in a list.

**Home doors** (plain, HTTPS, and their YouTube ports):
- A connection from an address that is neither home nor this computer's own is destroyed before anything is read. The terminal says, at most once an hour, `Refused a connection from the internet (203.0.113.7). Your router may forward port 3000 to this computer. Turn that off.`
- An IP address in `Host` must be a home address or this computer's own. The rest of the check is as today.
- A request with `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP` or `Forwarded` gets 403. Browsers never send these. It is a tripwire for a proxy that points at port 3000, not a lock.
- "Own computer" only relaxes limits and allows plain HTTP. It never signs anyone in by itself.

**The public door** exists only with a public address and listens on 127.0.0.1. `Host` must equal the host of the public address, and on the YouTube port the same name with the port after it (`originAt` gives it). Its limit of 200 connections is separate, so the internet cannot use up the home's, and the YouTube port has its own. Without a sign-in, one caller may keep 10 requests open and all together 100; more get 503 `busy`.

**What it answers,** after the guard:
1. `/table` and `/play`: 404 with the fixed page `This works only at home`.
2. Open without a cookie: `GET` and `HEAD` of `/`, `/web/dm.js`, `/web/dm.css`, `/api/session`; `POST` of `/api/join`, `/api/signout`, `/api/setup`.
3. While no public password is in force, nobody counts as signed in here, whatever the cookie, and every WebSocket is refused.
4. Anything else without a valid DM cookie: 401 `{ error: 'signed-out' }`, whatever the path. Routes that later phases add are covered too.
5. With a cookie: 404 for `/web/table.*`, `/web/phone.*`, `/api/table`, `/api/play`, `/tiles/` and `/handout/`, unless the DM page itself needs one of these (A checks). All else goes to the normal routes.
6. WebSockets: only `role=dm` with a valid cookie. Any other role is refused before a cookie is read.

**The password in force** is `password.json`, except that with a public address a file with `public: false` counts as no password. A password that was used at home over plain HTTP therefore never opens the public address. Starting without a public address writes `public: false`, after the data is locked and before listening; if that fails, the start stops.

**Plain HTTP at home,** once a public address has its password: DM functions only for this computer, as with `--cert` today (`mayActAsDm`). HTTP and sockets both ask a live function, since this can begin while the app runs. `/` is still served, and says `way: 'https'`. Other devices use the public address. Without the internet they cannot sign in; clearing the public address and restarting allows it.

| Route or socket | Home plain, own computer | Home plain, other | Home HTTPS | Public |
|---|---|---|---|---|
| Sign-in with code (no password) | yes | yes; no with `--cert` | yes | no |
| Sign-in with password | yes | yes; no with `--cert` or a public address in use | yes | yes |
| First password, no public address | yes, signed in | yes, signed in; no with `--cert` | yes, signed in | |
| First password, public address | no | no | no | yes, with the setup key |
| Change password | yes, signed in | as sign-in with password | yes, signed in | yes, signed in |
| DM socket and DM routes, signed in | yes | as sign-in | yes | yes |
| Local key | yes | no | no | no |
| `/table`, `/play`, their routes and sockets | yes | yes | yes | no |
| YouTube page (`/player`) | yes | yes | yes | yes |

**What the home check cannot catch:** a router, VPN or tunnel that replaces the caller's address with its own; Docker with published ports where the gateway stands in for the caller, which is one reason for host networking; providers whose customers share 100.64.0.0/10; a proxy pointed at port 3000 that adds no header.

**Learned address.** With `DMTK_DOCKER=1` and no `DMTK_HOME_ADDRESS`, a signed-in DM who connects through a home door teaches the app the home address in `Host` (10/8, 172.16/12 or 192.168/16). It goes to the front of the list. With host networking the list is right already.

## 6. Sign-in

```ts
// shared/access.ts
export const PASSWORD_LIMITS = { min: 12, max: 128 } as const;        // in code points, after NFKC
/** 'setup': the public address, before the password. */
export type SignInWay = 'code' | 'password' | 'https' | 'setup';
export type Install = 'source' | 'installed' | 'docker';
export type SessionAnswer =
  | {
      signedIn: true; welcome: boolean; hasPassword: boolean; publicUrl: string | null;
      /** This page came through the public address. */
      isPublic: boolean;
      version: string; install: Install;
      /** Best home addresses. Null if unknown. */
      home: { dm: string; table: string } | null;
    }
  | { signedIn: false; reason: 'none' | 'expired'; way: SignInWay; isPublic: boolean; publicUrl: string | null };   // publicUrl only with 'https'
export type JoinRequest = { remember: boolean } & ({ code: string } | { password: string } | { key: string });
export interface PasswordRequest { current: string | null; next: string }   // current null: there is none yet
export interface ConfirmRequest { password: string }
export const CONFIRM_MS = 5 * 60_000;
export interface SetupRequest { key: string; next: string }
export type AccessError = 'wrong-code' | 'wrong-password' | 'wrong-key' | 'locked' | 'busy' | 'other-way'
  | 'use-https' | 'signed-out' | 'stale' | 'bad-password' | 'save-failed';
/** Body of every refusal below. `retryAfterSec` with 'locked'. */
export interface AccessRefusal { error: AccessError; retryAfterSec?: number }
```

| Route | Answers |
|---|---|
| `GET /api/session` | 200 `SessionAnswer`. With `--cert`, plain HTTP from another device answers `reason: 'none'`, as today |
| `POST /api/join`, at most 2 KB | 200 `{ ok: true }` and the cookie. 401 `wrong-…`. 409 `other-way`: a code while there is a password, or the reverse. 403 `use-https`. 429 `locked`. 503 `busy` |
| `POST /api/password`, at most 2 KB | 200 and a new cookie; every older sign-in ends, this device's own too. In order: 401 `signed-out`; 403 `use-https`; 422 `bad-password`; 409 `stale` (`current` is null but there is a password, or the reverse; also a first one with a public address); 429, 503; 403 `wrong-password`; 507 `save-failed` |
| `POST /api/confirm`, at most 2 KB | 200 `{ ok: true }`: this device is confirmed for 5 minutes. 401 `signed-out`; 403 `use-https`; 409 `stale` without a password; 429, 503; 403 `wrong-password` |
| `POST /api/setup`, at most 2 KB | Public door only, else 404. 200 and the cookie (remembered). 401 `wrong-key`; 409 `other-way` if there is a password; 422; 507 |
| `POST /api/welcome`, `{}` | 200. 401 `signed-out`. Twice is fine |

`Host`, `Origin`, method, type and size are checked first, as today.

- **`password.json`:** `{ version: 1, salt, hash, public }`, mode 0600. `scrypt` of `node:crypto`, asynchronous, N 65536, r 8, p 2, 32 bytes, `maxmem` 128 MiB, a salt of 16 random bytes. The text is normalised with NFKC. Compared with `timingSafeEqual`. `version: 1` stands for these numbers.
- **One check runs at a time, 4 wait,** else `busy`. Home and public have a queue each.
- **A try counts as wrong from its start until it proves right,** so tries that run side by side cannot get round the limit. A password longer than the limit is wrong without hashing. If the password changes during a check, the answer is `wrong-password`.
- **Limits:** one address gets 5 wrong tries in a minute, then waits a minute, as today. The lock on everyone (31 in a minute) stays for home doors only. On the public door the queue is the brake on the total, so that strangers cannot lock the DM out for a minute at will. Counts of home and public are apart. An IPv6 address counts by its /64. A missing or bad `X-Forwarded-For` shares one count.
- **Setting one:** `devices.json` is written first, holding only the caller's new sign-in, with a save that can fail; then `password.json`; then both count. All older sign-ins end and their sockets close with 4401. If a write fails, the password did not change. A crash in between only signs devices out. `--reset-password` deletes `devices.json` first, too.
- **Changes and setup run one at a time.** After each wait (body, hash, disk) the server checks again that the caller is signed in and that the password is the same. A `busy` answer gives its count back. Wrong tries of `current` count as sign-in tries.
- **The password again, for the campaign file.** While a password is in force, `POST /api/campaign-file/export` and `POST /api/campaign-file` need a confirmed device, checked before a body is read. Otherwise 403: `{ error: 'confirm-password' }` for the upload, words for the export. `info` says `needsPassword`. A wrong try counts as a sign-in try.
  - Only the memory of the app knows who is confirmed, by the id of the sign-in. It ends after 5 minutes, with the sign-in, with a change of password and with a restart. What has begun is not cut when the 5 minutes end.
  - `campaign.import` works only for the sign-in that sent the file. The id alone is not enough: every DM page sees it once the import begins, and after `no-space` or `backup-failed` the file waits on. A file sent before a change of password is no use to anybody. `campaign.import-forget` stays free.
  - It protects only taking or replacing the whole campaign in one step with a file. A stolen sign-in can still read and change what a DM can, restore a backup, and use the 5 minutes after the DM confirms. Changing the password ends every other sign-in.
  - Restoring a backup does not ask, on purpose: it is needed quickly during a game, and a backup of now is made first.
- **An unreadable `password.json` stops the start.** It is not put aside as `.bad` like the other files, because that would quietly remove the password.
- **The setup key:** 32 random bytes, made at each start with a public address and no password, printed in the setup link, gone after use. Nothing else opens the public address first. The key is checked before any hashing. A new password equal to the one saved with `public: false` is refused with 422, since that one may have crossed the Wi-Fi.
- Passwords are never logged. The keys are printed or saved only as described.

**The local key** (`running.ts`): `data/running.json`, `{ version: 1, pid, port, key: string | null }`, mode 0600, replaced in one step, removed at a normal stop.
- It works once, on the plain home port, from the own computer, while there is no password. After use the server makes a new one and writes the file again.
- The browser is sent to `http://localhost:<port>/#key=<key>`, or without the key when there is a password. The page takes the key out of the address with `history.replaceState` before anything else and always posts it, so that it is used up. `#setup=` is taken out in the same way.
- **Second start with `--open`:** the data lock is tried first. If it is held, `running.json` is there and `GET http://127.0.0.1:<port>/api/session` answers as this app within 1 s, open that and exit 0. Otherwise start normally.
- Browser commands: `rundll32 url.dll,FileProtocolHandler <url>`, `open <url>`, `xdg-open <url>`, without a shell.

## 7. Storage

New in the data folder: `password.json`, `running.json`, and `first-run`, an empty file. `first-run` is made before the sample campaign when there is neither a campaign nor a `state.json`, and removed by `POST /api/welcome`. While it exists, `welcome` is true. So nobody who updates sees the welcome.

| How it runs | Program | Data |
|---|---|---|
| Git checkout | the checkout | `./data`, as today |
| Windows | `%LOCALAPPDATA%\Programs\DM Toolkit` | `%LOCALAPPDATA%\DM Toolkit\data` |
| macOS | `~/.local/lib/dm-toolkit` | `~/Library/Application Support/DM Toolkit/data` |
| Linux | `~/.local/lib/dm-toolkit` | `${XDG_DATA_HOME:-~/.local/share}/dm-toolkit/data` |
| Docker | `/app` | `/data`, in the volume `dm-toolkit-data` |

A backup does not hold the new files, and a restore does not touch them.

## 8. DM page (B)

- After every sign-in the page reads `/api/session` again, for `welcome` and the rest.
- Signed out by another device (4401): read the session again first, since the way to sign in may have changed.
- `setup.ts` only hides the code row and gives a place for the password section, the addresses and the version. All else is in new files, because phase 6 edits `setup.ts` too.

## 9. Packages (C)

```
node scripts/package.ts --out <dir> [--target <t>]... [--version <v>] [--app-only]
  targets: win-x64  darwin-arm64  darwin-x64  linux-x64  linux-arm64     default: all
  --version   for tests. Default: from package.json. Written into the packaged package.json
  --app-only  writes <dir>/app without Node and launchers, for Docker. One linux target
```

Results: `dm-toolkit-<target>.tar.gz` for macOS and Linux, `dm-toolkit-setup.exe`, copies of `install.sh`, `compose.yaml` and `env.example`, and `SHA256SUMS`. All are made on one Linux machine:
- Production dependencies: `npm ci --omit=dev --ignore-scripts --os=<os> --cpu=<cpu>`, with `--libc=glibc` for Linux, in an empty folder. The script fails unless the right `@img/sharp-<os>-<cpu>` is there.
- Node comes from nodejs.org and must match the SHA-256 in `packaging/node.json`. Its files are not changed, because macOS needs their signatures.
- The `.exe` needs `makensis` (apt package `nsis`). Without it the script skips the `.exe` with a clear line, or fails if `win-x64` was asked for by name.

```
dm-toolkit/
  package.json  src/server/  src/shared/  assets/  dist/web/  node_modules/     <- also in --app-only
  pi/setup-kiosk.sh  check.mjs  launch.sh or launch.cmd
  node/bin/node  or  node/node.exe     and node/LICENSE
```

- **`check.mjs`** prints the version after it has loaded `src/server/app.ts`, opened a database in memory with `node:sqlite`, and made a small JPEG with `sharp`. Exit code 0 means that this package works on this computer.
- **Launchers** set `DMTK_COMMAND`, then run Node with `--disable-warning=ExperimentalWarning src/server/main.ts --data "<DMTK_DATA or the default>"` and all their own arguments. `launch.sh` ends in `exec`, except when a shortcut started it (`DMTK_WINDOW=1`): then it waits for Enter after an error. `launch.cmd` waits for a key after an error.
- **Shortcuts** pass `--open`. Windows: Start menu and desktop, and **Reset DM password** in the Start menu. macOS: `~/Applications/DM Toolkit.command`. Linux: `~/.local/share/applications/dm-toolkit.desktop` with `Terminal=true`. Both Unix systems also get `~/.local/bin/dm-toolkit`, which passes its arguments and does not open a browser by itself.

**macOS and Linux:** `curl -fsSL <base>/install.sh | sh`. The base is `${DMTK_DOWNLOAD:-https://github.com/zevaryx/dm-toolkit/releases/latest/download}`; a `file://` address works too, and any other than the default is printed. POSIX `sh`, everything in functions called on the last line, so a cut download does nothing. Refuses root.

`~/.local/lib/dm-toolkit/versions/<version>-<unix time>-<process id>/`, and `current` links to one of them.
1. Find the system. Stop if the app is running.
2. Download the package and `SHA256SUMS` into a new folder from `mktemp -d` there. Compare, and unpack into `versions/`.
3. Run `check.mjs` with the new Node.
4. Look again whether the app is running. Make the link `current.new`, then rename it over `current` with the new Node's `fs.renameSync`, one atomic step that `mv` does not offer in the same way on both systems.
5. Write the launchers and shortcuts, each through a temporary file and a rename. Remove the other versions.

A failure before step 4 removes the new folder. The old version goes on working.

**Windows:** per user (`RequestExecutionLevel user`), a fixed folder, `/S` for silent. The program is always in `app\`, so that the firewall's answer for `node.exe` still counts after an update.
1. If `app\` is missing and `app.old\` is there, an earlier update was cut short: rename it back.
2. Stop if the app is running.
3. Unpack into `app.new\` and run `check.mjs` there. On failure remove `app.new\` and stop.
4. Rename `app` to `app.old`, then `app.new` to `app`. If the second fails, rename the first back.
5. Write shortcuts and the uninstall entry (HKCU). Remove `app.old\`.

The uninstaller removes the program, never the data, and says where it is.

| System | How "running" is found | What happens |
|---|---|---|
| macOS, Linux | `ps -A -o args=` has a line with this install's own Node path. Without `ps`, skipped | Message, exit 3 |
| Windows | `app\node\node.exe` cannot be opened for writing | **Retry** / **Cancel**; silent: exit 3 |
| Docker | Compose stops the old container first | nothing to do |

If this misses one, the database lock still keeps two copies apart. An update never stops the app by itself, as someone may be playing.

## 10. Docker (D)

**Dockerfile,** two stages from `node:24-bookworm-slim` at a fixed version. The build stage runs on `$BUILDPLATFORM`: `npm ci`, then `node scripts/package.ts --app-only --target linux-<x64|arm64> --out /out`, and makes an empty `/out/data`. The final stage has only `COPY` lines and no `RUN`, so arm64 needs no emulation:

```dockerfile
ENV NODE_ENV=production DMTK_DATA=/data DMTK_DOCKER=1 DMTK_COMMAND="docker compose run --rm app"
COPY --from=build /out/app /app
COPY --from=build --chown=node:node /out/data /data
USER node
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "/app/src/server/main.ts"]
```

A new named volume takes the owner of `/data` from the image, so the user `node` can write. There is no `VOLUME` line, because it would hide a forgotten volume behind an anonymous one.

**compose.yaml,** one file: `app` with `network_mode: host`, `restart: unless-stopped`, `read_only`, a `tmpfs` on `/tmp`, `cap_drop: [ALL]`, `no-new-privileges`, and the volume `data` (fixed name `dm-toolkit-data`). `caddy` (image `caddy:2`, host networking) in the profile `public`, with `cap_drop: [ALL]`, `cap_add: [NET_BIND_SERVICE]`, `no-new-privileges`, and its Caddyfile as an inline config with `admin off` (its admin port would be open to every program on the server): the name goes to `127.0.0.1:3080` and the name with port 444 to `127.0.0.1:3081`. `.env` for a public address: `COMPOSE_PROFILES=public` and `DMTK_PUBLIC_NAME=dm.example.org`. The image is `${DMTK_IMAGE:-ghcr.io/zevaryx/dm-toolkit}:${DMTK_VERSION:-latest}`.

- **Host networking, not published ports.** On a Linux home server the app then finds the right home address by itself, sees who really calls (the home check and every limit need that), and the server's firewall applies, which published ports go around. The cost: ports 3000 and 3001, and 80, 443 and 444 with Caddy, must be free, and Docker Desktop needs its host networking switched on (unproven). On Windows and macOS the guide points to the installers.
- **Someone who must publish ports** maps 3000 and 3001 to the same numbers and sets `DMTK_HOME_ADDRESS`. The guide says what the home check then misses.
- **Caddy** passes `Host` on, and by default replaces an `X-Forwarded-For` from outside with the real caller.
- **Router:** forward TCP 80, 443 and 444 to the server, never 3000 or 3001. Without 444 all works but YouTube.
- **Update:** `docker compose pull`, then `docker compose up -d`.

The app adds `Strict-Transport-Security: max-age=2592000` on the public door.

## 11. Workflows (E)

**`installers.yml`** runs by hand, when called by `release.yml`, and on a push that changes `scripts/package.ts`, `scripts/build.ts`, `packaging/**`, `install.sh`, `Dockerfile`, `compose.yaml`, `package*.json`, `test/install/**`, `test/docker/**` or itself. Permission: `contents: read`.

| Job | Runs on | Does |
|---|---|---|
| `packages` | `ubuntu-latest` | Installs `nsis`, makes all packages, plus a second set with `--version 99.0.0` for the update tests. Uploads them under two names, so that `draft` can only take the real one |
| `unix` | `ubuntu-latest`, `macos-latest` | `sh test/install/unix.test.sh <dir> <dir of 99.0.0>` |
| `windows` | `windows-latest` | `test/install/windows.ps1 <dir> <dir of 99.0.0>` |
| `docker` | `ubuntu-latest` | `sh test/docker/docker.test.sh` |

**`release.yml`**
- On a tag `v*`: `check` (the tag equals `v` and the version in `package.json`; typecheck; tests), then `installers.yml`, then `image` (amd64 and arm64, pushed to `ghcr.io/<owner>/<repo>:<version>` only), then `draft` (`gh release create --draft` with the packages from this run).
- When the owner publishes the release: `latest` moves the image tag. So `latest` and the download addresses change at the same moment, by the owner's press.
- `contents: write` only in `draft`, `packages: write` only in `image` and `latest`. No caches. Actions are pinned by commit. Values from `github.*` go through `env:`.

## 12. Tests

| Goal | Check |
|---|---|
| Installer | With a `PATH` that has no Node or Git: install, start, sign in with the local key, add something, set a password. Install 99.0.0: all of it is there and the old sign-in works. Install while the app runs: exit 3, nothing changed. A wrong checksum, and a package whose `check.mjs` fails: the old version still starts. Paths with a space |
| Docker | Runs as user 1000. Same contents through `up` with another image tag, and after `down` and `up`. Caddy is tried with its internal certificate |
| Access | Every cell of the access table, for HTTP and sockets. `publicAnswer` for every path in `src/server`, and an unknown one: 401 without a cookie. Wrong `Host`, wrong `Origin`, cookie from plain HTTP, forged first `X-Forwarded-For`. Home door: public caller, public IP as `Host`, forwarded headers |
| Password | 12 tries at once from one address: at most 5 are checked. A public lock does not lock the home. A failed write changes nothing. Others get 4401, this device stays. Logs and views never have the password. A damaged file stops the start. A home password does not open the public address |
| Welcome | New folder: once, also after a restart before it was closed. Existing data: never |
| Data folder | No flag: `./data`. Flag before variable. Today's banner and texts, byte for byte, when no new setting is used |

By hand: a real Windows computer with SmartScreen and the firewall question; a Mac; a home server with a real name and router; one DM who has only the instructions.

## 13. Risks and trade-offs

- **No signing.** Windows shows SmartScreen (**More info**, **Run anyway**), and Smart App Control can block the installer outright. `SHA256SUMS` finds damage, not a hostile release, since it comes from the same place.
- **While the repository is private,** the download addresses and the image need a sign-in, so nobody else can install from the instructions. There is no licence file yet either. Both are the owner's to settle.
- **Networks that give every device a public address,** as on some campuses: phones that work today would be refused.
- **The public page is one password deep.** There is no second factor.
- **Another program or user on the server** can reach 127.0.0.1:3080 and invent its address. It gains only a way around the limit for each address.
- **YouTube's script runs under the same name** on port 444. As today, `Origin`, `HttpOnly` and the frame rules keep it from the DM page.

**Cut:** a button that removes the password; a list of signed-in devices; a second factor; a public address without a proxy on the same computer; an uninstall command on macOS and Linux; starting with the computer; stopping the app for an update; update checks; ARM packages for Windows; Alpine; a config file.
