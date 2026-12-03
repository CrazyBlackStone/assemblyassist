# PARVIS: design and decisions

## Flow

Workspace (projects) → Setup (files, options, phone, order) → Build (rail · part · board · camera, voice bar) → Done (review every part).

## Where things live

| Feature | Code |
| --- | --- |
| Projects in IndexedDB, autosave, undo history | `src/state/projects.js` |
| Layer identification (X2, Allegro, Altium, KiCad, Eagle) | `src/lib/gerber/identify.js` |
| Gerber unzip, render (top and bottom), CPL alignment | `src/lib/gerber/render.js` (tracespace) |
| Placement formats, units, BOM-less boards | `src/lib/bom/board.js` |
| IPC-356 netlist pads | `src/lib/bom/ipc356.js` |
| Package geometry, sizes, heights, IPC-7351 names | `src/lib/bom/packages.js` |
| 3D board (three.js), zoom, KiCad models | `src/components/BoardView3D.jsx` |
| Body outlines from the assembly drawing | `src/lib/gerber/assembly.js` |
| KiCad footprints and models, measured fit, setup check | `src/lib/models/`, `src/lib/ai/tasks/modelCheck.js` |
| BOM/CPL parsing, polarity rules | `src/lib/bom/` |
| Order: categories, drag and drop | `src/lib/plan/plan.js`, `src/components/BomList.jsx` |
| Camera panel, check and review overlays | `src/components/CameraPanel.jsx`, `src/lib/verify/` |
| Board outline over the camera: editor, finding and following the board | `src/components/BoardOverlay.jsx`, `src/lib/verify/align.js`, `src/lib/vision/` |
| Parvis: replies, suggestions, phrasebook | `src/lib/voice/companion.js`, `src/lib/voice/controller.js` |
| Voice: capture, speech-to-text, grammar, assistant | `src/lib/voice/`, `src/lib/ai/tasks/assistant.js` |
| Model config, keys, prices | `src/config/ai.js` |
| Provider layer, cost meter, failure log | `src/lib/ai/provider.js`, `src/state/logs.js`, `src/components/LogSheet.jsx` |

## Decisions

