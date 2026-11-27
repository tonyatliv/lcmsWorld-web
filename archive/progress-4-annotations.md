## M0 - Commit the plan - DONE 2026-11-17

- `git add PLAN_ANNOTATIONS.md fix6/ AGENTS.md` + commit `bc0b1bf` (5 files; AGENTS.md
  unchanged, nothing else added). `RawFileReader/` untouched.

## M1 - Install the supplied modules - DONE 2026-11-17

- Copied verbatim: `fix6/parse.ts` -> `viewer/src/annotations/parse.ts`,
  `fix6/layout.ts` -> `viewer/src/annotations/layout.ts`,
  `fix6/annotations.test.ts` -> `viewer/tests/annotations.test.ts`,
  `fix6/make-demo-annotations.ts` -> `viewer/scripts/make-demo-annotations.ts`.
  No copied file edited.
- Done when: `npm run typecheck` pass; `npm run lint` pass; `npm test` pass
  (107 = 90 + 17 new annotation tests).
- Commit `f67a063`.

## M2 - State, settings and loading - DONE 2026-11-17

- `settings.ts`: `showAnnotations` (default true) added to the boolean list in
  `sanitize`; `annotationLabels` (default 50), accepted only when a finite number,
  rounded and clamped 0..300.
- `main.ts`: `state.annotations` added (name/list/format/rtUnit/skipped/filter);
  cleared in `installFile` (the path `showFile` uses once a new file is actually
  open - clearing in `showFile` itself would drop them when an open fails) and in
  `closeFile`. `loadAnnotations(name, bytes)`: banner sequence, in-range count,
  keep-or-reject exactly as the plan words it. Ways to load: hidden
  `#annotation-input` in `index.html` + change handler (resets `value`); the
  document `drop` handler loads matching names when a file is open; `?url=..&ann=..`
  in `boot` (fetches after the .lcms opened; `?file=` not implemented - that is
  PLAN_SERVER, not done). `infoPanel`: `annotations` row `N (format)` or `-`,
  through a new `InfoPanelCtx.getAnnotations`.
- Tests: `settings.test.ts` defaults + round-trip extended; new test clamps
  (-5 -> 0, 1000 -> 300, "x" -> 50, null -> 50, 40.4 -> 40, 17.6 -> 18).
- Done when: typecheck/lint pass; `npm test` 108 pass; `npm run e2e:fast` 39 pass.
- Commit `07c5d38`.

## M3 - Drawing the labels - DONE 2026-11-17

- `index.html`: `#annotations` div after `#axes` inside `#stage`; CSS exactly per plan.
- `main.ts`: e2e hook bodies became named functions `projectData(mz, rt, y)` and
  `surfaceTopY(mz, rt)`; `window.lcmsProject` / `window.lcmsSurfaceAt` now call them
  (no behaviour change). `drawAnnotations()` at the end of `render()` after the axes
  overlay, and in the no-file branch before its return (clears the overlay). Canvas
  2D `11px monospace` one-character width cached; `layoutLabels` wired as the plan
  specifies; overlay rebuilt with `replaceChildren` (dot, stem, label with the plan's
  `title`). Label click -> `flyTo` arrives with M4 (function does not exist yet; no
  stub added).
