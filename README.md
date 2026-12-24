# D&D DM Toolkit

A two-screen toolkit for in-person D&D: the DM controls the game from a laptop or phone, and a projector shows the map on the table. You run it on your own laptop, and the other screens connect to it over your home Wi-Fi.

## What phase 1 does

- Shows one built-in sample map, 40 x 22 squares, at 1 inch per square.
- Lets the DM move one token, square by square, from the laptop or a phone.
- Fits the picture to your table (**Table fit**).
- Checks whether the table computer is fast enough (**Load test**).
- Reconnects by itself after a Wi-Fi drop or a sleeping phone.

Phase 1 does **not** yet:

- Load your own maps.
- Add more tokens, or hide anything from players.
- Let players move the token.
- Play YouTube during a game. YouTube plays only inside the load test.

**Not tested yet:** a real Raspberry Pi, a real phone, YouTube playback and Windows. The [table test](docs/table-test.md) is the checklist for trying these at your table.

## What you need

- A laptop (Windows, macOS or Linux) with [Node.js](https://nodejs.org) 22.18 or newer (24 or 26 advised) and [Git](https://git-scm.com). To check your Node version, run `node --version`.
- A table computer connected to the projector. This guide uses a Raspberry Pi 4. [Other computers](#table-display-on-another-computer) work too.
- A home Wi-Fi network that all the devices join.
- Optional: a phone.

## Start the app

On the laptop, open a terminal (a window where you type commands) and run these one at a time:

```sh
git clone https://github.com/zevaryx/dm-toolkit.git
cd dm-toolkit
npm install
npm start
```

The repository is private, so `git clone` may ask you to sign in to GitHub. You need `git clone` and `npm install` only the first time. After that, open a terminal in the `dm-toolkit` folder and run `npm start`.

The app prints its addresses and a join code. Yours will differ:

```
D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

Join code: 482 913

Keep this window open. Press Ctrl+C to stop.
```

On Windows, if a firewall question appears, allow access on **private networks**.

## Open the DM page

1. On the laptop, open `http://localhost:3000` in a web browser.
2. Type the join code and press **Join**.
3. On the phone, connect to the same Wi-Fi, open the phone address the app printed, and join with the same code.

The join code changes every time the app starts. With **Remember this device** ticked (the default), a device stays signed in for 180 days, across restarts.

To move the token, drag it, or tap it and then tap a square, or use the arrow buttons. On a phone, the **Map** and **Setup** tabs are at the bottom.

## Table display on a Raspberry Pi

This sets up the Pi to show the table page full screen each time it is switched on.

**Before you start:** install Raspberry Pi OS Desktop (64-bit) on the Pi, connect it to the projector and to your Wi-Fi, and log in to the desktop. Start the app on the laptop. [Reserve the laptop's address](#reserve-the-laptops-address) first, so that you only do this once.

1. Copy one file, `pi/setup-kiosk.sh`, from the `dm-toolkit` folder on the laptop to the Pi's home folder. A USB stick works. So does this command on the laptop, if SSH is switched on for the Pi (replace the user name and the Pi's address):

   ```sh
   scp pi/setup-kiosk.sh pi@192.168.1.30:
   ```

   The Pi does not need Node, `npm` or a GitHub sign-in.

2. On the Pi, open a terminal and run the script with the **Table display** address that the app printed. Do not use `sudo`. It may ask for your password.

   ```sh
   bash setup-kiosk.sh http://192.168.1.20:3000/table
   ```

3. Restart the Pi:

   ```sh
   sudo reboot
   ```

The Pi now logs in by itself, keeps the screen from blanking, and opens the table page. If the app is not running yet, the Pi shows its desktop and opens the page as soon as the app answers. If Chromium is closed, it starts again.

If the laptop's address or the port changes, run step 2 again with the new address, then restart the Pi.

**To undo:**

```sh
bash setup-kiosk.sh --undo
sudo raspi-config nonint do_boot_behaviour B3
sudo raspi-config nonint do_blanking 0
sudo reboot
```

The first line stops the page opening at startup. The next two make the Pi ask for a password at startup and let the screen blank again.

## Table display on another computer

Any computer with a current Chromium-based browser (for example Chrome or Edge) can be the table display. Do not run `pi/setup-kiosk.sh` on it. That script is only for Raspberry Pi OS.

1. Open the **Table display** address the app printed.
2. Make the browser full screen (F11 on Windows and most Linux desktops; View > Enter Full Screen on a Mac).
3. If you see **Start session**, press it. This turns on sound.
4. Stop the computer from going to sleep.

Do the table fit after the browser is full screen. If the table page runs in the same browser that you use for the DM page, open it in a private window. Otherwise the load test refuses to include YouTube.

### Start by itself on a Linux PC or laptop

Do this if you keep a Linux computer just for the table. It needs a desktop with a Settings app (such as Ubuntu, Linux Mint or Fedora), `curl`, and Chromium or Chrome. These steps have not been tried on a real computer yet.

**1. Use only the projector.** Connect the projector and open **Settings > Displays**. Choose the projector as the only screen, not mirrored or joined, at its native resolution and 100% scale. An older laptop may have only Mini DisplayPort or VGA. For an HDMI projector, use a Mini DisplayPort to HDMI adapter, because VGA carries no sound. If you hear nothing, choose the projector in **Settings > Sound**.

**2. Keep it awake.** In **Settings > Power**, turn off screen blanking and automatic suspend. On a laptop, also run this so that closing the lid does nothing:

```sh
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\n' | sudo tee /etc/systemd/logind.conf.d/dm-table.conf
```

Leave some space around a closed laptop, because it can run hotter.

**3. Log in automatically.** Turn on automatic login in **Settings > Users**. Anyone who switches the computer on can then use it.

**4. Open the table page at login.** Paste all of this into a terminal, after changing the address on the first line to the **Table display** address the app printed:

```sh
address=http://192.168.1.20:3000/table

cat > "$HOME/dm-table.sh" <<EOF
#!/bin/sh
url='$address'
EOF
cat >> "$HOME/dm-table.sh" <<'EOF'
# Wait for the app, then open the table page full screen.
until curl --silent --fail --max-time 5 --output /dev/null "$url"; do sleep 2; done
for browser in chromium chromium-browser google-chrome; do
  command -v "$browser" >/dev/null && break
done
exec "$browser" --kiosk --no-first-run --password-store=basic --hide-crash-restore-bubble \
  --autoplay-policy=no-user-gesture-required --user-data-dir="$HOME/dm-table-browser" "$url"
EOF
chmod +x "$HOME/dm-table.sh"

mkdir -p "$HOME/.config/autostart"
cat > "$HOME/.config/autostart/dm-table.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=D&D table display
Exec="$HOME/dm-table.sh"
EOF
```

Restart the computer. It shows its desktop until the app is running on the DM's laptop, then opens the table page. Press Alt+F4 to close it.

If the address changes, do step 4 again. **To undo:**

```sh
rm "$HOME/.config/autostart/dm-table.desktop" "$HOME/dm-table.sh"
rm -r "$HOME/dm-table-browser"
sudo rm -f /etc/systemd/logind.conf.d/dm-table.conf
```

Then turn automatic login, screen blanking and suspend back to how you want them.

## Reserve the laptop's address

Your router may give the laptop a different address another day. In the router's settings, find **DHCP reservation** (also called *address reservation* or *static lease*) and reserve the laptop's current address. It is the number in the phone address, such as `192.168.1.20`. Each router does this differently; see its manual.

## Fit the picture to the table

First, on the projector: turn its own keystone correction off, turn overscan off, and use its native resolution. You need a tape measure and a dry-erase marker.

With one table display connected, open **Setup** on the DM page and press **Table fit**.

1. **Mark the table.** Mark the 4 corners of a rectangle in the middle of the table. Enter its width and height in inches.
2. **Put each corner on its mark.** Move each numbered corner on the projection onto its mark, using the DM page's buttons, the keyboard, or the table computer's mouse.
3. **Check with a ruler.** 10 squares should measure 10 in, within 1/8 in. If they do not, press **Squares measure wrong?**, enter what you measured, and press **Adjust**.

Press **Save**. Do the fit again if the table screen's resolution changes, or if the projector or table moves.

## Options

Put options after `--`:

```sh
npm start -- --port 3001
```

| Option | What it does |
|---|---|
| `-p`, `--port <number>` | Port to use. Default 3000. |
| `--cert <file>` | Certificate for HTTPS. Needs `--key`. |
| `--key <file>` | Private key for HTTPS. Needs `--cert`. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

With HTTPS on, the HTTPS port is the port plus 443 (3443 by default), so `--port` can be at most 65092. Otherwise it can be 1 to 65535.

## Optional: HTTPS

By default the app uses plain HTTP. Someone with the skill, on the same Wi-Fi, could then read or change the traffic. A copied sign-in from a remembered device would give them DM access for up to 180 days, even after a restart, until that device signs out or you stop the app and delete `data/devices.json`. HTTPS protects the phone's connection. It does **not** protect the table display, which stays on plain HTTP.

These steps use [mkcert](https://github.com/FiloSottile/mkcert), a tool that makes certificates your own devices can trust. Install it on the laptop first.

1. In the `dm-toolkit` folder, run these. Replace `192.168.1.20` with your laptop's address.

   ```sh
   mkcert -install
   mkcert -cert-file cert.pem -key-file key.pem 192.168.1.20 localhost
   mkcert -CAROOT
   ```

2. The last command prints a folder. Copy **only `rootCA.pem`** from that folder to the phone.

   **Never copy or share a key:** not `rootCA-key.pem` from that folder, and not `key.pem`. Anyone with `rootCA-key.pem` can make certificates that your devices will trust.

3. Install `rootCA.pem` on the phone:
   - **Android:** in Settings, search for "CA certificate" and install the file.
   - **iPhone:** open the file, then install the profile in Settings > General > VPN & Device Management. Then switch on full trust in Settings > General > About > Certificate Trust Settings. Without this last switch the warning stays.

4. Start the app with the certificate:

   ```sh
   npm start -- --cert cert.pem --key key.pem
   ```

What changes:

- The phone uses the `https://` address the app prints, on port 3443. Join again with the code, and always open the `https://` address itself.
- Give `--cert` and `--key` every time. A plain `npm start` goes back to HTTP.
- When you first switch, stop the app and delete `data/devices.json`. Otherwise sign-ins made over plain HTTP work again whenever you start without HTTPS.
- Only the laptop itself can use the DM page over plain HTTP.
- For the Pi, nothing changes. It keeps the same `http://…/table` address.

If the laptop's address changes, make the certificate again.

## Who can see what

- The DM page needs the join code.
- The table page needs **no code**. Anyone on your Wi-Fi can open it and see what players see. While an extra table page is open, table fit and the load test do not work.

## Your data

The app keeps its data in the `data` folder inside `dm-toolkit`:

| File | Holds |
|---|---|
| `state.json` | Token position, table fit, last load test result |
| `devices.json` | Remembered devices |

To reset, stop the app (Ctrl+C), then delete the `data` folder to reset everything, or just one file. Deleting `devices.json` signs out every remembered device. To sign out one device, use **Sign out this device** on it.

If the app cannot read a file, it renames it to end in `.bad`, says so in the terminal, and starts without it.

## Troubleshooting

**The phone cannot connect**

- Check that the app is still running, and that the phone is on the same Wi-Fi as the laptop, not on mobile data or a guest network.
- Type the address exactly, starting with `http://` (or `https://` if you set up HTTPS).
- If the app printed `If phones cannot connect, try:`, try those addresses.
- Turn off any VPN on the laptop and phone.
- Some routers stop devices from seeing each other. Look for "client isolation" or "AP isolation" in the router's settings and turn it off.

**A firewall blocks the connection** (the laptop can open the page, other devices cannot)

- Windows: allow Node.js on private networks in Windows Security > Firewall, and check that your Wi-Fi is set to **Private**.
- macOS: in System Settings > Network > Firewall, allow incoming connections for `node`.
- Linux: allow TCP port 3000 (and 3443 with HTTPS). With `ufw`, run `sudo ufw allow 3000/tcp`.

**"Two table displays are open. Close one."**

Close the extra `/table` page. Check the laptop, phones and other computers for a tab that shows it.

**The Pi shows only its desktop**

The Pi is waiting for the app. Check that the app is running and that the address you gave the script is still right. The Pi writes what it is doing to `~/.config/dm-toolkit-kiosk/kiosk.log`.

**No sound**

In phase 1, only the load test makes sound.

- If the table shows **Start session**, press it.
- Turn up the projector's volume. The test tone is quiet.
- Check that the table computer sends sound to the projector.

**The iPhone shows a security warning**

An iPhone may warn about plain HTTP. Set up [HTTPS](#optional-https). If you already have, check that full trust is switched on and that the certificate was made for the laptop's current address.

**"Port 3000 is already in use"**

The app may already be running in another window. Close it, or use `--port 3001`. A new port means a new table address, so run the Pi script again.

## Development

```sh
npm run typecheck                  # check types
npm test                           # unit and server tests
npx playwright install chromium    # once, before the browser tests
npm run test:e2e                   # browser tests
npm run test:kiosk   # Pi setup script tests (needs bash)
```

Design notes are in [docs/design](docs/design/phase-1.md).
