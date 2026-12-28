# Phase 4 interface design

Extends the [phase 1](phase-1-interface.md), [phase 2](phase-2-interface.md) and [phase 3](phase-3-interface.md) designs; anything not changed here stays. The DM page gains one tab, **Initiative**, a turn strip above the map, and two small screens that open from anywhere: **Hit points** and **Note**. Handouts live in the **Maps** tab. The table page gains a turn mark and handouts.

**The main idea.** In a fight the DM does two things again and again: go to the next turn, and take off hit points. Next turn is one tap on the Map and Initiative tabs. Damage is: tap the creature, type the number, press **Damage**.

## Assumptions
- One fight at a time, for the whole app. It belongs to the map it was started on.
- Hit points, initiative numbers, rounds and notes never reach the table. Conditions are still shown to players, as in phase 2.
- Hit points are optional for every token. Many DMs let players track their own.
- Identical monsters share one roll, as in the 2014 and 2024 rules, but each has its own turn.
- The app never acts on hit points by itself: no conditions, no removal, no death saves.
- The fight, hit points and notes survive a restart. A handout does not stay up after one.

## Users and tasks
- **DM, before play:** write notes, add handouts, give monsters hit points, perhaps prepare a fight.
- **DM, mid-fight, one hand, talking:** next turn, damage, a glance at a note, reinforcements.
- **Players, on all sides:** see whose turn it is, read a handout.

## Placement
- **Phone tabs:** **Map**, **Tokens**, **Initiative**, **Sound**, **Maps**, **Setup**. All six stay on one row at 320 px.
- **Laptop tabs:** the same without Map, in 14 px text, each as wide as its word needs.
- **Handouts:** at the top of the Maps tab, one control with two choices, **Maps** / **Handouts**. Both are things the DM puts on the table. The tab remembers the choice on this device.
- **Notes** have no tab. They open from the map, a token or a list.

### Small screens: Hit points and Note
- **Phone:** a sheet from the bottom, over any tab, with **Close**. A tap outside closes it. The DM is then back where they were.
- **Laptop:** it takes the place of the panel's content, so the map stays usable. **Close** or choosing a tab returns.
- It stays on its own token when another token is selected.

### Map tab
- **Turn strip**, only during a fight, with every tool: **Previous turn** (icon), `Round 2: Goblin 1`, **Next turn**. On a laptop it sits at the right end of the tools row, or under it when there is no room. On a phone it is its own 48 px row under the tools.
- If the current one is not seen by players, the strip adds a crossed-out eye.
- The creature whose turn it is has the table's turn mark on the DM's map too.
- **Map note:** a 44 px button at the top right of the map, with a dot when there is a note.
- **Move tool, token selected:** four buttons, two by two: **Hit points** (reads `7 of 12` below the words once set), **Note**, **Hide from players** or **Show to players**, **Edit**. The text above is one line. The bar keeps its height.

## Flows
1. **Start:** Initiative, **New fight**, type the totals, **Make the order**, check it, **Start round 1**.
2. **Turn:** **Next turn**. Damage: tap the row or the token, type, **Damage**.
3. **Fireball:** **Several tokens**, tick who is hit, mark those who saved with **Half**, **Hit points**, type, **Damage**.
4. **Reinforcements:** add the tokens as in phase 2, then **Add to fight**.
5. **Handout:** Maps, Handouts, **Show at table**. Later **Take down**, on every tab.

## Initiative tab
### No fight
`No fight now.` **New fight** (main button), **Several tokens**. With no tokens on the map: `No tokens on this map. Add them in Tokens first.` and New fight is off.

### New fight
Heading **New fight**, back button **Initiative**, then the tokens of the open map.
- **Players:** a row each with a tick box, picture, name and a number field. All are ticked. Hint above: `Type each player's total.`
- **Monsters:** one row for each kind (same name apart from the number at its end), for example `Goblin 1, 2, 3`, with a tick box and a number field. Below: `Modifier` **-** `+2` **+**, from -10 to +20, remembered for those monsters. Hint: `Leave the number empty and the app rolls. The same monsters share one roll.`
- Monsters that players can see now are ticked. Others are not, and say `Hidden from players` or `In a hidden area`. A kind with both is split into two rows.
- Fields open the number keypad. Typing in a row ticks it. Enter goes to the next field and never sends the form, so the DM can tap the name being called and type.
- **Without a token:** **Add a line** gives a name (up to 40 characters) and a number, for example a lair action. Hint: `Only you see this line. The table never shows its turn.`
- Fixed at the bottom: **Make the order**. A wrong number: `Enter a whole number from -20 to 99.` Nobody ticked: `Tick who is in the fight.`

