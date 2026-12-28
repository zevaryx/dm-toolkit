# Install D&D DM Toolkit

This guide puts the app on your own computer (Windows, macOS or Linux). You do not need Node.js, Git or any programming. To run it on a Linux home server with Docker, use the [self-host guide](self-host.md) instead.

The app runs on the computer you install it on. Your projector or TV and the phones connect to that computer over your home Wi-Fi.

## What you need

One of these:

- 64-bit Windows 10 or newer, with an Intel or AMD processor.
- macOS 13.5 or newer (Apple silicon or Intel).
- Linux with glibc 2.28 or newer, 64-bit Intel, AMD or ARM. Alpine and 32-bit systems do not work.

You also need internet access to download the app. You do not need administrator rights.

## Install on Windows

### Download

1. Open the [latest release](https://github.com/zevaryx/dm-toolkit/releases/latest).
2. Under **Assets**, click `dm-toolkit-setup.exe`.
3. Open the downloaded file. It is usually in your **Downloads** folder.

If your web browser warns about the download, choose to keep the file.

### If Windows warns you

The installer is not signed, so Windows does not know who made it. You may see a box that says **Windows protected your PC**.

1. Press **More info**.
2. Press **Run anyway**.

Only do this for a file you downloaded from the release page above.

Some computers have **Smart App Control** switched on. It can block the installer with no **Run anyway** button. This guide has no way round that.

### Set up

1. The first page says `Install DM Toolkit … for your account.` Leave **Create a desktop shortcut** ticked if you want one. Press **Install**.
2. Wait for the last page. Leave **Start DM Toolkit now** ticked and press **Finish**.

### The network question

Windows may ask whether to let the app use the network. The box may name **Node.js**, which is what the app runs on. Allow **private networks** only, then press **Allow access** (or **Allow**). Without this, your phones and table screen cannot connect. If you pressed the wrong button, see [the phone cannot connect](#a-phone-or-the-table-screen-cannot-connect).

### What you now have

In the Start menu, in the folder **DM Toolkit**:

- **DM Toolkit** starts the app and opens it in your web browser.
- **Reset DM password** removes a password you [forgot](#forgot-the-password).

Now go to [First start](#first-start).

## Install on macOS and Linux

Open **Terminal** (a window where you type commands). Paste this line and press Enter:

```sh
curl -fsSL https://github.com/zevaryx/dm-toolkit/releases/latest/download/install.sh | sh
```

Do not put `sudo` in front. The script refuses to run as root.

If Linux says that `curl` is not found, install it first. On Ubuntu and similar systems, run `sudo apt install curl`.

The script:

1. Checks that your system can run the app.
2. Downloads the app, and checks that the download is not damaged. This check does not show who made the file.
3. Puts the app in `~/.local/lib/dm-toolkit` and tries that it runs. (`~` means your home folder.)
4. Adds the command `~/.local/bin/dm-toolkit` and a **DM Toolkit** shortcut. On a Mac the shortcut is in the **Applications** folder of your home folder. On Linux it is in your applications menu.
5. Removes older versions of the app. It does not touch your data.

It ends like this:

```
Done. To start, open "DM Toolkit" from your applications menu.
Or run: /home/sam/.local/bin/dm-toolkit --open
Your data is kept in: /home/sam/.local/share/dm-toolkit/data
To update, run this command again.
```

### Look at the script first

To read it before you run it:

```sh
curl -fsSL https://github.com/zevaryx/dm-toolkit/releases/latest/download/install.sh -o install.sh
less install.sh
```

Press `q` to leave the viewer. Then run it:

```sh
sh install.sh
```

## First start

1. Open **DM Toolkit** from the Start menu or desktop (Windows), your home **Applications** folder (Mac) or the applications menu (Linux).
2. A window with text opens, and then your web browser. **Keep the window open** while you play. Closing it stops the app.
3. The browser shows **Welcome to D&D DM Toolkit**. You do not need a code on this computer.
4. Follow what the page says:
   - **Show the table:** on the computer connected to your projector or TV, open the address shown, which ends in `/table`.
   - **Use your phone too:** connect your phone to the same Wi-Fi, open the address shown and type the code.
   - **Add a password:** optional. See [Password](#password).
5. Press **Start playing**.

You can find the addresses again in the **Setup** tab. The [README](../README.md#run-a-game) explains how to run a game, [set up a Raspberry Pi as the table screen](../README.md#table-display-on-a-raspberry-pi) and [fit the picture to your table](../README.md#fit-the-picture-to-the-table).

The window shows the addresses and a **join code**, which is what other devices type to get in as DM. The code changes each time the app starts.

To stop the app, close its window, or press Ctrl+C in it.

## Password

A password replaces the join code. It is optional.

**Set one:** open **Setup**. Under **DM password**, press **Set a password**, type it twice and press **Set password**. It needs at least 12 characters. A few words together work well.

**Change it:** in the same place, press **Change password**.

Both sign out your other DM devices. Players are not affected.

At home, the app uses plain HTTP, so the password crosses your Wi-Fi unencrypted. Do not reuse a password from another site.

### Forgot the password?

This removes the password and signs out all DM devices. Your maps and sounds are kept.

First close the app. Then:

- **Windows:** open **Reset DM password** in the Start menu.
- **macOS and Linux:** run `~/.local/bin/dm-toolkit --reset-password`

Start the app again. It uses the join code until you set a new password.

## Update

The app does not check for updates. The **Setup** tab shows your version, and the [latest release](https://github.com/zevaryx/dm-toolkit/releases/latest) shows the newest.

1. Close the app.
2. **Windows:** download the new `dm-toolkit-setup.exe` and run it. Windows may warn you again. **macOS and Linux:** run the [install line](#install-on-macos-and-linux) again.
3. Start the app.

Your data is kept.

## Your data

Your maps, sounds and settings are in one folder, apart from the app:

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\DM Toolkit\data` |
| macOS | `~/Library/Application Support/DM Toolkit/data` |
| Linux | `~/.local/share/dm-toolkit/data` (or `$XDG_DATA_HOME/dm-toolkit/data`, if you set that) |

None of it is encrypted.

### Copy it for safety

Close the app first. Then copy the whole `data` folder to another drive or a USB stick.

- **Windows:** paste `%LOCALAPPDATA%\DM Toolkit` into the address bar of File Explorer and press Enter. Copy the `data` folder.
- **macOS:**

  ```sh
  cp -Rp "$HOME/Library/Application Support/DM Toolkit/data" "$HOME/dm-toolkit-data-$(date +%Y-%m-%d-%H%M)"
  ```

- **Linux:**

  ```sh
  cp -Rp "${XDG_DATA_HOME:-$HOME/.local/share}/dm-toolkit/data" "$HOME/dm-toolkit-data-$(date +%Y-%m-%d-%H%M)"
  ```

The last two make a copy in your home folder. Move it to another drive, so that it survives a broken computer.

### Go back to a backup

The app also keeps backups of its own inside the data folder. The [README](../README.md#backups-and-restore) says what they hold and what they leave out. To make one, press **Make backup now** in **Setup**. To go back, press **Restore** next to it (unlock the table view first).

If the app does not start, restore from a command window. Close the app first.

- **Windows:** open **Command Prompt** from the Start menu and run:

  ```bat
  "%LOCALAPPDATA%\Programs\DM Toolkit\app\launch.cmd" --restore latest
  ```

- **macOS and Linux:**

  ```sh
  ~/.local/bin/dm-toolkit --restore latest
  ```

Then start the app as usual. `latest` is the newest backup, not counting those made just before a restore. To pick another, put its file name from the `backups` folder in place of `latest`.

## Move your data

Do this if you used the app from the code (with `npm start`) and now installed it. The installed app starts empty, because it uses its own folder.

You move the `data` folder from inside your `dm-toolkit` folder. **Replace** the installed app's `data` folder. Never copy files from one into the other.

Stop **both** apps first: press Ctrl+C in the old one, and close the installed one. The installed app must be the same version as your code or newer.

### Windows

1. Start the installed app once, then close its window.
2. Paste `%LOCALAPPDATA%\DM Toolkit` into the address bar of File Explorer and press Enter.
3. Rename the `data` folder there to `data-before-move`.
4. Copy the `data` folder from your old `dm-toolkit` folder to this place.
5. Check that there is a file `campaign.db` directly inside the new `data` folder. Then start the app.

### macOS

In Terminal, go to your old `dm-toolkit` folder (change the path if it is somewhere else):

```sh
cd ~/dm-toolkit
ls data/campaign.db
```

If that says there is no such file, you are in the wrong folder. Stop here. Otherwise run:

```sh
target="$HOME/Library/Application Support/DM Toolkit/data"
mkdir -p "$(dirname "$target")"
[ ! -e "$target" ] || mv "$target" "$target-before-move-$(date +%Y%m%d%H%M%S)"
cp -Rp data "$target"
```

### Linux

```sh
cd ~/dm-toolkit
ls data/campaign.db
```

If that says there is no such file, you are in the wrong folder. Stop here. Otherwise run:

```sh
target="${XDG_DATA_HOME:-$HOME/.local/share}/dm-toolkit/data"
mkdir -p "$(dirname "$target")"
[ ! -e "$target" ] || mv "$target" "$target-before-move-$(date +%Y%m%d%H%M%S)"
cp -Rp data "$target"
```

A password you set moves with the data. Keep your old `data` folder until you have checked your maps and sounds.

## Uninstall

Close the app first. Uninstalling keeps your data.

**Windows:** open **Settings**, then **Apps** and **Installed apps** (on Windows 10, **Apps & features**). Choose **DM Toolkit** and press **Uninstall**. A last message says where your data still is.

**macOS:**

```sh
rm -f "$HOME/.local/bin/dm-toolkit"
rm -f "$HOME/Applications/DM Toolkit.command"
rm -rf "$HOME/.local/lib/dm-toolkit"
```

**Linux:**

```sh
rm -f "$HOME/.local/bin/dm-toolkit"
rm -f "${XDG_DATA_HOME:-$HOME/.local/share}/applications/dm-toolkit.desktop"
rm -rf "$HOME/.local/lib/dm-toolkit"
```

These lines do not touch the data folders in [Your data](#your-data). To delete your data too, delete that folder yourself. It cannot be brought back.

## Troubleshooting

### Windows: "DM Toolkit needs 64-bit Windows 10 or newer."

This computer cannot run the app.

### Windows: "DM Toolkit is running. Close its window, then press Retry."

Close the window of the app, then press **Retry**.

### "Setup could not finish" or "This version does not work on this computer."

Check the free disk space and try again. If you had a version already, it still works.

### macOS and Linux: the script stops with a message

The message says what to do. `The download failed` means to check your internet connection. `The downloaded file is damaged` means to run the line again. `The app is running` means to press Ctrl+C in the app's window first.

### The browser does not open

The window says `Could not open the browser.` Open `http://localhost:3000` yourself. Type the join code from the window, or your password.

### A phone or the table screen cannot connect

- Check that the app's window is still open.
- The phone must be on the same Wi-Fi, not on mobile data or a guest network.
- Type the address exactly, starting with `http://`.
- **Windows:** in **Windows Security**, open **Firewall & network protection**, then **Allow an app through firewall**. Allow **Node.js** on **Private**. Check that your Wi-Fi is set to **Private**.
- **macOS:** in **System Settings > Network > Firewall**, allow incoming connections for `node`.
- **Linux:** allow TCP ports 3000 and 3001. With `ufw`: `sudo ufw allow 3000/tcp` and `sudo ufw allow 3001/tcp`.

More help is in the [README](../README.md#troubleshooting).

### "Port 3000 is already in use"

The app may already be open in another window, perhaps your old copy run with `npm start`. Close it. If another program uses the port, start on a different one. The table and phone addresses then change too.

- **Windows,** in Command Prompt: `"%LOCALAPPDATA%\Programs\DM Toolkit\app\launch.cmd" --open --port 3010`
- **macOS and Linux:** `~/.local/bin/dm-toolkit --open --port 3010`

### "The saved campaign could not be read."

Nothing was deleted. [Go back to a backup](#go-back-to-a-backup).

### "The saved campaign was made by a newer version of the app."

[Update](#update) the app.

### "The saved password could not be read"

[Reset the password](#forgot-the-password).
