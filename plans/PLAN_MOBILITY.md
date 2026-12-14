# PLAN_MOBILITY — timsTOF ion mobility: build from Bruker `.d`, mobility view

Branch: **`mobility`** (all work happens here; never on `main`). Written against commit
`f467b54`. Stage codes: `I0`–`I7`.

Documentation impact: `docs/format.md`, `docs/cli.md`, `docs/architecture.md`,
`docs/dev/tests.md`, `docs/user/menus.md`, new `docs/user/mobility-view.md`, `docs/README.md`,
`SETUP.md`, `DECISIONS.md` (stage I7 does the docs; decisions are recorded as they are made).

## Goal

Build a `.lcms` file straight from a Bruker timsTOF run folder (`.d`): the MS1 frames, summed
over ion mobility, become the normal landscape, and every MS1 frame's individual mobility
scans are stored as well, in new optional sections, one block per frame. The viewer gets a
**mobility view**: a second 3D view, beside the main one, showing m/z × 1/K0 × intensity for
the MS1 frame at the centre of the main view. The two views share the window in a
configurable split (side, size, shown or hidden).

## Not in scope

- MS2 frames (PASEF / dia-PASEF fragmentation). They are counted and skipped.
- mzML input with ion mobility. It stays refused exactly as now (PLAN_MS2_CONVERT 1.9).
- Building from `.d` in the browser (no WebAssembly build of the reader). The browser's Open
  dialog is unchanged.
- Dropping mobility points to save space (the user decides later, with the numbers below).
- The "accordion" (stretching mobility inside the main view). A possible later plan; see the
  last section.
- The embedded viewer: the mobility view is not offered when the viewer is embedded.
- Axis numbers and grid lines in the mobility view (title line and hover read-out only).
- `timsrust-calibration` or any calibration other than timsrust's default (see 0.3).

## 0. Decisions and facts

### 0.1 Decisions by the user (2026-12-11)

1. Read Bruker `.d` directly with the `timsrust` crate. No mzML step.
2. The mobility view is a split view inside the page (not a second browser window or tab).
3. The split is configurable: side (right, left, top, bottom), size (drag and presets),
   shown or hidden; remembered between sessions.
4. MS1 mobility scans only. Real MS2 is out of scope.
5. Work happens on its own branch (`mobility`).

### 0.2 Choices made by the planner (record each in DECISIONS.md in the stage that builds it)

- New native-only crate `crates/lcms-tims` holds all `timsrust` use. `lcms-core` and
  `lcms-wasm` never depend on it (they must still build for `wasm32-unknown-unknown`).
- Summed MS1 spectra are given spectrum mode **profile** (adjacent TOF bins of a peak join).
- 1/K0 and m/z come from timsrust's default conversions (0.3 explains why).
- Mobility view defaults: on the right, 50 % of the width, 1 frame, 4 scans per slab, prefetch
  on. Keyboard shortcut `i` toggles it.
- Mobility view frame = the MS1 scan nearest the main view's camera target RT (the point the
  main camera orbits, i.e. the screen centre).

### 0.3 Measured facts (planner, 2026-12-11; tools in the planner's scratch area, not in the repo)

Run `PXD029836 / 20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d` (timsTOF Pro 2,
dia-PASEF, 200 ng human cell-line digest, 2 h gradient; 6.8 GB on disk):

| Quantity | Value |
|---|---|
| Frames | 3,993 MS1, 63,882 MS2 (one MS1 every 1.8 s, 16 MS2 frames between) |
| Mobility scans per frame | 918 in every frame; 1/K0 1.6 (scan 0) to 0.6 (scan 917) |
| m/z range | 100–1700; m/z = (10 + 7.853768e-5 × TOF)², TOF index 0 … ~397,657 |
| Points per MS1 frame | median 247 k (p10 56 k, max 331 k); 819 M in all MS1 frames |
| Summed spectrum (distinct TOF bins) per MS1 frame | median 102 k (max 141 k) |
| Points per mobility scan | median 147, p90 562, max 1,069 |
| Intensity values | integers 9 … 34,232; none below 9. 9–16: 10.6 % of points, 1.3 % of signal |
| Mobility peak width (scans holding the central 50 % of a strong peak) | median 13, p10 8, p90 27 |
| Encoded mobility block (the 2.3 layout, zlib level 6) | 2.29 bytes per point; median 560 KB per frame, max 723 KB; **1.88 GB for the run** |
| Same, keeping only points with intensity ≥ 17 / ≥ 33 / ≥ 65 | 1.71 / 1.38 / 0.65 GB (89 / 71 / 31 % of points kept) — not used in this plan |
| timsrust `get_frame` (decode one MS1 frame) | 15.5 ms; frame + summed spectrum 9 ms per frame in the supplied code |
| m/z error against 3,000 DIA-NN-identified precursors (theoretical m/z) | timsrust default: median +8.4 ppm (p10 +5.1, p90 +10.9); `timsrust-calibration`: median −17.9 ppm |
| 1/K0 against DIA-NN's IM for the same precursors | timsrust default: median −0.026; `timsrust-calibration`: −0.002 |

timsrust's default m/z is closer for this run, its default 1/K0 is 0.026 low (2.6 % of the
range). The plan uses the defaults (one dependency, already approved); the 1/K0 offset is
recorded in DECISIONS.md and in the user documentation.

Second run (for a DDA check, if present): `PXD010012 /
20180819_TIMS2_12-2_AnBr_SA_200ng_HeLa_50cm_120min_100ms_11CT_1_A1_01_2767.d` (timsTOF Pro,
DDA-PASEF, 120 min, 14 GB). Not measured by the planner.

**Important timsrust behaviour found while measuring:** `frame_reader().iter_indices()` does
**not** return frames in acquisition order. Always collect (index, RT) and sort by RT. The
supplied code does this.

## Standing rules (in addition to AGENTS.md)

1. One stage at a time, in order. A stage is done only when every "Done when" item passes
   with its command output pasted into PROGRESS.md.
