# lcmsWorld Web — progress

Plan in progress: **none**. `PLAN_MOBILITY` (I0–I7, branch `mobility`) finished on 2026-12-12;
its stages, gates and numbers are in `archive/progress-11-mobility.md`.
`PLAN_EMBED` (E0–E6) finished on 2026-12-03; its stages, gates
and numbers are in `archive/progress-10-embed.md`. Older entries and the finished-plan
summaries live in `archive/`; the finished plan documents live in `plans/`.

## Finished plans

| Finished plan | Plan file | Progress archive |
|---|---|---|
| MVP (S0–S15) | `PLAN.md` Part C | `archive/progress-1-mvp.md` |
| Finish (F0–F13) | [`plans/PLAN_FINISH.md`](plans/PLAN_FINISH.md) | [`archive/progress-2-finish.md`](archive/progress-2-finish.md) |
| Fix plan 2 (G0–G4) | [`plans/PLAN_FIX2.md`](plans/PLAN_FIX2.md) | [`archive/progress-3-fixes.md`](archive/progress-3-fixes.md) — [summary](archive/progress-3-fixes.md) |
| FIX3 | [`plans/FIX3.md`](plans/FIX3.md) | [`archive/progress-3-fixes.md`](archive/progress-3-fixes.md) |
| PLAN_FIX4 | [`plans/PLAN_FIX4.md`](plans/PLAN_FIX4.md) | [`archive/progress-3-fixes.md`](archive/progress-3-fixes.md) |
| Fix plan 5 (PLAN_FIX5) | [`plans/PLAN_FIX5.md`](plans/PLAN_FIX5.md) | [`archive/progress-3-fixes.md`](archive/progress-3-fixes.md) — [summary](archive/progress-3-fixes.md) |
| Annotations (M0–M5) | [`plans/PLAN_ANNOTATIONS.md`](plans/PLAN_ANNOTATIONS.md) | [`archive/progress-4-annotations.md`](archive/progress-4-annotations.md) — [summary](archive/progress-4-annotations.md) |
| fixes.md (F1–F5) | [`plans/fixes.md`](plans/fixes.md) | [`archive/progress-4-annotations.md`](archive/progress-4-annotations.md) |
| Annotations 2 (N0–N7) | [`plans/PLAN_ANNOTATIONS2.md`](plans/PLAN_ANNOTATIONS2.md) | [`archive/progress-4-annotations.md`](archive/progress-4-annotations.md) — [summary](archive/progress-4-annotations.md) |
| Server (K0–K8) | [`plans/PLAN_SERVER.md`](plans/PLAN_SERVER.md) | [`archive/progress-5-server.md`](archive/progress-5-server.md) — [summary](archive/progress-5-server.md) |
| MS2 convert (C0–C9) | [`plans/PLAN_MS2_CONVERT.md`](plans/PLAN_MS2_CONVERT.md) | [`archive/progress-6-ms2.md`](archive/progress-6-ms2.md) |
| MS2 view (V0–V9) | [`plans/PLAN_MS2_VIEW.md`](plans/PLAN_MS2_VIEW.md) | [`archive/progress-6-ms2.md`](archive/progress-6-ms2.md) — [summary](archive/progress-6-ms2.md) |
| Compress (P0–P7) | [`plans/PLAN_COMPRESS.md`](plans/PLAN_COMPRESS.md) | [`archive/progress-7-compress-camera.md`](archive/progress-7-compress-camera.md) |
| Camera (L0–L5) | [`plans/PLAN_CAMERA.md`](plans/PLAN_CAMERA.md) | [`archive/progress-7-compress-camera.md`](archive/progress-7-compress-camera.md) |
| Organize (O1–O5, D1–D7) | [`plans/PLAN_ORGANIZE.md`](plans/PLAN_ORGANIZE.md) | [`archive/progress-8-organize.md`](archive/progress-8-organize.md) |
| Fragments (R0–R7) | [`plans/PLAN_FRAGMENTS.md`](plans/PLAN_FRAGMENTS.md) | [`archive/progress-9-fragments.md`](archive/progress-9-fragments.md) |
| Embed (E0–E6; E7/E8 dropped) | [`plans/PLAN_EMBED.md`](plans/PLAN_EMBED.md) | [`archive/progress-10-embed.md`](archive/progress-10-embed.md) — [summary](archive/progress-10-embed.md) |
| Ion mobility (I0–I7, branch `mobility`) | [`plans/PLAN_MOBILITY.md`](plans/PLAN_MOBILITY.md) | [`archive/progress-11-mobility.md`](archive/progress-11-mobility.md) — [summary](archive/progress-11-mobility.md) |

Older entries: see `archive/`. Finished plans: see `plans/`.

