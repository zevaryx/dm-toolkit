# Phase 6 interface design

Extends the [phase 1](phase-1-interface.md), [phase 2](phase-2-interface.md), [phase 3](phase-3-interface.md), [phase 4](phase-4-interface.md) and [phase 5](phase-5-interface.md) designs; anything not changed here stays. The DM page gains a **Rules** button in the header, a third list in the Maps tab, **Scenes**, details for characters, and a campaign file in Setup. The table and the phones change in one way only: a player's token can have a portrait.

**The main idea.** Rules are one tap away on every tab and open over what the DM is doing. A scene is a small list entry that points to a map and a sound mix. **Start** puts both in place with one tap.

## Assumptions
- The rules of both editions are part of the app. They need no internet, but the page must be connected to the app.
- Rules are for the DM only. Nothing about them reaches the table or phones, also not that one is open.
- A scene does not copy its map. Tokens, notes, revealed areas and the table view belong to the map, as now. Two scenes on one map share them.
- Players keep one place on each map. That is the starting place a DM can prepare.
- One campaign at a time.
- To prepare a map's table view, the DM shows it at the table before the players come, because the Table tool works only on that map.

## Users and tasks
- **DM, before play:** find monsters and add them, import characters, make scenes, take the campaign to another computer.
- **DM, mid-fight, one hand:** read a stat block, a condition or a spell, then go straight back.
- **DM, between scenes:** one tap.

## Placement
- **Tabs stay as they are.** A seventh would leave 45 px for each at 320 px, too narrow for `Initiative`.
- **Rules:** a 44 px book icon at the right end of the header, always in the same place. **1 asking** stands to its left. Under 400 px, while a phone is asking, `Connected` and `Table locked` show only their icons and keep their names for screen readers. Any other connection state keeps its words. On a phone held sideways the Map tab has the tools left of the book, and **1 asking** beside `Connected`; under 820 px the two words there are icons at all times. The button is hidden during the grid steps and table fit.
- Rules, a stat block and a character open as the small screen of phase 4: a sheet on a phone, in place of the panel on a laptop.
- **Scenes:** the first of three choices at the top of the Maps tab: **Scenes** / **Maps** / **Handouts**.
- **Characters:** in **Add token** and in a player's details.
- **Campaign file:** in Setup, below Backups.

## Flows
1. **Look something up:** book, type `fireb`, tap **Fireball**, **Close**.
2. **Stat block in a fight:** tap the row, **Stat block**. Or on the map: tap the token, **Stat block**.
3. **Condition in a fight:** tap the row, **Prone**.
4. **Add monsters:** book, type, tap the monster, **Add to map**, set **How many**, **Add**. Drag them into place.
5. **Import a character:** Tokens, **Add token**, **Choose a PDF**, check, **Add**.
6. **Level up:** the player's details, **Character**, **Update from a PDF**, check, **Update**.
7. **Prepare a scene:** make the map ready as today, then Maps, Scenes, **Add scene**, choose map and sound, **Save**.
8. **Play a scene:** Maps, Scenes, **Start**. Wrong one: **Undo**.
9. **Another computer:** Setup, **Export campaign**, **Download**. There: **Import campaign**, choose the file, **Replace**.

## Rules
### Finding
From the top: heading **Rules** and **Close**, then:
1. **Find by name**, with **Clear**. It has the focus when Rules opens from the book.
2. **Show**, a menu: `Everything` (first), `Monsters`, `Spells`, `Conditions`, `Items`.
3. The list. A row has the name and one line: `Monster · Challenge 1/4`, `Spell · Level 3`, `Condition`, `Item · Weapon`, `Item · Rare`.
4. At the end: `2024 rules. Change this in Setup.` and **About these rules**.