2. Never weaken, skip or delete an existing test. Never `git add -A` or `git add .`: add the
   files you changed by name. Never commit anything under `testdata/`, `viewer/public/fixtures/`
   except `small_mobility.lcms` (I2), or any `.lcms` larger than 2 MB.
3. Never push. Never merge into `main`. No AI attribution lines in commits.
4. Read-only: `$LCMS_TIMSTOF`, `$LCMS_TESTDATA`, `$LCMS_CPP_SRC`, everything under `/mnt/`.
   Build outputs go to `~/dev/lcmsworld-web/testdata/out/` (gitignored). Never write under `/mnt/`.
5. Dependencies: only those already allowed (PLAN.md B2) plus `timsrust = "=0.6.8"` in
   `crates/lcms-tims` only. No other new crate or npm package.
6. Network: only `cargo` fetching crates. Nothing else.
7. The code in `plans/mobility-supplied/` was written and tested by the planner. Copy it as
   instructed; do not rewrite its logic. Formatting changes for `cargo fmt` / eslint are fine.
8. No silent fallbacks: every failure names the file, frame or record and what is wrong.
9. After 3 failed attempts at one "Done when" item, write `BLOCKED: <item>, <what was tried>`
   under the stage in PROGRESS.md, commit nothing for that stage, and stop.
10. Long runs (real-data builds, e2e) run in the background with a timeout; do not edit files
    the dev server serves while an e2e run is going.

---

## Part 1 — File format additions (normative for this plan)

All additions are optional sections. A file without them is exactly as before; readers that do
not know the tags ignore them (B4). `FORMAT_MINOR` goes from 3 to 4.

### 1.1 META key `mobility` (present only when the file has mobility sections)

```json
"mobility": {
  "source": "bruker-tdf",            // or "synthetic" (I2 generator)
  "scan_count": 918,                 // mobility scans per frame (same in every frame)
  "frame_count": 3993,               // MOBX records
  "point_count": 819029489,          // sum of MOBX n_points
  "mz_model": { "kind": "sqrt-linear", "intercept": 10.0, "slope": 7.853768e-5 },
  "one_over_k0_min": 0.6,            // min and max of MOIM
  "one_over_k0_max": 1.6,
  "ms2_frames_skipped": 63882        // 0 for synthetic
}
```

`mz_model`: m/z of TOF index `t` = `(intercept + slope · t)²`, in f64. This is exactly
timsrust's TDF conversion (verified by the supplied `open_run`). Rust: `Option<MetaMobility>`
with `#[serde(default, skip_serializing_if = "Option::is_none")]`, like `ms2`.

### 1.2 Section `MOIM` — 1/K0 per mobility scan (zlib)

`scan_count` × f64, little-endian: 1/K0 of scan index 0, 1, … (decreasing for timsTOF).

### 1.3 Section `MOBX` — mobility frame index (zlib)

Header: `u32 count`, `u32 record_size` (= 32). Then `count` records, ascending `scan_id`:

| off | type | field |
|---|---|---|
| 0 | u32 | `scan_id`: row of the SCAN table (the MS1 scan this frame was summed into) |
| 4 | u32 | `n_points` |
| 8 | u64 | `offset` of the block payload |
| 16 | u32 | `length` (stored bytes) |
| 20 | u32 | `raw_length` (bytes after inflating) |
| 24 | f32 | `max_intensity` (largest single point value in the block) |
| 28 | u8 | `encoding`: 1 = zlib |
| 29 | 3 bytes | zero |

Readers accept `record_size >= 32` (extra bytes ignored) and refuse smaller, like M2IX.

### 1.4 Mobility block payload (before zlib)

Exactly the layout in `plans/mobility-supplied/block.rs` (header comment):
`u32 n_scans, u32 n_points, u16 count[n_scans]`, then `n_points` varint TOF values (per scan:
the first is the TOF index itself, later ones the positive difference to the previous point of
the same scan), then `n_points` varint intensities (raw u32 detector values). Varint =
unsigned LEB128. Blocks are written into the payload area as each frame arrives
(interleaved with tile payloads, like MS2 blocks) using the existing `put_payload`
(zlib level `TILE_ZLIB_LEVEL`).

### 1.5 Consistency rules (checked by `lcms verify`, I2)

- `MOBX.count == META.mobility.frame_count`; scan_ids strictly ascending, each `< scan_count`
  of the SCAN table. For `.d` builds every SCAN row has a MOBX record.
- Each block inflates to `raw_length`, decodes with `decode_frame`, has `n_scans ==
  META.mobility.scan_count` and `n_points == MOBX.n_points`; `max_intensity` matches.
- Sum of a block's intensities equals that SCAN row's `tic` within relative 1e-5 (the summed
  spectrum is built from the same points), unless `META.options.min_intensity` is set.
- `MOIM` has `scan_count` values, all finite.

---

## Part 2 — Builder and command line

### 2.1 Data flow

```
TimsSource (lcms-tims)  --Scan{ms_level 1, summed mz/intensity, mobility: Some(raw block)}-->
Builder (lcms-core)     --tiles as now; block -> put_payload -> MOBX record-->
finish()                --META.mobility, MOIM, MOBX into the tail-->
```

- `Scan` (crates/lcms-core/src/mzml/mod.rs) gains `pub mobility: Option<Vec<u8>>`: the
  encoded block **before** zlib (output of `encode_frame`). Every existing `Scan { … }`
  literal (20 sites: `grep -rn "Scan {$" crates`) gets `mobility: None`.
- `ScanSource` gains one default method: `fn mobility_info(&self) -> Option<MobilityInfo> { None }`
  where `MobilityInfo { source: String, scan_count: u32, mz_intercept: f64, mz_slope: f64,
  one_over_k0: Vec<f64>, ms2_frames_skipped: u64 }` (defined in `format/mobility.rs`). Add
  it to both `impl ScanSource for Box<dyn ScanSource …>` forwarding impls.
- `BuilderOptions` gains `pub mobility: bool` (default `true`). When `false`, the builder
  ignores `scan.mobility` and writes no mobility sections.
