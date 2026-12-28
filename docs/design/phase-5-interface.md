# Phase 5 interface design

Extends the [phase 1](phase-1-interface.md), [phase 2](phase-2-interface.md), [phase 3](phase-3-interface.md) and [phase 4](phase-4-interface.md) designs; anything not changed here stays. There is a third screen, the **player page** at `/play`. The DM page gains a **Phones** screen and a header button that appears when a phone is waiting. The table page gains the code for phones.

**The main idea.** A player scans, taps a name, and the DM taps **Approve**. After that the phone remembers who it is. On the phone nothing moves until the player presses **Move here**.

Nothing here has been tried on a real phone or projector. The sizes of the code at the table are calculated and need a table test.

## Assumptions
- A character is a player token. One phone plays one character, and one character has one phone.
- The DM approves each phone once. The approval is kept after a restart, for 180 days, or until removed.
- The DM can always move everything, and the table mouse keeps working. **Players can move their tokens** locks phones and the mouse together.
- The phone shows what the table may show: revealed squares, visible tokens and the turn. It shows the whole revealed map, also parts that are outside the table's view.
- Phones use plain HTTP, also when the DM uses HTTPS, because a certificate would have to be installed on each phone.
- A character set to **Hidden from players** is not offered to phones.

## Users and tasks
- **Player, at the start:** join without typing or installing.
- **Player, in play:** see whose turn it is, find their character, move it, read other tokens. One hand, often just after unlocking.
- **DM:** let the right people in while busy with something else, see who is connected, lock or take over, remove a phone.

## Flows
1. **First join:** DM opens Setup, **Phones**, **Show at table**. Player scans, taps **Kira**, waits. DM presses **1 asking**, then **Approve**. The phone shows the map. DM presses **Take down**.
2. **Come back** (locked phone, lost Wi-Fi, next week): open the page. It goes straight to the map. No tap, no approval.
3. **Move:** **Move**, tap a square, **Move here**.
4. **Wrong approval:** **Remove** in Phones.
5. **New phone, same character:** pick Kira (shown as on another phone). DM presses **Move here**. The old phone stops.
6. **Late player with no token:** DM adds it in Tokens. It appears on the phone's list by itself.
7. **Failures:** refused: wait 30 seconds, ask again. Old code: scan again. Table page off: phones still work. No table at all: the player scans the code on the DM page.

## The address in the code
`http://192.168.1.20:3000/play#K7QF2M9A`. The last part is a key, new at each start of the app, or when the DM presses **New code**. It is needed only to ask to join. A phone that the DM has approved needs no key, so an old tab or bookmark keeps working. After the key is accepted the page takes it out of the address bar.

## Player page

Portrait first, usable from 320 px wide. Dark theme of the DM page. No tabs and no menu.

### Before the map
Each is one centred block: a heading, a line, at most one button.

| State | Words | Button |
|---|---|---|
| Opening | `Connecting…` After 5 s: `Cannot reach the app. Check that your phone is on the same Wi-Fi as the DM.` | **Try now** (after 5 s) |
| Opened without a code, not approved | `Scan the code to join. Ask the DM to show it.` | |
| Old or wrong code | `This code is old or not right. Scan the code again.` | |
| Cookies blocked | `This browser blocks cookies, so it cannot remember you. Allow cookies for this page, then try again.` | **Try again** |
| Too many pages open | `Too many phones are connected. Ask the DM to close one.` It tries again by itself. | |
| Too many waiting | `Too many phones are waiting. Try again in a minute.` | **Try again** |
| Same phone, second tab | `The player page is open in another tab.` | **Use this tab** |

**Picking.** Heading `Who are you playing?` One button per character, at least 64 px high, with picture and name, in the order of the Tokens tab. A character that has a phone adds `On another phone`. Tapping a name asks at once. Below the list: `Not in the list? Ask the DM to add your character. It will appear here.`
- Loading: `Loading characters…`
- Empty: `No characters yet. Ask the DM to add yours. It will appear here.`
- Not sent: `Not sent. Try again.`
- The list holds only name and picture. No place, hit points, conditions or hidden characters. It changes while open. A row never moves under a finger that is pressing it.

