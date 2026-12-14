# PLAN_MOBILITY — progress archive (I0–I7)

Plan: [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md) (branch `mobility`, 2026-12-11 to 2026-12-12).

## 2026-12-11 — PLAN_MOBILITY I0: preconditions and bookkeeping

- Preconditions verified:
  - `git branch --show-current` → `mobility`
  - `git status --short` → only `AGENTS.md`, `PLAN.md`, `PROGRESS.md`, `PLAN_MOBILITY.md`, `plans/mobility-supplied/`, and untracked `.claude/`
  - `$LCMS_TIMSTOF` (`/mnt/d/timstof`) contains `PXD029836/20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d/analysis.tdf` (208,728,064 B).
- Done when:
  - `cargo test --workspace 2>&1 | grep "test result"` — **pass** (166 passed, 0 failed):
    ```
    test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
    test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 23.37s
    test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 1.13s
    test result: ok. 151 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 197.44s
    test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 25.38s
    test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
    test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
    test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
    ```
  - `cargo clippy --workspace --all-targets -- -D warnings` — **pass** (exit 0):
    ```
    Checking lcms-core v0.1.0 (~/dev/lcmsworld-web/crates/lcms-core)
    Checking lcms-cli v0.1.0 (~/dev/lcmsworld-web/crates/lcms-cli)
    Checking lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 3.19s
    ```
  - `cd viewer && npm test` — **pass** (584 passed across 44 files):
    ```
    Test Files  44 passed (44)
         Tests  584 passed (584)
    ```
- Next: I1 (`lcms-core` mobility format sections `MOBX`, `MOIM`, `META.mobility`, `FORMAT_MINOR = 4`).

## 2026-12-11 — PLAN_MOBILITY I1: format: mobility sections MOBX, MOIM, META.mobility

- Added `crates/lcms-core/src/format/mobility.rs` (copied `MobilityFrame`, `encode_frame`,
  `decode_frame` and LEB128 helpers from `plans/mobility-supplied/block.rs` with typed
  `FormatError` variants keeping the exact messages; added `MobilityRecord`, `encode_mobx` /
  `decode_mobx`, `encode_moim` / `decode_moim`, `frame_summary`, `MobilityInfo`,
  `MetaMobility` and `MzModel`), exported `TAG_MOBX` and `TAG_MOIM` from `format/mod.rs`,
  added `Meta.mobility: Option<MetaMobility>` in `format/meta.rs`, bumped `FORMAT_MINOR = 4`
  in `consts.rs`, and added four unit tests in `format/tests.rs`.
- New tests in `crates/lcms-core/src/format/tests.rs`:
  - `format::tests::mobility_frame_golden_bytes_and_summary`
  - `format::tests::mobility_frame_error_cases`
  - `format::tests::mobx_round_trip_and_record_size_tolerance`
  - `format::tests::moim_and_meta_mobility_round_trip`
- Done when:
  - `cargo test -p lcms-core format::` — **pass** (45 passed, 0 failed):
    ```
    running 45 tests
    ...
    test format::tests::mobility_frame_golden_bytes_and_summary ... ok
    test format::tests::mobility_frame_error_cases ... ok
    test format::tests::moim_and_meta_mobility_round_trip ... ok
    test format::tests::mobx_round_trip_and_record_size_tolerance ... ok
    ...
    test result: ok. 45 passed; 0 failed; 0 ignored; 0 measured; 110 filtered out; finished in 0.05s
    ```
  - `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --check` — **pass** (exit 0):
    ```
    Checking lcms-core v0.1.0 (~/dev/lcmsworld-web/crates/lcms-core)
    Checking lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Checking lcms-cli v0.1.0 (~/dev/lcmsworld-web/crates/lcms-cli)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.74s
    ```
  - `cargo build -p lcms-wasm --target wasm32-unknown-unknown` — **pass** (exit 0):
    ```
    Compiling lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 16.41s
    ```
- Next: I2 (builder mobility blocks, `SynthMobilitySource`, reader, `verify`, `info`, `small_mobility.lcms`).

## 2026-12-11 — PLAN_MOBILITY I2: builder writes mobility blocks; synthetic mobility source; verify/info