- In `process_ms1` (builder/intake.rs), after the existing checks and counters: if
  `options.mobility` and `scan.mobility` is `Some(raw)`, call `put_payload(raw)` and push a
  `MobilityRecord { scan_id, n_points, offset, length, raw_length, max_intensity, encoding: 1 }`.
  `scan_id` is the index this scan will have in the SCAN table: the number of MS1 scans
  processed before it (`self.scans_seen - 1` after the increment). Add a `debug_assert` in
  `build_strip` (strips.rs, where `self.scans.push(ScanRecord …)`) that the SCAN index of
  each scan with a mobility record equals its record's `scan_id`. `n_points` and
  `max_intensity` come from `pub fn frame_summary(raw: &[u8]) -> Result<(u32, u32),
  FormatError>` in `format/mobility.rs`: it calls `decode_frame` and returns `(n_points,
  largest intensity)`. Decoding costs about 1 ms per frame, which is fine; it also checks
  every block the builder writes.
- `write_tail` (strips.rs, the `extra.push((TAG_…))` list near line 648) adds `MOIM` and
  `MOBX` when there is at least one mobility record, for checkpoint tails too. `META.mobility`
  is filled from `source.mobility_info()` and the records.
- If `scan.mobility` is `Some` but `source.mobility_info()` is `None` at `finish()`, fail with
  `BuildError::Source("mobility blocks without mobility_info")`.

### 2.2 Crate `crates/lcms-tims` (native only)

- `Cargo.toml`: depends on `lcms-core` (path) and `timsrust = "=0.6.8"`; `thiserror`.
  Add it to the workspace members. `lcms-cli` depends on it; nothing else does.
- `src/read.rs`: copy `plans/mobility-supplied/tims_read.rs` unchanged except: change
  `Result<_, String>` to a `TimsError` enum (thiserror) whose messages are the same strings.
- `src/source.rs`: `pub struct TimsSource { run: TimsRun, next: usize, acc: Vec<u64>,
  touched: Vec<u32>, mobility: bool, bytes_total: u64 }` implementing `ScanSource`:
  - `next_scan` / `next_spectrum` (same): if `next == run.ms1.len()` → `Ok(None)`. Else read
    frame `next` with `read_ms1_frame`, build `Scan { spectrum_index: timsrust frame index as
    u32, rt_seconds, mode: SpectrumMode::Profile, mz: summed_mz, intensity: summed_intensity,
    ms_level: 1, native_id: String::new(), type_key: String::new(), scan_window: None,
    ms2: None, mobility }` where `mobility = Some(encode_frame(&MobilityFrame{offsets, tof,
    intensity})?)` when `self.mobility`, else `None`; `next += 1`.
  - `bytes_consumed`: `bytes_total * next / ms1.len()` (an estimate for the progress bar;
    `bytes_total` = size of `analysis.tdf_bin` + `analysis.tdf`).
  - `mobility_info`: from `TimsRun` (`source: "bruker-tdf"`, `ms2_frames_skipped:
    run.ms2_frames`).
- `src/lib.rs`: `pub fn open(path: &Path, mobility: bool) -> Result<TimsSource, TimsError>`;
  `pub fn is_tdf_folder(path: &Path) -> bool` (a directory containing `analysis.tdf` and
  `analysis.tdf_bin`).
- `encode_frame` / `MobilityFrame` live in `lcms-core/src/format/mobility.rs` (I1), not here.

### 2.3 Command line (`crates/lcms-cli/src/main.rs`)

- `lcms build <input>`: when `lcms_tims::is_tdf_folder(&input)`, open a `TimsSource` instead
  of the mzML/stream path. `--format` gains no new value (detection is by folder).
  `source_name` defaults to the folder name, `source_size_bytes` to `bytes_total`.
  `expected_scans` = number of MS1 frames. Wrap in `ThreadedSource::spawn` as the other
  sources; if the compiler says `TimsSource` is not `Send`, use it directly without the thread
  and record that in DECISIONS.md.
- New flag `--mobility <on|off>` (default `on`) → `BuilderOptions.mobility`. Accepted for
  every input; only `.d` input produces mobility data.
- After a `.d` build, print to standard error:
  `timsTOF: <n> MS1 frames converted, <m> MS2 frames skipped (not converted)`.
- `lcms info` prints, when `META.mobility` exists:
  `mobility: <frame_count> frames × <scan_count> scans, 1/K0 <min>–<max>, <points> points,
  <bytes> bytes in blocks`.
- New subcommand `lcms synth-mobility -o <out.lcms>` builds the I2 synthetic file.

---

## Part 3 — Viewer

### 3.1 Data layer

- `format/meta.ts`: optional `mobility?: MetaMobility` (same fields as 1.1, camelCase not
  needed — keep the JSON names), validated like the other optional keys.
- `format/mobilityBlock.ts`: copy `plans/mobility-supplied/mobilityBlock.ts` unchanged.
- `format/mobility.ts`: `decodeMobx(buf: ArrayBuffer): MobilityRecord[]` (record_size ≥ 32),
  `decodeMoim(buf: ArrayBuffer): Float64Array`; `MobilityRecord { scanId, nPoints, offset,
  length, rawLength, maxIntensity, encoding }`.
- `format/open.ts`: `LcmsFile.mobility(): Promise<MobilityData | null>` — lazy, like `ms2()`;
  null when the directory has no `MOBX`. `MobilityData { meta: MetaMobility, records:
  MobilityRecord[], recordOfScan: Map<number, number>, oneOverK0: Float64Array }`.
- `workers/readRange.ts`: move `readRange` (and its source-descriptor type) out of
  `workers/tileWorker.ts` unchanged, export it, import it back in `tileWorker.ts`. No
  behaviour change.
- `workers/mobilityWorker.ts` (new). Messages:
  - `init { source: {url}|{blob}, mzIntercept, mzSlope, oneOverK0: Float64Array, records:
    MobilityRecord[] }` (a `{port}` source is refused: the mobility view is off for in-browser
    builds).
  - `view { id, scanIds: number[], group: number, prefetch: number[] }` → reply
    `{ id, ok: true, instances: Float32Array, mzMin, mzMax, imLo, imHi, intensityMax,
    nPoints, slabs, fetchMs, buildMs }` (instances transferred) or `{ id, ok: false, err }`.
    The worker fetches missing frames (`readRange` + `inflate` + `decodeMobilityFrame`),
    keeps decoded frames in an LRU of `MOBILITY_CONFIG.cacheFrames`, sums and builds the
    instances with the pure modules below, then fetches the `prefetch` frames into the cache
    without replying for them.
