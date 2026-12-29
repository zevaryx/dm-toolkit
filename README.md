# D&D DM Toolkit

A two-screen toolkit for in-person D&D: the DM controls the game from a laptop or phone, and a projector shows the map on the table. You run it on your own laptop, and the other screens connect to it over your home Wi-Fi.

## What it does now

- Plays music, ambience (background sound such as rain) and sound effects, and YouTube videos. It comes with 181 built-in sounds in 16 [sound packs](#sound-packs). See [Play sound](#play-sound).
- Shows your own maps (pictures you upload) or starter maps at the table.
- Keeps areas of a map hidden until you reveal them.
- Adds player and monster tokens, with conditions. Players can move their own tokens with the table computer's mouse or their phones.
- Lets players follow the map and move their own character on their phones. See [Player phones](#player-phones).
- Measures distances, and moves, scales or locks what the table shows.
- Runs initiative and turns, and keeps track of hit points. See [Run a fight](#run-a-fight).
- Keeps your notes on maps and tokens. See [Notes](#notes).
- Shows handouts (a picture or a short text) at the table. See [Handouts](#handouts).
- Looks up monsters, spells, conditions and items in the free rules, and adds monsters from them. See [Rules](#rules).
- Reads a player's character from D&D Beyond's PDF export, and gives player tokens a portrait. See [Characters](#characters).
- Starts a prepared scene (a map, its sound and a handout) with one tap. See [Scenes](#scenes).
- Takes your campaign to another computer in one file. See [Campaign file](#campaign-file).
- Saves every change, and makes backups you can go back to.
- Fits the picture to your table (**Table fit**) and checks whether the table computer is fast enough (**Load test**). Both are in the **Setup** tab.
- Reconnects by itself after a Wi-Fi drop or a sleeping phone.

**Not tested yet:** phase 2 on a real Raspberry Pi or Linux laptop, a real phone, a real projector and Windows. Nothing in phase 3 (sound) has been tried on a real Raspberry Pi, phone, iPad, projector or Windows computer. Real YouTube was tried only briefly, in a Chromium browser on a desktop computer. Nobody has listened to the new sounds in the sound packs yet. Phase 4 (fights, notes and handouts) and phase 5 (player phones) have not been tried on real devices yet. The same goes for phase 6 (rules, characters, portraits, scenes and the campaign file). Reading a D&D Beyond PDF was tried with one real export from 2024. Phase 7 (installers, password, public address and Docker) has not been tried on a real Windows computer, Mac, home server or router. The [table test](docs/table-test.md) is the checklist for trying these at your table.

## What you need

If you install the app with the [install guide](docs/install.md) or the [self-host guide](docs/self-host.md), you do not need Node.js or Git.

- A laptop (Windows, macOS or Linux) with [Node.js](https://nodejs.org) 22.18 or newer (24 or 26 advised) and [Git](https://git-scm.com). To check your Node version, run `node --version`.
- A table computer connected to the projector. This guide uses a Raspberry Pi 4. [Other computers](#table-display-on-another-computer) work too.
- A home Wi-Fi network that all the devices join.
- A mouse on the table computer, if players are to move their tokens there.
- Optional: a phone for the DM, and one for each player.

## Start the app

**New here?** Follow one of these guides instead of the steps below:

- [Install on Windows, macOS or Linux](docs/install.md)
- [Run it on a Linux home server with Docker](docs/self-host.md)

<!-- Delete the next line once the repository is public and the first release is out. -->
The downloads in these guides work only after the repository is public and the first release is out. Neither has happened yet.

The steps below are for people who work from the code.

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

## Update from an earlier phase

This is for the code. To update an installed app, see [Update](docs/install.md#update). For Docker, see [Update](docs/self-host.md#update). To switch from the code to the installed app, see [Move your data](docs/install.md#move-your-data).

Stop the app (Ctrl+C). In the `dm-toolkit` folder, run these one at a time:

```sh
git pull
npm install
npm start
```

The app makes a backup first, then updates your saved data. It also adds the new [sound packs](#sound-packs): all the High fantasy packs and Table moments are on, as far as your library has room. Starter sounds you deleted stay deleted. Your table fit and signed-in devices are kept. It makes a backup before any update that changes your saved data.

Coming from phase 1, the sample map is fully revealed, and your token is where you left it, as a player named `Token`.

**Allow the table's mouse once.** After the update to phase 5, no table screen can move tokens until you say so. With the table page open, the DM page says, for example, `Screen 47 is new. Its mouse cannot move tokens yet.` Press **Allow**, check that the screen at your table shows the same number, and press **Allow** again. The app remembers this, also after a restart.

The app now also uses port 3001 (3444 with HTTPS), for YouTube. If you opened port 3000 in a firewall by hand, [open this one too](#troubleshooting).

## Open the DM page

1. On the laptop, open `http://localhost:3000` in a web browser.
2. Type the join code and press **Join**.
3. On the phone, connect to the same Wi-Fi, open the phone address the app printed, and join with the same code.

The join code changes every time the app starts. With **Remember this device** ticked (the default), a device stays signed in for 180 days, across restarts.

**Password (optional).** To sign in with your own password instead of the code, open **Setup** and, under **DM password**, press **Set a password**. It needs 12 to 128 characters. Setting or changing it signs out your other DM devices. To go back to the code, stop the app and run `npm start -- --reset-password` once, then start as usual.

The DM page has the tools **Move**, **Measure**, **Areas** and **Table** above the map, and the tabs **Tokens**, **Initiative**, **Sound**, **Maps** and **Setup**. On a phone, the tabs are at the bottom, with a **Map** tab.

## Run a game

A new install starts with the sample map at the table, fully revealed, with no tokens.

1. **Add a map.** In **Maps**, press **Add map**. Either press **Add** next to a starter map, or press **Upload a picture**, choose the file and press **Upload**.
2. **Set the grid** (your own pictures only). The app asks `Does the picture have squares drawn on it?` Press **Yes, match them** or **No, or I know how many**, follow the steps, then press **Save**. A file name with the size in it, such as `cave 40x22.png`, can skip to the last step. To do this later, use **More**, then **Grid**.
3. **Add tokens.** Press **Open** on the map if it is not already open. In **Tokens**, press **Add token**, choose **Player** or **Monster**, fill in the form and press **Add**. Drag each token into place. New monsters are hidden: tap one with the **Move** tool and press **Show to players** when the time comes. You can also add [monsters from the rules](#add-monsters) and [characters from D&D Beyond](#add-a-player).
4. **Reveal the start area.** A new map is completely hidden. Choose **Areas**, drag a box over some squares and press **Reveal**. **Hide** covers them again.
5. **Show it at the table.** In **Maps**, press **Show at table** next to the map, then **Show**.
6. **Players move.** At the table computer, a player clicks their token and then clicks a square, or drags it. The first time, [allow the table's mouse](#the-tables-mouse). Players can also use [their phones](#player-phones). Monsters cannot be moved either way. To stop players moving, untick **Players can move their tokens** in **Tokens**.
7. **Measure.** Choose **Measure** and drag from one square to another. Tick **Show at the table** if players should see the line.
8. **Keep marker lines lined up.** Choose **Table** to move what the table shows or change its scale. Before drawing on the table with a marker, press **Lock table view**. It stops the map, position and scale at the table from changing until you unlock it.

The table view moves in whole squares. If you move it away and back at the same scale, the squares land on your marker lines again.

## Scenes

A scene is a map, and if you like a sound mix and a handout, ready to start with one tap. Players do not see scene names.

### Prepare a scene

1. Make the map ready: tokens, hidden areas and, for the table view, show it at the table before the players come.
2. Open **Maps**, choose **Scenes** at the top and press **Add scene**.
3. Choose the **Map**. Type a **Name**, or keep the map's name.
4. Under **Sound**, keep **Leave as it is**, or choose **Change it** and pick **Music**, **Ambience** and their volumes. For each ambience sound, choose it and press **Add**. **Use what is playing now** fills these in.
5. Choose a **Handout** if you want one, and press **Save**.

A scene does not copy its map. Tokens, notes, hidden areas and the table view belong to the map, so two scenes on one map share them.

### Start a scene

Press **Start** next to it. The map goes to the table and opens on your device, the sound changes, and the scene's handout goes up. Any other handout, or the code for phones, comes down. Effects are left alone.

- **Players come along.** Those on the map at the table join the new map. If no player is there, all players come. A player who already has a place on the scene's map stays there, so you can set where they begin.
- **Monsters are not reset.** Starting a scene again leaves them where they are, with their hit points.
- **Undo** brings back the map, sound and handout from before. It is in the message after the start, and at the top of the **Scenes** list until another map goes to the table or the app restarts. If the same scene was started twice, it goes back to before the first start. Players may already have seen the new map.
- **A fight is running** on the map that would leave the table: the app asks first. Press **Start** to go on. The fight is kept.
- **Start is off** while the table view is locked, unless the scene's map is already at the table. Press **Unlock table view** at the top of the list. It is also off when the map has no grid or was deleted, and during **Table fit** and the load test.

To change a scene, press **More**, then **Edit**, **Open map**, **Up**, **Down** or **Delete**. Deleting a scene keeps its map, tokens and sounds. You can have up to 100 scenes.

## Player phones

Players can follow the map on their own phones and move their own character. There is nothing to install. Each player needs a player token on the DM page, and a phone on the same Wi-Fi as the laptop.

### Join

1. On the DM page, open **Setup** and press **Phones**. Under **Code for phones**, press **Show at table**. The code covers the map.
2. Each player scans the code with the phone's camera, opens the page and taps their character.
3. On the DM page, a button such as `1 asking` appears at the top. Press it, check the name and the phone's number with the player, and press **Approve**.
4. When everyone is in, press **Take down**.

No table screen? Let players scan the code on the DM page.

- **A phone stays approved** for 180 days, also after the app restarts. The player just opens the page again.
- **A character is missing from the list.** The list shows player tokens that players have seen on the map, or all of them if none has been seen yet. A token that is hidden from players is never on it.
- **New phone, same character.** The player picks the character on the new phone, and you press **Move here**. The old phone stops.
- **The code does not open.** If **Try another address** is shown under the code, press it and scan again.
- The code changes each time the app starts. Phones you approved do not need the new one.

Up to 24 phones can be approved, and 8 can wait at once.

### Move

The player presses **Move**, taps a square, then presses **Move here**. A phone can move only its own character, and only to revealed squares. You can always move any token yourself. While a handout is up, or during **Table fit** and the load test, phones show no map.

### Remove a phone

Open **Phones** and press **Remove** next to it. The map goes from that phone at once. It can ask again after 30 seconds, and you can press **Refuse**.

If someone who should not have the code keeps asking, press **New code**. The old code stops working and everyone who is waiting is dropped. Phones you approved keep playing.

### If the laptop's address changes

Phones know the laptop by its address. After a change, show the code again, let the players scan it, and approve them again. The table's mouse needs **Allow** again too. To avoid this, [reserve the laptop's address](#reserve-the-laptops-address).

### The table's mouse

Anyone on your Wi-Fi can open the table page, so only one table screen, the one you allowed, can move tokens. Every table screen has a two-digit number. One that is not allowed shows it at the bottom edge: `Screen 47: the mouse is off until the DM allows it.`

To allow a screen, press **Allow** on the DM page, in the message over the map or in **Setup** next to the screen's number. Check the number at your table first. Allowing another screen takes the permission from the one before.

## Play sound

Open the **Sound** tab. Sound plays on the table computer unless you change it, so the DM page can be just the remote control. YouTube videos are different: they [play on your laptop](#youtube).

- **Quick effects.** Tap a button to play that effect. Each tap plays it again, on top of the last. There are up to 9 buttons. To change them, press **Edit** next to an effect and switch **Quick effect** on or off.
- **Library.** Choose **Music**, **Ambience** or **Effects**, then tap a sound. To see fewer, choose a pack, or **Your sounds**, under **Pack**. One piece of music plays at a time, and a new one fades in over the old one. Up to 6 ambience sounds can loop together. Up to 12 effects can sound at once.
- **Volumes.** Under **Playing**, **Music**, **Ambience** and **Effects** each have **-** and **+** buttons. If one sound is louder than the rest, press **Edit** next to it and turn down **Volume of this sound**.
- **Stop.** **Stop** ends one piece of music or ambience. **Stop effects** ends the effects. **Stop all** ends everything, with no question asked.
- **Bring back.** After **Stop all**, press **Bring back** to return the music and ambience from about where they were. Effects do not come back. The button goes once you play other music or ambience.

Nothing plays after the app restarts until you press something. If sound cannot be heard, a warning at the top of the **Sound** tab says why.

### Add your own sounds

1. Press **Add sound**, then **Upload files**, and choose one or more files.
2. Choose the **Group**. Add a name or tags if you like, then press **Upload**. On a phone, keep it unlocked until the upload ends.

- Files can be MP3, M4A, OGG or WAV, up to 50 MB each.
- On Apple devices, OGG needs iOS 18.4 or newer. MP3 is the safer choice.
- An effect can be 1 minute long at most.
- The library holds up to 500 sounds. Built-in sounds count too, also those in packs that are off.

Press **Edit** next to a sound to rename it, move it to another group, or delete it. **Listen on this device** plays it only where you are, so the players do not hear it.

### YouTube

1. Press **Add sound**. Under **YouTube link**, paste the link, type a name, choose **Music** or **Ambience**, and press **Add**.
2. Tap it in the library to play it.

Videos play on your laptop, so players see neither the video nor its title. The sound comes from the laptop too, so connect the laptop to your speakers.

- You can start a video from your phone. The laptop must have the DM page open, in a wide window.
- The laptop's browser needs one tap or click before it can play sound. If you see `YouTube needs a tap on your laptop.`, press **Turn on sound** on the laptop, then tap the video again.

**To play a video at the table instead,** tick **Show on the table**. Players can then see the video and its title. You find the checkbox when you add the link, under **Edit**, and in the video's row under **Playing**, where it moves the video at once. The video appears small in a corner. To move it to another corner, press **Move video**. **Table fit** stops a video at the table.

YouTube needs internet and may show ads. One video plays at a time. YouTube does not allow its player to be hidden, which is why videos play on your laptop instead of hidden at the table. The load test stops all sound, videos too.

### Choose where sound plays

On the **Sound** tab, press **Plays on**.

**Sounds** (everything except YouTube) has the choice **Table computer** or **This device**.

- Choose **This device** on the device itself. It cannot be chosen from another one.
- Sound on a phone stops when the phone locks. The table computer keeps playing.

**YouTube** shows which laptop plays your videos, such as `Now: this device.` To use a different one, open **Plays on** there and press **Play YouTube on this device**. The button needs a wide window. Pressing play on a video in a wide window also moves YouTube to that device.

If a DM device shows `Sound is off on this device until you tap.` or `YouTube is off on this device until you tap.`, press **Turn on sound**.

### Sound packs

The app has 181 built-in sounds (music, ambience and effects) in 16 packs. To choose your packs, open **Sound**, go to **Library** and press **Sound packs**. Each pack has a switch.

| Heading | Pack | On at the start | For example |
|---|---|---|---|
| Other worlds | Space and sci-fi | No | Ship engine, Ray gun, Airlock |
| Other worlds | Gothic horror | No | Ticking clock, Heartbeat, Scream |
| Other worlds | Sea and pirates | No | Free pirates, Cannon, Gulls and waves |
| High fantasy | Basics | Yes | Battle, Rain, Sword hit |
| High fantasy | Busy tavern | Yes | Drunken party, Tavern crowd, Bottles clink |
| High fantasy | Town and market | Yes | Marketplace, Blacksmith, Church bell |
| High fantasy | Wilds and weather | Yes | Brook, Blizzard, Wolf howl |
| High fantasy | Crypt and undead | Yes | Catacombs, Zombies, Bones break |
| High fantasy | Monsters | Yes | Dragon fire, Bear roar, Werewolf |
| High fantasy | Spells | Yes | Lightning bolt, Ice spell, Teleport |
| High fantasy | Dungeon and traps | Yes | Water drips, Trap springs, Castle gate |
| High fantasy | Temple and cult | Yes | The ceremony, Gong, Temple crowd |
| Modern and future | 1920s mystery | No | Sad jazz, Steam train, Typewriter |
| Modern and future | Modern and spy | No | The chase, Police siren, Helicopter |
| Modern and future | Cyberpunk | No | Neon light, System glitch, Sliding door |
| Any game | Table moments | Yes | Drum roll, Applause, Wrong answer |

Basics holds the 27 starter sounds of earlier versions.

- **Switching a pack on** for the first time adds all its sounds that are not in your library yet. After that it only shows the ones that are there.
- **Switching a pack off** hides its sounds in the library and when you choose sounds for a scene. It deletes nothing. Scenes, quick effects and sounds that are playing keep working, and a scene still shows the sounds it uses. To remove a quick effect from a pack that is off, switch the pack on and edit the sound.
- **Deleted sounds** of a pack come back only when you ask, even if you deleted all of them. Press **Put back** under the pack in **Sound packs**. **Add sound** also has a button that puts back the missing sounds of all packs that are on. Changes you had made to a deleted sound are lost.
- **A full library** (500 sounds) may take only part of a pack, or none of it. Delete some sounds first.

Each built-in sound is CC0 or dedicated to the public domain. [The credits](assets/sounds/CREDITS.md) say where each came from.

## Run a fight

The app runs one fight at a time, on the map you have open when you start it. The fight and hit points are kept when the app restarts.

1. **Start.** Open **Initiative** and press **New fight**. Tick who is in it. Type each player's total. Leave a monster's number empty and the app rolls, adding the **Modifier**. Monsters with the same name, such as `Goblin 1` and `Goblin 2`, share one roll. **Add a line** adds something with no token, such as a lair action.
2. **Check the order.** Press **Make the order**. To change it, press **More**, then **Change order**. Then press **Start round 1**.
3. **Take turns.** Press **Next turn**. It is on the **Initiative** tab and above the map. **Previous turn** goes back, but does not undo damage.
4. **Change the fight.** Under **More**, **Add to fight** adds tokens that arrive late, and **End fight** clears the order. In **Change order**, **Take out** passes over a creature's turns. **Bring back** returns it.

At the table, four arrowheads point at the token whose turn it is. Words such as `Kira's turn` show at both long edges, or only at the bottom [on a TV](#use-a-tv-on-a-wall-or-stand). A monster shows its label, or `A monster's turn` if it has none.

**On a hidden creature's turn, the table keeps showing the last turn.** The same goes for a line with no token. Your list says, for example, `The table still shows Kira's turn.`

### Hit points

Hit points are optional. Type them when you add a token (**Hit points** for a monster, **Maximum hit points** for a player). For a token you already have, tap it with the **Move** tool, press **Hit points**, type the maximum and press **Set maximum**.

- **Damage or heal.** Press the creature's row in **Initiative**, or tap its token and press **Hit points**. Type the number, then press **Damage** or **Heal**. **Temporary** gives temporary hit points.
- **Several at once.** Press **Several tokens** (in **Tokens** or **Initiative**). Tick who is hit, press **Half** for those who take half, then press **Hit points for …**.
- **Undo** takes back the last change. It is gone after a restart.
- **At 0** nothing happens by itself. On the **Hit points** screen, **Take out** takes a creature out of the fight.

Players never see the numbers. To let them see the word `Bloodied` on tokens at half their hit points or fewer, open **Setup** and switch on **Show Bloodied to players**. It is off to begin with.

## Rules

Press the **Rules** button (a book) at the top right of the DM page. It holds the monsters, spells, conditions and items of the [two free rules documents](#rules-texts), not everything from the books. It needs no internet. Only you see it.

Type in **Find by name**, or pick a kind under **Show**, and tap an entry. **Close** takes you back to where you were.

The app shows the 2024 rules. For 2014, open **Setup** and change **Rules edition**. Monsters you already added keep their edition.

**During a fight:**

- **Stat block:** tap the monster with the **Move** tool and press **Stat block**. Or press its row in **Initiative**, then **Stat block**. A note on the monster is at the top of the stat block.
- **Conditions:** press the creature's row in **Initiative**, then the condition, such as **Prone**.

### Add monsters

1. Set the grid of the map first.
2. Find the monster in **Rules** and press **Add to map**. Or, in **Add token**, choose **Monster** and press **Choose from the rules**.
3. Set **How many** (up to 20) and press **Add**. The hit points are filled in with the average. You can change them.
4. Drag the monsters into place. They are hidden from players.

**A monster you added by hand** has no stat block. In **Tokens**, press it, then **Stat block**. Find the entry and press **Use this**. Monsters with the same name on that map, such as `Goblin 1` and `Goblin 2`, all get it. Their hit points do not change. To pick another, press **Change stat block** at the end of the stat block.

## Characters

A player token can hold the character's details: class and level, armor class, speed, initiative, passive Perception, abilities and maximum hit points. Only you see them. Players see the name and the picture.

### Add a player

1. On D&D Beyond, open the character and choose **Manage**, then **Export to PDF**.
2. In **Tokens**, press **Add token**. Press **Choose a PDF** and choose that file.
3. Check what was filled in. Type anything marked `Not found in the PDF.`, or leave it empty.
4. Press **Add**.

Only **Name** is required, and it can have 12 characters. A longer one is shortened, so check it: players see it. The app does not keep the PDF. You can also skip the PDF, type the name and open **More details**.

### Look up or update a character

In **Tokens**, press the player, then **Character**. From the **Hit points** screen, **Character** opens it too.

- **Edit** changes the details. For a player without details, press **Type them** or **Choose a PDF**.
- **After a level up,** export a new PDF and press **Update from a PDF**. Untick what you want to keep, then press **Update**. The damage taken stays: if the maximum rises by 8, the current hit points rise by 8 too. A player at 0 stays at 0. Name and picture do not change.

### Portraits

A portrait is your own picture in place of a starter picture. Players see it at the table and on their phones.

- **For a new player,** press **Choose a portrait** in **Add token**. After a PDF, press **Change picture** first.
- **For a player you have,** press the player in **Tokens**, then **Change picture**, then **Choose a portrait**.

Drag the picture under the round window, zoom with **Zoom in**, **Zoom out** or two fingers, and press **Use this**. Only the part in the window is kept.

## Notes

Only you see notes. A token or a map can have one.

- **A map:** press the note button at the top right of the map.
- **A token:** tap it with the **Move** tool and press **Note**.

Just type. The note saves by itself and then says `Saved.` Wait for that before you close the page. If something is not saved yet, **Sign out this device** asks first, because signing out drops it.

If you changed the same note on two devices, the app asks which to keep: **Use that one** or **Keep mine**. Deleting a token or a map deletes its note.

## Handouts

A handout is a picture or a short text that covers the map at the table, such as a letter or a portrait.

1. Open **Maps** and choose **Handouts** at the top. Press **Add handout**.
2. **For a picture,** press **Choose a picture**, or **Take a photo** on a phone or tablet. Type a name and press **Add**.
   **For a text,** choose **Text**, type the name and up to 600 characters, and press **Add**.
3. Check the preview, then press **Show at table**. To remove it, press **Take down**, which is at the top of every tab while a handout is up.

- A text shows twice, once for each long side of the table, or once [on a TV](#use-a-tv-on-a-wall-or-stand), where longer texts fit. A picture shows once. Press **Turn** to face it toward someone.
- While a handout is up, players see no map or turn words and cannot move tokens, at the table or on their phones. A video at the table stays in view.
- Phones do not show the handout. They say `The DM is showing something. Look at the table.`
- **A handout covers the map but is no lock.** Squares you have revealed are still sent to the table page behind it, where someone with the skill could read them. Hide what players must not see.
- The [code for phones](#player-phones) takes the place of a handout. Only one of them is up at a time.
- Players do not see handout names.
- **After a restart, no handout is up.** **Table fit** and **Load test** also take it down.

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

If the laptop's address or the port changes, run step 2 again with the new address, then restart the Pi. After a new address, [allow the table's mouse](#the-tables-mouse) again.

If the Pi loses power within about half a minute of opening the page for the first time, it may also need **Allow** again.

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

Do the table fit after the browser is full screen.

### Use a TV on a wall or stand

Text at the table shows twice, once for each long side. If everyone looks from the same side, open **Setup** on the DM page and switch off **Table text faces both sides**. All text then shows once, upright. You can switch it at any time, and the app remembers it.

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

With one table display connected, open **Setup** on the DM page and press **Table fit**. Unlock the table view first: table fit and the load test are off while it is locked.

1. **Mark the table.** Mark the 4 corners of a rectangle in the middle of the table. Enter its width and height in inches.
2. **Put each corner on its mark.** Move each numbered corner on the projection onto its mark, using the DM page's buttons, the keyboard, or the table computer's mouse.
3. **Check with a ruler.** 10 squares should measure 10 in, within 1/8 in. If they do not, press **Squares measure wrong?**, enter what you measured, and press **Adjust**.

Press **Save**. Do the fit again if the table screen's resolution changes, or if the projector or table moves.

## Options

Put options after `--`:

```sh
npm start -- --port 3010
```

| Option | What it does |
|---|---|
| `-p`, `--port <number>` | Port to use. Default 3000. |
| `--cert <file>` | Certificate for HTTPS. Needs `--key`. |
| `--key <file>` | Private key for HTTPS. Needs `--cert`. |
| `--restore <name>` | Go back to a backup, then stop. See [Your data](#your-data). |
| `--data <folder>` | Folder for your maps, sounds and settings. Default: `data` in the `dm-toolkit` folder. |
| `--public-url <address>` | The `https://` address people open from the internet, such as `https://dnd.example.com`. It needs a proxy on the same computer that sends it to port 3080. See the [self-host guide](docs/self-host.md#public-address). |
| `--open` | Open the DM page in the browser. If the app already runs on this data, open that one and stop. |
| `--reset-password` | Remove the DM password and sign out all DM devices, then stop. Maps and sounds are kept. Stop the app first. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

With HTTPS on, the HTTPS port is the port plus 443 (3443 by default). YouTube's player uses the next port after each: 3001, and 3444 with HTTPS. A public address uses the port plus 80 and the one after it (3080 and 3081), on this computer only. `--port` can be 1 to 65534, at most 65454 with a public address, or at most 65091 with HTTPS.

Some settings can also be environment variables. A flag wins over its variable.

| Variable | Same as |
|---|---|
| `DMTK_DATA` | `--data` |
| `DMTK_PUBLIC_URL` | `--public-url` |
| `DMTK_HOME_ADDRESS` | No flag. The home address to show for the table and phones, such as `192.168.1.20`, in place of the one the app finds. |

An installed app takes the same options: `~/.local/bin/dm-toolkit` on macOS and Linux, `launch.cmd` on Windows (see [the install guide](docs/install.md#port-3000-is-already-in-use)).

## Optional: HTTPS

By default the app uses plain HTTP. Someone with the skill, on the same Wi-Fi, could then read or change the traffic. A copied sign-in from a remembered device would give them DM access for up to 180 days, even after a restart, until that device signs out or you stop the app and delete `data/devices.json`. HTTPS protects the phone's connection. It does **not** protect the table display or [player phones](#player-phones), which stay on plain HTTP.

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

- The phone uses the `https://` address the app prints, on port 3443. YouTube also needs port 3444. Join again with the code (or your password), and always open the `https://` address itself.
- Give `--cert` and `--key` every time. A plain `npm start` goes back to HTTP.
- When you first switch, stop the app and delete `data/devices.json`. Otherwise sign-ins made over plain HTTP work again whenever you start without HTTPS.
- Only the laptop itself can use the DM page over plain HTTP.
- Players' phones keep using plain HTTP, because a certificate would have to be installed on each of them. Their code still works.
- For the Pi, nothing changes. It keeps the same `http://…/table` address.

If the laptop's address changes, make the certificate again.

## Who can see what

- The DM page needs the join code, or your password once you set one. A password does not encrypt anything: without [HTTPS](#optional-https), it crosses your Wi-Fi as plain text when you sign in.
- With a [public address](docs/self-host.md#public-address), the sign-in page is open to the whole internet, and the password is the only lock on the DM page. The table page and player page do not work there.
- The table page needs **no code**. Anyone on your Wi-Fi can open it and see what players see. Only the screen you [allowed](#the-tables-mouse) can move player tokens. While an extra table page is open, table fit and the load test do not work.
- The player page needs the code for phones and your **Approve**. Anyone who sees the code can ask to join, and is told the names and pictures (also portraits) of the characters on the list, and which of them have a phone. They see nothing of the map before you approve them.
- An approved phone gets what the table page shows of the map, the tokens and the turn, for the whole revealed map. While a handout is up it is told only that, and gets no map.
- Traffic to phones is **not encrypted**, also with HTTPS on. Someone with the skill, on your Wi-Fi, could copy a phone's sign-in, see what that phone sees and move its character. **Remove** the phone to stop them. It gives them no DM access.
- Hidden areas and hidden tokens are never sent to the table page or to phones. A token standing even partly in a hidden area is not sent either. Players can still see the shape of the hidden areas and the map's size in squares, and hiding something does not make them forget it.
- Players see the labels and conditions of the tokens they can see. Numbered labels, such as `Goblin 5`, can give away how many there are.
- The table page is never sent sound names, tags, file names or your library. It does get the sounds that play there, and can fetch a sound it has played again until the app restarts, the sound is deleted or a backup is restored.
- The table page is sent nothing about a video that plays on your laptop. A video with **Show on the table** ticked shows the video and its title to everyone who can see the table.
- Sound plays on one table page only. If someone else opens the table page before your table computer does, the sound goes to their screen. The DM page then warns `Two table displays are open. Close one.` once both are open.
- Hit points, initiative numbers, the order, the round and notes are never sent to the table page or to phones. The one exception is the word `Bloodied`, if you switch it on.
- The table page and phones are not told about a hidden creature's turn. Players may still guess from a long wait, or when the turn mark goes and no new one appears. A player's token that they have seen before still gets the turn words if it moves out of sight, unless you hide it from players.
- The table page gets only the handout that is up, never its name. Anyone who opens the table page can see it. The copy of a photo sent to the table does not include where or when it was taken. The original stays on the laptop.
- The table page and phones get a player's portrait only where they get that player's token or name. The copy they get does not include where or when a photo was taken. A screen or phone that was given a portrait can fetch it again until you change it, delete the player, restore a backup, import a campaign or restart the app.
- Rules, stat blocks, character details, scene names and campaign files are never sent to the table page or to phones. A scene start shows them the map, sound and handout, as if you had changed each yourself.
- Map names, scene names, sound names, handout names and monsters' private names are shown only on the DM page. Without [HTTPS](#optional-https), someone with the skill, on your Wi-Fi, could read them and other DM traffic, including notes, character details and hidden things.

## Your data

The app saves each change as you make it, in the data folder. From the code, that is the `data` folder inside `dm-toolkit`. For an installed app, see [Your data](docs/install.md#your-data) in the install guide. With Docker, it is the volume `dm-toolkit-data`.

| Name | Holds |
|---|---|
| `campaign.db` | Maps, tokens, hidden areas, hit points, the fight, notes, handouts, character details, scenes, what the table shows, and the sound library |
| `pictures` | Map and handout pictures, and portraits |
| `sounds` | Sound files you uploaded |
| `backups` | Backups |
| `state.json` | Table fit, the direction of the table's text, last load test result |
| `devices.json` | Remembered DM devices |
| `phones.json` | Approved player phones, and the table screen that may move tokens |
| `password.json` | The DM password, only as a scrambled form (a hash) that it can be checked against |
| `running.json` | While the app runs: its port, and a one-time key that lets the shortcut sign in this computer's browser |
| `first-run` | On a new install, until you close the welcome page |

None of this is encrypted. Backups in **Setup** do not include the last three, and a restore does not change them.

### Backups and restore

A backup holds your maps, tokens, hidden areas, hit points, notes, the fight, your handouts, character details and scenes at one moment, but not the handout pictures or portraits. The app makes one before a restore, before an import and before an update that changes saved data. To make one yourself, open **Setup** and press **Make backup now**. It does not make them on a timer.

Sound files are not copied into backups. Restoring a backup stops all sound and keeps your current sound library. A sound you added since the backup stays, and a deleted one does not come back. (The one exception: if the current data is too damaged to read, you get the backup's library.) Which [sound packs](#sound-packs) are on does go back to how it was in the backup. A backup from before sound packs gives the packs that are on at the start.

Backups use the map and handout pictures and portraits in `data/pictures` and are on the same laptop. Restoring takes down any handout. To protect against a lost or broken laptop, stop the app and copy the whole `data` folder somewhere else.

To go back, press **Restore** next to a backup in **Setup** (unlock the table view first). Table fit, the direction of the table's text, signed-in devices and approved phones do not change. A phone whose character is not in the backup picks again.

You can also restore from the terminal, for example if the app does not start. Stop the app first, then run one of these:

```sh
npm start -- --restore latest
npm start -- --restore 2026-05-03T19-40-12-345Z.made-by-you.db
```

`latest` means the newest backup, not counting those made before a restore. The second form takes a file name from `data/backups`. The command restores and stops, so run `npm start` afterwards. It keeps a copy of the current data first.

### Campaign file

One file takes your campaign to another computer. It is under **Campaign file** in **Setup**.

| In the file | Not in the file |
|---|---|
| Maps, hidden areas, tokens and hit points | Sounds that no scene uses |
| Characters and portraits | Backups |
| Notes, handouts, scenes and the fight | Table fit and the direction of the table's text |
| Sounds that your scenes use (YouTube sounds as links) | Signed-in devices, approved phones and the allowed table screen |
| Which sound packs are on | |

**The file is private and not encrypted.** It holds your private names and notes, and photos of maps may say where they were taken. Give it only to someone who may read all that. Without a DM password, anyone signed in as DM can export it. Without [HTTPS](#optional-https), someone with the skill, on your Wi-Fi, could read the file while it is sent.

**With a DM password,** the page asks for it again before an export or an import. That then counts for 5 minutes on this device. For an import, press **Choose a file** next.

This protects one thing: taking or replacing the whole campaign in one step with a file. Someone with a borrowed or stolen sign-in can still read and change what you can, restore a backup, and use the 5 minutes after you enter the password. If you think that happened, change the password. That ends every other sign-in.

**Export:** press **Export campaign**. Your browser saves a file named like `campaign-2026-12-28.dmtoolkit`. A map whose picture is missing is left out, and the page says so.

**Import,** on the other computer (start the app there first):

1. Unlock the table view. In **Setup**, press **Import campaign** and choose the file. On a phone, keep it unlocked until the upload ends.
2. Read the question and press **Replace**. This replaces your whole campaign, stops sound, and may change the map at the table. **Keep current** changes nothing.
3. Wait for `Campaign imported.` Changes are off meanwhile. **Cancel** stops it, also on another DM device. Unless it was too late, nothing is changed then.

- **To go back,** press **Restore** next to the backup marked `Before import`.
- **Your sounds stay.** Sounds in the file are added to them. If the library is full, the page says how many were left out.
- **Players with phones** pick their character again and you approve them, unless the phone was approved for this same campaign on this computer.
- **A file made by a newer version of the app** is refused. [Update the app](#update-from-an-earlier-phase) on this computer, then try again.

### Free up space

The app never deletes backups. A deleted map's or handout's picture, an old portrait, and the pictures of a campaign that an import replaced stay on disk while a backup still uses them. A deleted sound's file stays in `data/sounds` while a backup still names it. To free space, stop the app, delete the backups you no longer need from `data/backups`, and delete any `data/unreadable-…` folders. These hold copies of old or damaged data kept during a restore, and while one exists no old pictures or sounds are removed. Then start the app, which removes the unused files. What you delete cannot be brought back.

### Reset

Stop the app (Ctrl+C), then delete the `data` folder. This removes everything, including your maps, uploaded sounds and backups. To only sign out every remembered DM device, delete `devices.json`. To only forget every player phone and the allowed table, delete `phones.json`: everyone joins again, and the table's mouse needs **Allow**. To sign out one device, use **Sign out this device** on it.

If the app cannot read `state.json`, `devices.json` or `phones.json`, it renames it to end in `.bad`, says so in the terminal, and starts without it. If it cannot read `password.json`, it does not start. Run `npm start -- --reset-password`, then `npm start`.

## Limits

- Map pictures, handout pictures and portraits: PNG, JPEG or WebP, up to 30 MB.
- Up to 12000 pixels on the longest side, and 100 million pixels in total.
- A grid can be up to 200 x 200 squares.
- Up to 100 maps, and 200 tokens on one map.
- Handout pictures have the same file types and size limits. Up to 200 handouts.
- A note can have up to 5,000 characters.
- Up to 100 players, and 100 scenes.
- A character PDF: up to 20 MB.
- A campaign file: up to 2 GB. To import it, the laptop needs about twice its size in free disk space, plus 500 MB.

## Troubleshooting

**The map is black at the table**

Nothing on it is revealed yet. New maps start hidden, and changing a map's grid hides it again. Choose **Areas**, drag over some squares and press **Reveal**. Check that the map you have open is the one at the table.

**"Changes cannot be saved."**

Free some disk space on the laptop, then try the change again. The warning goes once a change is saved. Adding a map or setting a grid also needs at least 500 MB free.

**"The upload stopped. Try again."** (importing a large campaign file)

An upload must finish within 10 minutes. Open the DM page on the laptop itself and import the file there.

**"The saved campaign is in use."**

Another copy of the app is using the same data. Close the other window, then start again.

**"The saved campaign could not be read."**

Nothing was deleted. Run `npm start -- --restore latest`, then `npm start`.

**The phone cannot connect**

- Check that the app is still running, and that the phone is on the same Wi-Fi as the laptop, not on mobile data or a guest network.
- Type the address exactly, starting with `http://` (or `https://` if you set up HTTPS).
- If the app printed `If phones cannot connect, try:`, try those addresses.
- Turn off any VPN on the laptop and phone.
- Some routers stop devices from seeing each other. Look for "client isolation" or "AP isolation" in the router's settings and turn it off.

**A player's phone cannot join**

- Go through the list above first. The phone must not use mobile data or a guest network.
- `This code is old or not right.` The app was restarted, or you made a new code. Scan the one that is shown now.
- `This browser blocks cookies` The page needs a cookie to remember the phone. Allow cookies for it, and do not use a private tab.
- If the browser always asks for a secure connection, choose to continue. Player phones use plain HTTP.

**The table's mouse does not move tokens**

If the screen shows `the mouse is off until the DM allows it`, [press Allow](#the-tables-mouse) on the DM page. Otherwise check **Players can move their tokens** in **Tokens**.

**A firewall blocks the connection** (the laptop can open the page, other devices cannot)

- Windows: allow Node.js on private networks in Windows Security > Firewall, and check that your Wi-Fi is set to **Private**.
- macOS: in System Settings > Network > Firewall, allow incoming connections for `node`.
- Linux: allow TCP ports 3000 and 3001 (and 3443 and 3444 with HTTPS). With `ufw`, run `sudo ufw allow 3000/tcp` and `sudo ufw allow 3001/tcp`.

**"Two table displays are open. Close one."**

Close the extra `/table` page. Check the laptop, phones and other computers for a tab that shows it.

**The Pi shows only its desktop**

The Pi is waiting for the app. Check that the app is running and that the address you gave the script is still right. The Pi writes what it is doing to `~/.config/dm-toolkit-kiosk/kiosk.log`.

**No sound**

- Read the warning at the top of the **Sound** tab, if there is one.
- If the table shows **Start session**, press it.
- Check the volume of that group under **Playing**. `Off` means silent.
- Press **Plays on** and check which device is chosen.
- Turn up the projector's or speakers' volume.
- Check that the table computer sends sound to the projector or speakers.
- For YouTube on your laptop, check the laptop's volume and its connection to the speakers.

**YouTube does not play**

- `Open this app on your laptop to play YouTube, or tick Show on the table.` Open the DM page on your laptop, and make the window wide.
- `YouTube needs a tap on your laptop.` Press **Turn on sound** on the laptop, then tap the video again.
- Check the internet on the device that plays it.
- `The video player could not load.` Allow port 3001 (3444 with HTTPS) in the laptop's firewall.
- `YouTube is blocked at the table.` Press **Start session** on the table computer.
- If the video is black or stutters at the table, untick **Show on the table** to play it on your laptop.

**The iPhone shows a security warning**

An iPhone may warn about plain HTTP. Set up [HTTPS](#optional-https). If you already have, check that full trust is switched on and that the certificate was made for the laptop's current address.

**"Port 3000 is already in use"** (or 3001, 3443 or 3444)

The app needs ports 3000 and 3001, and also 3443 and 3444 with HTTPS. It may already be running in another window. Close it, or use `--port 3010`. A new port means a new table address, so run the Pi script again.

## Licence

The app is under the [MIT licence](LICENSE): you may use, change and share it, as long as you keep the licence text with it. The rules texts are not part of that and have [their own licence](#rules-texts). The [built-in sounds](assets/sounds/CREDITS.md) are CC0 or dedicated to the public domain.

The downloads and the Docker image also contain Node.js and other libraries, each under its own licence. In a download, see `node/LICENSE` and the folders in `node_modules`.

## Rules texts

The rules in the app come from the two free rules documents of Wizards of the Coast. Each asks for this credit:

This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.

The app shows the text in its own layout.

## Development

```sh
npm run typecheck                  # check types
npm test                           # unit and server tests
npx playwright install chromium    # once, before the browser tests
npm run test:e2e                   # browser tests
npm run test:kiosk   # Pi setup script tests (needs bash)
```

Packages, installers and Docker (on Linux):

```sh
# The packages. Needs curl, tar, gzip, unzip, and nsis for the Windows installer.
node scripts/package.ts --out /tmp/dmtk
# A higher version, for the update tests.
node scripts/package.ts --out /tmp/dmtk-next --version 99.0.0
# Try install.sh and this computer's package.
sh test/install/unix.test.sh /tmp/dmtk /tmp/dmtk-next
# Try the image and compose.yaml. Needs Docker, curl and several free ports (see the script).
sh test/docker/docker.test.sh
```

The Windows installer test needs PowerShell 7 on a Windows computer you can throw away, with the two folders copied to it: `./test/install/windows.ps1 <folder> <folder of 99.0.0>`.

### Make a release

This is for the owner of the repository.

1. Raise the version, then commit and push. For example: `npm version 0.2.0 --no-git-tag-version`. The first release can use the version that is there.
2. Tag that commit and push the tag: `git tag v0.2.0`, then `git push origin v0.2.0`. The tag must be `v` and the version in `package.json`.
3. Wait for the **Release** workflow under **Actions**. It tests, builds, pushes the Docker image under the version number, and makes a **draft** release.
4. Open the draft under **Releases** and publish it as the latest release. This also moves the image tag `latest`.
5. The first time only: on GitHub, open the `dm-toolkit` package's settings and change its visibility to **Public**.

Design notes are in [docs/design](docs/design/phase-7.md).
