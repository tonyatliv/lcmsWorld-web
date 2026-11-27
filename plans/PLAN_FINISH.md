# lcmsWorld Web — finishes and fixes plan (stages F0–F13)

Written 2026-11-13 after a code review of the MVP at commit `9e4d67a` (stages S0–S15 of
`PLAN.md` are complete). This file is the source of truth for the next round of work.
`PLAN.md` remains the reference for the format, the builder and the viewer architecture;
where this file says "amends Part B", this file wins.

Read order for an agent: Part 1 (rules), then only the stage you are working on, plus the
review findings (Part 2) and decisions (Part 3) that the stage names.

---

## Part 1 — Rules

1. All standing rules of `PLAN.md` Part A5 and `AGENTS.md` still apply (one stage at a time,
   stages end green, allowed dependencies only, C++ tree and test data read-only, no silent
   fallbacks, never weaken or delete a test to pass, do not commit unless the user asks).
2. **Consult the C++ source** (`$LCMS_CPP_SRC`) for any behaviour this plan leaves open, follow
   it, and record the decision in `DECISIONS.md`. Each stage lists the relevant C++ lines.
3. **No new dependencies.** Menus, dialogs, panels and widgets are plain DOM + CSS + TypeScript.
4. Every stage ends with the standing checks, all passing:
   `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`, `cargo test --workspace`,
   and in `viewer/`: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`,
   `npm run e2e`.
5. Existing debug hooks (`window.lcmsState`, `lcmsUi`, `lcmsStats`, `lcmsPickAt`) must keep
   working; the e2e suite depends on them.
6. Record each stage in `PROGRESS.md` under a heading `## F<n> — <title>` with the "Done when"
   table and results, as for the S stages.
7. Visual checks marked **(Windows browser)** cannot be done headless. The worker reports them
   as "not run"; the supervisor or the user runs them at `http://localhost:5173`.

### Autonomous run (user instruction, 2026-11-13)

The user has asked for all stages F0–F13 to be completed without stopping for review, and
will review at the end. For this run the following replace the "stop and ask" rules:

- Work through the stages in order. After each stage, re-read this section, the next stage,
  and the last entry of `PROGRESS.md` before continuing.
- **Commit once per stage** when its checks pass, message `F<n>: <title>`. This is
  authorised. Never push, never rewrite history, never run `save-to-dropbox.sh`.
- A stage is finished only when its "Done when" tests and the standing checks pass. Run
  `npm run e2e:fast` during a stage and the full `npm run e2e` at the end of F7, F12 and F13.
- **(Windows browser)** items cannot be run: record them as "not run" and continue.
- **F10**: steps 2 and 3 need a real browser. Do step 1, run the probe headless on the
  synthetic files and record what it shows, apply the step 4 fix (it follows from the working
  hypothesis), and record clearly that the cause is unconfirmed and the fix unverified on the
  user's files.
- **If a stage cannot be made to pass after three distinct attempts**: revert that stage's
  uncommitted changes (`git stash -u` and note the stash name), write what was tried and the
  failing output in `PROGRESS.md` under the stage heading with status **BLOCKED**, and move to
  the next stage that does not depend on it (F8, F9, F10 need F7; F12 needs F11).
- Never make a check pass by weakening, skipping or deleting a test, by stubbing a function,
  or by changing Part 3 of this plan. A blocked stage is an acceptable result; a faked one is
  not.
- At the end write `## Finish plan — summary` in `PROGRESS.md`: one line per stage (done /
  blocked / partly done), every "not run" item, every changed expected test value with the
  reason, and anything the user should look at first.

Difficulty: ★ simple, ★★ moderate, ★★★ hard. Suggested models: ★ and ★★ a capable coding
model; ★★★ the strongest model available, or step by step with review after each step.

---

## Part 2 — Review findings

File references are to commit `9e4d67a`. "Confirmed" means read in the code; nothing below
was reproduced in a running browser during the review.