- Pure modules in `viewer/src/mobility/` (no DOM; Vitest tests in `viewer/tests/`):
  - `config.ts`: `export const MOBILITY_CONFIG = { cacheFrames: 32, frameChoices: [1, 3, 5, 9],
    groupChoices: [1, 2, 4, 8, 16], zeroGapBins: 1.5, sizePresets: [0.25, 0.5, 0.75],
    fracMin: 0.15, fracMax: 0.85 }`.
  - `sum.ts`: `sumSlabs(frames: MobilityFrame[], nScans: number, group: number): Slabs` where
    slab `g` covers scans `g·group … min((g+1)·group, nScans) − 1`; for each slab, the points
    of those scans in all frames, sorted by TOF, equal TOFs summed. `Slabs { tof: Uint32Array,
    intensity: Float64Array, slabOffset: Uint32Array /* nSlabs+1 */, scan0: Uint32Array,
    scan1: Uint32Array /* first and last scan of each slab */ }`.
  - `instances.ts`: `buildInstances(slabs, model {intercept, slope}, oneOverK0, mzOrigin,
    imOrigin): Float32Array` — records exactly as `workers/tileWorker.ts` builds exact
    tiles (lines ~183–212): `[dummy, slab 0 points…, slab 1 points…, …, dummy]`, each
    `(mz − mzOrigin, intensity, t0, t1)`, dummy `t0 = t1 = −1`, no ghost records. For a slab,
    `t0 = edgeLow − imOrigin`, `t1 = edgeHigh − imOrigin`, where the slab's 1/K0 edges are
    half a scan step beyond its lowest and highest scan values. `imOrigin` = the lowest edge
    of all slabs, so every `t0 ≥ 0` (the shader treats `t0 < 0` as a dummy).
  - `pick.ts`: `nearestPoint(slabs, model, oneOverK0, mz, im, mzTol): {mz, im, intensity,
    scan0, scan1} | null` — the slab whose 1/K0 edges contain `im`, then the point of that
    slab nearest `mz` within `mzTol`.
  - `follow.ts`: `framesFor(scanRt: Float64Array, recordOfScan, targetRt, n): number[]` — the
    `n` SCAN rows with mobility records nearest `targetRt`, centred, ascending.

### 3.2 Layout (index.html, CSS)

Wrap `#stage` in a new flex container and add the mobility elements beside it:

```html
<div id="main">
  <div id="views" class="side-right">
    <div id="stage"> … unchanged … </div>
    <div id="mobdivider"></div>
    <section id="mobview">
      <canvas id="mobgl"></canvas>
      <div id="mobtitle"></div>
      <div id="mobreadout"></div>
    </section>
  </div>
  <aside id="infopanel" hidden></aside>
</div>
```

`#views { flex: 1; display: flex; min-width: 0; min-height: 0; }`; classes `side-right`
(`flex-direction: row`), `side-left` (`row-reverse`), `side-bottom` (`column`), `side-top`
(`column-reverse`). `#mobview` has `flex: none` and `width` (right/left) or `height`
(top/bottom) = `mobilityFrac × 100 %`. `#mobdivider` is 7 px, `cursor: col-resize` or
`row-resize`. Both are `display: none` unless the class `on` is set. Nothing inside `#stage`
changes; the MS2 pane stays inside `#stage`.

### 3.3 Settings (`ui/settings.ts`), validated on load like `ms2PaneFrac`

| Key | Type | Default |
|---|---|---|
| `mobilityView` | boolean: show the view when the file has mobility data | `true` |
| `mobilitySide` | `"right" \| "left" \| "top" \| "bottom"` | `"right"` |
| `mobilityFrac` | number, clamped `fracMin … fracMax` | `0.5` |
| `mobilityFrames` | one of `frameChoices` | `1` |
| `mobilityGroup` | one of `groupChoices` | `4` |
| `mobilityPrefetch` | boolean (also fetch ±1 frame beyond the window) | `true` |

### 3.4 View menu (`app/menus.ts`)

Submenu **"Ion mobility"** under View, after the MS2 items. All items disabled (`enabled()`
false) when the open file has no mobility data or the viewer is embedded:

- check "Show mobility view" (shortcut shown: `I`) → `mobilityView`
- submenu "Position": radio Right / Left / Top / Bottom → `mobilitySide`
- submenu "Size": radio 25 % / 50 % / 75 % → `mobilityFrac` (a dragged size shows none checked)
- submenu "Frames summed": radio 1 / 3 / 5 / 9 → `mobilityFrames`
- submenu "Scans per slab": radio 1 / 2 / 4 / 8 / 16 → `mobilityGroup`
- check "Prefetch neighbouring frames" → `mobilityPrefetch`

Key `i` (no modifier, not while typing in an input) toggles `mobilityView` when the file has
mobility data (main.ts keydown handler, beside `{`/`}`).

### 3.5 The mobility view (`app/mobility.ts`, one feature module)

- **Own canvas and context:** `#mobgl` gets its own WebGL2 context (use the helper in
  `render/gl.ts`), its own `ExactRenderer`, and its own ramp texture made from `rampRgba()`
  the way `render/GridRenderer.ts` makes its `rampTex`. Nothing GPU-side is shared with the
  main view.
- **Drawing:** `renderMobility()` is called at the end of `render()` in `main.ts` (one
  animation loop for both views). It resizes `#mobgl`'s bitmap like `render()` does, clears
  to the background setting, sets `lighting.eyePos` / `lighting.lightPos` for its own camera
  (main `render()` sets its own at its start every frame), and draws the current instance
  buffer with `ExactRenderer.draw` exactly as `render/scene.ts` (~line 127) draws an exact
  tile: origin = `mzToWorld(mzOrigin, target.mz, t)`, `rtToWorld(imOrigin, target.rt, t)`;
  `zeroGap = MOBILITY_CONFIG.zeroGapBins × 2·sqrt(mzMax)·slope` (one TOF bin width at the
  top of the range); `hasGhosts: false`; the `ui` object as the main view's except
  `intensityMax` = the reply's `intensityMax`. Then, when `settings().wireframe` is on, the
  line pass with `ExactRenderer.drawLines`, called the way `render/scene.ts` (~line 207) calls it.
