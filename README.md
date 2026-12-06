# PARVIS

**PCB Assembly Review with Voice and Image Support.** A browser app that guides hand assembly of a circuit board. A phone propped over the board streams its camera to the laptop. The app shows the next part and how it faces, renders the board from your Gerbers with every placed part on it, and has a vision model check each part's orientation (and its solder joints, unless you use paste) right after it is placed. Voice controls everything, so both hands can stay on the iron and tweezers. CS160 final project.

Live: https://crazyblackstone.github.io/assemblyassist/

## Run it

```bash
npm install
```

```bash
npm run dev
```

The workspace opens with a **Demo board** project (Gerbers, BOM, CPL and netlist included), so everything works with no uploads and no hardware. It has chip parts from 0402 to 1206, with 100 nF in two sizes, and a few parts on the back.

```bash
npm test
```

## Screens

- **Workspace**: your projects, each with a board thumbnail and progress. Projects are stored in the browser (IndexedDB), and in your account when you sign in (below). The Light / Dark / Auto switch sets the appearance.
- **Setup**: drop the fabrication zip (or loose files) from any EDA tool, plus the CPL, an optional BOM and the IPC-D-356 netlist (recommended when some parts have unknown packages; the row says which); turn the soldering check off for solder paste; choose camera, microphone and where Parvis talks; pair the phone by QR code; drag the BOM into the order you want (front and back are ordered separately), or ask for a suggested order.
- **Build order**: by placement difficulty, not part type, measured from each part's pads:
  1. Fine pitch & hidden pads: QFN, BGA, pitch of 0.65 mm or less, USB-C.
  2. Large parts: 5 or more pins, or 10 mm² or more.
  3. Small parts: smallest first, same values together.
  4. Tall & through-hole: last.

  The back goes first when it has only small parts. Tapping a part in the list turns the preview to its side and zooms to it.
- **Build**:
  - **Left rail**: the build order as ref des. Tap it to open the full list, where parts and whole categories can be dragged.
  - **Panel 1**: the current part:
    - **Size:** its EIA code (0402, 0603 …) and dimensions, a warning when the same value also comes in another size on the board (take the right reel), and the chip sizes on the board drawn to scale.
    - **Close-up:** a close-up of the real board around the part, turned exactly like panel 2 and mirrored when the board is turned over. It shows the part seated on its pads with a scale bar, and the pin-1 or polarity mark lit next to an amber alignment mark.
    - **Direction and controls:** which way the mark faces in words, the next part, and **Back / Skip / Placed**.
  - **Panel 2**: the board in 3D, textured from the Gerbers, with every placed part as a model at its real size.
    - **Turning over:** when the build reaches the back-side parts, the board turns over by itself, left and right swapping as on a real board.
    - **Follow:** by default the view follows the current part, framed with its neighbours, so an 0402 is as easy to see as a chip. A soft spotlight sits on the part, it hovers above its pads, and an amber mark on the board shows where its pin 1 or band goes.
    - **Controls:** zoom with scroll or pinch, pan by dragging, tilt with a right-drag or two fingers, double-tap a part to zoom on it, or use the + / − / whole board / follow / turn-over / rotate buttons. Panel 1 turns along with any rotation.
  - **Panel 3**: the phone camera. After **Next**, it blurs and shows the cropped part with the AI's orientation and solder verdict.
  - **Bottom bar**: what was heard, what the app answers, and a soldering tip for the current package.
  - **Done** (top right): re-checks every placed part from one photo, lighting each up on the board in turn.

Keyboard (works with a USB foot pedal): `Space` placed · `S` skip · `Z` back · `K` check · `Y` confirm · hold `T` to talk.

Voice: you talk to **Parvis**, the build companion: warm, encouraging and short, because your hands are busy. Start what you say with the name ("Parvis, next"); the voice bar always shows three or four things you could say right now (tap one to say it), and **What can I say?** lists everything, with examples from your board: *next, skip, back, C8 next, capacitors next, large parts next, go to U2, where is C8, zoom in, show the back, do the back first, check, looks good, review, line up the board, find the board, save*. Anything else, such as *"do the resistors before the LEDs"* or *"how do I fix a bridge?"*, goes to the language model, which can only act on parts and categories that exist on the board.