**Waiting.** `Waiting for the DM.` `You asked to play Kira. You are Phone 47.` Button **Pick someone else**, which cancels the request. The page may be locked meanwhile; it shows the answer on return.
- Given to another phone: `Kira was given to someone else.` Then the list.
- The character was deleted or hidden: `Kira cannot be picked now. Ask the DM.` Then the list.

**Refused.** `The DM did not approve this.` `If that is a mistake, tell the DM. You can ask again in 30 seconds.` Button **Pick again**, off until then. The seconds count down and are announced only at the start and end.

**Removed.** `The DM removed this phone from Kira.` The same button and wait. The map goes at once.

A removed or refused phone may ask again after 30 seconds. One phone has one request at a time, so asking again and again adds nothing. There is no block list.

**Moved to another phone.** `Kira is now on another phone.` **Pick again**.

**Character deleted.** `Your character was removed from the game. Ask the DM.` **Pick again**.

**Approved.** The map opens, centred on the character. A line for 3 s: `You are playing Kira.`

**App restarted, or a new code made, while not approved.** `The code has changed. Scan the new one.`

**App restarted while approved.** Only the offline state, then the map again.

### The map screen
From the top:
1. **Header, 56 px:** picture, `Kira`, and a small **Change character** button.
2. **Turn line**, only when the table has turn words: `Goblin 1's turn`, `A monster's turn`, or a filled bar with an arrow and `Your turn`. A hidden creature's turn leaves the last words, as at the table.
3. **Map**, filling the rest. On its right edge: **Zoom in**, **Zoom out**, **Whole map**, **My character**, 44 px each.
4. **Action bar**: words and buttons on the left, the eight-arrow pad on the right. Its height stays the same as the words change, and grows only when they do not fit, as with text at 200%.

In landscape the bar is beside the map. On a tablet the layout is the same, with more map.

**Change character** asks `Stop playing Kira on this phone? The DM must approve your next one.` **Stay** (default) / **Stop playing**.

**Tokens** look as at the table (circle or cut square, label, conditions, `Bloodied` if the DM shows it, turn arrowheads), upright only. Your own has a double white and black ring and the word `You` under its name. When squares are smaller than 32 px, only your own label and the current turn's label show, and yours says just `You`. Tapping any token puts its name and conditions in the action bar: `Goblin 2: Prone, Bloodied.`

**View**
- It starts centred on your token with squares 44 px wide (about 8 across on a 360 px phone).
- Drag with one finger to pan. Pinch to zoom, from the whole map to 96 px squares.
- **My character** centres on your token at 44 px.
- If someone else moves your token out of view, the view follows it, also when that happened behind a handout or while your token was hidden. Otherwise the view stays where you put it.
- A new map at the table, or a changed grid, centres on your token again. If you have none there, the whole map shows.
- The DM's table position, scale and lock do not change the phone's view.

### Moving
1. **Start:** press **Move**, or tap your own token. A yellow and black outline appears on your squares.
2. **Choose:** tap a square, drag the outline, or use the arrows (labelled `Move Kira`). Nothing is sent. The bar says `4 squares, 20 ft.`
3. **Confirm:** **Move here** (main, 56 px). **Cancel** puts the outline away. Tapping your own token again also cancels.

- There is no undo. To go back, move again.
- One finger on the outline drags it; anywhere else pans. Two fingers always pan and zoom.
- The outline stays on the map. A large token stays wholly on it. The arrows keep it in view.
- Before a square is chosen: `Tap a square.` **Move here** is off.
- Not moving: the bar says `Tap Move, then a square.` and the arrows are labelled `Pan map`.
- Distance is counted as in Measure. It is not a limit. There are no path or speed checks.
- Sending: `Moving…`, the buttons off, the token already at the new square.

**Refused moves.** The token goes back and the outline stays on the chosen square.
- Hidden square or off the map: `Cannot move there. Ask the DM.`
- Locked: `The DM has turned off moves.`
- No answer or not saved: `Move not made. Try again.`
- Someone else moved your token while you were choosing: the outline goes and it says `Kira was moved. Press Move to choose again.`

