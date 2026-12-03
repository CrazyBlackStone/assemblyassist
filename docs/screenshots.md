# PARVIS: screenshots

Screenshots are kept for every version ("era") of the app, newest first. Each era has its own folder under [`screenshots/`](screenshots/) and is never overwritten: a new look gets a new folder and a new row here.

| Era | Date | What changed | Screenshots |
| --- | --- | --- | --- |
| **7. Outline and Parvis** (current) | 3 Dec 2026 | <ul><li>Line up the board by its outline instead of tapping parts; the outline follows the board when it moves.</li><li>The companion is called Parvis, cheers you on, and can speak from the phone.</li><li>Hands-free answers only to "Parvis" and ignores other voices.</li><li>The placement check reports where it sees the marks and the app judges polarity; when it can't tell, it turns on the phone's flashlight and looks again, or says what to change.</li><li>The cost sheet shows the cost for all users.</li></ul> | [below](#era-7-outline-and-parvis-current) |
| 6. Sizes and turning over | 29 Nov 2026 | <ul><li>Package sizes everywhere, with a warning when a value comes in two sizes.</li><li>Real pads from the paste layer or netlist, and pin 1 from the netlist.</li><li>Panel 1 is a close-up of the real board that turns with panel 2.</li><li>The board turns over by itself; the view follows the current part.</li><li>Labelled Back / Skip / Placed.</li></ul> | [6-sizes-and-turnover](screenshots/6-sizes-and-turnover/README.md) |
| 5. Minimal glass | 24 Nov 2026 | Glass panels in greys over a neutral field, one ink colour for actions; colour only for meaning. Light by default. | [5-minimal-glass](screenshots/5-minimal-glass/README.md) |
| 4. Liquid Glass in colour | 24 Nov 2026 | Light glass over a pastel colour field, blue accent, coloured icons. Replaced the same day. | [4-liquid-glass-colour](screenshots/4-liquid-glass-colour/README.md) |
| 3. 3D board, dark glass | 24 Nov 2026 | Dark glass; 3D board with real part sizes, zoom, front and back. | [3-3d-board](screenshots/3-3d-board/README.md) |
| 2. Workspace redesign | 24 Nov 2026 | Projects workspace, three build panels, voice bar, Done review; 2D board. | [2-workspace-redesign](screenshots/2-workspace-redesign/README.md) |
| 1. First version | 23 Nov 2026 | Single build page with blocks, tray mode, checkpoints and an AI keys screen. | [1-first-version](screenshots/1-first-version/README.md) |

<table><tr>
<td><a href="screenshots/6-sizes-and-turnover/README.md"><img src="screenshots/6-sizes-and-turnover/06c-build-front.webp" alt="Era 6" width="180"></a><br>Era 6</td>
<td><a href="screenshots/5-minimal-glass/README.md"><img src="screenshots/5-minimal-glass/06-build.webp" alt="Era 5" width="180"></a><br>Era 5</td>
<td><a href="screenshots/4-liquid-glass-colour/README.md"><img src="screenshots/4-liquid-glass-colour/03-build.webp" alt="Era 4" width="180"></a><br>Era 4</td>
<td><a href="screenshots/3-3d-board/README.md"><img src="screenshots/3-3d-board/06-build.webp" alt="Era 3" width="180"></a><br>Era 3</td>
<td><a href="screenshots/2-workspace-redesign/README.md"><img src="screenshots/2-workspace-redesign/06-build.webp" alt="Era 2" width="180"></a><br>Era 2</td>
<td><a href="screenshots/1-first-version/README.md"><img src="screenshots/1-first-version/02-build-polarized-part.png" alt="Era 1" width="180"></a><br>Era 1</td>
</tr></table>

## Era 7: Outline and Parvis (current)

The app at commit `371917f`, built locally and captured in Chromium at 1600×950 (phone shots at iPhone 13 size).

How these were made:
- **Board:** the bundled demo project, an ATtiny85 blinker with 23 parts on both sides.
- **Camera:** a second browser acts as the phone. Its "camera" is a looping video of the demo board on a wooden bench, rendered from the demo Gerbers. The phone's flashlight is simulated: the test camera has none, so the app is told it has one and the picture doesn't get brighter.
- **Pairing:** the phone and laptop pair through a PeerJS server on this machine, because the capture sandbox can't open WebSocket connections to the real pairing server. The app works the same way with either.
- **AI:** no key is configured, so AI results are simulated and labeled **SIM**. The simulated check cycles through three answers: no problem, reversed, and too dark. With a key they show **AI**, with real verdicts and costs. The second look by a stronger model and the "design differs from the board" note only happen with real answers, so they aren't shown here.
- **Cost for all users:** the numbers in that screenshot are made up. They come from a copy of the server's new usage route run on this machine, because the live server doesn't have that route yet.
- **Voice:** a scripted recognizer stands in for the microphone. In hands-free mode it "hears" room chatter until a phrase for Parvis is queued.

### Workspace

![Projects](screenshots/7-outline-and-parvis/01-workspace.webp)

### Setup

![Setup](screenshots/7-outline-and-parvis/02-setup.webp)

The whole setup page:
- **Board:** Gerbers, Placement, Bill of Materials and Netlist.
- **Build Order:** grouped by how hard parts are to place, the back first.
- **3D Models:** every part's model, checked against its pads.
- **Phone:** the microphone and Parvis's voice can use the phone.

![Picking a back-side part](screenshots/7-outline-and-parvis/02b-setup-pick-back-part.webp)

Tapping C9 turns the preview over to the back and zooms to it.

### Build

![Waiting for the phone](screenshots/7-outline-and-parvis/03-build-waiting-for-phone.webp)

![Phone connect](screenshots/7-outline-and-parvis/04-phone-connect.webp) ![Phone streaming](screenshots/7-outline-and-parvis/05-phone-streaming.webp) ![Phone hands-free](screenshots/7-outline-and-parvis/05b-phone-hands-free.webp)

The phone connects with the code from the laptop, then streams the board. Its controls are below the video: the flashlight, Parvis talking from the phone (with a **Test** button), and the microphone. With hands-free on, the phone says **Say “Parvis”**: speech that doesn't start or end with the name is ignored.

![Building the back](screenshots/7-outline-and-parvis/06-build-back.webp)

![The front](screenshots/7-outline-and-parvis/06b-build-front.webp)

After "do the front first", the board turns over. U1 is a SOIC-8 with "Pin 1 top-left"; the amber dot marks the pin-1 corner in both panels.

![A small part](screenshots/7-outline-and-parvis/06c-small-part.webp)

C3, an 0402, framed with its neighbours.

### Lining up the board

![Line up prompt](screenshots/7-outline-and-parvis/07-line-up-prompt.webp)

The camera panel asks to line up the front. **Align** opens the outline.

![Outline found](screenshots/7-outline-and-parvis/07b-outline-found.webp)

The app finds the board in the video and draws the design's outline on it, with the current part (U1) highlighted. Drag a corner to fix the fit; **Front / Back** says which side is up, **Turn** rotates the outline 90°, **Find Board** looks again. **Save** keeps it.

![Lined up](screenshots/7-outline-and-parvis/07c-lined-up.webp)

From then on the outline follows the board when it moves, and the current part is marked on the video.

### Check after each placement

![No problem](screenshots/7-outline-and-parvis/08-check-no-problem.webp)

After **Placed**, the video blurs and the cropped part appears with orientation and solder verdicts. The user still confirms with **Looks Good** or **✕**.

![Reversed](screenshots/7-outline-and-parvis/09-check-reversed.webp)

D3, a diode. The model now reports *where* it sees the cathode band on the part and the bar on the board, and the app decides whether they match. A part is only called reversed when the mark is seen on the opposite end.

![Flashlight retake](screenshots/7-outline-and-parvis/10-check-flashlight-retake.webp)

The picture is too dark to tell. The phone's flashlight turns on by itself and the part is photographed again ("Flashlight on, taking photo…").

![After the flashlight](screenshots/7-outline-and-parvis/10b-check-after-flashlight.webp)

The second photo is judged.

![Can't tell, with a hint](screenshots/7-outline-and-parvis/10c-check-cant-tell-hint.webp)

Still too dark with the flashlight already on: **Can't tell** says what to change ("Add light: a desk lamp from the side works well. Then retake.").

### Voice

![Voice command](screenshots/7-outline-and-parvis/11-voice-command.webp)

![Voice assistant](screenshots/7-outline-and-parvis/12-voice-assistant.webp)

![Hands-free, waiting](screenshots/7-outline-and-parvis/12b-hands-free-waiting.webp)

Hands-free on: the button says **Say “Parvis”**. The room is talking ("so anyway I think we should go next week") and nothing happens.

![Hands-free, listening](screenshots/7-outline-and-parvis/12c-hands-free-listening.webp)

After "Parvis" on its own, a chime plays and the bar shows **Listening…** for one command.

![Hands-free command](screenshots/7-outline-and-parvis/12d-hands-free-command.webp)

"where is C8": Parvis answers and lights C8 up on the board, then goes back to waiting for its name.

![Things you can say](screenshots/7-outline-and-parvis/12e-phrasebook.webp)

**What can I say?** lists the phrases by what they do.

### Reordering

![Order drawer](screenshots/7-outline-and-parvis/13-order-drawer.webp)

![Board tilted](screenshots/7-outline-and-parvis/13b-board-tilted.webp)

### Done: review every part

![Review running](screenshots/7-outline-and-parvis/14-review-running.webp)

![Review finished](screenshots/7-outline-and-parvis/15-review-done.webp)

### Cost

![Cost for all users](screenshots/7-outline-and-parvis/16-cost-all-users.webp)

**All Users** is every call through the app's server, from everyone: today, 7 days, 30 days and in total, by model with what each model is used for, and what the OpenRouter key has spent. (Illustrative numbers; see above.) Below it, this device's own calls.

![Before the server route](screenshots/7-outline-and-parvis/16b-cost-before-server-route.webp)

What it says until the server reports totals.

### Phone during the build

![Phone during the build](screenshots/7-outline-and-parvis/16c-phone-during-build.webp)

### Phone-only mode

![Phone-only build](screenshots/7-outline-and-parvis/17-phone-only-build.webp)

### Dark appearance

![Dark](screenshots/7-outline-and-parvis/18-dark.webp)
