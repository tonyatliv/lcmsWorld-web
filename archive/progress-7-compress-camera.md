## P0 - Clean start and baseline - DONE 2026-11-19

`git status`: no tracked modifications (PLAN_COMPRESS.md + AGENTS.md were
already committed at `406be4d`); untracked `test-results/` and
`viewer/public/fixtures/small_dda.mzML` left alone, not committed.

New helper kept in `scripts/stored-by-kind.py` (directory + TIDX + M2BK walk;
cross-checked: its section+tile sums equal `lcms info`'s stored total).

Baseline with today's release CLI (minor 2, encoding 1 everywhere), outputs
in `testdata/out/` (gitignored), default `--ms2 top`:

| file | build s (RSS MB) | size MB | grid B (tiles) | exact B (tiles) | MS2 B (blocks) | sections B |
|---|---|---|---|---|---|---|
| datasetB centroid mzML | 44.4 (136) | 461.2 | 88.75 M (3394) | 261.43 M (3402) | 107.44 M (39) | 3.56 M |
| datasetA mzML | 10.6 (210) | 165.6 | 18.71 M (2585) | 145.51 M (2592) | 1.12 M (2) | 0.27 M |
| PXD000001 raw (raw2scans -) | 12.3 (344) | 241.7 | 32.99 M (2155) | 195.43 M (2163) | 12.96 M (3) | 0.35 M |
| DIA1 raw (raw2scans -) | 78.9 (4458) | 916.3 | 65.55 M (4340) | 461.18 M (4347) | 387.53 M (43) | 2.02 M |

Notes: datasetB build keeps 78,836 MS2 (461 MB now vs the older c4 build's 570 MB,
which predated the default peak filter). The DIA `.raw` pipeline (raw2scans +
build) stores all 75,896 MS2 spectra. P6 compares default and `--lossless`
builds against the per-kind bytes above.

## P1 - Column codecs (crates/lcms-core/src/pack.rs) - DONE 2026-11-19

Implemented PLAN_COMPRESS 1.3 verbatim (m/z f32/f64 delta+byte-planes;
intensity lossless planes or log16 with f64 `L0`/`step` + u16 code planes;
fallback rules; empty column kind 0). `libm` added to lcms-core deps
(DECISIONS.md 2026-11-19). 7 new unit tests: round trips (kinds auto-chosen,
n = 0/1/2/100 000), f32-exact rule incl. NaN/inf forcing f64 kind, 100 000
log-uniform [1e-3,1e12] + zeros within `0.001 + 2^-24` with exact zeros,
code monotonicity, each fallback rule, determinism (same input -> same
bytes), length/kind decode errors.

Done when: all P1 test bullets present and green | pass: 7 pack tests + full
`cargo test --workspace` 137+9 pass; `cargo fmt --check` and
`cargo clippy --workspace --all-targets -- -D warnings` clean.

## P2 - Format: encoding 2 (Rust) - DONE 2026-11-19

`ENCODING_PACK = 2`, `PACK_VERSION = 1`, `FORMAT_MINOR` -> 3 (readers still
accept any minor of major 1). Packed exact/grid/MS2 payload codecs in
format.rs per 1.4 (no padding; inflated length must equal the implied size
exactly; `NewerPacking` for `pack_version != 1`). META gains the optional
`storage` object (1.6; the builder fills it in P3). `LcmsFile::read_tile`
and `read_ms2_block` dispatch on encoding 1/2; `tile_payload` inflates any
non-raw payload. Old behaviour unchanged (the builder still writes encoding
1 until P3).

Done when:
| decode(encode(x)) each payload x each column kind | pass: packed_exact/grid/ms2 round-trip tests (f32/f64 m/z, log16, lossless, ghosts, fallbacks) |
| old fixtures minor 0,1,2 still read | pass: `old_minor_versions_still_open_and_read` (all tiles read at minors 0-3); full existing suite green |
| hand-made tile with pack_version 2 -> per-tile error | pass: `newer_packing_tile_is_a_per_tile_error` (other tiles still read) |
| wrong lengths error clearly | pass: `packed_payload_errors_are_clear` (PackedLengthMismatch, peak_count mismatch) |
| standing checks | pass: fmt, clippy -D warnings, cargo test --workspace 144+9 |

## P3 - Builder and CLI - DONE 2026-11-19

Builder writes encoding 2 by default (DECISIONS.md 2026-11-19 P3):
`BuilderOptions.intensity` (`Log { SCHEME1_REL_ERROR }` default, `Lossless`
with `--lossless`), `encode/decode` helpers `payload_encoding`/`grid_payload`/
`exact_payload` (grid always log16, 1.3), MS2 blocks packed, META `storage`
line filled, build summary + `info` print the storage line and per-kind bytes,
`verify` gains the tolerance path (`verify_fidelity_tol`: m/z bit-identical,
intensities within `rel_error + 1e-7`, zeros exact, refuses `--min-intensity`
sources), grid-cell-max check tolerant for packed tiles, `ScanReindex` decodes
packed tiles, WASM gains `lossless`.

Real-data smoke (P5 does the full table): datasetB centroid default build
221.22 MB vs P0 baseline 461.21 MB (grid 40.20 / exact 130.66 / ms2 46.81 /
tail 3.56 MB); `verify` OK. Build took 248 s vs 44.4 s baseline - packing is
scalar log/exp over 37.6 M points; optimisation belongs to a later stage,
must not become a fallback.

Done when:
| synth --lossless build bit-identical to an encoding-1 build | pass: packing.rs `lossless_build_is_bit_identical_to_encoding_1` (test-only `encoding_override: Some(1)`) |
| default build: m/z bit-identical, intensities within bound, TIDX equal except offset/length/raw_length/encoding | pass: `default_log_build_matches_the_exact_build_within_the_bound` |
| K3 thread byte-identity | pass: cli `thread_count_does_not_change_the_bytes` |
| native vs WASM byte-identity | pass: `viewer/e2e/p3.spec.ts` @slow (byte-identity only; viewer decode is P4) |
| `lcms verify` passes on both synth builds | pass: `verify_passes_on_both_builds` (also passed on the real datasetB file) |
| standing checks | pass: fmt, clippy -D warnings, `cargo test --workspace` (144 lib + 4 packing + 10 cli), viewer `npm test` 198 |

## P4 - Viewer decoders - DONE 2026-11-19

Added decode-only `viewer/src/format/pack.ts` and encoding-2 dispatch in
`payloads.ts`, `ms2.ts`, `open.ts`, `tidx.ts` and `tileWorker.ts`. The tile and
MS2 paths inflate any non-raw payload, then decode encoding-2 layouts. Added a
hidden CLI helper `lcms values <file>` that emits every decoded tile and MS2
block as JSON for cross-language fixtures (`NaN` values become `null`).

Cross-language fixture:
```
cargo run -q -p lcms-cli -- build testdata/synth/tiny.mzML -o testdata/synth/tiny_pack.lcms --source-name tiny.mzML
cp testdata/synth/tiny_pack.lcms viewer/tests/fixtures/tiny_pack.lcms
cargo run -q -p lcms-cli -- values viewer/tests/fixtures/tiny_pack.lcms > viewer/tests/fixtures/tiny_pack_decoded.json
```
Generated `viewer/tests/fixtures/tiny_pack.lcms.base64.ts` and
`tiny_pack_decoded.ts`. `viewer/tests/pack.test.ts` checks every m/z bit-exact
and every intensity equal or within one f32 ulp.

Regenerated default encoding-2 fixtures:
- `viewer/tests/fixtures/tiny.lcms`, `viewer/public/fixtures/tiny.lcms`
- `viewer/public/fixtures/small.lcms`, `viewer/public/demo/small.lcms`
- `viewer/public/fixtures/small_ms2.lcms` from
  `gen-mzml --preset small-dda --scans 120` and `--source-name small_dda.mzML`
  to preserve the existing small-MS2 e2e geometry
- preserved the pre-regeneration minor-2 MS2 fixture as
  `viewer/public/fixtures/small_ms2_v2.lcms` and added `viewer/e2e/p4.spec.ts`
  to open it

Done when:
| Item | Result |
|---|---|
| pack.ts and encoding-2 paths in payloads/ms2/open/tidx/tileWorker | pass |
| tiny_pack cross-language fixture + JSON decoded values | pass: `viewer/tests/pack.test.ts`; m/z exact, intensities within one f32 ulp |
| existing older-format fixtures/tests still open | pass: tiny_v1, old `tiny_ms2`, Rust old-minor test, new e2e opens `small_ms2_v2.lcms` |
| regenerate tiny, small, small_ms2, demo | pass; `tiny` unit test updated for minor 3/packed payload and one-ulp log16 intensities |
| keep minor-2 `small_ms2_v2.lcms` with a test that it opens | pass: `viewer/e2e/p4.spec.ts` |
| targeted viewer checks | pass: `npm run typecheck`, `npm run lint`, `npm test` 202, `npm run build`; `p4.spec.ts`, `v3.spec.ts`, `p3.spec.ts`, `s13.spec.ts:10`, `h4.spec.ts:70` |
| Rust standing checks | pass: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace` (144 lib + 4 packing + 10 cli) |

Note: a full `npm run e2e:fast` run was started during this stage and the first
56 tests passed/continued after fixing the regenerated-fixture assertions, but
the command exceeded the 20-minute shell timeout before the remaining slow suite
finished. `m3` had failed under suite load and passed alone; the full fast suite
will be re-run at P7.

## P5 - Viewer and server UI - DONE 2026-11-19

Viewer storage labels:
- `viewer/src/format/meta.ts` decodes the optional `storage` key and exports
  `intensityStorageText()` and `storageLine()`.
- The File block in the information panel now shows
  `intensity  ±0.1 % (scheme1)` for the default scheme-1 fixtures, or `exact`
  for lossless files and old files without the storage key.
- File > Properties prints the same storage line used by `lcms info`.
- `viewer/tests/format.test.ts` covers lossy, old/no-storage and lossless
  storage strings.

Build/convert paths:
- `viewer/src/workers/buildWorker.ts` accepts a top-level `lossless` option and
  merges it into the WASM build options. The existing `window.lcmsBuildOptions`
  debug hook can also pass `{ lossless: true }` and is used by `viewer/e2e/p5.spec.ts`.
- `server/convert.html` has a "Lossless intensities" checkbox;
  `server/convert.js` sends `action=convert&name=...&lossless=1`.
- `server/api.php` appends `--lossless` to both mzML and raw conversion
  commands when the parameter is set.
- `server/tests/api_test.sh` converts `tiny-lossless.mzML` with
  `&lossless=1` and checks `lcms info` reports
  `intensities exact (none)`.

Fixed while making P5 green:
- `main.ts` fly-to now sets `distanceTarget` directly to `min(current, 0.15)`
  instead of multiplying the existing target, so the zoom target does not drift
  when the existing target and current distance differ slightly.
- `m3.spec.ts` now captures the annotation label count before "Show only these"
  (the count that "Show all" must restore) and uses longer zoom-convergence
  timeouts on this VM.
- `api.php` treats a briefly empty `.exit` file as "running" instead of failing
  the job. `echo $? > ...` creates the file before writing it.

Done when:
| Item | Result |
|---|---|
| Info panel and Properties storage line (1.6) | pass: `small_ms2.lcms` panel and unit test show `±0.1 % (scheme1)`; lossless shows `exact`; old files say `exact` / pre-v0.3 line |
| convert page checkbox and API parameter | pass: checkbox sends `lossless=1`; API appends `--lossless`; `server/tests/api_test.sh` all checks passed |
| build worker option | pass: `buildWorker.ts` `lossless` option; `viewer/e2e/p5.spec.ts` builds a browser file with `{ lossless: true }` and sees `exact` |
| rebuild musl CLI and server bundle as K7 did | pass: `cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl`; `bash scripts/make-server-bundle.sh` rebuilt `server-bundle/` |
| existing e2e suite passes with regenerated fixtures (`npm run e2e:fast`) | pass in chunks because the shell timeout prevents one long run: 21 f/g/h tests, 15 k6/m3/merge/n6/p4/p5 tests, and 25 s/v tests all passed after the m3 fix; m3:103 also passed alone after the chunk run |
| new e2e: `small_ms2.lcms` shows `±0.1 %` | pass: `viewer/e2e/p5.spec.ts` |
| new e2e: `--lossless` build shows `exact` | pass: same spec uses the build worker with `lossless: true` |
| Rust/viewer checks | pass: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`; `npm run typecheck`, `npm run lint`, `npm test` (203), `npm run build` |

## P5 follow-up - mzML URLs and non-blocking notices - DONE 2026-11-19

User-reported problem: opening an mzML URL hit the `.lcms` parser and produced
overlay notices that needed dismissing.

| Item | Result |
|---|---|
| `?url=...mzML` should not be parsed as `.lcms` | pass: it now fetches the mzML, creates a `File`, and starts the build worker |
| large mzML URLs | pass: URLs over 256 MB are reported in the menu-bar status notice instead of trying to fetch them into memory |
| no data-screen covering dialogs | pass: `#banner` is moved into the menu bar, styled as an inline status notice, has no Dismiss button, and is not absolutely positioned |
| e2e coverage | pass: added `p5.spec.ts` "opening an mzML URL starts the in-browser build"; targeted banner tests (`s13`, `s14`, `n6`, `v6`) still pass |
| checks | pass: viewer typecheck/lint/vitest/build, `p5.spec.ts`, targeted banner e2e, `server/tests/api_test.sh`, `bash scripts/make-server-bundle.sh` |

## P6 - Real data - DONE 2026-11-19

New CLI release (encoding 2) rebuilt the four P0 baseline files with the
default scheme-1 packing and with `--lossless`. Outputs are in
`testdata/out/` (gitignored). Build times are GNU `time` wall seconds, including
`raw2scans` for the raw pipelines. Per-kind MB from the CLI summary; the target
ratios are vs the P0 encoding-1 baseline in the P0 table.

| file | mode | build s | total MB | grid MB | exact MB | MS2 MB | exact ratio | grid ratio | MS2 ratio | time ratio |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| datasetB centroid mzML | default | 43.29 | 221.22 | 40.20 | 130.66 | 46.81 | 50.0 % | 45.3 % | 43.6 % | 97.5 % |
| datasetB centroid mzML | lossless | 31.36 | 321.12 | 40.20 | 200.16 | 77.20 | 76.6 % | 45.3 % | 71.9 % | 70.6 % |
| datasetA mzML | default | 11.98 | 74.73 | 10.59 | 63.26 | 0.61 | 43.5 % | 56.6 % | 54.6 % | 113.0 % |
| datasetA mzML | lossless | 7.91 | 108.29 | 10.59 | 96.52 | 0.91 | 66.3 % | 56.6 % | 81.2 % | 74.6 % |
| PXD000001 raw | default | 6.50 | 127.08 | 17.64 | 101.07 | 8.02 | 51.7 % | 53.5 % | 61.9 % | 52.8 % |
| PXD000001 raw | lossless | 6.79 | 169.94 | 17.64 | 141.41 | 10.54 | 72.3 % | 53.5 % | 81.3 % | 55.2 % |
| DIA1 raw | default | 75.32 | 501.78 | 36.61 | 230.97 | 232.18 | 50.1 % | 55.8 % | 59.9 % | 95.5 % |
| DIA1 raw | lossless | 69.49 | 658.09 | 36.61 | 315.79 | 303.67 | 68.5 % | 55.8 % | 78.4 % | 88.1 % |

Targets:
- exact tiles ≤ 60 % default: pass (43.5–51.7 %).
- exact tiles ≤ 85 % lossless: pass (66.3–76.6 %).
- grids ≤ 60 %: pass (45.3–56.6 %).
- MS2 ≤ 75 % default: pass (43.6–61.9 %).
- build time no more than +25 %: pass (all default/lossless ratios ≤ 113 %).

Viewer tile decode diagnostics:
- `tileWorker.ts` returns `decodeMs` for grid/exact worker decode operations.
- `Loader.ts` keeps a 200-sample rolling median and exposes
  `medianDecodeMs` / `decodeSampleCount`.
- The Diagnostics block and `window.lcmsStats()` show
  `tile decode median N ms (samples)`.
- `v5.spec.ts` logs the datasetB value.

Measured on `datasetB_centroid.lcms` with `v5.spec.ts` on this VM:
- old P0 build (encoding 1): median `0.7 ms`, 142 samples.
- new default build (encoding 2): median `0.7 ms`, 142 samples.
- ratio ≈ 1.0, target ≤ 2×: pass.

Real-file checks after replacing the gitignored `viewer/public/local/` copies:
- `v5.spec.ts` datasetB @slow: pass, thinning and decode median logged.
- `v8.spec.ts` @slow: pass (PXD mzid placement, datasetB MS2 click, DIA window
  operations).

`lcms verify` passed on all eight new `testdata/out/p5_*.lcms` files.

## P7 - Full check and summary - DONE 2026-11-19

Final checks:
- `cargo fmt --check`: pass
- `cargo clippy --workspace --all-targets -- -D warnings`: pass
- `cargo test --workspace`: pass (144 core lib + 4 packing + 10 CLI)
- viewer `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`: pass
  (203 Vitest tests)
- `npm run e2e:fast`: pass in three chunks because one Playwright process exceeds
  the shell tool timeout: 21 + 16 + 25 tests passed, 62 total
- `bash server/tests/api_test.sh`: pass, including the new `--lossless` API check
- `bash scripts/make-server-bundle.sh`: rebuilt `server-bundle/` after the final
  viewer changes

### PLAN_COMPRESS summary

Packed columns are now the default in encoding 2 / format minor 3:
m/z remains lossless, intensities are log-scaled at 0.1 % by default, grids are
log16. `--lossless` keeps f32 intensities exact. Viewers open old files; CLI
`info`/build summary and the viewer info panel/Properties show the storage mode.
Server convert and the browser build worker accept a lossless option.

The real-data table is in the P6 section. All file-size and time targets passed:
default exact tiles are 43.5–51.7 % of baseline, lossless exact tiles 66.3–76.6 %,
grids 45.3–56.6 %, default MS2 43.6–61.9 %, and build times were within 113 % of
baseline. datasetB worker tile-decode median stayed 0.7 ms for old and new builds
(≤ 2× target).

### What to look at

1. Open `http://localhost:5173/?url=/local/datasetB_centroid.lcms`: the surface, peak
   heights and hover read-out should look the same as the old build; the File
   block and File ▸ Properties show `±0.1 % (scheme1)`.
2. Compare it with the lossless `testdata/out/p5_datasetB_centroid_lossless.lcms`
   (copy it to `viewer/public/local/` and open it): no visible difference should
   be apparent; its info panel shows `exact`.
3. Zoom out to the grid/root level and look for colour-ramp banding. The grid
   tiles are log16, so smooth ramps and dark corners are expected to stay clean.
4. Open an MS2 spectrum and a merged DIA spectrum:
   - datasetB MS2 click via the MS2 pane,
   - `?url=/local/dia_c5_top.lcms`, select several adjacent cycles and merge.
5. Compare the file sizes and ratios in the P6 table; the default build sizes are
   roughly 46–73 % of the encoding-1 baseline total sizes.

## Extra fix after PLAN_COMPRESS: MS-Numpress mzML loader support

- `MzmlReader` now decodes MS-Numpress binary arrays instead of refusing
  them: Linear / Pic / Slof (`MS:1002312/3/4`) and the same followed by zlib
  (`MS:1002746/7/8`, inflated first; also when `MS:1000574` is present).
  Fixed points are read big-endian, as the reference writes them on x86.
- Unknown Numpress variants remain explicit errors, not silent guesses.
- Tests in `crates/lcms-core/src/mzml.rs`: decoders and the test encoders
  checked byte-for-byte against vectors from the compiled reference
  (`lcmsWorld/src/mzParser/MSNumpress.cpp`); `MS:1002746/8` combined terms
  through the reader; name fallback with zlib; linear+zlib, Pic and Slof
  round trips; unsupported variant error.
- Review fix (2026-11-19): fixed-point endianness, combined zlib terms, a
  guessed name rule and an unverified `MS:1002315` removed; the test encoder's
  negative-number branch now matches the reference.
- Checks run: `cargo fmt --check`, `cargo clippy --workspace --all-targets --
  -D warnings`, `cargo test --workspace`, `cd viewer && npm run wasm`, `npm run build`.

## L0 — Clean start, commit the plan (PLAN_CAMERA)

| Done when | Result |
|---|---|
| `git status`: no modified tracked files besides PLAN_CAMERA.md/AGENTS.md | pass (only untracked leftovers: test-results/, viewer/public/fixtures/small_dda.mzML) |
| AGENTS.md "Current work" updated | pass |
| PLAN_CAMERA.md + AGENTS.md committed | pass (502bec7) |

## L1 — Shift+drag box select fix (1.6)

- `wantsPointerLock(button, shiftKey, hasBoxSelect, webdriver)` exported from
  `viewer/src/camera/input.ts`; `pointerdown` requests pointer lock only on the
  rotate/pan path (after the Shift+drag box branch). Decisions in DECISIONS.md.
- Help ▸ Controls gains "Shift+drag: select MS2 spectra in a box  Shift+click:
  add/remove one".

| Done when | Result |
|---|---|
| Vitest: Shift+left with box select → false; plain left/right → true unless webdriver | pass (5 new tests in camera.test.ts; 208 total) |
| Existing v4 box-select e2e still passes | pass (`npx playwright test e2e/v4.spec.ts`) |
| Help text | pass |
| typecheck / lint / vitest / build | pass |

Commit 872143f.

## L2 — Link logic (pure, viewer/src/camera/link.ts)

- `viewer/src/camera/link.ts`: `Pose`/`Offset` types, pure `toShared`/
  `fromShared`/`poseDelta`/`addOffsets`/`samePose`/wrap helpers, `CameraLink`
  (channel-like `LinkChannel` + `LinkAccessors`, no DOM), the 1.5 message table
  with `v: 1` + finite-pose validation, frame-by-frame change detection (1.3),
  Alt `localOnly` settle rule (1.4), file-open rule (1.5), `resetOffset` (1.1),
  and `wireCameraLinkInput` (passive canvas listeners + Alt keyup
  preventDefault). Decisions in DECISIONS.md.
- `viewer/tests/camlink.test.ts` (13 tests) over a fake in-memory bus.

| Done when | Result |
|---|---|
| round trip (az wrap, logD), clamping cases | pass |
| lock in A → B and C locked, zero offsets, A's pose | pass |
| move A → B, C apply; B's next frame posts nothing (clamping + dMz rounding) | pass |
| Alt move in B → offset changes, nothing posted; A move → B = A + offset | pass |
| hello from D while A, B locked → D joins; A/B offsets untouched | pass |
| unlock from C → all unlocked, offsets zero; later moves post nothing | pass |
| pose with no file open → applied on open; invalid messages ignored | pass |
| typecheck / lint / vitest (221 tests) | pass |

## L3 — Wiring and UI

- `main.ts`: `initCamLink()` at boot (BroadcastChannel + `hello`; menu item
  disabled when unsupported), `camLink?.frame()` in `render()` after
  `stepZoom`/`cameraStep`, `camLink?.fileOpened()` at the end of `installFile`
  (where the saved view is restored), View menu items (check + Reset camera
  offset), `#cam-link` label (moved into the menu bar like `#banner`), Alt
  keyup via `wireCameraLinkInput`, Help dialog lines (link + limits),
  `window.lcmsCamLink` / `window.lcmsCamPose` hooks (1.7). `menu.ts`: optional
  `title` on action/check items. Decisions in DECISIONS.md.

| Done when | Result |
|---|---|
| typecheck / lint / vitest / build | pass (221 tests) |

Verified end-to-end in the L4 spec (next stage).

## L4 — e2e (viewer/e2e/l4.spec.ts, fast)

Two pages in one context (`browser.newContext`, 640x480 viewport), small.lcms
in A, small_ms2.lcms in B, then a third page C:
1. tick in A → B's menu ticked, `#cam-link` "linked" in both, B's pose == A's
   (1e-9 relative); 2. right-drag pan + left-drag rotate + wheel in A → B
   follows (expect.poll); 3. Alt+right-drag in B → A unchanged, B offset
   non-zero, label `linked (offset)`, B posts nothing; a further A pan → B =
   A + offset; 4. page C opened later joins with the shared pose; 5. untick in
   B → all unlinked, offsets zero, labels hidden; A pan leaves B unchanged;
6. re-link, ten idle seconds: `pose` message counts unchanged on all three
   pages (BroadcastChannel.prototype.postMessage wrapped in an init script).

Two environment findings (see DECISIONS.md): background-tab throttling flags
added to playwright.config.ts; 640x480 viewport for two WebGL pages.

| Done when | Result |
|---|---|
| l4.spec steps 1–6 | pass (38 s) |
| npm run e2e:fast stays green | pass: 18+18+12+15 = 63 tests, 4 shards |

## L5 — Full check and summary (PLAN_CAMERA)

Checks run on the final tree (working tree identical to the L4 commit):

| Check | Result |
|---|---|
| cargo fmt --check | pass |
| cargo clippy --workspace -- -D warnings | pass |
| cargo test --workspace | pass (151 core + 4 packing) |
| viewer npm run typecheck | pass (e2e dir is outside tsconfig include, as before) |
| viewer npm run lint | pass |
| viewer npm test | pass (221 Vitest, incl. 13 camlink + 5 wantsPointerLock) |
| viewer npm run build | pass |
| npm run e2e:fast | pass: 4 shards, 18+18+12+15 = 63 tests (incl. l4.spec) |
| "On Windows: releasing Alt after an Alt+drag..." (L5 item 3) | **not run** — real Windows browser needed |

### PLAN_CAMERA summary (L0–L5)

- Linked cameras across viewer windows: View ▸ Link cameras across windows /
  View ▸ Reset camera offset, `#cam-link` label ("linked" / "linked (offset)"),
  poses and per-window offsets in data units over `BroadcastChannel
  "lcmsworld-camera-v1"`, Alt+drag / Alt+wheel move one window only, new
  windows join via hello/state, file-open adopts the shared view. Logic is the
  pure DOM-free `viewer/src/camera/link.ts` driven once per frame by pose
  comparison (no echo, one message per frame per moving window, nothing while
  idle). Display settings are never shared; the link is not remembered across
  reloads.
- Shift+drag MS2 box-select pointer-lock fix (`wantsPointerLock`) + Help line.
- Test hooks: `window.lcmsCamLink()` / `window.lcmsCamPose()`.
- e2e: l4.spec (6 steps) + playwright launch flags for two live WebGL pages.
- Cost when unlinked: one boolean check per frame; the BroadcastChannel is
  opened at boot.

### What to look at

1. Two windows side by side (two replicates, e.g. the datasetB centroid file and
   its profile file, or any two files): View ▸ Link cameras across windows in
   one → both tick; drag, wheel, arrow keys and double-click in either move
   both; Reset view in one resets both.
2. Alt+drag in one: only that window moves, the label reads `linked (offset)`;
   later normal moves keep the offset (typical use: shift one run in RT to line
   up chromatography); View ▸ Reset camera offset removes it.
3. **On Windows**: after an Alt+drag, releasing Alt must not move focus into
   the browser menu (Chrome and Firefox), and Alt+wheel must not step browser
   history. Report any problem — the fallback is a held key instead of Alt,
   but only if asked.
4. Shift+drag draws the MS2 selection box again (cursor visible); Shift+click
   still adds/removes one spectrum.