- Added `Scan.mobility: Option<Vec<u8>>` (`mzml/mod.rs`), `ScanSource::mobility_info` (+ Box
  and `ThreadedSource` forwarding), `BuilderOptions.mobility` (default `true`), builder block
  writing in `process_ms1` + `debug_assert_eq!` in `build_strip` + `META.mobility`/`MOIM`/`MOBX`
  in `write_tail` (slicing provisional checkpoint tails to already-indexed `SCAN` rows),
  `SynthMobilitySource` (`synth_mobility.rs`), `LcmsFile::mobility` and
  `LcmsFile::read_mobility_frame` (`reader.rs`), the 1.5 consistency checks in `verify.rs`,
  `--mobility on|off`, `lcms info` mobility summary line, `lcms synth-mobility` (`lcms-cli`),
  and generated `viewer/public/fixtures/small_mobility.lcms`.
- New tests in `crates/lcms-core/src/builder/tests.rs`:
  - `builder::tests::mobility_synthetic_build_and_verify`
  - `builder::tests::mobility_off_omits_sections_and_keeps_tiles_and_scan_identical`
  - `builder::tests::mzml_small_preset_has_no_mobility_sections`
  - `builder::tests::mobility_checkpoint_provisional_tail_lists_only_written_strip_blocks`
  - `builder::tests::mobility_blocks_without_mobility_info_fail_cleanly`
- Done when:
  - `cargo test --workspace` — **pass** (175 passed, 0 failed):
    ```
    Running tests/cli.rs: test result: ok. 10 passed; 0 failed; 0 ignored
    Running tests/scanstream_input.rs: test result: ok. 1 passed; 0 failed; 0 ignored
    Running unittests src/lib.rs (lcms_core): test result: ok. 160 passed; 0 failed; 0 ignored
    Running tests/packing.rs: test result: ok. 4 passed; 0 failed; 0 ignored
    ```
  - `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --check` — **pass** (exit 0):
    ```
    Checking lcms-core v0.1.0 (~/dev/lcmsworld-web/crates/lcms-core)
    Checking lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Checking lcms-cli v0.1.0 (~/dev/lcmsworld-web/crates/lcms-cli)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.68s
    ```
  - `cargo build -p lcms-wasm --target wasm32-unknown-unknown` — **pass** (exit 0):
    ```
    Compiling lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 2.55s
    ```
  - `lcms verify` and `lcms info` on `viewer/public/fixtures/small_mobility.lcms` — **pass**:
    ```
    structure: OK (8 tiles, 60 scans)
    fidelity: not checked (no --source given)
    ...
    mobility: 60 frames × 100 scans, 1/K0 0.6000–1.6000, 57655 points, 103104 bytes in blocks
    ```
  - `ls -l viewer/public/fixtures/small_mobility.lcms` — **pass** (213,974 B, < 2 MB):
    ```
    -rw-r--r-- 1 tony tony 213974 Dec 11 23:50 viewer/public/fixtures/small_mobility.lcms
    ```
- Next: I3 (`crates/lcms-tims`, `lcms build <.d>`, real-data build and verification).

## 2026-12-12 — PLAN_MOBILITY I3: `lcms-tims` crate and building from `.d`

- Added native-only crate `crates/lcms-tims` (`Cargo.toml`, `src/lib.rs`, `src/read.rs` copied
  from `plans/mobility-supplied/tims_read.rs` with typed `TimsError`, `src/source.rs`
  `TimsSource`, `src/tests.rs`) and wired `.d` folder detection into `lcms build`
  (`crates/lcms-cli/src/main.rs`, wrapped in `ThreadedSource::spawn` since `TimsSource` is
  `Send`).
- Resolved Cargo workspace feature unification (`timsrust = "=0.6.8"` → `filemanager` →
  `parquet 57` → `flate2/zlib-rs`) per user decision by pinning `format::compress` directly to
  `miniz_oxide` (`PLAN.md` Part B2, `DECISIONS.md`), keeping native CLI and WASM builds
  byte-identical.