- **Camera:** an `OrbitCamera` plus `attachCameraInput(#mobgl, cam, hooks)` where
  `hooks.meta` is a getter returning a copy of the file's view meta with `rt_min`/`rt_max`
  replaced by `imLo`/`imHi` (1/K0 plays the part of RT), `getTransform()` =
  `makeTransform(thatMeta, 0, 0)`, and the target `{ mz, rt }` holds `rt` = 1/K0. The first
  time data arrives, and on "Reset view" (existing menu action), fit the whole frame with
  `fitRegion` as `embed/index.ts` (~line 327) does.
- **Following the main view:** on every main `render()`, compute
  `framesFor(scan rt table, recordOfScan, state.target.rt, settings().mobilityFrames)` and the
  group. If they differ from what is shown or requested, post a `view` request. Only one
  request in flight: if the wanted view changes while one is pending, send the newest when the
  reply arrives. Keep drawing the previous buffer until the new one arrives (never a blank
  view). `prefetch` = the row before and after the window when `mobilityPrefetch` is on.
- **Markers:** in the main view, draw two ground lines across the visible m/z range at the
  RT of the first and last frame shown (one line when 1 frame), with `GridLinesRenderer`
  the way `app/ms2pane.ts` (~line 838) draws DIA window edges. In the mobility view, when
  `state.pick` has an m/z (hover in the main view), draw one ground line along the 1/K0 axis
  at that m/z with a `GridLinesRenderer` made for the mobility context.
- **Title** (`#mobtitle`, one line, monospace like `.ms2-title`): `RT <min> min · <n>
  frame(s) · <group> scans per slab · m/z <lo>–<hi> · 1/K0 <lo>–<hi>`; while a request is
  pending, append ` · loading…`.
- **Hover read-out** (`#mobreadout`): on pointer move over `#mobgl`, find the ground point
  (m/z, 1/K0) under the cursor. If `unprojectGround` in `app/ms2pane.ts` cannot be imported
  without pulling in the MS2 pane, move it (and its `GroundProjection` builder) to
  `pick/ground.ts` and import it from both. Then `nearestPoint(...)` with `mzTol` = 3 TOF bin
  widths; show `m/z <v> · 1/K0 <v> · intensity <v> (scans <a>–<b>)` or nothing.
- **Layout control:** show `#mobview`/`#mobdivider` (class `on`) only when
  `settings().mobilityView`, the file has mobility data, and not embedded. Apply the side
  class to `#views`. Divider drag: copy the pattern of `app/ms2pane.ts` (~lines 266–296),
  horizontal or vertical by side, clamped to `fracMin … fracMax`, saved on pointer up. After
  any layout change call `requestRender()` (both canvases follow their CSS boxes).
- **Opening and closing files:** on file open, if `file.mobility()` is non-null and the
  byte source is a URL or Blob, start the worker with `init`; on close, terminate it and
  free the GPU buffer.
- **Test hook** (part of the e2e contract): `window.lcmsMobility()` returns
  `{ available, shown, side, frac, scanIds, group, nPoints, slabs, pending, lastFetchMs,
  lastBuildMs, imLo, imHi, mzMin, mzMax, nonBackgroundFrac }`. `nonBackgroundFrac` reads
  back `#mobgl`'s pixels (like the main view's probe in `main.ts`) and returns the fraction
  not equal to the background.

---

## Stages

### I0 — Preconditions and bookkeeping

Do:
1. `git branch --show-current` must print `mobility`.
2. `git status --short` must show nothing except `?? .claude/` and the plan files listed in
   step 4. If `DECISIONS.md`, `docs/user/ms2-pane.md`, `viewer/e2e/fragment-labels*.spec.ts`
   or `viewer/src/ui/spectrumPane.ts` show as modified, **stop**: write `BLOCKED: the user's
   uncommitted changes are in the working tree` in PROGRESS.md and ask the user to commit or
   stash them.
3. `echo "$LCMS_TIMSTOF"` must print a folder that contains
   `PXD029836/20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d/analysis.tdf`. If unset or
   missing, stop and ask the user (do not guess a path).
4. Commit the plan files: `PLAN_MOBILITY.md`, `plans/mobility-supplied/*`, and the edits the
   planner made to `AGENTS.md`, `PROGRESS.md`, `PLAN.md` (B2).
5. Baseline: run the checks below and paste the summary lines into PROGRESS.md.

Done when:
- `cargo test --workspace 2>&1 | grep "test result"` — all `ok`.
- `cargo clippy --workspace --all-targets -- -D warnings` — exits 0.
- `cd viewer && npm test` — all pass (record the count).

Commit: `I0: PLAN_MOBILITY plan, supplied code, bookkeeping`.

### I1 — Format: mobility sections (lcms-core)

Files:
- `crates/lcms-core/src/format/mobility.rs` (new): copy `MobilityFrame`, `encode_frame`,
  `decode_frame` and the varint helpers from `plans/mobility-supplied/block.rs`, changing
  `String` errors to `FormatError` variants with the same messages. Add `MobilityRecord`,
  `encode_mobx`/`decode_mobx` (1.3, tolerant reader), `encode_moim`/`decode_moim` (1.2),
  `frame_summary` (2.1), `MobilityInfo` (2.1) and `MetaMobility`/`MzModel` (1.1, serde).
- `crates/lcms-core/src/format/mod.rs`: `mod mobility; pub use …`; `TAG_MOBX = *b"MOBX"`,
  `TAG_MOIM = *b"MOIM"`.
- `crates/lcms-core/src/format/meta.rs`: `pub mobility: Option<MetaMobility>` (serde default,
  skip if none).