Hidden squares are black and are not marked as refused beforehand.

### Other states of the map screen
| State | What shows | Move |
|---|---|---|
| Moves locked | `The DM has turned off moves.` in the bar | Off |
| Your character is not on the map, hidden from players, or in a hidden area | `Kira is not on the map right now. Ask the DM if that is wrong.` **My character** is off. One message for all reasons. | Off |
| Nothing revealed | Over the black map: `Nothing on this map is revealed yet.` | As above |
| Handout at the table | Map replaced by `The DM is showing something. Look at the table.` | Off |
| Table fit or load test | Map replaced by `The DM is setting up the table.` | Off |
| Map loading / failed | `Loading map…` / `The map did not load. Trying again.` | Off |
| Lost for under 1 s | Nothing changes | A move then fails |
| Lost | Map dimmed, `Reconnecting…` | Off, nothing queued |
| Lost for over 5 s more | `Not connected. Check the Wi-Fi. If it still fails, scan the code again.` **Try now** | Off |

- A handout covers phones too, because the DM may change the map or reveal squares behind it.
- A chosen but unsent square is dropped when the connection is lost.
- Waking the phone reconnects at once, with no message if it takes under 1 s.
- The code up at the table changes nothing on an approved phone. The map stays and the player can move.
- The page does not ask the phone to stay awake and says nothing about locking.

## DM page

### Header button
Only while a phone is waiting: a filled button at the right end of the header, phone icon and `1 asking` (`2 asking`). It is on every tab, on laptop and phone, takes no height from the map or the fight, and opens **Phones**.
- A new request is announced once: `Phone 47 asks to play Kira.`
- Nothing opens by itself, takes the focus or makes a sound.
- Repeated taps on a phone do not add requests. One phone has one request; a new choice replaces it.
- It is hidden during the grid steps and table fit. Requests wait.

### Phones screen
Opens from the header button, from **Setup** (a row like Table fit: **Phones**, then `2 playing`), or from a token's details. A bottom sheet on a phone and the panel's content on a laptop, as Hit points does.

From the top:
1. **Waiting**, only when there are any. Oldest first; new ones are added below, so rows do not move. Each: picture, `Kira`, `Phone 47, iPhone`, then **Approve** (main) and **Refuse**.
   - Character already on a phone: `Kira is on Phone 12 now.` The main button is **Move here**.
   - Two ask for one: `Phone 31 also asks for Kira.` Approving one answers the other with `Kira was given to someone else.`
   - Device words: `iPhone`, `iPad`, `Android`, `Computer`, or nothing.
2. **Playing**: rows `Kira · Phone 47` with `Connected` or `Asleep or away`, and **Remove**. Empty: `No phones yet. Show the code and ask the players to scan it.`
3. **Players can move their tokens**: the same switch as in Tokens. Below it `Phones can pick: Kira, Tom.`, and when some are left out `A new character is offered once players can see it on the map.` When nobody is offered and some are left out: `No character can be picked yet. Open the table page and reveal a character once.`
4. **Code for phones**:
   - The code, black on white with its quiet zone, at least 220 px.
   - `Scan with the phone's camera. The phone must be on the same Wi-Fi.`
   - **Show at table**, which becomes **Take down**.
   - With more than one network address: `Address 1 of 2.` **Try another address**. It changes the code here and at the table.
   - **New code** (small): `Make a new code? The old one stops working. Phones you approved keep playing.` **Keep** (default) / **New code**.

**Messages**
- Approve: `Phone 47 now plays Kira.`
- Refuse: `Phone 47 refused.`
- Remove asks `Remove Phone 47 from Kira? It cannot move Kira until you approve it again.` **Keep** (default) / **Remove**. Then `Phone 47 removed.`
- Answered on another DM device first: `This was already answered.`
- The request was cancelled meanwhile: `Phone 47 stopped asking.`
- Failed: `Not sent. Try again.`
- **Approve** and **Refuse** of a row that is new, or has moved to another place, take no press for 0.6 s, so a press cannot answer the wrong row. Only that row waits, and never **Remove**.