- The list changes while typing, so Enter in the field only closes a phone's keyboard. Names that begin with the typed text come first, then names with a word that does, then the rest. Capitals, accents and apostrophes do not matter.
- At most 50 rows, then **Show 50 more**.
- Nothing typed, `Everything`: **Last opened**, up to 8 entries on this device. The first time: `Type a name, or choose what to show.` With another choice: the whole list by name.
- Nothing found: `Nothing called "beholder" in the 2024 rules. The app has only the free rules, not everything from the books.` With a choice other than Everything, also **Search everything**.
- Loading: `Loading rules…` Failed: `The rules did not load.` **Try again**
- Offline: the phase 1 notice. An open entry stays readable. The list still works, and an entry that is not loaded says `Not connected. Trying again.`

### Reading an entry
The heading is the entry's name. Above the text, a back button named after the place it came from: **Rules**, **Hit points** or the entry before. **Close** always goes back to the tab. The search text and the place in the list are kept until Close.
- **Monster:** size and type, then armor class, hit points with their dice, speed and initiative together at the top. Then the six abilities, three across, and the rest in the order of the rules. Actions have clear headings.
- **Spell:** level and school, casting time, range, components, duration, then the text.
- **Condition:** the text. **Item:** kind, cost or rarity, then the text.
- Names of conditions and spells in the text are links where the rules mark them.
- Text is 16 px. A wide table scrolls sideways in its own box, never the whole screen.
- For a monster, **Add to map** stays at the bottom, with `Goes on "Cave".`

### From a token
- **Hit points screen:** a **Stat block** button (monster) or **Character** button (player) on the right of the line `7 of 12`, so the screen does not grow. When the token has conditions, a row of buttons below that line, one for each: **Prone**, **Poisoned**. On a low phone the last row of buttons then needs scrolling; **Damage** and **Heal** stay in view. Going back returns here with the typed number.
- **Move tool, monster with a stat block:** the button **Note** becomes **Stat block**, with `Has a note` below the words when true. The other three stay, because **Edit** leads to the conditions. The note is then at the top of the stat block, one tap further. Tokens without a stat block keep **Note**.
- **Stat block of a token:** first `Goblin 1 has 5 of 7 hit points.` and **Hit points** (not when it was opened from there: the back button does that, and keeps the typed number), then its conditions as buttons, then a **Note** row, then the entry. There is no **Add to map** here.
- **Token details:** a row **Stat block** (`Goblin Warrior` or `None`) above Note. Under the Conditions boxes, a **Read** row with a button for each ticked condition. Tapping a box still only ticks it.
- **A monster without a stat block**, such as one added by hand: the row opens Rules with `Monsters` chosen and the heading `Stat block for Goblin 1`. The entry has **Use this** instead of **Add to map**. It counts for the same monsters on this map: `Goblin 1, 2 and 3 have this stat block now. Hit points did not change.`
- To choose another: **Change stat block**, at the end of a token's stat block.

### Adding a monster
**Add to map** opens **Add token** in the Tokens tab, already filled in. **Add token**, **Monster** has the same way in from the other side: **Choose from the rules**.

From the top, when it comes from the rules:
1. `From the 2024 rules: Goblin Warrior.` **Player** / **Monster** is not shown.
2. **How many**, 1.
3. **Hit points**, the average. Hint: `The average. The dice are 3d6.`
4. `Initiative +2. You can change it in New fight.`
5. **Private name**, **Label players see** (empty, as now), **Size**, then **Picture**, chosen by the kind of monster.

- **Add** is always in view, so the ordinary case is two taps from the entry.
- With a choice of sizes in the rules, the largest is filled in.
- Result as now: `Added, hidden from players.` They land and get numbers as in phase 2.
- The open map has no grid: **Add to map** is off, with `Set the grid of this map first.` Full map: the phase 2 words.
- **Cancel** goes back to the entry.

### Edition
It stays in **Setup**, under Campaign, applied at once with no question, because it changes nothing on a map. New hint: `Rules shows this edition. Monsters you already added keep theirs. Distances are the same in both.`
- A monster keeps its hit points, modifier and stat block. If its edition is not the campaign's, its stat block says `2014 rules. This monster was added with them.` Links in it stay in that edition.
- Conditions on tokens open in the campaign's edition.