### Order made, not started
The list below, with **Start round 1** where **Next turn** will be. The table shows nothing yet, so a fight can be prepared before the game.
- Ties, one line for each: `Kira and Goblin 1 both have 15. Kira goes first.` Players go before monsters, then the order of the Tokens tab. The same monsters stay in number order without a line. To swap: **Change order**.
- A player with no number is last and says `No number yet`. This does not stop the start.

### During the fight
1. **Top row, stays in place:** `Round 2`, then **More** with **Add to fight**, **Change order**, **Several tokens** and **End fight**.
2. **The order.** Each row: number, picture, name, `7 of 12`, conditions, a note icon, and why players do not see it. Pressing a row opens Hit points. A line without a token is not a button.
   - The current row has a thick outline, an arrow and the word `Now`, and shows up to two lines of its note; an ellipsis marks a cut, and the full stop at the end of a line is left out so that it never shows double dots.
   - If players do not see it: `The table still shows Kira's turn.` or `The table shows no turn.`
3. **Out of the fight:** a group at the end, each with **Bring back**. Only when there are any.
4. **Bottom row, stays in place, under the thumb:** **Previous turn** (icon, 56 px) and **Next turn** (the rest of the width, 56 px high).

- After **Next turn** the list scrolls to the current row. After the last one, the next round starts by itself.
- A second press within 0.4 s is ignored. If another device changed the turn first, the press does nothing and the new turn shows.
- **Previous turn** goes back over a round too. It is off at the first turn of round 1. It does not undo damage.
- The open map is another one: `This fight is on "Cave".` **Open map**. Everything still works.
- Nobody left: `Everyone is out of the fight.` Next turn is off.

**Change order.** The rows change to: number field, name, **Up**, **Down**, **Take out**. **Done** at the bottom; with a number that cannot be taken it stays on this screen and focuses that field. Everything applies at once, a number on Enter or on leaving the field.
- Changing a number moves only that row to its place. **Up** and **Down** leave the number as it is. The app never sorts the whole list again, so hand changes stay.
- The turn stays with the creature that has it, wherever it moves.

**Take out.** The creature keeps its token, hit points and note, and its turns are passed over. No question, because **Bring back** puts it in its old place. If it was its turn, the next one starts.

**Add to fight.** The New fight screen again, with only those not in it, nothing ticked, and **Add**. Result: `Goblin 5 added. Its turn comes this round.` or `Its turn comes next round.` Nobody to add: `Everyone on this map is in the fight.` with **Add a line** still there.

**End fight.** `End the fight? The order is cleared. Hit points, conditions and notes stay.` **Keep fighting** (default) / **End fight**. Then `Fight ended.`

**Changes elsewhere.** A deleted token leaves the order. A player taken off the map stays, with `Not on this map`. Deleting the fight's map ends the fight, and its question adds `The fight on it ends.`

## Hit points
Opens from a row, a selected token or the token's details. It fits on a common phone (390 x 664) without scrolling. From the top:
1. Name, then large `7 of 12`, then `Temporary 5` when there are any. `Bloodied` at half or fewer. `Down` at 0.
2. The number, empty at first, and **Clear**.
3. A number pad, 0 to 9 and **Delete last digit**, keys at least 48 px. The phone's own keyboard does not open. Real keys work too.
4. **Damage** and **Heal**, side by side, 56 px high, at least 8 px apart, each with an icon.
5. **Temporary** and **Set maximum**, smaller.
6. `Last change: 8 damage.` **Undo**, once there is a change.
7. **Edit token**, for conditions and the rest, and **Take out** (named `Take out of the fight`) while it is in one.

- With no number typed, buttons 4 and 5 are off: `Type a number first.` Largest number: 999.
- **No hit points yet:** `No hit points yet. Type the maximum.` and **Set maximum** is the main button. The first time, current becomes the maximum. Later, current only drops if it is above the new maximum.
- **Damage** takes temporary hit points first and stops at 0. **Heal** stops at the maximum. **Temporary** replaces the old number; 0 removes them.
- After a press the sheet closes and a message at the top says `Goblin 1: 8 damage. 4 of 12 left.` with **Undo**, for 10 s. With temporary ones: `8 damage, 5 of it temporary. 9 of 12 left.` Undo stays in the Hit points screen, one change per token.
- When there is nothing left to undo, as after a newer change or a restart: `This can no longer be undone.`, on the screen where Undo was pressed, and that Undo goes.
- Failed: the sheet stays open with the number, and `Not sent. Try again.` A held Enter counts once.

