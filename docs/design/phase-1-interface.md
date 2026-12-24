# Phase 1 interface design

One DM page at `/` (same content on laptop and phone), one table page at `/table` with no menus. Plain http by default. `/table` needs no code and receives only player-safe data. One bundled sample map (no user maps until phase 2). One token, snapping to squares. Each map square shows as 1 inch, centred. No grid is added over the map in play.

## Terminal
```
D&D DM Toolkit is running.

DM screen (laptop, this computer):  http://localhost:3000
DM screen (phone, same Wi-Fi):      http://192.168.1.20:3000
Table display (projector):          http://192.168.1.20:3000/table

Join code: 482 913

Keep this window open. Press Ctrl+C to stop.
```
Then one line per event: `Table display connected.`, `DM screen connected.`, `Wrong join code from 192.168.1.31.`
- Flags `--port`/`-p`, `--cert`, `--key`, `--help`/`-h`, `--version`/`-v`. Errors to stderr, non-zero exit.
- No network: `No Wi-Fi or network found. Only this computer can connect. Connect to Wi-Fi, then start the app again.`
- Several addresses: `If phones cannot connect, try: http://…`
- Port busy: `Port 3000 is already in use. The app may already be open in another window. Close it, or start with --port 3001.`
- Windows only, under the addresses: `If Windows asks, allow access on private networks.`

## Join (DM)
Heading **Join as DM**. Text `Enter the 6-digit code shown in the window where you started the app.` Field **Join code** (numeric keypad; paste and spaces allowed), checkbox **Remember this device** (ticked), button **Join**. Enter submits.
- Checking: button `Joining…`, disabled. Wrong: `That code is not right. Check the app window and try again.` focus stays, text selected. Short: `Enter all 6 digits.`
- Too many (5 in a minute): `Too many tries. Wait 60 seconds.` with visible countdown, announced once at start and end.
- Unreachable: `Cannot reach the app. Check that it is running and this device is on the same Wi-Fi.`
- Remembered: skips to the map. Expired: `This device needs the code again.`
- New code at each start. Remembered devices stay signed in across restarts.

## DM screen
Laptop (>=900 px): header, map filling the left, 320 px right panel **Setup**. Phone: header, map, move pad, bottom tabs **Map** and **Setup**; landscape puts the pad beside the map. Later features become panel sections / tabs (do not build).
- **Sign out this device** that fails shows `Not sent. Try again.` under the button.
- Header: connection status, icon plus words: `Connected`, `Reconnecting…`, or `Not connected` with **Try now**.
- Setup: **Screens** list, **Join code 482 913**, **Table fit** (`Done`/`Not done`), **Load test**, **Sign out this device**.
- Screens list: `DM (this device)`, `DM (another device)`, `Table display: ready`, `Table display: waiting for Start session`. None: `Table display: not connected. On the table computer, open http://192.168.1.20:3000/table`. Two tables: fit and load test disabled, `Two table displays are open. Close one.`
### Moving the token
- Drag: grab area at least 44 px. Label above the finger `Column 12, row 7`. Dropping off the map or Esc cancels.
- Tap the token (ring, `Token selected. Tap a square.` in the header, so no square is covered), then tap a square. A tap inside the visible ring, or inside the token's own square where that is larger, cancels. A tap elsewhere in the selected token's grab area moves it to the tapped square. Deselects after the move. Esc also cancels.
- Keyboard: Tab to token; arrows 1 square, Shift+arrows 5. Enter/Space selects. Focus is a black and white ring (the selected ring is yellow).
- Move pad: eight 48 px arrow buttons on phone and laptop. At a map edge a diagonal slides along the edge.
- Do not disable browser pinch zoom; suppress scrolling only on the token.
### States
- `Loading map…`; `The map did not load.` **Try again**.
- Sending: token moves at once; dashed outline after 1 s unconfirmed. Rejected/lost: returns, `Move not sent. Try again.`
- Disconnected: map dimmed, moves disabled, `Not connected. Trying again.` Moves are never queued.
- Phone wakes: reconnect at once and fetch current state; show nothing if under 1 s.
- Table missing: banner `Table display is not connected. Players cannot see moves.` The table banner is also announced when it changes.
- `This map is bigger than the table. Edges are cut off.`

## Table display
Black background, white text, at least 64 px, shown at the top and, rotated 180 degrees, at the bottom. Cursor hides after 3 s still.
- First open: large **Start session** button (mouse, Enter, Space), `Press once to turn on sound.` Skipped if sound is already allowed.
- No server: `Waiting for the DM's computer…`, retries forever. Loading: `Loading map…`. Connected: map and token only.
- Map failed: `Map could not load. Check the DM screen.` Retries.
- Connection lost: keep the last picture; after 3 s a dashed amber frame at the edge of the light and `Reconnecting…` in the dark margin beside the map (small edge tabs at most 0.75 in deep if no margin). Back: remove silently.

