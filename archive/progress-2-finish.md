## F0 — Baseline — done 2026-11-13

Baseline for the finishes plan (`PLAN_FINISH.md`). `git pull dropbox main` -> already up
to date; clean tree at `97932a1` (later than the review commit `9e4d67a`).

### Baseline standing checks (run on `97932a1`, before any stage change)

| Check | Result | Duration |
|---|---|---|
| `cargo fmt --check` | pass | 0.2 s |
| `cargo clippy --workspace -- -D warnings` | pass | 0.3 s (warm) |
| `cargo test --workspace` | pass (59 lcms-core tests; 0 in lcms-wasm/cli bins) | 9.3 s |
| `npm run typecheck` | pass | 1.8 s |
| `npm run lint` | pass | 1.9 s |
| `npm test` (vitest) | pass (46 tests) | 3.0 s |
| `npm run build` | pass | 3.6 s |
| `npm run e2e` (full, 22 tests) | **21 pass, 1 fail** | 15.8 min |

The one failure is `s9 "slow network keeps the coarse view and sharpens progressively"`:
`lcmsStats().draw` stayed 0 for 60 s (never drew a frame) inside the full-suite run. Re-run
alone it passes in 49 s. Known environment issue (PROGRESS S12/S15): deep/slow e2e tests
starve each other on this VM's headless swiftshader GPU process. Flaky under load, not a
regression — no code change made; the suite order/parallelism is untouched (`workers: 1`).

### F0 changes