- e2e hook `window.lcmsSaveSettings(partial)` added next to the other hooks (the
  plan's alternative for driving the settings in tests).
- Demo annotations created now (M5 step 1's file, needed by the M3 test):
  `node_modules/.bin/rolldown scripts/make-demo-annotations.ts -f esm -o /tmp/opencode/make-demo-annotations.mjs && node ... public/demo/small.lcms public/demo/small-annotations.csv`
  -> 12 annotations ("Peak 1".."Peak 12" with scores). Node 20 cannot run .ts
  directly, so the script is bundled with rolldown, the established practice for
  `selstats.ts`/`cellstats.ts` in this repo.
- Tests: `e2e/m3.spec.ts` (settled helper copied from h4.spec.ts): label count 1..50,
  every label box inside the canvas; `annotationLabels: 2` -> at most 2;
  `showAnnotations: false` -> 0 (menu-tick alternative in M4).
- Done when: typecheck/lint pass; `npm test` 108; `e2e/m3.spec.ts` pass (4.9 s);
  `npm run e2e:fast` 40 pass (15.1 min).

## M4 - Menus and the Find dialog - DONE 2026-11-17

- File menu after Properties: "Load annotations..." (enabled with a file, clicks
  `#annotation-input`) and "Clear annotations" (enabled with annotations; null +
  infoRefresh + requestRender). View menu after "Show small values": submenu
  "Annotations" = check "Show annotations", slider "Labels shown" 0..300 step 10
  (set saves the setting; the settings subscriber renders), action
  "Find annotation..." (enabled when loaded).
- `flyTo`: `clampTarget` -> `cameraHooks().setTarget` (the double-click path) ->
  `zoomToward(min(distance, 0.15)/distance)` -> requestRender. Label click now
  calls it. `showFindDialog`: input, "Show only matching labels" checkbox (checked
  when a filter is live), "N matches" line, first 200 rows
  `label - m/z x.xxxx - m.mm min [- accession]` sorted score desc (nulls last)
  then label; row click closes + flyTo; checkbox toggles `state.annotations.filter`.
  Keys in the dialog do not move the camera: the input keydown handler ignores
  INPUT/TEXTAREA/SELECT/contentEditable (verified in camera/input.ts).
- Tests: `e2e/m3.spec.ts` extended (Find opens from the menus; "peak 1" lists 4
  rows with Peak 1 first; clicking flies: target within 0.01 m/z and 1 s of
  Peak 1, and camera distance settles to <= 0.15). Two deviations, timing only,
  assertions unchanged: (a) the plan's "wait 1 s" cannot work here - each
  rendered deep-zoom frame under swiftshader costs up to 2 s, so the test waits
  for the zoom animation to converge (timeout 400 s; test timeout raised to 600 s;
  probe measured ~2 s/frame late in the zoom); (b) after the fly-to, "Peak 2" is
  far off-screen at distance 0.15, so the filter part zooms back out to 3 before
  checking that every visible label contains "Peak 2".
- `e2e/f2.spec.ts` "background presets": fixed, not weakened. It sampled the page
  centre with the Background-colour submenu still open; the new "Annotations" row
  shifted that submenu so the hovered row (bg 78 %/ink 22 % = 206,207,208) sat
  exactly over the sample pixel. Escape now closes the menus before sampling;
  same near() checks and the reload/persist check.
- Done when: typecheck/lint pass; `npm test` 108 pass; `npm run e2e:fast`
  41 pass (17.3 min; m3.spec 6.2 min of it).

## M5 - Demo file, documentation, full check - DONE 2026-11-17

- Demo file: `viewer/public/demo/small-annotations.csv` (12 local maxima, "Peak 1".."Peak 12"
  with scores) was created at M3 (its e2e test needs it) and committed in `bc417b4`. The
  plan's command `node scripts/make-demo-annotations.ts ...` cannot run on Node 20 (no .ts
  support); used the established practice: `node_modules/.bin/rolldown ... -f esm -o
  /tmp/...` then `node` it. Output: "public/demo/small-annotations.csv: 12 annotations".
- README.md: "Annotations" section (formats/columns from Part 1, how to load, the demo link
  `?url=demo/small.lcms&ann=demo/small-annotations.csv`).
- Real identification files (M5 step 4; temporary node script, bundled with rolldown, not
  committed): `$LCMS_TESTDATA` holds none produced for the four built `.lcms` files (they are
  a VH/SILAC experiment), so inside/outside counts against those `.lcms` range only, no
  match claim. Numbers:
  - `datasetD.mzid` (174.8 MB): mzid, RT seconds, 14,491 annotations,
    39,552 skipped, parsed in 4.9 s; inside range: test.lcms 12,194 (2,297 outside),
    datasetA 3,872 (10,619 outside), datasetB_centroid 14,491 (0 outside),
    datasetB_noncent 14,491 (0 outside).
  - `peptide.csv`: csv, RT minutes (header rule), 18,577 / 0 skipped, 89 ms; vs datasetB files
    18,577 inside / 0 outside (vs test.lcms 15,859/2,718; datasetA 5,676/12,901).
  - `DB search psm.csv`: 53,506 / 0, 231 ms; vs datasetB files 53,506 inside / 0 outside.
  - `de novo only peptides.csv`: 45,673 / 0, 340 ms; vs datasetB files all inside.
  - `protein-peptides.csv`: 20,203 / 0, 93 ms; vs datasetB files all inside.
  - Note: `$LCMS_TESTDATA/...noncent.mzML.lcms` is not an LCMSWEB file (starts "1.00\n0\nt") -
    some other tool's output; not loadable, ignored.
- Full check (M5 step 3): `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`,
  `cargo test --workspace` pass (69 lcms-core tests); `npm run typecheck`, `npm run lint`,
  `npm test` (108), `npm run build` and `npm run e2e:fast` (41 passed, 17.3 min) all pass.
- AGENTS.md "Current work": PLAN_ANNOTATIONS (M0-M5) complete.

## Annotations plan - summary

- M0 (done, bc0b1bf): plan + supplied `fix6/` parser/layout code committed. Nothing else
  added; `RawFileReader/` untouched (files always added by name).
- M1 (done, f67a063): `fix6/` copied verbatim into `src/annotations/`, `tests/`, `scripts/`;
  17 supplied unit tests pass (107 total). No copied file edited.
- M2 (done, 07c5d38): settings (`showAnnotations`, `annotationLabels` clamped 0..300),
  `state.annotations`, `loadAnnotations` with the plan's banner texts, hidden
  `#annotation-input`, drop-file loading, `?url=..&ann=..`, info-panel `annotations` row,
  settings tests. Deviation: cleared in `installFile` (not `showFile` itself) so a failed
  open keeps the current file's annotations. `?file=` not handled (needs PLAN_SERVER, not
  done). vitest 108, e2e:fast 39.