### About these rules
A short screen with the credit that each document asks for, copied word for word from it. Then: `The app shows the text in its own layout.` The links open a new tab. The same text is in the README.

> This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

> This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.

Both documents ask for no other credit to Wizards.

## Characters
### Adding
**Add token**, **Player** begins with a card, **From D&D Beyond**:
- `On D&D Beyond, open the character and choose Manage, then Export to PDF. Then choose that file here.`
- **Choose a PDF**. Hint: `Up to 20 MB. The PDF is not kept.`
- Below it, `Or type it yourself`, and the form as today. **More details** opens the other fields.

After a PDF: `Reading the PDF…`, then the same form, filled in, under the line `Check this, then press Add.`
1. **Name**, up to 12 characters. If it was longer: `Shortened from "Thorin Oakenshield". Players see this name.`
2. **Picture:** only the one that is chosen, by class at first, such as `Picture: Bard`, so that the numbers to check come soon. **Change picture** opens the starter set and **Choose a portrait**. Without a PDF these show at once.
3. **Maximum hit points**, **Armor class**, **Speed**, **Initiative**, **Passive Perception**.
4. **Class and level**, one text field, up to 60 characters, for example `Fighter 3, Wizard 2`.
5. **Strength** to **Charisma**, six number fields, two across. The modifier shows beside each.
6. **Size**, as now. **Cancel**, **Add**.

- What is typed while the PDF is read stays, and the focus stays in that field.
- Only **Name** is required. A field that was not found is empty and says `Not found in the PDF. Type it or leave it empty.`
- Current hit points start at the maximum.
- A wrong number: `Enter a whole number from 1 to 30.`, with that field's own limits.

### Portrait
- **Choose a portrait** (`PNG, JPEG or WebP, up to 30 MB. Players see this picture.`), then `Uploading… 40%` and the errors of phase 2.
- **Place the portrait:** the picture under a round window. Drag it, or use the pad of phase 2. **Zoom in**, **Zoom out**, or pinch. It starts at the largest square that fits, near the top, where a face usually is. **Cancel** / **Use this**.
- A player's details gain **Change picture** beside the big picture. It offers the starter set and a portrait. The old picture stays until **Use this**. **Cancel** or **Close** while placing goes back to that choice, with what was picked in it.
- Picture missing on the computer: a starter picture shows everywhere, and the details say `Portrait missing. Choose it again.`

### Character screen
A player's details gain a row **Character**: `Fighter 5 · Armor class 18`, or `No details`. It opens a small screen, also from **Hit points**:
1. Class and level.
2. Large: **Armor class**, **Passive Perception**, **Speed**, **Initiative**.
3. The six abilities with modifiers.
4. **Edit**, **Update from a PDF**. `Last updated 3 May.`

- Without details, as for a token that already exists: `No details yet.` **Choose a PDF** / **Type them**. The token keeps its name, picture, place and phone.
- **Edit** has the fields of numbers 3 to 5 above, with **Save**.
- Hint: `Only you see these details.` Players see the name and picture, as now.

### Updating
After the PDF is read, a list of only what differs, each with a tick box, all ticked:
- `Class and level: Fighter 5, now Fighter 6`
- `Hit points: 38 of 44, now 46 of 52`
- `Armor class: none, now 18`

**Cancel** / **Update**. Then `Kira updated.`
- **Current hit points keep the damage taken.** When the maximum rises by 8, the current number rises by 8. When it falls, the current number drops only if it is above the new maximum. At 0 it stays 0. Temporary hit points stay. The number in the PDF for current hit points is not used, since the app knows better.
- Name and picture never change by an update. A fight's order does not change.
- Another name in the PDF: `This PDF is for "Bryn Ashdown". You are updating Kira.`, with a warning icon and as the description of **Update**. It does not stop the update.
- No difference: `Nothing to update. The app already has these details.`

