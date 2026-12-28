# Run D&D DM Toolkit on a home server

This guide runs the app with Docker on a Linux server in your home. You need to be at ease with a terminal. To install on your own Windows, macOS or Linux computer, use the [install guide](install.md).

On Windows or macOS, use the installer rather than Docker Desktop. The compose file relies on host networking, which Docker Desktop has only as a setting you switch on.

## What you need

- A Linux server on your home network, amd64 or arm64.
- Docker Engine with Docker Compose 2.23.1 or newer. Check with `docker compose version`.
- TCP ports 3000 and 3001 free on the server.
- A computer with a current Chromium-based browser (such as a Raspberry Pi) on the projector or TV.

The container uses the server's network directly (**host networking**). So the app finds the server's home address by itself, sees who really connects, and the server's firewall applies to it.

## Start

```sh
mkdir dm-toolkit
cd dm-toolkit
curl -fsSLO https://github.com/zevaryx/dm-toolkit/releases/latest/download/compose.yaml
docker compose up -d
```

You do not need to change anything. For settings, also get the example file as `.env`. Do this once, because it replaces an existing `.env`:

```sh
curl -fsSL -o .env https://github.com/zevaryx/dm-toolkit/releases/latest/download/env.example
```

Every line in it is off. To use one, remove the `#` at its start, then run `docker compose up -d` again.

