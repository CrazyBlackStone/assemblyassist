# Assembly Assist: screenshots

Screenshots are kept for every version ("era") of the app, newest first. Each era has its own folder under [`screenshots/`](screenshots/) and is never overwritten: a new look gets a new folder and a new row here.

| Era | Date | What changed | Screenshots |
| --- | --- | --- | --- |
| **6. Sizes and turning over** (current) | 29 Nov 2026 | <ul><li>Package sizes everywhere, with a warning when a value comes in two sizes.</li><li>Real pads from the paste layer or netlist, and pin 1 from the netlist.</li><li>Panel 1 is a close-up of the real board that turns with panel 2.</li><li>The board turns over by itself; the view follows the current part.</li><li>Labelled Back / Skip / Placed.</li></ul> | [below](#era-6-sizes-and-turning-over-current) |
| 5. Minimal glass | 24 Nov 2026 | Glass panels in greys over a neutral field, one ink colour for actions; colour only for meaning. Light by default. | [5-minimal-glass](screenshots/5-minimal-glass/README.md) |
| 4. Liquid Glass in colour | 24 Nov 2026 | Light glass over a pastel colour field, blue accent, coloured icons. Replaced the same day. | [4-liquid-glass-colour](screenshots/4-liquid-glass-colour/README.md) |
| 3. 3D board, dark glass | 24 Nov 2026 | Dark glass; 3D board with real part sizes, zoom, front and back. | [3-3d-board](screenshots/3-3d-board/README.md) |
| 2. Workspace redesign | 24 Nov 2026 | Projects workspace, three build panels, voice bar, Done review; 2D board. | [2-workspace-redesign](screenshots/2-workspace-redesign/README.md) |
| 1. First version | 23 Nov 2026 | Single build page with blocks, tray mode, checkpoints and an AI keys screen. | [1-first-version](screenshots/1-first-version/README.md) |

<table><tr>
<td><a href="screenshots/5-minimal-glass/README.md"><img src="screenshots/5-minimal-glass/06-build.webp" alt="Era 5" width="180"></a><br>Era 5</td>
<td><a href="screenshots/4-liquid-glass-colour/README.md"><img src="screenshots/4-liquid-glass-colour/03-build.webp" alt="Era 4" width="180"></a><br>Era 4</td>
<td><a href="screenshots/3-3d-board/README.md"><img src="screenshots/3-3d-board/06-build.webp" alt="Era 3" width="180"></a><br>Era 3</td>
<td><a href="screenshots/2-workspace-redesign/README.md"><img src="screenshots/2-workspace-redesign/06-build.webp" alt="Era 2" width="180"></a><br>Era 2</td>
<td><a href="screenshots/1-first-version/README.md"><img src="screenshots/1-first-version/02-build-polarized-part.png" alt="Era 1" width="180"></a><br>Era 1</td>
</tr></table>

## Era 6: Sizes and turning over (current)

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

![Projects](screenshots/6-sizes-and-turnover/01-workspace.webp)

### Setup

![Setup](screenshots/6-sizes-and-turnover/02-setup.webp)

- **Board:** Gerbers, Placement, Bill of Materials and **Netlist (IPC-D-356)**. When some parts have packages the app can't size from their names, the netlist row asks for the file and names those parts.
- **Build Order:** the back comes first here, because it only has small parts and the front has tall headers. **Front First** swaps the sides.

![Picking a back-side part](screenshots/6-sizes-and-turnover/02b-setup-pick-back-part.webp)

Tapping a part in the list turns the preview to its side and zooms to it: here C9, on the back.

### Build

![Waiting for the phone](screenshots/6-sizes-and-turnover/03-build-waiting-for-phone.webp)

![Phone connect](screenshots/6-sizes-and-turnover/04-phone-connect.webp) ![Phone streaming](screenshots/6-sizes-and-turnover/05-phone-streaming.webp)

![Building the back](screenshots/6-sizes-and-turnover/06-build-back.webp)

**Panel 1** shows:
- C9's size as **0402** with its dimensions.
- A warning that 100 nF also comes in 0603 on this board (C5, C6), so take the right reel.
- The board's chip sizes drawn to scale, with 0402 highlighted.
- A close-up of the real board around the part, with a scale bar.
- **Back / Skip / Placed**.

**Panel 2** follows C9 on the back of the board.

![Turning over](screenshots/6-sizes-and-turnover/06b-turning-over.webp)

When the build reaches the other side (or on "do the front first", or the turn-over button), the board turns over in panel 2 about its own axis. Left and right swap as on a real board. Frames from a recording: the back, halfway, edge-on, the front.

![The front](screenshots/6-sizes-and-turnover/06c-build-front.webp)

U1, a SOIC-8. The amber dot beside the pin-1 corner is in the same place in both panels: line the part's dot up with it. Panel 1 says "Pin 1 top-left".

![A small part](screenshots/6-sizes-and-turnover/06d-small-part.webp)

C3 is an 0402 on the front. The view frames it with its neighbours so it is as readable as the chip.

![Turned view](screenshots/6-sizes-and-turnover/06e-view-turned.webp)

The board view turned 90° to match the bench: panel 1's close-up and the direction in words turn with it.

![Zoomed board](screenshots/6-sizes-and-turnover/06f-board-zoom.webp)

Scroll or pinch to zoom, drag to pan, double-tap a part to zoom on it. The buttons are zoom in, zoom out, whole board, follow the current part, and turn the board over; the button at the bottom right turns the view 90°.

### Camera calibration

![Calibration](screenshots/6-sizes-and-turnover/07-calibrate.webp)

Tap the two highlighted parts on the video. From then on, every check crops its part automatically, at a known scale.

### Check after each placement

![No problem](screenshots/6-sizes-and-turnover/08-check-no-problem.webp)

After **Placed**, the video blurs and the cropped part appears with orientation and solder verdicts. The model is told the part's expected size in pixels, and any other size the same value comes in, so it can flag a part from the wrong reel. The user still confirms with **Looks Good** or **✕**.

![Flipped](screenshots/6-sizes-and-turnover/09-check-flipped.webp)

![Can't tell](screenshots/6-sizes-and-turnover/10-check-cant-tell.webp)

### Voice

![Voice command](screenshots/6-sizes-and-turnover/11-voice-command.webp)

![Voice assistant](screenshots/6-sizes-and-turnover/12-voice-assistant.webp)

### Reordering

![Order drawer](screenshots/6-sizes-and-turnover/13-order-drawer.webp)

![Board tilted](screenshots/6-sizes-and-turnover/13b-board-tilted.webp)

### Done: review every part

![Review running](screenshots/6-sizes-and-turnover/14-review-running.webp)

![Review finished](screenshots/6-sizes-and-turnover/15-review-done.webp)

### Cost and failure log

![Log](screenshots/6-sizes-and-turnover/16-log.webp)

### Phone-only mode

![Phone-only build](screenshots/6-sizes-and-turnover/17-phone-only-build.webp)

### Dark appearance

![Dark](screenshots/6-sizes-and-turnover/18-dark.webp)
