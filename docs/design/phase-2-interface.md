# Phase 2 interface design

Extends [phase-1-interface.md](phase-1-interface.md); anything not changed here stays. The DM page gains three things: tools above the map, an action bar below it, and the tabs **Tokens** and **Maps**. The table page gains hidden areas, better tokens, measuring and player moves.

**The two-step rule.** Selecting, drawing on the map, changing tool or opening a map never reveals anything. Revealing an area, showing a token or changing the table's map always takes a selection, then a button that names the result. The one exception is moving a token already marked as shown out of a hidden area: it appears.

## Assumptions
- Hidden areas are made of whole grid squares. Every pixel of the picture belongs to a square, including part squares at the edges. A strip thinner than a tenth of a square is cut off.
- New maps start fully hidden. New monsters start hidden. New player tokens start shown.
- Each DM device has its own open map, zoom, tool and selection. The table has one map, shared by all.
- Player tokens belong to the campaign, with a separate position on each map. Monsters belong to one map.
- Tokens may share squares. A move is never refused because of another token, since that could give away a hidden one.
- Players may learn a map's size in squares, but not its name.

## Users and tasks
- **DM, before play:** add a map, set its grid, place monsters, reveal the start area.
- **DM, in a fight, often on a phone:** move tokens, set conditions, reveal rooms, measure, move or lock the table view.
- **Players, on any side of the table:** move their own tokens, and see who is who.

## DM screen layout
- **Laptop (>=900 px):** header; map area on the left with tools above and action bar below; 320 px panel with tabs **Tokens**, **Maps**, **Setup**.
- **Phone:** header, tools, map, action bar, bottom tabs **Map**, **Tokens**, **Maps**, **Setup**. In landscape the action bar sits beside the map.
- **Header:** connection status, then `Table locked` with a lock icon while locked. The phase 1 selected hint moves to the action bar.
- **Tools:** **Move** (default), **Measure**, **Areas**, **Table**. One is always pressed. The action bar starts with the tool's name.
- **Action bar:** always the same height (152 px on a phone, the height of the move pad), so the map never jumps. It scrolls if text is enlarged.
- **Zoom buttons** on the map's right edge: **Zoom in**, **Zoom out**, **Whole map**. They only change this device.
- The tool returns to Move when a map is opened or the page loads. Esc cancels a drag, then clears the selection, then returns to Move.

### Pan and zoom (private to this device)

| Input | Pan | Zoom |
|---|---|---|
| Mouse | Drag empty map in Move | Wheel, at the pointer |
| Touch | One finger on empty map in Move; two fingers in any tool | Pinch |
| Buttons | Move pad, with no token selected | Zoom buttons |
| Keyboard, map focused | Arrows; Shift for bigger steps | `+`, `-`; `0` for whole map |

- Any point of the map can be brought to the middle of the screen, at any zoom.
- Pinching on the map zooms the map. Elsewhere the browser's own pinch zoom still works.
- A thin frame marked `Table` shows everything the projector lights. It appears in every tool when the open map is the one at the table.

## Move tool
- Drag, tap, keyboard and pad work as in phase 1, for any token. Tapping a second token selects that one instead.
- **Nothing selected:** the pad is labelled `Pan map`. Text: `Tap a token to select it.`
- **Token selected:** the pad is labelled `Move Goblin boss`. Beside it: `Goblin boss. Tap a square.`, then **Show to players** or **Hide from players**, and **Edit** (opens it in Tokens).
- After either button: `Goblin boss is now shown to players.` / `Goblin boss is now hidden from players.` The other button undoes it. The focus goes to the map, so a second or held Enter does not undo it by accident.
- If it stands in a hidden area, **Show to players** adds `Players will see it when the area is revealed.`
- Hidden tokens have a crossed-out eye, a dashed outline and a faded picture. Shown tokens in a hidden area have the crossed-out eye only.
- If another device changes the grid while a token is held, the token goes back. A token dropped after the connection is lost goes back too: `Move not sent. Try again.`
- A token larger than one square stays wholly on the map. Its position is its top left square.

## Areas tool (hidden areas)
On the DM's map, hidden squares are darkened with diagonal stripes, and the picture stays readable. Players see solid black.

1. Drag a box over squares. Each drag adds to the selection. Tapping a square adds or removes it. Only the DM sees the selection (dashed black and yellow outline).
2. Press **Reveal** or **Hide**.