## 2026-11-19 — fix: checkpoint view of MS2 builds (user report, no plan stage)

- Symptom: repeated "checkpoint view failed" banners while loading an mzML
  with MS2 (datasetA). Cause: `Ms2BlockFetcher` init posted its read port
  without the transfer list; every checkpoint threw. Fixed in
  viewer/src/io/ms2Fetch.ts; also wrapped setupMs2Pane's MS2 index read so a
  torn provisional read no longer escapes as a page error (see DECISIONS.md).
- Tests: new e2e in viewer/e2e/f12.spec.ts ("checkpoint view of an MS2 build")
  builds small_dda.mzML with checkpoints and requires the partial view to
  open, grow through >= 2 checkpoint swaps, finish with ms2Avail true and no
  MessagePort/zlib/ms2 page errors. Passes (2.2 min).
- Checks run: viewer typecheck / lint / vitest (221) / build: all pass; the
  new e2e: passes. cargo: not re-run (no Rust changes).

## 2026-11-19 — feature: scroll-wheel zoom in the MS2 spectrum pane

- Wheel over .ms2-canvas zooms the pane's m/z domain about the cursor
  (exponential exp(deltaY*0.0015), same feel as the 3D camera); zooming out
  past the full domain returns to auto (like dbl-click); the wheel is
  preventDefault'ed and the camera's listener is on #gl only, so the 3D view
  never moves. src/ui/spectrumPane.ts.
- Test: e2e/v3.spec.ts extended (wheel in changes the snapshot, wheel out
  restores it, camera distance unchanged). v3 + v4..v8 + merge all pass.

## 2026-11-19 — spectrum pane: ticks, faint-stem legibility

- m/z gridlines removed from the plot area; each label now gets a small tab
  below the axis (0.55 alpha, 5 px, spectrumPane.ts:225).
- Merged-mode rare-peak stems: alpha floor raised 0.2 -> 0.45 so they no
  longer read as grey against the old gridlines.
- v3 + merge e2e pass; typecheck/lint clean.

## 2026-11-19 — fix: checkpoint view tearing on large builds (user report)

- datasetB-centroid mzML in the browser: "checkpoint view failed: META: invalid
  JSON" etc. Root cause + fix design in DECISIONS.md (generation-pinned port
  reads + worker tail snapshots + serialized checkpoint opens). Also banner
  click-to-expand.
- Verified: small_dda (debug-stretched) x3 and the real 340 MB datasetA
  conversion: zero checkpoint-view banners. f12 suite (3 tests incl. new
  DDA banner assertion) passes; vitest 221; lint/build clean.
- Note for the user: testdata/out/datasetB_noncent.lcms and datasetB_centroid.lcms
  (Nov 16) predate MS2 storage: `info` shows ms2 0 MB, so no precursors is
  correct for those files; fresh builds do store MS2 (datasetA profile:
  3432 spectra).

### datasetB non-cent: no precursors is correct

The non-cent mzML at /mnt/d/mzml contains only MS1 scans (21814, zero MS2 —
verified by scanning the XML; a fresh CLI build reports "ms2 0 spectra").
The centroid mzML has 22k+ MS2 scans, so it shows precursors. The RAW file's
MS2 were lost in whatever conversion produced the non-cent mzML.

### Spectrum-pane axis labels + precursor default

- m/z axis labels: density is now width-aware (`axisStep(span, clamp(4..14,
  plotWidthCss/46))`), roughly double the old ~5-label default without
  collisions.
- `ms2Dots` (View > show precursors) now defaults to **off**; v5 specs enable
  it explicitly. Checks: typecheck/lint/build clean, vitest 221 pass, v5 fast
  spec passes (@slow datasetB dot test not run: /local/datasetB_centroid.lcms absent).

## 2026-11-20 — large-file index memory, step 3 (no format change)

User request: future-proofing for very large files (e.g. 500 GB) without hurting current
performance. Details in DECISIONS.md (same date).
- Builder: flat child-id arena instead of a Vec per tile; TIDX encoded without an
  intermediate `Vec<TileRecord>`. Byte-identical output: `cmp` against the previous
  binary on small_dda, datasetA (plain and `--checkpoint-secs 0`), datasetB centroid - pass.
- Viewer: TIDX/SCAN >= 4 MiB stored decode in a worker (`workers/indexWorker.ts`);
  smaller sections inline as before.
- Checks: `cargo fmt --check` pass; `cargo clippy --workspace -- -D warnings` pass;
  `cargo test --workspace` 166 passed, 0 failed; viewer `npm run lint`, `tsc --noEmit`,
  `npm run build` pass; `npm test` 26 files / 241 tests (incl. new
  tests/indexSection.test.ts) pass; e2e idx (new), s13, s14, f12 (incl. @slow), plugin,
  v5 (incl. @slow datasetB) - 17 passed.
