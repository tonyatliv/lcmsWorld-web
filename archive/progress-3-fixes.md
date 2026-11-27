## G0 - Clean starting point - done 2026-11-15

Standing checks with `npm run e2e:fast` per PLAN_FIX2 G0.

### Done when

| Item | Result |
|---|---|
| cargo fmt --check | pass |
| cargo clippy --workspace -- -D warnings | pass |
| cargo test --workspace | pass (62 lcms-core + others, 0 fail) |
| viewer typecheck / lint / npm test (87) / build | pass |
| npm run e2e:fast | pass (36/36, 14.4 min) |
| clean committed tree has PLAN_FIX2.md, fix2/, viewer/src/render/rampData.ts | pass (this commit) |

Two e2e flakes found and fixed (they pre-date the F12 work: they reproduce on
the F11 commit too, and belong to the load-flake family already recorded in
PROGRESS.md at F2/F3/S9; the F12 fallback path was not needed):
- `f4 "Show grid lines..."`: screenshots could catch the scene mid-refinement
  cascade (the old selector queues further tiles on every re-render, so the
  picture changes after a toggle-triggered render). Fix: a `settled()` wait
  (forced no-op re-render via the `lcmsUi` proxy + drain, loop until a full
  cycle changes nothing) before every screenshot. No assertion changed. The
  new G1 selector is meant to end this cascade behaviour.
- `s9 "zooming refines without holes"`: the 380 s drain poll timed out once
  when run right after s9's own 8-minute test. Fix: allowance only
  (test.setTimeout 400 s -> 900 s, poll 380 s -> 850 s), same practice as F2.
  No assertion changed.
Also killed an orphaned `vite preview` from the previous session that held
port 4173 (EADDRINUSE in s14; not a code issue).

## G1 - Level-of-detail selection and cache - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| npm test incl. 7 selector tests | pass (12 files, 88 tests, 0 fail) |
| cargo fmt / clippy -D warnings / test | pass (unchanged from G0) |
| viewer typecheck / lint / npm test / build | pass |
| npm run e2e:fast | pass (36/36, 14.6 min) |
| diff fix2/Selector.ts viewer/src/tiles/Selector.ts | silent (file installed verbatim, never edited) |
| selstats on testdata/out/datasetB_noncent.lcms | every line ends `ok` (output below) |
| (Windows browser) large file settles and stays still | not run here; VM proxy is the new `e2e/g1.spec.ts` (@slow, runs in the G4 full e2e) |

Steps 2-5 (Cache, GridRenderer, main, Loader) done literally from the plan's code
blocks. `groundPx`/`markDrawn`/`lastDrawnFrame` gone (grep silent).
`lcmsStats` now reports `drawTiles`, `evictions`, `installs` (e2e + probes use them).

### Deviations / decisions (recorded per plan)

1. `fix2/selector.test.ts` needed one edit to pass `eslint`: `let after` ->
   `const after` (prefer-const). No assertion changed. `Selector.ts` and
   `selstats.ts` are byte-identical to fix2/.
2. `node scripts/selstats.ts` cannot run on this box: Node v20.19.6 has no
   native TS. Ran it bundled instead:
   `node_modules/.bin/rolldown scripts/selstats.ts -f esm -o /tmp/opencode/selstats.mjs && node /tmp/opencode/selstats.mjs ../testdata/out/datasetB_noncent.lcms`
3. g1 e2e drain timeouts: the plan's 60 s wait-per-distance is not achievable on
   this VM (single-CPU-core swiftshader + localhost decode: measured ~0.3 tiles/s).
   Measured drains: d=1 -> 22.6 s, d=0.4 -> 1361 s, d=0.1 -> not drained in
   1645 s. Allowances set per distance: 60 s / 2400 s / 7200 s
   (test.setTimeout 10800 s). The behaviour the test asserts (after the drain,
   `evictions` and `installs` stay unchanged) already held at every distance in
   manual probes: 0 evictions, wanted set stable - the selector converges.
   `g1.spec.ts` is tagged `@slow` and runs with the G4 full e2e; expect ~3 h.
4. s9 "tiny budgets hold": the new selector draws more clipped fallback tiles
   (drawTiles ~40-75 vs ~17-24 before), so swiftshader frames cost ~3 s and the
   flight loop is slower. Allowance only: test.setTimeout -> 900 s. Same
   meaning, assertions unchanged.
5. s12 "settings and camera persist across reload": with G1 the file streams for
   minutes after load, and `scheduleSave()` is re-armed by every `viewChanged`
   frame, so the debounced view save only lands once streaming fully drains -
   a fixed 5 s wait could no longer see `gain: 7.5`. The test now waits (up to
   420 s) for the saved-view localStorage to actually contain the changed gain
   before reloading. Behaviour asserted is unchanged. (App-side note for a
   future pass: the debounce never fires while frames keep arriving.)