- Recorded the 0.2 planner choices in `DECISIONS.md` (native-only `lcms-tims`, `Profile` mode
  for summed MS1 spectra, `timsrust` default m/z and 1/K0 conversions, and `miniz_oxide`
  pinning).
- Done when:
  - `cargo test --workspace` — **pass** (176 passed, 0 failed; `lcms-tims` test ran with real data):
    ```
    Running unittests src/lib.rs (lcms_tims):
    lcms-tims check ok: 3993 MS1, 63882 MS2, 918 scans, intercept 10.000000000, slope 7.853767507e-5
    test tests::real_timstof_dia_run_metadata_and_frames ... ok
    test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 15.75s
    (workspace totals: 10 cli + 1 scanstream_input + 160 lcms_core + 4 packing + 1 lcms_tims = 176 ok)
    ```
  - `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --check` — **pass** (exit 0):
    ```
    Checking lcms-core v0.1.0 (~/dev/lcmsworld-web/crates/lcms-core)
    Checking lcms-tims v0.1.0 (~/dev/lcmsworld-web/crates/lcms-tims)
    Checking lcms-wasm v0.1.0 (~/dev/lcmsworld-web/crates/lcms-wasm)
    Checking lcms-cli v0.1.0 (~/dev/lcmsworld-web/crates/lcms-cli)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 2.14s
    ```
  - `cargo build -p lcms-wasm --target wasm32-unknown-unknown` and `cargo tree -p lcms-wasm | grep -c timsrust` — **pass** (exit 0, prints `0`).
  - DIA real-data build (`$LCMS_TIMSTOF/PXD029836/20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d` → `testdata/out/timstof_dia.lcms`) — **pass**:
    - Build log: `timsTOF: 3993 MS1 frames converted, 63882 MS2 frames skipped (not converted)`
    - Wall time (`/usr/bin/time -v`): **1:48.49** (`99.29 s` inside `cmd_build`, 67.0 MB/s)
    - Peak memory (`Maximum resident set size`): **2,454,204 kB** (2.45 GB)
    - `lcms verify testdata/out/timstof_dia.lcms`: `structure: OK (65618 tiles, 3993 scans)` — **pass**
    - `lcms info testdata/out/timstof_dia.lcms`:
      `mobility: 3993 frames × 918 scans, 1/K0 0.6000–1.6000, 819029489 points, 1892933003 bytes in blocks` (1.89 GB in blocks, within 1.6–2.2 GB)
    - Total file size: **3,982,381,361 B** (3.98 GB; grid 350.0 MB, exact 1,737.8 MB, mobility blocks 1,892.9 MB, tail 1.65 MB).
  - DDA real-data build (`$LCMS_TIMSTOF/PXD010012/20180819_TIMS2_12-2_AnBr_SA_200ng_HeLa_50cm_120min_100ms_11CT_1_A1_01_2767.d` → `testdata/out/timstof_dda.lcms`) — **pass**:
    - Build log: `timsTOF: 8163 MS1 frames converted, 57224 MS2 frames skipped (not converted)`
    - Wall time (`/usr/bin/time -v`): **5:21.81** (`296.92 s` inside `cmd_build`, 47.9 MB/s)
    - Peak memory (`Maximum resident set size`): **9,031,332 kB** (9.03 GB)
    - `lcms verify testdata/out/timstof_dda.lcms`: `structure: OK (146827 tiles, 8163 scans)` — **pass**
    - `lcms info testdata/out/timstof_dda.lcms`:
      `mobility: 8163 frames × 918 scans, 1/K0 0.6015–1.6114, 1704955789 points, 3780267904 bytes in blocks` (3.78 GB in blocks)
    - Total file size: **7,849,150,445 B** (7.85 GB; grid 589.7 MB, exact 3,475.8 MB, mobility blocks 3,780.3 MB, tail 3.44 MB).
- Next: I4 (viewer data layer: `MOBX`/`MOIM`/`META.mobility` readers, `readRange.ts`, `mobilityWorker.ts`, pure modules in `viewer/src/mobility/`, and Vitest suite).

## 2026-12-12 — PLAN_MOBILITY I4: viewer data layer

