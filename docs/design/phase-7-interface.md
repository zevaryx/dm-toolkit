# Phase 7 interface design: Sharing and self-hosting

Extends the phase 1 to 5 designs; anything not changed here stays. New: a first-run welcome, an optional DM password, an optional public address, installers, and a version line.

**The main idea.** At home nothing changes unless the DM asks. A password replaces the join code. A public address needs a password.

## Words and rules

- "Home" means not reached through the public address. "Public" means reached through it.
- **The password** has 12 to 128 characters (code points, after NFKC). Spaces count and are not trimmed. No rules on which characters. It is checked on submit, not while typing.
- Setting or changing the password signs out all other DM devices.
- No button removes the password. `--reset-password` does it, with the app stopped.
- With a public address, the first password is set through a one-time setup link that the app prints. The password then never crosses the home Wi-Fi unencrypted.
- Folders and shortcuts are called `DM Toolkit`. Pages say `D&D DM Toolkit`.

## Flows

1. **Install:** run the installer, open the shortcut, the browser opens signed in, Welcome, **Start playing**.
2. **Set a password:** Welcome or Setup, type it twice, **Set password**.
3. **Sign in:** open the page, type or paste the password, **Sign in**. Five wrong tries: wait.
4. **Self-host with a public address:** start the app, open the setup link from its window or `docker compose logs app`, set the password.
5. **Forgot:** stop the app, run the reset, start, join with the code or the new setup link.
6. **Update:** close the app, run the installer or the command again, open.

## A. Welcome

Shown once, on a new install only, after the first sign-in. It replaces the page, like Table fit. One screen, not steps. A card like `#join-form`, up to 560 px wide and centred. At 360 px it fills the width and scrolls. Addresses wrap and can be selected.

> **Welcome to D&D DM Toolkit**
> You can find all of this again in Setup.
>
> **Show the table**
> On the computer connected to your projector or TV, open this address in a web browser:
> `http://192.168.1.20:3000/table`
> `Waiting for the table display.` / `Table display connected.`
>
> **Use your phone too (optional)**
> Connect your phone to the same Wi-Fi. Open `http://192.168.1.20:3000` and enter the code `482 913`.
>
> **Add a password (optional)**
> Sign in with your own password instead of a new code each time.
> [Set a password]
>
> [Start playing] (`.primary`)
>
> Used this app before and your maps are missing? See "Move your data" in the install guide.

| State | Change |
|---|---|
| Password set | Phone step ends `and sign in with your password.` Password step reads `Password set.` |
| Public address in use | Phone step: `Open https://dnd.example.com and sign in with your password.` |
| No address known | Not in Docker: `No Wi-Fi or network found. Connect to Wi-Fi, then start the app again.` In Docker: `Open http://SERVER-ADDRESS:3000/table. SERVER-ADDRESS is the home address of the computer running Docker.` |
| **Start playing** not sent | `Not sent. Try again.` |

**Set a password** opens the Set form of part C in place (`aria-expanded`). **Start playing** is always available, drops anything typed, and marks the welcome as seen for all devices.

Focus starts on the `h1` (`tabindex="-1"`). Each step is an `h2`. The table status is an `aria-live="polite"` line. After **Start playing**, focus goes where it does after joining.

**Setup, Screens** gets a line with the same addresses: `Table: …` and `DM on another device: …`. The `Table:` line shows only while a table is connected, since until then the list above it says where to open it.

## B. Sign in

Same card as the join screen.

> **Sign in as DM**
> Password [field]
> [ ] Show password
> [x] Remember this device
> (error line)
> [Sign in] (`.primary`)
> Forgot the password? (`details`)
> > On the computer that runs the app, stop the app and run it once with `--reset-password`. On Windows you can use **Reset DM password** in the Start menu. Your maps are kept.

- `type="password"`, `autocomplete="current-password"`. Paste is allowed. `autocapitalize="off"`, `spellcheck="false"`.
- For password managers: a visually hidden, read-only `input autocomplete="username"` with the value `DM`, `tabindex="-1"`, `aria-hidden="true"`.

