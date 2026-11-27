# PLAN_MS2_CONVERT — MS2 data, spectrum IDs and safe re-reading in `.lcms` (stages C0–C9)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply: stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end.

**Unsupervised overnight run (user instruction, 2026-11-17):** commit each stage when its
checks pass, without waiting for review. When C9 is done, go straight on to
`PLAN_MS2_VIEW.md` (V0–V9). Never `git add -A` / `git add .` (add files by name). Never
commit anything under `RawFileReader/` or `testdata/`.

The code for this plan is NOT supplied. Every format, interface and command is fixed below;
write the code to match. Where something is not covered, choose the simplest thing that
fits, and record it in `DECISIONS.md` and `PROGRESS.md`.

## Part 1 — Design (decisions are final)

### 1.1 What is being added, and why

1. **MS2 spectra are stored in the `.lcms` file** as optional sections, so one file holds
   everything the viewer needs. The viewer (next plan) shows a fragment spectrum when the
   user clicks near a fragmented precursor, and links identifications to their spectra.
2. **Every stored spectrum keeps its native ID** (`controllerType=0 controllerNumber=1
   scan=1234` for Thermo, whatever the mzML `id` attribute says otherwise). Identification
   files (mzid) refer to spectra by this ID and often carry no retention time.
3. **MS1 scans of one type only.** A run that mixes MS1 scan types (polarity switching, FAIMS
   compensation voltages, SIM windows, several scan ranges) is currently drawn as one
   surface, which is wrong. The builder keeps one type and reports the rest.
4. **Ion-mobility data is refused** with a clear message (timsTOF PASEF, Waters TWIMS etc.).
5. **A reader can detect a torn read.** A header generation counter and a directory CRC let
   a viewer that re-reads a file while it is being written (now: checkpoints in the browser;
   later: live acquisition from a `.raw` file still being acquired) notice that the index it
   read was replaced half way, and retry.
6. **Acquisition details in META** (instrument scan range, planned run length, status) so a
   later live view can fix its axes before the data arrives.

MS1 handling is otherwise unchanged: MS1 values stay exact (no lossy encoding), tiles and the
tile tree are untouched, files without MS2 are byte-identical to today's except for the
header fields and META keys below.

### 1.2 Format version

`FORMAT_MINOR` becomes **2**. Readers already accept any minor version (K2b), and ignore
unknown directory tags and unknown META keys. A minor-2 reader must still open minor-0/1
files (no MS2, no generation/CRC: skip those checks).

### 1.3 Header: generation and directory CRC (bytes 56..64, previously reserved)

| offset | type | field |
|---|---|---|
| 56 | u32 | `generation`: 1 for the first tail written, +1 for every later tail (each checkpoint, then the final one) |
| 60 | u32 | `dir_crc32`: CRC-32 (IEEE 802.3, the zlib `crc32`) of the directory bytes |

The builder writes the tail, then the directory, then the header last (as now). A reader:
read the header; read the directory; if `minor_version >= 2` and the CRC of the directory
bytes differs from `dir_crc32`, wait 200 ms and start again from the header, at most 3
times; then fail with "the file changed while it was being read". Old files (minor < 2):
no check. Rust: `flate2::Crc` (flate2 is already a dependency). TypeScript: a 256-entry table
CRC-32 in `viewer/src/format/crc32.ts` (no new dependency), with a unit test against the
standard check value: CRC-32 of the ASCII bytes `123456789` is `0xCBF43926`.

### 1.4 META additions (all optional keys; absent in old files)

```json
"acquisition": {
  "status": "complete",              // "complete" now; "acquiring" is reserved for live viewing
  "scan_range": [350.0, 1800.0],     // instrument MS1 scan window, m/z; null if unknown
  "planned_rt_max": 7200.0           // seconds; null if unknown
},
"ms1_selection": {
  "key": "FTMS + p NSI Full ms [350.0000-1800.0000]",
  "kept": 8530,
  "skipped": 0,
  "others": { "FTMS - p NSI Full ms [350.0000-1800.0000]": 8529 }   // at most 10 entries
},
"ms2": {
  "acquisition": "dda",              // "dda" | "dia" | "unknown"
  "peaks": "top",                    // "top" | "all" | "off"
  "top_n": 20,                       // per 100 m/z window; null unless peaks == "top"
  "window_mz": 100.0,
  "spectra": 78836,                  // MS2 spectra in the index
  "peaks_source": 170000000,         // peaks before filtering
  "peaks_stored": 12000000
}
```