### Errors
The form stays open and usable after each of them.
- `This file is not a PDF.`
- `This file is 42 MB. The limit is 20 MB.`
- `This PDF could not be opened. Export it again on D&D Beyond.`
- `This does not look like a D&D Beyond character. Use Export to PDF there, or type the details here.`
- Connection lost: `The PDF was not read. Try again.`

### Optional: a link
This part can be left out whole; nothing else depends on it. A row under **Choose a PDF**, and under **Update from a PDF**: **Character link** and **Get**. Hint: `Works only for a character set to Public on D&D Beyond. Needs internet.` It leads to the same check. If a portrait comes along, it is filled in.
- `That is not a D&D Beyond character link.` / `This character is private or was removed. Use the PDF.` / `The app could not reach D&D Beyond. Use the PDF.`

## Scenes
A scene has a **name**, a **map**, perhaps a **sound mix**, perhaps a **handout**, and a place in the list. Its notes are the map's note, one tap away on the map.

### List
Heading **Scenes**, **Add scene**, `Players do not see scene names.` Rows, in the DM's order: small picture of the map, name, a line such as `Cave · 3 sounds · Handout`, and `Now` for the scene started last while its map is at the table. Actions: **Start**, then **More** with **Edit**, **Open map**, **Up**, **Down**, **Delete**.
- **Start** has at least 16 px between it and **More**.
- Empty: `No scenes yet. A scene is a map and its sound, ready to start with one tap.`
- Too many: `There are 100 scenes. Delete one first.`
- **Delete:** `Delete the scene "Ambush"? Its map, tokens and sounds stay.` **Keep** (default) / **Delete**.

### Add or edit
1. **Name**, up to 60 characters. Empty until a map is chosen, then the map's name.
2. **Map**, a menu. It starts at the open map. Below it, what Start will show:
   - `120 of 880 squares are revealed.` or `Nothing is revealed yet, so the table will be black.`
   - `On the map: Kira, Tom and 6 monsters. 2 monsters are shown to players.`
   - `Players who are not on this map come along at Start.`
   - **Open map**, to change any of it. What was typed here stays.
3. **Sound:** **Leave as it is** (default) / **Change it**. The second one shows:
   - **Use what is playing now**, which fills in the rest. Off when nothing plays.
   - **Music**, a menu, `No music` first.
   - **Ambience**, a menu with **Add** beside it, which adds a row, up to 6, each with **Remove**. Choosing alone adds nothing, since the arrow keys change a closed menu. **Add** keeps the focus. Saved before **Add** was pressed: `"Rain" is chosen and not added. Press Add, or choose nothing there.`
   - **Music volume** and **Ambience volume**, as in the Sound tab.
   - `No music and no ambience: Start makes it quiet.`, when true.
4. **Handout**, a menu, `No handout` first. Hint: `It covers the map until you take it down.`
5. **Cancel**, **Save**, always in view. Only a name and a map are needed. `Enter a name.` / `Choose a map.`

The menus work without a table computer, so sound can be prepared in silence. Only one YouTube video can be in a mix: `Only one YouTube video can play at a time.`

### Start
One tap, with no question in the ordinary case:
1. The scene's map goes to the table, with its own position, scale and revealed areas.
2. Players come along (below).
3. The map opens on this device. A phone goes to the Map tab. Other DM devices keep their map and show the phase 2 banner.
4. The sound changes with the usual fades. A sound that already plays goes on without a break. Effects are left alone.
5. A handout or the code for phones at the table is taken down. The scene's own handout is shown, if it has one.

Then a message at the top: `"Ambush" started. Kira and Tom came along.` **Undo**. If nothing is revealed: `Everything on this map is hidden. Use Areas to reveal part of it.` What was wrong with the last start also stays under `Started "Ambush" at 20:14.` in the list, on the device that started it.