## Table fit
Steps, fine adjustment, Save and Cancel are on the DM page (phone in hand). The table mouse can move corners on the projection only while the DM has fit open.
**Step 1 of 3, "Mark the table"**: `With a tape measure and dry-erase marker, mark the 4 corners of a rectangle in the middle of the table.` Fields **Width (inches)** 44, **Height (inches)** 24, with the hint `Use decimals, for example 10.25.` (also under the two measure fields of step 3). Live hint `Check it is square: both diagonals should measure 50 1/8 in.` **Next**, **Cancel**. Error `Enter a size between 10 and 100 inches.`
**Step 2, "Put each corner on its mark"**: table shows a numbered outline (1 top left, clockwise), an edge labelled `TOP`, crosshairs with open centres (the outline stops 0.5 in short of each corner, so nothing lights the pen mark). Mouse: click a corner to pick up, click to drop. DM page: buttons **Corner 1**..**4**, move pad, **Step: Fine / Coarse** (1 or 20 projector pixels), holding repeats. Keys on either page: 1-4 select, arrows fine, Shift+arrows coarse. `Up means toward the edge marked TOP.` Selected corner thicker, boxed, labelled. **Back**, **Reset corners** (`Reset all 4 corners?` **Keep** default / **Reset**), **Next**, **Cancel**. Errors: `Corners cannot cross.`; `The projector cannot reach farther. Go back and use a smaller rectangle.`
**Step 3, "Check with a ruler"**: table shows a 1-inch grid over all the light, numbered columns and rows, and 10-inch rulers with quarter-inch ticks, horizontal and vertical, at the centre and near each corner. `Measure 10 squares across and down, at the centre and each corner. Each should be 10 in, within 1/8 in.` **Squares measure wrong?** opens **10 squares across measure**, **10 squares down measure**, **Adjust** (app rescales, then shows `Adjusted. Measure again.` under the button until the next input). `If only one corner is wrong, go back and check that corner and its mark.` **Save**, **Back**, **Cancel**.
Nothing kept until Save. `Table fit saved.` (under the header, so a phone shows it on either tab) / `Could not save. Your changes are still here. Try again.` Cancel asks `Discard changes?` (**Keep editing** default / **Discard**), restores the old fit. Draft lives on the server so a sleeping phone resumes the same step. Table drops: `Table display disconnected. Waiting…`, controls disabled. If the DM device itself is offline it says `Not connected. Trying again.` instead. Resolution changed later: `The table screen size changed. Do table fit again.`

## Load test
DM panel: `Plays a large map, sound and a YouTube video together for 2 minutes. Watch and listen at the table.` Checkbox **Include YouTube video** (ticked), field **YouTube link** (prefilled, disabled when unticked), **Start test**. With the box unticked the text reads `Plays a large map and sound together for 2 minutes.` and the question reads `Did the picture and sound play smoothly?` Fit and test cannot run together. Disabled with `Connect the table display first.` or `Press Start session on the table first.` Bad link: `That is not a YouTube video link.` Table open in a browser that is signed in as DM: `The table page is open in a browser that is signed in as DM. Open it in a private window or another browser to test with YouTube.`
Table: large test map with a continuously moving marker, sound, official player fully visible at 480 x 270, never covered, and a large `32 frames per second`, `Load test 1:12 left`.
DM during: countdown, current fps, **Stop test**. Finish or stop restores the map. When the question appears, and after the answer, the Load test section is brought into view (on a phone, the Setup tab) and its heading takes focus. A failed **Yes**/**No** shows `Not sent. Try again.` under the buttons.
Result: first `Did the video and sound play smoothly?` **Yes**/**No**. Ignore the first 10 s.
- `Pass. The table display can handle it.`: average >=30, lowest second >=24, no video stalls, answer Yes.
- `Fail. The table display struggled:` plus reasons (`picture was slow`, `video stopped to load 3 times`, `you saw or heard stutter`), then `Check its cooling and Wi-Fi, then run it again.`
- `Not finished:` `video could not load (is there internet?)` / `sound did not play` / `table disconnected` / `a second table display connected` / `you stopped it`.
If the video was included and the test failed, add: `Run it again without YouTube. If that passes, play YouTube from your own computer instead.` Show average and lowest and whether YouTube was included; keep the last result with its date, above the start form.

## Accessibility (WCAG 2.2 AA)
DM theme about #121212 background, #E8E8E8 text, control borders >=3:1, 2 px focus ring, no colour-only states. Controls >=44 px. Token's accessible name `Token, column 12, row 7`. Polite live region for moves, connection changes and results, not every countdown second. Dialogs trap focus, Esc is the safe choice, focus returns. New fit steps focus their heading. Reduced motion removes token glide (otherwise <=100 ms).