- `crates/lcms-core/src/consts.rs`: `FORMAT_MINOR = 4`.
- `crates/lcms-core/src/format/tests.rs`: tests listed below.

Tests (all in `format/tests.rs`):
- the hand-made frame: offsets `[0,0,3,3,5]`, tof `[0,5,400000,7,8]`, intensity
  `[9,300,u32::MAX,1,0]` encodes to exactly these 33 bytes (the same bytes the I4 TypeScript
  test uses) and decodes back:
  `4,0,0,0, 5,0,0,0, 0,0, 3,0, 0,0, 2,0, 0, 5, 251,180,24, 7, 1, 9, 172,2, 255,255,255,255,15, 1, 0`;
  error cases: equal TOFs within a scan → encode error; the block minus its last byte →
  decode error; the block plus one zero byte → decode error;
- `frame_summary` of that block is `(5, u32::MAX)`;
- MOBX round trip; a MOBX with `record_size = 40` (8 unknown bytes per record) decodes; a
  `record_size = 28` is refused;
- MOIM round trip; META with `mobility` round trips; META without it still decodes.

Done when:
- `cargo test -p lcms-core format::` — all pass, including the new tests (list their names).
- `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --check` — exit 0.
- `cargo build -p lcms-wasm --target wasm32-unknown-unknown` — exits 0.

Commit: `I1: format: mobility sections MOBX, MOIM, META.mobility`.

### I2 — Builder, synthetic source, reader, verify, info, fixture

Files:
- `crates/lcms-core/src/mzml/mod.rs`: `Scan.mobility` (2.1); every `Scan {` literal in the
  workspace gets `mobility: None`.
- `crates/lcms-core/src/builder/mod.rs`: `ScanSource::mobility_info` (+ both Box impls),
  `BuilderOptions.mobility` (default true), builder fields for the records.
- `crates/lcms-core/src/builder/intake.rs` (`process_ms1`), `builder/strips.rs`
  (`write_tail`, `finish`, the debug_assert): 2.1.