- M3 (done, bc417b4): `#annotations` overlay + CSS per plan; e2e hooks refactored into
  `projectData`/`surfaceTopY`; `drawAnnotations()` at the end of `render()` and in the
  no-file branch; new e2e `m3.spec.ts` (count 1..50, boxes inside the canvas, cap at 2,
  hide via setting - the menu paths are exercised in M4). Demo csv created here (needed by
  the test) with the rolldown-bundle deviation. e2e:fast 40.
- M4 (done, 81fdd25): File > Load/Clear annotations, View > Annotations submenu (check,
  slider, Find...), `flyTo`, Find dialog (list, fly, show-only-matching). e2e: label
  click-wiring done with flyTo. Timing deviations in the test (assertions unchanged):
  waited for the zoom animation to converge instead of 1 s (swiftshader renders deep-zoom
  frames ~1 per 2 s; probe-measured), and the "peak 2" filter check zooms back out first
  because Peak 2 is off-screen at distance 0.15. `e2e/f2.spec.ts` "background presets"
  fixed (not weakened): it sampled the page centre through the still-open Background-colour
  submenu; the added View row moved the hovered row (206,207,208) over the sample point;
  Escape now closes the menus before sampling. e2e:fast 41.
- M5 (done): README "Annotations" section; real-file parse checks recorded above (no
  identification file exists for any built `.lcms` file, so a real matched pair for a test
  file stays under "Needs the user"); full checks pass (Rust 69 tests; vitest 108; build;
  e2e:fast 41); AGENTS.md updated.
- Not run / skipped: nothing marked "(Windows browser)" in this plan, but the visual result
  was only seen headlessly (e2e screenshots) - first look in a real browser is for the user.
  Full `npm run e2e` incl. @slow was not required by M5 (the plan specifies e2e:fast); the
  @slow items (f12, f9) were last run green at J4 and this plan touches no Rust/wasm/builder
  code. The pre-existing f9 skip (since F9) remains.
- Changed expected test values: settings.test.ts (new keys/defaults - additions only);
  f2.spec.ts ordering fix above; no assertion of any existing test was relaxed.
- Needs the user: a real .mzid (or mzTab/CSV) belonging to one of the built `.lcms` files,
  for a true end-to-end identification-vs-data check; visual acceptance at
  http://localhost:5173/?url=demo/small.lcms&ann=demo/small-annotations.csv
  (labels, dots, stems, menus, Find dialog) in a Windows browser.