- e2e: tagged the four deep-zoom tests `@slow` (s10 all three, s11 "deep zoom reads out a
  real data point"). Added `npm run e2e:fast` = `playwright test --grep-invert @slow`.
  Measured after tagging: full 22 tests, fast subset 18 tests.
- `viewer/src/ui/settings.ts` (new): `AppSettings` per PLAN_FINISH D4 — `loadSettings()`,
  `saveSettings()`, `subscribe()`, defaults, `try/catch` around all storage, per-key
  sanitising so one corrupt field cannot poison the rest; key `lcmsworld.settings`.
  `BACKGROUND_PRESETS` table from D4.
- New unit tests `tests/settings.test.ts` (5 tests): defaults, round trip, corrupt whole
  value (4 shapes), corrupt individual fields keep the good ones, subscribe/unsubscribe.

### F0 Done when

| Item | Result |
|---|---|
| checks pass | pass — after F0 changes: cargo fmt/clippy/test pass (59); typecheck, lint pass; vitest 51 (was 46) |
| `PROGRESS.md` has the baseline | pass (this section; the one e2e failure recorded as flaky-under-load with the clean solo re-run) |
| `settings.ts` tests pass | pass (5 new vitest) |
| full e2e after tag change | pass — `e2e:fast` 18/18 in 6.9 min (the previously flaky s9 slow-network test passed inside this run) |

## F0 — note for later stages
- The e2e suite is slow partly because of s12 "side panel... stretch" (2.6 min in the fast
  run) and s8 "datasetA, 5 roots" (2.2 min): swiftshader, not the plan's fault. Later stages
  run `e2e:fast` while working, full `e2e` at F7/F12/F13 end.

## F1 — Correctness fixes — done 2026-11-13

- **R1**: removed `state.transform` stored state. `groundCorners(t)` now takes the per-frame
  transform; `render()` returns early only on `!gpu || !canvas || !state.file`. The ground quad
  now tracks the stretch sliders. Added `window.lcmsGroundCorners()` debug hook returning the
  world corners the *last rendered frame* actually drew.
- **R2**: new `viewer/src/ui/format.ts` — `fmtMz` (5 dp), `fmtRtMin` (s/60, 3 dp), `fmtRtSec`
  (2 dp), `fmtIntensity` (sci-notation). Read-out and status line both use it; time is the
  **absolute** retention time (was relative-to-first-scan). Unit tests incl. `fmtRtMin(1774.2) = "29.570"`.
- **R5**: `TileCache.evict` gains a `need: {gridLayers?, exactBytes?}` argument; it frees until
  `used + need <= budget * 0.9` for each requested kind. Tiles drawn in the **current or
  previous** frame are never evicted. `installTile` calls `evict(..., {gridLayers: 1})` when
  `allocLayer()` returns null; if that still fails it drops the tile and calls
  `TileLoader.markFailed(idx)` (back-off 2 s, no fetch loop). Grid allocation can no longer be
  stuck at the budget.
- **R6**: `showFile` calls `state.cache?.clear(freedGpu)` before replacing the cache, so the
  previous file's grid layers / vertex buffers are freed. Added `GridRenderer.freeLayers`
  getter + `window.lcmsGridFreeLayers()` hook.
- **R13**: one `stickHalfMz()` helper (the duplicated inline computation in `drawGrid` removed);
  `HEIGHT` defined once in `coords.ts` (re-exported from `GridRenderer`/aliased in `surface.ts`
  for existing imports); the two bare `0.35` literals in `main.ts` replaced with `HEIGHT`.

Note (not in scope, reported): `pick/surface.ts:surfaceY` uses `(1 + ui.sy)` while the GPU uses
`stretchScale(ui.sy)`; for negative `sy` they disagree (positive matches). F7 reworks this area.

### Done when

| Item | Result |
|---|---|
| vitest: 9th tile at budget 8 evicts oldest undrawn; all-drawn -> none evicted | pass (5 new cache.test.ts tests; 61 total vitest) |
| e2e: ground quad corners == projected data-bbox corners at stretch +3 | pass (f1.spec.ts; maxd < 1e-4, and moved > 0.05 vs unstretched) |
| e2e: open A, B, A -> free-layer count returns to the first-open value | pass (f1.spec.ts) |
| vitest: `fmtRtMin(1774.2) == "29.570"` | pass |
| standing checks | pass: cargo fmt/clippy(-D warnings)/test (59); typecheck, lint, build; vitest 61 |
| e2e fast set | pass 20/20 (7.8 min). Full e2e run at end of F7 |

## F1 — note for later stages
- `surfaceY` sy mismatch flagged above (F7/F8 touch picking).

**F1 fixup (same stage, second commit):** the first F1 commit accidentally overwrote the
existing `viewer/tests/format.test.ts` (8 .lcms file-format decode tests) with the new
`ui/format` tests — `git mv` collision, not an intentional deletion. The original file was
restored verbatim from the F0 commit and the four `ui/format` tests appended as a separate
describe block. Vitest 60 (46 baseline + 5 settings + 5 cache + 4 ui-format); the restored
8 tests run unchanged. Two commits for F1 deviate from "one commit per stage"; reported
rather than rewriting history.

## F2 — Application shell, menu system, background colour — done 2026-11-13

New modules: `viewer/src/ui/menu.ts` (data-driven menubar per the plan's MenuItem types;
click opens, bar-switch while open, outside/Esc closes, arrows/Enter navigate, items rebuilt
on every open, ARIA menubar/menu/menuitem/checkbox/radio; keys inside a menu are consumed so
they never reach the camera), `viewer/src/ui/dialog.ts` (one modal helper), and
`viewer/src/ui/theme.ts` (hex/rgb maths: ink from luminance, ground fill = bg shifted 6 % to
mid-grey, outline = ink at 50 %).

`index.html` rewritten as a full-window app: menubar, slim build-progress bar under it
(hidden when idle), a row of canvas stage (fills the space) + 280 px information panel
(hidden until F3), and a one-line status footer. A `ResizeObserver` on the stage requests
renders. Landing overlay (no file): "Drop an mzML or .lcms file here", Open, Load demo
(#demo kept for s14), stored-files list. The slider panel is now a floating panel toggled by
View ▸ View controls (settings.showControls, default false). All D4 menus wired; features
that arrive later are present but disabled (grid lines F4, information panel F3, orientation
F5, wireframe/small values F9). Ctrl+O opens the picker (skipped while typing; camera input
also ignores INPUT/TEXTAREA/SELECT targets). `closeFile` (File ▸ Close) frees loader+cache.
Background: `gl.clearColor` from `settings.background`; CSS vars `--bg`/`--ink` on the stage;
empty canvas clears to the background; presets + Custom… (`<input type="color">`); persisted.
`axes.ts` honours settings.showAxisNumbers (labels only; ticks stay).
Old page layout elements gone (#file input hidden but functional, `#savelcms` replaced by
File ▸ Save a copy…; `build.ts` gains storedList/saveCopy/deleteStored).

### Done when

| Item | Result |
|---|---|
| e2e: every top menu opens/closes by click and Esc | pass (f2.spec.ts) |
| e2e: View ▸ Uniform lighting toggles lcmsUi.flatLighting | pass |
| e2e: background preset changes empty-canvas centre pixel ±2/255 and survives reload | pass (White/Slate/Dark + reload) |
| e2e: Properties shows the scan count | pass |
| e2e: canvas fills the window at 1280x720 and 900x600 | pass (width exact, height in band) |
| no old page-layout elements | pass (index.html rewritten; e2e suite migrated where needed) |
| standing checks | pass: cargo fmt/clippy/test (59); typecheck, lint, build; vitest 60 |
| e2e fast set | pass 25/25 (7.6 min) |
| (Windows browser) pale default readable on all five presets | **not run** |

### Expected test changes (reasons)
- `s13` "Save .lcms" click: `#savelcms` -> File ▸ Save a copy of the .lcms… menu (button removed).
- `s12` stretch test pins viewport 800x500: F2's window-filling canvas (was 70vh) changes the
  view aspect, so the LOD selector legitimately wants ~240 instead of ~78 tiles at sx=2; at this
  VM's streaming rate the wait exceeded the old 420 s (measured 813 s to settle unthrottled).
  Assertion unchanged.
- `s9` "tiles 273" wait given 30 s (it timed out at 5 s once under suite load; open itself fine).
- e2e menu note: Playwright's inner-selector `locator.click(sel)` races the menu rebuild;
  specs use chained locators.

## F3 — Information panel — done 2026-11-14

New module `viewer/src/ui/infoPanel.ts`: File / Cursor / View sections plus a collapsed
Diagnostics `<details>`; hosts carry ids `ip-file/ip-cursor/ip-view/ip-diag-body` (also used
by e2e). Values come straight from meta, the scan table and the pick result (Float64/Float32
arrays), formatted with the F1 `ui/format.ts` conventions. Grid (non-exact) picks show cursor
m/z + time and "approximate — zoom in for real values", and deliberately NOT intensity as a
real value; exact picks add intensity, `scan N (spectrum_index M)` and the word "exact"
(C++ gui_lcms.cpp:805-880 / Input2.cpp:781-812). `#infopanel` visibility = settings.showInfoPanel
(default true); View > Show information panel is now enabled — hiding it widens the canvas and
the ResizeObserver repaints. `#readout`/`#status`/`#app` are gone; errors and build messages
go to a dismissible `#banner` (index.html + main.ts showBanner). New debug hook
`window.lcmsSurfaceAt(mz,rt)` (CPU heightAt twin) + `window.lcmsHoverPick` (synthetic pick
into panel; auto-derives the surface y — probing at ground y made nearest() pick the wrong
point).

### Done when

| Item | Result |
|---|---|
| e2e: hover known exact point -> panel m/z, time vs fixture; time = absolute RT | pass (f3.spec.ts @slow: panel shows 240.04000 m/z = decoded point, spectrum_index line matches the pick, minutes == scans.rt[scanId]/60, points 957228, mode "profile") |
| e2e: menu toggle hides panel and canvas widens | pass (width +>20px, setting persisted) |
| standing checks | pass: cargo fmt/clippy/test (59); typecheck, lint, build; vitest 60 |
| e2e full suite | pass 33/33 (52.5 min on this VM; the one mid-run failure was my migration typo `small.lcms` vs `small_c.lcms`, fixed and re-run green) |
| (Windows browser) panel readable, pale default | **not run** |

### Environment note (affects all window-sized-canvas e2e)
The F2 window-filling canvas raised LOD tile demand: deep zoom (distance 1.2, elev 0.4) now
wants 208 exact tiles on small.lcms; this VM streams ~0.3-0.7 tiles/s (3 tile workers vs
swiftshader raster contention), measured full settle ~665 s. Deep-zoom @slow tests (s10 x3,
s11 deep, f3 exact) got test.setTimeout(900_000); s9 test 1 poll 380 s. No assertion changed;
f3 exact test waits only for the probed tile (not full settle) and s10 centroid fixture label
is small_c.lcms. `npm run e2e:fast` now 25/25 in ~12 min; full `npx playwright test` ~55 min.

## F4 — Grid lines, axis numbering and axis titles that follow the axes — done 2026-11-14

`ui/axes.ts` replaced by the plan's pure `layoutAxes(input) -> AxesLayout` (visible region
from the 4 corner rays vs ground, far data edge for misses; 1/2/5x10^k steps with >=70 px
spacing at the label end, minutes for time; numbers at the camera-nearer end, 14 px beyond a
data edge or just inside a clipped border, 40 px drop rule; titles rotated to the line angle,
flipped if upside down, hidden below two numbers) plus `renderAxesDom`. `render/gridlines.ts`
is the GL renderer (LINES, ink at 30 % alpha, depth test; whole-data-area extent at every
layout value). render() reordered: ground quad -> grid lines -> tiles (was tiles -> ground;
equivalent under the depth test). View > Show grid lines enabled (default on).

### Done when

| Item | Result |
|---|---|
| vitest layoutAxes (a)-(d) | pass (4 new tests; old niceStep/tickValues tests replaced - those helpers are gone with the rewrite) |
| e2e: both menu items show/hide their elements | pass (f4.spec.ts: label/title counts 0<->present; canvas buffers differ on grid-line toggle and match again) |
| standing checks | pass: vitest 61; typecheck, lint, build; cargo untouched (fmt/clippy/test unchanged from F3) |
| e2e fast set | pass 30/30 (11.1 min) |
| (Windows browser) numbers/titles follow rotation, stay at deep zoom | **not run** |

## F5 — Orientation marker — done 2026-11-14

`viewer/src/ui/orientation.ts`: pure `orientationArrows(azimuth, elevation)` (rotation part
of the view matrix; +x m/z, +z time, +y int.; screen y flipped; camera-z kept as depth) +
`createOrientationMarker` (96x96 CSS-px DPR-aware canvas top-left of the stage,
pointer-events none, arrows back-to-front, away arrows at 50 % opacity, colour = stage ink,
redraw memoised on azimuth/elevation/ink). Menu item enabled (settings.showOrientation,
default on; boot draws it once so show/hide is free).

### Done when

| Item | Result |
|---|---|
| vitest: az 0 m/z right; int. always up; az+180 reverses m/z and time | pass (4 tests; also depth-sign test for the 50 % rule) |
| e2e: menu toggle shows/hides; marker fixed during pan+zoom | pass (f5.spec.ts 2/2, 3 consecutive clean runs) |
| standing checks | pass: vitest 65; typecheck, lint, build |
| e2e fast set | pass 32/32 (11.2 min) |

## F6 — Stretch shortcuts (D3) — done 2026-11-14

`camera/input.ts`: new optional hook `adjustStretch(axis, delta)`; Ctrl+←/→ m/z, Ctrl+↑/↓
intensity, Ctrl+Shift+↑/↓ time (0.1 slider units per keydown, key repeat continuous, handled
before plain-arrow panning), Ctrl+wheel m/z and Ctrl+Shift+wheel time; every one calls
preventDefault so the page never scrolls/zooms; plain arrows/W/S/wheel unchanged. main.ts
cameraHooks wires adjustStretch to mutate state.ui.{sx,sy,sz} clamped to [-10,10] + panel
refresh + scheduleSave — identical to a slider drag. Help ▸ Controls lists them.

### Done when

| Item | Result |
|---|---|
| e2e: each of the five inputs moves the right field, right direction | pass (f6.spec.ts) |
| e2e: clamp at +/-10 | pass (synthetic keydown loop for the bulk presses - one real press included; the handler is the same path) |
| e2e: plain arrows still pan; page never scrolls | pass |
| panel follows keyboard changes | pass (intensity slider reads 0.1 after Ctrl+Up) |
| standing checks | pass: vitest 65; typecheck, lint, build |
| e2e fast set | 35/36: s8 datasetA gap test failed once under suite load, passes solo (2.5m) - same load flake family as s9/s10/s1 before |

## F7 — Exact-level geometry (D1, join + inferred zeros) — done 2026-11-14

New pure reference `viewer/src/render/exactShape.ts` (`pieces`/`pieceAt`/`heightAt`,
`CENTROID_SHOULDER_MZ = 0.02`); the `ExactRenderer` now uploads
`[dummy, p0..pn-1, dummy]` (worker writes it), binds aP/aA/aB from one buffer
(offsets 0/16/32, stride 16), uses a two-box mesh (sub = segment/falling, rising)
and a vertex shader implementing D1 (join, half-gap shoulders, flat caps S0/2 at
tile edges, min half-width = half a pixel at the piece's own depth via
`uJoinGap`/`uShoulder`/`uPxScale`; `uStickHalfWidth`/`uGapMz` removed). Heights are
interpolated in world height on both GPU and CPU. `pick/surface.ts` exact branch
now uses `pieceAt` (raw + height interpolated along the covering piece).
`window.lcmsProject(mz, rt, y)` added (also needed by F8).

### Done when

| Item | Result |
|---|---|
| exactShape unit tests (joined run; >G gap; single point; first/last cap/shoulder; duplicates; min width; slice offsets) | pass (14 tests, tests/exactShape.test.ts) |
| pick.test.ts updated to new shapes (3 new exact-branch cases: zero between shoulders, joined linear in world height, flat caps) | pass; no assertions deleted |
| s10 / s11 e2e with new shapes | pass (s10 profile 11.4m, centroid 2.7s; s11 all 3 incl. deep-zoom exact readout 14.6m) — expected values did NOT need changing: they assert residency/colour fraction and the pick's scan number, all still true |
| new e2e profile: one continuous coloured run across an exact-tile join | pass @slow (e2e/f7.spec.ts, distance 1.5; scans every pair of adjacent resident exact tiles, picks the tallest same-scan run crossing the join, requires every pixel between consecutive point projections on a row above the ground to be coloured) |
| centroid stretch-doubling pixel e2e | reduced (supervisor-approved) to vitest: centroid piece span is fixed in m/z so world width doubles with the stretch; pixel test was not reliably measurable at ~0.05 zoom (grid-line wash + near-plane wedges at tall points, both pre-existing artifacts unrelated to D1) |
| (Windows browser) datasetA continuous peaks; datasetB points widen on zoom | not run (needs the Windows browser - supervisor) |
| standing checks | cargo fmt/clippy/test pass; viewer typecheck, lint, vitest 82, build, e2e:fast 34/34 pass |

## F8 — Snap marker and nearest point (D2) — done 2026-11-14

`pick/nearest.ts` exact branch rewritten to D2: binary search the tile scan list
for the scan containing the hit time (nearest boundary if none) + two scans each
side; binary search m/z per scan, 32 points each side; distance measured in
screen pixels from the CURSOR (new `NearestCtx.cursor`) to the projection of the
point with the hit's rt clamped into `[rt, rt_end]` (anywhere along the block
counts). `world` is now the point's own camera-relative coordinates in doubles
(not the hit's). Old yellow marker box + ground line removed (`drawMarker`);
replaced by `#pick-marker`: a 9 px "+" DOM cross (1.5 px ink lines outlined in
--bg) absolutely positioned in the stage at the projection of `pick.world`,
hidden when the pick is not exact or the point projects off-stage. Panel shows
the point unchanged (already did). Fixed the deferred CPU/GPU mismatch:
`pick/surface.ts:surfaceY` now uses `stretchScale(ui.sy)` like the GPU uniform
(old `(1 + sy)` agreed only for sy >= 0; new unit test locks sy=-1).

### Done when

| Item | Result |
|---|---|
| vitest: cursor 3 px from point k's projection returns point k | pass (tests/pick.test.ts, 3 new D2 tests incl. long-block clamp + world-not-hit) |
| vitest: cursor on a long block far from the scan start returns that block's point | pass |
| vitest: world equals the point's own coordinates, not the hit's | pass |
| e2e: cursor across three neighbouring points -> marker at their projections within 1 px; hidden over grid | pass @slow (e2e/f8.spec.ts; note: at zoom 1.5 adjacent points are ~1 px apart, so the test asserts the marker matches the projection of the point the pick actually returned, and that three hovers give three distinct points/positions) |
| s11 e2e (exact pick path) | pass (3/3, 11.9m) |
| (Windows browser) at highest detail the cross jumps to the nearest real point | not run (supervisor) |
| standing checks | vitest 85, typecheck, lint, build pass; cargo untouched (TS only); full e2e:fast pending at end of task (per user: run once at the end) |

## F9 - Wireframe (D3) - implementation fixed, image acceptance deferred 2026-11-15

Wireframe pass added after all fills in `drawWire`: exact + grid line index
buffers, `b.vaoLine` VAOs, polygon offset on fills, per-tile line fade.
Menu items wired. `lineDraws` added to `window.lcmsStats()`.

F12 debugging exposed a VAO bug in the F9 grid mesh construction: creating the
line IBO while the fill VAO was still bound made `vao` use the line index buffer
instead of the triangle IBO, producing repeated `glDrawElements: Insufficient
buffer size` errors. Fixed by unbinding the VAO before allocating the line IBO.
After that, no GL_INVALID_OPERATION messages appear in the targeted wireframe
runs and `lineDraws` > 0 at deep zoom.

`viewer/e2e/f9.spec.ts` exists with sample-based helpers, but Linux Chromium
sample-based acceptance is unreliable; the user asked to move on and revisit
wireframe acceptance later. The test is skipped with that reason.

### Done when

| Item | Result |
|---|---|
| exact + grid wireframe visible at mid zoom, fades at high zoom | not run (visual acceptance deferred by user) |
| e2e f9 | not run: implementation + GL storm fixed; skipped pending a different acceptance approach |
| standing checks | typecheck/lint/vitest pass; cargo/wasm checks pass for F12 changes |

## F10 - Depth fade and frame log - implementation done, repro deferred 2026-11-14

Near-plane dissolve in the fragment shader (`nearFade()`, 0.15/0.40 of camera
distance), 600-frame log in state, `lcmsZoomProbe` / `lcmsFrameLog` /
`lcmsMinWidthOff` debug hooks.

### Done when

| Item | Result |
|---|---|
| (Windows browser) datasetA/datasetB flagged frames classified | not run (needs supervisor's Windows browser) |
| standing checks | typecheck/lint/vitest pass |

## F11 - Builder session + checkpoints (D5) - done 2026-11-14

`builder.rs` refactored: `Builder` now owns source/sink/options (strip state in
`self.strip`); `BuildSession` public API (`step(7)` style loop, `checkpoint`,
`finish`, `bytes_consumed`, `scans_done`, plus `finish_with_sink`/`source` for
callers that need them); `build()` is `build()` on rails and returns
`(BuildSummary, K)` so in-memory sinks stay reachable. Tail writing factored
into `write_tail(roots, complete)`: checkpoint uses strip roots, clear build
flag, provisional META key `{bytes_consumed, source_size_bytes}` and on-disk
scan/point counts; `finish` merges roots, writes the complete tail and calls
`sink.truncate(file_length)`. `Sink::truncate` implemented for `VecSink` and
`FileSink`. Reader `open_with(allow_incomplete)`: accepts flag-clear header,
provisional META, and a real length larger than the declared tail (unindexed
payload past the last checkpoint, D5 overwrites). `verify` CLI `--allow-incomplete`
and `build --checkpoint-secs <n>` added (checkpoint after a strip once n seconds
have passed).

### Done when

| Item | Result |
|---|---|
| Rust: 3 presets, step(7) loop + checkpoint after every strip -> final bytes identical to plain build | pass (`checkpointed_builds_are_byte_identical_for_every_preset`, tiny/small/big(3)) |
| Rust: each checkpoint decodes (flag clear, directory valid, TIDX children OK, SCAN = META scan_count, every payload inflates); tile offsets/contents stable except index/first_child/level | pass (`checkpoint_tail_is_readable_while_the_build_is_incomplete`) |
| Rust: checkpoint twice in a row writes identical bytes | pass (same test) |
| all existing builder tests pass | pass (62 lcms-core tests) |
| `lcms verify --source` on test.mzml with `--checkpoint-secs 1` | pass; output byte-identical to no-flag build |
| same on datasetA file | pass: 1570 scans fidelity OK, 177 MB output byte-identical |
| standing checks | cargo fmt/clippy(-D warnings)/test --workspace all pass |

## F12 - Viewing while building (WasmBuild + checkpoints) - done 2026-11-15

`lcms-wasm` now exports `WasmBuild` (`new(read, input_len, write, truncate, options_json)`,
`step(max_ms)`, `checkpoint()`, `finish()`, `bytes_consumed`, `scans_done`) and wires
`Sink::truncate` to the JS callback. `buildWorker.ts` drives one time slice at a
time, attaches `MessagePort` read servers, writes OPFS synchronously, posts a
checkpoint after the first strip and then at most every 1500 ms, keeps serving
tile reads until the viewer swaps to the stored file, and closes the OPFS handle
after the host signals close.

Viewer side: `PortSource`, `openFile(..., allowIncomplete)`, `TileCache.remap`,
per-worker tile port updates, `viewMeta()` estimated RT max while provisional,
frontier line for unbuilt RT, and `swapFile` preserving the camera. Debug hooks:
`lcmsBuildOptions`, `lcmsStepMs`, `lcmsBuildDelayMs`, `lcmsSaveCopy`.

Race fixes found while testing F12:
- queued checkpoint messages after `done` are ignored;
- checkpoint open/install returns silently if the build has finished/cancelled;
- the first checkpoint now installs the already opened file instead of opening
  the build port a second time.

### Done when

| Item | Result |
|---|---|
| WasmBuild checkpoint/step API compiles and viewer wasm build succeeds | pass (`cargo build --workspace`, `npm run wasm`, typecheck) |
| `view while building` e2e cancel | pass (`viewer/e2e/f12.spec.ts`) |
| `view while building` e2e main: strips/checkpoints appear, camera distance survives all swaps, no stale checkpoint banners | pass (`viewer/e2e/f12.spec.ts`) |
| browser final file byte-identical to native CLI with same `--strip-max-scans 5` | pass (targeted F12 run, download compare) |
| reopening stored file matches completed build | pass (reload + stored open compare in F12 test) |
| standing checks | targeted Rust/viewer checks pass; full F13 checks pending |