## Accounts

**Sign In** on the Projects page keeps your boards in an account, so you can open them, and add new ones, from any computer or phone. A name is enough; a password is optional and can be added, changed or removed later.

- **Without a password, anyone who knows the name can open, change or delete its boards.** The sign-in sheet says so.
- **Saving:** boards made while signed in are saved to the account a couple of seconds after every change. Boards that were on the device before you signed in stay on the device until you press **Save to Your Account**. Each card says where the board is: *In your account*, *Saving…*, *Not saved to account yet*, or *This device only*.
- **Another device:** boards that are in the account but not on this device show a cloud; opening one downloads it. A board changed on another device is downloaded again when it is opened. If it was changed on both, nothing is lost: this device's version is kept as "… (this device)".
- **Offline:** boards are still kept on the device, and changes go to the account when the server is back.
- **Signing out** removes the account's boards from this device (they stay in the account), for shared bench computers, unless you tick **Keep my boards on this device**. A board whose latest changes didn't reach the account stays.
- **Passwords** are stored as scrypt hashes and sign-in tokens as SHA-256 hashes. Wrong passwords are rate-limited. Changing the password signs out your other devices.
- **Limits:** 200 boards and 500 MB (compressed) per account.

The server side is `server/accounts.mjs`, served at `/accounts` on the EC2 server (see [server/README.md](server/README.md)). Until it is deployed, signing in says the accounts server can’t be reached. The demo board is never saved to an account.

## Supported files

| What | Formats |
| --- | --- |
| Gerbers | Any RS-274X/X2 set: KiCad, Altium/Protel (.GTL, .GBO, .GM1 …), Cadence Allegro/OrCAD (.art), Eagle (.cmp, .sol …). Layers are identified from the file's own header (Gerber X2 attributes, Allegro layer records) before the file name. Excellon drill files in any extension (.drl, .txt, .xln). Rout paths, inner layers, assembly and drill drawings are recognised and left out. |
| Placement (CPL) | KiCad .pos (CSV or ASCII), Altium pick-and-place (CSV or text), Allegro `place_txt`, JLCPCB CPL, generic CSV. Units mm, mil or inch. Bottom side from Layer/Side/TB or Allegro "mirror". |
| BOM | Optional. KiCad, Altium, JLCPCB or generic CSV. Without one, parts and packages come from the placement file. |
| Netlist | IPC-D-356 (.ipc), recommended: the real pad layout of every part with pin numbers, so pin 1 and cathodes are exact and parts the package library doesn't know (connectors, modules) get their real size. KiCad: File → Fabrication Outputs → IPC-D-356. Altium: Fabrication Outputs → Test Point Report (IPC-D-356A). Allegro: File → Export → IPC 356. |

A fab zip can carry all of these; the app sorts them into the right slots.

Without a netlist, each SMD part's pads come from the Gerber paste layer, matched to the part by the land pattern its package should have. The pads size parts with unknown footprint names (two pads of an 0603 land pattern read as 0603). They also put each body exactly on its pads, and correct a placement rotation that is a quarter turn off (or a half turn, for asymmetric packages). Setup lists every correction it makes.

## 3D models

Each part is drawn at its real size:
- **Chip resistors and capacitors:** every EIA size from 008004 to 2920 (imperial or metric codes). Capacitor thickness follows the value; for example an 0805 is 0.6 mm at 1 nF and 1.25 mm at 10 µF.
- **Tantalum and electrolytic capacitors:** tantalum case letters and EIA codes, and electrolytics by diameter and height.
- **Through-hole parts:** axial, disc, film-box and radial parts.
- **IPC-7351 footprint names:** names such as `RESC1608X55N` or `SOIC127P600X175-8N` encode the dimensions directly.
- **ICs and connectors:** SOIC, TSSOP, QFN, QFP, SOT and the usual connectors.
- **Unknown packages:** sized from the netlist's pads, or the paste layer's.

