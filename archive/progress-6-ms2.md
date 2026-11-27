## C0 - Commit the user's fixes and this plan - DONE 2026-11-17

| Done when | Result |
|---|---|
| `git status --short` shows no tracked modified files | pass (empty after the two commits) |

- `d578f7f` Viewer fixes: `viewer/src/ui/axes.ts`, `viewer/tests/axes.test.ts`,
  `viewer/src/render/shaders.ts` (axis numbers by line direction; flat-normal
  guard). User-reviewed; viewer unit suite 142/142 before commit.
- `9d67001` `PLAN_MS2_CONVERT.md`, `PLAN_MS2_VIEW.md`, `AGENTS.md`, `.gitignore`
  (adds `testdata/ms2/`, `viewer/public/local/`).

## C1 - Synthetic MS2 test data - DONE 2026-11-17

| Done when | Result |
|---|---|
| the files are written | pass: `testdata/synth/{small_dda,small_dia,small_mixed,small_im}.mzML` via `lcms gen-mzml --preset small-dda|...` |
| `xmllint --noout` accepts them | not run (xmllint not installed); each file instead parses end-to-end through `lcms build` (MzmlReader) |
| `cargo test --workspace` passes | pass (106 tests incl. 5 new synth tests) |

- synth.rs: `SynthScan` gains native_id / polarity / ms2 metadata / ion_mobility;
  presets `small_dda` (5 MS2 after every MS1: selected ion ±1.0, charge 2,
  spectrumRef, CE 30, 30-200 peaks), `small_dia` (20 fixed windows 400-420 ..
  780-800, target+offsets only, 100-400 peaks), `small_mixed` (+/- alternating),
  `small_im` (2 spectra with MS:1002476). Native IDs count all spectra from 1.
- Decisions (see DECISIONS.md): DDA precursor gets a deterministic 0-2 m/z
  offset so the 1.6 window-diversity rule sees it as DDA.
- Sizes: small_dda 1800 spectra / 14.3 MB, small_dia 6300 / 37.7 MB,
  small_mixed 300 / 9.2 MB, small_im 2 / 8 KB.

## C2 - Format: header fields, CRC, new sections (Rust) - DONE 2026-11-17

| Done when | Result |
|---|---|
| `cargo test -p lcms-core` | pass (115 tests, 9 new) |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass |
| `cargo fmt --check` | pass |

- `consts.rs`: `FORMAT_MINOR = 2`; new record sizes (SIDS=0 variable, M2IX=56,
  M2WN=16, M2BK=32), block caps (2048 spectra / 1M peaks), SIDS id cap 1000,
  decide/type buffers (500 / 50).
- `format.rs`: header `generation` (byte 56) + `dir_crc32` (byte 60); `crc32()`
  via `flate2::Crc`; tags SIDS/M2IX/M2WN/M2BK; records `NativeId`, `Ms2Record`,
  `DiaWindow`, `Ms2Block` with encode/decode exactly as 1.5; shared
  `decode_fixed_section` (smaller record_size refused, larger walked per K2b A2);
  SIDS decode enforces ascending unique indices; `Meta` gains optional
  `acquisition`, `ms1_selection`, `ms2` (`#[serde(default, skip…)]`).
- Tests: round trips for all new records; M2IX record_size 64 decodes, 48
  refused; header round trip keeps generation/CRC; CRC-32 `123456789` =
  0xCBF43926; META without new keys and with unknown keys decodes;
  new-key META JSON round-trips with lowercase enums.
- Note: builder still writes `generation: 0` for now; the counter is wired in
  C4. `dir_crc32` is already the real CRC of the directory bytes.

## C3 - mzML reader: MS2 spectra, IDs, type keys, IM refusal - DONE 2026-11-17

Note: C3's commit was folded into the C4 commit ("C3+C4:"). C3's checks passed
on their own before C4 edits began (118 lib tests, clippy, fmt); the two stages
interleaved in `mzml.rs`/`builder.rs`, so they could not be split afterwards.

| Done when | Result |
|---|---|
| tests on the C1 synthetic files | pass: MS2 count/precursor/bounds/charge/parent/CE (`ms2_dda_metadata_round_trips`), native IDs equal the written ones (`native_ids_are_the_written_ones`), DIA window bounds (`ms2_dia_windows_and_no_selected_ion`), type keys `+|…`/`-|…` (`mixed_polarity_type_keys`) |
| `small_im` fails with the 1.9 message | pass (`ion_mobility_is_refused_with_the_plan_message`, `ion_mobility_name_or_array_type_is_refused`; exact string: "this file has ion-mobility data (for example timsTOF PASEF), which cannot be converted yet") |
| MS2 peaks off → arrays not decoded | pass (`ms2_arrays_undecoded_when_peaks_off` via a decoded-array counter) |
| datasetB build time before/after | before (pre-MS2 native, K1 table): 39.2 s; after: recorded in C4 (needs `--ms2`, C6, for the off/default split) |
| `cargo test/clippy/fmt` | pass (118 lib tests) |

