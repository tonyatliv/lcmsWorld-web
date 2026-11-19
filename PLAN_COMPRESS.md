# PLAN_COMPRESS — smaller `.lcms` files: packed columns, log-scaled intensities (stages P0–P7)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply: stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end. Never
`git add -A` / `git add .` (add files by name). Never commit anything under `RawFileReader/`,
`testdata/` or `viewer/public/local/`.

The code is NOT supplied. Every format, interface and command is fixed below; write the code
to match. Where something is not covered, choose the simplest thing that fits, and record it in
`DECISIONS.md` and `PROGRESS.md`.

## Part 1 — Design (decisions are final; agreed with the user 2026-11-18)

### 1.1 What changes, and why

Files are stored as zlib of plain f64/f32 arrays. Measured on the datasetB files (sampled tiles):
m/z values compress well once stored as differences, intensities do not compress at all
losslessly (their low bits are noise), and the overview grids are display-only. So:

- **m/z: always lossless.** Stored as the difference of each value's bit pattern from the
  previous one, byte-shuffled, then zlib. When every m/z in a column is exactly a 32-bit float
  (true for mzML written with 32-bit m/z), the column is stored as 32-bit — still exact.
- **Intensity: log-scaled with at most 0.1 % relative error, by default** (the user: exact
  values are a niche interest). `--lossless` keeps exact intensities (byte-shuffled f32).
  Zero stays exactly zero.
- **Overview (grid) tiles: always log-scaled** (0.1 %), also with `--lossless`: they are
  computed maxima for display, not data.
- **MS2 peak blocks:** the same m/z and intensity codecs as exact tiles.
- The file says which scheme it uses (META `storage`, 1.6); readers know both.

Expected (from the sampled measurement; P6 measures the real thing): datasetB centroid exact tiles
to ~55 % of today's bytes (scheme1) / ~80 % (lossless); datasetB profile exact tiles ~40 % / ~60 %;
grids ~40–55 %.

### 1.2 Format version and encoding code

- `FORMAT_MINOR` 2 → **3**. Readers keep accepting minors 0–3 (and any higher minor of
  major 1, as now).
- New payload encoding **`ENCODING_PACK = 2`**, used in `TileRecord.encoding` (u8) and
  `Ms2Block.encoding` (u8). Tail sections (DirEntry encodings) are unchanged: raw or zlib.
- An encoding-2 payload on disk is zlib-compressed (`TILE_ZLIB_LEVEL`) like encoding 1; the
  record's `length` is the stored length and `raw_length` the inflated length, as now. What
  changes is the inflated layout (1.4).
- Old readers already skip tiles/blocks with an unknown encoding (K2b rule A4) and say so; no
  change needed there. A reader meeting `pack_version != 1` (1.4) reports
  "stored in a newer packing (N)" for that tile/block only.

### 1.3 Column codecs (shared by tiles and MS2 blocks)

All integers little-endian. "Byte planes of width W" for n values: the W-byte little-endian
words are split so that all byte-0s come first (n bytes), then all byte-1s, …, then byte-(W−1)s.

**m/z column** (`mz_kind`):
- `1` = f32: allowed only when every value `v` is finite and `(v as f32) as f64 == v`.
  Words are the u32 bit patterns.
- `0` = f64: otherwise. Words are the u64 bit patterns.
- Delta over the whole column in stored order, wrapping: `d[0] = b[0]`, `d[i] = b[i] − b[i−1]`
  (mod 2^32 or 2^64). No reset at scan boundaries. Then byte planes of width 4 or 8.
- Decode: undo planes, prefix-sum wrapping, reinterpret bits. TS has no u64: add the low and
  high u32 halves with carry (`lo = (a_lo + d_lo) >>> 0; carry = lo < a_lo ? 1 : 0;
  hi = (a_hi + d_hi + carry) >>> 0`).

**intensity column** (`int_kind`):
- `0` = lossless: f32 bit patterns, byte planes of width 4, **no delta** (measured: delta is
  worse here).
- `1` = log16 with relative error `e` (scheme1: `e = 0.001`):
  `step = 2·ln(1 + e)`; over the column's values that are `> 0`: `L0 = min ln(v)`.
  `code(v) = 0` if `v == 0`, else `1 + round((ln v − L0) / step)`. Stored: f64 `L0`, f64 `step`,
  then the u16 codes as byte planes of width 2.
  Decode: `0 → 0.0`; `q → (f32)(exp(L0 + (q − 1)·step))`, computed in f64, rounded to f32 last.
  Guarantee: `|v'/v − 1| ≤ e + 2⁻²⁴` for every `v > 0`.
- **Fallback (deterministic):** the encoder uses `int_kind 0` for a column when any value is
  negative, NaN or infinite, or when the largest code would exceed 65535. Empty column → kind 0.
- `ln`/`exp` in Rust use the **`libm` crate** (pure Rust; add it to the allowed dependencies,
  record in DECISIONS.md), so native and WASM builds produce identical bytes. TS decodes with
  `Math.exp`; results may differ from Rust by one f32 ulp, and tests allow exactly that.