| Setting | What it does |
|---|---|
| `COMPOSE_PROFILES=public` | Also starts Caddy, for a [public address](#public-address). |
| `DMTK_PUBLIC_NAME=dm.example.org` | The name of the public address, without `https://`. |
| `DMTK_HOME_ADDRESS=192.168.1.20` | The server's home address, if the app shows a wrong one. |
| `DMTK_VERSION=1.0.0` | Stay on one version. Default: `latest`. |
| `DMTK_IMAGE=…` | Take the image from somewhere else. |

Run all `docker compose` commands in the folder that holds `compose.yaml`.

## Sign in

```sh
docker compose logs app
```

The newest lines look like this. Yours will differ.

```
D&D DM Toolkit is running.

DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

Join code: 482 913

To stop: docker compose down
```

On your laptop or phone, open the **DM screen** address and type the join code. It changes each time the app starts, so use the last one in the logs. A new install shows a welcome page once.

If you see `SERVER-ADDRESS` instead of numbers, use your server's home address in its place, and set `DMTK_HOME_ADDRESS`.

## Table and phones

- **Table:** on the computer at the projector, open the **Table display** address. For a Raspberry Pi that opens it by itself, copy [`pi/setup-kiosk.sh`](../pi/setup-kiosk.sh) from the project to the Pi and follow [the README](../README.md#table-display-on-a-raspberry-pi). Where it says "laptop", read "server".
- **Player phones:** follow [Player phones](../README.md#player-phones).
- Reserve the server's address in your router, so that it does not change. See [Reserve the laptop's address](../README.md#reserve-the-laptops-address).
- If the server has a firewall, allow TCP 3000 and 3001. With `ufw`: `sudo ufw allow 3000/tcp` and `sudo ufw allow 3001/tcp`.

## Password

On the DM page, open **Setup**, and under **DM password** press **Set a password**. It needs at least 12 characters. It replaces the join code.

Without a public address, everything, the password too, crosses your home network unencrypted. Do not reuse a password from another site.

### Reset a forgotten password

This removes the password and signs out all DM devices. Maps and sounds are kept.

```sh
docker compose stop app
docker compose run --rm app --reset-password
docker compose up -d
```

Then join with the code from the logs. With a public address, open the new setup link from the logs.

## Update

```sh
docker compose pull
docker compose up -d
```

Your data is kept. [Make a backup](#back-up-to-a-file) first. If you set `DMTK_VERSION`, change it to the version you want before you run these.

## Back up to a file

All your data is in the Docker volume `dm-toolkit-data`. This writes it to a file in the current folder:

```sh
umask 077
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint tar app -czf - -C /data . > dm-toolkit-data-$(date +%Y-%m-%d).tar.gz
docker compose start app
```

Copy the file off the server. It is not encrypted, and it holds your whole campaign and the saved sign-ins, so keep it private.

The **Make backup now** button in **Setup** is different. It keeps a backup inside the volume, which does not help if the server's disk fails. It also leaves out pictures and sound files.

### Put a file back

This **deletes** what is in the volume now. First check that the file is a good one. Use your file's name.

```sh
tar -tzf dm-toolkit-data-2026-05-03.tar.gz | grep campaign.db
```

It must list `./campaign.db`. If it does not, or shows an error, stop here. Otherwise:

```sh
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint sh app -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < dm-toolkit-data-2026-05-03.tar.gz
```

This also brings back the password and the signed-in devices from that day. If you have changed the password since, remove the old one now with `docker compose run --rm app --reset-password`.

Then start the app:

```sh
docker compose up -d
```

## Restore a backup made in the app

Press **Restore** next to it in **Setup**. If the app does not start:

```sh
docker compose stop app
docker compose run --rm app --restore latest
docker compose up -d
```

To pick another backup, put its file name in place of `latest`. With a name that does not exist, the command lists the backups. See [Backups and restore](../README.md#backups-and-restore) for what they hold.

## Public address

A public address lets you, the DM, sign in from outside your home over HTTPS. The table screen and player phones still work only at home. Skip this if you do not need it.

Caddy, a small web server in the same compose file, gets the certificate and passes requests to the app.

### What you need

- A domain name you control, such as `dm.example.org`.
- A DNS record for that name that points to your home's public IP address. If that address changes now and then, use a dynamic DNS service.
- A router that can forward ports to the server. Some internet providers share one public address between customers, and then this does not work.
- TCP ports 80, 443 and 444 free on the server.

### Steps

1. In your router, forward **TCP 80, 443 and 444** to the server. **Never forward 3000 or 3001.** Without 444, all works except YouTube.
2. If the server has a firewall, allow those ports too. With `ufw`: `sudo ufw allow 80/tcp`, `sudo ufw allow 443/tcp` and `sudo ufw allow 444/tcp`.
3. Add these lines to `.env`, with your name:

   ```
   COMPOSE_PROFILES=public
   DMTK_PUBLIC_NAME=dm.example.org
   ```

4. Start, and read the logs:

   ```sh
   docker compose up -d
   docker compose logs app
   ```

5. The logs show:

   ```
   The public address is off until you set a password. Open this link once:
   https://dm.example.org/#setup=…
   ```

   Open the newest link and choose your password. Anyone who has the link can set the password before you, so do not share it.

A password that you set earlier without a public address does not count here. You choose a new one through the link, and it must differ from the old one.

If the page does not load, look at `docker compose logs caddy`, and check the DNS record and the forwarded ports.

### After that

- Use `https://dm.example.org` for the DM page, at home too. The plain `http://` address says `This connection is not encrypted, so the password is not used here.` and links to the public one. (A browser on the server itself can still sign in over `http://localhost:3000`.)
- The table screen and phones keep using the home `http://` addresses. Their traffic is **not encrypted**.

### The public name does not load at home

Some routers cannot send a home device to their own public address. Then the name works on mobile data but not on your Wi-Fi. Add a **local DNS** entry in your router (or in your own DNS server, if you run one) that points `dm.example.org` to the server's home address, such as `192.168.1.20`. A device that uses its own "private" or "secure" DNS may ignore it.

### What can be reached from outside

With ports 80, 443 and 444 forwarded:

- Port 80 sends visitors on to HTTPS.
- Without signing in, a visitor gets the sign-in page and the files it needs, and the empty YouTube player page on port 444. Other requests are refused.
- A signed-in DM can use the whole DM page. To export or import a campaign, they must enter the password again.
- `/table` and `/play` show `This works only at home`.

The limits of this protection:

- **The password is the only lock.** There is no second factor.
- After 5 wrong tries in a minute, an address waits a minute. Someone who tries from many addresses is slowed only by the app checking one password at a time. Choose a long password that you use nowhere else.
- Other programs and users on the server can reach the app's local port 3080, and can get round the limit for each address.

### No internet at home

Without a public address, the app works at home without internet. (YouTube needs internet.)

With a public address, plain HTTP at home does not let you sign in, so an internet outage can lock you out of the DM page. To get back in, turn the public address off:

```sh
docker compose --profile public down
```

Put `#` in front of **both** public lines in `.env`, then run `docker compose up -d`. Your password now works at the home address, unencrypted.

To turn the public address on again, remove the `#`, run `docker compose up -d` and open the new setup link. Because the old password may have crossed your network unencrypted, you must choose a different one.

### What the home check cannot catch

As a safety net, the app refuses connections to ports 3000 and 3001 from addresses that are not on a home network. It also refuses requests there that carry a proxy's headers. Do not rely on this in place of the router rules above. It misses:

- **Published ports** in Docker, where Docker may put its own address in place of the visitor's.
- A router, VPN or tunnel that replaces the visitor's address with its own.
- Providers whose customers share addresses in the 100.64.0.0/10 range, which counts as home.
- A proxy that points at port 3000 and adds no headers.

### Your own proxy instead of Caddy

Set only `DMTK_PUBLIC_NAME` in `.env`, without `COMPOSE_PROFILES`. The proxy must run on the server. It must:

- Send `https://dm.example.org` to `127.0.0.1:3080`, and port 444 of that name to `127.0.0.1:3081`.
- Pass the `Host` header on unchanged, and pass WebSockets.
- Put the visitor's real address last in `X-Forwarded-For`. A proxy that only passes on the visitor's own `X-Forwarded-For` lets visitors forge their address and get round the limit on wrong tries.

Point it at 3080, never at 3000.

## Publishing ports instead of host networking

Prefer the compose file as it is. If you must publish ports, create `compose.override.yaml` beside it:

```yaml
services:
  app:
    network_mode: bridge
    ports:
      - '3000:3000'
      - '3001:3001'
```

Set `DMTK_HOME_ADDRESS` in `.env`, then run `docker compose up -d`. Keep the port numbers the same on both sides.

You then lose protection: published ports can get past the server's firewall, and the app may not see who really connects, so the home check and the limits on wrong tries may not work. Never forward these ports on your router. The public address in this guide does not work this way.

## Ports in use

If another program has port 3000 or 3001, the app keeps restarting and `docker compose logs app` says `Port 3000 is already in use`. Stop the other program. Or, **without a public address**, move the app with `compose.override.yaml`:

```yaml
services:
  app:
    command: ['--port', '3010']
```

Run `docker compose up -d`. The app then uses 3010 and 3011.

For ports 80, 443 and 444, stop the program that has them, or use [your own proxy](#your-own-proxy-instead-of-caddy).

## Stop and remove

Stop, keeping your data:

```sh
docker compose down
```

Remove everything, **including all maps, sounds and backups** in the volume:

```sh
docker compose --profile public down --volumes
docker image rm ghcr.io/zevaryx/dm-toolkit:latest
```

## Build the image from the code

For people who want to run their own changes. In a copy of the project:

```sh
git clone https://github.com/zevaryx/dm-toolkit.git
cd dm-toolkit
docker build -t dm-toolkit .
printf 'DMTK_IMAGE=dm-toolkit\n' >> .env
docker compose up -d
```

To update, run `git pull`, then `docker build -t dm-toolkit .`, then `docker compose up -d`. Do not use `docker compose pull` for your own image.