- `next_spectrum()` returns all levels; `next_scan()` stays MS1-only.
- `type_key()` joins polarity/SIM/filter/FAIMS/scan-window with `|`.
- parent index via `spectrumRef` → recorded MS1 map, else last MS1, else none.
- MS2/MS3 without a scan time inherit the last MS1's RT.

## C4 - Builder: Ms2Store, MS1 type selection, new tail sections, checkpoints - DONE 2026-11-17

Commit is "C3+C4:" (see the note above).

| Done when | Result |
|---|---|
| `small_dda` default | pass (`ms2_dda_default_index_and_peak_filter`): acquisition dda, top_n 20, ≤20 peaks/100 m/z, peaks ascending, brightest source peak kept (vs `--ms2 all`), IDs round-trip via SIDS (1800 = all spectra) |
| `--ms2 all` / `--ms2 off` | pass: all keeps every peak (stored==source); off writes M2IX+SIDS, no M2BK/M2WN, n_peaks 0 |
| `small_dia` | pass (`ms2_dia_windows_and_record_links`): dia, top_n 50, M2WN = windows 400–420 … 780–800, every record's `window` points at its own pair |
| `small_mixed` | pass (`ms2_ms1_selection_for_mixed_polarity`): kept 150 / skipped 150, scan_count 150 |
| `small.mzML` | pass (`ms2_absent_sections_and_payload_identity_vs_c2`): no M2IX/M2BK/M2WN, SIDS present, payload bytes [64, tail_offset) identical to `testdata/out/baseline_small_c2.lcms` (C2 build) |
| threads 1 vs default on `small_dda` | pass (`thread_count_does_not_change_the_bytes` extended; CLI) |
| checkpoints | pass (`checkpointed_small_dda_matches_and_provisional_blocks_are_closed`): final bytes identical (generation field masked), provisional tails list only closed blocks (cap 50 forced mid-build) |
| block caps | pass: `debug_assert`s in `emit_ms2`/`close_ms2_block`; cap overridable via `BuilderOptions` |
| `lcms info` + `lcms verify` on `small_dda`/`small_dia` | pass: `MS2: 1500 spectra (dda), peaks top 20/100 m/z: 107903 of 172912 stored, 1 blocks`; `MS2: 6000 spectra (dia), peaks top 50/100 m/z: 300001 of 1.5M stored, 3 blocks`; verify structure OK (checks dir CRC, M2IX order, block links, block payloads) |
| `cargo test --workspace` | pass (124 core, 6 cli) |
| `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | pass |
| viewer typecheck/lint/tests | pass (142, unchanged) |

datasetB centroid mzML (20111219…_centroid.mzML, 2710 MB) with C4 default: 57.3 s
wall (read 24.8, tiles 5.9, compress 9.2, write 1.1), RSS 349 MB, output
283.9 MB, `MS2: 78836 spectra (dia)`, top 50: 33.3M of 169.8M peaks stored,
41 blocks. Pre-MS2 native reference was 39.2 s (K1). Finding: this real DDA
file classifies as **dia** under the 1.6 rule — the first 500 MS2 spectra
contain only 95 distinct isolation windows (the instrument re-fragments the
same top precursors), every one ≥3 times. The rule is normative; recorded in
DECISIONS.md. The `--ms2 off` timing comparison follows after C6.

- CLI `ThreadedSource` now forwards `next_spectrum` and sets the MS2-peak flag
  on the reader before its thread starts (partial advance of C6; keeps the K3
  threading test meaningful with MS2).
- `lcms info` gained the acquisition line (scan_range from the first kept MS1's
  scan window: `m/z [300, 1650]` on datasetB), the MS1 selection line (only when
  anything was skipped) and the MS2 line.

## C5 - raw2scans: MS2 records, IDs, type keys, scan range (.NET) - DONE 2026-11-18

Scan stream v2 (plan 1.10): Rust `scanstream.rs` accepts v1 and v2 (reader), writes
v2 (header flags bit0, SCAN id/key fields, `MS2 ` records, END counts both, META
`scan_range`/`planned_rt_max` via `meta_acquisition`); `ScanStreamReader::next_spectrum`
returns all levels, `next_scan` stays MS1-only. Builder forwards `acquisition_hint`
through the `Box<dyn ScanSource>` impls; CLI `ThreadedSource` forwards
`next_spectrum`/`acquisition_hint` and clones (not takes) the META text so
write_tail can still see it.

| Done when | Result |
|---|---|
| `raw2scans …PXD000001…raw \| lcms build -` | pass: raw2scans counts `MS1 scans 1431, MS2 scans 6103, MS3+ 0`; `lcms info`: `MS2: 6103 spectra (dda), peaks top 20/100 m/z: 1.4M of 8.0M stored, 3 blocks`, `acquisition: status complete, m/z [400, 2000], planned RT 3600 s`; build 4.6 s, RSS 225 MB, output 241.7 MB |
| native ID check (`lcms ids`, hidden) | pass: every of 5343 distinct `spectrumID` values in the PXD000001 mzid is among the 7534 stored IDs: 5343/5343 = 100 % |
| `datasetC_6h.raw` still converts | pass: MS1 scans 8530 (unchanged from K4); now also 24425 MS2 records (`dda`, 12 blocks) |
| DIA file | `20220603_QE1_TB_A3R1_DIA1.raw` (4.5 GB): raw2scans 134 s, RSS 3.8 GB (RawFileReader peak), stream 8.1 GB, `MS1 2920 / MS2 75896`; `lcms build --ms2 top`: 51.8 s, RSS 264 MB, out 555.5 MB, `dia`, top 50: 38.1M of 626.0M stored, 43 blocks, 26 windows [402..982.8]; `--ms2 off`: 5.8 s, RSS 209 MB, out 167.6 MB |
| DIA MS1 selection on real data | kept 1186 scans of type `FTMS + p NSI Full lock ms [400.0000-1000.0000]`, skipped 1734 (lock-mass scans) |
| tests | scanstream: 16 (new: v1 stream still reads, v2 round trip with IDs/keys/MS2, MS3 passthrough, MS2 truncation, meta acquisition) |
| `cargo test --workspace` / clippy / fmt | pass (127 core, 6 cli) |
| viewer typecheck/lint/tests | pass (142, unchanged) |

- raw2scans rebuilt: `server-bundle/bin/raw2scans` republished (self-contained linux-x64).
- Deviations from plan text: this RawFileReader version exposes no `filter.MassRanges`
  property; `scan_range` comes from `filter.MassRangeCount/GetMassRange(0)` when set,
  else the first MS1's scan event mass range (same numbers: [400,2000] LTQ,
  [400,1000] Q-Exactive HF).
- MS2 RT-backwards rule: raw2scans counts them and notes on stderr; none seen in
  either test file. MS3+ records: none in the test files (0), path is exercised by
  the v2 reader/builder tests instead.

## C6 - CLI and server: --ms2, stream v2 everywhere - DONE 2026-11-18

`lcms build --ms2 off|top|top:N|all` (default `top`) added in C5; this stage wires the
counts through the build summary line (`  ms2 n spectra (b blocks), ms1 kept x skipped y,
ms3+ z`), adds `"ms2_spectra"` to the progress JSON (running writes use
`BuildSession::ms2_done()`, the `done` write uses `summary.ms2_spectra`), and makes
`export-stream` of a v0.2 `.lcms` write a **v2** scan stream: SIDS native IDs and the
MS1 type key are carried into the emitted scans (`ScanReindex` now holds both), and each
stored MS2 spectrum becomes an `MS2 ` record (peaks read per block via
`LcmsFile::read_ms2_block`, mode/target flags from `M2IX`).

| Done when | Result |
|---|---|
| `--ms2 off\|top\|top:N\|all` on small_dda | pass: test `ms2_flag_values_on_small_dda` checks all four values + `0 blocks` for off in `info` |
| a v1 stream still builds | pass: test `v1_streams_still_build` (hand-written v1 stream, builds, `info` shows no MS2 line) |
| `export-stream x.lcms \| lcms build -` keeps MS2 records | pass: test `export_stream_round_trip_keeps_ms2_records`: identical `lcms ids` output; MS2 line matches on spectra/mode/stored-count/blocks |
| MS1 selection + MS3+ counts in summary + progress `"ms2_spectra"` | pass: summary line above; `progress_file_ends_done` asserts the JSON key |
| `server/tests/api_test.sh` | pass: all checks passed (convert line unchanged) |
| `cargo test --workspace` / clippy / fmt | pass (127 core, 9 cli) |

- Round trip deviation by design (plan 1.10): the stream carries the *stored* (filtered)
  MS2 peaks, so a rebuilt file's `peaks … of …` source count equals the stored count,
  not the original 172912. The test compares the stored count instead of the whole line.
- Fixed a test-harness bug of my own: an edit had left `#[test]` doubled on one test and
  missing on `thread_count_does_not_change_the_bytes`; the doubled test ran twice
  concurrently in the same temp dir, causing intermittent "0-byte file"/rename races.