**States**
- Loading: `Loading phones…`
- Offline: the phase 1 notice. All buttons are off, nothing is queued.
- No network: instead of the code, `No Wi-Fi or network found. Phones cannot join. Connect to Wi-Fi, then start the app again.`
- Storage full: the phase 2 warning. The approval is not made.

**Taking over.** The DM moves any token as before. The phone's outline goes if the player was choosing. To stop a player moving it again, **Remove** the phone, or lock all moves.

### Tokens tab
- A player row with a phone has a phone icon, named `on a phone`.
- Player details adds a row under Note: **Phone**, `Phone 47, connected`, `Phone 47, asleep or away`, or `None`. It opens Phones.
- Deleting a player with a phone adds `Its phone stops playing.` to the question.
- Under **Shown to players** for a player: `When off, phones cannot pick this character.`

### While the code is at the table
The handout bar, with the same place and behaviour:
- `At the table: the code for phones. It covers the map.` **Take down**
- `The code will show when the table connects.` **Take down**

## Table display

### The code
- Black over the whole screen, like a handout. The map view does not move, so marker lines still match when it is taken down.
- **Two copies of the same code**, centred 20% and 80% of the way across, at mid-height. Each white square is one third of the screen's height, about 9 in on a 27 in deep picture, with a quiet zone of 4 modules inside it.
- A code scans from any side, so neither needs turning. Two copies mean that one is near every seat, and one still works if the other sits in the projector's glare or on a dark marker line.
- **Words** between them, twice, the upper one turned for the other long side:
  - `Scan to play` (64 px, bold)
  - `Use your phone's camera. Same Wi-Fi as the DM.` (40 px)
  - `Hold your phone to one side, so it does not shade the code.` (40 px)
- No address in text, no names.
- It lies flat to the screen, outside the table fit. Use pure black and white, error correction level Q, and at least 6 screen pixels per module.

### Words for a TV
A TV on a wall or stand is seen from one side, so turned copies are wrong there.
- **Setup**, below Table fit: the switch `Table text faces both sides`, on to begin with. Hint: `Turn this off for a TV on a wall or stand. Text then shows once, upright.`
- It works at any time, and the table changes at once. It belongs to the table, not the campaign, so a restore keeps it.
- **Off:** token labels, numbers, the measured distance and all messages show once, upright. The turn words stay at the bottom edge. A text handout uses the whole screen, clear of a video. The code's words show once, halfway up between the two codes, without the line about shading the code.
- The handout preview and `Too long to read` follow the switch.

### With other features
| Feature | What happens |
|---|---|
| Handout | Only one of the two is up. Showing one takes the other down. |
| Video | Stays in its corner. The codes and words do not reach the corners. |
| Fight | Turn words and arrowheads are not shown while the code is up. |
| Measurement | Not shown meanwhile. |
| Locked view | Show and Take down both work. |
| Table mouse | Nothing can be picked up. A held token goes back. |
| Table fit, load test | Take it down. **Show at table** is off: `Finish table fit first.` / `Not available during the load test.` |
| Restart, restore | The code is not up afterwards. |

**Taken down:** the map returns in one step. It never goes away by itself. **Start session** and `Reconnecting…` show over it, as over the map.

### Mouse moves only from the DM's table
Without this a phone can open `/table` and move every player token, which breaks the phase's goal.
- No table display can move tokens until the DM allows it, once. The choice is kept, also after a restart.
- Every table display has a two-digit number. One that is not allowed shows the map and, small at the bottom edge, `Screen 47: the mouse is off until the DM allows it.` A refused move says `This screen cannot move tokens.`
- While no connected table is allowed, the DM page's table banner says `Screen 47 is new. Its mouse cannot move tokens yet.` **Allow**. It asks `Allow screen 47? Check that the screen at your table shows 47.` **Not now** (default) / **Allow**.
- **Setup**, Screens has a row for each: `Screen 47: mouse can move tokens` / `Screen 47: mouse is off` with **Allow**. Only one is allowed at a time; allowing another replaces it. A DM who allows a test page on the laptop must then allow the screen at the table again.
- The table page's cookie must survive a restart. The Pi script's browser profile is kept, so it should.