**At 0** nothing happens by itself. The message is `Goblin 1 is at 0 hit points.` with **Take out** (named `Take out of the fight`; only for a monster in the fight) and **Undo**. The row says `0 of 12` and `Down`. A player at 0 keeps their turn, because they may roll death saves.

**Several tokens.** A list of the tokens on the open map, each with a tick box, name and hit points. A token players cannot see has the crossed-out eye and the reason in words, as in the fight rows. A ticked row shows a **Half** toggle. **Hit points for 4** at the bottom opens the same screen with `4 tokens` as its name.
- **Half** counts for damage only and rounds down. Heal, Temporary and Set maximum give everyone the full number.
- Result: `28 damage to 4 tokens, half to 2 of them. At 0: Goblin 1, Goblin 3.` **Undo** puts all of them back. After a change the ticks and **Half** are cleared and the list scrolls to the result.
- Left out: `Kira has no hit points and was left out.`

**Tokens tab**
- Rows add `7 of 12` and the note icon. **Several tokens** stands under **Add token**.
- **Add token** gains **Hit points** (optional): `Leave empty if you do not track them.` With **How many**, each one gets the same number.
- **Token details** gains two rows above Conditions: **Hit points** (`7 of 12` or `Not set`) and **Note** (its first words or `No note`).

**Bloodied for players.** In Setup, under Campaign: toggle **Show Bloodied to players**, off. Hint: `Adds the word Bloodied to tokens at half their hit points or fewer.` It looks like a condition word on the label, stays at 0, and never shows a number. The DM always sees the word.

## Notes
- A heading, `Note: Goblin boss` or `Note: Cave`, one text box that fills the space, and a state line. Plain text, up to 5,000 characters. Hint: `Only you see this.`
- It saves by itself 1 s after typing stops, and on **Close**: `Saving…`, then `Saved.`
- Failed or offline: `Not saved yet. Trying again.` The text stays on this device and is sent when the connection returns. It is lost only if the page is closed, and the browser then warns first.
- Changed on another device: an untouched note just updates. If both changed: `This note was changed on another device.` **Use that one** / **Keep mine**.
- Full: `This note is full. 5,000 characters is the most.`
- **Ways in:** the map button, a selected token, token details, and in the Maps list **More**, **Note**. The icon marks tokens, maps and fight rows that have one, with the words `has a note` for screen readers.
- Deleting the token or map deletes its note. The question adds `Its note is deleted too.` when there is one.

## Handouts
**List.** **Add handout**, then `Players do not see handout names.` Rows, newest first: the whole picture, small, on black, or a text icon, name, `At the table` when true, then **Open** and **Show at table**, which becomes **Take down**.
- Loading: `Loading handouts…` Failed: `The handouts did not load.` **Try again** Empty: `No handouts yet. Add a picture or a text to show at the table.`

**Add handout.** **Picture** / **Text**.
- **Picture:** **Choose a picture** (`PNG, JPEG or WebP, up to 30 MB.`) and, on a phone or tablet, **Take a photo**. Then a small view of it, **Name** (up to 60 characters, from the file name, or `Photo 3 May, 19:40`), **Cancel**, **Add**. Then `Uploading… 40%` and the upload errors of phase 2.
- **Text:** **Name** and **Text** (up to 600 characters). `Too long to read at the table. Shorten it or make two handouts.` appears when it does not fit at the smallest size.
- Afterwards the handout opens: `Added. Players have not seen it.` Too many: `There are 200 handouts. Delete one first.`

**One handout.** From the top:
1. **Preview:** the table's light as a small black screen with the handout as it will lie, and the edge marked `TOP`.
2. **Show at table** or **Take down**, the main button.
3. **Turn** (pictures only): a quarter turn, remembered, applied at once also at the table. Hint: `Turn it to face someone.`
4. **Name** and, for a text, **Text**, with **Save**. When it is up: `It is at the table. Saving changes it there.`
5. **Delete:** `Delete "Old letter"? This cannot be undone.` plus `It is at the table now and will be taken down.` **Keep** (default) / **Delete**.
- For a picture: `Small writing may be hard to read at the table. Add it as a text instead.`
- Picture missing on the computer: `Picture missing. Delete this and add it again.` Show at table is off.