**This is a second exception to the two-step rule.** The choice was made when the scene was prepared. An accident is made unlikely, and easy to put right:
- **Start** is only in this list, never on the Map tab or in a message.
- A second press within 0.6 s, also on another row, is ignored. A held Enter counts once.
- **Undo** is in the message for 10 s, and at the top of the Scenes list until the table's map or the scene changes: `Started "Ambush" at 20:14.` **Undo**.
- **Undo** brings back the map at the table and on this device, the sound and the handout from before. Players who came along leave the new map, unless they were moved since. Nothing else is undone, and players may have seen the map. Too late: `This can no longer be undone.` If the sound cannot come back, the rest does, and the message says why: `The start of "Ambush" was undone. The sound did not change. …`

**It asks first in one case:** a fight is running and the table's map would change. `A fight is running on "Cave". Start "Ambush" anyway? The fight stays as it is.` **Not yet** (default) / **Start**. The fight then behaves as phase 4 says for another map. A fight that is only prepared asks nothing.

**Players**
- A player who already has a place on the scene's map stays there. This is how a DM prepares where they stand.
- The players who stand on the table's map now come along if they are missing. If no player stands there, all players do. So someone who is away tonight, and was taken off the map, stays off.
- They land beside the players already there, else near the middle of the table view, on revealed squares if there are any.
- In a hidden area: `Kira is in a hidden area.` Too big or map full: the scene starts, and the phase 2 words are added.
- Their places on the old map stay. **Place players here** in Tokens still brings the others.

**Starting a scene again**, or on two devices at once, does the same. While it is still on, **Undo** on any device leads back to what was there before the first start, and players who came along later leave too.

It does not put monsters back. Monsters stay where they are, with their hit points. The party often returns to a place, and the dead should stay dead. A second tap could otherwise wipe out a fight. To play a scene fresh, restore a backup or delete the old monsters.

**Start is off, with its reason in words**
- Locked table view: `Start is off for scenes on other maps. Unlock the table view first.`, or `Start is off for scenes on other maps, and so is Undo. …`, with **Unlock table view** at the top of the list. The lock protects marker writing, so Start never opens it. A scene whose map is already at the table can start, since the view does not move.
- `Grid not set` / `Its map was deleted. Edit the scene to choose another.`
- `Finish table fit first.` / `Not available during the load test.`

**Partly done:** the map always changes; sound problems are only added to the message.
- `The sound did not change: the table computer is not connected.`
- `"Rain" is missing and was left out.`
- A video that cannot play: the words of phase 3.
- Not sent: `Not sent. Try again.` Nothing has changed then.

**Deleting parts.** Deleting a map adds `2 scenes use it and will need another map.` A deleted sound or handout leaves the scene, and its question says `It is used in the scene "Ambush".`

## Campaign file
A section in Setup, **Campaign file**: `One file with your maps, tokens, characters, notes, handouts and scenes, to take to another computer.`

While there is a DM password, an export and an import ask for it first. See part C of [phase-7-interface.md](phase-7-interface.md).

### Export
**Export campaign**, `About 240 MB, with the 6 sounds your scenes use.` Hint: `The file holds your private names and notes. Give it only to someone who may read them.`
1. `Making the file… 40%` with **Cancel**. Other tabs keep working. The file holds the campaign as it was at the start.
2. `Ready: campaign-2026-12-28.dmtoolkit, 238 MB.` **Download**. It is kept for an hour.

- Not in it: other sounds, backups, table fit, signed-in devices, approved phones. YouTube sounds are in it as links.
- Pictures missing: `3 pictures were missing on this computer and are not in the file.`
- No space: `Not enough free disk space on the computer running the app. The file needs 240 MB, and 90 MB is free.`
- Failed: `The file could not be made. Try again.`