- `crates/lcms-core/src/synth_mobility.rs` (new; `pub mod synth_mobility` in lib.rs): a
  deterministic `SynthMobilitySource` implementing `ScanSource` + `mobility_info`. Use the
  same seeded random generator as `synth.rs` (reuse its function if public within the crate,
  else copy it with a comment). Content:
  - 60 MS1 frames at RT `10 + 1.8·k` s; `scan_count = 100`; 1/K0 linear from 1.6 (scan 0) to
    0.6 (scan 99); `mz_model` intercept 10.0, slope 7.853768e-5 (the real run's).
  - 12 peptides, each: monoisotopic m/z in 400–1200, charge 2 or 3, RT centre in 20–110 s,
    RT sigma 4 s; mobility centre scan `= clamp(round(99 − (mz − 300)·(z == 2 ? 0.08 : 0.055)), 5, 94)`
    (two charge-state bands), scan sigma 3; 3 isotopes at `+1.00336/z` with relative heights
    1, 0.6, 0.25; peak height 5000; TOF sigma 1.2 bins. A point is written for every
    (scan, TOF) within ±3 sigma whose rounded intensity is ≥ 9.
  - noise: 200 points per frame at random (scan, TOF in the 400–1200 m/z range), intensity
    9–20.
  - Points of one scan sorted by TOF, equal TOFs summed. The summed spectrum is built exactly
    like `read_ms1_frame` does (sum per TOF over all scans, ascending, m/z from the model).
  - `source: "synthetic"`, `ms2_frames_skipped: 0`.
- `crates/lcms-core/src/reader.rs`: `pub fn mobility(&self) -> Result<Option<(MetaMobility,
  Vec<MobilityRecord>, Vec<f64>)>, ReadError>` and `pub fn read_mobility_frame(&self, rec:
  &MobilityRecord) -> Result<MobilityFrame, ReadError>`.
- `crates/lcms-core/src/verify.rs`: the 1.5 checks; each failure message names the record.
- `crates/lcms-cli/src/main.rs`: `--mobility on|off`, `lcms info` line, `synth-mobility`
  subcommand (2.3).
- `viewer/public/fixtures/small_mobility.lcms` (new, tracked): made with
  `cargo run --release -p lcms-cli -- synth-mobility -o viewer/public/fixtures/small_mobility.lcms`.
  Check `.gitignore` does not hide it; if it does, add a `!` exception line for this file only.
- `crates/lcms-core/src/builder/tests.rs`: tests listed below.

Tests:
- synthetic build: `META.mobility.frame_count == 60`, `scan_count == 100`, MOBX scan_ids are
  `0..60`, every block decodes, its intensity sum equals the SCAN row's tic (rel 1e-5),
  `point_count` = sum of `n_points`;
- `--mobility off` equivalent (`BuilderOptions { mobility: false, .. }`): no MOBX/MOIM, no
  META.mobility, and the tiles/SCAN sections are byte-identical to the mobility-on build;
- an mzML build (existing `small` preset) has no MOBX/MOIM and no META.mobility, and every
  existing builder test still passes unchanged;
- checkpoint: a build with checkpoints after a strip has MOBX in the provisional tail listing
  only blocks already written.

Done when:
- `cargo test --workspace` — all pass (new test names listed in PROGRESS.md).
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` — exit 0.
- `cargo build -p lcms-wasm --target wasm32-unknown-unknown` — exits 0.
- `cargo run --release -p lcms-cli -- verify viewer/public/fixtures/small_mobility.lcms` —
  passes; `lcms info` on it prints `mobility: 60 frames × 100 scans, 1/K0 0.6000–1.6000, …`.
- `ls -l viewer/public/fixtures/small_mobility.lcms` — under 2 MB.

Commit: `I2: builder writes mobility blocks; synthetic mobility source; verify/info`.

### I3 — `lcms-tims` crate and building from `.d`

Files: `crates/lcms-tims/{Cargo.toml, src/lib.rs, src/read.rs, src/source.rs}`, workspace
`Cargo.toml`, `crates/lcms-cli/Cargo.toml`, `crates/lcms-cli/src/main.rs` (2.2, 2.3).
Test in `crates/lcms-tims/src/tests.rs` (`#[cfg(test)] mod tests;` in lib.rs), gated on the
environment: if `LCMS_TIMSTOF` is unset or the run is missing, the test prints
`not run: LCMS_TIMSTOF not set` and returns (it must not pass silently in PROGRESS.md: report
it as "not run" there if so). With the data: `open_run` finds 3,993 MS1 and 63,882 other
frames and 918 scans; `mz_intercept` = 10.0 ± 1e-9; the first, 1000th and 3000th frames have
summed TIC = raw intensity sum; `TimsSource` yields scans with strictly increasing RT for the
first 50 frames.

Real-data build (background, log to `testdata/out/timstof_dia.build.log`; expect roughly
10–40 minutes; stop and report if it runs over 90 minutes):

```bash
cd ~/dev/lcmsworld-web
RUN="$LCMS_TIMSTOF/PXD029836/20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d"
/usr/bin/time -v cargo run --release -p lcms-cli -- build "$RUN" -o testdata/out/timstof_dia.lcms \
  > testdata/out/timstof_dia.build.log 2>&1
```

Done when:
- `cargo test --workspace` — all pass; the lcms-tims test ran with the data (its output in
  PROGRESS.md).
- `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` — exit 0.
- `cargo build -p lcms-wasm --target wasm32-unknown-unknown` — still exits 0 (no timsrust in
  the wasm tree: `cargo tree -p lcms-wasm | grep -c timsrust` prints 0).
- The build log contains `timsTOF: 3993 MS1 frames converted, 63882 MS2 frames skipped`;
  record wall time and peak memory (`Maximum resident set size`) from `/usr/bin/time -v`.
- `lcms verify testdata/out/timstof_dia.lcms` passes.
- `lcms info testdata/out/timstof_dia.lcms` shows `mobility: 3993 frames × 918 scans,
  1/K0 0.6000–1.6000, 819029489 points`, block bytes between 1.6 GB and 2.2 GB (the planner
  measured 1.88 GB at zlib level 6; the builder uses level 4). Record the total file size.
- If the DDA run `$LCMS_TIMSTOF/PXD010012/…_2767.d` exists, build it the same way to
  `testdata/out/timstof_dda.lcms`, verify it, and record frames, time, memory, sizes. If it
  does not exist, record "not run: DDA run not present".

If it fails: a timsrust error → copy it into PROGRESS.md, check the supplied code was copied
unchanged; a memory blow-up → check nothing keeps whole frames after their block is written.
Do not change Part 1 to work around a problem: stop and report.

Commit: `I3: lcms-tims: build .lcms from Bruker .d (MS1 + mobility)`.

### I4 — Viewer data layer

Files: `viewer/src/format/meta.ts`, `format/mobilityBlock.ts` (copied), `format/mobility.ts`,
`format/open.ts`, `workers/readRange.ts`, `workers/tileWorker.ts` (import only),
`workers/mobilityWorker.ts`, `mobility/{config,sum,instances,pick,follow}.ts` (3.1).
Tests: `viewer/tests/mobility.test.ts`:
- `decodeMobilityFrame` on the 33 bytes listed in I1 (as a literal `Uint8Array`) gives
  offsets `[0,0,3,3,5]`, tof `[0,5,400000,7,8]`, intensity `[9,300,4294967295,1,0]`; the
  bytes minus the last one, and plus one zero byte, both throw;
- `sumSlabs` with 2 frames × 4 scans, group 2: equal TOFs across scans and frames are summed,
  slab order and offsets correct; group larger than nScans gives one slab;
- `buildInstances`: dummies at both ends, every real `t0 ≥ 0`, `t0 < t1`, slab edges
  contiguous, m/z ascending within a slab;
- `nearestPoint` finds the right point and returns null outside `mzTol`;
- `framesFor`: n = 1, 3 and near both ends of the run (window clipped, still n rows when the
  run has ≥ n rows).
- Reading the fixture: open `viewer/public/fixtures/small_mobility.lcms` from disk with the
  existing Node test helpers (see how other tests read `small.lcms`), `file.mobility()` gives
  60 records and 100 1/K0 values; decoding record 0's block gives `n_points` points whose
  intensity sum equals SCAN row 0's tic (rel 1e-5).

Done when:
- `cd viewer && npm run build && npm test` — pass (new test names listed).
- `npx eslint src tests` (or the project's lint script) — no errors.

Commit: `I4: viewer: read mobility sections; mobility worker and pure modules`.

### I5 — Split layout, settings, menu

Files: `viewer/index.html` (3.2), `ui/settings.ts` (3.3), `app/menus.ts` (3.4),
`app/mobility.ts` (layout control, divider, show/hide, shortcut wiring; the 3D drawing comes in
I6 — here `#mobgl` is only cleared to the background), `main.ts` (call into
`app/mobility.ts` on file open/close and `i` key), `viewer/tests/settings.test.ts` (new keys:
defaults, clamping, invalid values fall back).
E2e: `viewer/e2e/mobility-view.spec.ts` (layout part):
1. Open `fixtures/small_mobility.lcms`: `lcmsMobility().available` and `.shown` are true;
   `#mobview` is right of `#stage` and about 50 % of `#views`' width (±2 %).
2. Choose Position ▸ Bottom via the menu: `#mobview` is below `#stage`; Left and Top likewise.
3. Drag `#mobdivider` by 20 % of the width: `frac` changes by about 0.2; reload the page and
   reopen the file: the size is kept.
4. Press `i`: view hidden, `#stage` fills `#views`; press `i` again: shown.
5. Open `fixtures/small.lcms` (no mobility): view hidden, the "Ion mobility" items disabled.
6. The main view still renders: the existing probe (non-background fraction of `#gl`) is
   above zero in every position.

Done when:
- `cd viewer && npm run build && npm test` — pass.
- `npx playwright test e2e/mobility-view.spec.ts` — pass (background run, timeout 15 min).
- `npx playwright test e2e/ms2-pane.spec.ts e2e/menus.spec.ts e2e/controls.spec.ts` — pass
  (the wrapper must not break existing layouts).

Commit: `I5: viewer: mobility split view layout, settings and menu`.

### I6 — The mobility 3D view

Files: `app/mobility.ts` (3.5: context, renderer, camera, following, markers, title, read-out,
test hook), `main.ts` (call `renderMobility()` at the end of `render()`; markers), `pick/ground.ts`
only if `unprojectGround` has to move.
E2e additions to `mobility-view.spec.ts`:
1. After open, within 5 s: `scanIds.length == 1`, `nPoints > 0`, `nonBackgroundFrac > 0.01`.
2. Move the main view's target RT to the 30th frame's RT (use the existing camera test hooks):
   `scanIds` becomes `[29]` (SCAN row of that frame) within 5 s.
3. Frames summed ▸ 3: `scanIds.length == 3`, centred on the previous frame; Scans per slab ▸
   16: `slabs == ceil(100/16) == 7`; ▸ 1: `slabs == 100`.
4. Dragging in `#mobgl` rotates only the mobility camera (main camera pose unchanged).
5. Hovering `#mobgl` over the data shows text starting `m/z ` in `#mobreadout`.
6. Turning prefetch off and moving one frame: a request still completes (`pending` false
   afterwards).
7. Optional `@slow` test: if `viewer/public/fixtures/timstof_dia.lcms` exists (a copy of the
   I3 output; gitignored), open it, move through 5 frames, and record `lastFetchMs` and
   `lastBuildMs` (printed to the test log; no threshold). Skipped with a message otherwise.

Done when:
- `cd viewer && npm run build && npm test` — pass.
- `npx playwright test e2e/mobility-view.spec.ts` — pass.
- `npm run e2e:fast` — pass (background, timeout 90 min); if a spec fails, run it alone once
  before suspecting this change (docs/dev/tests.md).
- Screenshots saved to `testdata/out/mobility-*.png` for: right 50 %, bottom 30 %, 3 frames,
  16 scans per slab (for the user's manual check).

Commit: `I6: viewer: mobility 3D view following the main view`.

### I7 — Real-data timing, documentation, finish

Do:
1. Serve the built viewer with the real file (copy `testdata/out/timstof_dia.lcms` to
   `viewer/public/fixtures/timstof_dia.lcms`), run the `@slow` mobility test, record fetch and
   build times per frame in PROGRESS.md.
2. Documentation (same commit): `docs/format.md` (rows for MOBX, MOIM and META.mobility,
   linking to this plan's Part 1; no restating), `docs/cli.md` (building from `.d`,
   `--mobility`, `synth-mobility`, the `info` line), `docs/architecture.md` (`lcms-tims`
   crate; mobility worker; `app/mobility.ts`), `docs/dev/tests.md` (`small_mobility.lcms`,
   `timstof_dia.lcms`, `LCMS_TIMSTOF`), `docs/user/mobility-view.md` (new: what the view
   shows, the menu items, the `i` key, that 1/K0 uses timsrust's default conversion and is
   about 0.03 low on the measured run, that MS2 frames are not converted), `docs/user/menus.md`
   (Ion mobility submenu), `docs/README.md` (link the new page), `SETUP.md`
   (`LCMS_TIMSTOF`).
3. DECISIONS.md: one entry per 0.2 choice and any choice made during I1–I6.
4. Finish as AGENTS.md says: move `PLAN_MOBILITY.md` to `plans/`, move this plan's PROGRESS.md
   sections to `archive/progress-11-mobility.md`, add the row to the table at the top of
   PROGRESS.md, update AGENTS.md "Current work".

Done when:
- every check of I6 still passes (`cargo test --workspace`, clippy, fmt, `npm test`,
  `e2e/mobility-view.spec.ts`);
- `grep -rn "MOBX" docs/format.md` and `grep -rn "mobility" docs/user/menus.md` find the new
  text; `docs/user/mobility-view.md` exists and is linked from `docs/README.md`;
- PROGRESS.md summary: per stage pass / fail / not run, the commands run, real-data numbers
  (build time, memory, file sizes, fetch and build ms per frame).

Commit: `I7: mobility docs; PLAN_MOBILITY finished`.

---

## Manual checks for the user (after I6/I7)

Build and serve with the `bundle` skill, then open (WSL, the URL the skill prints, e.g.)
`http://localhost:5173/?url=fixtures/timstof_dia.lcms`:

1. The main landscape of the summed MS1 looks like a normal LC-MS landscape (peaks as ridges,
   not isolated spikes; if adjacent TOF bins do not join, the "profile" choice in 0.2 is wrong).
2. The mobility view on the right shows the frame at the screen centre: diagonal bands
   (charge states) in m/z × 1/K0; peaks span roughly 10–30 scans.
3. Panning the main view along RT updates the mobility view without blank frames; the RT
   marker line in the main view moves with it.
4. Position, size presets, divider drag, `i` key; settings survive a reload.
5. Frames summed 3/5/9 and scans per slab 1–16 behave sensibly and stay responsive.
6. Hovering the main view draws the m/z line in the mobility view; hovering the mobility
   view shows m/z, 1/K0 and intensity.

## Later (not in this plan): the accordion

If the split view is useful, a later plan can stretch MS1 frames into their mobility slabs
inside the main view, around the screen centre: a smooth window of about 5 frames whose
weights fall off at the edges; slab counts doubling (1, 2, 4 … scans) so each slab splits in
two smoothly; the RT axis outside the window shifted outward in the vertex shader; drag,
picking, annotations and the RT axis all mapped through the same stretch. It would reuse this
plan's format, worker, cache and `sumSlabs`.

## Hand-over prompt

```
Read AGENTS.md, then PLAN_MOBILITY.md. You are on branch `mobility`; stay on it. Carry out
stages I0–I7 in order, one at a time, autonomously. A stage is done only when every "Done
when" check passes with its output recorded in PROGRESS.md. Copy the code in
plans/mobility-supplied/ as the plan says; do not rewrite it. Commit each finished stage
locally with the message the plan gives; never push, never merge into main. Stop and report
if a stage is BLOCKED or a stop condition in the plan is met. Finish with the summary section
in PROGRESS.md.
```
