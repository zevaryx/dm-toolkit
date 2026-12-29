# Phase 3 interface design

Extends [phase-1-interface.md](phase-1-interface.md) and [phase-2-interface.md](phase-2-interface.md); anything not changed here stays. The DM page gains one tab, **Sound**. The table page plays sound and, only when a YouTube item plays there, shows one small video in a corner.

**The main idea.** The Sound tab is a control desk first and a library second. Effects, what is playing, volumes and **Stop all** come first. Finding, adding and editing sounds come below. The server remembers what is playing, so the phone is only a remote control.

## Assumptions
- One library for the whole app, kept between sessions. Starter sounds are already in it.
- Each sound is in one group: **Music**, **Ambience** or **Effects**. Tags are optional words for finding it.
- One piece of music, up to 6 ambience loops and up to 12 effects at once. A 13th effect ends the oldest.
- One YouTube video at a time, as music or ambience, because every playing video must be visible.
- Videos play on the DM's laptop, unless a video is ticked to show on the table.
- Volumes, the playing state and where sound plays are shared by all DM devices. The chosen library group, tag and search are not.
- Fades are fixed: music crossfades over 3 s, **Stop** and **Stop all** take 1 s, volume steps glide over 0.2 s.
- Nothing plays after the app restarts, until the DM presses something.

## Users and tasks
- **DM, before play:** add many sounds quickly, name and tag them, listen without the players hearing, save YouTube links.
- **DM, mid-fight, one hand, dark room:** fire an effect, change the music, layer ambience, turn something down, stop everything.
- **Players:** hear it. They should not learn anything from a sound's name.

## Placement
- **Phone tabs:** **Map**, **Tokens**, **Sound**, **Maps**, **Setup**. Phase 4 adds Initiative after Tokens. Six tabs are still 53 px wide on a 320 px screen, with the present 12 px labels.
- **Laptop tabs:** **Tokens**, **Sound**, **Maps**, **Setup**. When a fifth comes, use 14 px text and let each tab be as wide as its word needs.
- The tab opens where the DM left it, scrolled to the top.

## Sound tab
One column at every size, in this order. The first row stays in place while the rest scrolls. The effects and the music row fit on a common phone (390 x 664 visible) without scrolling.

1. **Top row:** heading **Sound**, then **Stop all** at the right, 48 px high, with at least 16 px between it and any other button.
2. **Quick effects:** up to 9 buttons, three across on a phone and in the laptop panel, more in landscape. At least 56 px high, up to two lines of text.
3. **Playing:** three blocks, **Music**, **Ambience**, **Effects**, each with its volume.
4. **Plays on:** one row, for example `Plays on: Table computer`. Pressing it opens its own screen.
5. **Library:** heading with a plain **Add sound** button, then the list.

### Quick effects
- One tap plays the effect at once. Each tap plays it again, on top of the last. A held Enter counts once.
- A button with its effect playing has a thick outline and a small speaker icon.
- Buttons never move by themselves. A new one takes the first free place.
- If a tap does not reach the output within 2 s it is dropped, never played late: `Not sent. Try again.`
- Empty: `No quick effects. Open an effect in the library and turn on Quick effect.`

### Playing
- **Music:** the name and **Stop**. Nothing: `No music.`
- **Ambience:** one row per loop, each with its name and **Stop**. Nothing: `No ambience.`
- **Effects:** **Stop effects**, only while one is playing.
- **Volume**, on the right of each block's heading: **-**, `60%`, **+**, in steps of 10. Holding repeats, at most 4 steps a second. `0%` reads `Off`. First use: Music 50%, Ambience 40%, Effects 60%.
- Volume uses buttons, not a slider. A slider can jump to full with one stray touch while scrolling, and is hard to hit in the dark.
- Nothing starts at full force. Music and ambience always fade in, also after a reconnect or a change of device.

### Stop all
- One tap, no question, because it may be urgent. It fades out music, ambience, effects and YouTube.
- An accident is easy to put right. The Playing area then says `All sound stopped.` with **Bring back**, which returns the music and ambience from about where they were. Effects do not come back.
- **Bring back** stays until other music or ambience is played. An effect does not remove it. It is never in the place of **Stop all**, so a double tap cannot undo the stop.