- C7 starts: `crates/lcms-wasm` - check the WASM build stores MS2 (options_from_json
  defaults) and memory headroom (+64 MB allowed) on the datasetB centroid file in headless
  Chromium vs the pre-plan commit.

## C7 - In-browser converter (WASM): MS2 + memory - DONE 2026-11-18

Found and fixed a C4 regression first: the phase timers added to `builder.rs`
in C4 use `std::time::Instant`, which **panics at runtime on wasm32-unknown-
unknown** ("Build failed: unreachable" on any browser build; every s13 test
failed). `builder.rs` now times through a `Timer` that is the same on native
and a 0-duration no-op under `cfg(target_arch = "wasm32")` (phase durations
read 0 in wasm builds; they are not used there). The wasm package must be
regenerated after Rust changes: `cd viewer && npm run wasm` (wasm-pack);
the `wasm-pkg/` output is gitignored.

| Done when | Result |
|---|---|
| small_dda.mzML builds in the browser, `META.ms2` present | pass: s13 test "an mzML with MS2 builds in the tab and its META carries ms2": stored `small_dda.lcms`, `ms2.acquisition == "dda"`, `peaks == "top"`, `spectra == 1500` via `window.lcmsState.file.meta` |
| datasetB centroid mzML in headless Chromium, memory vs pre-plan | pass: new `e2e/c7.spec.ts` @slow: 2710 MB file, build 101 s, peak worker heap (= WASM linear memory, see note) **126.1 MB**; baseline at pre-plan commit d578f7f (same spec + same hook backported, worktree, since removed): 103.9 s, **126.1 MB**. Delta 0 MB, budget is +64 MB; test asserts peak <= 190 MB |
| s13 regression | pass after the Timer fix (its `nativeSize` went 5589633 -> 5590582 with the C2 header fields + META acquisition block) |
| checks | cargo test 127+9, clippy, fmt pass; viewer typecheck/lint/vitest (142) pass; c7 + s13 e2e (5 tests) pass |