- Added `MetaMobility`/`MzModelMeta` validation to `viewer/src/format/meta.ts`, copied
  `plans/mobility-supplied/mobilityBlock.ts` unchanged to `viewer/src/format/mobilityBlock.ts`,
  added `decodeMobx`/`decodeMoim` in `viewer/src/format/mobility.ts`, added lazy
  `LcmsFile.mobility()` in `viewer/src/format/open.ts`, extracted `readRange` into
  `viewer/src/workers/readRange.ts` (imported back into `tileWorker.ts`), added
  `viewer/src/workers/mobilityWorker.ts` (with LRU frame cache, prefetching, and `{port}`
  refusal), and implemented the pure modules `viewer/src/mobility/{config,sum,instances,pick,follow}.ts`.
- New tests in `viewer/tests/mobility.test.ts` (7 tests):
  - `decodeMobilityFrame decodes the 33-byte golden block and rejects truncated or trailing bytes`
  - `sumSlabs sums equal TOFs across scans and frames and collapses when group > nScans`
  - `buildInstances writes end dummies, non-negative contiguous slab edges, and ascending m/z per slab`
  - `nearestPoint finds the closest point in the matching slab and returns null outside mzTol`
  - `framesFor selects n=1 and n=3 centred on targetRt and clips cleanly at both ends`
  - `decodeMobx tolerates wider record_size and refuses smaller; decodeMoim decodes f64 array`
  - `reads small_mobility.lcms from disk: 60 records, 100 1/K0 values, record 0 block matches SCAN row 0 tic`
- Done when:
  - `cd viewer && npm run build && npm test` — **pass** (`tsc --noEmit && vite build` exit 0; 591 passed across 45 test files):
    ```
    ✓ built in 1m 19s
    Test Files  45 passed (45)
         Tests  591 passed (591)
    ```
  - `npx eslint src tests` and `npm run lint` — **pass** (exit 0, 0 warnings/errors).
- Next: I5 (split layout in `index.html`, settings in `ui/settings.ts`, `Ion mobility` submenu in `app/menus.ts`, `app/mobility.ts` layout/divider/`i` shortcut, and layout e2e tests).

## 2026-12-12 — PLAN_MOBILITY I5: mobility split view layout, settings and menu

- Wrapped `#stage` in `#views` (`side-right` / `side-left` / `side-bottom` / `side-top`) and
  added `#mobdivider` and `#mobview` (`#mobgl`, `#mobtitle`, `#mobreadout`) in
  `viewer/index.html`.
- Added the 6 mobility settings (`mobilityView`, `mobilitySide`, `mobilityFrac`,
  `mobilityFrames`, `mobilityGroup`, `mobilityPrefetch`) with validation/clamping in
  `viewer/src/ui/settings.ts` and unit tests in `viewer/tests/settings.test.ts`.
- Extended `viewer/src/ui/menu.ts` with optional `shortcut` on `check` items and `enabled` on
  `radio` and `submenu` items; added `View ▸ Ion mobility` in `viewer/src/app/menus.ts` (and
  updated `viewer/e2e/fixtures/embed/standalone-menus.json`).
- Created `viewer/src/app/mobility.ts` (layout control, divider drag, file open/close wiring,
  `i` shortcut toggle, `#mobgl` background clear, and `window.lcmsMobility()` test hook), wired
  from `viewer/src/app/open.ts` and `viewer/src/main.ts`, and recorded the 0.2 defaults/shortcut
  decision in `DECISIONS.md`.
- Added layout e2e tests in `viewer/e2e/mobility-view.spec.ts`.
- Done when:
  - `cd viewer && npm run build && npm test` (plus `npm run lint`) — **pass** (592 passed across 45 test files, 0 lint errors):
    ```
    ✓ built in 28.78s
    Test Files  45 passed (45)
         Tests  592 passed (592)
    ```
  - `npx playwright test e2e/mobility-view.spec.ts` — **pass** (2 passed in 27.2s):
    ```
    Running 2 tests using 1 worker
      ✓  1 …split layout: default right 50 %, positions, divider drag persistence, i toggle, and main view probe (25.1s)
      ✓  2 …file without mobility data (small.lcms): view hidden and Ion mobility menu items disabled (814ms)
      2 passed (27.2s)
    ```
  - `npx playwright test e2e/ms2-pane.spec.ts e2e/menus.spec.ts e2e/controls.spec.ts` (plus `e2e/embed-standalone.spec.ts`) — **pass** (10 passed in 47.7s):
    ```
    Running 10 tests using 1 worker
      10 passed (47.7s)
    ```