### Import
**Import campaign**, `This replaces your campaign. A backup is made first.`
1. Choose a file. `Uploading… 40%` with **Cancel**; on a phone also `Keep this phone unlocked until the upload ends.` Then `Checking the file…` Nothing has changed yet.
2. `Replace your campaign with this file from 3 May, 19:40? It has 12 maps, 30 tokens, 8 handouts and 5 scenes. Sound stops, and the table may show a different map. A backup of now is made first, so you can go back with Restore.` **Keep current** (default) / **Replace**.
3. `Importing… 60%` with **Cancel**, on the device that started it. `Cancelling…`, then `Import cancelled. Nothing was changed.`, or, when it was done already, `It was too late to cancel.` before the words of step 4. Every DM device shows `A campaign is being imported.`, and changes are off. Another device, or this one after a reload, has **Cancel** beside that, with the same results; meanwhile all show `Cancelling the import…`.
4. `Campaign imported. To go back, restore the backup "Before import".`

- Sounds in the file are added to the library. Your own stay, and the same sound is not added twice. No room: `Your sound library is full. 3 sounds were left out.`
- Players with phones pick their character again, unless it is the same campaign.
- The new backup reason is `Before import`. Pictures of the old campaign stay on the computer, so that Restore brings back everything.
- Off while the table view is locked (`Unlock the table view first.`), and during table fit, the load test and another upload.

**Errors.** Each ends with `Nothing was changed.`
- `This is not a campaign file from this app.`
- `This file is damaged or not complete. Copy it again from the other computer.`
- `This file was made by a newer version of the app. Update the app on this computer, then try again.` An older file is updated without a word.
- `Not enough free disk space on the computer running the app. The import needs 480 MB, and 90 MB is free.` This is checked before the upload, again before replacing.
- `The backup could not be made, so nothing was imported. Free some disk space, then try again.`
- After these two, or when something else runs or the table view was locked meanwhile, **Try again** asks the question of step 2 again. The file need not be sent again.
- `The upload stopped. Try again.`
- `The import failed. Your campaign is as it was.`

If the page loses the app during step 3: `The connection was lost. Check the maps before you try again.` If the computer stops, the next start has either the old campaign or the new one, never a mix.

**Restoring a backup:** the question now also names characters and scenes.

## Table and phones
- A player's token can show a portrait, in the same circle as the starter pictures. The pick list on phones shows it too.
- Rules, stat blocks, character details, scene names and campaign files never reach either. A scene start looks like any other change of map, in one step.

## Accessibility (WCAG 2.2 AA)
- **Targets:** at least 44 px; **Start** and **Add to map** 48 px. Links inside rules text are in the running text and have a gap of 24 px to the next line's links where the lines allow it.
- **Keyboard:** the book comes last in the header. In Rules: the field, **Clear**, **Show**, the list, one Tab stop per row. Esc closes. No single-key shortcuts. Portrait: arrows move, `+` and `-` zoom.
- **Focus:** an opened entry focuses its heading. Back returns to the row or button that opened it. After **Start** it goes to the map on a phone and stays on **Start** on a laptop. After **Undo** and Delete it goes to the Scenes heading. **Up** and **Down** behave as in Change order. After a PDF it goes to `Check this, then press Add.`, after an error to the button that failed.
- **Structure:** real headings in every entry, so a screen reader can jump to Actions. Tables have header cells. A box that scrolls sideways takes the focus and has a name.
- **Names:** `Rules`, `Fireball, spell, level 3`, `Stat block: Goblin 1`, `Read about Prone`, `Start: Ambush`, `More: Ambush`, `Move Ambush up`, `Portrait, drag or use the arrows`, `Remove Rain from this scene`. Dashes in numbers are read as `minus 1`.
- **Announced politely:** `12 found.` once typing pauses, the result of Start with who came along, updates, `Rain added.`, and progress only at the start, each quarter and the end.
- `Now`, missing, not found and off are words or icons, never colour alone.
- Fields not found in the PDF have their hint tied to them. They are not marked as errors.
- The progress bar is named `Upload` until the file is checked, then `Import`.
- At 200% text the abilities go two across or one, rows and choices wrap, and the bottom buttons stay in view.