`scan_range`: mzML: `MS:1000501` (scan window lower limit) and `MS:1000500` (upper limit)
of the first kept MS1 scan; raw2scans: from the first MS1 scan's filter mass range (see
C5). `planned_rt_max`: raw2scans only, `RunHeaderEx.ExpectedRunTime` (minutes) × 60; null
when 0 or absent; mzML: null.

### 1.5 New sections

All new sections are in the tail (written by `write_tail`, so checkpoints include them),
zlib-compressed (`ENCODING_ZLIB`), little-endian, and start with `u32 count, u32 record_size`
so later versions can append fields (readers step by the stored `record_size` and read only
the fields they know, as K2b rule A2).

**`SIDS` — native spectrum IDs, one per stored spectrum (MS1 kept and every MS2 in `M2IX`).**

```
u32 count, u32 record_size = 0 (variable-length records)
count x { u32 spectrum_index, u16 byte_length, byte_length bytes UTF-8 }
```

Sorted by `spectrum_index` (ascending, unique). IDs longer than 1000 bytes are cut to 1000.
`spectrum_index` is the source position already used by `SCAN` records (mzML: 0-based
position in the spectrum list; raw2scans: `scan_number - first_scan`).

**`M2IX` — MS2 index, one record per MS2 spectrum, in source order (ascending RT).**
`record_size = 56`:

| off | type | field |
|---|---|---|
| 0 | f64 | `rt` (seconds) |
| 8 | f64 | `precursor_mz`: selected ion m/z; else the isolation target; NaN if neither |
| 16 | f32 | `iso_lo`: isolation window lower bound, absolute m/z (NaN if unknown) |
| 20 | f32 | `iso_hi`: upper bound, absolute m/z (NaN if unknown) |
| 24 | u32 | `spectrum_index` |
| 28 | u32 | `parent_index`: spectrum_index of the precursor MS1 scan, `0xFFFFFFFF` unknown |
| 32 | u16 | `window`: index into `M2WN`, `0xFFFF` = none (DDA, or not a table window) |
| 34 | u8 | `charge` (0 = unknown) |
| 35 | u8 | `flags`: bit0 centroid; bit1 peaks stored; bit2 precursor_mz is the isolation target (no selected ion) |
| 36 | u32 | `block`: index into `M2BK`; `0xFFFFFFFF` when no peaks are stored |
| 40 | u32 | `first_peak`: first peak of this spectrum inside its block |
| 44 | u32 | `n_peaks`: peaks stored |
| 48 | f32 | `collision_energy` (NaN unknown) |
| 52 | f32 | `precursor_intensity` (NaN unknown) |

Isolation bounds: mzML `MS:1000827` target with `MS:1000828` lower / `MS:1000829` upper
offsets → `target - lower`, `target + upper`. Missing offsets: NaN.

**`M2WN` — DIA window table (only when `ms2.acquisition == "dia"`).**
`record_size = 16`: `f64 lo, f64 hi` (absolute m/z), sorted by `lo`.

**`M2BK` — MS2 peak block table.** `record_size = 32`:

| off | type | field |
|---|---|---|
| 0 | u64 | `offset` of the block payload in the file |
| 8 | u32 | `length` (bytes in the file) |
| 12 | u32 | `raw_length` (bytes after decoding) |
| 16 | u32 | `first_spectrum` (index into `M2IX`) |
| 20 | u32 | `spectrum_count` |
| 24 | u32 | `peak_count` |
| 28 | u8 | `encoding`: 1 = zlib of [`peak_count` × f64 m/z, then `peak_count` × f32 intensity] |
| 29 | 3 bytes | zero |

A **peak block** holds consecutive MS2 spectra (in `M2IX` order). Within a spectrum the
peaks are ascending m/z. Blocks live in the payload area, interleaved with tile payloads,
written as soon as they fill: a block is closed when it reaches **2048 spectra or 1,000,000
peaks**, whichever comes first, and the last open block is closed in `finish()`. The rule
depends only on the input, so the output stays byte-identical at any thread count (K3).
A checkpoint tail lists only closed blocks; spectra of the open block have `block =
0xFFFFFFFF` and bit1 clear in the provisional `M2IX`.