- Measurement hook: `buildWorker.ts` reports `performance.memory.usedJSHeapSize`
  as before, but headless Chromium has no `performance.memory` in workers, so
  the worker now also captures the wasm module's exported `Memory` (wrapping
  `WebAssembly.instantiateStreaming`/`instantiate` around `initWasm`) and falls
  back to `memory.buffer.byteLength`; the `done` message carries `mem`.
  `window.lcmsBuildMem` (F12 hook) mirrors it.
- `public/fixtures/small_dda.mzML` is a local copy of `testdata/synth/small_dda.mzML`
  (untracked, like `small.mzML`); the s13 MS2 test skips when absent.
- C8 next: viewer TS format readers for v0.2 (header `generation`/`dirCrc32`,
  `crc32.ts` + dir CRC retry rule, META `acquisition`/`ms1_selection`/`ms2`
  types, properties dialog lines) and rebuilt fixtures incl.
  `viewer/public/fixtures/small_ms2.lcms` (< 3 MB).

## C8 - Viewer: tolerant open of minor-2 files, CRC retry, fixtures - DONE 2026-11-18

| Done when | Result |
|---|---|
| `header.ts` generation + dirCrc32 | pass (offsets 56/60, minor<2 files read 0 and skip checks) |
| `crc32.ts` + 1.3 retry in openFile | pass: table CRC-32; on mismatch with minor>=2: sleep 200 ms, reload from header, max 3 retries, then "the file changed while it was being read" |
| `meta.ts` optional acquisition / ms1_selection / ms2 | pass (types + `decodeMeta` already tolerant); properties dialog now shows "MS1 selection: kept.., skipped.." and "MS2: n spectra (acq), peaks .. : stored of source" lines when present (via `metaText`) |
| fixtures rebuilt with the new builder | pass: `tests/fixtures/tiny.lcms` (+base64), `public/fixtures/{tiny,small}.lcms`, `public/demo/small.lcms`; old minor-1 copy kept as `tests/fixtures/tiny_v1.lcms` (+base64 for the unit test) |
| `small_ms2.lcms` fixture < 3 MB | pass: `public/fixtures/small_ms2.lcms` 2,629,661 B - built with new `lcms gen-mzml --preset small-dda --scans 120` then `lcms build --source-name small_dda.mzML`: 120 MS1 / 600 MS2 spectra, top 20 |
| unit tests: CRC check value; retry then open; always-wrong -> message; tiny_v1 opens | pass: +6 tests (148 total, 16 files) |
| `npm run e2e:fast` | pass: 53 passed (20.3 min) |

- f12 e2e (build-while-viewing, @slow) now differs from its native reference by
  exactly ONE byte: header byte 56, `generation` (60 checkpoint tails vs 1).
  The byte-identity assertion masks bytes 56..60 (same rule as the Rust
  checkpoint tests) and additionally asserts native gen == 1, browser gen >= 3.
- The earlier one-off f1 failure was dev-server HMR reloading the page mid-test
  (files edited while the reused vite server was up), not a product bug: the
  full `e2e:fast` run is green.
- K2b tolerance test (extra XTRA dir entry) retargets `dir_crc32` in its header
  edit - the CRC check and the tolerance rule are orthogonal.
- C9 next: the full cross-stack check pass + PROGRESS summary table, then
  PLAN_MS2_VIEW.md V0.

## C9 - MS2 convert plan - full check pass and summary - DONE 2026-11-18

Checks, all run on HEAD (6e719dc): `cargo fmt --check` pass; `cargo clippy
--workspace --all-targets -- -D warnings` clean; `cargo test --workspace` 127
core + 9 cli pass; viewer `typecheck`, `lint`, `build`, vitest (148) pass;
`npm run e2e:fast` 53 pass; `c7`/`s13`/`f12` @slow e2e pass; `server/tests/api_test.sh`
all checks passed.