| State | Words |
|---|---|
| Sending | Button `Signing in…`, off |
| Empty | `Enter your password.` |
| Wrong | `That password is not right. Try again.` |
| Too many tries | `Too many tries. Wait 60 seconds.` Counts down, button off |
| Busy | `The app is busy. Try again in a moment.` |
| Wait over | Live line `You can try again.` |
| Signed out by a change, or expired | `This device needs the password again.` |
| A password was set while the code screen was open | This screen, with `A password was set. Sign in with it.` |
| The password was removed meanwhile | The code screen, with `The password was removed. Enter the join code.` |
| Unreachable, home | As the join screen now |
| Unreachable, public | `Cannot reach the app. Check your internet connection, and that the app is running at home.` |

Focus and errors work as in `join.ts` now, plus `aria-invalid` while wrong.

**At home, not signed in, with a public address in use.** The card has no form:
> **Sign in as DM**
> This connection is not encrypted, so the password is not used here.
> [Open https://dnd.example.com] (link)

**Setup link** (`https://dnd.example.com/#setup=…`). The card shows the Set form of part C with the heading **Choose your password** and the button **Set password**. After it, the device is signed in. A link that is old: `This setup link does not work any more. Restart the app to get a new one.` If there is a password already, the sign-in card says `This setup link was already used. Sign in with your password.`

**Public address, no password, no setup link:**
> **Setup is not finished**
> If you are the DM: open the setup link that the app prints when it starts.

**`/table` and `/play` on the public address** (a fixed page, no script, no names):
> **This works only at home**
> The table display and player phones must use the home network.
> Players: join the home Wi-Fi, then scan the DM's code.

## C. Setup: DM password

A `.section` where the **Join code** line is now, with the `h3` **DM password**. Forms open inside it. Fields use `.field`, stacked at all widths. Buttons are in `.row.actions`.

**Not set** (the join code line stays above): `Not set. DM devices use the join code.` [Set a password]
With a public address, not set: `Not set. Your public address is off. Open the setup link that the app prints when it starts.` No button.

**Set** (the join code line is hidden): `Set. DM devices sign in with your password.` [Change password]
Hint: `To go back to the join code, stop the app and run it once with --reset-password.`

**Set form**
> New password [`new-password`]
> hint `At least 12 characters. A few words together work well.`
> Type it again [`new-password`]
> [ ] Show passwords
> hint, only on a plain `http://` page that is not `localhost`, and never by setup link: `At home, this is not encrypted. Do not reuse a password from another site.`
> hint `Other DM devices will be signed out. Players are not affected.`
> [Cancel] [Set password] (`.primary`)

**Change form:** adds **Current password** (`current-password`) first. Button `Change password`. Both have the hidden username field.

| Case | Words (on the field named) |
|---|---|
| Empty | `Enter a password.` |
| Short | `Use at least 12 characters. This one has 7.` (New) |
| Long | `Use 128 characters or fewer.` (New) |
| Same as an older home password, by setup link | `Choose a password you have not used at home before.` (New) |
| Differ | `The two passwords are not the same.` (Type it again) |
| Wrong current | `That is not your current password.` (Current) |
| Locked / busy | As in part B |
| Sending | `Saving…`, button off |
| Changed elsewhere | `The password was changed on another device.` |
| No answer | `No answer from the app. Reload this page to check the password.` |
| Cannot save | `The password was not saved. Check the free space on the computer that runs the app.` |
| Done | `Password set.` / `Password changed.` |

Opening a form focuses its first field. A failed submit focuses the first wrong field. **Cancel**, `Escape` or success closes and clears it and focuses the button that opened it. Results are announced through `#live`. Errors are tied to fields with `aria-describedby` and `aria-invalid`.

**The password again, for the campaign file.** While there is a password, **Export campaign** and **Import campaign** open this form in their place, without a heading, unless this page confirmed it in the last 5 minutes:
> `Enter your password to export the campaign.` / `Enter your password to import a campaign.`
> Password [`current-password`]
> [ ] Show password
> [Cancel] [Continue] (`.primary`)

- Wrong: `That is not your password.` Empty: `Enter your password.` Sending: `Checking…`. No answer: `No answer from the app. Try again.` Locked and busy are as in part B.
- After **Continue** the export starts. For an import, the button comes back as **Choose a file**, with the focus on it, because browsers open a file picker only right after a press.
- **Choose a file** becomes **Import campaign** again once a file is chosen, or when the 5 minutes end or the password changes.
- If the app forgot the confirmation, such as after a restart, the form opens again. A file that was chosen need not be chosen again.
- Focus, **Cancel** and `Escape` are as above.

**Version.** Above **Sign out this device**: `Version 1.2.0`, then a hint.
- Installed: `To update, close the app and run the installer again. Your data is kept.`
- Docker: `To update, run docker compose pull, then docker compose up -d. Your data is kept.`
- From source: `To update, see the README.`

## D. Terminal

Errors go to standard error with exit status 1. No color. Never print a password.

**No new setting and no password:** today's banner, unchanged.

**Password set:** the `Join code:` line becomes `DM devices sign in with your password.`

**Public address, ready:** after the home lines, `DM screen (away from home):         https://dnd.example.com`. The phone line for the DM is left out, because the password is not used on plain HTTP.

**Public address, not ready:**
```
The public address is off until you set a password. Open this link once:
https://dnd.example.com/#setup=…
```
**Docker, no home address known:** no localhost line, no "Keep this window open". `http://SERVER-ADDRESS:3000` in the DM and table lines, then `SERVER-ADDRESS is the home address of the computer running Docker. To show it here, set DMTK_HOME_ADDRESS.` The last line is `To stop: docker compose down`.

**Shortcut:** after the banner, `Opening the DM page in your browser…`. If that fails: `Could not open the browser. Open http://localhost:3000 yourself.`

**Already running** (shortcut pressed twice): opens the page and prints `D&D DM Toolkit is already running in another window.` Exit 0.

| Case | Message |
|---|---|
| Public address not https | `The public address must start with https://, for example https://dnd.example.com. You gave: <value>` |
| Has a path, query or sign-in part, or is a number | `The public address must be only a name, for example https://dnd.example.com. You gave: <value>` |
| Bad home address | `DMTK_HOME_ADDRESS must be a number such as 192.168.1.20. You gave: <value>` |
| Saved password unreadable | `The saved password could not be read, so the app did not start. Run it once with --reset-password, then start again.` |

**Reset**

| Result | Message | Exit |
|---|---|---|
| Done | `The DM password was removed. All DM devices are signed out. Your maps and sounds are kept. Start the app again.` | 0 |
| No password | `No DM password is set. Nothing changed.` | 0 |
| App running | `The app is running. Stop it, then run this again.` | 1 |

## E. Install

No questions about folders. No admin rights. No `sudo`.

### macOS and Linux
```
Installing D&D DM Toolkit 1.2.0 for macOS (Apple silicon).
Downloading…
Checking the download…
Installing…

Done. To start, open "DM Toolkit" in the Applications folder of your home folder.
Or run: <full path>/dm-toolkit --open
Your data is kept in: <path>
To update, run this command again.
```
Linux says `To start, open "DM Toolkit" from your applications menu.`

| Case | Message (failures end `Nothing was changed.`) |
|---|---|
| Update | first line `Updating D&D DM Toolkit from 1.1.0 to 1.2.0. Your data is kept.` |
| Same version | `Installing 1.2.0 again. Your data is kept.` |
| Running | `The app is running. Press Ctrl+C in its window, then run this again.` |
| Unsupported | `This computer is not supported (<system>, <processor>).` and what is |
| Download failed | `The download failed. Check your internet connection and run the command again.` |
| Check failed | `The downloaded file is damaged. Run the command again.` |
| Does not work here | `This version does not work on this computer.` |
| Not writable | `Could not write to <path>. Free some space or check the folder's permissions.` |
| Other source | `Downloading from <address>, because DMTK_DOWNLOAD is set.` |

### Windows wizard
Standard wizard controls. Three pages: **Ready** (`Install DM Toolkit 1.2.0 for your account.`, `[x] Create a desktop shortcut`), progress, **Finish** (`If Windows asks about the network, allow private networks.`, `[x] Start DM Toolkit now`). The Start menu has **DM Toolkit** and **Reset DM password**. Both windows wait for a key after an error, and the reset also after success.

| Case | Words |
|---|---|
| Update | `Version 1.1.0 is installed. This updates it to 1.2.0. Your maps and sounds are kept.` |
| Running | `DM Toolkit is running. Close its window, then press Retry.` |
| Unsupported | `DM Toolkit needs 64-bit Windows 10 or newer.` |
| Failed | `Setup could not finish. The version you had still works.` |
| Uninstalled | `The app was removed. Your data is still in <path>. Delete that folder if you do not want it.` |

## Accessibility

WCAG 2.2 AA. New controls are native, reachable by keyboard, with the existing focus ring. Targets are 44 px. No horizontal scroll at 320 px. State is always in words. No memory test (3.3.8): paste and password managers work, and the password can be shown.