## Library
- **Music / Ambience / Effects**, one control with three choices. Then **Tag** (a menu, `All tags` first), only if this group has tags. Then **Find by name or tag**, only if the group has more than 12 sounds.
- A row, in order of name: play icon, name, then length and tags in small text, `YouTube` where true, and **Edit** at the right. All of the row except **Edit** is the play button.
- **Music:** a tap plays it and crossfades from the current music. **Ambience:** a tap adds it. For both, the row then shows `Playing` and a stop icon, and another tap stops it. A second tap within 0.6 s is ignored.
- **Effects:** every tap plays it once more.
- Seventh ambience loop: `6 ambience sounds are playing. Stop one first.`
- Loading: `Loading sounds…` Empty group: `No music yet. Press Add sound.` (or `No ambience yet.`, `No effects yet.`) Nothing found: `No sounds match.` **Clear search**.
- File missing on the computer: `File missing. Delete this and upload it again.` Play is off.

### Edit a sound
- **Name** (up to 40 characters), **Group**, **Tags** (`Separate with commas, for example: tavern, calm.`). These change on **Save**. YouTube items offer only Music and Ambience.
- **Show on the table** (YouTube only), applied at once.
- **Volume of this sound:** **-**, `100%`, **+**, from 10% to 100%, applied at once. Hint: `Turn this down if it is louder than your other sounds.`
- **Loop** (music only, on): when off, the music plays once and then stops. Ambience always loops, effects never do.
- **Quick effect** (effects only). When full: `There are 9 quick effects. Turn one off first.`
- **Listen on this device** / **Stop listening**: plays only here, whatever the output is. For YouTube: **Open on YouTube**, in a new tab.
- **Delete:** `Delete "Tavern evening"? This cannot be undone.` plus `It is playing now and will stop.` when true. **Keep** (default) / **Delete**.
- Changing the group of a playing sound stops it.

## Add sound
**Your own files**
1. **Upload files** (`MP3, M4A, OGG or WAV, up to 50 MB each. You can choose several.`)
2. A card shows the file, or `12 files`. **Name** for one file, filled from the file name. For several: `Names come from the file names. You can change them later.` Then **Group**, set to the group open in the library, and **Tags**, used for all the files. **Cancel**, **Upload**.
3. `Uploading 3 of 12… 40%` with **Cancel**, then `Checking the sound…`. On a phone: `Keep this phone unlocked until the upload ends.` The DM may use other tabs meanwhile.
4. `12 sounds added.` or `11 sounds added. 1 was not:` with each file name and its reason. Cancel keeps those already done: `Upload cancelled. 3 sounds were added.`

- Wrong type: `This file is not an MP3, M4A, OGG or WAV sound.`
- Too large: `This file is 72 MB. The limit is 50 MB. Save it as MP3 and try again.`
- Damaged or protected: `This sound could not be opened. Try saving it again as MP3.`
- Long effect: `This sound is 4 minutes long. An effect can be 1 minute at most. Choose Music or Ambience.`
- Too many: `There are 500 sounds. Delete some first.`
- Connection lost: `The upload stopped. 3 sounds were added. Try again with the rest.`
- No disk space: the phase 2 storage warning.

**YouTube link**
- **YouTube link**, **Name**, **Group** (Music or Ambience), **Tags**, **Show on the table**, **Add**.
- Hint: `Needs internet. YouTube may show ads. Videos play on your laptop.`
- Adding checks the video first: `Checking the video…`
- `That is not a YouTube video link.` / `YouTube does not allow this video in other apps. Choose another video.` / `This video is private or was removed.`
- Check not possible: it is saved, with `Added, but not checked: the app could not reach YouTube.`

**Starter sounds:** only if some were deleted: **Put back starter sounds**. `5 starter sounds put back.`

**Note, 2026-12-29: sound packs.** The starter sounds are now the pack **Basics**, one of 16 packs. This section is now headed **Pack sounds**, with a button such as **Put back 7 missing sounds** for all packs that are on. The Library also has a **Sound packs** button, which opens a screen with a switch for each pack, and a **Pack** filter.

## Plays on
**Sounds**, applied at once: **Table computer** (default) / **This device**
- A device can be chosen only by a tap on that same device, because its browser needs that tap before it may play.
- If another device is chosen, neither is marked and the text says `Now: another DM device.` Choosing here takes over. The other device shows `Sound now plays on another device.`
- On a phone: `Sound on this phone stops when it locks. The table computer keeps playing.`
- The row on the Sound tab names only this choice: `Plays on: Table computer`.

**YouTube:** `Videos play on your laptop. Tick Show on the table for a video to play it there instead.`
- Then which laptop that is now: `Now: this device.` / `Now: another DM device.` / `Now: no laptop is open.`
- **Play YouTube on this device**, on a page at least 900 px wide that is not the laptop. The video must stay in sight, and on a phone it would hide the map.
- On an iPad: `Use the iPad's own buttons for YouTube volume.` There YouTube starts and stops without a fade.