Action bar: a text line, then **Reveal**, **Hide**, **Select all** (**Clear** once anything is selected) and **Undo**.
- Start: `Drag over squares, then press Reveal or Hide.`
- Selected: `24 squares selected.` plus what would change: `Reveal also shows: Goblin 1, Goblin 2.` or `Hide also removes from the table: Kira.` If the map is not at the table: `This map is not at the table.`
- **Reveal** is off if everything selected is already revealed. **Hide** is off if it is all hidden.
- Whole map: `Reveal the whole map to players?` **Not yet** (default) / **Reveal**.
- Sending: `Revealing…` or `Hiding…`. Failed: `Not sent. Try again.` and the selection stays.
- Done: `24 squares revealed.` or `24 squares hidden.` The selection clears and the tool stays on for the next room.
- After **Reveal**, **Hide** or **Undo** the focus goes to the map, never to a button that can reveal. A held Enter counts once.

**Undoing a mistake.** The Undo button names what it does: **Undo reveal** or **Undo hide**. It puts back exactly those squares, one press per change, for the last 20 changes on this map since the app started. If another device made a newer change, the press does nothing and says `Something else changed first. Check the button and try again.` Undo covers areas only. It cannot make players forget what they saw.

**Tokens in hidden areas.** If any square a token covers is hidden, the table does not get that token at all. This includes player tokens. The DM still sees and moves them. Revealing the squares brings the token back where it stands.

## Measure tool
- Drag from one square to another, or tap the first and then the last. The next tap starts again. The line shows `35 ft`.
- Distance is 5 ft per square, diagonals included: the larger of the columns and rows crossed, times 5.
- Action bar: `35 ft, 7 squares`, checkbox **Show at the table** (off), **Clear**.
- The checkbox turns off when the DM leaves the tool, so a private measurement is never shown by habit. The table's line goes when the DM clears it, leaves the tool, opens another map or disconnects.
- If either end is hidden, the table gets nothing: `Not shown at the table: one end is in a hidden area.`

## Table tool (what the table shows)
The table view is a map, a position and a scale. Each map remembers its own position and scale. The first time, the map is centred at 1 square = 1 inch.

Action bar: the pad, labelled `Move table view`; scale **-**, `1 square = 1 inch`, **+**; **1 inch squares** (only when the scale differs); **Bring table here**; toggles **Follow this screen** and **Lock table view**.
- Dragging anywhere on the map moves the frame. The table moves once, on release. Two fingers still pan privately.
- The table view moves in whole squares, so moving it back lines up exactly with earlier marker writing.
- Scales: 1/4, 1/2, 3/4, 1, 1 1/2 and 2 inches per square. Only these buttons change the scale.
- **Bring table here** centres the table on the middle of this screen, once.
- The table changes in one step, with no animation.

**Follow this screen** (off by default)
- When turned on, and after each pan on this device, the table centres on the middle of this screen. It moves when the pan ends, not during it.
- Zooming, **Whole map**, turning the phone and resizing never move the table. While following, zoom works around the middle of the screen, not the pointer.
- The table's scale never follows the DM's zoom.
- One device at a time. Another device shows `The table follows another device.` Turning it on there takes over.
- Opening another map does not change the table. Following waits until the table's map is open again, and then until the next pan.
- If a pan cannot move the table, the reason shows whichever tool is on.
- Panning during the grid steps never moves the table.
- A short connection loss keeps it on, and nothing moves until the next pan. Reloading the page or restarting the app turns it off.
- Moving the frame or pressing **Bring table here** works while following. The next pan centres the table again.

**Lock table view** (off by default, kept after a restart)
- The server refuses every change to the table's map, position and scale, from any device. Table fit, load test, restoring a backup and changing the grid of the table's map are off too, with `Unlock the table view first.`
- Tokens, areas, measuring and private zoom still work.
- Locking turns Follow off. Unlocking moves nothing and does not turn Follow back on.
- While locked, every other control in this tool is off and dragging does nothing.

**Table fit** changes how map inches land on the table, not the map, position or scale. After a new fit, the same squares are at the centre of the marked rectangle.

## Tokens tab
Top: toggle **Players can move their tokens** (on). Then **Add token**, **Players**, **Monsters**.
- A row shows picture, name, size, conditions, and `Hidden from players` or `In a hidden area` when true. Pressing it opens the token.
- Empty: `No tokens on this map. Add a player or a monster.`
- Players missing from this map: `Not on this map: Kira, Tom.` **Place players here** puts everyone who fits near the middle of this screen. It does not change other maps. Then `Placed on this map: Tom.`, and for players whose size does not fit `Too big for this map: Kira.`