- Next: paged tile index, see PLAN_INDEX.md (proposed; waits for the user to agree it and settle its decision 1.8).

### Portrait mode: info panel vs spectrum pane

Portrait screens stack the view and the info panel; with the spectrum pane
open the canvas was only ~110 px. Now the info panel hides automatically while
the pane is open in portrait (matchMedia listener; restored on close or on
rotate to landscape; the showInfoPanel setting is untouched). Checks: headless
390x844 probes (hide on open, restore on close, restore on rotate), vitest
244, typecheck/lint/build, v3+v5 e2e pass.

### Server bundle now carries the plugins

`scripts/make-server-bundle.sh` copies `viewer/plugins-local/` to
`server-bundle/plugins/` (input plugin plan 2.2), so the copied folder has
.raw input out of the box; it also drops `local/` (dev-only test data from
`public/`, not in the K7 layout - bundle 1.1 GB -> 282 MB). README-DEPLOY.md
(server/ source) documents the plugins/ folder. Checks: `cargo build --release
-p lcms-cli`, bundle rebuild; `php -S` + headless page load - manifest and
plugin module fetch OK, 0 page errors.

`scripts/make-client-bundle.sh` (user, 2026-11-21): a static-only
`client-bundle/` - just the files the browser fetches (index.html, assets/,
favicon.svg, demo/, plugins/; no PHP, no bin/, no data/inbox/jobs, no
local/fixtures). 21 MB. Checks: rebuilt, served with `python3 -m http.server`,
headless load: manifest and plugin module fetch OK, 0 page errors.

The plugin's 18 MB folder is three copies (raw + .gz + .br); the wire cost is
2.6 MB of .br plus ~0.4 MB of loader JS - but only if the server labels the
pre-compressed files with Content-Encoding, else Blazor downloads ~17 MB of
raw wasm. `make-client-bundle.sh` now writes an `.htaccess` (rewrite to
.br/.gz + Content-Encoding/Vary + immutable cache; nginx: brotli_static /
gzip_static). Checked with a throwaway Apache vhost on :8099: br-accepting
request for dotnet.native.wasm served 2,002,840 B (CE: br, Vary, immutable
cache-control) vs 8,931,343 B plain; headless page load over Apache: 0.19 MB
(app JS, deflate). Apache disabled/cleaned after the test.

### Show small values: configurable cutoff

View > "Show small values" now has an adjacent slider, "Small-value decimals"
(1..8, step 0.5; disabled while the box is ticked): with the box off, wireframe
lines are left off data whose height is below 10^-d of the scale (d = the
setting, default 3.5, reproducing WIREFRAME_CONFIG.smallCutoff 0.00033). The
cutoff moved from a compile-time shader literal to a `uSmallCutoff` uniform on
both the grid and exact wireframe programs (`smallCutoff` added to
GridUniforms). New setting `smallValueDecimals` (sanitized, clamp 1..8) with
settings tests. Checks: typecheck/lint/build; vitest 245; f9+f1 e2e pass (the
skipped-by-decision f9 image test unchanged); ad-hoc probe at deep zoom: the
sample line pixel is dark at d=3.5/5/8 and equals the face at d=2/1, and the
checkbox restores it at any d.

### Logo + favicon