- Notes for later stages: deep-zoom e2e is slow under swiftshader (m3.spec ~6 min);
  scripts in viewer/scripts are TS and must be rolldown-bundled to run on Node 20.

## fixes.md - minor fixes (2026-11-17)

Changes are left UNCOMMITTED for the user's review (the user asked for the fixes, not commits).

- F1 (min 16 grid lines per axis across the whole file): `viewer/src/ui/axes.ts` `pickStep`
  caps the step at fileSpan/16 (MIN_FILE_LINES), with a `widestWithinCap` fallback when the
  30 px spacing rule would force a sparser step. Test: axes.test.ts (e).
- F2 (time title overlapping numbers on the left): `axes.ts` `title()` shifts a left-facing
  title 15 px further out. Decided from the outward normal (nx < -0.5), not the chain key -
  the chain sits on a data edge that projects to the left, so an `edge === "left"` test never
  fired. Test: axes.test.ts (f) (azimuth -0.5: normal (-0.91, 0.41)).
- F3 (point light centred over the file): `viewer/src/render/shaders.ts` LIGHTING_CONFIG
  mzPosition/timePosition 0 -> 0.5.
- F4 (blocks of plane colour outside the data window, datasetA, low zoom): the builder's m/z
  slicing lets a root grid tile start below `mz_min` (tile 0 of datasetA: mz -88.05..123.76),
  and its zero-value border painted outside the ground quad. Fix: every grid fill and wire
  draw is now clipped to the file's m/z x time window (main.ts `dataWindowClip` +
  `intersectClip`, reusing the existing uClip discard in the grid shader). Verified with a
  headless probe (viewer runs against /fixtures/datasetA.lcms): the ~170 plane-colour pixels
  outside the ground quad are gone (only text/outline pixels remain). No file rebuild needed;
  old .lcms files are handled at draw time.
- F5 (pan cannot reach the full m/z range after opening a larger file): `cameraHooks()` in
  main.ts passed `meta: viewMeta()` once - attachCameraInput binds once - so the pan clamp
  kept the first file's range. Now a getter (`get meta()`); input.ts InputHooks.meta
  documented as "must stay fresh". Verified headlessly: open demo/small.lcms (mz 100..500)
  then datasetA, right-drag pan: target.mz lands exactly on mz_max 1818.233 (gap 0).
  Note: pan is RIGHT-button drag (left drag orbits).
- Commands run: typecheck, lint, vitest 110 (axes +2 tests), build, e2e
  f5/s7/s8/s9 (8 passed, incl. s8 "no visible ground gaps between adjacent root tiles" -
  the new window clip does not open seams), s12+f3 (8 passed). Full e2e:fast not re-run
  (these specs cover the touched paths).
- Needs the user: visual check in a real browser of F1 (line density), F2 (title), F3 (light),
  F4 (datasetA at default zoom: `/?url=/fixtures/datasetA.lcms`), F5 (pan a large file).

# PLAN_ANNOTATIONS2 (N0-N7) — started 2026-11-17

## N0 - Start - DONE 2026-11-17

- `git status --short` showed the reviewed fixes.md F1-F5 changes uncommitted, exactly as the
  plan expects. Committed by name (e6c8c03): PROGRESS.md fixes.md viewer/src/camera/input.ts
  viewer/src/main.ts viewer/src/render/shaders.ts viewer/src/ui/axes.ts viewer/tests/axes.test.ts.
  No `.fixes.md.swp` existed. AGENTS.md and PLAN_SERVER.md were modified too but are named by
  step 2, so they went there, not into the fixes commit.
- Step 2 (9637c2f): PLAN_ANNOTATIONS2.md + fix7/{selection,companion}.ts(+tests) + AGENTS.md +
  PLAN_SERVER.md.

## N1 - Install the supplied module - DONE 2026-11-17

- Copied verbatim (diffs silent): `fix7/selection.ts` -> `viewer/src/annotations/selection.ts`,
  `fix7/companion.ts` -> `viewer/src/annotations/companion.ts`,
  `fix7/selection.test.ts` -> `viewer/tests/selection.test.ts`,
  `fix7/companion.test.ts` -> `viewer/tests/companion.test.ts`. No copied file edited.