What is playing moves over and fades in. A YouTube video starts again near the same place.

### Show on the table
Videos play on the DM's laptop, so players see neither the video nor its title. YouTube does not allow its player to be covered or hidden, so this is the way to use a video as background music.
- A checkbox for each video, off at first: **Show on the table**. Hint: `Players can then see the video and its title.`
- It is in **Add sound**, in **Edit** (applied at once) and in the row of the playing video, where it moves the video at once.
- The library row of a ticked video says `YouTube · shown on the table`.
- The laptop is the wide page where play was pressed. From a phone, it is the laptop that played last, or else the one opened last, first of all one whose browser allows sound.
- Unticked with no laptop open, the video leaves the table and waits.

## YouTube while playing
- The new video starts quietly and rises. The old music fades only once the video is really playing, so a failed video never leaves silence.
- Starting a second video stops the first: `"Storm at sea" stopped. Only one YouTube video can play at a time.`
- A looping video starts again with a short gap, and may show another ad.
- **On the laptop:** a 320 x 200 px player, fixed at the bottom right under the panel, on every tab and during the grid steps and table fit. The panel gets shorter, so nothing is covered. It appears only while a video is loaded. Floating messages and dialogs keep clear of it. If the window is made narrow or zoomed in, it becomes a strip under the header and the page scrolls.
- **At the table**, for a ticked video: the row for the video adds `Video: bottom right` and **Move video**, which moves it to the next corner without stopping it. Corners are named as on the DM's map. The place is remembered.
- On the DM's map, inside the `Table` frame, a thin black and white outline marked `Video` shows which squares it covers.

**States, shown in the video's row on every DM device**
- `Starting YouTube…` After 15 s: `The video did not start.` **Try again**
- Paused by someone at the player: `Paused at the player.` **Continue**
- Stuck for 10 s: `The video has stopped to load.` **Try again**
- Browser blocked it: `Press play on the video, on the screen where it plays.`
- No internet: `Cannot reach YouTube. Check the internet on the device that plays it. Your other sounds still work.`
- Not allowed, private or removed: the words from **Add sound**.
- Ads: `YouTube may show an ad. Skip it on the video itself.` shown for the first video of a session.
- A failure at the table adds `Or untick Show on the table to play it on your laptop.`
- A laptop video that failed, waits or is blocked offers **Play YouTube on this device** on another wide page.
- The app cannot tell when a video is black but still running.

## When sound cannot be heard
One warning at the top of the Sound tab, naming the cause. Play buttons of sounds are off while their device is missing or blocked. Those of videos can always be pressed, and the answer says what is missing. **Stop**, **Stop all** and volume still work.
- `The table computer is not connected. Nothing can be heard.` **Plays on**
- `Sound is blocked at the table. Press Start session there.`
- `Two table displays are open. Close one.` Only the first one plays.
- `The DM device that plays sound is not connected.` **Play on the table computer**. The app never switches by itself, since a sudden start at the table could surprise everyone.
- On the chosen device after a reload, on every tab: `Sound is off on this device until you tap.` **Turn on sound**
- On other devices: `The DM device that plays sound needs a tap. Open the app there and press Turn on sound.`
- A ticked video that plays while only the table is missing or blocked: `The table computer is not connected. YouTube cannot be heard.` / `YouTube is blocked at the table. Press Start session there.`
- That no laptop is open gives no warning, only an answer to pressing play: `Open this app on your laptop to play YouTube, or tick Show on the table.`
- The laptop's browser blocks sound: `YouTube needs a tap on your laptop. Open the app there and press Turn on sound.` The laptop then shows `YouTube is off on this device until you tap.` on every tab. Any click, tap or key press on a wide DM page allows sound there without a word, so this happens only on a page nobody has touched since it loaded.
- Format not supported there: `This device cannot play "Rain". Save it as MP3 and upload it again.`

**Lost and regained**
- Phone locks or leaves: the table computer and other devices play on. When the phone wakes, it shows what is playing now.
- This DM device is offline: the phase 1 notice, all sound controls off, nothing queued.
- The output device loses the app: it plays on through short Wi-Fi drops. After 60 s it fades out, because nobody could stop it. Playing rows say `Waiting for the table computer`, `Waiting for the DM device` or, for a video, `Waiting for your laptop`. On return, music and ambience fade in unless they were stopped meanwhile.