**grid values**: the intensity codec with `e = 0.001`, **always** (also with `--lossless`), with
the same fallback.

### 1.4 Packed (encoding 2) layouts, after inflate

Exact tile:
```
u8  pack_version = 1
u8  mz_kind            (1.3)
u8  int_kind           (1.3)
u8  flags              bit0 = ghost arrays present (E3)
u32 n_scans
u32 n_points
n_scans × { u32 scan_id, u32 point_offset, u32 point_count }   // as today
[int_kind 1: f64 L0, f64 step]
m/z column           (n_points values, 1.3)
intensity column     (n_points values, 1.3)
[flags bit0: n_scans × f64 ghost_mz, then n_scans × f32 ghost_intensity — plain, lossless]
```
Grid tile:
```
u8  pack_version = 1
u8  val_kind           (0 or 1, 1.3)
u16 reserved = 0
u16 w, u16 h
h × f32 row_rt                                                  // plain, as today
[val_kind 1: f64 L0, f64 step]
values column        (w·h values, row-major as today)
```
MS2 block (M2BK `encoding = 2`):
```
u8  pack_version = 1
u8  mz_kind, u8 int_kind, u8 reserved = 0
u32 peak_count
[int_kind 1: f64 L0, f64 step]
m/z column, intensity column      (peak_count values; spectra concatenated as today)
```
No padding anywhere. A decoder checks that the inflated length equals the size the header
implies, exactly, and errors otherwise. Decoded tiles and blocks are the same in-memory
structures as today (`ExactTile`, `GridTile`, `(Vec<f64>, Vec<f32>)` / TS equivalents), so
nothing downstream of the decoders changes.

### 1.5 Builder, CLI, server, browser converter

- `BuilderOptions` gains `intensity: IntensityStorage` = `Log { rel_error: 0.001 }` (default)
  or `Lossless`. The builder always writes encoding 2 for tiles and MS2 blocks.
- `lcms build … [--lossless]`. The summary line and `lcms info` print the storage line
  (1.6) and, new, stored bytes per kind: grid tiles, exact tiles, MS2 blocks, tail.
- `lcms dump-tile` prints decoded values (unchanged output format).
- Server: the convert API takes `lossless=1` → `--lossless`, along the path `--ms2` took in C6;
  convert page: a checkbox "Keep exact intensities (larger file)", unchecked by default.
- Browser converter (WASM, build worker): an option `lossless: boolean`, default false; no UI
  for it in the viewer's drop-to-convert (default only), recorded in DECISIONS.md.
- Thread count must still not change a single byte (K3 test stays green), and the WASM build
  must produce the same bytes as native for the same input (if an existing test compares them,
  it stays green; if none does, add one on the small synth file).

### 1.6 META

New optional key (absent in old files):
```json
"storage": { "losstype": "scheme1", "intensity_rel_error": 0.001, "mz": "lossless", "grid": "log16" }
```
With `--lossless`: `"losstype": "none"` and no `intensity_rel_error`. `faithful` keeps its
meaning (no points dropped). Viewer: the information panel's File block gains
`intensity  ±0.1 % (scheme1)` or `exact`; File > Properties prints the storage line.
`lcms verify` (and any test that compares decoded intensities with the source) compares with
tolerance `intensity_rel_error + 1e-7` when `losstype = "scheme1"`, exactly otherwise; m/z
always exactly.

### 1.7 Where it goes in the code

- Rust: new `crates/lcms-core/src/pack.rs` (column codecs, pure, unit-tested); `format.rs`
  (`ENCODING_PACK`, packed encode/decode of the three payloads, META `storage`, minor 3);
  `builder.rs` (`write_grid`, `write_exact`, MS2 block writer); `reader.rs` (`read_tile`,
  `read_ms2_block` dispatch on encoding 1/2); `verify.rs`; `lcms-cli/src/main.rs`;
  `lcms-wasm`.
- TS: new `viewer/src/format/pack.ts` (decoders only); `format/payloads.ts`,
  `format/ms2.ts`, `format/open.ts`, `format/tidx.ts` (encoding 2 is decodable),
  `workers/tileWorker.ts`, `format/meta.ts`, info panel / Properties, build worker option,
  server convert page.

## Part 2 — Stages

### P0 — Clean start, baseline, commit the plan

1. `git status`: if any tracked file other than `PLAN_COMPRESS.md` and `AGENTS.md` is
   modified, **stop: BLOCKED** (the user must commit or discard their work first).
2. Build today's release CLI and record a **baseline** table (`PROGRESS.md`): for datasetB
   centroid mzML, datasetA mzML, PXD000001 `.raw` (via `raw2scans … | lcms build -`), the DIA
   `.raw` (`testdata/ms2/dia_PXD039578/…`): build time, file size, and stored bytes per kind
   (write a small script over the TIDX/M2BK records if `lcms info` cannot show it yet; keep it
   in `scripts/`). Outputs to `testdata/out/` (gitignored).
3. Commit `PLAN_COMPRESS.md`, the `AGENTS.md` line, any script.