- Done when: `npm run typecheck` pass; `npm run lint` pass; `npm test` pass — 127 tests
  (110 before + 17 new: 10 selection, 7 companion).

## N2 - State, loading, settings - DONE 2026-11-17

- `settings.ts`: `annotationLabels` clamped `0..MAX_SHOWN` (imported from
  `../annotations/selection.ts`); new boolean `mergeIdents` (default false) sanitised with
  the other booleans. `tests/settings.test.ts`: defaults + round trip include
  `mergeIdents`; clamp cases -5→0, 5000→1000, 1000→1000, "x"→50, null→50, 40.4→40, 17.6→18.
- `main.ts`: `state.annotations` new shape (`name/format/rtUnit/skipped/outside/set/filter`);
  the old `list` replaced everywhere (info panel count `set.list.length`; drawAnnotations
  and showFindDialog minimally adapted to `set.list` - they are rewritten in N3/N5; the
  `annotationPanelRefresh()` call from N2 step 3 is added in N5 as the plan says).
- `loadAnnotations`: keeps only in-range annotations, builds `set = makeAnnotationSet(insideList)`,
  stores `outside = n - inside`; banners unchanged.
- Done when: typecheck, lint pass; `npm test` 127 pass.

## N3 - Fast overlay - DONE 2026-11-17

- `projectData` / `surfaceTopY` rebuilt on `makeProjector()` / `makeSurfaceTop()` factories
  (transform + view-projection matrix + surface ctx built once per overlay update); the
  `window.lcmsProject` / `window.lcmsSurfaceAt` hooks keep calling the wrappers, unchanged.
- `drawAnnotations`: module-level `annKey` skip (camSig, set.version, mergeIdents,
  annotationLabels, canvas size, cache residents); `drawList(set, mergeIdents,
  annotationLabels)` laid out (filter no longer affects drawing); DOM element pool
  `annPool` (dot/stem/lab reused, text/title updated only on change, extra title line
  "n identifications of this peptide" when merged); early-out clear hides the pool.
  `annKey = ""` wherever `state.annotations` is set/cleared.
- N3 step 5 measurements (temporary probe spec + temporary `state.annDrawMs` instrumentation,
  both removed after; same probe, demo/small.lcms + 100,000 random in-range CSV annotations,
  `annotationLabels: 1000`, 30 orbit frames, headless swiftshader):
  - before (N2 tree): avg `drawAnnotations` **542.9 ms**/frame (max 674.7), avg
    `lastRenderMs` 544.5 ms; load+parse+set 778 ms
  - after (N3 tree): avg `drawAnnotations` **1.96 ms**/frame (max 4.1), avg
    `lastRenderMs` 2.92 ms; load 606 ms
- Test change (meaning kept): `e2e/m3.spec.ts` "annotation labels are drawn" - with the N3
  element pool hidden labels stay in the DOM (`display:none`), so the label counting now
  counts visible labels only (was: count of children, always rebuilt). The Find-dialog test
  now fails on `state.annotations.list` (removed in N2) - the plan expects this and N7
  rewrites it.
- Uncommitted user changes present in the tree during this stage (kept, not committed by me,
  checks re-run with them in): touch drag/pinch + "Drag: rotate/move" mode button
  (`camera/input.ts`, `index.html` CSS + portrait layout), menu popup on-screen clamping
  (`ui/menu.ts`). s7 (1) + f2 (5) e2e pass with them.
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/m3.spec.ts` first test pass,
  Find-dialog test failing as the plan allows (rewritten in N7); s7/f2 e2e pass.

## N4 - The Annotations menu - DONE 2026-11-17

- New top-level menu between View and Help (`wireMenus`): Load annotations…, Clear
  annotations (now also `annKey = ""`), separator, check Show annotations, slider Show best
  (SHOWN_STEPS, `nearestStep` get), check Merge same idents (`setting` union gained
  `mergeIdents`), separator, Show all / Hide all (`setShown`/`filteredEntries`).
- Removed the View > Annotations submenu and the File menu's Load/Clear annotations items.
- Settings subscriber already calls `requestRender()` on any settings change (verified in
  `boot`): N4 step 4 satisfied.
- Deviation (earlier than plan): `showFindDialog` was removed in this stage, not N5 - with
  the menu items gone it was unreferenced and lint (`no-unused-vars`) failed. The `.find-*`
  CSS removal sits in the working tree (index.html). The menu item 10 ("Annotation panel")
  arrives with N5 as planned.
- The user's uncommitted tree changes (index.html CSS, camera/input.ts touch mode,
  ui/menu.ts popup clamp) are kept uncommitted; the N4 commit adds only viewer/src/main.ts
  (index.html's dead-CSS removal goes with the N5 index.html commit).
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/f2.spec.ts` 5/5 pass (the
  top-level menu test iterates all menus, no position assumptions; background-preset test
  green with the new bar).