- Next: I6 (mobility 3D view: WebGL2 `ExactRenderer`, ramp texture, `OrbitCamera` + `fitRegion`, following `state.target.rt`, RT/m/z ground markers, `#mobtitle`, `#mobreadout`, e2e tests and screenshots).

## 2026-12-12 — PLAN_MOBILITY I6: mobility 3D view following the main view

- Extracted shared ground-plane projection/unprojection (`groundProjection`, `unprojectGround`)
  into `viewer/src/pick/ground.ts`, imported by both `viewer/src/app/ms2pane.ts` and
  `viewer/src/app/mobility.ts`.
- Added optional `keyboard` and `dragModeButton` flags (default `true`) to `InputHooks` in
  `viewer/src/camera/input.ts` so `#mobgl`'s `OrbitCamera` orbits, pans, zooms and double-click
  aims independently without duplicating `#drag-mode` or intercepting window arrow/W/S keys.
- Implemented the full 3D mobility view in `viewer/src/app/mobility.ts` and wired main-view RT
  markers + `Reset view` in `viewer/src/main.ts` (`viewer/src/app/open.ts` keeps `installFile`
  synchronous; `npm run wasm` refreshed `viewer/src/wasm-pkg` to `FORMAT_MINOR = 4`).
- Recorded the I6 decisions in `DECISIONS.md` (following `state.target.rt`, thin-peak shoulder
  hover tolerance floor, secondary camera input isolation).
- Extended `viewer/e2e/mobility-view.spec.ts` with all 7 I6 scenarios (including `@slow`
  real-data timing test) and saved the 4 manual-check screenshots under
  `testdata/out/mobility-*.png`.
- Done when:
  - `cd viewer && npm run build && npm test` (plus `npm run lint`) — **pass** (592 passed across 45 test files, 0 lint errors):
    ```
    ✓ built in 4.26s
    Test Files  45 passed (45)
         Tests  592 passed (592)
    ```
  - `npx playwright test e2e/mobility-view.spec.ts` — **pass** (3 passed, 1 `@slow` skipped in 49.8s):
    ```
    Running 4 tests using 1 worker
      ✓  1 …split layout: default right 50 %, positions, divider drag persistence, i toggle, and main view probe (26.1s)
      ✓  2 …file without mobility data (small.lcms): view hidden and Ion mobility menu items disabled (830ms)
      ✓  3 …mobility 3D view: draws slabs, follows main RT, sums frames/slabs, orbits independently, shows hover readout, and handles prefetch off (21.4s)
      -  4 …@slow real timsTOF DIA run: fetch and build timing across 5 frames
      1 skipped
      3 passed (49.8s)
    ```
  - `npm run e2e:fast` — **pass** (105 passed, 0 failed in 44.8m):
    ```
    Running 105 tests using 1 worker
      105 passed (44.8m)
    ```
  - Screenshots saved to `testdata/out/mobility-*.png` — **pass**:
    ```
    -rw-r--r-- 1 tony tony 262K Dec 12 01:17 testdata/out/mobility-16-scans-per-slab.png
    -rw-r--r-- 1 tony tony 240K Dec 12 01:17 testdata/out/mobility-3-frames.png
    -rw-r--r-- 1 tony tony 155K Dec 12 01:17 testdata/out/mobility-bottom-30.png
    -rw-r--r-- 1 tony tony 219K Dec 12 01:17 testdata/out/mobility-right-50.png
    ```
- Next: I7 (real-data `@slow` timing on `timstof_dia.lcms`, documentation updates, `DECISIONS.md` check, archiving to `plans/PLAN_MOBILITY.md` and `archive/progress-11-mobility.md`, and final `PROGRESS.md` summary).

## 2026-12-12 — PLAN_MOBILITY I7: real-data timing, documentation, finish