## Data needed
**To the DM page**
- Rules index of one edition: id, name, kind, the one-line detail. Loaded once and kept, a small file. Each entry on demand, as structured parts, never as ready HTML: headings, paragraphs, tables, links by id. For a monster also average hit points, dice, size, initiative modifier and the starter picture to use.
- Token: stat block (edition and entry id, or none), whether its picture is a portrait and where, whether that is missing.
- Player token: class and level, armor class, speed, initiative, passive Perception, six abilities, full name, when updated.
- Scenes: id, name, map, sound mix (sound ids and two volumes, or none), handout, order; which was started last, when, and whether Undo is possible.
- Setup: size of an export, its progress and address; progress of an import; free disk space.

**To the table and phones, only this**
- An opaque address for a portrait, with place and other stored data removed from the picture.

**To accept from the DM**
- `token.add` also takes a stat block reference. The server sets the modifier from it. A new command sets the stat block for the same monsters on a map.
- A character PDF: the answer has the values found and those not found. Nothing is stored until the DM presses **Add** or **Update**. The PDF is read in memory, with limits on time and size, and thrown away.
- Character details: set, and update with the maximum the DM saw, so that damage made meanwhile counts. Portrait: upload with the square to cut out.
- Scenes: add, edit, move, delete, start, undo by start id. Start carries whether the DM agreed to leave the fight, so a fight begun a moment ago still asks.
- Export: make, cancel, download with a DM sign-in. Import: upload, cancel, replace.

**Behaviour**
- Start is one change on the server for map, players and handout: all or nothing. Sound follows. The table shows the map within 1 s on home Wi-Fi.
- An opened entry shows within 300 ms on home Wi-Fi. Typing never waits for the server.
- Entry ids are never reused or removed, so that old stat blocks stay readable.
- Changing the edition does not touch any token.
- An imported file is not trusted: check every value as if a person had sent it, check pictures and sounds as uploads, take no paths from it, and stop at the stated sizes.
- Build the new campaign beside the old one, then swap. A backup, and the pictures it needs, come first.
- Player names, notes and file names are not written to the terminal.

## Cut
1. **A Rules tab.** It would not fit, and a fight would be a tab away.
2. **Filters for challenge, level and class, and search inside the text.** Names are enough mid-fight. Filters are the first thing to add.
3. **Rolling hit points.** The field takes any number, and the dice are shown.
4. **A dice roller, spell slots, attack buttons, or damage from a stat block.**
5. **Own monsters, spells and items.** A token with a note does it.
6. **Rules on phones, or shown at the table.** A text handout does it.
7. **Copies of tokens in a scene, and putting monsters back.**
8. **Notes of a scene apart from its map, folders, and scenes that start each other.**
9. **Quick effects and the effects volume in a scene.** They belong to the DM's habits, not to a place.
10. **Own pictures for monsters.** The way for portraits could take them later.
11. **Inventory, spells and features from the PDF.** The player has the sheet.
12. **Merging campaigns, or importing one map.**

## Open questions, with the default chosen
1. **Is the book in the header the right home for rules?** Default: yes.
2. **May Stat block take the place of Note on the Move bar?** Default: yes, for monsters that have one.
3. **May Start skip the question that Show at table asks?** Default: yes, except when a running fight would lose its map. Without this, a scene takes two taps.
4. **Which players come along?** Default: those on the table's map now, or all if there are none.
5. **Do monsters come back on a second Start?** Default: no.
6. **Should an update raise current hit points together with the maximum?** Default: yes, so the damage taken stays the same.
7. **Is a link to a D&D Beyond character wanted?** Default: not in this phase. D&D Beyond's terms forbid tools like it, and it can stop working without notice.
8. **Which sounds go in the campaign file?** Default: only those in scenes.
9. **Are several campaigns needed?** Default: no. Export and import can change between two.
10. **Is the file protected by a password?** Default: no, only the hint about private notes.