Body sizes come from the design itself where it says them, best first:
1. **The assembly drawing** (Allegro `ASSEMBLY_TOP/BOTTOM`, KiCad `F.Fab/B.Fab`, Altium assembly layers), when it is in the fab zip. Each outline is matched to the part whose pads it surrounds (`src/lib/gerber/assembly.js`).
2. **The KiCad footprint file** for parts named `Library:Footprint`, or just `Footprint` the way KiCad's `.pos` file writes it: its exact land pattern (pads with pin numbers, so pin 1 is exact) and its body outline (`F.Fab`).
3. The package name, then the pads.

Parts also get the real KiCad 3D model (KiCad library, CC-BY-SA 4.0), checked once per board in Setup (**3D Models**):
1. The model each footprint file names, with its offset and rotation. For footprints from other tools, the standard model for the package, without AI: chip parts by size and kind (`C0402`, `CAPC1005X55N` and `0402_C` are all `C_0402_1005Metric`), tantalums by case, and SOT, SOD, SMA/B/C, SOIC/SOP (also with a thermal pad), TSSOP, MSOP, QFN, DFN/SON, QFP, crystals, pin headers and Espressif modules by name, including EasyEDA / LCSC names (`SOP-8_L4.9-W3.9-P1.27`). USB ports by type or maker part number: USB-C by contact count (6, 16, 24), USB-A, Micro-B (`CONN_10118192-0002LF_AMP` is a Micro-B) and Mini-B (`src/lib/models/candidates.js`).
2. An AI check of the names (claude-haiku-5.5): is it the right package? It may pick another model, but only from a list of models that exist, or ask for the part to be drawn from its pads.
3. A measured fit, no AI (`src/lib/models/fit.js`): the model must be the part's chip size (an 0603 model on 0402 pads is swapped for the 0402 one), and about the size of the body and pads. A substituted model is turned and moved until its footprint's pads land on the board's pads (pin names decide the half turn). Pads from the paste layer have no holes, so they are compared with the footprint's surface pads only. A port from another maker whose pads differ is centred on its pads and turned so its opening faces the nearest board edge. A model that doesn't fit is not used.

RF modules (ESP32 WROOM/WROVER/MINI, ESP-12) without a model are drawn as a module: their datasheet size, a metal can over the pins and the antenna end past the side without pads.

The models come from KiCad's GitHub copy of the 3D library (2020, about 6,200 VRML models), through jsDelivr, with GitHub's file host as the fallback (it limits bursts, so downloads are spaced and retried). A small reader for KiCad's VRML layout builds one mesh per material, so large models don't freeze the page. Packages only in the current library (about 1,500, such as the USB-C and USB-A receptacles) come as STEP from KiCad's GitLab and are read in a worker with OpenCASCADE compiled to WebAssembly (`occt-import-js`, 7.6 MB, loaded only when a board needs a STEP model). `src/data/kicad-models.json` lists both (`node scripts/kicad-index.mjs` to refresh). KiCad has about a dozen USB models; many makers' CAD licences keep theirs out, so other ports get the nearest one, measured like any other model.

## AI

All model calls go through one provider layer (`src/lib/ai/provider.js`). Models, timeouts and prices are set in `src/config/ai.js`. Nothing about keys or models appears in the app.