## Table display
- Normally nothing new is shown: no names, icons or volume. Sound errors go only to the DM.
- **Video:** 356 x 200 px, in a corner of the light, bottom right at first, 16 px from the edges. It lies flat to the screen, outside the table fit. A black band and a solid light grey frame set it apart from the map and tokens.
- It is never covered. The `Reconnecting…` frame and the messages keep clear of it. It is gone completely when no video is loaded.
- A press on it goes to YouTube. A token held with the mouse is not put down there, and returns after 20 s as in phase 2. Tokens under it cannot be picked up, so the DM moves the video.
- **Start session** and its words stay as they are.

## Changes to Setup
- **Load test** adds `The test stops all sound first.` During it the sound controls are off: `Not available during the load test.`
- **Table fit** stops a video that plays at the table, and the button's hint says so when true. Other sounds play on.
- **Restoring a backup** stops all sound. The question adds `Sound stops.` Sound files are not copied into backups, and a restore never deletes them.

## Accessibility (WCAG 2.2 AA)
- **Targets:** at least 44 px, quick effects and **Stop all** larger, 6 px or more between effects.
- **Keyboard:** Tab goes **Stop all**, quick effects, playing rows and volumes, **Plays on**, library, then the video. Enter and Space press. Focus can enter and leave the video with Tab. No single-key shortcuts.
- **Focus:** after **Stop** on a playing row it goes to that block's heading, after **Stop all** it stays there, and after Delete it goes to the Library heading. New screens focus their heading and have a **Sound** back button.
- **Names:** `Play Rain, ambience, 2 minutes`, `Stop Rain`, `Fireball, effect`, `Music volume up`, `Edit Rain`. The player's frame is titled `YouTube video`. Long names cut on a quick effect keep their full accessible name.
- **Announced politely:** `Battle is playing.`, `Rain stopped.`, `All sound stopped.`, `Music 60%` (once, after holding ends), output changes and failures. Effects are not announced, since that would talk over the game. Upload progress only at the start and end.
- Playing, blocked and chosen are shown by words or icons as well as colour. Errors are tied to their field. Text enlarged to 200% wraps, and the first row may grow.
- Reduced motion: no moving bars or pulsing. The speaker icon is still.
- **Table page:** nothing there is needed by keyboard except **Start session**. The DM has every control.

## Data needed
**To the DM page**
- Each sound: id, private name, group, tags, length, own volume, loop, quick effect place, file or YouTube, whether the file is missing.
- Playing now: music, ambience list, effects still sounding, state of each (starting, playing, paused, waiting, failed and why), and whether **Bring back** is possible.
- Group volumes, video corner, video size and place for the outline on the map.
- For sounds: which output (table, this device, another device), and whether it is connected, blocked or ready. The same state of the table, and which device is the laptop.
- For each video: whether it shows on the table.

**To the device that plays**
- For each item: a play id, an opaque address, group, volume, loop and start position. For YouTube, the video id and corner.
- **The table never gets** names, tags, file names, the library, or items not playing. Addresses, download headers and errors must not carry names. Remove titles stored inside uploaded files if practical. Of a video on the laptop it gets nothing, not even that one plays. The title of a video shown on the table is the one exception, because YouTube shows it.
- A signed-in DM device gets the same for playing. Its address for **Listen on this device** needs a sign-in.

**Behaviour**
- An effect should sound within 250 ms of the tap on home Wi-Fi. Load quick effects on the output device ahead of time, without names.
- Drop an effect that arrives over 2 s late. Handle play requests in order, so that two devices starting music end with one piece.
- Keep loops free of an audible gap for uploaded sounds, where the file allows it.
- Recognise a DM device after a reload, so it stays the chosen output.
- YouTube's own script must not run where it could use a DM's sign-in (phase 1 rule).
- Move and resize the player only by its position on the page. Taking it out and putting it back restarts the video.

## Cut
1. **Play next when finished, and playlists.** Music loops, and the next piece is one tap away.
2. **Fade length setting**, mute buttons and a master volume. Three volumes and **Stop all** cover them.
3. **YouTube on a phone.** The video would have to cover a third of the map.
4. **Several YouTube videos at once**, start and end times, and YouTube playlists.
5. **Choosing another DM device from afar.** It would need a tap there anyway.
6. **Pictures on effects, dragging to reorder, and keyboard shortcuts.**
7. **Pause.** **Stop all** then **Bring back** does the same job.
8. Mixes per map (phase 6), trimming and recording.