**Add token**
- **Player** or **Monster**; **Picture** (starter set, each with a text name); names as below; **Size** (Medium); **How many** (monsters only, 1 to 20, numbers the names and any label, which then can have at most 9 characters); **Add**, **Cancel**.
- Tokens land on the nearest free squares to the middle of the screen. The phone goes to Map. `Added. Drag it into place.` For monsters: `Added, hidden from players.` Too many: `This map has 200 tokens. Delete some first.`

**Names**
- **Player:** one field, **Name**, up to 12 characters. Hint: `Players see this name.`
- **Monster:** **Private name**, up to 40 characters: `Only you see this.` **Label players see**, up to 12 characters, optional: `Leave empty to show no label. Numbers tell players how many there are.` The label starts empty and is never filled from the private name or picture.
- Error: `Enter a name.`
- Lengths count Unicode code points, here and in map names, so a letter in any script and a simple emoji are one each.

**Token details**
- **Conditions:** 15 checkboxes, applied at once: Blinded, Charmed, Deafened, Exhaustion, Frightened, Grappled, Incapacitated, Invisible, Paralyzed, Petrified, Poisoned, Prone, Restrained, Stunned, Unconscious. Hint: `Players see these when they can see the token.`
- **Shown to players:** toggle, applied at once.
- Names and **Size** (Tiny, Small, Medium, Large, Huge, Gargantuan) change only on **Save**, so half-typed text never reaches the table.
- **Delete:** `Delete Goblin 2?` **Keep** (default) / **Delete**. For a player: `Delete Kira from every map?` Players also have **Take off this map**, with no question.

## Maps tab
**Add map**, then one row per map: small picture, name, `40 x 22 squares`, and `At the table` or `Open here`. Actions: **Open**, **Show at table**, and **More** with **Rename**, **Grid**, **Delete**. Map names are private: `Players do not see map names.`
- **Open** changes only this device. While it differs from the table, a banner stays: `You are looking at "Cave". The table shows "Road".` with **Show at table**.
- **Show at table** asks `Show "Cave" at the table instead of "Road"?` plus `Nothing is revealed yet, so the table will be black.` or `120 of 880 squares are revealed.` **Not yet** (default) / **Show**.
- After showing a fully hidden map: `Everything on this map is hidden. Use Areas to reveal part of it.`
- **Delete:** `Delete "Cave"? Its monsters and hidden areas are deleted too. This cannot be undone.` **Keep** (default) / **Delete**. For the table's map, Delete is off: `Show another map at the table first.` So there is always at least one map.

**Add map** offers **Upload a picture** (`PNG, JPEG or WebP, up to 30 MB.`) and **Starter maps**, which already have a grid. The name is filled from the file name and can be changed. The table does not change.
- `Uploading… 40%` with **Cancel**, then `Preparing the map…`, then the grid steps open.
- Wrong type: `This file is not a PNG, JPEG or WebP picture.`
- Too large: `This file is 42 MB. The limit is 30 MB. Make it smaller and try again.`
- Too many pixels: `This picture is 14000 x 9000 pixels. The longest side can be 12000. Make it smaller and try again.`
- Too large in total: `This picture has 144 million pixels. The limit is 100 million. Make it smaller and try again.`
- Too many maps: `There are 100 maps. Delete one first.`
- Damaged: `This picture could not be opened. Try saving it again as PNG or JPEG.`
- Connection lost: `The upload stopped. Nothing was added. Try again.`

## Grid steps
These use the map area. The steps replace the panel on a laptop and the action bar on a phone, and the tabs are hidden. Only this device sees them until **Save**. Every step has **Back** and **Cancel**. After cancelling a new upload, the map stays in the list with `Grid not set`, and **Show at table** is off until it is set.

**Start.** `Does the picture have squares drawn on it?` **Yes, match them** / **No, or I know how many**. If the file name contains a size that fits the picture's shape, such as `cave 40x22.png`, go straight to Check with those numbers.

**Match 1 of 2.** `Put the box around 3 by 3 squares.` The map opens zoomed in near the top left, with a box that has two corner marks. Drag each mark roughly, then nudge it with the pad: 1 picture pixel, or 10 with **Coarse**. The mark sits above the finger, so the finger does not cover it.

**Match 2 of 2.** `Put the mark where lines cross.` The app works out the grid, jumps to the crossing nearest the bottom right and places a mark there. Moving it stretches the grid to fit, across and down separately, which removes the small error from step 1. `Squares between the marks: 37 across, 19 down`, each with **-** and **+** in case the app counted wrong.
- Uneven by more than 3%: `The squares are not even. Check both marks.`