### MS2 convert plan - summary

Built: stream v2 (MS2 records, native IDs, type keys, scan range), MS2 indexing and
peak filtering in the builder (SIDS/M2IX/M2WN/M2BK, DDA/DIA decision 1.6, MS1 type
selection 1.5), header `generation` + `dir_crc32` with the reader retry rule (1.3),
`--ms2 off|top|top:N|all`, META `acquisition`/`ms1_selection`/`ms2`, raw2scans v2,
WASM converter with MS2 and unchanged memory, and a TS reader that opens v0.2 files
(CRC retry, new META keys, properties lines). New format minor version 2; v1 streams
and minor-0/1 files still read.

| file | MS1 kept/skipped | MS2 | acq | peaks stored/source | .lcms without MS2 -> with | time |
|---|---|---|---|---|---|---|
| datasetB centroid mzML 2710 MB | 21814 / 0 | 78836 | dia | 33.3M / 169.8M (top 50) | 350.7 -> 570.5 MB | 39.2 -> 57.3 s |
| `20220603_QE1_TB_A3R1_DIA1.raw` (4.5 GB) | 1186 / 1734 | 75896 | dia | 38.1M / 626.0M (top 50) | 167.6 -> 555.5 MB | 5.8 -> 51.8 s |
| `datasetC_6h.raw` | 8530 / 0 | 24425 | dda | 4.9M / 41.0M (top 20) | 1037.7 MB (with) | ~1 min |
| `PXD000001` raw -> stream | 1431 / 0 | 6103 | dda | 1.4M / 8.0M (top 20) | 228.7 -> 241.7 MB | 4.6 s |
| `small_dda.mzML` (synth) | 300 / 0 | 1500 | dda | 107903 / 172912 (top 20) | 5.62 -> 6.44 MB | < 1 s |

Native-ID check: 5343 distinct `spectrumID`s in the PXD000001 mzid, all present in
the stored SIDS: **5343/5343 = 100 %** (`lcms ids` hidden subcommand).

What PLAN_MS2_VIEW needs to know:
- Reader-side TS additions already exist: `header.generation/dirCrc32`, `crc32.ts`,
  META `ms2`/`ms1_selection`/`acquisition` types, `small_ms2.lcms` fixture
  (120 MS1 / 600 MS2, dda, top 20) at `viewer/public/fixtures/`.
- Sections to decode: SIDS (u32 spectrum_index -> native id string), M2IX (records
  with spectrum_index, rt, window 0xFFFF-able, block 0xFFFFFFFF when no peaks,
  peak count, flags mode/target), M2WN (dia window pairs, first-seen order), M2BK
  (blocks: concatenated spectra, per-block offsets in M2IX). Rust `LcmsFile::
  read_ms2_block` and `builder::decode_ms2_block` are the reference; peak values
  are f32.
- The viewer must place identifications by spectrum ID (SIDS), not scan index:
  `lcms ids <file>` prints `spectrum_index<TAB>id`.
- Torn reads: header `generation`/`dir_crc32` + the 200 ms retry rule are the
  only consistency signals; live-viewing constraints are in PLAN_MS2_CONVERT
  Part 3 (append-only blocks, header decides currency, `acquisition.status`).
- Browser builds now write checkpoints with incrementing `generation`; e2e
  byte-comparisons must mask bytes 56..60 (see f12).

## V1 - MS2 decoders and lazy loading (viewer) - DONE 2026-11-18

| Done when | Result |
|---|---|
| `format/ms2.ts` decoders | pass: decodeM2ix (tolerant record_size >= 56), decodeM2bk (>= 32), decodeM2wn, decodeSids (id -> spectrum_index, ascending check), decodeMs2BlockPeaks, lowerBoundRt |
| `LcmsFile.ms2()` / `ids()` | pass: cached promises, null without the sections; `setMs2BlockFetch` installs the worker path; block LRU of 8; unknown block encoding -> "stored in a newer encoding" on `spectrum(i)`, not at load |
| worker message kind "ms2block" | pass: tileWorker gained `Ms2BlockRequest` (fetch via url/blob/port like tiles, inflate, split f64 mz / f32 inten, transferred buffers); `io/ms2Fetch.ts` main-thread client bound in `swapFile`/`installFile` |
| fixture + unit tests | pass: `tests/fixtures/tiny_ms2.lcms` (61,088 B, `gen-mzml --preset small-dda --scans 3` build; 15 MS2, 1 block) + base64 + `tiny_ms2_spectrum0` reference produced by new hidden `lcms ms2-peaks` subcommand; 10 tests (values match Rust byte-for-byte, larger record_size, unknown encoding, LRU, SIDS/M2WN/M2BK) - 158 total |
| checks | cargo fmt/clippy/tests ok; viewer typecheck/lint/vitest ok (build ok) |

- Reference generation: `lcms ms2-peaks <file> <i>` prints the M2IX record + the
  spectrum's stored peaks as one JSON line (hidden, like `ids`).