### 1.6 DDA or DIA

Decided from the first 500 MS2 spectra that have isolation bounds (the builder buffers them
before writing any peak block; they are small): round `iso_lo`/`iso_hi` to 0.01 m/z; let `w`
be the number of distinct (lo, hi) pairs. **DIA** when `w <= 1000` and every pair occurs at
least 3 times, or when `500 / w >= 5`; else **DDA**. No isolation bounds at all → "unknown"
(treated as DDA for the default). For DIA, the window table is the distinct pairs of the
WHOLE run (collect all pairs during the build, keep the ones that occur at least 3 times,
cap 4096); each `M2IX.window` is the index of its pair, or 0xFFFF.

### 1.7 Peak filtering (`--ms2`)

- `--ms2 top` (default): keep the `N` most intense peaks in each 100 m/z window
  (`floor(mz / 100)`), `N = 20` for DDA and unknown, `N = 50` for DIA. Output in m/z order.
  Ties: the lower m/z wins.
- `--ms2 top:N`: the same with a fixed `N` (1..10000).
- `--ms2 all`: every peak, except exact zeros.
- `--ms2 off`: `M2IX` and `SIDS` are still written (they are small and let identifications be
  placed), but no peaks: no `M2BK`, no blocks, every `block = 0xFFFFFFFF`.

Profile MS2 spectra are filtered the same way (no centroiding); `flags` bit0 records the mode
so the viewer can draw a line instead of sticks. Zero-intensity peaks are dropped in every
mode. The setting is recorded in `META.ms2`.

The in-browser converter (WASM) uses the default (`top`). It must not hold MS2 peaks in
memory beyond the open block (C7 measures this).

### 1.8 MS1 scan type selection

Each MS1 scan gets a **type key**, a string built from what the source says:

- raw2scans: the scan filter string (`filter.ToString()`, e.g.
  `FTMS + p NSI Full ms [350.0000-1800.0000]`; FAIMS shows as `cv=-45.00` inside it).
- mzML: join with `|` whichever are present: `+`/`-` from polarity (`MS:1000130` positive,
  `MS:1000129` negative); `SIM` when `MS:1000582` (selected ion monitoring spectrum) is
  present; the filter string `MS:1000512`; FAIMS CV `MS:1001581` (value); the scan window
  `lo-hi` (`MS:1000501`, `MS:1000500`, two decimals). Missing everything → "".

The builder buffers the first **50** MS1 scans, picks the most common key (the first seen
wins a tie), and from then on builds only MS1 scans with that key. Others are counted per
key in `META.ms1_selection`. When every scan has the same key (the usual case) nothing
changes. `lcms build` prints one line when scans are skipped:
`MS1: kept 8530 scans of type "...", skipped 8529 of 1 other type(s)`.

### 1.9 Ion mobility is refused

mzML: any spectrum carrying `MS:1002476` (ion mobility drift time), `MS:1002815` (inverse
reduced ion mobility), or a binaryDataArray whose array type is one of `MS:1002816`,
`MS:1003006`, `MS:1003007`, `MS:1003008`, `MS:1002893`, or any cvParam whose `name` contains
`ion mobility` (case-insensitive) → stop the build with
`this file has ion-mobility data (for example timsTOF PASEF), which cannot be converted yet`.
FAIMS (`MS:1001581`) is NOT ion mobility here; it is part of the MS1 type key.

### 1.10 Scan stream version 2 (PLAN_SERVER 1.4 extended)

Writers produce version 2; readers accept 1 and 2. Header unchanged except `version = 2`
and `flags` bit0 = "the stream contains MS2 records".

- `SCAN` record, v2: the v1 fields, then `u32 id_len`, `id_len` bytes (native ID, UTF-8),
  then `u32 key_len`, `key_len` bytes (MS1 type key, UTF-8).
- New `MS2 ` record (tag bytes `M S 2 space`): `u32 spectrum_index, f64 rt_seconds, u32 mode
  (0 profile, 1 centroid), f64 precursor_mz (NaN), f32 iso_lo (NaN), f32 iso_hi (NaN),
  u32 parent_index (0xFFFFFFFF), u8 charge, u8 ms_level, u16 zero, f32 collision_energy (NaN),
  f32 precursor_intensity (NaN), u32 id_len, id bytes, u32 n, n × f64 mz, n × f32 intensity`.
  MS3 and higher (`ms_level > 2`) are written by raw2scans but ignored by the builder (count
  them in the summary).