### P1 — Column codecs (Rust, `pack.rs`)

Implement 1.3 with `libm`. Tests:
- round trip exact for m/z (f32 and f64 kinds, chosen automatically), for lossless intensity,
  for columns of length 0, 1, 2 and 100 000; m/z kind 1 chosen only when every value is f32;
- log16: 100 000 log-uniform random intensities in [1e-3, 1e12] with zeros mixed in: every
  decoded value within `e + 2⁻²⁴`, zeros exact; codes monotonic in v;
- each fallback rule (negative, NaN, infinite, range > 65535 codes) picks kind 0;
- determinism: same input → same bytes.

### P2 — Format (Rust)

`ENCODING_PACK`, packed encode/decode for exact, grid and MS2 block (1.4), META `storage`,
minor 3, reader dispatch, clear errors for wrong `pack_version` and wrong lengths. Tests:
decode(encode(x)) for each payload kind and each column kind; old fixtures (minor 0, 1, 2)
still read; a hand-made tile with `pack_version = 2` gives the per-tile error.

### P3 — Builder and CLI

Builder writes encoding 2; `--lossless`; summary/`info` storage line and per-kind bytes;
`verify` tolerance; WASM option. Tests:
- a synth build with `--lossless`: every decoded exact-tile and MS2 value is **bit-identical**
  to the same build made with encoding 1 (keep a test-only switch, or compare against values
  decoded from a build made before this plan and saved under `testdata/out/` in P0);
- the default build: m/z bit-identical, intensities within the bound, the TIDX records equal
  to the lossless build's except `offset`, `length`, `raw_length`, `encoding`;
- K3 thread byte-identity, native vs WASM byte-identity;
- `lcms verify` passes on both builds of the synth file.

### P4 — Viewer decoders

`pack.ts` and the encoding-2 paths in payloads/ms2/open/tidx/tileWorker. A cross-language
fixture: `viewer/tests/fixtures/tiny_pack.lcms` (+ base64 module, as the existing fixtures)
built by the Rust CLI from the tiny synth input, and a JSON of its decoded values written by a
Rust test helper. Vitest: every decoded m/z bit-identical, every intensity equal or within one
f32 ulp. Keep the existing older-format fixtures and their tests (minor 0–2 must still open).
Regenerate the other fixtures (`tiny`, `small`, `small_ms2`, demo) with the new builder, and
keep one minor-2 copy of `small_ms2.lcms` as `small_ms2_v2.lcms` with a test that it opens.

### P5 — Viewer and server UI

Info panel and Properties storage line (1.6); convert page checkbox and API parameter; build
worker option; rebuild the musl CLI and the server bundle as K7 did. e2e: the existing suite
passes with the regenerated fixtures (`npm run e2e:fast`); one new e2e opens `small_ms2.lcms`
and checks the info panel shows `±0.1 %`, and opens a `--lossless` build and checks `exact`.

### P6 — Real data

Rebuild the P0 files with the new CLI, both default and `--lossless`, into `testdata/out/`.
Record a table: build time, total size, bytes per kind, ratio to the P0 baseline. Targets
(exact tiles, against baseline exact-tile bytes): datasetB centroid ≤ 60 % default / ≤ 85 %
lossless; grids ≤ 60 %; MS2 blocks ≤ 75 % default. Build time must not grow by more than
25 %. If a target is missed: one investigation attempt (e.g. zlib level, plane order), then
record it as a deviation with the numbers — not BLOCKED.
Viewer: median tile decode time in the worker on datasetB (add it to the Diagnostics block),
old vs new: the new must be ≤ 2× the old. Copy the new default builds to
`viewer/public/local/` (replacing `datasetB_centroid.lcms`, `dia_c5_top.lcms`, `PXD000001.lcms`;
never commit them) and run the @slow v5/v8 specs.
Optional, if time allows: datasetB profile (`…_noncent.mzML`, 5.8 GB).

### P7 — Full check and summary

`cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace`, viewer typecheck, lint,
vitest, build, `npm run e2e:fast`, `server/tests/api_test.sh`. Summary in `PROGRESS.md` with
the P6 table and a **"What to look at"** list for the user, at least:
1. `?url=/local/datasetB_centroid.lcms`: the surface, peak heights and the hover read-out look
   the same as before (intensities ±0.1 %); the info panel shows the storage line.
2. The same file built `--lossless` side by side: no visible difference.
3. Zoomed-out grids: no banding or steps in the colour ramp.
4. An MS2 spectrum and a merged DIA spectrum look the same as before.
5. File sizes from the table.

## Part 3 — Not in this plan

- Parallel conversion speed-ups for compute nodes (multi-threaded mzML decoding, overlapping
  strips) — a separate plan.
- zstd or other compressors (measured: ~5–7 % more than zlib, needs a new decoder in the
  viewer).
- Re-indexing from a `.lcms` (`export-stream`) re-quantizes already log-scaled intensities;
  the errors can add up over repeated round trips. Document in `README.md`: rebuild from the
  original source, or use `--lossless` for re-indexing.