| # | Finding | Where | Status |
|---|---|---|---|
| R1 | The ground rectangle is drawn with the transform captured when the file was opened, so it ignores the stretch sliders. `PROGRESS.md` (S12) says this was fixed; the fix is not in the code. | `viewer/src/main.ts:201`, `:522` (only assignment of `state.transform`) | confirmed |
| R2 | The read-out shows time **relative to the first scan** (`(p.rt - rt_min) / 60`), not the real retention time. The status line uses a third convention. | `main.ts:449`, `:508` | confirmed |
| R3 | The marker is drawn at the ray hit position (`hit.world[0]`, `hit.world[2]`), not at the picked data point, and is a fixed-size box. It therefore does not jump to the point. | `pick/nearest.ts:101`, `main.ts:460-496` | confirmed |
| R4 | Nearest-point search looks only at the scan containing the hit ±1. If no scan in the tile contains the hit time, only the tile's first scan is searched. | `pick/nearest.ts:73-83` | confirmed |
| R5 | **Grid tiles can never be evicted at the default budget.** Eviction starts when layers used > maximum, but allocation fails at layers used = maximum, so "over" is never reached. Once 2,048 grid tiles are resident, every new grid tile is fetched, discarded and requested again on the next frame, and the level of detail stops improving. The e2e test lowers the budget to 16, which hides this. | `tiles/Cache.ts:103`, `main.ts:184-188` | confirmed by reading; needs a test |
| R6 | Opening a second file creates a new `TileCache` without freeing the old entries' texture layers and vertex buffers. The layer free-list shrinks with every file opened. | `main.ts:536` | confirmed |
| R7 | Axis titles are at fixed screen positions. Tick labels sit only on the edges of the whole data area, so none are visible when zoomed in. | `ui/axes.ts:105-106`, `:61-66` | confirmed |
| R8 | At the exact level, unconnected points are fixed-width sticks (one pixel wide at the target distance). Centroid data never connects (`gap_mz = 0`). | `render/ExactRenderer.ts:32-41` | confirmed |
| R9 | Stick width is one pixel **at the target distance**. A stick or coarse cell much nearer the camera than the target is magnified by perspective. During zoom the camera moves through the peaks between it and the target. Most likely cause of the "very wide peaks" flash; see F10. | `main.ts:331-335`, `ExactRenderer.ts:39` | hypothesis |
| R10 | No wireframe, no ground grid lines, no orientation marker; background colour is hard-coded dark. | `main.ts:230`, `index.html:9,43` | confirmed |
| R11 | The page is a document: text dump, file input and status line above a 70 %-height canvas, one collapsible "View controls" box. No menu. | `index.html` | confirmed |
| R12 | A file being built cannot be viewed: `openFile` rejects incomplete files, and the whole build is one blocking WebAssembly call, so the worker cannot answer read requests during it. | `format/open.ts:33`, `crates/lcms-wasm/src/lib.rs:114`, `workers/buildWorker.ts:71` | confirmed |
| R13 | Small duplication: stick half-width computed twice (`main.ts:331`, `:378`); `HEIGHT = 0.35` defined in four files. | — | confirmed |

---

## Part 3 — Decisions (amend `PLAN.md` where stated)

### D1. Exact-level geometry: join to the next m/z, infer zeros across large gaps (amends B6, B7)

C++ reference: `MakeMesh.cpp:57-231` (`getJaggedMesh`: each quad runs from point j−1 to point j
in m/z and from this scan's time to the next scan's time) and `MZLoader.cpp:18-140`
(`insertZeros`: where the gap between neighbours exceeds a threshold, a zero is inserted just
after the earlier point and just before the later one).

The file format does not change. Inferred zeros are **drawing only**: they are never stored,
never picked and never reported.

For a point A in a scan, with P the previous and B the next point **of the same scan in the
same tile** (either may be absent):

- `G` = join gap. Profile or mixed data: `META.gap_mz`. Centroid data: 0 (nothing joins).
- `S0` = shoulder width. Profile or mixed: `gap_mz / 5` (the median spacing). Centroid:
  `CENTROID_SHOULDER_MZ = 0.02`. One named constant, recorded in `DECISIONS.md`.
- **Joined** (`B.mz − A.mz ≤ G`): one block from `A.mz` to `B.mz`; top edge runs from A's height
  to B's height.
- **Not joined, B present**: falling shoulder from `A.mz` to `A.mz + min(gap/2, S0)`; top edge
  from A's height down to zero.
- **Not joined, P present**: rising shoulder from `A.mz − min(gap/2, S0)` to `A.mz`; top edge
  from zero up to A's height.
- **Neighbour absent** (first or last point of the scan within this tile): profile or mixed
  data draws a **flat cap** of width `S0 / 2` at A's height (so two tiles that cut a peak meet
  without a notch); centroid data draws a shoulder of width `S0`.
- Every block runs in time from the scan's `rt` to its `rt_end`, at constant m/z (unchanged).
- **Heights are interpolated in world height**, after the gain / clamp / transform function,
  not in raw intensity. The GPU shader and the CPU twin must agree on this.
- **Minimum width**: a shoulder or cap is never narrower than half a pixel **at its own
  depth** (not at the target distance). It grows away from `A.mz`. Joined blocks have no
  minimum.

### D2. Marker: a single point

The marker is **one small cross centred on the exact data point**: world position
(`mz` of the point, its height, the scan's `rt`). It is a fixed-size screen element (about 9
pixels across: two thin lines crossing at the point, like "+"), drawn on top of the scene. It
marks a single point, not an area. No dot, no ring, no box, no outline of the block,
no area, no line to the ground. It appears only when the tile under the cursor is an exact
tile, and it jumps from point to point as the cursor moves.

### D3. Keyboard and wheel stretch shortcuts

C++ reference: `Input2.cpp:140-220`, `gui_lcms.cpp:331-345`.

| Input | Action |
|---|---|
| Ctrl + ← / → | m/z stretch down / up (C++ `xScale_slider`) |
| Ctrl + ↑ / ↓ | intensity stretch up / down (C++ `zScale_slider`) |
| Ctrl + Shift + ↑ / ↓ | time stretch up / down |
| Ctrl + wheel | m/z stretch (C++ `Input2.cpp:142`) |
| Ctrl + Shift + wheel | time stretch |

Step 0.1 slider units per key event (key repeat gives continuous change); values clamp to
[−10, 10]. Plain arrows, W, S and wheel keep their current meaning. `preventDefault` on all
of them so the browser does not scroll or zoom the page.

### D4. Menus and options