**While one is up**, a bar under the header on every tab and every DM device:
- `At the table: "Old letter". It covers the map.` **Take down**
- `"Old letter" will show when the table connects.` **Take down**
- `"Old letter" did not load at the table.` **Try again**, **Take down**. The table keeps showing what it showed before.
- One tap each way, with no question. Showing another replaces the first.
- The message with the result of a change lies below this bar, never over **Take down**.

**With other features**
- The map can change behind a handout. **Show at table** for a map then adds `The handout still covers it.`
- **Lock table view** does not stop handouts, since they do not move the map.
- **Table fit** and **Load test** take a handout down, and their hint says so when one is up. During them **Show at table** is off: `Finish table fit first.` / `Not available during the load test.`

## Table display
**Turn.** Two signs, so that everyone can see one of them:
- **On the map:** four large arrowheads, white with a black edge, pointing at the token from its four corners, outside its squares. Its labels lie above its neighbours' labels. They keep still. They differ in shape from the yellow ring of a held token and the dashed ring of a condition.
- **At both long edges, in the middle:** `Kira's turn`, white on black, letters 40 px, the lower one upright and the upper one turned. A monster with a label: `Goblin 1's turn`. Without a label: `A monster's turn`. Phase 1 messages take its place while they show. It keeps clear of a video and lets presses through to the map.

**Hidden creatures.** On the turn of a creature players cannot see, or a line without a token, **the table does not change at all**. It keeps the last turn it showed, as if the DM had not pressed yet. Nothing is sent to it.
- The table never shows a list, a count, the round or who is next, so there is no gap to notice. A long wait can still make players wonder.
- Before the first visible turn, it shows no turn.
- If the DM reveals the creature during its turn, the mark moves to it at once.
- If the creature that has the mark is hidden, deleted or taken out, the mark goes and nothing takes its place until the next visible turn.
- A player in a hidden area or outside the light still gets the words, without arrowheads. A player set to **Hidden from players** counts as hidden.

**Handout.** It covers the whole map in black, with the handout as large as fits. The light of the map would make it hard to read, and tokens around it would invite moves. The turn words are not shown meanwhile.
- **Picture:** once, whole, never cropped, turned as the DM chose.
- **Text:** twice, once for each long side, white on black, as large as fits. Letters are never smaller than 1/36 of the screen's height, about 3/4 in on a 27 in deep image. It has no **Turn**.
- **YouTube:** the player stays where it is, uncovered. The handout uses the larger free part beside or above it, and changes size if the video comes, goes or moves.
- It lies flat to the screen, outside the table fit, like the video, with 40 px free at the edges.
- It comes and goes in one step, once it is fully loaded. A held token goes back, and nothing can be picked up until it is taken down.
- `Reconnecting…` and **Start session** show over it, as over the map.

## Loading and disconnected (DM)
- First load: panels wait as they do today. Offline: the phase 1 notice. The turn, hit points and handout buttons are off and nothing is queued. A typed number stays. Notes are the one exception, above.
- Storage full: the phase 2 warning. The change is put back.
- **Signing out** with notes or handout changes that are not saved asks first: `Sign out this device? Notes or handout changes that are not saved yet will be lost.` **Stay signed in** (default) / **Sign out**. Otherwise there is no question.
- **Restoring a backup:** the question now says `Maps, tokens, hit points, notes, the fight, handouts and hidden areas return to that time`. A handout at the table is taken down. Pictures of handouts are not copied into backups, and a restore never deletes them.