- `META` record (stream metadata JSON) may now carry `"scan_range": [lo, hi]` and
  `"planned_rt_max": seconds`; the builder copies them into `META.acquisition`.
- `END` record: `scan_count` counts SCAN and MS2 records together.
- `expected_scans` in the header: MS1 + MS2 records (progress).

`lcms export-stream` writes v2. `export-stream` of a `.lcms` (re-index, K2b) writes the
stored MS2 spectra as MS2 records (with their stored, possibly filtered, peaks) and the
stored native IDs; MS1 type keys are the stored `ms1_selection.key`.

### 1.11 Where it goes in the code (Rust)

- `mzml.rs`: `Scan` gains `ms_level: u8`, `native_id: String`, `type_key: String`, and
  `ms2: Option<Ms2Info>` (`precursor_mz, iso_lo, iso_hi, parent_index, charge,
  collision_energy, precursor_intensity`). The reader returns MS2 spectra too (arrays
  decoded only when the builder asks for MS2 peaks: `MzmlReader::set_ms2_peaks(bool)`; with
  `--ms2 off` arrays of MS2 spectra stay undecoded as now). `parent_index`: resolve
  `<precursor spectrumRef="...">` through a map id → index of MS1 spectra seen so far; else
  the last MS1 spectrum before it. Selected ion: `MS:1000744` m/z, `MS:1000041` charge,
  `MS:1000042` intensity; activation `MS:1000045` collision energy. Spectra with
  `ms_level >= 3` are returned with `ms_level` set and ignored by the builder.
- `builder.rs`: one new component, `Ms2Store`, owned by the builder: buffering for the DDA/DIA
  decision, filtering, block writing (through the same `Sink` and `payload_pos` as tiles),
  index records, window collection. MS1 type selection sits in front of the existing strip
  logic. `write_tail` adds `SIDS`, `M2IX`, `M2WN`, `M2BK` (after `SCAN`, before `SRCM`) and the
  header generation/CRC.
- `BuilderOptions` gains `ms2: Ms2Mode` (`Off`, `Top(Option<u32>)`, `All`); CLI `--ms2`.
- `reader.rs` / `verify.rs`: decode the new sections; `verify` checks that every block lies
  inside the payload area and decodes, that `n_peaks` sums to `peak_count` per block, that
  `M2IX` RT is non-decreasing, that every `SIDS` index is unique, and the directory CRC.
- `lcms info`: one MS2 line (`MS2: 78836 spectra (dda), peaks top 20/100 m/z: 12.0M of 170M
  stored, 37 blocks`), the MS1 selection line, and the acquisition line.
- WASM (`crates/lcms-wasm`): passes `--ms2 top`; nothing else changes in its interface.

### 1.12 Test data (already downloaded; gitignored; read-only for you)

`testdata/ms2/` is in `.gitignore`. Never commit it, never delete it.

| file | what | use |
|---|---|---|
| `testdata/ms2/dda_PXD000001/TMT_Erwinia_1uLSike_Top10HCD_isol2_45stepped_60min_01.raw` | PRIDE PXD000001, LTQ Orbitrap Velos, TMT DDA top-10 HCD, 220 MB | raw2scans MS2 path, DDA |
| `testdata/ms2/dda_PXD000001/TMT_Erwinia_1uLSike_Top10HCD_isol2_45stepped_60min_01-20141210.mzid` | MS-GF+ result for that run (from Bioconductor msdata); 5343 results, spectrum IDs `controllerType=0 controllerNumber=1 scan=N`, NO retention times | native IDs must match these exactly (C5 check); used by the viewer plan |
| `testdata/ms2/dia_PXD039578/20220603_QE1_TB_A3R1_DIA1.raw` | PRIDE PXD039578, Q Exactive HF, datasetB DIA, 4.5 GB | raw2scans DIA path, window table, memory |
| `$LCMS_TESTDATA/datasetB_centroid.mzML` | datasetB DDA, centroid, 21,814 MS1 + 78,836 MS2 | mzML MS2 path, size |
| `$LCMS_TESTDATA/datasetA_profile.mzML` | metabolomics DDA, 1,570 MS1 + 3,432 MS2 | mzML MS2 path |
| `$LCMS_TESTDATA/datasetC_6h.raw` | Q Exactive DDA | raw2scans regression |