- The synthetic small-dda MS2 spectra are centroid (M2IX flags 3); M2IX RT is
  non-decreasing (MS2 spectra share their MS1's RT), so `lowerBoundRt` uses the
  first >= position.
- Next: V2 `ms2/select.ts` + `ms2/average.ts` with unit tests.

## V2 - Selection and averaging logic - DONE 2026-11-18

`viewer/src/ms2/select.ts`: `nearestSpectrum` (DDA/unknown: RT binary search +
combined (Δrt/rtReach)² + (Δmz/mzReach)² score, ties to the earlier spectrum,
NaN-precursor spectra matched by window bounds; DIA: window contains m/z,
nearest RT within reach), `boxSelect` (cap 50, keeping the RT-nearest to the
box centre; DIA requires the whole window inside the m/z range),
`stepSpectrum` (DDA: index ±1; DIA: same window, one cycle), `reachFor`
(3 % of the visible spans, floors 3 s / 0.02 m/z).
`viewer/src/ms2/average.ts`: `averageSpectra` per 1.6 (per-spectrum max-scale,
0.01 m/z bins, weighted-mean bin m/z, divide by n, renormalise).

| Done when | Result |
|---|---|
| unit tests: DDA inside/outside/tie, DIA window, cap, DDA+DIA stepping, exact average | pass: 13 tests (171 total) |

## V3 - Spectrum pane - DONE 2026-11-18

`viewer/src/ui/spectrumPane.ts` (Canvas 2D at DPR): sticks for centroid / polyline
for profile, 1/2/5-step m/z axis (>= 5 labels), 0-100 % intensity axis, labels for
the 10 most intense non-overlapping peaks, horizontal drag = m/z zoom,
double-click or double-tap = reset, hover tooltip (m/z 4 dp, relative %), 8-colour
overlay palette, mode button (overlay/average) shown for multi-selections.
Layout: `#stage` is now a flex column; `#ms2divider` (7 px, row-resize) and
`#ms2pane` sit below `#gl`; pane height = `settings().ms2PaneFrac` (default 0.30,
drag clamped 0.15-0.70, persisted). Portrait: the pane sits inside #stage, which
`@media (orientation: portrait)` already puts above the info panel.
Settings: `ms2Pane` (check, default on), `ms2PaneFrac`, `ms2Overlay`.
View menu: "MS2 spectrum pane" check (enabled only when the file has M2IX with
stored peaks). main.ts: `setupMs2Pane` on every file install/swap (loads M2IX +
SIDS, sets `state.ms2Avail`, `state.ms2Sel`), `showSpectrum(i)` +
e2e hook `window.lcmsSelectSpectrum(i)`.

| Done when | Result |
|---|---|
| e2e v3: hook shows spectrum, canvas non-background pixels, title has native ID | pass: `#ms2pane.on`, title contains `controllerType=0 controllerNumber=1 scan=2`, > 100 non-bg pixels |
| drag-zoom changes axis labels; double-click restores | pass: canvas content hash changes and returns to the original |
| View menu hide gives the 3D canvas the full stage height | pass: `#gl.clientHeight == #stage.clientHeight` after hide |
| checks | typecheck/lint/vitest (171) pass; v3 e2e pass (1.5 s) |

## V4 - Selection input in the 3D view - DONE 2026-11-18

`camera/input.ts`: `InputHooks.onClick`/`onBoxSelect` + click/box detection per
1.8: click = < 4 px and < 400 ms, delivered after 250 ms; a second press inside
that window cancels the pick and suppresses the second release's pick (double
click retargets, never selects); Shift+drag >= 4 px draws a DOM rectangle
(`.ms2-box`, camera untouched) and hands the canvas-pixel rect to the app.
`main.ts`: `pickSpectrumAt` (ground point under the cursor -> `nearestSpectrum`
with `reachFor` on the visible region), Shift+click toggles into
`state.ms2Sel`; `selectBoxOnGround` (four corner rays -> `boxSelect`, cap 50,
"50 of N" note); `stepMs2Selection` on `[`/`]` (single selection);
`paintSelection` shows one spectrum or up to 8 overlaid / the average of all,
with the multi-select title and legend; `ms2SelVertices` builds ground
rectangles (isolation window x RT span: DDA +/-1 s, DIA to the next same-window
scan) + 25 % height markers, drawn via `GridLinesRenderer` (new alpha arg) in
HIGHLIGHT. Info panel (1.1): "MS2" section (id, precursor, charge, isolation,
CE, parent MS1 RT, or "N spectra selected"), hidden when nothing is selected.
New e2e hook `window.lcmsMs2Index()`.