## Accessibility (WCAG 2.2 AA)
- **Targets:** at least 44 px; Next turn, Damage and Heal 56 px.
- **Low screens:** under 600 px of height the zoom buttons are one row, 44 px high.
- **Keyboard:** the turn strip comes after the tools. In Hit points the focus starts on the number: type it, then Enter for **Damage**, or Tab to the others. Esc closes. No single-key shortcuts.
- **Focus:** stays on **Next turn** after a press. A closed sheet returns it to what opened it. After **Take out** it goes to the next row, after **End fight** to the Initiative heading, after Delete to the list heading. **Up** and **Down** keep it on the same button; at an end of the list it moves to the other one.
- **Sheet on a phone:** a dialog with its heading as its name; the focus stays inside. On a laptop it is an ordinary panel.
- **Names:** `Goblin 1, now, initiative 15, 7 of 12 hit points, Prone, hidden from players, has a note`. `Half damage for Goblin 1`. `Initiative for Kira`. `Move Kira up`. `Show at table: Old letter`, `Take down: Old letter`. A name contains the words on its button.
- **Announced politely:** `Round 2. Kira's turn.`, hit point results, order changes (`Kira is now 2 of 7.`), `Saved.` once per pause, and what goes up or comes down at the table.
- The message with the result has up to 4 lines, 8 on a phone held upright, so that who was left out can be read.
- The messages with **Undo** never take the focus. The same Undo stays in Hit points, so nobody has to be quick. For several tokens it is in the Several tokens screen until the next change.
- Now, Down, Bloodied, ties and hidden are words or icons, never colour alone. Damage and Heal differ by word and icon.
- With text at 200% the rows wrap, and the sheet scrolls with Damage and Heal kept in view.
- A picture handout cannot be read by a screen reader at the table. The DM reads it aloud. Text handouts are real text.

## Data needed
**To the DM page**
- Token: current, maximum and temporary hit points (or none), last change for Undo, initiative modifier, note text and version. Phase 6 can fill in the maximum and the modifier.
- Map: note and version. In the map list, only whether there is one.
- Fight: map, state (order made, running), round, current entry, and entries in order: id, token or private name, number, out or not, and the token's data even when its map is not open here.
- What the table shows as the turn, for the DM's hint.
- Handouts: id, private name, kind, picture and small picture addresses, text, turn, whether missing. Which one is up, and its state at the table (loading, shown, failed).
- Campaign: whether players see Bloodied.

**To the table, only this**
- The turn: the visible token's id, or a player's name, or nothing. For an unseen turn, no message at all, not even a new revision number, since its timing would tell.
- The word Bloodied as part of a visible token, only while the setting is on.
- The handout that is up: an opaque picture address or the text, and its turn.
- Never: hit points, numbers, order, round, count, notes, handout names, or handouts that are not up.

**To accept from the DM**
- Fight: make, start, next, previous, add, number, move, take out, bring back, end. Next and previous carry the turn the DM saw, so that two devices or a double press cannot skip someone.
- Hit points: damage, heal, temporary, maximum, for 1 to 200 tokens in one change, each full or half; undo by change id.
- Notes: text with the version it started from.
- Handouts: upload with progress and cancel, add text, edit, turn, delete, show, take down.

**Behaviour**
- The table takes no fight or handout commands.
- Turn changes show within 250 ms. A handout shows within 1 s of the tap on home Wi-Fi, and goes within 250 ms.
- Rolls are made on the server: 1 to 20 plus the modifier.
- Photos: turn them upright, make them fit the table's screen, and remove the place and other data stored inside.

## Cut
1. **An order list, the round or "next up" at the table.** Each would give away hidden creatures.
2. **One turn for a whole group of monsters.** They share a roll and stand together; it costs a few taps.
3. **Rolling for players.** They have dice.
4. **Skip as well as Take out.** One control does both, and **Bring back** undoes it.
5. **Letting only the current player move.** Reactions and mistakes would need a way round it.
6. **Drag to reorder.** Up and Down work with one thumb and with a keyboard.
7. **Hit point bars, a damage history and damage types.**
8. **Handouts with both picture and text, folders, zoom, or several at once.** Two handouts do it.
9. **Handouts beside the map.** The part left would be too small to read.
10. **Formatted notes, note search and notes for the whole campaign.**
11. Death saves, turn timers, condition durations, clearing dead monsters after a fight.

## Defaults the owner should confirm
1. **On a hidden creature's turn the table keeps the last turn shown.** The other choice, a neutral `DM's turn`, would tell players that someone unseen is there.
2. **Handouts are in the Maps tab**, to avoid a seventh tab.
3. **A handout covers the whole map**, and one tap shows it without a question.
4. **Bloodied for players** is included, off.
5. **Ties:** players before monsters.
6. **The same monsters share one roll.**
7. **At 0 hit points** nothing happens by itself; the app offers **Take out** for monsters.
8. **A text handout shows twice, for the long sides only.** People at the short ends read it sideways, as with all other words at the table.
9. **After a restart no handout is up.**
10. **Open point:** the scope says conditions are private to the DM by default, but phase 2 shows them to players and that was accepted. Nothing changes here. A setting next to **Show Bloodied to players** would be the place for it.