**Enter the number.** Field **Squares across**, filled with a number that fits the table. Squares down follows from the picture's shape. `40 x 22 squares, 40 x 22 inches at the table. It fits.` or `It is bigger than the table. You choose which part shows.` Error: `Enter a whole number from 1 to 200.`

**Check.** The whole map with grid lines. `Do the lines match everywhere? Zoom in to check the corners and the middle.` Checkbox **Draw grid lines at the table**: off after matching, on after entering a number. **Save** shows `Preparing the map…` until `Grid saved.`
- Lines are never drawn over hidden areas.
- Changing the grid of a map with revealed areas (compared with the grid it has now, which another device may have changed) first asks `Change the grid? The whole map will be hidden again.` **Keep** (default) / **Change**. Tokens keep their place on the picture, moved to the nearest square.
- Failed: `Could not save. Your changes are still here. Try again.`

## Setup additions
**Campaign:** **Rules edition**, `2024` (default) or `2014`, applied at once. Hint: `Distances are the same in both.`

**Backups:** **Make backup now**, then a list, newest first: date, time and reason (`Before update`, `Before restore`, `Made by you`), each with **Restore**. Empty: `No backups yet. One is made before every update.`
- Making: `Backup made.` / `Could not make a backup. Check the free disk space on the computer running the app.`
- Restore: `Go back to 3 May, 19:40? Maps, tokens and hidden areas return to that time, and the table may show a different map. A backup of now is made first.` **Keep current** (default) / **Restore**. Table fit and signed-in devices do not change.
- During: `Restoring…` where it was pressed. Done: `Backup restored.` Failed: `Could not restore. Nothing was changed.`

**Storage failure.** A change that cannot be saved is refused and put back. A warning stays on every tab until a save works: `Changes cannot be saved. Free some disk space on the computer running the app, then try again.`

**Terminal**
- Update: `Updating saved data. Backup made: data/backups/…`
- No backup possible: `Could not make a backup, so nothing was updated. Free some disk space and start again.` Non-zero exit.
- Newer data: `The saved campaign was made by a newer version of the app. Update the app and start again.` Non-zero exit.
- Unreadable data: `The saved campaign could not be read. Nothing was deleted. To use the last backup, run: npm start -- --restore latest` Non-zero exit. New flag `--restore <latest or file name>` keeps a copy of the current data first.

## Table display
**Map.** Hidden areas are black, the same as outside the map. The picture never goes blank during a change. A hide covers the area at once. With everything hidden the table is black, with no message.

**Tokens.** Players are circles and monsters are squares with cut corners, so colour is not the only difference. Tiny is half a square wide. Small and Medium fill 1 square, Large 2 x 2, Huge 3 x 3, Gargantuan 4 x 4.
- **Label:** white on black, at least 0.35 in high at every scale, below the token and again above it turned 180 degrees. If it ends in a number, that number is also drawn on the token both ways, with 6 and 9 underlined.
- **Conditions:** words after the label, at most two and then `+1`. A dashed ring marks any token that has a condition, in case the words are covered.
- Tokens are drawn over labels. Clicking or tapping any token brings its label and all its conditions to the front for 5 s.

**Measurement.** A thick white line with a black edge, both end squares outlined, and `35 ft` twice, facing opposite sides.

**Moving a player token**
1. Click or tap it. It gets a thick yellow and black ring, and an outline shows the squares it would land on under the pointer.
2. Click or tap a square to put it down. Dragging also works.

- To cancel: click the token again, press Esc, drop it outside the map, or leave it for 20 s. It returns to its place.
- One token is held at a time. If the DM moves, hides or deletes it, or changes the table view, the hold ends with no message.
- The table shows the move at once. If refused, the token goes back.
- Every refused place gives the same words: `Cannot move there. Ask the DM.` Nothing marks a bad square beforehand.
- Moves turned off: a click shows `The DM has turned off moves.` and does not pick up the token.
- Cannot be saved, or no answer: `Move not made. Try again.`
- Messages use the phase 1 style, at the top and turned round at the bottom, for 3 s.
- Monsters cannot be picked up. While the connection is lost, nothing can.
- The page blocks browser zoom and scrolling (pinch, Ctrl+wheel), which would break the table fit.

