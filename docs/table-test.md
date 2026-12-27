# Table test

Run this on your real table. Steps 1 to 7 close phase 1, steps 8 to 12 try phase 2, steps 13 to 20 try phase 3 (sound), and steps 21 to 27 try phase 4 (fights, handouts and notes). Do the steps in order. If a step fails, write down what it asks for, then carry on if you can.

**Before you start**

- Set up the app and the Pi as the [README](../README.md) describes.
- Have ready: the laptop, an Android phone and an iPhone, a tape measure, a dry-erase marker, and internet access.
- Start the app with `npm start` and keep that window open.
- Steps 2 to 6 need a token. If the map has none, open **Tokens** on the DM page and add a player.
- For steps 8 to 12, also have a mouse on the table computer, and a large map picture on the laptop and on a phone.
- For steps 13 to 20, also have internet access, a YouTube link added on the **Sound** tab (**Add sound**), and the speakers you play with, if you use any.
- For steps 21 to 27, also have a revealed map at the table with two players and two monsters on it, and a YouTube link added on the **Sound** tab.

## 1. Laptop and phones open the app

**Do:** On the laptop, open `http://localhost:3000` and join with the code. On the Android phone and on the iPhone, open the phone address the app printed and join.

**Expect:** All three show the map and `Connected`. No browser shows a security warning.

