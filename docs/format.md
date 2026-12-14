# The `.lcms` file format

_Audience: developers._

This is a **pointer page**. It says what the file is for and lists its sections; the byte
layouts, constants and algorithms are normative and live only in `PLAN.md` Part B (section
B4). Nothing below restates those layouts — read B4 for them.

## What the file is for

A `.lcms` file holds one LC/MS run as a level-of-detail tree of tiles plus the metadata the
viewer needs, so the browser can stream and render it without loading the whole mzML. A viewer
opens a file with two reads: the fixed 64-byte header, then the tail (the directory and the
index sections). See `PLAN.md` B4.

## Sections

A file has a header, a body of tile payloads addressed by `TIDX`, and a tail of index sections
listed in a directory. The 4-byte section tags (see the `TAG_*` constants in
`crates/lcms-core/src/format.rs`):

| Tag | One line | Defined in |
|---|---|---|
| `META` | Required. JSON metadata: ranges, counts, builder options, faithfulness. | `PLAN.md` B4 |
| `TIDX` | Required, zlib. Tile index: one 80-byte record per tile (offset, kind, level, children, bounds). | `PLAN.md` B4 |
| `SCAN` | Required, zlib. One record per MS1 scan (retention time, spectrum index, TIC). | `PLAN.md` B4 |
| `SRCM` | Optional. Source-metadata JSON, final tail only. | `plans/PLAN_SERVER.md` (K2b) |
| `SIDS` | Optional, MS2. Native spectrum IDs (MS1 kept + every MS2 in `M2IX`). | `plans/PLAN_MS2_CONVERT.md` (C2) |
| `M2IX` | Optional, MS2. MS2 index, one record per MS2 spectrum. | `plans/PLAN_MS2_CONVERT.md` (C2) |
| `M2WN` | Optional, MS2. DIA window table (only when `ms2.acquisition == "dia"`). | `plans/PLAN_MS2_CONVERT.md` (C2) |
| `M2BK` | Optional, MS2. MS2 peak block table. | `plans/PLAN_MS2_CONVERT.md` (C2) |
| `MOIM` | Optional, ion mobility, zlib. `1/K0` (`f64`) per mobility scan index. | [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md) (Part 1) |
| `MOBX` | Optional, ion mobility, zlib. Mobility frame index: one record per MS1 frame block. | [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md) (Part 1) |

When ion-mobility sections are present (`FORMAT_MINOR` 4+), `META` also carries an optional
`mobility` object (`META.mobility`: source kind, frame/scan/point counts, TOF-to-m/z model,
`1/K0` bounds, and skipped MS2 frame count), and per-frame mobility blocks are stored in the
payload body and indexed by `MOBX`; see [`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md)
Part 1.

Two kinds of tile payload are stored in the body and indexed by `TIDX`: **grid** tiles (a fixed
`grid_w × h` grid of peak maxima) and **exact** tiles (the real points of a set of scans).
Their layouts are in `PLAN.md` B4. Sections may be stored raw, zlib, or packed-zlib; the packed
column codecs are described in `plans/PLAN_COMPRESS.md`.

## See also

- [`architecture.md`](architecture.md) — where the reader, workers and renderers sit.
- `PLAN.md` Part B — the normative layout, constants and builder algorithm.