## Loading and disconnected (DM)
- Opening a map: `Loading map…`; `The map did not load.` **Try again**. The tools are off until it loads.
- Disconnected: as in phase 1. All changes are off. Typed text, selected squares and grid steps stay on the page. Private pan and zoom still work.
- Something deleted on another device while open here: `This token was deleted.` or `This map was deleted.` A deleted map opens the table's map.
- The phase 1 notice `This map is bigger than the table. Edges are cut off.` is removed. The frame replaces it.
- Table missing: the phase 1 banner. The frame then uses the saved table fit.

## Accessibility (WCAG 2.2 AA)
- **Keyboard:** Tab goes tools, map, tokens, zoom buttons, action bar, panel. Keys on the map work only while it has focus.
- **Areas by keyboard:** arrows move a square cursor, Shift+arrows select a box, Space adds or removes a square, then Tab to **Reveal**. **Measure:** Enter sets the first and last square. **Table:** arrows move the frame 1 square, Shift+arrows 5. **Grid marks:** arrows 1 pixel, Shift+arrows 10.
- **Table page:** mouse and touch only, plus Esc to cancel. The DM can move any token by keyboard.
- **No drag needed:** tapping squares, the pad and the buttons cover every drag. Buttons cover every two-finger gesture.
- **Names:** `Goblin boss, monster, Large, hidden from players, Prone, column 12, row 7`. At the table: `Goblin 2, monster, Prone`, or `Monster` with no label.
- **Announced politely:** tool changes, squares selected, results, distance, locking, following, and player moves. Upload progress only at the start and end.
- Toggles keep the same label and use `aria-pressed`. A disabled control has its reason in text beside it.
- Errors are tied to their field. After a token or map is deleted, focus goes to the list heading.
- Controls are at least 44 px. Lines over the map use black and white or black and yellow together, so they show on any picture.

## Data needed
**To the DM page**
- Map list: id, private name, picture and thumbnail addresses, size, grid (or not set), revealed count, whether at the table.
- For the map this device has open: hidden squares, tokens with every field and why each is not shown, and the last area change (id, reveal or hide).
- Table view: map, position, scale, locked, and following (this device, another, none). Also the lit area in inches.
- Campaign: edition, whether players may move, player tokens not on this map, backups, storage state.

**To the table, only this**
- An opaque picture address for a version with hidden pixels already removed, the size in squares, position and scale, and whether to draw grid lines.
- Visible tokens only: an id that says nothing about other tokens, kind, label, picture, size, conditions, square, and whether it can be moved.
- The set of revealed squares, so that a hide shows at once.
- Whether players may move, and the shown measurement.
- Never: map names, private names, original pictures, counts of hidden things, or DM-only state.

**To accept from the DM**
- Maps: upload with progress and cancel, add starter, rename, delete, open (per device), set grid, show at table.
- Tokens: add several, edit, move, show or hide, conditions, place players, take off map, delete.
- Areas: reveal or hide a set of squares, and undo by change id. A set can be the whole of a 200 x 200 map, which will not fit the 4 KB message limit as a plain list.
- Table: move, scale, follow, lock. Measurement: show, clear. Campaign: edition, player moves. Backups: make, restore.

**To accept from the table:** a move of a visible player token, checked for player moves being on, the map's edge and hidden squares. Unknown, hidden and monster tokens all get one identical refusal. Hidden squares and the map's edge also share one refusal.

**Behaviour**
- Accept a change only once it is safely stored.
- Moves show within 250 ms, a hide within 250 ms and a reveal within 1 s.
- Check the lock on the server. Remove a shown measurement when its DM device disconnects.
- Carry over phase 1: table fit, last load test, and the sample map fully revealed with its token as a player named `Token`. A new install starts with the sample map, revealed and with no tokens.

## Choices the owner may want to change
1. **Distances are the same in 2024 and 2014.** Both count a diagonal as 5 ft by default. The 2014 optional rule (5, 10, 5) is left out. Adding it means one more setting.
2. **New maps start black.** Safer, but it takes one extra step for maps with no secrets.
3. **Player tokens disappear in hidden areas**, and players cannot move into them. The DM reveals first or moves the token.
4. **Hidden areas follow squares**, not free shapes. Quicker and safer, but slanted walls show stepped edges.
5. **Follow copies panning only**, never zoom.
6. **Players see condition words** on every token they can see, monsters included.
7. **Any player can move any player token.** The mouse is shared, so the app cannot tell who holds it.
8. **Limits:** 30 MB, 12000 pixels on the longest side, 200 squares each way.
9. **Left out:** turning the map, straightening tilted scans, measuring around corners, exhaustion levels, a preview of the table on the DM page.