**If it fails, write down:** which device and browser, the exact words on screen, and the address you typed. For a warning on the iPhone, see [HTTPS](../README.md#optional-https) and try again.

## 2. The Pi opens the table page by itself

**Do:** Shut the Pi down, then switch it on. Do not touch its keyboard or mouse. When the page appears, go to **Setup** on the DM page. Untick **Include YouTube video**, press **Start test**, listen at the table, then press **Stop test**.

**Expect:** The map and token appear full screen, with no **Start session** button. **Setup** shows `Table display: ready`. During the test you hear a quiet pulsing tone from the projector. (The result then says `Not finished: you stopped it`. That is correct.)

**If it fails, write down:** what the projector shows (desktop, password prompt, **Start session**, or a message), whether there was sound, and the contents of `~/.config/dm-toolkit-kiosk/kiosk.log` on the Pi.

## 3. Prepare the projector and fit the table

**Do:**

1. On the projector, turn its own keystone correction off, turn overscan off, and set its native resolution.
2. On the DM page, open **Setup** and press **Table fit**. Follow the three steps.
3. At step 3, measure 10 squares across and 10 squares down, at the centre and near each of the four corners.
4. Press **Save**.

**Expect:** Every measurement is 10 in, within 1/8 in. After saving you see `Table fit saved.`

**If it fails, write down:** each wrong measurement with its place (centre, or which corner) and direction (across or down), the projector model and resolution, and any message.

## 4. Move the token

**Do:** Move the token several times from the laptop, then from a phone. Try dragging, tapping and the arrow buttons.

**Expect:** The token on the table moves immediately, to the same square. With a drag, it moves when you let go.

**If it fails, write down:** which device, which way of moving, and roughly how long the delay was.

## 5. Wi-Fi drop

**Do:** Cut the Pi's Wi-Fi for 15 seconds, then turn it back on. While it is off, move the token from the laptop.

> **Warning:** turning the Pi's Wi-Fi off over SSH (remote login) also cuts your SSH connection, and you cannot turn it back on from there. Do it by the router (block the Pi, then unblock it), or at the Pi with its own keyboard.

**Expect:** While the Wi-Fi is off, the table keeps its picture and shows a dashed amber frame and `Reconnecting…`. Within about 10 seconds of the Wi-Fi returning, the frame goes and the token is in its new place. Nobody refreshes the page.

**If it fails, write down:** how you cut the Wi-Fi, what the table showed, how many seconds recovery took, and whether you had to refresh or restart anything.

## 6. Sleeping phone

**Do:** Lock the phone for a minute. While it is locked, move the token from the laptop. Unlock the phone and return to the app. Do this on both phones.

**Expect:** The phone shows the token's new place and `Connected` almost at once. It does not ask for the code and you do not refresh.

**If it fails, write down:** which phone and browser, what it showed, and how long it took to recover.

## 7. Load test

The test plays a large map, sound and a YouTube video for 2 minutes.

**Do:**

1. On the DM page, open **Setup**. Under **Load test**, leave **Include YouTube video** ticked and press **Start test**.
2. Watch and listen at the table.
3. When asked `Did the video and sound play smoothly?`, answer **Yes** or **No**.

**Expect:** `Pass. The table display can handle it.` A pass means an average of at least 30 frames per second (pictures drawn each second), no second below 24, no stops to load, and your **Yes**. The first 10 seconds do not count.

**If it fails, write down:** the whole result, including the **average** and **lowest** numbers.

**Then, only if it failed:** untick **Include YouTube video** and run the test again. Write down the average and lowest numbers for this run too.

- **Only the run without YouTube passes:** leave **Show on the table** unticked for your videos, so that they play on your laptop. Connect the laptop to your speakers. No new computer is needed.
- **Both fail:** check the Pi's cooling and Wi-Fi, and run again. If they still fail, report both results.
- **`Not finished`:** the test did not measure anything. Fix the reason shown (for example, no internet) and run it again.

## 8. Marker lines stay aligned

**Do:** With a revealed map at the table at 1 inch squares, trace a few square edges on the table with the marker. Choose **Table**, move the table view several squares away, then move it back. Then press **Lock table view** and try to move the view and change the scale. Do table steps from the laptop and from a phone.

**Expect:** After moving back, the squares are on your marker lines, within 1/8 in. While locked, the controls are off, the map does not move and the DM page shows `Table locked`.

**If it fails, write down:** how far off and in which direction, and what you pressed.

## 9. Labels from every side

**Do:** Show a few player and monster tokens on a light and a dark part of a map. Give two monsters labels and one a condition. Look from each side of the table where a player would sit.

**Expect:** Every player can read the labels and tell the tokens apart. Each label appears twice, facing opposite ways.

**If it fails, write down:** which side, which token, the scale, and what was hard to read.

## 10. A player moves a token

**Do:** Ask a player to move their token with the table's mouse, once by two clicks and once by dragging. Let a second player do the same.

**Expect:** They can find the pointer and pick up the token without help. It moves at once, and the DM page shows the new place.

**If it fails, write down:** what they tried, what the table showed, and any message.

## 11. A large map at 1/4 scale

**Do:** Upload a large map (up to 200 x 200 squares) and set its grid. Press **Select all** in **Areas** and reveal it, then show it at the table. In **Table**, set the scale to `1 square = 1/4 inch`. Move the view, hide and reveal a room, and move a token.

**Expect:** Moves and hides appear within about a quarter of a second, and reveals and view changes within about a second. The page does not freeze or reload.

**If it fails, write down:** the picture's size in pixels and squares, what was slow and for how long, and the table computer.

## 12. Upload from a phone

**Do:** On a phone, open **Maps**, press **Add map**, then **Upload a picture**. Choose a photo or map picture, press **Upload**, set the grid and press **Save**. Do this on both phones.

**Expect:** The percentage goes up, then the grid steps open. The picture is the right way up, and the table does not change.

**If it fails, write down:** which phone and browser, the file type and size, and the exact message.

## 13. Music, ambience and an effect together

**Do:** On a phone, open **Sound**. Play a piece of music, then an ambience sound, then tap a quick effect. Change each of the three volumes.

**Expect:** You hear all three from the table at once. Each volume changes only its own group.

**If it fails, write down:** which sounds, what you heard, and any message.

## 14. The phone locks and sound goes on

**Do:** With music and ambience playing at the table, lock the phone for two minutes. Then unlock it. Do this on both phones.

**Expect:** The sound goes on without a break. The phone shows what is playing.

**If it fails, write down:** which phone, what stopped and when, and what the phone showed.

## 15. An effect feels instant

**Do:** Tap several quick effects from a phone, each a few times, while music plays.

**Expect:** Each sound starts as you tap, with no delay you notice. The very first play of an effect may be a little later.

**If it fails, write down:** which effect, roughly how long the delay was, and whether it was the first play.

## 16. YouTube from the laptop, then at the table

**Do:**

1. Open the DM page on the laptop, in a wide window, and connect the laptop to your speakers. **Show on the table** must be unticked for your video (check under **Edit**).
2. On a phone, play some ambience, then your YouTube video. If the phone says `YouTube needs a tap on your laptop.`, press **Turn on sound** on the laptop, then tap the video again. Listen for one minute.
3. In the video's row under **Playing**, tick **Show on the table**. Watch and listen at the table for five minutes.

**Expect:** At first the video plays on the laptop, the table shows no video, and the ambience comes from the table. After the tick, the video plays at the table from about the same place, smoothly and with sound.

**If it fails, write down:** whether the video was black, stuttered or silent, after how long, any message, and whether ads appeared. Note the laptop and the table separately.

## 17. The small video's corner

**Do:** With the video still playing at the table, press **Move video** four times and look at the table each time. Leave it in the corner you like best.

**Expect:** The video moves to the next corner without starting again. It is all on the table, and the DM's map shows where it is with an outline marked `Video`.

**If it fails, write down:** which corner, what was cut off or covered, and whether the video restarted. Then press **Stop all**.

## 18. Sound through the projector or speakers

**Do:** Press **Stop all**, then untick **Show on the table** for your video (under **Edit**). Play music, ambience and effects at the volume you would play with. Then play the video, which comes from the laptop. Sit where each player sits.

**Expect:** Everyone can hear it and still talk over it. There is no crackle, and the sound comes from the projector or speakers you chose.

**If it fails, write down:** the projector or speakers, how they and the laptop are connected, and what was wrong.

## 19. Wi-Fi drop with sound

**Do:** With music and ambience playing at the table, cut the Pi's Wi-Fi for 15 seconds, then turn it back on. Then cut it for 90 seconds. See the warning in step 5 about how to cut it.

**Expect:** In the short cut, the sound goes on without a break. In the long cut, it fades out after about a minute, and fades in again after the Wi-Fi returns.

**If it fails, write down:** which cut, what you heard and when, and whether you had to press anything.

## 20. Listen to the starter sounds

Nobody has yet judged by ear whether these are good enough.

**Do:** Play each of the 27 starter sounds at the table. Let each piece of music and each ambience loop run long enough to hear it start over. The longest piece is about 4 minutes.

**Expect:** Every sound fits its name, sounds clean, is about as loud as the others, and loops without an obvious jump.

**If it fails, write down:** the name of each sound to replace or change, and why.

## 21. A fight run from the phone

**Do:** Use only a phone. Show both monsters to players. Open **Initiative**, press **New fight**, type the players' totals, press **Make the order**, then **Start round 1**. Go through two rounds with **Next turn**, from the **Initiative** and **Map** tabs. Give a monster hit points with **Set maximum**, then use **Damage**, **Heal** and **Undo**. Use **Several tokens** with one **Half**.

**Expect:** You can do it all one-handed without losing your place. The table shows each new turn at once, and never shows a hit point number.

**If it fails, write down:** which phone, the step, what you pressed and what happened.

## 22. The turn words and arrowheads from all sides

**Do:** With the fight running, sit where each player sits. Look at the turn words and the four arrowheads. Try a token on a light and a dark part of the map, and at 1 inch and at smaller squares.

**Expect:** From every seat you can tell whose turn it is and which token it is. You can read the words at one of the two long edges.

**If it fails, write down:** which seat, the scale, and what was hard to see or read.

## 23. A hidden creature's turn

**Do:** End any fight. Hide one monster. Start a new fight with that monster ticked, and type numbers so that its turn comes between two others. Press **Next turn** to reach it and watch the table. Press **Next turn** again.

**Expect:** On the hidden monster's turn, nothing at the table changes. The last turn stays, and your list says the table still shows it. The next press moves the mark as usual. Nobody watching the table can tell that a turn was there.

**If it fails, write down:** what changed at the table, and when.

## 24. A text handout from both long sides

**Do:** In **Maps**, choose **Handouts**, add a **Text** handout of a few sentences and press **Show at table**. Read it from each long side, then from each short end. Try a second one close to the 600 character limit.

**Expect:** Everyone on a long side reads it the right way up without leaning in. Take note of how it reads from the short ends.

**If it fails, write down:** which seat, how long the text was, and what was hard to read.

## 25. A photo from a phone

**Do:** On each phone, add a picture handout with **Take a photo**. Take one with the phone upright and one with it on its side. Show each at the table and press **Turn**.

**Expect:** The photo appears the right way up, whole, within about a second. **Turn** moves it a quarter turn. **Take down** brings the map back at once.

**If it fails, write down:** which phone, how you held it, what the table showed and any message.

## 26. A handout with a YouTube video up

**Do:** Play your video with **Show on the table** ticked. Show a text handout, then a picture handout. Press **Move video** four times for each. Watch for a few minutes.

**Expect:** The video keeps playing and never covers the handout. Both stay readable in every corner.

**If it fails, write down:** which handout and corner, what was covered or too small, and whether the video stuttered.

## 27. Notes from two devices

**Do:** Open the same token's note on the laptop and on a phone. Type on one and wait for `Saved.` Then type on both at nearly the same time.

**Expect:** The other device shows the first change. After typing on both, one device says `This note was changed on another device.` **Use that one** and **Keep mine** each do what they say. No note reaches the table.

**If it fails, write down:** which device, what you typed, what each showed and what was lost.

## Results

Copy this and fill it in.

```
Date:
Projector model and resolution:
Pi model:
Laptop system:
Android phone and browser:
iPhone and browser:

1. Laptop and phones, no warning:    pass / fail -
2. Pi starts by itself, with sound:  pass / fail -
3. Table fit, 10 in within 1/8 in:   pass / fail -
   across/down at centre:            
   across/down at corners 1 2 3 4:   
4. Token looks immediate:            pass / fail -
5. Wi-Fi drop, seconds to recover:   pass / fail -
6. Phone wakes:                      pass / fail -
7. Load test with YouTube:           pass / fail - average    lowest
   Load test without YouTube:        pass / fail / not needed - average    lowest
8. Marker lines stay aligned:        pass / fail -
9. Labels readable from all sides:   pass / fail -
10. Player moves with the mouse:     pass / fail -
11. Large map at 1/4 scale:          pass / fail -
12. Upload from a phone:             pass / fail - Android    iPhone
13. Music, ambience, effect at once: pass / fail -
14. Phone locks, sound goes on:      pass / fail - Android    iPhone
15. Effect feels instant:            pass / fail -
16. YouTube from the laptop:         pass / fail -
    YouTube at the table, 5 minutes: pass / fail -
17. Small video's corner:            pass / fail - corner you chose
18. Projector or speaker sound:      pass / fail -
19. Wi-Fi drop with sound:           pass / fail -
20. Starter sounds good enough:      yes / no - which to change
21. Fight run from the phone:        pass / fail -
22. Turn words and arrowheads:       pass / fail - seat
23. Hidden creature's turn:          pass / fail -
24. Text handout from long sides:    pass / fail -
    from the short ends:             
25. Photo from a phone:              pass / fail - Android    iPhone
26. Handout with a video up:         pass / fail -
27. Notes from two devices:          pass / fail -

Notes:
```