| Call | Model (via OpenRouter) | Modality | What the app checks | When it fails |
| --- | --- | --- | --- | --- |
| Speech to text | grok-stt-2.0 (a dedicated speech model, told the name and the board's part references) | speech in | n/a (shown, can be marked "misheard"); only commands that start with "Parvis" count | gemini-3.5-transcribe, then gemini-3.5-flash-lite (a chat model told to transcribe), then the browser recognizer, then buttons |
| Spoken replies | gpt-audio-mini, streamed | speech out | n/a | browser voice |
| Placement check | gemini-3.5-flash-lite | image | the model reports where it sees the part's and the board's polarity marks and the app decides the orientation; "wrong way round" needs a mark seen on the other side; low confidence never shows "no problem"; listed issues force "problem"; non-polarized parts can't be "flipped"; solder issues ignored when the check is off | "not checked"; check by eye |
| Placement check, second look | gemini-3.8-flash (low reasoning) | image | polarized parts only, when the first check says "wrong way round", can't tell (not because of the light) or didn't see the board's printed mark; same rules, and the board's printed mark wins over the design file | the first check's answer |
| Voice assistant | deepseek-v4.1-flash | language | every ref and category must exist; advice must cite a technique-library entry | "say that again" |
| 3D model check | claude-haiku-5.5 | language | a picked model must exist in the library, and must then fit the pads by measurement; left-out answers keep the downloaded model | downloaded models, still measured |
| Order suggestion | claude-haiku-5.5 | language | the model defines its own blocks (`BLOCK / WHY / PARTS`); invented parts are dropped, left-out parts added at the end, blocks split by side | current order kept |

The models were chosen by benchmark among cheap, current models, on the app's own prompts. The numbers are in `src/config/ai.js`.

Every AI result carries an **AI** badge (**SIM** when simulated) and a thumbs-down that writes to the failure log. Timeouts, errors, unreadable answers and app corrections are logged automatically. The cost chip in the top bar is always visible, and opens the cost breakdown and failure log with JSON/CSV export. The sheet shows this device's calls and, under **All Users**, everyone's: the key proxy adds up every call it forwards (today, 7 and 30 days, since it started, per model) and reports what the OpenRouter key has spent (`server/usage.mjs`, served at `/ai/usage`).

### Keys and the server

The live site uses our EC2 server (`https://77-112-195-185.sslip.io`):
- **AI:** calls go through `/ai/openrouter/…`, and the server adds the OpenRouter key. No key is built into the public site.
- **Pairing:** the phone pairs through the server's PeerJS server at `/pair`. The TURN relay's short-lived credentials come from `/turn`.

The settings are in `.github/workflows/deploy.yml`. They are addresses, not secrets.

For local development, either use the same settings (see `.env.example`) or put your own keys in `.env.local`. With no key and no proxy, AI calls run in simulated mode and speech uses the browser recognizer.

The OpenRouter key lives only on the server (`/etc/aa-server/secrets.env`). Set a spending limit on it in OpenRouter, because anyone who finds the proxy URL can make calls on it. The proxy only allows chat and model-list requests.

### Lining up the camera, and verification crops

The camera panel draws the board over the video. To line it up, the app shows the board's own render inside an outline with four corner handles, every part as a dot, and the current part outlined. Drag the corners onto the board's corners, or tap **Find Board**: the app finds the board in the frame by its soldermask colour (green by default) and works out which way round it is from the render (`src/lib/vision/`). A board that isn't one clear colour is found by its difference from the bench instead, and its corners are sharpened against the render. Four corners give a perspective map (homography), so a phone that isn't straight overhead still lines up.

While you build, the app follows the board by its colour, about twice a second (`src/lib/vision/colour.js`). It learns the board's exact shade from inside the lined-up outline, then finds the four straight edges of that colour and puts the corners where they meet. The first look snaps a roughly dragged outline onto the board's edges. After that the board's shape is known, so a hand over an edge or corner, or a forearm along a whole edge, doesn't pull the outline off: a hidden edge is placed from the other three. A board that moved while covered is searched for anywhere in the picture, and if it can't be found the outline turns red and asks you to re-align. On a bench of the same colour as the board (a green cutting mat), the app follows small patches of the board instead. Each side has its own alignment (the back is the board turned over left to right). If the side facing the camera is not the one being built, the app says so.

Each check crops just that part from a full-resolution frame, sized to its footprint and turned to the part's reference orientation, so the app knows exactly where the pin-1 or cathode mark must be. The board is re-synced right before the photo. Nothing from the camera is stored: frames are compared in memory and dropped.

**How polarity is judged.** The model is not told which side the mark should be on (told, models tend to "see" it there). It reports where it sees the part's own mark (cathode stripe, LED dot or line, MELF ring, tantalum + stripe, pin-1 dot) and where the board's printed mark is, plus how good the light is. The app compares them with the design: the part's mark on the expected side is "correct", on the other side "wrong way round", and not seen is "can't tell", never "wrong". If the board's printed mark disagrees with the design file (a library whose pin 1 is an LED's anode, for example), the first check says "can't tell"; the second look goes by the board and says the design file differs. On 56 test close-ups (diodes, LEDs, MELFs, tantalums; clear, dim, glare and low resolution), the old prompt called 5 reversed parts correct and 4 correct parts reversed; the new two-step check got 54 right, none wrong, and 2 LEDs under glare "can't tell". These were rendered close-ups, not photos: add real ones to the test set below.

**When it can't tell.** The check says what would help: more light, less glare, hold still, move closer, or check the reel (many LEDs mark the cathode only underneath). When the light is the problem and the camera has a flashlight, PARVIS switches it on (or off, for glare), waits for the exposure to settle and checks again once; the final review does the same for every part it couldn't read. Without a flashlight it suggests a desk lamp.

## Files the team owns

- `src/data/techniques.json`: the technique library and one-line tips per package family. All entries are drafts (`"reviewed": false`) until the hardware team checks them.
- `test-set/manifest.json` + `test-set/photos/`: close-up photos of single components. Run the accuracy test with:

```bash
OPENROUTER_API_KEY=sk-or-... npm run eval:vision
```

It reports verdict accuracy, orientation accuracy, missed flips and problems, false alarms and the can't-tell rate. `MODEL=google/gemini-3.8-flash REASONING=low` tests the second-look model; `BASE_URL=<proxy>/ai/openrouter` runs it through the proxy without a key.

- `scripts/make-demo-gerbers.mjs` regenerates the demo board's Gerbers from its BOM/CPL.

Package dimensions live in `src/lib/bom/packages.js` (`CHIP_SIZES`, the height tables, `ipc7351`).

## Deploy

`.github/workflows/deploy.yml` tests, builds and deploys every push to `main`. Pages must be set to **Source: GitHub Actions**.

## Pairing

The phone opens the QR code's link and streams over WebRTC (PeerJS). If campus Wi-Fi blocks the connection, use the phone's hotspot ([docs/phone-hotspot.md](docs/phone-hotspot.md)), or set `VITE_ICE_SERVERS` to a TURN relay such as coturn on EC2.

**Voice from the phone.** In Setup, **Voice** chooses where Parvis talks: the laptop or the phone. On the phone, replies use the same AI voice (or the phone's own voice as a fallback); while it talks, the laptop's and the phone's hands-free listening ignore it, and its AI voice calls still appear on the laptop's cost sheet. If the phone disconnects, the laptop talks instead. Phones only play sound a page starts after a tap, so the **Connect** tap unlocks it; **Test** on the phone checks the volume.

**Everything spoken starts with "Parvis".** Whether you hold the mic (or press T) or use **Hands-Free**, on the laptop or the phone, speech counts only when it starts with the name: "Parvis, next", "Hey Parvis, where is C8?". The name may also start a later sentence, because speech-to-text writes down what someone else said first ("…order lunch soon. Parvis, next." is still "next"). Anything else, including the name at the end ("next, Parvis") or in the middle of a sentence, is ignored, so other people talking nearby are never taken as commands. Holding the mic without the name shows a reminder; hands-free ignores it silently. Saying just "Parvis" plays a short chime and takes the next thing said within 5 seconds; the mic glows meanwhile. The name is matched however speech-to-text spells it (Parvez, Purvis, Par vis…); look-alike words that other people say (Paris, Jarvis, Harvest) count only before one of Parvis's own commands ("Harvest, next"), never before a question for the language model. The speech model is given the name and the board's part references to listen for (`src/lib/voice/wake.js`, `stt.js`). Tapping a suggestion needs no name.

**No accidental commands.** The speech model writes nothing for noise: in a benchmark of 142 clips (commands in six voices, quiet ones in a noisy room, commands with someone talking over them, other people saying "next" or "Paris" without the name, and desk noise), none of the models tried turned noise or other people's talk into a command; Grok STT 2.0 read 138 correctly at about 0.35 s each. The chat model used before was given an example command in its instructions, and with a noisy clip it sometimes answered with it ("Parvis, next"); it is now only a fallback, without the example. "Next", "skip" or "back" heard again within 4 seconds counts once (the browser recognizer sometimes reports the same words twice): say it again after a moment if you meant it. "Okay" on its own no longer means "next". One-word commands are read through common mishearings after the name ("Parvis, Nest"), and a question about a part ("which way does D2 go?") goes to the assistant instead of jumping to that part (`src/lib/voice/controller.js`, `grammar.js`, `speech.js`). A stricter filter in the recorder, which needed half a second of loud sound before sending a clip, was tried and removed: real speech dips between syllables, so normal-volume commands never got through.

**Background voices.** The microphone runs without automatic gain, so a voice across the room stays much quieter than yours, and asks the browser for noise suppression and voice isolation. Each hands-free clip's loudness is measured; after a couple of commands to Parvis the recorder knows how loud you are, and clips more than 10 dB quieter are dropped before they are sent anywhere (every third in a row still goes through, in case you moved away). The speech model mostly writes down only the nearest voice (the chat model, when used, is asked to), and the browser recognizer's low-confidence results are dropped (`src/lib/voice/recorder.js`, `stt.js`). Neither is perfect: someone talking right next to you, using the name, will still be heard.

**Cropping the picture.** **Crop** on the camera panel (or **Crop the Picture** on the phone) shows the whole camera picture with a frame to drag around the board; **Fit to Board** frames the lined-up board with a margin. The camera itself crops, at its full resolution, so the board fills more of the streamed picture and check photos are cut from the full-resolution frame; nothing outside the frame is sent. The crop is saved with the board and sent to the phone whenever it connects. The board's outline is moved into the new crop, so it stays lined up; if the board is outside the new crop, that side asks to be lined up again (`src/lib/crop.js`, `src/lib/verify/cropping.js`).

**Focus.** The camera is asked to keep focusing by itself as soon as it starts (some phones start with a fixed focus). **Focus** on the camera panel focuses on the part being placed (or the board, once lined up) and holds it there, so hands and tweezers over the board don't pull it away; on the phone, tapping the picture does the same at that spot. Saying "focus" or "it's blurry" works too, and "auto focus" goes back to focusing by itself. Where the camera offers it, a **Near–Far** slider sets the focus by hand. Phones with several back lenses get a **Lens** picker (on the phone and in the laptop's Focus panel); the choice is remembered on the phone, and since the board then shows at another size, its crop and outline start again. Safari on iPhone can't be told where to focus: there the panel says so and suggests the lens that focuses closest (on newer iPhones, Back Dual Wide or Back Triple switch to the close-up lens by themselves) or raising the phone a little and cropping (`src/lib/focus.js`, `src/lib/verify/focusing.js`).

**Flashlight.** While streaming, the phone shows a **Flashlight** button; the laptop's camera panel has the same switch, and saying "flashlight on" (or "it's too dark") works too. The switch appears only where the browser can drive the camera's light (Chrome on Android does); other phones show a note to add a desk lamp instead (`src/lib/torch.js`).

## Privacy

Camera frames and crops stay in memory and are never stored; only the crop of the part being checked is sent to the model. Don't point the camera at confidential designs.

Boards in an account (design files, build order and progress, no photos) are kept on the PARVIS server. Keep confidential designs on the device only, signed out.
