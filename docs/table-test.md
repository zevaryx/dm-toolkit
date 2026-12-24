# Table test

Run this on your real table to close phase 1. Do the steps in order. If a step fails, write down what it asks for, then carry on if you can.

**Before you start**

- Set up the app and the Pi as the [README](../README.md) describes.
- Have ready: the laptop, an Android phone and an iPhone, a tape measure, a dry-erase marker, and internet access.
- Start the app with `npm start` and keep that window open.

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

- **Only the run without YouTube passes:** YouTube will play from the laptop in a later phase. No new hardware is needed.
- **Both fail:** check the Pi's cooling and Wi-Fi, and run again. If they still fail, report both results.
- **`Not finished`:** the test did not measure anything. Fix the reason shown (for example, no internet) and run it again.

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

Notes:
```