- Copied `testdata/out/timstof_dia.lcms` (3.98 GB) to gitignored
  `viewer/public/fixtures/timstof_dia.lcms` and ran the `@slow` real-data mobility e2e test across
  5 uncached frames (`100`, `800`, `1600`, `2400`, `3200`).
- Updated `docs/format.md`, `docs/cli.md`, `docs/architecture.md`, `docs/dev/tests.md`,
  `docs/user/menus.md`, `docs/README.md`, `SETUP.md`, `DECISIONS.md`, and added
  `docs/user/mobility-view.md`.
- Archived `PLAN_MOBILITY.md` → `plans/PLAN_MOBILITY.md` and the per-stage progress log to
  `archive/progress-11-mobility.md`, updated the finished-plans table in `PROGRESS.md`, and
  updated `AGENTS.md`.
- Done when:
  - `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check`, `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps` — **pass** (176 Rust tests passed, 0 warnings/errors).
  - `cd viewer && npm run build && npm test && npm run lint` — **pass** (592 Vitest tests across 45 files, 0 lint errors).
  - `npx playwright test e2e/mobility-view.spec.ts` (including `@slow` on `timstof_dia.lcms`) — **pass** (4 passed in 3.0m):
    ```
    timstof_dia mobility 5-frame timing: [{"scanId":100,"nPoints":55646,"fetchMs":7.4,"buildMs":27.3},{"scanId":800,"nPoints":232000,"fetchMs":19.8,"buildMs":35.2},{"scanId":1600,"nPoints":269553,"fetchMs":19.9,"buildMs":47.6},{"scanId":2400,"nPoints":244772,"fetchMs":15.2,"buildMs":24.2},{"scanId":3200,"nPoints":268377,"fetchMs":17.9,"buildMs":28.1}] (median fetchMs=17.9 ms, median buildMs=28.1 ms)
      4 passed (3.0m)
    ```
  - `grep -rn "MOBX" docs/format.md`, `grep -rn "mobility" docs/user/menus.md`, and `docs/user/mobility-view.md` linked from `docs/README.md` — **pass**:
    ```
    docs/format.md:33:| `MOBX` | Optional, ion mobility, zlib. Mobility frame index: one record per MS1 frame block. | [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md) (Part 1) |
    docs/format.md:38:payload body and indexed by `MOBX`; see [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md)
    docs/user/menus.md:23:| `i` | Show / hide the ion-mobility split view (when the file has mobility data) |
    docs/user/menus.md:53:- **Ion mobility**: **Show mobility view** (`i`), **Position** (Right / Left / Top / Bottom),
    docs/README.md:11:- [The ion-mobility view](user/mobility-view.md)
    ```

## 2026-12-12 — PLAN_MOBILITY complete (I0–I7)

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
| `I7` | Real-data per-frame viewer timing, documentation, `DECISIONS.md`, archive | **pass** | `(this commit)` |

Not run: none (both the required `PXD029836` DIA run and the optional `PXD010012` DDA run were present in `$LCMS_TIMSTOF` and built, verified, and measured).

### Commands run

- Rust:
  - `cargo build --workspace`
  - `cargo test --workspace` (176 passed, 0 failed)
  - `cargo clippy --workspace --all-targets -- -D warnings`
  - `cargo fmt --check`
  - `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps`
  - `cargo build -p lcms-wasm --target wasm32-unknown-unknown` & `cargo tree -p lcms-wasm | grep -c timsrust` (`0`)
  - `/usr/bin/time -v cargo run --release -p lcms-cli -- build "$RUN" -o testdata/out/timstof_{dia,dda}.lcms`
  - `cargo run --release -p lcms-cli -- verify ...` and `cargo run --release -p lcms-cli -- info ...`
- Viewer:
  - `cd viewer && npm run wasm && npm run build && npm test && npm run lint` (592 Vitest tests / 45 files, 0 lint errors)
  - `cd viewer && npx playwright test e2e/mobility-view.spec.ts` (4/4 passed, including `@slow` on `timstof_dia.lcms`)
  - `cd viewer && npm run e2e:fast` (105/105 passed in 44.8m)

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