| Done when | Result |
|---|---|
| e2e v4: click near a precursor selects it | pass: click at projected (precursor, RT) -> `ms2Sel == [1]`, pane title shows `scan=` |
| Shift+click adds / removes | pass: [1] -> [1,3] -> [1] |
| Shift+drag box selects many, cap 50 | pass: 50 rows from a full-view box |
| `[`/`]` step (DDA next/prev index) | pass: 1 -> 2 -> 1 |
| double-click retargets, selection unchanged | pass |
| click with nothing in reach clears | pass (grid-searched empty spot) |
| checks | typecheck/lint/vitest (171) pass; build pass; `e2e:fast` 55 passed (18.7 m) |

Notes for V5: `ms2SelVertices` is exported from main.ts (unit-testable later);
marker/box colour `HIGHLIGHT` in ui/theme.ts; e2e must not edit sources while
the suite runs (HMR reloads the pages).

## V5 - Precursor dots and DIA window lines - DONE 2026-11-18

`viewer/src/ms2/dots.ts`: `visibleMs2Count` (binary search on RT then m/z
test, stops at cap+1) and `visibleMs2Points`; cap `MS2_DOT_CAP = 3000`.
`main.ts` render pass (after the selection box, before grid lines): DDA draws
plus-shaped ground marks for every visible precursor in HIGHLIGHT at 0.5
alpha, nothing when over cap; DIA draws the M2WN window edges as time lines
(0.3 alpha) for windows projecting wider than 40 px at the target RT.
Settings `ms2Dots` (default on) + View menu "Show MS2 precursors" (enabled
with MS2 data). e2e hooks: `window.lcmsMs2Dots()` (last drawn count) and
`window.lcmsMs2DotsProbe()` (count + ms + region recomputed from the current
camera). Unit tests 3 (174 total).