New `viewer/public/favicon.svg`: the old purple placeholder replaced by a
redrawn version of the user's /mnt/d/logo.png - two peaks filled with a
vertical heat ramp (sampled colours: red top, orange, olive, green, teal,
cyan, azure, deep blue) on a black rounded square. The silhouette was fit as
four cubic Béziers against the PNG's column-top profile (within 3 px; the
upscaled stair-steps are gone). The same file is the UI mark: a 17 px img
(#brand, opacity .7) prepended to the menu bar in wireMenus. Checks: SVG
parses; profile comparison; headless load: #brand present/loaded/first, 0
page errors; viewer build clean. server-bundle/ and client-bundle/ pick it up
on their next build.

### Spectrum pane: the mode toggle keeps the zoom

show() used to reset the m/z zoom on every repaint, so flipping
Overlay/Merged undid wheel/drag zooming. PaneInfo gained an optional `key`
(the selection identity - `sel.join(",")` at the three show sites in main.ts);
the pane resets the domain only on a new key, keeps it for re-shows; no key
= old behaviour. PaneHandle.domainView() + window.lcmsSpectrumDomain() for
tests. Checks: typecheck/lint; vitest 245; v3 e2e (2 tests, incl. the
extended toggle test: zoomed domain survives both flips, a new selection
resets it).

### Touch taps open the spectrum pane

`camera/input.ts`: the touch branch of pointerdown returned before recording
`downPt`, so a tap was never recognised as a click and onClick (pickSpectrumAt
-> spectrum pane) never fired on touch screens. A one-finger touch now sets
`downPt` (a second finger/pinch clears it and suppresses the tap; the second
tap of a double tap defers to dblclick, as with the mouse). New v4 e2e: touch
context (hasTouch), tap on a projected precursor -> ms2Sel=1, pane on.
Checks: v4 (2 tests) pass, vitest 245, typecheck/lint/build.

### Secret flight mode (2026-11-21)

Typing `flyby` over the view (file open) loads `viewer/src/flight/` as a separate
chunk: plane or helicopter (V), chase camera, landings and crashes against the
drawn surface, HUD with m/z / RT / intensity below, Esc back to the viewer with
the camera restored. Details and the cost analysis in DECISIONS.md (same date).
Main chunk +5.2 kB (+2 kB gz); per frame two null checks; flight code is never
fetched unless activated (e2e asserts no `flight` request before the word).
Checks: typecheck, lint, build; vitest 263 (18 new in tests/flight.test.ts);
e2e/flight.spec.ts (2 tests: lazy load, fly/turn/size, Esc restores the exact
pose and arrow-key panning works again, heli landing, plane crash + respawn,
no page errors). Headless swiftshader draws the low close view at ~1 fps; the
flight step itself measured ~1 ms/frame. Not committed (the tree also holds
other uncommitted work).
Visuals and sound added the same day (DECISIONS.md): smooth aircraft, time of
day (N), clouds (K), particles, smoke trail (T), synthesised sound (M). vitest
268 (23 flight), lint, typecheck, build; e2e/flight.spec.ts 2/2 (now also
covers N/M/T/K). Main chunk unchanged; flight chunk 44.8 kB.
Game tuning the same day: swept-area collisions against thin peaks (verified
on datasetA: flying at the tallest peak crashes at the peak cluster), cloud
shader fix for Direct3D, lower clouds, smaller and slower aircraft. vitest 273
(28 flight), e2e flight 2/2, lint, build. Flight chunk 47.7 kB.
Ring game (G) the same day: levels, countdown, 100 s limit, guide dots,
off-screen arrow, chimes/fanfare/ticks, retry on time-up. vitest 283 (10 new
in tests/flightGame.test.ts), lint, build; e2e flight.spec.ts gains a game
test (countdown -> play, a ring scored, time up -> same level again, G quits).
Checked on datasetA: level 1 high and open, level 5+ low among the busy
middle/late RT region; generation ~0.2 s, inside the countdown.

### Flight mode: sunset, weather, and the early-level fix (2026-11-22)

Visuals, all under viewer/src/flight/ (the viewer itself untouched):
- Sunset preset beefed up (env.ts): bigger sun disc, crepuscular rays and a
  glare streak when flying towards the sun (draw.ts sky pass), back-lit rim
  light on the aircraft, cloud undersides lit orange when sun-facing
  (sprites/effects), halo colours. Free flight now opens at Sunset.
- Per-level time and weather (game.ts levelTheme, cycled over 8 levels):
  1 day/clear, 2 sunset/clear, 3 night/clear, 4 day/rain, 5 sunset/rain,
  6 sunset/storm, 7 night/storm, 8 night/rain. The sky blends to the level's
  time on start (applySky); rain is a 1800-streak instanced shower (rain.ts)
  with a hiss loop (audio.ts); storms flash the whole scene (sky, clouds,
  aircraft) with thunder after a delay. G quits clears the weather.
- Early-level fix (game.ts, user report: levels stopping at 5 of 12 rings):
  when the course is boxed in, rather than ending the level it now samples
  QUIET_TRIES spots over the data (quietCandidate, exported pure function)
  and places an escape ring in the quietest reachable spot - inside the
  data, 1 to 2.5 hops away, no course crossing, within the step limit and
  the ceiling; still ends only if no such spot exists at all.

Checks: typecheck, lint, vitest 304 (5 new quietCandidate tests, cloud-glow
and theme tests), build (flight chunk 82.4 kB). e2e/flight.spec.ts updated to
assert level 1 starts Day/clear - not re-run to completion here (too slow
under swiftshader, as noted before). Visual result not machine-verified:
headless smoke runs show the storm and rain drawing with no GL errors;
awaiting the user's eyes on real levels for tuning.

## 2026-11-25 — fix: tiles stuck at low resolution in flight (user report)

- Cause and fix: see the last entry of DECISIONS.md (`viewer/src/tiles/Cache.ts`, `evict`).
- Tests: two new cases in `viewer/tests/cache.test.ts` (one fails without the fix).
- Checks run: typecheck, lint, vite build, vitest (313): pass; e2e `s9` 3, `flight` 3, `stretchSlider` 1: pass.
  Not run: the rest of the e2e suite; cargo (no Rust changes).

## 2026-11-25 — ring game: ring heights and level ramp (user report)

- Rings never above the flight ceiling; re-used positions keep the height step limit; gradual
  level ramp (early levels high and steady, later ones lower with bigger changes). See DECISIONS.md.
- Tests: two new cases in `viewer/tests/flightGame.test.ts`.
- Checks run: typecheck, lint, vitest (315), e2e `flight` (3): pass. Not run: the rest of the e2e
  suite; cargo (no Rust changes).

## 2026-11-25 — low-detail block mid-screen, and load order behind the camera (user reports, no plan stage)

- See the last two entries of DECISIONS.md (`viewer/src/tiles/Selector.ts`, `visibleCellPx`).
  `tileScreenSize` and `cellPx` are gone; `scripts/cellstats.ts` uses the new measure.
- Tests: six new cases in `viewer/tests/selector.test.ts` (five fail with the old measure).
- Screenshots of the reported view before and after: the block is gone.
- Checks run: typecheck, lint, vite build, vitest (321), e2e `s9` 3 and `flight` 3: pass.
  Not run: the rest of the e2e suite; cargo (no Rust changes).

## 2026-11-25 — rings alternating, information panel close button, select() cost (user report and request)

- Rings: see DECISIONS.md (`viewer/src/flight/game.ts`). Three new tests in
  `viewer/tests/flightGame.test.ts`, all fail on the old builder. One assertion
  there loosened: levels 1 and 2 both sit at or near the cap of "near" (7.8 v 8).
- Information panel: a close button (`#ip-close`); View > Show information panel brings
  it back. New e2e case in `f3.spec.ts`.
- `select()` is back near its earlier speed, and sizes are kept while the view is still
  (`SizeCache`); staggered sizes were tried and removed. See DECISIONS.md. Eight new tests
  in `viewer/tests/selector.test.ts`.
- The end of a drag no longer counts as a click (`viewer/src/camera/input.ts`). Four new
  tests in `viewer/tests/camera.test.ts` (three fail on the old code).
- Spectrum pane: one m/z range for overlay and merged (`commonMzRange`; three new tests). A
  click's duration uses event times (one new test).
- Refine limit 15 -> 18 (user): see DECISIONS.md.
- e2e `f3` 5, `flight` 3, `s9` 3, `v3` 2, `v4` 2 at limit 18: pass.

## 2026-11-25 — last ring, barrel roll, mouse steering, faster unpacking, six fetches (user requests)

- See the last three entries of DECISIONS.md. New: `viewer/src/workers/inflate.ts`,
  `viewer/tests/loader.test.ts`. Unit tests 353 pass.

## 2026-11-26 — less detail, render distance, resolution (user requests)

- Refine limit 20; View > Render distance and View > Resolution (see DECISIONS.md). New tests
  in `viewer/tests/selector.test.ts` and `viewer/tests/settings.test.ts`.

## 2026-11-27 — fix: cursor pick went beyond the surface under the cursor (user report)

- Picking now reads the depth of what was drawn in a 5 x 5 window round the cursor (as the
  C++ viewer, Input2.cpp) and picks the data point whose drawn shape that is. Replaces the
  CPU ray-march, which stepped over thin peaks at deep zoom. See DECISIONS.md (2026-11-27,
  picking reads the drawn depth). New: `viewer/src/pick/depth.ts`,
  `viewer/src/render/depthPick.ts`; `pointUnderHit` (pick/nearest.ts), `exactPieceAt`
  (pick/surface.ts, shared with `heightAt`); `uPickDepth` in the tile shaders; removed
  `pick/march.ts` and its two tests. `lcmsStats().pickMs` reports the pick time.
- `pick-marker.spec.ts` hovers point tops and skips hidden candidate runs (checks unchanged).
- Tests: vitest 366 pass (new: tests/depthPick.test.ts, pointUnderHit in tests/pick.test.ts);
  lint, typecheck, build pass. Full `npm run e2e` (1.1 h): **93 passed / 3 failed / 1
  skipped** — `pick-marker:31` now passes; the three failures are the long-standing
  `profile-joins:169`, `stretch-shortcuts:108`, `view-persistence:24`. Cargo: not re-run
  (no Rust change).

## 2026-11-27 — minor fixes batch and axis labels (user requests)

- Committed as separate commits 74afd98..27261e3 (ring game safe start, detail -25 %,
  touch-screen render distance, double-click glide + zoom, MS2 click rule + markers hidden
  while crowded, spectrum pane labels + Shift+wheel height) and the axes fix (next commit).
  Details: DECISIONS.md 2026-11-27 "minor fixes batch" and "axis numbers along the near
  boundary".
- Checks: vitest 379 pass, lint, typecheck, build pass; e2e `grid-lines-axes` + fast
  `view-persistence`: 5 pass, `view-persistence:24` fails (long-standing). The full e2e run
  for this batch was stopped at the user's request; it runs after these commits.

## 2026-11-28 — overnight e2e; MS2 click tests zoom in first

- Overnight full `npm run e2e` at 72bda90 (1.1 h): 88 passed / 8 failed / 1 skipped. Three
  are the long-standing failures (`profile-joins:169`, `stretch-shortcuts:108`,
  `view-persistence:24`). The other five were MS2 click/tap tests clicking at the opening
  zoom, where the new rule (a click selects only a close, distinct marker) rightly selects
  nothing: `ms2-pane:106`, `ms2-selection:10` and `:124` (touch), `ms2-real-data` V8.2 and V8.3.
- Fixed in the tests, not the rule: `viewer/e2e/ms2-zoom.ts` (shared helper, not a spec)
  centres on a spectrum and zooms in until no other marker (DIA: same-window cycle) is
  within 10 px, then returns where to click; `saveView` / `restoreView` put the opening view
  back for the later box-select and empty-spot steps (a double-click now also zooms in).
  The DIA test clicks a real cycle of the window near 100 min instead of an arbitrary time.
- Re-run: `ms2-selection` + `ms2-pane` 4 / 4 pass; `ms2-real-data` 3 / 3 pass.

## 2026-11-28 — the three long-standing e2e failures fixed (test problems, not viewer bugs)

- `view-persistence:24` and `stretch-shortcuts:108`: found View-controls sliders by position;
  the "Small-value decimals" slider added to the View menu on 2026-11-22 (8e3b9f8) is now the
  first `.menu-slider`, so both read the wrong one. They now find sliders by label.
- `profile-joins:169` (@slow): at camera distance 0.35 the widest ghost join on screen was
  2.5 px (166 candidates on screen), under the 3 px the test needs before it checks anything;
  distance 0.25 now. Its checks are unchanged.
- The three specs run alone: 3 / 3 pass.


## 2026-12-05 — embed: hover coordinates and a host 3D overlay (user request, no plan)

- `pointerMoved` (viewer -> host): `{x, y, mz, rt, intensity}` — canvas CSS pixels plus
  the hover pick under the cursor (null where there is no data). Fires from the render's
  pick block (same frame as the pick), gated at 50 ms with a trailer (the viewChanged
  pattern); `pointerleave` sends the null form once so a host highlight clears. Nothing
  fires during flight. New hook `pointerMoved` on the 3.3 seam (embed/hooks.ts).
- `overlay3d` (host -> viewer): `lines: [{points: [[mz, rt, height], …], color?, width?}]`;
  each message replaces the whole overlay, empty lines clears. Drawn as received on a new
  2D canvas (`#overlay3d`, pointer-events none) above `#gl`, through the same projector the
  annotation overlay uses — never the tile/LOD pipeline (the "no levels of detail" part).
  Bounds 1000 lines / 50000 points, named errors; defaults color `#e8590c`, width 2.
  New pure module `viewer/src/overlay/overlay.ts` (parse + draw); `applyOverlay` on
  EmbedDeps; executor `overlay3d` added to SUPPORTED (capabilities).
- Window setup and menu removal needed no new code: `config {menus: "view"|"none", …}`
  has covered them since E3 (e2e embed-page).
- Tests: vitest 579/579 (new tests/overlay.test.ts, 5 tests); e2e new
  viewer/e2e/embed-overlay.spec.ts 2/2 (hover matches the info panel and clears on leave;
  overlay draws/replaces/clears and refuses bad shapes); full embed set 21/21; standalone
  snapshot byte-identical. Build: embed chunk 17.43 kB (+0.9 kB), eager index 228.22 kB
  (+2.3 kB, the overlay module), no new eager chunk. One transient vitest failure on the
  first run of the session, four clean runs after — not reproduced.
- Docs: docs/reference/embed-protocol.md gained the `overlay3d` and `pointerMoved` rows;
  docs/embedding.md the conversation steps. DECISIONS.md records the choices.
- Review fixes (same day): the hook is called every render while hovering, so unchanged
  repeats (tile loads, zoom easing) are now dropped in `queuePointer`; the e2e reads the
  newest message rather than re-moving to the same spot. The standalone snapshot spec
  had been failing on every build since the Help "Version <commit>, built <time>" row
  arrived (1b643cb) — that row is now normalised to "Version <build>" in the spec and
  fixture. Re-run: vitest 579/579, lint and tsc clean, embed e2e 21/21, menus /
  ground-and-sky / stretch-slider 7/7.
- Separate commits: `resetView` now restores the linear transform (mode 0, the start-up
  default in app/state.ts) instead of sqrt; vite dev/preview serves `../testdata/out/`
  at `/out/` with Range support for testing multi-GB files.

## 2026-12-05 — clean-up for a public copy (user request, no plan)

- Personal paths replaced by neutral defaults (`/mnt/d/Dropbox/lcmsworld`); a machine's
  real paths go in `~/.profile` (SETUP.md step 2). Non-public data files are named
  neutrally in code, tests and notes (`datasetA` … `datasetD`); PRIDE files
  (PXD000001, PXD039578) keep their names. Local copies are linked under the neutral
  names in gitignored folders (`testdata/mzml/`, `testdata/out/`, `viewer/public/`).
- Notes on the out-of-repository plugin work made generic (no plugin names or words).
- Checks: vitest 579/579, lint, tsc, cargo fmt clean; e2e root-tiles + ms2-real-data 5/5
  through the neutral-name links.

## 2026-12-05 — embed release 0.1.1 preparation (user request, no plan)

- The 0.1.0 C# bridge could not open a file: its data answers had no CORS headers, and
  the page (lcmsviewer.local) reads lcmsdata.local cross-origin. Reproduced on Windows
  (WebView2 158, .NET Framework 4.8): `open` -> "Failed to fetch"; with the headers, pass.
- The bridge is now a real file, `examples/webview2/LcmsEmbed.cs` (C# 7.3; net462+ / net6+):
  ServeFile (registered files only), CORS + OPTIONS, exact-range response stream, suffix
  ranges, HEAD, 416, FileShare.ReadWrite, Ready (re-fires on reload), Request/reply
  correlation, UserDataFolder. Compile check `examples/webview2/check` (net48 +
  net8.0-windows, 0 warnings); runtime check `scripts/check-webview2-host.sh` (WinForms
  window on Windows through WSL interop): config/open/goto/getView all ok.
- Viewer: a fetch that gets no readable answer now names the likely causes (unreachable,
  or cross-origin without CORS headers) instead of a bare "Failed to fetch".
- Release zip gains `tools/windows-x64/lcms.exe` and `tools/linux-x64/lcms` (static musl),
  built with paths remapped; one-off set-up `scripts/install-release-tools.sh` (MinGW).
  check-release.mjs converts a tracked mzML with both and opens the result in the viewer.
- Checks: vitest 580/580, lint, tsc clean; C# compile check 0 warnings / 0 errors.

## 2026-12-09 — embed: host colours and host fragment ions; ion-coloured peaks (user request, no plan)

- Matched MS2 peaks are drawn in their ion's colour (ui/spectrumPane.ts: `ionPeakColor`,
  `ionTextColor`); host colours on an ion override the type colours.
- New message `ions {annId, ions}` (embed/protocol.ts, embed/index.ts `doIons`,
  embed/hostAnn.ts `parseHostIons`); `Annotation.hostIons` used first by
  `ionsForAnnotation` (annotations/fragments.ts, `source` replaces `fromFile`); new embed
  dep `refreshMs2Pane`; `ions` added to capabilities.
- Host items gain `color` (3D marker, panel stripe) and `labelColor` (3D label text):
  annotations/parse.ts, embed/hostAnn.ts, annotations/draw.ts, ui/annotationPanel.ts.
- The MS2 pane in embedded mode is switched on with `config {ms2Pane: true}` (unchanged;
  the the host application demo sends false) or View > MS2 spectrum pane.
- Docs: docs/reference/embed-protocol.md, docs/embedding.md, docs/user/ms2-pane.md.
  Choices in DECISIONS.md.
- Checks: vitest 584/584 (+3 tests: host ions first, parseHostIons, labelColor); tsc and
  lint clean; visual check in the embedded page (frag_demo fixture): ion-type peak
  colours, host ion names and colours, 3D label colours, pane shown via config.
  e2e: embed-*.spec.ts and fragment-labels(-dia).spec.ts 26/26.

## 2026-12-12 — PLAN_MOBILITY complete (I0–I7)

Detailed per-stage logs and command outputs: [`archive/progress-11-mobility.md`](archive/progress-11-mobility.md). Plan: [`plans/PLAN_MOBILITY.md`](plans/PLAN_MOBILITY.md) (branch `mobility`).

### Per-stage results

| Stage | Description | Result | Commit |
|---|---|---|---|
| `I0` | Preconditions, supplied code and baseline bookkeeping | **pass** | `60eda79` |
| `I1` | Format: mobility sections `MOBX`, `MOIM`, `META.mobility` (`FORMAT_MINOR = 4`) | **pass** | `747727c` |
| `I2` | Builder mobility blocks, `SynthMobilitySource`, `verify`/`info`, `small_mobility.lcms` | **pass** | `9c07ecb` |
| `I3` | `lcms-tims` crate (`timsrust = "=0.6.8"`) and building `.lcms` from Bruker `.d` (DIA + DDA) | **pass** | `a9f1b2c` |
| `I4` | Viewer data layer (`MOBX`/`MOIM`/`META.mobility`, `readRange.ts`, `mobilityWorker.ts`, `src/mobility/*`) | **pass** | `621334c` |
| `I5` | Split layout (`#views`, `#mobdivider`, `#mobview`), settings, `View ▸ Ion mobility`, `i` shortcut | **pass** | `f1f2cf8` |
| `I6` | Mobility 3D view (`ExactRenderer`, `OrbitCamera`, RT following, markers, title, hover read-out, `e2e:fast`) | **pass** | `8081d72` |
| `I7` | Real-data per-frame viewer timing, documentation, `DECISIONS.md`, archive | **pass** | `(final commit)` |

Not run: none (both the required `PXD029836` DIA run and the optional `PXD010012` DDA run were present in `$LCMS_TIMSTOF` and built, verified, and measured).

### Commands run

- Rust: `cargo build --workspace`, `cargo test --workspace` (176 passed, 0 failed), `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check`, `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`, `cargo build -p lcms-wasm --target wasm32-unknown-unknown`, `cargo tree -p lcms-wasm | grep -c timsrust` (`0`), `/usr/bin/time -v cargo run --release -p lcms-cli -- build "$RUN" -o testdata/out/timstof_{dia,dda}.lcms`, `lcms verify`, `lcms info`.
- Viewer: `cd viewer && npm run wasm && npm run build && npm test && npm run lint` (592 Vitest tests / 45 files, 0 lint errors), `npx playwright test e2e/mobility-view.spec.ts` (4/4 passed, including `@slow` on `timstof_dia.lcms`), `npm run e2e:fast` (105/105 passed in 44.8m).

### Real-data numbers

| Metric | DIA run (`PXD029836 / …_1418.d`, 6.8 GB `.d`) | DDA run (`PXD010012 / …_2767.d`, 14 GB `.d`) |
|---|---|---|
| Frames converted / MS2 skipped | 3,993 MS1 / 63,882 MS2 skipped | 8,163 MS1 / 57,224 MS2 skipped |
| Mobility scans per frame & `1/K0` | 918 scans, `1/K0` `0.6000–1.6000` | 918 scans, `1/K0` `0.6015–1.6114` |
| Total mobility points | 819,029,489 | 1,704,955,789 |
| Build wall time (`/usr/bin/time -v`) | **1:48.49** (`99.29 s` internal, 67.0 MB/s) | **5:21.81** (`296.92 s` internal, 47.9 MB/s) |
| Build peak memory (`Max RSS`) | **2,454,204 kB** (2.45 GB) | **9,031,332 kB** (9.03 GB) |
| Mobility block bytes (zlib level 4) | **1,892,933,003 B** (1.89 GB, 2.31 B/pt) | **3,780,267,904 B** (3.78 GB, 2.22 B/pt) |
| Total `.lcms` file size | **3,982,381,361 B** (3.98 GB; 65,618 tiles) | **7,849,150,445 B** (7.85 GB; 146,827 tiles) |
| Viewer per-frame fetch + inflate + decode (`fetchMs`, 5 uncached frames) | **median 17.9 ms** (range `7.4–19.9 ms`) | — |
| Viewer per-frame slab sum + instance build (`buildMs`, group = 4, 55k–270k pts) | **median 28.1 ms** (range `24.2–47.6 ms`) | — |

## 2026-12-14 — mobility viewer options, View menu, magnify lens, converter release track (user requests, no plan)

- Smooth surface and noise floor per window; mobility m/z binning and m/z / 1/K0 /
  intensity stretches; View menu restructured; magnify lens in the main view
  (`viewer/src/app/magnify.ts`); converter release track (`scripts/make-converter-release.sh`).
  Choices in DECISIONS.md (2026-12-14).
- Checks: `npx tsc --noEmit`, `npm run lint`, `npm test` (596 passed); e2e specs touching the
  menus and the mobility view (grid-lines-axes, orientation-marker, info-panel, ms2-pane,
  stretch-shortcuts, stretch-slider, view-persistence, menus, ground-and-sky,
  mobility-view, wireframe): 30 passed, 1 skipped (the deferred wireframe image test); `cargo fmt --check`, clippy,
  `cargo test -p lcms-cli` pass.
- The Windows `lcms.exe` (cross-compiled, x86_64-pc-windows-gnu) converted the dia `.d` run
  in 2 min 24 s to a file byte-identical to the Linux build.
- Not verified by looking: the open magnify lens (headless software rendering times out);
  the user checks it in a browser.