## N5 - The Annotations panel - DONE 2026-11-17

- New `viewer/src/ui/annotationPanel.ts` per the plan's interface: filter (150 ms debounced),
  Show / Hide / Show only these (relabelled Show all / Hide all + only disabled with an empty
  filter), status line `N in total|matching · M shown · best min(limit,1000) drawn`, first
  300 rows + "… N more" row, checkbox (checked/indeterminate from `entryState`), row text
  click = show + flyTo + refresh, Escape closes, `open()` restores the filter text and focuses.
- `main.ts`: `annPanel` created once on `#stage`; `annotationPanelRefresh()` called from
  `loadAnnotations`, Clear annotations, the Merge check, `installFile` and `closeFile` (the
  panel closes when the ctx goes null); menu item 10 "Annotation panel" (check, enabled when
  loaded). `index.html`: the plan's `#ann-panel` CSS verbatim; dead `.find-*` CSS removed
  (Find dialog was dropped in N4).
- Side used: RIGHT (plan default `right: 8px`). Verified by screenshot + rects: panel x
  635..975 inside the stage (right edge 983); `#infopanel` x 983..1280 sits outside the
  stage, no overlap. Screenshot /tmp/opencode/n5_panel.png (worker cannot view images; the
  DOM rects show no overlap).
- The user's uncommitted index.html edits (drag-mode button CSS, portrait layout) are now
  committed with this stage's index.html; camera/input.ts and ui/menu.ts stay uncommitted
  (their behaviour is covered by the standing e2e runs).
- Done when: typecheck, lint pass; `npm test` 127 pass.

## N6 - Matching annotation files load automatically - DONE 2026-11-17

- `settings.ts`: boolean `autoAnnotations` (default true) + settings test (defaults true,
  round trip false). Menu: check "Load matching annotation files" after "Merge same idents".
- `loadAnnotations(name, bytes, auto = false): Promise<boolean>`: whole body in one try/catch
  (any error -> banner + false); auto banners ("found ... but did not load it: <reason>" /
  "loaded automatically from"); kept copy next to a stored .lcms (`companionStoreName`,
  remove `allCompanions`, `createWritable`; failure appends "could not keep a copy...").
  Type note: `bytes: Uint8Array<ArrayBuffer>` (TS DOM types reject a generic
  `Uint8Array<ArrayBufferLike>` as a write chunk; written as `new Blob([bytes])`).
- `loadCompanionFromUrl` / `loadCompanionFromStore` / `removeStoredCompanions` per the plan
  (fetch no-cache, size + `looksLikeHtml` guards, no HEAD requests). Call sites: boot `?url=`
  (ann param kept, else companion; label = the abs URL showFile stores), openUrlDialog,
  openStored. Local Open.../drop do no lookup.
- Clear annotations removes stored companions when the file is stored; `build.ts`
  `deleteStored` removes `allCompanions` too; `refreshStored` lists only `.lcms` names
  (verified, line 158) so companions never appear as stored files.
