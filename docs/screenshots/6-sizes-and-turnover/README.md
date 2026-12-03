# Era 6: Sizes and turning over

*Screenshots from 29 Nov 2026, commit `add7ed4`. Kept as a record of this version; the app has changed since. [All eras](../../screenshots.md)*

The live app at https://crazyblackstone.github.io/assemblyassist/, captured in Chromium at 1600×950 (phone shots at iPhone 13 size).

How these were made:
- **Board:** the bundled demo project, an ATtiny85 blinker with 23 parts.
  - Chip parts from 0402 to 1206, with 100 nF in both 0402 and 0603.
  - Three small parts on the back.
  - Gerbers for both sides and an IPC-D-356 netlist.
  - The 3D view renders in software here; a laptop's GPU is smoother.
- **Camera:** a second browser acts as the phone and is paired with the laptop through the real pairing server. Its "camera" is a picture of the demo board's front, rendered from the demo Gerbers and tilted 4°.
- **AI:** no key is configured, so AI results are simulated and labeled **SIM**. With a key they show **AI**, and real verdicts and costs.
- **Voice:** a scripted recognizer stands in for the microphone.

### Workspace

![Projects](01-workspace.webp)

### Setup

![Setup](02-setup.webp)

- **Board:** Gerbers, Placement, Bill of Materials and **Netlist (IPC-D-356)**. When some parts have packages the app can't size from their names, the netlist row asks for the file and names those parts.
- **Build Order:** the back comes first here, because it only has small parts and the front has tall headers. **Front First** swaps the sides.

![Picking a back-side part](02b-setup-pick-back-part.webp)

Tapping a part in the list turns the preview to its side and zooms to it: here C9, on the back.

### Build

![Waiting for the phone](03-build-waiting-for-phone.webp)

![Phone connect](04-phone-connect.webp) ![Phone streaming](05-phone-streaming.webp)

![Building the back](06-build-back.webp)

**Panel 1** shows:
- C9's size as **0402** with its dimensions.
- A warning that 100 nF also comes in 0603 on this board (C5, C6), so take the right reel.
- The board's chip sizes drawn to scale, with 0402 highlighted.
- A close-up of the real board around the part, with a scale bar.
- **Back / Skip / Placed**.

**Panel 2** follows C9 on the back of the board.

![Turning over](06b-turning-over.webp)

When the build reaches the other side (or on "do the front first", or the turn-over button), the board turns over in panel 2 about its own axis. Left and right swap as on a real board. Frames from a recording: the back, halfway, edge-on, the front.

![The front](06c-build-front.webp)

U1, a SOIC-8. The amber dot beside the pin-1 corner is in the same place in both panels: line the part's dot up with it. Panel 1 says "Pin 1 top-left".

![A small part](06d-small-part.webp)

C3 is an 0402 on the front. The view frames it with its neighbours so it is as readable as the chip.

![Turned view](06e-view-turned.webp)

The board view turned 90° to match the bench: panel 1's close-up and the direction in words turn with it.

![Zoomed board](06f-board-zoom.webp)

Scroll or pinch to zoom, drag to pan, double-tap a part to zoom on it. The buttons are zoom in, zoom out, whole board, follow the current part, and turn the board over; the button at the bottom right turns the view 90°.

### Camera calibration

![Calibration](07-calibrate.webp)

Tap the two highlighted parts on the video. From then on, every check crops its part automatically, at a known scale.

### Check after each placement

![No problem](08-check-no-problem.webp)

After **Placed**, the video blurs and the cropped part appears with orientation and solder verdicts. The model is told the part's expected size in pixels, and any other size the same value comes in, so it can flag a part from the wrong reel. The user still confirms with **Looks Good** or **✕**.

![Flipped](09-check-flipped.webp)

![Can't tell](10-check-cant-tell.webp)

### Voice

![Voice command](11-voice-command.webp)

![Voice assistant](12-voice-assistant.webp)

### Reordering

![Order drawer](13-order-drawer.webp)

![Board tilted](13b-board-tilted.webp)

### Done: review every part

![Review running](14-review-running.webp)

![Review finished](15-review-done.webp)

### Cost and failure log

![Log](16-log.webp)

### Phone-only mode

![Phone-only build](17-phone-only-build.webp)

### Dark appearance

![Dark](18-dark.webp)