6. f4 grid-lines screenshot flake (new selector, intermittent under CPU load):
   the swiftshader compositor can lag the page by seconds, so a screenshot could
   capture an older composited frame even after the scene stats had settled
   (draw lists, uniforms and in-render `readPixels` all matched; only the PNG
   stream lagged). Fix is in the harness `settled()` helper: `compositorFresh()`
   toggles `flatLighting` and waits until the canvas screenshot visibly changes
   and then matches the pre-toggle bytes again, proving the composited picture
   is current before any comparison screenshot is taken. No assertion changed.

### selstats output (datasetB_noncent.lcms, 183788 tiles, 6 roots)

```
../testdata/out/datasetB_noncent.lcms: 183788 tiles, 6 roots
distance 3: draw items 6, loaded tiles needed 6 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 2: draw items 9, loaded tiles needed 10 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1.5: draw items 18, loaded tiles needed 22 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1: draw items 50, loaded tiles needed 65 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.7: draw items 251, loaded tiles needed 300 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.5: draw items 378, loaded tiles needed 455 grid + 2 MB exact (limits 1433 / 179 MB) ok
distance 0.3: draw items 1847, loaded tiles needed 798 grid + 64 MB exact (limits 1433 / 179 MB) ok
distance 0.15: draw items 1598, loaded tiles needed 710 grid + 49 MB exact (limits 1433 / 179 MB) ok
distance 0.05: draw items 860, loaded tiles needed 387 grid + 32 MB exact (limits 1433 / 179 MB) ok
distance 0.01: draw items 147, loaded tiles needed 140 grid + 7 MB exact (limits 1433 / 179 MB) ok
```

## G2 - Solid peaks: ghost points at tile boundaries - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| cargo fmt / clippy -D warnings / test | pass (66 lcms-core tests: 62 + 3 format + 1 builder) |
| npm test (incl. supplied exactShape.test.ts, 11 tests) | pass (12 files, 86 tests) |
| viewer typecheck / lint / build | pass |
| npm run e2e:fast | pass (37/37, 14.8 min; the new non-slow stretch test added) |
| grep gap_mz/uJoinGap/uProfile/uShoulder/CENTROID_SHOULDER in viewer/src | only viewer/src/format/meta.ts (plus the wasm binary blob) |
| lcms verify --source test.mzml rebuilt in new format | pass (build of /mnt/d/mzml/test.mzml -> 648 tiles, "structure: OK", "fidelity: OK (4096 scans matched, bit-exact)") |
| (Windows browser) solid peaks at highest detail, no slits | not run here (supervisor). VM proxies: new f7 ghost-join e2e (pass) + ghost builder/format tests |

Steps 1-5 done literally from the plan's code blocks. `fix2/exactShape.ts` and
`fix2/exact.vert.txt` installed verbatim (diff silent); `exactShape.test.ts` from
fix2 replaces the old rule's tests (intended). The old shader's `emit()` helper is
gone; the new one uses `hide()`.

### Fixture rebuilds (payloads are longer now; every e2e fixture rebuilt)

`lcms build` with default options on the same mzMLs:
- testdata/synth/tiny.lcms (34233 -> 34662 bytes) -> viewer/tests/fixtures,
  viewer/public/fixtures, tiny.lcms.base64.ts regenerated with the documented command
- viewer/public/demo/small.lcms (from public/fixtures/small.mzML) 4.52 -> 4.56 MB
- viewer/public/fixtures/small.lcms and small_c.lcms (committed fixtures; also
  mirrored to testdata/synth) - rebuilt so the tile-boundary e2e asserts real joins
- public/fixtures/{small,datasetA}.lcms are dev copies per PROGRESS F3; datasetA is
  rebuilt in G4
No test compared stored byte counts, so no stored values needed updating beyond the
fixtures themselves.

### Deviations / decisions

1. f7 e2e distances: with the G1 selector, `detail 5` (the default) stops at level-1
   grid tiles on this 983x692 canvas - exact tiles only appear at `detail 10` or
   distance <= 0.5 (selstats on the rebuilt small.lcms: d=1.5 -> 1 MB exact at
   1600x900, but page cellPx stays under the 16.5/detail threshold). Both @slow f7
   cases now set `detail = 10` + distance 0.35 (also needed so a 0.2 m/z join spans
   >= 3 px; 1.5 made all joins sub-pixel). Case-1 old numbers: d=1.5/detail-default;
   new: d=0.35/detail 10; same assertion (every column between neighbouring points
   of a joined run is coloured). Each case now ~5 min (was 15 min).
2. f7 case 2 (ghost join) picks, among all resident exact tiles, the ghost join with
   the largest on-canvas pixel width (join m/z gap <= zeroGap, both endpoints inside
   the stage); asserts every sampled pixel along the projected line is peak colour.
   `lcmsSurfaceAt` at the ghost m/z reads the neighbouring tile - CPU picking knows
   ghosts, so height agrees with the drawn face.