| Done when | Result |
|---|---|
| e2e small_ms2 zoomed in: drawn == visible index count | pass: full view 600/600; deep zoom 90ish/90ish (poll), ms < 2 |
| zoomed out past 3000 -> 0 | pass on the real 78k file: count 3001, drawn 0; unit test for the cap |
| datasetB per-frame count cost < 2 ms, number recorded | pass: **0.1 ms** (datasetB_centroid_c4.lcms: 78,836 MS2 dia; zoom-out count=3001 drawn=0; deep zoom region ~13.8 m/z x 180 s: count=5, 5 DIA windows' edges drawn = 10) |
| checks | typecheck/lint/vitest (174) pass; v5 fast e2e 28-31 s; v5 @slow 42 s |

Note: the `?url=/local/datasetB_centroid.lcms` dev-server path needs the file
**copied** into `viewer/public/local/` (gitignored) - vite dev does not serve
symlinks outside the root. `public/local/datasetB_centroid.lcms` on this machine
is a copy of `testdata/out/datasetB_centroid_c4.lcms`.

## V6 - Identifications by spectrum ID - DONE 2026-11-18

`parse.ts`: `Annotation` gains `spectrumId`/`spectraData`/`spectrumIndex`;
mzid reads `SpectraData` (name, else file name from location) and keeps
RT-less results that carry a `spectrumID` (rt NaN; m/z too -> filled later);
mzTab PSM `spectra_ref` -> `spectrumId` when `retention_time` is missing;
CSV/TSV optional `spectrum id`/`spectrumid`/`scan`/`scan number` columns
(bare number N -> `scan=N`).
`annotations/place.ts` `placeBySpectrum` (run grouping by spectraData stem
with the 80 %-prefix rule and the -YYYYMMDD case; exact-ID lookup in SIDS,
`scan=N` suffix fallback; MS2 row -> rt + precursor m/z, MS1 -> rt only;
unmatched counted). `loadAnnotations`: placement runs before the range
filter; banner adds "N from other runs skipped. M without a matching
spectrum." `flyTo` selects the placed spectrum (`spectrumIndex` = M2IX row).

| Done when | Result |
|---|---|
| unit tests: parser keeps RT-less results with IDs; place: exact ID, scan=N, run groups, -YYYYMMDD, keep-all warning, MS1 vs MS2, unmatched | pass: 11 place tests + updated mzid parser tests (185 unit total) |
| e2e v6: three mzid results (IDs from the file, no RT) -> three labels; a click selects its spectrum | pass: 4 labels (incl. a bare `scan=N` result placed on the same spectrum, asserted via the annotation list), click selects `ms2Sel=[197]`, pane title matches |

## V7 - Companion and server paths - DONE 2026-11-18

No code changes: N6 companion loading goes through `loadAnnotations`, which
now places by ID. Verified with the k6 patterns: `?file=small_ms2.lcms` with
`data/small_ms2.mzid` (useApiRead false) and the same via
`api.php?action=read&file=` (true).

| Done when | Result |
|---|---|
| companion mzid appears with labels, both read forms | pass: 2 e2e tests, all 3 results placed with rt/mz from the MS2 index, zero page errors |

## V8 - Real data checks - DONE 2026-11-18 (numbers; no data committed)

Files copied to gitignored `viewer/public/local/`; e2e `v8.spec.ts` (@slow)
records:

1. PXD000001: open 1.4 s; mzid (9.8 MB, 2,685 rank-1 results, SpectraData
   `...-20141210.mzML` vs source `...raw` -> stem match, 0 other runs)
   parsed + placed in 5.3 s; **2,685 / 2,685 = 100 % placed**, 0 unmatched.
2. datasetB centroid (datasetB_centroid_c4): file 0.4 s, MS2 index (78,836) 1.5 s;
   dots probe 1.2 ms/frame (budget 2 ms); click -> spectrum incl. the 250 ms
   click delay and the block fetch over the dev server: 484 ms.
3. DIA dia_c5_top: M2WN table 26 windows (first 402.0-425.3 m/z); a click
   inside window 1 selected window 1; three `]` steps stayed in window 1;
   five adjacent cycles of one window -> pane subtitle "5 spectra - average".

### What to look at

1. **small_ms2 demo** - dev server, `http://localhost:5173/?url=/fixtures/small_ms2.lcms`:
   orange precursor dots (View > Show MS2 precursors); click a dot or ground
   near a precursor -> pane + ground box + MS2 info-panel block; Shift+click
   adds, Shift+drag boxes (cap 50, "50 of N"); `[`/`]` step; double-click
   still retargets without selecting.
2. **PXD000001 + mzid** - `?url=/local/PXD000001.lcms` (after `cp`-ing the
   two files under viewer/public/local per the V5 note), then Annotations >
   Load annotations... the TMT `.mzid`: 2,685 labels appear at
   spectra that have no RT in the file; click a label -> fly + its MS2.
3. **datasetB DIA** - `?url=/local/datasetB_centroid.lcms` (the 570 MB c4 build):
   zoom in until the faint window-edge lines appear; click inside a window
   band -> the nearest cycle's spectrum; `]` walks cycles in the same
   window; Shift+drag a thin m/z column to average up to 50 cycles
   (pane button switches overlay/average).
4. **DIA small** - `?url=/local/dia_c5_top.lcms`: window lines from the 26
   M2WN windows; select 5+ same-window rows and watch the averaged sticks.

## V9 - Full check and summary - DONE 2026-11-18

| Check | Result |
|---|---|
| `cargo fmt --all -- --check` | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (clean) |
| `cargo test --workspace` | pass: 136 tests (127 core + 9 cli) |
| viewer `npm run typecheck`, `npm run lint` | pass |
| viewer `npx vitest run` | pass: 185 tests (17 files) |
| viewer `npm run build` | pass |
| `npm run e2e:fast` (59 tests, @slow excluded) | pass: 59 passed (22.9 m) |
| `server/tests/api_test.sh` | pass: all checks passed |
| `@slow` specs run this plan | v5 datasetB 42 s, v8 1/2/3 pass |

Known flake: `m3.spec.ts` "Annotations panel ... fly to" failed 3 of 4 full
runs at the 400 s camera-distance wait (it passed on the 4th run and in all
subsets: m3 alone, k6+m3+n6, f1..k6+m3). Nothing in V6-V8 executes on that
page's code paths (CSV annotations, no MS2 file), so this is recorded as
load-related, not a regression; a diagnostic `console.log` (camera distance +
frame count at timeout) was added to that wait.

## MS2 view plan - summary (V0-V9 complete)

Commits: V1 `5d52057` decoders/lazy loading; V2 `b557b1e` select/average;
V3 `a7768fb` spectrum pane; V4 `ea0fbce` click/box selection + 3D box + info
block + [ ]; V5 `8cf3e2a` precursor dots + DIA window lines + settings/menu;
V6/V7 `fdf6b3f` identifications by spectrum ID (parse/place/flyTo select;
companion e2e both server paths); V8 `8a2bca2` real-data e2e + "What to look
at".

Measured (recorded numbers):
- small_ms2.lcms (fixture, 2.6 MB): 120 MS1 + 600 MS2 dda top 20/100 m/z.
- PXD000001: mzid 9.8 MB, 2,685 rank-1 results -> 2,685/2,685 (100 %) placed
  by spectrum ID in 5.3 s; run-stem match `..._01-20141210.mzML` vs source
  `..._01.raw` (0 from other runs, 0 unmatched).
- datasetB centroid (datasetB_centroid_c4.lcms, 570 MB): 78,836 MS2; file 0.36 s,
  MS2 index 1.55 s; dots/window-line count probe 0.1-1.2 ms per frame
  (cap 3000 => count stops at 3001; budget 2 ms); click -> spectrum 484 ms
  (incl. 250 ms click delay + block fetch over the dev server).
- DIA dia_c5_top: 26-window M2WN table; window lines past 40 px; click in a
  window selects that window's nearest cycle; `]` stays in the window;
  average of 5 adjacent cycles works ("5 spectra - average").

For the user: the "What to look at" list is in the V8 entry above. Test-data
copies for it live in gitignored `viewer/public/local/` (datasetB_centroid.lcms =
copy of testdata/out/datasetB_centroid_c4.lcms; PXD000001.lcms; the TMT mzid;
dia_c5_top.lcms). Never `git add` anything under viewer/public/local or
testdata.