Checked when the plan was written: the current `raw2scans` (built at
`tools/raw2scans/bin/Release/net8.0/linux-x64/raw2scans`; rebuild it after C5 the way K4
did) reads the PXD000001 `.raw`: scans 1–7534, 1431 MS1 (so about 6100 MS2), and
`lcms build -` of it gives 1431 scans, 23.2M points, 229 MB, profile MS1.

If the DIA file is missing or incomplete (its download may still have been running), say so
in `PROGRESS.md` and run the DIA checks on the synthetic DIA file from C1 only.

## Part 2 — Stages

### C0 — Commit the user's fixes and this plan

1. The working tree has the user's reviewed viewer fixes (axis numbers placement in
   `viewer/src/ui/axes.ts` + `viewer/tests/axes.test.ts`, the degenerate-normal guard in
   `viewer/src/render/shaders.ts`). Commit exactly those three files:
   `Viewer: axis numbers bottom/side by line direction; flat-normal fallback for mobile GPUs
   (reviewed by the user)`.
2. Commit `PLAN_MS2_CONVERT.md`, `PLAN_MS2_VIEW.md`, `AGENTS.md`, `.gitignore`:
   `MS2 plans (convert + view)`.

Done when: `git status --short` shows no tracked modified files (untracked
`screenshot.jpg`-type files may remain; do not add them).

### C1 — Synthetic MS2 test data

Extend `synth.rs` (and the `lcms synth` command if it exists, else a test helper) to write
mzML with MS2:

- `small_dda.mzML`: the existing `small` MS1 layout, plus after every MS1 scan 5 MS2 spectra
  (centroid, 30–200 peaks, precursor = a strong MS1 peak, isolation ±1.0, charge 2,
  `spectrumRef` to the MS1 scan, collision energy 30), native IDs
  `controllerType=0 controllerNumber=1 scan=N` with N counting all spectra from 1.
- `small_dia.mzML`: after every MS1 scan, 20 MS2 spectra with fixed windows 400–420,
  420–440, … 780–800 (no selected ion: target + offsets only), 100–400 peaks each.
- `small_mixed.mzML`: MS1 scans alternating positive / negative polarity (positive first),
  no MS2.
- `small_im.mzML`: two spectra each with an `MS:1002476` cvParam.

Write them to `testdata/synth/` (gitignored) from a test or the synth command; unit tests
generate their own small versions in memory. Add a `tiny_ms2.lcms` fixture later (C8).

Done when: the files are written and `xmllint --noout` (if installed; else "not run")
accepts them; `cargo test --workspace` passes.

### C2 — Format: header fields, CRC, new sections (Rust)

`format.rs`: header `generation`, `dir_crc32`; encode/decode for `SIDS`, `M2IX`, `M2WN`,
`M2BK` exactly as 1.5 (record structs `NativeId`, `Ms2Record`, `DiaWindow`, `Ms2Block`), the
tolerant-reader rules (larger `record_size` accepted; smaller refused), `Meta` gains
`acquisition`, `ms1_selection`, `ms2` as `Option<…>` with `#[serde(default,
skip_serializing_if = "Option::is_none")]`. `FORMAT_MINOR = 2`.

Tests: round trip of every new record type; a record_size of 64 for `M2IX` (8 unknown bytes
per record) decodes; header round trip keeps generation and CRC; CRC-32 of `123456789` is
`0xCBF43926`; META without the new keys still decodes; META with an unknown extra key
decodes.