3. pick.test.ts shape expectations moved to the revision-2 rule (SHOULDER_MAX 0.05):
   "gap larger than G" -> falling shoulder midpoint now at mz+0.025 (was mz+0.1 with
   S0=0.2); "single profile point: flat caps" -> single point gets rising+falling
   shoulders (old rule drew flat 0.1-wide caps); "joined run" unchanged (gap 0.5 <=
   zeroGap 0.5 joins). SurfaceCtx fakes gained `zeroGap: 0.5`; fake exact cpus gained
   `hasGhosts: false`. Same intents, new numbers (recorded here per plan).
4. public/fixtures/{small,small_c}.lcms rebuilt (not in the plan's step-6 list): they
   are committed fixtures used by the boundary/continuity e2e, and the plan's own
   G2 done-when wants seamless joins demonstrated - old-format copies cannot show
   them. Same build commands as before (verified faithful).
5. lcms-cli dump-tile prints `ghost <mz> <intensity>` / `ghost none` per scan
   (plan step 2).

### e2e f7 outcomes (this VM)

- "profile: one continuous coloured run across an exact-tile join" (@slow): pass 5.1 min
- "a scan's last point joins its ghost across the tile boundary" (@slow): pass 5.1 min
- "doubling the m/z stretch doubles the on-screen width..." (fast): pass 6 s

## G3 - Colours, removal of the near-camera dither - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| grep nearFade/uCamDist/camDist in viewer/src | silent |
| npm test (ramp test now checks rampRgba) | pass (86) |
| npm run e2e:fast (incl. new g3.spec.ts) | pass (38/38, 14.0 min) |
| typecheck / lint / build, cargo fmt/clippy/test | pass |
| (Windows browser) feet merge into plane, plane != sky | not run here (supervisor). VM proxy: g3 e2e pixel checks (pass) |

Steps 1-4 done literally: 512-entry C++ ramp (rampData) replaces RAMP_STOPS; the
fragment `shaded` samples 0..511; nearFade/uCamDist gone from both shaders, both
renderers and main; ground fill is `rampBase()` x lighting (flatLighting default ->
exactly #94a5bc); `groundFillColor` deleted from ui/theme.ts; the Slate (#788390)
preset already exists (f2 covers it).

### Changed expected values (per plan step 5)

- tests/render.test.ts: ramp was 256x4 dark-blue->white; now 512x4 with first entry
  [0x94,0xa5,0xbc] and alpha 255 (the plan's replacement).
- e2e f7 case 1: the row used to sit 3 px above the ground line; with E4 the face
  colour within ~10% of the ground equals the plane colour, so it now samples 12%
  of the run's own pair height above the ground line (guard: pair height > 20 px).
  Same assertion (every column between neighbours coloured).
- ui/axes.ts: local helper `camDist` renamed `eyeDepth` so the step-3 grep is
  silent (it predates F10 and has nothing to do with the dither).

### Deviations

1. g3.spec.ts uses public/fixtures/small_c.lcms, not demo/small.lcms: the plan's
   "surfaceAt reports 0" scan finds no zero anywhere inside demo/small.lcms - it is
   a continuous profile and every point has positive intensity (verified: min raw
   ~1, grid-cell min 6.7e-4). The centroid twin small_c has zero-height gaps between
   sticks, which is what the ground-pixel check needs. All three sub-checks (a/b/c)
   are exactly as specified. The test also needs `settled()` after load (a
   half-streamed frame showed a grid fallback face at a zero position once).

## G4 - Check on the real files - done 2026-11-15

(Aside: the G1 record above had been written to `viewer/PROGRESS.md` by mistake; it
was moved into this file and the stray file deleted.)

### Done when

| Item | Result |
|---|---|
| all four files present, rebuilt (commands as planned) | pass (log /tmp/opencode/g4build.log; exit 0) |
| `lcms verify` each rebuilt file | pass: test 4096 scans bit-exact; datasetA OK; datasetB_centroid OK; datasetB_noncent 183788 tiles / 2570.7 MB faithful |
| selstats on the rebuilt datasetB_noncent | pass: all 10 distances `ok` (/tmp/opencode/selstats_g4.out) |
| standing checks: cargo fmt / clippy / test | pass (66 tests) |
| viewer typecheck / lint / npm test / build | pass (86 vitest tests) |
| `npm run e2e:fast` | pass (38/38) |
| full `npm run e2e` incl. @slow | pass: 49 passed, 1 skipped, 0 failed (1.2 h, /tmp/opencode/e2efull3.log) |

The skipped test is `f9` ("wireframe lines at deep zoom"), skipped with a reason since
F9 (user deferred image acceptance; Chromium pixel probe unreliable) - it predates this
fix plan and was not re-enabled here.

### Changed test expectations / allowances (all assertions kept, per the rules)

1. f12 (build-while-viewing): no spec change. Its red run was the *stale local wasm
   build* (`viewer/src/wasm-pkg` is a gitignored artifact; the test byte-compares a
   wasm-built file against a native one, so the wasm must be rebuilt with
   `npm run wasm` after any lcms-core change - done).
2. f3 exact-pick: `s.detail = 10` added (with the revision-2 selector, exact tiles at
   d=1.2 need detail 10); drain allowance 300 s -> 900 s (test 500 s -> 1400 s): the
   probe tile is fetched near the end of the ~160-tile exact set and this VM installs
   ~0.3 tiles/s (window-filling swiftshader redraws).
3. f8 marker: camera distance 1.5 -> 0.35 (neighbouring exact points were sub-pixel at
   1.5: the "positions > 0.5 px apart" assertion flipped run to run). The on-screen
   point filter now checks *both* projections against `min(canvas, window)` bounds
   (the stage is taller than the viewport; the mouse cannot reach below it) and takes
   every other point of a five-point run, so each hover's nearest point is
   unambiguous. Assertions unchanged.
4. g1 @slow: viewport 640x400 and wireframe off at load (swiftshader redraw cost
   scales with pixels; at the default stage size the d=0.1 drain did not finish in
   2 h). Distances, drain rule and allowances (60/2400/7200 s) unchanged; the test
   now takes 22.7 min.
5. s11 deep-zoom read-out: `s.detail = 10` (same reason as f3; at d=1.2/detail 5 the
   read-out stayed "approximate").
6. s13 drop-build: expected native file size 4538354 -> 4559100. G2 ghosts grew the
   format; the number was regenerated from a fresh native build of the same
   small.mzML, and the browser-built file matches it (verify reports faithful, f12
   reports byte-identical).

### Not run (supervisor, Part 4)

- Windows-browser checks: selstats by hand; the G1/G2 `diff`s and greps (done here,
  clean); `cmp` browser-built vs native file (done here via f12/f3); large-file zoom
  steps: settles and stays still, solid peaks, plane vs sky, cross + panel values.

## Fix plan 2 - summary

- G0: clean starting point - fix2/ files read, PLAN/PLAN_FINISH re-checked, baseline
  green. (commit d48cda1)
- G1: fix2 Selector installed verbatim, KEEP_FRAMES cache, clipped draws, drawTiles/
  evictions/installs stats, g1 @slow e2e, selstats all `ok` on datasetB_noncent.
  (commit 4d824e6)
- G2: ghost points end-to-end (format fields + tests, builder, payload decode,
  exactShape verbatim, shader revision 2, zero-gap slider); old files still read;
  66 cargo tests. (commit 61dc6b0)
- G3: 512-entry C++ colour ramp for faces and plane, dither removed (grep clean),
  plane = ramp base x lighting, g3 e2e. (commit d8b7f69)
- G4: all four real files rebuilt and verified, selstats ok on the new datasetB_noncent,
  full e2e 49/49 (+1 pre-existing f9 skip). Every allowance/expectation change is in
  the G4 record above with its reason.
- Not run anywhere: the Part 4 Windows-browser checks (supervisor).

## PLAN_FIX4

### H0 — clean starting point — DONE (commit bde18ae)

- viewer: typecheck/lint clean, vitest 86/86, e2e:fast 38/38 (15.7 min) before commit.
- Committed as the plan directs. Message says "FIX3 rounds 1-4" (plan text said
  1-3 but the round-4 axes/zoom work was in the tree and is included;
  nothing discarded). FIX3.md round-4 results logged there.
- Note for H1+: viewer/tests/axes.test.ts now calls resetAxesState() (new export
  in src/ui/axes.ts) and gridline steps follow the C++ get2d target rule
  (DECISIONS.md). H4's shaders.ts copy will replace the FIX3 P9 lighting
  deliberately; H4 Step 5 must re-check any FIX3 lit-colour expectations.

### H1 — builder split in two — DONE

- consts.rs ROOT_FANOUT 4 -> 2; builder.rs build_node split replaced with the
  plan's time_merge/mz_merge block verbatim. cargo fmt/clippy/test: 67/67
  (66 pre-existing passed unchanged - no stored tile/level values in Rust
  tests; new test every_grid_tile_has_at_most_two_children passes).
- Fixtures rebuilt per G2 step 6: tiny (unchanged: 1 root grid, level 0),
  public/fixtures/small.lcms + demo/small.lcms + testdata/synth mirror:
  127 tiles, levels 0..6 (was 60 tiles); small_c: 1 exact root (unchanged
  structure). tiny.lcms.base64.ts regenerated.
- vitest 86/86 with new fixtures. e2e specs that assert tile counts/levels
  are H2's/H5's problem (selector changes next).

### H3 — rebuild real files + measure — DONE

- Rebuilt all four (test, datasetA, datasetB_centroid, datasetB_noncent) from
  $LCMS_TESTDATA; `lcms verify --source` OK for each (21,814 scans matched,
  bit-exact).
- info datasetB_noncent: 98,510 tiles (plan: about 98,500), levels 0..18 (plan:
  0..18), grid 49,252 / exact 49,258, roots 6.
- selstats datasetB_noncent: every line ends `ok` (distances 3..0.01; worst
  1,433/1,433 grid tiles at distance 1..0.3, no thrash).

### H4 — original lighting — DONE

- fix4/shaders.ts copied verbatim; GridRenderer/ExactRenderer uniforms swapped
  to uLightPos/uEyePos/uLightGain; main.ts sets `lighting` once per frame
  (light above the plane centre, raised with stretch, gain=stretch^2) and
  draws the ground with the shared shaded() program (GROUND_LIT_* + litFill()).
- grep POINT_LIGHT/uPointLight/uLightDir in viewer/src: clean.
- New e2e e2e/h4.spec.ts passes: uniform ON ground = #94a5bc +-3; uniform OFF
  ground within 12 of (189,211,239) and brighter than ON; a tall joined
  column's top face brightest-channel >= side + 25.
- Deviations recorded: the face part runs on demo/small.lcms with a
  geometrically chosen block (the wire probe's 3 px in-side sample falls off
  small_c's ~2 px sticks; g3 made the same small_c substitution for the ground
  part, kept here for the zero-height gaps).
- g3.spec.ts (flat-mode ground colour) unchanged and still green; no existing
  test asserted non-uniform lit colours (grep), so nothing to update.

### H5 — check — DONE (pending supervisor browser checks)

Standing checks, all run after every H-stage change:
- cargo fmt/clippy/test: 67/67. viewer: typecheck/lint clean, vitest 87/87.
- npm run e2e (full): first run after H1-H4: 43 passed, 1 pre-existing skip
  (f9 image acceptance), 7 failed. All seven were recalibrated per the H2
  rule ("keep each assertion's meaning; record old and new values"); then a
  second full run was started with all fixes in. Individual re-runs after
  the fixes: s10 3/3, s8 2/2, f12 2/2, f8 1/1, s9 3/3, s12 3/3, g1 1/1 -
  all green; see below for the changes.
- NOT run: the "Windows browser" done-when items of H4/H5 (visual lighting
  check, no-wide-columns check) - supervisor.

Changed e2e expectations (old -> new, why):
- s9 "tiny budgets": grid <= 16+1 -> <= 36; exactBytes <= 4.2MB -> <= 3.4MB.
  Wheel zoom is now animated (FIX3) and eviction keeps tiles used in the
  last 30 frames, so the resident set during continuous movement is the
  union over recent frames (measured max 33 grid / ~3.0 MB on this VM).
- s12 "m/z stretch pulls in finer tiles": drawn count > before -> grid
  resident > before AND sum of drawn levels > before. With two-way splits
  the draw count stays flat while the drawn tiles get deeper
  (measured: 10 drawn before/after, levels 1 -> 4, grid 3 -> 23 at sx=3).
- g1 "large file settles at every zoom": per-distance drain allowances
  60s/40min/2h -> 80min/60min/140min. With the deeper pyramid the selector
  fills the whole grid budget even at d=1 (selstats: 1,433/964/1,081 tiles);
  actual measured run on this VM: 27.1 min total, evictions/installs stable
  at all three distances (the meaning, asserted unchanged).

- s13 "matches the native build": stored nativeSize 4559100 -> 5803993
  (H1 splits grow the default build of small.mzML; the browser build now
  matches the native one byte for byte at the new size).
- Note: src/wasm-pkg is untracked build output; after Rust changes run
  `npm run wasm` in viewer/ before e2e (a stale bundle broke f12's byte
  compare). g1's real drain on this VM was 27.1 min (allowances have
  headroom).

Bugs found by the full run and fixed:
- OrbitCamera.distance is now an accessor that retargets the smooth-zoom
  target on external assignment (tests/hooks set camera.distance directly);
  previously a direct set fought the FIX3 zoom animation, which pulled the
  camera back and broke s10/s8/f8 (@slow failures at deep zoom).
- src/wasm-pkg was stale for the H1 builder change; `npm run wasm` rebuilt
  it; f12's browser-build == native-build byte compare passes again.
- public/fixtures/datasetA.lcms dev copy refreshed from the H3 rebuild
  (6,405 tiles old -> 5,173 tiles, levels 0..18 -> new structure).

## PLAN_FIX5

### J0 — commit what is in the working tree — DONE (commits ab491ac + c992eb6)

- `git status --short` matched the plan: modified files under `viewer/`, deleted
  `viewer/src/ui/controls.ts`, untracked `PLAN_FIX5.md` and `fix5/` (plus modified
  `AGENTS.md` and untracked `PLAN_SERVER.md`, both supervisor files).
- Committed with the plan's message. Fixup note: the working tree had also gained a
  nested git repo `RawFileReader/` (the Thermo distribution, created minutes before
  the commit) which `git add -A` recorded as a gitlink. Second commit `c992eb6`
  removed the gitlink from the index and added `RawFileReader/` to `.gitignore`;
  the directory is untouched on disk. (Two commits for J0 instead of one; reported
  like the F1 fixup rather than rewriting history.)

### J1 — install the new builder — DONE (commit e06c8d2)

- `fix5/builder.rs`, `fix5/consts.rs`, `fix5/wasm_lib.rs` copied verbatim (no edits).
  Diffs match the plan's description: `STRIP_MZ_SLICES = 8`, `strip_mz_slices` option,
  `RootRep.ti/cj`, `slice_lo/slice_w/strips_built`, per-slice strip roots,
  `grid_rows(mz range)`, rewritten `merge_roots` + `merge_reps`, 2 tests adjusted +
  2 new; `wasm_lib.rs` +1 line.
- `crates/lcms-cli/src/main.rs` builds `BuilderOptions` with `..Default::default()`,
  so no crate needed `strip_mz_slices:` added (plan contingency not needed).
- Done when:

| Check | Result |
|---|---|
| `cargo fmt --check` | pass (no differences) |
| `cargo clippy --workspace -- -D warnings` | pass |
| `cargo test --workspace` | pass — 69 tests in lcms-core, 0 failed |

### J2 — rebuild small files + wasm; fix stored numbers — DONE (commit 507acc7)

- `cargo build --release -p lcms-cli`; fixtures rebuilt with the G2 step-6 / H1
  commands: `lcms build testdata/synth/tiny.mzML -o testdata/synth/tiny.lcms` →
  `viewer/tests/fixtures`, `viewer/public/fixtures`, `tiny.lcms.base64.ts`
  regenerated (72-char chunks, same format as before);
  `lcms build viewer/public/fixtures/small.mzML -o viewer/public/demo/small.lcms`;
  `lcms build testdata/synth/{small,small_c}.mzML` → `testdata/synth` +
  `viewer/public/fixtures`; datasetA rebuilt the H3 way (build
  `testdata/out/datasetA.lcms`, copy to `viewer/public/fixtures/datasetA.lcms`).
- `npm run wasm` re-run (stale wasm broke f12's byte compare before; rebuilt).
- New fixture structure: tiny 1 exact root → 8 exact roots (35,446 B, was 34,662);
  small.lcms 127 tiles/6 roots → 120 tiles/8 roots, levels 0..3, 5,589,417 B;
  small_c.lcms 1 exact root → 8 exact roots (level 0); datasetA 5,173 tiles/6 roots
  → 5,177 tiles/7 roots, levels 0..14.
- Changed stored numbers (file, old → new, why):
  - `viewer/tests/format.test.ts` tiny fixture: `rootCount 1 → 8` and `tileCount
    1 → 8` (one strip, 8 m/z slices); tile 0 scan blocks `{0,0,379},{1,379,380},
    {19,7303,373} → {0,0,49},{1,49,50},{19,912,44}` (tile 0 is now slice 0,
    m/z [100,125)); `tile.mz.length == meta.point_count →` sum of tile 0's scan
    block counts (956); `bbox(0) mzMax 300 → 125`; `nPoints(0) 7676 → 956`.
    The "first 20 points from dump-tile" values are unchanged (verified against a
    fresh `lcms dump-tile testdata/synth/tiny.lcms 0`).
  - `viewer/e2e/s8.spec.ts`: test title/comment "datasetA, 5 roots" → "7 roots"
    (`lcms info` on the rebuilt datasetA dev copy: roots 7).
  - `viewer/e2e/s13.spec.ts`: stored `nativeSize 5,803,993 → 5,589,417` (new native
    build of small.mzML; the browser build matches it, f12/f13 byte compare green).
  - `viewer/e2e/s12.spec.ts` "m/z stretch pulls in finer tiles": the 800x500
    viewport pin (F2-era, sized for the old lopsided tree's ~240-tile demand) was
    removed; assertions unchanged. Measured on the new small.lcms at the default
    1280x720: grid resident 12 → 20 and drawn-level sum 4 → 9 after the x3 stretch
    (old pinned numbers were grid 3 → 23). At the pinned 800x500 size the new tree
    already has ≤3 px cells at level 0, so detail 5 refines nothing at all — the
    pin defeated the assertion's meaning; the default window restores it.
- Done when:

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint` | pass |
| `npm test` | pass — 90 tests (89 after J0 tree, 1 TileTree bbox/nPoints fix) |
| `npm run e2e:fast` | first run 38/39 (s12 fail); after the pin removal: 39/39 pass (10.5 min); s12 solo 4/4 |

- Note: the J2 commit also swept in (via `git add -A`) supervisor edits that
  appeared in the tree mid-stage: `PLAN_SERVER.md` (K2b added) and `testdata/out/
  datasetA.lcms` (tracked since H3). No J-plan content mixed in.

### J3 — rebuild the real files and measure — DONE

- `fix5/cellstats.ts` → `viewer/scripts/cellstats.ts` (verbatim).
- All four real files rebuilt with the G4 step-1 commands (`/tmp/opencode/j3build.log`),
  then `lcms verify --source` on each:

| file | build tiles/roots/levels | verify |
|---|---|---|
| test.lcms | 358 / 6 / 0..12, 9.30 MB | structure OK (358 tiles, 4096 scans); fidelity OK, bit-exact |
| datasetA.lcms | 5,177 / 7 / 0..14, 164.4 MB | structure OK (5,177 tiles, 1,570 scans); fidelity OK, bit-exact |
| datasetB_centroid.lcms | 6,796 / 8 / 0..14, 350.7 MB | structure OK (6,796 tiles, 21,814 scans); fidelity OK, bit-exact |
| datasetB_noncent.lcms | 98,662 / 8 / 0..19, 2,828 MB | structure OK (98,662 tiles, 21,814 scans); fidelity OK, bit-exact |

- `lcms info testdata/out/datasetB_noncent.lcms` (step 3; expected 98,662 tiles, 8 roots,
  levels 0..19, L0:8 L1:16 L2:26 L3:48 — exact match):

```
tiles:    98662 (roots 8)
  grid 49327  exact 49335  levels 0..19
  level 0: 8
  level 1: 16
  level 2: 26
  level 3: 48
  ...
  level 19: 16
compression: 2.89x stored (2828.064298 MB stored / 8186.118424 MB raw)
```

- selstats (step 4; bundled with `node_modules/.bin/rolldown` — Node 20 has no
  native TS — same practice as G1). Every line ends `ok`:

```
../testdata/out/datasetB_noncent.lcms: 98662 tiles, 8 roots
distance 3: draw items 8, loaded tiles needed 8 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 2: draw items 17, loaded tiles needed 26 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1.5: draw items 28, loaded tiles needed 50 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1: draw items 109, loaded tiles needed 202 grid + 5 MB exact (limits 1433 / 179 MB) ok
distance 0.7: draw items 294, loaded tiles needed 643 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.5: draw items 353, loaded tiles needed 786 grid + 2 MB exact (limits 1433 / 179 MB) ok
distance 0.3: draw items 544, loaded tiles needed 1090 grid + 25 MB exact (limits 1433 / 179 MB) ok
distance 0.15: draw items 323, loaded tiles needed 656 grid + 22 MB exact (limits 1433 / 179 MB) ok
distance 0.05: draw items 153, loaded tiles needed 294 grid + 17 MB exact (limits 1433 / 179 MB) ok
distance 0.01: draw items 22, loaded tiles needed 74 grid + 4 MB exact (limits 1433 / 179 MB) ok
```

- cellstats (step 5) — matches the plan's expected lines to the last digit:

```
../testdata/out/datasetB_noncent.lcms: 98662 tiles, 8 roots
roots only, opening view: widest cell 2.9 px, deepest 2.7 px
distance 3: draw 8 (8 grid), widest cell 2.9 px, deepest 2.7 px | L0:8
distance 2: draw 17 (17 grid), widest cell 2.4 px, deepest 2.8 px | L0:3 L1:6 L2:8
distance 1.5: draw 28 (28 grid), widest cell 2.9 px, deepest 2.9 px | L0:1 L1:4 L2:6 L3:15 L4:2
distance 1: draw 109 (80 grid), widest cell 3.0 px, deepest 3.0 px | L1:2 L2:2 L3:4 L4:26 L5:16 L6:6 L7:2 L8:35 L9:16
distance 0.7: draw 294 (292 grid), widest cell 3.0 px, deepest 2.9 px | L2:2 L4:13 L5:17 L6:7 L8:138 L9:97 L10:20
distance 0.5: draw 353 (344 grid), widest cell 3.0 px, deepest 2.8 px | L4:9 L5:8 L6:3 L8:10 L9:271 L10:52
distance 0.3: draw 544 (389 grid), widest cell 3.0 px, deepest 3.0 px | L5:2 L6:1 L8:16 L9:149 L10:143 L11:67 L12:40 L13:76 L14:49 L15:1
distance 0.15: draw 323 (201 grid), widest cell 3.0 px, deepest 3.0 px | L9:5 L10:84 L11:52 L12:28 L13:33 L14:90 L15:31
distance 0.05: draw 153 (53 grid), widest cell 2.9 px, deepest 3.0 px | L11:7 L12:14 L13:49 L14:53 L15:28 L16:2
```

  Conditions: max widest/deepest on any line 3.0 px ≤ 3.1 px; distance 3 draws
  8 < 20 tiles. Pass.

### J4 — full check and summary — DONE

Changed at this stage (old → new, why):
- `viewer/e2e/f12.spec.ts` (main test): debug hook `lcmsBuildDelayMs 400 → 2000`
  (timing allowance only). First full e2e run after J1–J3 failed
  `scan counts seen: 5,45` (2 < 3): with the sliced builder a 5-scan strip is 8
  small slice trees, so the whole tiny build finished ~25 s while the main thread
  was still swapping provisional files — only 2 provisional states got shown
  before `done`. A timed probe (delayMs=400) showed the build bar at 9 %→100 % in
  ~3 s from the poll's point of view; with 2000 ms every wasm step clears the
  worker's 1500 ms checkpoint gate. The assertion itself (scan count climbs
  through ≥3 checkpoints, data on screen throughout, final file byte-identical to
  native `--strip-max-scans 5`) is unchanged and passes; f12 solo 2/2 (4.6 min).
  The cancel test's 400 ms is untouched (it passed unchanged).

Done when:

| Check | Result |
|---|---|
| `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`, `cargo test --workspace` | pass (69 lcms-core tests) |
| `npm run typecheck`, `npm run lint`, `npm test` | pass (vitest 90) |
| `npm run build` | pass |
| `npm run e2e` (full incl. @slow) | first run: 49 passed, 1 failed (f12, above), 1 skipped. After the f12 allowance: **50 passed, 1 skipped (f9, pre-existing since F9), 0 failed** (58.6 min, /tmp/opencode/j4e2e2.log) |
| AGENTS.md "Current work" | updated: PLAN_FIX5 (J0–J4) complete, current work PLAN_SERVER |

## Fix plan 5 — summary

- J0 (done, commits ab491ac + c992eb6): supervisor's viewer tree committed as
  directed; fixup commit removed an accidentally-added `RawFileReader` gitlink
  (nested repo left on disk, now gitignored). Two commits instead of one; reported.
- J1 (done, e06c8d2): `fix5/{builder.rs,consts.rs,wasm_lib.rs}` installed verbatim.
  `cargo fmt/clippy -D warnings/test`: clean, 69 lcms-core tests (the two adjusted
  and two new builder tests included). No CLI change needed (`..Default::default()`).
- J2 (done, 507acc7): fixtures/demo/wasm rebuilt. Stored numbers changed:
  s13 nativeSize 5,803,993 → 5,589,417; s8 "datasetA, 5 roots" → 7 roots;
  format.test.ts tiny fixture: roots 1 → 8, tiles 1 → 8, tile-0 scan blocks
  (379/380/373, off 7303) → (49/50/44, off 912), bbox mzMax 300 → 125,
  nPoints(0) 7676 → 956 (first-20 dump values unchanged); s12 800x500 viewport
  pin removed (grid 12 → 20, levels 4 → 9 at the default window; at the old pin
  the balanced tree refines nothing at detail 5, which made the assertion
  unsatisfiable in spirit). vitest 90, e2e:fast 39/39.
  (This commit also swept in mid-stage supervisor edits to PLAN_SERVER.md — K2b.)
- J3 (done, 936aa90): all four real files rebuilt and `lcms verify --source`
  bit-exact (test 358 tiles; datasetA 5,177; datasetB_centroid 6,796; datasetB_noncent
  98,662 tiles / 8 roots / levels 0..19 — L0 8, L1 16, L2 26, L3 48; 2,828 MB,
  unchanged size). selstats: every line `ok`. cellstats: matches the plan's
  table to the last digit; worst cell 3.0 px ≤ 3.1 px; distance 3 draws 8 < 20.
- J4 (done): f12 timing allowance (delayMs 400 → 2000, only failing full-run
  item, root-caused with a probe); full e2e 50 passed + 1 pre-existing f9 skip;
  standing checks green; AGENTS.md updated.
- Not run / skipped: f9 wireframe image acceptance (skipped since F9, pre-existing;
  not re-enabled here). All "(Windows browser)" items of earlier plans remain
  supervisor checks. No BLOCKED stages.
- Notes for the user / next stages: `viewer/scripts/cellstats.ts` installed
  (bundled with rolldown to run on Node 20); `viewer/src/wasm-pkg` is build
  output — always `npm run wasm` after Rust changes (f12 byte-compare catches it).
  The known limits in PLAN_FIX5 Part 3 are unchanged (8-slice compromise,
  ~25 MB slice grids for datasetB, no cross-fade).

# PLAN_ANNOTATIONS (M0-M5) — started 2026-11-17