## Accessibility (WCAG 2.2 AA)
- **Targets:** at least 44 px. Character buttons 64 px, **Move here** and **Approve** 56 px.
- **Reflow:** works at 320 px and with text at 200%. Words wrap, buttons stack, and the page scrolls on very low screens. The map keeps at least 200 px of height.
- **No gesture needed:** the pad moves the outline and pans, buttons zoom, **My character** centres. Every drag has a tap or button.
- **Zoom:** pinching on the map zooms the map. Elsewhere the browser's zoom still works.
- **Keyboard** (tablets and computers): header, map, tokens, zoom buttons, action bar. On the map, arrows pan, or move the outline while moving; Enter is **Move here**; Esc cancels; `+`, `-`, `0` zoom.
- **Focus:** each new screen focuses its heading. After **Move** it goes to the map; after **Move here** or **Cancel** to **Move**. On the DM page, after an answer it goes to the next waiting row, else the Phones heading.
- **Names:** `Play Kira`, `Play Tom, on another phone`, `Kira, you, column 12, row 7`, `Goblin 2, monster, Prone, column 14, row 7`, `Approve Phone 47 as Kira`, `Refuse Phone 47`, `Remove Phone 47 from Kira`, `1 asking: phones waiting to join`, `Allow the mouse of screen 47`. The code is `Code for phones to join`.
- **Announced politely:** approved, refused, removed, `Your turn.` and other turn words, the chosen square (`Column 14, row 7. 4 squares.`), moves and refusals, connection changes, and on the DM page new requests.
- `You`, `Your turn`, taken, connected and locked use words or icons, never colour alone.
- Reduced motion: no gliding tokens or animated centring.
- A player who cannot point a camera can be helped by the DM or another player scanning from the DM page on that phone.

## Data needed
**To a phone that is not approved** (with a valid key)
- Selectable characters: an opaque id, name, picture, and whether it has a phone. Its phone number, its own request and the answer. Nothing else: no map, turn or tokens.

**To an approved phone**
- What the table is told about the map, tokens, turn, `playersMayMove` and activity, built from named fields, with no table position, fit or sound.
- Its own character's name, picture and token id, or that it is not visible, without the reason.
- That a handout is up, never its content. In that state, and during fit or test, no tiles or tokens.
- Tile access only for revealed tiles of the table's map. Old addresses die on a hide, as now.
- A removed phone gets nothing further.

**To the DM page**
- Waiting requests (id, character, phone number, device word, since when) and approved phones (character, number, device word, connected).
- The code as a module grid, or the address to draw it from; how many network addresses; whether the code is up and its state at the table.
- Which connected table may take moves.

**To the table, only this**
- That the code is up, and its modules or address. Never who is waiting or playing.

**To accept**
- From a phone: join with the key; ask for a character; cancel; release; `token.move` for its own token only. The server takes the token from the approval, never from the message, and checks the lock, visibility, map edge and hidden squares with the same single refusal as the table. Nothing else.
- From the DM: approve, refuse, remove, new code, show and take down the code, change address, allow a table.

**Behaviour**
- A phone is known by its own HttpOnly cookie, separate from the DM's and giving no DM rights. Approvals and the allowed table are saved outside backups, so a restore keeps them. A phone whose character is gone after a restore picks again.
- Phone numbers are two digits, unique among known phones.
- Waiting requests are not saved, and drop after 10 minutes without a connection. At most 8 wait, one per network address.
- At most 24 player pages are connected at once; approved phones always get in.
- Limit key tries like join code tries, and moves per phone like table moves.
- Player pages must not take up the table's or the DM's connection allowance.
- The code uses the plain HTTP address of the best network, also with HTTPS on.
- A move from a phone shows everywhere within 250 ms. A phone that wakes shows the current map within 2 s on home Wi-Fi.
- Terminal: `A phone asks to join.`, at most a few lines a minute.
- README: joining, removing, deleting the saved approvals, and in **Who can see what**: anyone who sees the code can ask to join; phone traffic is not encrypted, so someone with the skill on your Wi-Fi could move a character.

## Worth offering later
Hit points on phones, dice, chat, handouts on phones, a buzz or sound on your turn, player notes, measuring on phones, two characters on one phone.