- **No AI settings in the app.** Models and keys are set in code and build environment only.
- **Look: minimal glass.** Apple's way of thinking rather than Apple's paint. Panels and controls are translucent glass (blur, specular rim) in greys over a neutral field. Actions use one ink colour (near-black, or white in Dark). Colour is kept for meaning: green good, red problem, amber pin-1/polarity and warnings. The board and camera supply the rest. Type is San Francisco (Inter where SF isn't available) on Apple's type scale. Light by default; Dark and Auto in the workspace. `prefers-reduced-transparency` makes the glass nearly opaque. Styles: `src/styles.css`; appearance: `src/lib/theme.js`.
- **Screenshots by era.** `docs/screenshots/<n>-<name>/` holds each version's screenshots and its walkthrough; a new look gets a new folder, never an overwrite.
- **Order by difficulty, not part type** (`src/lib/plan/difficulty.js`). Measured from each part's pads:
  - **Fine pitch & hidden pads:** QFN or BGA, pitch of 0.65 mm or less, through-hole rows of 1 mm or less, and USB-C.
  - **Large parts:** 5 or more pins, or 10 mm² or more.
  - **Small parts:** smallest first.
  - **Tall & through-hole:** last.

  Value groups stay together inside a stage (one reel at a time).
- **AI order: the model's own blocks.** The suggestion is not tied to those stages. It gets every part with the measured facts and the team's advice (large or difficult first, tall last). It defines its own blocks in plain text (`BLOCK: … / WHY: … / PARTS: U1, C3, g7`), and the app parses them.
  - Group ids (g7) stand for whole value groups.
  - The app keeps the model's order inside each block.
  - It only drops parts that don't exist, appends forgotten ones, and splits blocks by side.
- **Models by benchmark, cheap and current.** See `src/config/ai.js` for the numbers. Speech in and out also go through OpenRouter: gemini-3.5-flash-lite transcribes, and gpt-audio-mini speaks, streamed, with the browser voice as fallback. "Capacitors next" still works by voice: it moves those parts, on the current side, right after the current one.
- **Stale pages after a deploy** (`src/lib/freshImport.js`). On-demand code is loaded right after start, a stale page reloads once, and Setup explains instead of "failed to fetch dynamically imported module".
- **Front and back.** Each category belongs to one side; the build does one side, then asks you to flip the board. The back goes first only when it has nothing but low SMD parts and the front has something tall. Camera calibration is kept per side.
- **Files are identified by content.** Tools name layers differently (Allegro `TOP.art`, Altium `.GTL`, KiCad `-F_Cu.gbr`), so headers come first and names second.
- **3D sizes come from data, not guesses.** Body outlines come from the assembly drawing when the fab zip has one, else from the KiCad footprint file (`F.Fab`), else from the package name (EIA codes, IPC-7351, KiCad names); heights come from datasheet tables. Without any of these, a part is no longer drawn as a 1206: a KiCad name brings its footprint's land pattern.
- **3D models are measured before use** (`src/lib/models/`). Setup decides each part's model once: the footprint's own model or the standard model for the package (rules, no AI), an AI name check that can only choose existing models, then a fit check by measurement (chip size, body and pad size, pads lined up for substituted models; a variant with other pads but the same measured outline is lined up by its body). Parts that fail are drawn from their pads. The check reruns when a file changes mid-check, and always finishes (downloads have a deadline).
- **Netlist pin names** such as A12 (USB-C) are no longer read as the layer number, which had dropped the bottom-side SMD pads of USB-C connectors.
- **Allegro Gerber headers** (`%IR0*IPPOS*OF…*MI…*SF…*%`) are split before tracespace reads them (`sanitizeGerber`); it used to swallow the next aperture, so every pad flashed with it was missing from copper, mask and paste.
- **The demo board is made from real KiCad footprints** (`scripts/demo-footprints`): pads, silkscreen and an assembly drawing come from them, so the KiCad models sit exactly on the pads, and the generator refuses courtyards that overlap or leave the board. Saved demos without progress are rebuilt when the demo changes (`DEMO_VERSION`).
- **Drag previews are drawn in the page body**: inside the glass panels (backdrop-filter, transforms) a fixed-position preview was offset from the pointer.
- **Telling sizes apart.** Every screen shows one size description (`sizeInfo` in `packages.js`): the EIA code whatever the footprint is called (metric, IPC-7351), the body dimensions, and whether it was read from the pads. Values that come in more than one size get a warning in panel 1, the board's chip sizes are drawn to scale, and the placement check is told the expected size in pixels and may answer `wrong_size`.
- **Real pads, three sources.** In order: the IPC-D-356 netlist (pads and pin numbers), the Gerber paste layer (pads without pin numbers, matched by expected land pattern in `src/lib/bom/fit.js`), then the package library. Paste pads also fix a placement rotation that is a quarter turn off. Setup asks for the netlist, by part name, when some packages are unknown.
- **One view for both panels.** `src/lib/view.js` maps board coordinates to the screen from the 3D camera's heading and the side; panel 1's close-up uses the same mapping, so the part points the same way in both, also after rotating or turning the board over.
- **Turning the board over.** The 3D board turns about its own Y axis (left and right swap, like turning a real board over); it does so by itself when the build reaches the other side's parts. The view follows the current part by default.
- **Gerbers drive the board view.** Tracespace renders both sides as textures for the 3D board; the CPL is checked against the outline and re-centred (with a note) when it uses a different origin. Without Gerbers the outline comes from the parts.
- **Lining up the camera by the board outline** (`src/lib/verify/align.js`, `src/lib/vision/`). The user puts the outline's four corners on the board, or the app finds the board (largest region whose colour differs from the frame edge), picks its turn and side by comparing edges with the front and back renders, and sharpens the corners against the render. A homography through the corners maps board mm to the image, tilt included. Two-tap calibrations from older projects are converted on the fly.
- **Following the board.** About twice a second, small textured patches of the board are found again by correlation; an affine fit (with outliers dropped) moves the outline with the board. After a few misses the board is searched for again; if it can't be found, or the other side is up, the user is told.
- **Calibrated crops.** Each check crops one part, sized to its footprint, from a full-resolution frame of the same video track, and rotates it to the reference orientation. The prompt then says where the mark must be ("top-left", "left").
- **Parvis, the companion.** Replies are warm and short, with a small "nice" on each part and milestones (halfway, last few, a side done). The voice bar always shows what you could say now; a sheet lists everything with the board's own refs. The assistant model and the AI voice are given the same persona.
- **Soldering check is a project setting.** With paste, the model is asked about placement and orientation only, and solder issues it reports anyway are dropped.
- **No all-clear.** The best result is "AI sees no problem — confirm with your own eyes"; the user taps Good or ✕.
- **Speech to text through a model**, with the board's ref des and category names passed as vocabulary hints. Simple commands are parsed locally. The language model only handles the rest, and it can only name parts that exist.
- **Removed in this version:** the Blocks page, tray mode, the "dropped it" button, multimeter checkpoints and the separate fix-help call. Soldering advice comes from the assistant, grounded in the technique library.
- **Instructor view:** not built. It needs the backend.

## Downloading 3D models (STEP)

What exists and what a browser can use:

| Source | What | Browser can fetch? |
| --- | --- | --- |
| KiCad 3D library (gitlab.com/kicad/libraries/kicad-packages3D) | STEP only (no VRML since KiCad 6), named like the footprint | **Yes** (CORS). Used for the about 1,500 models not in the 2020 copy (USB-C, USB-A, newer packages), read in a worker with `occt-import-js`. |
| KiCad footprint library (GitLab API) | Current footprint files | **Yes**. Fallback for footprints newer than the GitHub copy. |
| KiCad GitHub copy via jsDelivr, then raw.githubusercontent.com | 2020 snapshot: about 6,200 VRML models and their footprints | **Yes** (CORS allowed). Used now. jsDelivr serves most single files but refuses some (403, the repository is over its 50 MB limit); GitHub answers those, but limits bursts (429). |
| LCSC / EasyEDA component API | 3D model (OBJ and STEP) by LCSC part number, e.g. from a JLCPCB BOM | No CORS: needs the EC2 server as a go-between. Unofficial API. |
| Manufacturer sites (Hirose, Molex, TI …) | Exact STEP per part number | Usually behind a login; manual download. |
| SnapEDA, Ultra Librarian, SamacSys (Mouser / DigiKey) | STEP by part number | Account and licence terms; API keys for automation. |

STEP is a CAD format; the app reads it with OpenCASCADE compiled to WebAssembly (`occt-import-js`, 7.6 MB, 3.1 MB compressed), in a worker and only when a board needs a STEP model. VRML from the 2020 copy is still preferred: it is smaller and faster. Every part without a fitting model is drawn from its pads and body outline.

## Backend (EC2)

Live at `https://77-112-195-185.sslip.io` (us-east-2, t4g.small). Server files are in `/opt/aa-server` (README there); secrets are in `/etc/aa-server/secrets.env`.

| Route | What |
| --- | --- |
| `/ai/openrouter/…` | Key proxy: chat completions and the model list only. OpenAI is not configured. |
| `/pair` | PeerJS pairing server. |
| `/turn` | Short-lived TURN credentials for coturn: 3478 UDP/TCP, 5349 TLS. |
| `/admin` | Status, logs, exec and deploy, with a bearer token (same power as SSH with sudo). |
| `/health` | Health check. |
| `/ai/usage` | Everyone's AI cost, added up by the proxy (`server/usage.mjs` in this repo; see `server/README.md`). Until it is deployed the app's cost sheet says the server doesn't report totals yet. |
| `/accounts` | Each user's boards, with an optional password (`server/accounts.mjs` in this repo; see `server/README.md`). Until it is deployed, signing in says the accounts server can't be reached. |

Still to do:
1. A real hostname, so the admin token can be stored for Claude. An `sslip.io` name is an IP address, and no credential can be attached to it.
2. A model service: LCSC models by part number (for JLCPCB boards), and the current KiCad STEP models converted to GLB ahead of time, so the browser doesn't load the 7.6 MB reader.
3. Login, cloud sync of projects, and the instructor view.

## Needed from the team

1. The course's models and budget, to set in `src/config/ai.js` (`TASKS`, `STT`, `PRICE_TABLE`). The free OpenRouter models we started with were withdrawn; the paid versions cost well under a tenth of a cent per call.
2. Keys as repository secrets, with a spending limit.
3. A review of `src/data/techniques.json`, which is all draft.
4. 10–20 single-component photos for `test-set/`.
5. An Altium export (Gerbers + pick-and-place), to confirm that path the way the Allegro example confirmed Allegro.
6. A real board with many passives of different sizes (its Gerbers, pick-and-place, BOM and IPC-D-356 netlist), to check size reading and pad matching beyond the demo.

## Known limits

- Orientation drawings and crops assume KiCad's zero-rotation convention; JLCPCB CPL rotations differ for some packages. The board silkscreen is the final authority.
- Through-hole headers are assumed to have their origin on pin 1 (KiCad). A CPL that uses the part centre shifts them by half the header. SMD parts don't have this problem when the paste layer or netlist is there: their bodies sit on their real pads.
- Bottom-side placement assumes the KiCad/Allegro convention (footprint mirrored left–right). The netlist, when present, gives exact pads either way.
- Finding the board needs it to differ in colour from what is around it (a green board on a green mat won't be found; drag the corners instead). Very tall parts lean in a tilted view: the outline is the board's surface.