- New `e2e/n6.spec.ts` (page.route, pageerror assertions): 6/6 pass (11.6 s), including the
  stored-file sub-test (headless Chromium OPFS write worked - not skipped).
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/n6.spec.ts` 6/6 pass.

## Annotations plan 2 - summary

- N0 (done, e6c8c03 + 9637c2f): the reviewed fixes.md F1-F5 committed by name, then the
  plan + supplied `fix7/` code committed. `RawFileReader/` untouched; files always added by
  name; never pushed.
- N1 (done, 69bd52c): `fix7/{selection,companion}.ts(+tests)` copied verbatim (diffs silent);
  17 supplied unit tests pass (127 total).
- N2 (done, 8cd8fbb): `state.annotations` new shape (`set: AnnotationSet`, `outside`,
  as-typed `filter`); in-range filtering + `makeAnnotationSet` at load; settings clamp
  `0..MAX_SHOWN`; `mergeIdents` setting + tests.
- N3 (done, 8ccc4c2): fast overlay - `makeProjector`/`makeSurfaceTop` built once per overlay
  update, `annKey` unchanged-skip, `drawList` (<= min(limit,1000)) laid out instead of the
  full list, DOM element pool. Timings (100,000 annotations, demo small.lcms,
  annotationLabels 1000, 30 orbit frames, headless swiftshader): drawAnnotations
  **542.9 ms avg -> 1.96 ms avg** per frame (max 674.7 -> 4.1); whole-frame
  `lastRenderMs` 544.5 -> 2.92 ms. The N3 probe and its instrumentation were temporary and
  removed.
- N4 (done, 1bc21a9): top-level Annotations menu (Load/Clear, Show annotations, Show best
  slider over SHOWN_STEPS, Merge same idents, Show all / Hide all); View submenu and File
  menu annotation items removed. Deviation: `showFindDialog` deleted in N4, not N5
  (unreferenced code failed lint).
- N5 (done, 9022592): `ui/annotationPanel.ts` (filter + debounce, Show/Hide/Show only these,
  status line, 300-row list with tri-state checkboxes, click-to-fly, Escape); wired into
  main.ts + `index.html` CSS. Panel side: **right** (`right: 8px`) - no overlap with
  `#infopanel` (rects 635..975 vs 983+; screenshot /tmp/opencode/n5_panel.png).
- N6 (done, b4ccf92): `autoAnnotations` setting + menu check; `loadAnnotations` now
  `Promise<boolean>` with the plan's auto banners and stored-copy keeping; companion
  lookup from URLs (`?url=`, Open from URL) and from stored files; Clear/Delete remove
  stored companions; `e2e/n6.spec.ts` 6/6 (incl. the stored-file case; headless OPFS write
  worked, not skipped).
- N7 (this commit): `e2e/m3.spec.ts` Find-dialog test rewritten as the Annotations panel
  test (filter counts, Show only these, checkbox hide, click-to-fly with the M4 deep-zoom
  allowances, slider cap 1000) + merge test with new `public/demo/merge-test.csv`
  (3 x SAMEPEP + 2 others; merge off up to 3 labels, merge on 1 label, panel row "x3");
  README Annotations section rewritten (menu, panel, Show best cap, merge, filter rules,
  companion names, demo deploy note); AGENTS.md updated. Full check: cargo fmt/clippy/test
  (69), typecheck, lint, vitest 127, build, `npm run e2e:fast` **48/48** (22.9 min).
- Test changes (meaning kept): m3 label-count assertions count visible labels (N3 element
  pool); the merge test presses Escape after menu check clicks (a check click keeps the
  menu open - pre-existing menu behaviour, not changed).
- Deviations: showFindDialog removed at N4 (lint); `bytes: Uint8Array<ArrayBuffer>` in
  loadAnnotations (TS DOM write-chunk typing); companion-store write via `new Blob([bytes])`.
- Not run / for the user:
  - visual check in a Windows browser with a large real file (datasetB + `peptide.csv` or the
    `.mzid` from `$LCMS_TESTDATA`): the panel, filter, Show only these, Merge, Show best
    1000, and that orbiting stays smooth;
  - a matching-file check on a real web server (the N6 e2e used Playwright routes on the
    dev server, not a production server).
- Notes for later stages: `viewer/public/demo/merge-test.csv` is a committed test fixture;
  the user's uncommitted touch-input (`camera/input.ts`) and menu-clamp (`ui/menu.ts`)
  changes are still in the working tree (s7/f2/m3/n6 all green with them; N5's index.html
  commit already swept in their index.html CSS part).

# PLAN_SERVER (K0-K8) — started 2026-11-17

