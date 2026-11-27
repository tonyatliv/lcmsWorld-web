# PLAN_INDEX — paged tile index for very large files (stages Q0–Q7)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply: stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end. Never
`git add -A` / `git add .` (add files by name). Never commit anything under `RawFileReader/`,
`testdata/` or `viewer/public/local/`.

**Status: proposed, not started.** Part 1 is a draft for the user to agree. Decision 1.8 is
open. This plan changes the file format (`PLAN.md` Part B). Agents must not start Q1 until the
user has marked this plan agreed.

## Part 0 — Why, and what is already done

At open, the viewer loads the whole tile index (TIDX, 80 bytes per tile), and the builder keeps
a draft node for every tile until the end. Measured ratio: `datasetB_noncent.lcms` is 2.8 GB with
98,662 tiles, about 35 tiles per MB. A 500 GB file would therefore have about 18 M tiles:
about 1.4 GB of TIDX at open, plus an equal amount of typed arrays, and a few GB of builder
state. Each live checkpoint would also rewrite the full TIDX.

Done already (commit `7d7b456`, no format change): a flat child arena and direct TIDX encoding
in the builder, and off-thread TIDX/SCAN decoding for sections of 4 MiB or more. Those changes
reduce the cost but don't change how it grows with file size. This plan makes index memory
grow with the **visible part of the tree** instead of the file size.

**Hard constraint (the user, 2026-11-20): files of today's sizes are unaffected.** They are
written byte-identically, they open through the same code path, and the per-frame cost doesn't
change.

## Part 1 — Design (draft)

### 1.1 When a file is paged

- Builder option `index_pages: Auto | Always` (CLI `--index-pages auto|always`, default
  `auto`; wasm option `"index_pages"`).
- `Auto`: the build starts unpaged. When the total tile count first reaches
  **`PAGE_SWITCH_TILES = 1_000_000`**, the builder switches to paged mode (1.4). A build that
  never reaches it writes exactly the bytes it writes today. The rule is deterministic: the
  same input always gives the same file.
- `Always`: paged from the first strip. This exists for tests: it lets small fixtures exercise
  every paged code path.
- 1 M tiles is about 80 MB of TIDX and roughly a 30 GB `.lcms` at today's ratio. All current
  test files are below 0.1 M.

### 1.2 Page unit: one strip slice's subtree

The builder already builds each strip in `STRIP_MZ_SLICES` (8) independent m/z slices, each
with its own subtree (`build_slice` → `SliceOutput`). In paged mode:

- The **slice root** stays in the top index (TIDX in the tail), together with the root pyramid
  above it. Call such a slice root a **frontier tile**.
- All descendants of a frontier tile go into one **index page**, written to the sink right
  after that slice's payloads, so the page sits next to the tiles it describes.
- A slice root that is an exact tile has no children and gets no page.
- Size estimate at 500 GB: about 96 G points, about 16 k strips, about 128 k slice roots. That
  gives about 256 k top records (about 20 MB of TIDX, a few MB compressed). Pages hold about
  100–2,000 records each (about 8–160 KB raw). One level of paging is enough up to several TB.
  Nested pages are not in this plan.

### 1.3 Format additions (major version stays 1; `FORMAT_MINOR` 3 → 4)

**TIDX record:** bytes 72..76, reserved today and written as zero, become `page: u32`.
- `0` = no page. Every record in an unpaged file has 0, so old files decode unchanged.
- `k ≥ 1` = this tile is a frontier tile. Its children are the records of page `k − 1`. Its
  TIDX record keeps `first_child = NO_CHILD` and `child_count = 0` (see 1.8).
- Bytes 76..80 stay reserved.

**New section `TPGT` (page table, zlib):** `page_count u32`, `record_size u32` (= 32),
`reserved u64`, then per page:

| Offset | Type | Field |
|---|---|---|
| 0 | u64 | offset of the stored page |
| 8 | u32 | length (stored bytes) |
| 12 | u32 | raw_length |
| 16 | u32 | tile_count (records in the page) |
| 20 | u32 | parent (top-TIDX index of the frontier tile) |
| 24 | u16 | child_count (records 0..child_count are the parent's children) |
| 26 | u8 | encoding (1 = zlib) |
| 27 | 5 bytes | reserved |

**Page payload** (inflated): the same layout as a TIDX section. A 16-byte header
(`tile_count`, `root_count` = the parent's child count, `record_size` = 80, reserved) is
followed by `tile_count` records in breadth-first order of the subtree, excluding the parent.
`first_child` is **local to the page**. `page` is always 0 inside a page. The tolerant-reader
rules of K2b apply as for TIDX: a larger `record_size` is allowed, and unknown kinds and
encodings are hidden per tile.

**META:** new optional key `index: { paged: true, page_count, tile_count_total }`.
`tile_count_total` counts top and page records together; `lcms info` prints it.

### 1.4 Builder

- Unpaged mode is today's code, unchanged.
- **Switch (Auto).** At the moment the tile count first reaches `PAGE_SWITCH_TILES`, after
  merging a slice output: for every existing slice root with children, encode its subtree as a
  page and write it at the current payload position. Then compact `nodes` and `child_ids` to
  keep only top nodes (the pyramid and slice roots), remapping `RootRep.node`. This happens
  once per build. Those early pages are not next to their tiles; that is accepted.
- **Paged mode, per slice:** after `build_slice`, write payloads (as now), then encode the page
  (BFS from the slice root, local indices) and write it. Push only the slice root to `nodes`,
  with `page = k`, and store the `TPGT` entry. Builder memory per tile is then O(top tiles),
  not O(all tiles).
- **Tail:** TIDX holds the top nodes only, plus `TPGT`. Checkpoint tails therefore stay small,
  which also removes the full-TIDX rewrite on every checkpoint.
- Parallel builds: the pages of one strip are written in slice order on the writer thread, as
  payloads are now. The output is identical for any `--threads`.

### 1.5 Viewer

The constraint is that the hot code (selector, picking, about 85 index-access sites) keeps
indexing plain typed arrays.

- **Growable index.** `TileIndex` keeps its fields. For a paged file it is created with spare
  capacity and grows by doubling; growing replaces the arrays. Consumers must read
  `file.tidx.<field>` when they use it, not keep an array reference across frames. Q5 audits
  this.
- **Ids.** Top tiles keep ids `0..topCount-1`. A loaded page gets a contiguous slot range from
  a free-list allocator (size classes by power of two). Its records are copied in with
  `first_child` rebased. The frontier tile's `firstChild` and `childCount` are then set to
  point into that range.
- **Selector.** It refines a frontier tile whose page is not loaded the same way it refines a
  tile whose children are not resident: it requests the page (priority = the tile's on-screen
  size) and keeps drawing the frontier tile, so no holes appear. A page request goes through
  the existing tile-worker queue as a new message kind, `"page"` (fetch, inflate, decode with
  `decodeTidx`, transfer). The page's first children are requested in the same frame the page
  lands.
- **Page budget.** Up to `PAGE_BUDGET_RECORDS = 1_000_000` loaded page records (about 70 MB of
  typed arrays). When over budget, evict least-recently-visited pages that have **no resident
  or in-flight tile**. Evicting a page resets its frontier tile to `childCount = 0` and frees
  its slots. Tile ids are only reused after the cache holds none of them.
- **Unpaged files:** `TileIndex` is exactly as now, with no spare capacity and no page code on
  the per-frame path beyond one `page[i] !== 0` check on tiles the selector refines. Q7
  measures this.
- **"All tiles" loops** (info text, stats, anything iterating `0..tileCount`) iterate the
  loaded tiles, and the info text shows `loaded / total`. Q5 lists every such loop.

### 1.6 Rust reader and tools

`LcmsFile` gains `pages: Vec<PageEntry>` and `fn read_page(k) -> Vec<TileRecord>`. `verify`,
`info`, `dump-tile` and `export-stream` load every page in turn; native tools have the memory
for that, and `verify` streams page by page. A new `verify` check: every frontier tile has a
page, every page's parent is a frontier tile, and the sum of the page's children's `n_points`
equals the parent's.

### 1.7 Equivalence rule (the main test)

For any input, the `Always` build and the unpaged build contain **the same tiles**: the same
payload bytes, bounding boxes, `n_points` and `max_intensity`, and the same parent → children
relation once page records are mapped back to global ids. Only the order on disk and the index
layout differ. `lcms verify --source` passes on both.

## Part 2 — Stages

### Q0 — Removed, move to Q1

### Q1 — Format module (Rust)
`consts.rs` (`FORMAT_MINOR = 4`, `PAGE_SWITCH_TILES`, `TPGT_RECORD_SIZE`), the
`TileRecord.page` field, `TPGT` and page payload encode/decode, and the META `index` key.
Done when: round-trip tests for the record, page table and page pass. A minor-3 file decodes
with `page = 0` everywhere. A `TPGT` with record_size 40 decodes the same values (K2b A2).
Clippy and fmt are clean.

### Q2 — Builder
1.1 and 1.4, plus the CLI flag and the wasm option.
Done when:
- **Byte-identical below the threshold:** the files built by the commit before Q2 and after
  it are `cmp`-identical for small_dda, datasetA, datasetA `--checkpoint-secs 0`, datasetB centroid
  and every synthetic preset.
- `--index-pages always` on the same inputs: `lcms verify --source` passes, and the 1.7
  equivalence test passes (a Rust test over all presets; CLI check on datasetA).
- A scale build crossing the threshold in Auto mode (hidden CLI flag `--leaf-max-points 64`
  on datasetB centroid, more than 1 M tiles) is paged, verifies, and its peak RSS from
  `/usr/bin/time -v` is recorded together with the unpaged peak for the same input.
- Output is identical for `--threads 1` and the default thread count.

### Q3 — Rust reader and tools
1.6. Done when: `info`, `verify`, `dump-tile` and `export-stream` (re-index round trip) work on
the Q2 paged files, and the new verify checks catch a corrupted page in a test.

### Q4 — Viewer format and loading
TS decoders for `TPGT` and pages, the growable `TileIndex`, the slot allocator, the `"page"`
worker message, and the selector change.
Done when: unit tests cover allocator, rebasing and eviction bookkeeping. Opening the
`--index-pages always` build of `small.mzML` produces, after zooming to the same views,
`select()` output identical to the unpaged build once ids are mapped back.

### Q5 — Viewer consumers
Audit every `tidx.` use: no array references kept across frames, and "all tiles" loops
reviewed. Add picking and read-out on page tiles, the page budget and eviction, and the info
text.
Done when: the list of sites and their resolution is in `PROGRESS.md`. The existing e2e
suites pass unchanged on unpaged fixtures. The s9/s10/s11 tests are repeated on `always`
fixtures (a new `e2e/q5.spec.ts` drives the same steps).

### Q6 — Live and checkpoint builds
Checkpoint tails in paged mode, opening checkpoints, and pages written between checkpoints.
Done when: the f12 build-while-viewing test passes with `index_pages: "always"`, and the final
file matches the CLI build byte for byte.

### Q7 — Scale and no-regression measurement
Done when `PROGRESS.md` records:
- **Unpaged files:** datasetB non-cent open time and selector ms/frame, before Q1 and after Q7,
  are within noise (target ±5 %).
- **The Q2 scale file (more than 1 M tiles), paged vs `auto` with the threshold raised so it
  stays unpaged:** open time, JS heap after open, heap after a scripted deep zoom tour, and
  page loads during the tour.
- An extrapolation to 500 GB from these numbers.

## Part 3 — Not in this plan

- **MS2 index (`M2IX`, 56 B per MS2 spectrum; `SIDS`; `M2BK`)** is loaded whole on first MS2
  use. At 10 M MS2 spectra that is about 560 MB. The precursor-dots overview currently needs
  every precursor, which makes this a design question of its own: chunked M2IX plus a
  downsampled precursor overview. Builder memory for `m2ix` and `sids` grows the same way.
  It needs a separate plan.
- **SCAN** (32 B per MS1 scan) stays whole. Tens of millions of scans would be about 1 GB;
  revisit only if a real file gets near that.
- **Nested pages** (pages of pages), needed only beyond several TB.