Done when: `cargo test -p lcms-core`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo fmt --check` pass.

### C3 — mzML reader: MS2, IDs, type keys, ion mobility

As 1.11 and 1.8/1.9. Keep the speed of MS1-only reading: when MS2 peaks are not wanted, MS2
binary arrays are still skipped undecoded.

Tests (on the C1 synthetic files): MS2 count, precursor m/z, isolation bounds, charge,
parent index, collision energy for `small_dda`; window bounds for `small_dia`; native IDs
equal to the written ones; type keys `+|...` and `-|...` for `small_mixed`; `small_im` fails
with the 1.9 message; with MS2 peaks off the arrays are not decoded (assert through a counter
or by timing a 10k-spectrum synthetic file: not slower than before by more than 10 %).

Measure and record in `PROGRESS.md`: `lcms build` wall time on the datasetB centroid mzML before
this stage and after (with `--ms2 off`, then default).

### C4 — Builder: Ms2Store, type selection, tail, checkpoints

As 1.5–1.8 and 1.11. Checkpoints: `write_tail(…, complete = false)` includes the new sections
for closed blocks. Header `generation` increments on every `write_tail`.

Tests:
- `small_dda` default: `META.ms2.acquisition == "dda"`, `top_n == 20`, each stored spectrum
  ≤ 20 peaks per 100 m/z window, peaks ascending, the most intense peak of each source
  spectrum is kept; `--ms2 all` keeps every non-zero peak; `--ms2 off` writes `M2IX` and
  `SIDS` but no `M2BK`; spectrum IDs round-trip through `SIDS`.
- `small_dia`: `acquisition == "dia"`, `top_n == 50`, `M2WN` has 20 windows 400–420 … 780–800,
  every MS2 record's `window` points at its own window.
- `small_mixed`: META `ms1_selection` kept = positive count, skipped = negative count;
  `scan_count` = kept.
- Files without MS2 (`small.mzML`): no `M2IX/M2BK/M2WN`; `SIDS` present; tiles byte-identical
  to the previous build (compare the payload bytes `[64, tail_offset)` with a build from the
  commit before C4 — keep that `.lcms` in `testdata/out/` for the comparison).
- Byte-identical output at `--threads 1` and the default (K3 test extended to `small_dda`).
- Checkpointed build of `small_dda` equals the uncheckpointed build after `finish()` (D5
  test extended); a provisional tail lists only closed blocks.
- Memory: a block never holds more than 2048 spectra / 1M peaks (assert in debug).

Done when: all tests pass; `lcms info` and `lcms verify` show and check the new sections
on `small_dda.lcms` and `small_dia.lcms`.

### C5 — raw2scans: MS2 records, IDs, type keys, scan range (.NET)

`tools/raw2scans/Program.cs`, stream v2 (1.10):

- Pass 1 counts all MS1 and MS2 scans (`filter.MSOrder == MSOrderType.Ms` / `Ms2`; higher
  orders are written with their level and ignored by the builder).
- MS1 SCAN record v2: native ID `controllerType=0 controllerNumber=1 scan=N` (N = the
  scan number), type key = `filter.ToString()`.
- MS2: `rawFile.GetScanEventForScanNumber(n)`, `GetReaction(0)`: `PrecursorMass` is the
  isolation target, `IsolationWidth` gives `iso_lo/hi = target ∓ width/2`,
  `CollisionEnergy`. Trailer extra values (`rawFile.GetTrailerExtraInformation(n)`, labels
  `Monoisotopic M/Z:`, `Charge State:`, `Master Scan Number:`): use a non-zero monoisotopic
  m/z as `precursor_mz` (else the target, flags bit2), charge, and `parent_index =
  master scan - first_scan` (else the last MS1 before it). Peaks: centroid stream when the
  scan has one (FT), else the segmented scan; `mode` from `IsCentroidScan`.
- The stream META gains `scan_range` (first MS1 scan's `filter.MassRanges[0]` Low/High, when
  present) and `planned_rt_max` (`RunHeaderEx.ExpectedRunTime * 60`, when > 0).
- Keep the strictly-increasing-RT rule for MS1 only; an MS2 scan whose RT goes backwards is
  still written (the builder sorts nothing; record it in the summary if it happens).

Checks:
- `raw2scans …PXD000001…raw | lcms build - -o testdata/out/PXD000001.lcms`: `lcms info`
  shows MS2 dda, spectra ≈ the raw file's MS2 count (print raw2scans' counts), top 20.
- **Native ID check:** a small test program or `lcms` subcommand (`lcms ids FILE.lcms`,
  hidden, prints `spectrum_index<TAB>native_id`) and a shell check that every
  `spectrumID="..."` in the PXD000001 mzid occurs among the file's IDs. Report
  matched / total (expect 100 %; anything below 99 % is a failure to investigate).
- `datasetC_6h.raw` still converts; MS1 scan count unchanged from K4 (8530).
- DIA file (if present): `acquisition dia`, window count and widths printed by `lcms info`,
  conversion wall time, peak RSS (`/usr/bin/time -v`), output size, with `--ms2 top` and
  with `--ms2 off`. Record all in `PROGRESS.md`.

### C6 — CLI and server: `--ms2`, stream v2 everywhere

- `lcms build --ms2 off|top|top:N|all` (default `top`); `export-stream` writes v2; stream
  readers accept v1 (old streams from K4 tests must still build) and v2.
- `server/api.php` convert: no change needed unless the build command line changes; check
  `server/tests/api_test.sh` still passes.
- The MS1 selection and MS3+ counts go into the build summary line and the progress file
  (`"ms2_spectra"` added to the progress JSON).

Tests: CLI integration test for each `--ms2` value on `small_dda.mzML`; a v1 stream still
builds; `export-stream x.lcms | lcms build -` of a file with MS2 reproduces the MS2 records
(same IDs, same peaks).

### C7 — In-browser converter (WASM)

The browser build uses the same builder; check that it stores MS2 and stays within memory:

- Build `small_dda.mzML` in the browser (the existing s13 e2e path) and check the resulting
  file's `META.ms2` (through `window.lcmsState.file.meta`).
- Memory: build the datasetB centroid mzML in headless Chromium (as the existing @slow big-file
  test does, or a new @slow test) and record the peak JS heap / WASM memory
  (`performance.measureUserAgentSpecificMemory` if available, else the WASM memory buffer
  size at the end). Compare with the same build before this plan (checkout the previous
  commit in a worktree). Accept up to +64 MB; more is a failure to investigate.

### C8 — Viewer: tolerant open of minor-2 files, CRC retry, fixtures

Only what keeps the CURRENT viewer working with the new files (the MS2 display is the next
plan):

- `viewer/src/format/header.ts`: `generation`, `dirCrc32`.
- `viewer/src/format/crc32.ts` + the retry rule of 1.3 in `openFile`.
- `viewer/src/format/meta.ts`: optional `acquisition`, `ms1_selection`, `ms2` types.
- Properties dialog: an "MS2" and an "MS1 selection" line when present.
- Rebuild the committed fixtures (`viewer/tests/fixtures/tiny.lcms` + base64,
  `viewer/public/fixtures/*.lcms`, `viewer/public/demo/small.lcms`) with the new builder,
  and add `viewer/public/fixtures/small_ms2.lcms` built from `small_dda.mzML` (keep it under
  3 MB; reduce the synthetic size if needed) — the next plan's e2e tests use it.

Tests: CRC check value; a header/directory pair with a wrong CRC triggers the retry and
then the error (ByteSource stub that returns a changed directory twice, then the right one:
opens; always wrong: fails with the message); minor-1 fixture (keep one old copy as
`viewer/tests/fixtures/tiny_v1.lcms`) still opens; full unit suite; `npm run e2e:fast`.

### C9 — Full check and summary

`cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`,
`cargo test --workspace`, viewer `typecheck`, `lint`, unit tests, `build`, `e2e:fast`,
`server/tests/api_test.sh`. Then a summary in `PROGRESS.md` ("MS2 convert plan — summary"):
what was built, a table of conversions (file, MS1, MS2, acquisition, peaks stored / source,
`.lcms` size without MS2 → with MS2, time), the native-ID match result for PXD000001, and
anything the viewer plan must know. Commit, then start `PLAN_MS2_VIEW.md`.

## Part 3 — Constraints for later live viewing (record only; do not build)

A later plan will let the viewer follow a `.raw` file while the instrument is still
acquiring (RawFileReader `InAcquisition` + `IRealTimeAccess.RefreshViewOfFile`). Nothing in
this plan may make that impossible. In particular:

1. Tile payloads and peak blocks are append-only; a written block never moves.
2. A reader decides what is current only from the header (generation, CRC, tail offset).
3. META `acquisition.status` exists so a live file can say "acquiring".
4. Do not add any section that can only be computed at the end of the run without also
   writing a provisional form of it in checkpoint tails.

## Part 4 — Not in this plan

Displaying MS2 (next plan); lossy MS1 encoding; ion mobility; MS3+ display; live acquisition.