C++ reference: `gui_lcms.cpp:1688-1716` (menu bar), `:1157-1230` (`viewMenu`), `:413-470`
(`numbersBox`: "Show Grid Lines", "Axis Numbering", "Show Information Panel", "Background
Colour").

- **File**: Open… (Ctrl+O) · Open from URL… · Open demo · Stored files ▸ (each: open, delete)
  · Save a copy of the .lcms… · Properties… · Close
- **View**: Reset view · — · Show grid lines · Show axis numbering · Show information panel ·
  Show orientation marker · — · Wireframe · Show small values · Uniform lighting ·
  Intensity transform ▸ (Linear / Square root / Log) · — · Background colour ▸ (Pale grey
  (default) / White / Warm paper / Slate / Dark / Custom…) · — · View controls (the slider
  panel)
- **Help**: Controls and shortcuts… · About…

Application settings (not per file) live in one object persisted to `localStorage` key
`lcmsworld.settings`:

```ts
interface AppSettings {
  showGridLines: boolean;      // default true
  showAxisNumbers: boolean;    // default true
  showInfoPanel: boolean;      // default true
  showOrientation: boolean;    // default true
  wireframe: boolean;          // default true (C++ Render::drawWireFrame)
  showSmallValues: boolean;    // default false (C++ Settings::showBaseWireframe)
  background: string;          // "#e6e7e9" default; presets: #ffffff, #f1ece2, #788390, #14161a
  showControls: boolean;       // default false
}
```

Per-file view state (stretch, gain, camera, target) stays in `ui/store.ts` as now.

### D5. Viewing a file while it is being built (uses the reserved header flag; amends B4/B5)

- After a strip is built the builder may write a **checkpoint**: a provisional tail (META,
  TIDX, SCAN, directory) at the current end of the payload area, and a header with `flags`
  bit 0 **clear** (`tail_offset` and `file_length` describe the provisional tail).
- Provisional roots are the **strip roots** so far (no root pyramid). No provisional tile
  payloads are written.
- The next strip's payloads **overwrite** the provisional tail. Tile payload offsets never
  change, so a tile's `offset` is its stable identity across checkpoints and in the final file.
- Provisional META carries one extra key,
  `"provisional": {"bytes_consumed": n, "source_size_bytes": m}`. The final META is unchanged.
  Readers ignore unknown META keys.
- The final file must be **byte-identical** to a build without checkpoints. The sink gains a
  `truncate(len)` operation, called once at the end with the final `file_length`.

---

## Part 4 — Stages

Order: F0 → F1 → F2 → F3 → F4 → F5 → F6 → F7 → F8 → F9 → F10 → F11 → F12 → F13.
F4, F5 and F6 are independent of each other; F8, F9 and F10 need F7; F12 needs F11.

### F0 — Baseline ★

Do:
1. `git pull dropbox main`; confirm a clean tree at `9e4d67a` or later.
2. Run every standing check and record the results and durations in `PROGRESS.md`.
3. The e2e suite takes about 15 minutes. Tag the deep-zoom tests `@slow`; add
   `npm run e2e:fast` (excludes `@slow`). Stages run the fast set while working and the full
   set once at the end.
4. Add `AppSettings` (D4) as `viewer/src/ui/settings.ts`: `loadSettings()`, `saveSettings()`,
   `subscribe(fn)`, defaults as listed, `try/catch` around storage. Unit tests for defaults,
   round trip and a corrupt stored value.

Done when: checks pass; `PROGRESS.md` has the baseline; `settings.ts` tests pass.

### F1 — Correctness fixes ★

Do:
1. **R1**: remove `state.transform` as stored state. `groundCorners(t)` takes the per-frame
   transform. `render()` returns early on `!state.file` only.
2. **R2**: one formatting module `viewer/src/ui/format.ts`: `fmtMz(x)` (5 decimals),
   `fmtRtMin(seconds)` (`seconds / 60`, 3 decimals), `fmtRtSec(seconds)` (2 decimals),
   `fmtIntensity(x)`. Read-out and status line use it. Time is the **absolute** retention time.
3. **R5**: `TileCache.evict` gains a `need` argument (`{gridLayers?: number; exactBytes?:
   number}`) and frees until `used + need ≤ budget × 0.9` for that kind. `installTile` calls
   `evict(..., {gridLayers: 1})` when `allocLayer()` returns null. Tiles drawn in the current
   or previous frame are never evicted; if nothing else can be freed the tile is dropped and
   the loader marks it failed for 2 s (no fetch loop).
4. **R6**: before replacing the cache in `showFile`, call `state.cache.clear(freedGpu)`.
5. **R13**: one `stickHalfMz()` helper; `HEIGHT` exported once from `coords.ts`.

Tests:
- vitest: cache with `maxGridLayers: 8`, insert 8, request a 9th with `need` → oldest undrawn
  tile evicted; with all 8 drawn this frame → none evicted.
- e2e: with stretch sliders at +3, the ground quad's projected corners equal the projected
  data-bbox corners (add `window.lcmsGroundCorners()` debug hook).
- e2e: open file A, open file B, open file A; `lcmsState.grid` free-layer count returns to
  the value after the first open (expose a getter).
- vitest: `fmtRtMin(1774.2)` = `"29.570"`.

Done when: the four tests pass; standing checks pass.

### F2 — Application shell, menu system, background colour ★★

Do:
1. Rewrite `index.html` as a full-window application: a menu bar across the top; below it a
   row holding the canvas stage (fills the space) and the information panel (right, 280 px,
   hidden until F3 fills it); a slim build-progress bar under the menu bar (hidden when idle).
   The canvas fills its stage; use a `ResizeObserver` to request a render.
2. `viewer/src/ui/menu.ts`: a data-driven menu bar.
   ```ts
   type MenuItem =
     | { kind: "action"; label: string; shortcut?: string; run(): void; enabled?(): boolean }
     | { kind: "check"; label: string; get(): boolean; set(v: boolean): void; enabled?(): boolean }
     | { kind: "radio"; label: string; group: string; get(): boolean; choose(): void }
     | { kind: "submenu"; label: string; items(): MenuItem[] }
     | { kind: "separator" };
   function buildMenuBar(root: HTMLElement, menus: { label: string; items(): MenuItem[] }[]): void;
   ```
   Behaviour: click opens; moving across the bar switches menu while one is open; click
   outside or Esc closes; ↑ ↓ ← → Enter navigate; items are rebuilt each time a menu opens
   (so check marks and enabled states are current); ARIA roles `menubar`, `menu`, `menuitem`,
   `menuitemcheckbox`, `menuitemradio`. Keyboard events inside an open menu do not reach the
   camera.
3. `viewer/src/ui/dialog.ts`: one modal helper (title, body element, buttons) for Open from
   URL, Properties (the header and META text that is now dumped into `#app`), Controls and
   shortcuts, About.
4. Wire the menus of D4. Items whose feature arrives in a later stage are present and
   **disabled** until then (wireframe, small values, grid lines, orientation, information
   panel). The existing slider panel becomes a floating panel toggled by View ▸ View controls.
5. With no file open, the stage shows a landing overlay: "Drop an mzML or .lcms file here",
   an Open button, Load demo, and the stored-files list. Drag and drop keeps working anywhere.
6. Background colour: `gl.clearColor` from `settings.background`. Derive from its luminance:
   text / tick colour (dark on pale, light on dark) as CSS variables on the stage; ground fill
   = background shifted 6 % toward mid-grey; ground outline = text colour at 50 %. "Custom…"
   opens an `<input type="color">`.
7. Ctrl+O opens the file picker.

Tests (e2e): each top-level menu opens and closes by click and by Esc; View ▸ Uniform
lighting toggles `lcmsUi.flatLighting`; choosing each background preset changes the centre
pixel of an empty canvas to that colour (± 2/255) and survives a reload; Properties shows the
scan count; the canvas fills the window at 1280×720 and after a resize to 900×600.

Done when: tests pass; no element of the old page layout remains; **(Windows browser)** the
default background is pale and labels are readable on all five presets.

### F3 — Information panel ★

C++ reference: `gui_lcms.cpp:805-880` (right-hand panel), `Input2.cpp:781-812` (cursor read-out).

Do:
1. `viewer/src/ui/infoPanel.ts`, shown when `settings.showInfoPanel`; the stage shrinks and
   the canvas re-renders when it is toggled.
2. Sections:
   - **File**: name, spectrum mode, scans, points, m/z range, time range (minutes).
   - **Cursor**: when the pick is exact: `m/z` (`fmtMz`), `time` in minutes and in seconds,
     `intensity`, `scan` (`spectrum_index`), and the word "exact". When the pick is on a grid
     tile: the cursor's ground m/z and time, labelled "approximate — zoom in for real
     values"; no intensity is shown as real.
   - **View**: m/z, time and intensity stretch factors; detail; transform.
   - **Diagnostics** (collapsed by default): the current status-line content.
3. Remove `#readout`, `#status` and `#app` text output; errors go to a dismissible banner.
4. Values come straight from the Float64 / Float32 CPU arrays (no re-derivation from screen
   positions).

Tests: e2e — hover a known exact point via `lcmsPickAt`-style setup and check the panel's
m/z and time text against the fixture values, with time equal to the absolute retention
time; toggling the menu item hides the panel and widens the canvas.

Done when: tests pass.

### F4 — Grid lines, axis numbering and axis titles that follow the axes ★★

C++ reference: `Landscape.cpp:542-760` (`addMarkers`, number placement), `Landscape.cpp:1117`
and `:1795` (grid lines in the base mesh), `Render.cpp:878-963`.

Do:
1. Replace `ui/axes.ts` with a pure layout function plus two renderers.
   ```ts
   interface AxesLayout {
     mzLines: number[]; rtLines: number[];             // data values (m/z; seconds)
     labels: { x: number; y: number; text: string; axis: "mz" | "rt" }[];   // CSS px
     titles: { x: number; y: number; angleDeg: number; text: string }[];
   }
   function layoutAxes(input: AxesInput): AxesLayout;
   ```
2. Visible region: intersect the four viewport-corner rays with the ground (a ray that misses
   the ground uses the far data edge), take the bounding box in data coordinates, intersect
   with the data bbox.
3. Steps: 1/2/5×10^k such that neighbouring lines are at least 70 px apart on screen at the
   label end. Time lines are in minutes.
4. Grid lines: GL lines on the ground across the whole data area at each value, drawn after
   the ground and before the tiles with the depth test on (peaks hide them). Colour: text
   colour at 30 %. Shown when `settings.showGridLines`.
5. Numbers (when `settings.showAxisNumbers`): for each line, project its two ends, clip the
   segment to the stage rectangle inset by 10 px, and take the end nearer the camera. If that
   end is the data edge, place the number 14 px beyond it along the line's screen direction;
   if it was clipped by the stage border, place it just inside the border. Drop a number
   closer than 40 px to the previous one of the same axis.
6. Titles `m/z` and `time (min)`: at the midpoint between the first and last number of that
   axis, 26 px further out, rotated to the screen angle of the line through those two numbers
   (flipped if it would be upside down). Hidden when the axis has fewer than two numbers. The
   titles must not be at fixed screen positions.

Tests: vitest on `layoutAxes` with synthetic matrices — (a) whole data area in view: numbers
lie within 30 px of the projected near edges; (b) zoomed in so no data edge is on screen:
at least three numbers per axis, all inside the stage; (c) rotating the camera by 90° swaps
which screen side each title is on; (d) titles move when the camera pans. e2e: both menu
items show and hide their elements.

Done when: tests pass; **(Windows browser)** rotating the view carries the numbers and titles
round with the axes, and numbers stay visible at deep zoom.

### F5 — Orientation marker ★

C++ reference: `Render.cpp:692-758` (`drawCubeMeshDirection`: top-left, camera rotation only),
`gui_lcms.cpp:1191` ("Show Axis Marker").

Do: `viewer/src/ui/orientation.ts` — a 96×96 CSS-px 2D canvas (device-pixel-ratio aware) in
the top-left of the stage, `pointer-events: none`. Draw three arrows from the centre using
only the rotation part of the view matrix (orthographic): +x "m/z" (increasing m/z), +z
"time" (increasing time), +y "int." (intensity). Draw back to front; an arrow pointing away
from the viewer is drawn at 50 % opacity. Colours from the stage text colour. Redraw only
when azimuth or elevation changes. Shown when `settings.showOrientation`.

Tests: vitest on the pure function returning the three 2D arrow tips for a given azimuth and
elevation (at azimuth 0 the m/z arrow points right; "int." always points up; rotating the
azimuth by 180° reverses the m/z and time arrows). e2e: menu toggle shows and hides it; it
stays in place while the camera pans and zooms.

Done when: tests pass.

### F6 — Stretch shortcuts ★

Do: implement D3 in `camera/input.ts` through new hooks `adjustStretch(axis, delta)`; the
slider panel refreshes and the view is saved, exactly as when a slider is dragged. List the
shortcuts in Help ▸ Controls and shortcuts.

Tests (e2e): each of the five inputs changes the right `lcmsUi` field in the right direction
and clamps at ±10; plain arrow keys still pan; the page does not scroll or zoom.

Done when: tests pass.

### F7 — Exact-level geometry: join to next m/z, inferred zeros ★★★

Implements D1. Read `ExactRenderer.ts`, `workers/tileWorker.ts:81-99`, `pick/surface.ts`.

Do:
1. Pure reference function first, `viewer/src/render/exactShape.ts`:
   ```ts
   interface ShapeParams { joinGap: number; shoulder: number; profile: boolean; minHalfWidthMz: number }
   /** The up-to-two pieces drawn for point i of a scan slice [off, off+count). */
   function pieces(mz: Float64Array, off: number, count: number, i: number, p: ShapeParams):
     { x0: number; x1: number; h0: 0 | 1; h1: 0 | 1 | 2 }[];   // h: 0 zero, 1 this point, 2 next point
   /** World-height fraction at m/z `x` within the scan slice (0 where nothing is drawn). */
   function heightAt(mz, heights, off, count, x, p): number;
   ```
   Unit tests cover: joined run; gap larger than `G` (two shoulders, zero between); single
   point; first and last point with profile (flat cap) and centroid (shoulder); duplicate m/z
   values; minimum width.
2. Instance buffer: the worker writes `[dummy, p0 … pn−1, dummy]` (dummy has `rt0 = −1`).
   Three attributes read the same buffer: `aP` at byte offset 0, `aA` at 16, `aB` at 32,
   stride 16, divisor 1, instance count n. "Same scan" is `rt0` and `rt1` equal and `rt0 ≥ 0`.
3. Unit mesh: two boxes (`sub` = 0 segment / falling side, `sub` = 1 rising side), corner
   attribute `vec4 (u, v, w, sub)`, top + four sides each, no bottom. A piece that does not
   exist is emitted outside the clip volume.
4. Vertex shader implements D1 exactly as `pieces()` does. New uniforms: `uJoinGap`,
   `uShoulder`, `uPxScale` (= `2·tan(fov/2) / stage height in CSS px`). Minimum half-width in
   world units = `clip.w × uPxScale × 0.5`, where `clip` is the projected position of the
   piece's own ground centre. Remove `uStickHalfWidth` and `uGapMz`.
5. `pick/surface.ts` exact branch calls `exactShape.heightAt` (minimum width from the pixel
   size at the target distance is acceptable on the CPU side).
6. Record the amended rule in `DECISIONS.md`.

Tests: the unit tests above; the existing `pick.test.ts` and `s10` / `s11` e2e updated to the
new shapes (do not delete assertions — replace expected values and say why in `PROGRESS.md`);
a new e2e on a synthetic profile file: at deep zoom a horizontal pixel scan across one
profile peak finds a single continuous coloured run (no background gaps between neighbouring
points); on a synthetic centroid file each point's coloured width doubles when the m/z
stretch doubles (not fixed width).

Done when: tests pass; **(Windows browser)** on `datasetA…mzML` (profile) peaks are continuous
with no notches at tile joins; on the centroid datasetB file points widen as you zoom in.

### F8 — Snap marker and nearest point ★★

Implements D2. C++ reference: `MZData::findClosest`, `Landscape::findDataPoint`,
`Input2.cpp:781-812`.

Do:
1. `pick/nearest.ts` exact branch:
   - Candidate scans: the scan whose `[rt, rt_end)` contains the hit time (binary search on
     the tile's scan list; if none, the scan with the nearest boundary), plus two scans each
     side.
   - In each, binary search `hit.mz` and take up to 32 points each side.
   - Distance is measured in **screen pixels between the cursor position and the projection
     of the point itself**: world (`mz`, the point's height, the scan's `rt` clamped so that a
     cursor anywhere along the block's length counts as on it — use the hit's time clamped
     into `[rt, rt_end]` for the distance only).
   - Return the real point: `mz` (Float64), `rt` (scan start), `intensity` (Float32),
     `scanId`, `spectrumIndex`, and `world` = position of the point itself computed in
     doubles relative to the target: (`mz`, height, scan `rt`).
2. Marker: remove `drawMarker` and its box. Add one absolutely positioned element in the
   stage: a small cross ("+", 9 px across, 1.5 px lines) whose centre is the point, outlined in the opposite tone so it reads on any
   background, placed at the projection of `pick.world`. It is a **single point**: no box, no
   block outline, no ground line, no area highlight. Hidden when the pick is not exact or the
   point projects outside the stage.
3. The information panel (F3) shows this point's values.

Tests: vitest — for a synthetic tile, a cursor placed 3 px from point k's projection returns
point k; a cursor on a long block far from the scan start still returns that block's point;
`world` equals the point's own coordinates, not the hit's. e2e — moving the cursor across
three neighbouring points moves the marker element to three distinct positions that match the
projections of those points within 1 px; over a grid tile the marker is hidden.

Done when: tests pass; **(Windows browser)** at the highest detail the cross jumps to the nearest
real point and the panel shows that point's m/z and time.

### F9 — Wireframe ★★

C++ reference: `GLMesh.cpp:97-129` (two lines per quad; lines on very low values removed
unless "Show Small Values"), `Render.cpp:1278-1295` (alpha), `Render.cpp:640-680`.

Do:
1. Exact tiles: a second index buffer over the F7 unit mesh drawn with `gl.LINES`, instanced
   with the same per-tile vertex arrays: the four top edges of each piece and the two
   vertical edges at its start. Same vertex shader (a uniform selects line mode).
2. Grid tiles: a line index buffer over the shared grid mesh: for each cell the edge to the
   next column and the edge to the next row.
3. Fill passes enable `gl.polygonOffset(1, 1)` so lines pass the depth test. Line pass:
   blending on, depth writes off, drawn after all fills.
4. Line colour = the shaded surface colour mixed 55 % toward black. Alpha = 0.6 × fade, where
   fade rises from 0 to 1 as the on-screen width of the piece or cell goes from 3 px to 8 px
   (so distant, dense areas do not turn dark). Skip the draw call when the tile's fade is
   below 0.02.
5. Lines whose top is below 0.2 % of the full height scale are not drawn unless
   `settings.showSmallValues`.
6. Enable the two menu items.

Tests: e2e — at deep zoom on the synthetic profile file, toggling Wireframe changes the image
and the pixels along a block's top edge are darker than the block's face; zoomed fully out,
toggling Wireframe changes fewer than 1 % of pixels; `lcmsStats()` gains `lineDraws`.

Done when: tests pass; **(Windows browser)** edges of individual data points are clearly
visible at the highest detail, frame rate at default detail is not visibly worse.

### F10 — Zoom flash: reproduce, classify, fix ★★★

Symptom (user report): while zooming in, single frames show very wide peaks.

Working hypothesis (R9, not reproduced): geometry much nearer the camera than the target is
magnified. Sticks were one pixel wide at the target distance, so a stick at a tenth of that
distance is ten pixels wide; a coarse grid cell under the camera fills the screen until its
children load. Wheel zoom moves the camera in jumps through the peaks between it and the
target, so the effect lasts a frame or two. F7's per-depth minimum width removes the stick
part. Two other candidates must be ruled out: (b) a coarser ancestor redrawn for a frame
because a child was evicted (R5 territory); (c) anything else.

Do:
1. **Instrument.** `window.lcmsFrameLog` (ring buffer, 600 frames): frame number, camera
   distance, drawn tiles (index, kind, level), evictions this frame, wanted count, and the
   smallest eye-space depth of any drawn tile box divided by the camera distance.
   `window.lcmsZoomProbe(notches)`: applies wheel notches one per frame; after each render
   reads the framebuffer, computes the fraction of non-background pixels, and returns the
   frames where that fraction differs from **both** neighbours by more than 0.08, with PNG
   data URLs of those frames.
2. **Reproduce** on the user's files in the Windows browser (supervisor or user; record the
   file, starting view and settings in `PROGRESS.md`). Run the probe with F7's minimum-width
   change switched off by a debug flag, then on.
3. **Classify** each flagged frame from the log: near geometry (smallest depth ratio < 0.3),
   ancestor redraw (a drawn tile's level is lower than the previous frame's for the same
   area, or evictions > 0), or other. Write the result in `PROGRESS.md`. If the cause is
   "other", stop and report; do not guess a fix.
4. **Fix, near geometry**: in both fragment shaders (and the line pass), with
   `r = eye-space depth / camera distance`: discard when `r < 0.15`; between 0.15 and 0.40
   discard by a 4×4 ordered-dither threshold so near geometry dissolves instead of popping
   (no blending or sorting needed). Constants named and recorded.
5. **Fix, ancestor redraw**: covered by F1 step 3 (recently drawn tiles are not evicted). If
   the log still shows it, add: a parent that was replaced by its children stays replaced
   while all of them remain resident, even if one frame's selection would step back.
6. Keep the frame log and probe as debug hooks.

Done when: the probe reports no flagged frames over 200 notches in and out on
`datasetA…mzML` and on the centroid datasetB file **(Windows browser)**; the classification and
before/after results are in `PROGRESS.md`; standing checks pass.

### F11 — Builder: resumable session and checkpoints (Rust) ★★★

Implements D5 in `crates/lcms-core/src/builder.rs`. Read `run()` (`:261-333`),
`build_strip` (`:389`), `finish` (`:788`) first.

Do:
1. Public API (the existing `build()` stays, implemented on top of it):
   ```rust
   pub enum StepStatus { Working, StripBuilt, InputEnded }
   pub struct BuildSession<S: ScanSource, K: Sink> { /* owns source, sink, options, strip state */ }
   impl<S: ScanSource, K: Sink> BuildSession<S, K> {
       pub fn new(source: S, sink: K, options: BuilderOptions) -> Self;
       /// Pull at most `max_scans` scans. Returns early when a strip has been built
       /// or the input has ended (the final partial strip is built before InputEnded).
       pub fn step(&mut self, max_scans: usize) -> Result<StepStatus, BuildError>;
       /// Write a provisional tail and header (D5). Does not change builder state.
       pub fn checkpoint(&mut self) -> Result<CheckpointInfo, BuildError>;
       pub fn finish(self) -> Result<BuildSummary, BuildError>;
       pub fn bytes_consumed(&self) -> u64;
       pub fn scans_done(&self) -> u64;
   }
   pub struct CheckpointInfo { pub tail_offset: u64, pub file_length: u64, pub scan_count: u64, pub tile_count: u64 }
   ```
2. Factor the tail writer out of `finish` so that `checkpoint` and `finish` share it:
   `write_tail(&mut self, roots: &[usize], complete: bool)`. Levels are computed into a local
   vector (the checkpoint must not mutate node levels or call `merge_roots`).
3. `Sink` gains `fn truncate(&mut self, len: u64) -> Result<(), BuildError>` (default: no-op is
   **not** allowed; implement for `VecSink` and `FileSink`). `finish` calls it with
   `file_length`.
4. Provisional META: add the `provisional` key (D5). The Rust META decoder must accept and
   ignore unknown keys; `verify` gains `--allow-incomplete` which checks structure and accepts
   a clear flag, a provisional key, and strip roots as roots.
5. CLI: `lcms build --checkpoint-secs <n>` writes a checkpoint after a strip when at least
   `n` seconds have passed since the last one.

Tests (Rust):
- For three synthetic presets: build with `step(7)` loops and a checkpoint after every strip
  → final bytes identical to plain `build()`.
- After each checkpoint the sink content decodes: header flag clear, directory valid, TIDX
  children contiguous and in range, SCAN count = META `scan_count`, every tile payload
  inflates. Tile offsets present at checkpoint k are present with the same record contents
  (except index, `first_child` and `level`) at checkpoint k+1 and in the final file.
- `checkpoint` twice in a row writes identical bytes.
- All existing builder tests pass unchanged.

Done when: tests pass; `lcms verify --source` still passes on `test.mzml` and the datasetA
file built with `--checkpoint-secs 1`, and the outputs are byte-identical to builds without
the flag.

### F12 — Viewing while building (WebAssembly, worker, viewer) ★★★

Do:
1. `crates/lcms-wasm`: a `#[wasm_bindgen]` class `WasmBuild` wrapping
   `BuildSession<MzmlReader<ReadAdapter>, JsSink>`: `new(read, input_len, write, truncate,
   options_json)`, `step(max_ms: f64) -> u32` (loops `session.step(16)` until the time budget
   is used or the status is not `Working`), `checkpoint() -> String` (JSON `CheckpointInfo`),
   `finish() -> String`, `bytes_consumed()`, `scans_done()`. Keep the old `build` function.
2. `workers/buildWorker.ts`:
   ```
   loop: status = b.step(40)
         if StripBuilt and (first strip or ≥ 1.5 s since last checkpoint): info = b.checkpoint(); post {type:"checkpoint", info}
         post progress (≤ 5 per second)
         if InputEnded: break
         await a zero-delay turn (MessageChannel) so read requests are served
   b.finish(); post {type:"done"}
   ```
   Read service: the worker accepts `MessagePort`s (`{type:"attach", port}`); each port takes
   `{id, offset, length}` and answers `{id, bytes}` (transferred) by reading the sync access
   handle. Reads are served only between steps, so they always see whole strips. After
   `done` the worker keeps serving until told to close. Cancel deletes the partial file as now.
3. Viewer:
   - `io/ByteSource.ts`: `PortSource` (request / response over a port).
   - `tileWorker.ts` accepts a port as its source (sent once in the init message).
   - `openFile(source, { allowIncomplete: true })`; `LcmsFile.provisional` holds the
     provisional key when present.
   - `TileCache.remap(oldTidx, newTidx)`: re-key entries by tile `offset`; entries whose
     offset is absent from the new index are freed; `firstChild` / `childCount` refreshed.
   - `swapFile(newFile)`: remap the cache, give the tile workers the new scan table, keep
     camera, target and settings, request a render. Called on every checkpoint and once on
     `done` (then the source becomes the stored file and the build worker is closed).
   - First checkpoint: the file opens automatically and the view resets. Later checkpoints
     never move the camera.
   - Extent while building: estimated end time = `rt_min + (rt_max − rt_min) ×
     source_size_bytes / bytes_consumed`. The transform, ground, axes and target clamp use the
     estimate; the ground beyond the built part is drawn 50 % lighter with a line at the
     build frontier.
   - Progress bar text: "building — 34 % — showing the part converted so far".
4. Data appears **a strip at a time**: nothing is shown for a strip until its checkpoint.

Tests:
- vitest: `remap` keeps entries whose offsets survive and frees the rest.
- e2e (debug options `strip_max_scans: 20` and a per-step delay): before `done`, the canvas
  shows data and `lcmsStats().draw > 0`; the number of scans in the open file increases
  through at least three checkpoints; the camera distance set by the test after the first
  checkpoint is unchanged at the end; after `done` the stored file is byte-identical to the
  native build and the view equals opening that file directly.
- e2e: cancel during a build with a partial view open closes the view and leaves no stored
  file.

Done when: tests pass; **(Windows browser)** dropping the 5.8 GB profile file shows the first
strip within about 10 seconds, strips keep appearing while you navigate, and tile loading
stays responsive during the build.

### F13 — Acceptance ★

Do: run the full standing checks, then the checklist below in the Windows browser on the
datasetA (profile) and datasetB centroid files. Record each line as pass / fail / not run in
`PROGRESS.md`. Update `README.md` (controls, menus, viewing while building) and `SETUP.md`
if any tool or path changed.

| # | Request | Stage | Check |
|---|---|---|---|
| 1 | Proper menu system | F2 | File / View / Help menus work by mouse and keyboard |
| 2 | m/z and time labels follow the axes | F4 | rotate the view: numbers and titles move with the axes |
| 3 | Orientation widget, can be disabled | F5 | visible top-left, tracks rotation, View menu hides it |
| 4 | Large file shows in strips while loading | F11, F12 | strips appear during the build, never single scan lines |
| 5 | Marker jumps to the closest real point | F8 | a small cross centred on the point; no box or area |
| 6 | Information panel shows real m/z and time, can be switched off | F3 | values match `lcms dump-tile` for the hovered point; absolute time |
| 7 | Ctrl + arrows stretch | F6 | each axis responds |
| 8 | Options: grid lines, axis numbering, information panel | F2–F4 | three View menu check items |
| 9 | Points stretch to the next m/z; zeros inferred over large gaps | F7 | continuous profile peaks; centroid width follows zoom |
| 10 | Wireframe | F9 | point edges visible at highest detail; menu toggle |
| 11 | Base colour stretches with the view | F1 | ground matches the data at any stretch |
| 12 | No flashes while zooming | F10 | zoom probe reports none |
| 13 | Pale neutral background, changeable | F2 | default pale grey; presets and custom colour persist |

---

## Part 5 — Supervisor checks per stage

1. Read the stage's `PROGRESS.md` entry; every "Done when" line must have evidence (command
   output or a named test), not a statement.
2. Re-run the standing checks yourself.
3. `git diff --stat` on `viewer/tests`, `viewer/e2e` and `crates/**/tests`: any removed or
   loosened assertion must be explained in `PROGRESS.md`. F7 is the only stage expected to
   change existing expected values.
4. F7, F8: confirm that `exactShape.ts` is the only place the shape rule is written in
   TypeScript and that the shader comments point to it.
5. F8: open the page and confirm the marker is one small cross centred on the data point. Reject
   any dot, ring, box, outline or area highlight.
6. F11: confirm byte-identical outputs with `cmp` on real files, not only in unit tests.
7. Run the **(Windows browser)** items, or ask the user to.

---

## Part 6 — Not in this plan

Annotations (mzid / mzTab), camera sharing, colour schemes, display-range filters,
screenshots, intensity axis numbering, touch input: `PLAN.md` Part E, Phase 2 onward.
Server-side conversion and live acquisition: Phase 5 (F11's checkpoints are its foundation).
