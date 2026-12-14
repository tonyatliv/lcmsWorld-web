# lcmsWorld Web — Build Plan

Written 2026-11-11. This file is the single source of truth for building a browser-based
successor to the C++ lcmsWorld viewer. It is written to be read cold: by the planning model in a
later session, by a supervisor agent, and (one stage at a time) by simpler worker agents.

- Part A — context, scope, decisions, standing rules
- Part B — architecture and the `.lcms` v1 file format (normative spec)
- Part C — MVP stages S0–S15, each with worker instructions and supervisor checks
- Part D — supervisor protocol
- Part E — later phases (to reach parity with the C++ version, then beyond)
- Part F — C++ reference map
- Part G — risks and open questions

---

## Part A — Context, scope, rules

### A1. What we are building

A static web application that:

1. Takes a (possibly very large) mzML file, streams it in chunks, and converts it into a single
   binary `.lcms` file containing multiple levels of detail (LOD) plus an index.
2. Displays the data as a 3D landscape (m/z × retention time × intensity), streaming tiles from
   the `.lcms` file in real time and switching LOD as the camera moves.
3. At the finest level shows the **real data exactly**: every MS1 point from the file, with the
   nearest point to the cursor marked on screen and its true m/z, RT and intensity displayed.

The same `.lcms` file can be read three ways: from a local file the user picks, from browser
storage (OPFS) after an in-browser build, or from any web server via HTTP Range requests.

### A2. MVP scope (Phase 1)

In scope:

- Rust core library: streaming mzML reader, LOD builder, `.lcms` writer/reader.
- Native command-line tool: `build`, `info`, `verify`, `gen-mzml`, `dump-tile`.
- The same builder compiled to WebAssembly, run in a web worker, writing to OPFS.
- TypeScript/WebGL2 viewer: tile streaming, LOD selection, memory budget and eviction, grid
  (approximate) tiles, exact tiles drawn as blocks, orbit camera, real-time stretch of both axes,
  intensity scale, peak-height clamp, linear/sqrt/log transform, colour ramp, detail slider,
  nearest-peak marker and read-out, minimal axes, status/progress.
- Open from: dropped/picked mzML (build then view), dropped/picked `.lcms`, `?url=` remote file.

Out of scope for MVP (see Part E): annotations/identifications, camera sharing and multi-view,
screenshots, display-range filters, full grid lines/numbering, extra colour schemes, noise
removal, Numpress, parallel building, touch controls, Thermo `.raw`.

MVP success criteria are in stage S15.

### A3. Decisions already made (do not reopen without the user)

| Decision | Choice |
|---|---|
| Core language | Rust, one crate used natively and as WebAssembly |
| Viewer | TypeScript, raw WebGL2 (no three.js), plain DOM UI (no framework), Vite |
| Client/server | Fully client-side. Server is only static file hosting |
| File format | New versioned format (Part B). No compatibility with the C++ `.lcms` |
| Exact level | 64-bit m/z, 32-bit intensity, bit-exact copy of MS1 points |
| MS level | MS1 only (as the C++ does: `MzmlLoader2.cpp:190`) |
| Parallelism | Single builder worker in MVP. No SharedArrayBuffer, no COOP/COEP headers |
| Threads in viewer | Tile decode in a small pool of plain workers |

### A4. Items the user must settle before S0 starts

1. **Development environment and repository location. Resolved 2026-11-11 (supersedes the
   earlier "repository inside Dropbox" decision):** development happens in **WSL2 (Ubuntu
   24.04)** so that tools behave the same on every computer.
   - **Working copy:** `~/dev/lcmsworld-web` on the Linux filesystem. Never build on a Windows
     drive (`/mnt/...`): it is many times slower and file watching is unreliable.
   - **Dropbox is not the working copy.** Dropbox cannot see the Linux filesystem, so nothing
     under `~/dev` syncs by itself. Two things live in Dropbox instead, both written by
     `scripts/save-to-dropbox.sh`:
     - `lcmsworld/lcmsworld-web.git` — a bare git repository, the git remote named `dropbox`.
       This is how work moves between computers: `git push dropbox` on one, `git pull dropbox`
       on the next. Only committed work travels.
     - `lcmsworld/lcmsworld-web/` — a plain one-way mirror of the source (no `.git`, no build
       output) so the latest files can be read from Windows. Never edit the mirror; it is
       overwritten on every save. This `PLAN.md` currently sits there as the seed for S0.
   - **Each computer is set up once** with `scripts/setup-machine.sh` (see `SETUP.md`).
   - **Lock files are committed** (`Cargo.lock`, `package-lock.json`) so every machine builds the
     same versions. Use `npm ci`, not `npm install`, except when deliberately changing dependencies.
   - **One machine at a time.** Run `save-to-dropbox.sh` and let Dropbox finish syncing before
     switching computers; on the next computer `git pull dropbox` before doing anything.
     A hosted git remote (for example a private GitHub repository) is recommended as well.
   - **Paths are per machine** and come from environment variables with these defaults:
     `LCMS_TESTDATA=/mnt/d/mzml`,
     `LCMS_CPP_SRC=/mnt/d/Dropbox/lcmsworld/lcmsWorld/src`,
     `LCMS_DROPBOX=/mnt/d/Dropbox/lcmsworld`.
     Always quote them: the Dropbox path contains spaces. Checks that need files a machine does
     not have are reported as "not run".
   - **Browser testing:** the dev server runs in WSL; open `http://localhost:5173` in a Windows
     browser (WSL2 forwards localhost) so the real GPU is used. Playwright runs headless inside
     WSL with software rendering: good for smoke tests, **not** for frame-rate measurements.
     All performance numbers in S10 and S15 are taken in the Windows browser.
   - **Claude Code sessions run inside WSL** from `~/dev/lcmsworld-web`. Session memory does not
     carry over from Windows sessions; this file and `PROGRESS.md` are the record.
2. **Toolchain. Resolved 2026-11-11:** the user approved installing and updating all required
   build tools. `scripts/setup-machine.sh` installs: apt packages (`build-essential`,
   `pkg-config`, `curl`, `git`, `rsync`, `unzip`), Rust stable via rustup with the
   `wasm32-unknown-unknown` target, `wasm-pack`, and Node 24 from NodeSource. (A Windows-side
   Rust install also exists on the first machine from an earlier attempt; it is unused.)
   The user has not used Rust before, so S0 must leave a short "how to build and run" section
   in `README.md` and the supervisor should explain Rust-specific output when reporting.
3. **Real test data. Resolved 2026-11-11:** real files are in `D:\mzml` on the first machine,
   seen from WSL as `/mnt/d/mzml` (`$LCMS_TESTDATA`). Read-only: never write there. Outputs go
   in `testdata/out/` inside the working copy (git-ignored):

   | File | Size | Mode | Converter | Use |
   |---|---|---|---|---|
   | `test.mzml` | 41 MB | centroid, 64-bit, uncompressed, only 2 spectra | TestFileParser | Very large single scans; first real-file smoke test |
   | `datasetA_profile.mzML` | 341 MB | profile, 5,002 spectra | ThermoRawFileParser | Main development file; different converter from the others |
   | `datasetB_centroid.mzML` | 2.7 GB | centroid, 100,650 spectra | msconvert (pwiz) | Centroid at scale; mostly MS2, so tests skipping |
   | `datasetB_noncent.mzML` | 5.8 GB | profile, 21,814 spectra | msconvert (pwiz) | "Large" file for S15. Over 4 GB: proves 64-bit offsets work in WebAssembly and JavaScript |

   Stages S2–S4 use synthetic data; from S5 on, every stage's checks also run on the 341 MB file,
   and S5, S13 and S15 run on all four.

### A5. Standing rules for every agent

1. **Consult the C++ when a design decision is not covered here.** The original source is at
   `$LCMS_CPP_SRC` (A4 item 1; on Windows `D:\Dropbox\lcmsworld\lcmsWorld\src`), shaders in `../files/*.txt`.
   Part F maps topics to files. Match its behaviour unless this plan says otherwise; record what
   you found and what you chose in `DECISIONS.md` (one dated entry per decision).
2. **The C++ tree is read-only.** Never edit, build into, or delete anything under
   `lcmsworld\` other than this project's own folder.
3. **Part B is normative.** If code and Part B disagree, the code is wrong. If Part B is wrong
   or incomplete, stop and tell the supervisor; the supervisor updates Part B first, then code.
4. **Dependencies.** Use only those listed in B2. Adding one needs supervisor approval and a
   `DECISIONS.md` entry.
5. **Every stage ends green:** `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`,
   and (once the viewer exists) `npm run typecheck`, `npm run lint`, `npm test` all pass.
6. **No silent truncation or fallback.** Unsupported input (Numpress, non-monotonic RT, no MS1
   scans) must produce a clear error naming the problem, as the C++ does (`Builder.cpp`, error
   strings in `makeLandscape`).
7. **Little-endian everywhere.** All binary reads/writes state endianness explicitly
   (`to_le_bytes`, `DataView(..., true)`).
8. **No network access** except package installs in S0 and tests against `localhost`.
9. **Work only on your stage.** Do not start later stages or refactor earlier ones; report
   problems in earlier stages to the supervisor.
10. **Report honestly.** Say what was run and what the output was. A check that was not run is
    reported as not run.

---

## Part B — Architecture and format

### B1. Repository layout

```
lcmsworld-web/
  PLAN.md  PROGRESS.md  DECISIONS.md  README.md
  Cargo.toml                     # workspace
  crates/
    lcms-core/                   # no I/O assumptions; builds for native and wasm32
      src/lib.rs
      src/format.rs              # header, directory, TIDX, SCAN, tile payload encode/decode
      src/mzml.rs                # streaming mzML reader
      src/builder.rs             # strips, node recursion, reduce, root pyramid
      src/reader.rs              # open/read an .lcms through a ByteSource trait
      src/verify.rs              # fidelity + structural checks
      src/synth.rs               # synthetic data + mzML writer (for tests)
    lcms-cli/                    # native binary `lcms`
    lcms-wasm/                   # wasm-bindgen wrapper around lcms-core builder
  viewer/
    index.html  package.json  vite.config.ts  tsconfig.json
    src/main.ts
    src/format/                  # TS decoder for header, META, TIDX, SCAN, tile payloads
    src/io/                      # ByteSource: HttpRangeSource, BlobSource
    src/tiles/                   # tile tree, LOD selection, request queue, caches
    src/workers/tileWorker.ts    # fetch + inflate + parse
    src/workers/buildWorker.ts   # runs the wasm builder, writes OPFS
    src/render/                  # gl helpers, shaders, grid renderer, exact renderer, axes
    src/camera/                  # orbit camera, input
    src/pick/                    # ray march, nearest peak
    src/ui/                      # panels, sliders, read-out, status
    tests/                       # vitest unit tests
    e2e/                         # Playwright tests
  testdata/
    synth/                       # generated, git-ignored
    out/                         # builds of the real files in $LCMS_TESTDATA, git-ignored
```

### B2. Allowed dependencies

Rust (latest stable versions): `quick-xml`, `flate2` (default pure-Rust backend),
`miniz_oxide` (pinned directly in `lcms-core` so Cargo workspace feature unification with
`timsrust` → `parquet` → `flate2/zlib-rs` cannot change deflate bytes between native and
WASM; approved by the user on 2026-12-12), `base64`,
`serde`, `serde_json`, `thiserror`, `anyhow` (cli only), `clap` (cli only), `wasm-bindgen`,
`js-sys`, `console_error_panic_hook` (wasm only). Dev: `tempfile`.
`timsrust` (`=0.6.8`, in the native-only crate `lcms-tims` and nothing else; approved by the
user on 2026-12-11 for `PLAN_MOBILITY`).

TypeScript: `vite`, `typescript`, `vitest`, `eslint` + `typescript-eslint`, `gl-matrix`,
`fflate`, `@playwright/test`.

Tools: Rust stable + target `wasm32-unknown-unknown`, `wasm-pack`, Node ≥ 20.

### B3. Units and conventions

- m/z: `f64`, exactly as decoded from the mzML (a 32-bit source array is widened to f64).
- Intensity: `f32` (a 64-bit source array is narrowed to f32).
- Retention time: `f64` **seconds** in the file. The UI displays minutes (as the C++ does).
- Scan = one MS1 spectrum. `scan_id` = 0-based index into the SCAN table (MS1 scans in file order).
- All offsets are absolute byte offsets from the start of the file.
- All multi-byte values little-endian. Reserved fields are written as zero and ignored on read.

### B4. `.lcms` v1 file layout

```
[Header 64 bytes][tile payloads ...][META][TIDX][SCAN][Directory]
                                    ^ tail_offset
```

Tile payloads are appended as they are produced. The tail is written last; then the header is
rewritten in place. A viewer opens a file with two reads: bytes `[0,64)`, then
`[tail_offset, file_length)`.

**Header (64 bytes at offset 0)**

| Offset | Type | Field | Notes |
|---|---|---|---|
| 0 | 8 bytes | magic | ASCII `LCMSWEB` followed by one zero byte |
| 8 | u32 | version | 1 |
| 12 | u32 | header_size | 64 |
| 16 | u64 | directory_offset | |
| 24 | u32 | directory_length | bytes |
| 28 | u32 | section_count | |
| 32 | u64 | file_length | total bytes; mismatch with actual size = truncated file |
| 40 | u32 | flags | bit 0 = build complete. Written as 0 at start, 1 at the end |
| 44 | u64 | tail_offset | offset of the first tail section |
| 52 | 12 bytes | reserved | |

**Directory**: `section_count` entries of 32 bytes: `tag [u8;4]`, `encoding u32` (0 = raw,
1 = zlib), `offset u64`, `length u64` (stored bytes), `raw_length u64` (bytes after decoding).

Required sections: `META` (raw UTF-8 JSON), `TIDX` (zlib), `SCAN` (zlib). Readers ignore
unknown tags (later phases add sections).

**META** — JSON object. Required keys:

```
format_version: 1
builder: "lcms-core x.y.z"
source: { name, size_bytes }
options: { min_intensity: number|null, ms_level: 1 }
faithful: boolean          // true iff no point was dropped or altered
spectrum_mode: "profile" | "centroid" | "mixed"
mz_min, mz_max             // f64, over all stored points
rt_min, rt_max             // seconds; rt_max is rt_end of the last scan
intensity_max              // f32
scan_count, point_count
grid_w, grid_h             // constants used by the builder (128, 64)
leaf_max_points
gap_mz                     // profile connection threshold in m/z units (see B6)
```

**TIDX** — after decoding: `tile_count u32`, `root_count u32`, `record_size u32` (= 80),
`reserved u32`, then `tile_count` records of 80 bytes:

| Offset | Type | Field | Notes |
|---|---|---|---|
| 0 | u64 | offset | of the stored payload |
| 8 | u32 | length | stored bytes |
| 12 | u32 | raw_length | bytes after decoding |
| 16 | u8 | kind | 0 = grid, 1 = exact |
| 17 | u8 | encoding | 0 = raw, 1 = zlib |
| 18 | u16 | level | 0 for top-level roots, +1 per generation |
| 20 | u32 | first_child | tile index, or 0xFFFFFFFF if none |
| 24 | u16 | child_count | children are contiguous: `first_child .. first_child+child_count` |
| 26 | u16 | grid_w | grid tiles only, else 0 |
| 28 | u16 | grid_h | grid tiles only, else 0 |
| 30 | u16 | reserved | |
| 32 | f64 | mz_min | |
| 40 | f64 | mz_max | |
| 48 | f64 | rt_min | seconds |
| 56 | f64 | rt_max | seconds |
| 64 | f32 | max_intensity | max over all real points under this tile |
| 68 | u32 | n_points | real points under this tile |
| 72 | 8 bytes | reserved | |

Tiles `0 .. root_count-1` are the top-level roots, in time order. Exact tiles always have
`child_count = 0`. Grid tiles always have `child_count ≥ 1`.

**SCAN** — after decoding: `scan_count u32`, `record_size u32` (= 32), then records:
`rt f64`, `rt_end f64`, `spectrum_index u32` (0-based position in the mzML spectrum list),
`n_points u32`, `tic f32` (sum of intensities), `reserved u32`.
`rt_end` is the `rt` of the next MS1 scan. For the final scan it is `rt + (rt − previous rt)`,
or `rt + 1.0` if the file has a single scan.

**Grid tile payload** (before encoding):

```
u16 w, u16 h, u32 reserved
f32 row_rt[h]        // centre time of each row, seconds relative to the tile's rt_min
f32 value[w*h]       // row-major: index = row*w + col
```

Column `c` covers m/z `[mz_min + c·d, mz_min + (c+1)·d)` with `d = (mz_max − mz_min)/w`.
A value is the **maximum intensity of the real points** falling in that cell (0 if none).
`w` is always `grid_w`; `h ≤ grid_h`.

**Exact tile payload** (before encoding):

```
u32 n_scans, u32 n_points
n_scans × { u32 scan_id, u32 point_offset, u32 point_count }   // ascending scan_id
zero padding to the next multiple of 8 bytes
f64 mz[n_points]
f32 intensity[n_points]
```

Within a scan, points are in ascending m/z. A scan's block start/end times come from the SCAN
table (`rt`, `rt_end`). An exact tile's `rt_min` is the `rt` of its first scan and `rt_max` the
`rt_end` of its last scan. A point with m/z `x` belongs to the tile whose `[mz_min, mz_max)`
contains it (the right-most sibling also includes its own `mz_max`).

### B5. Builder algorithm

Constants: `GRID_W = 128`, `GRID_H = 64`, `LEAF_MAX_POINTS = 16384`,
`STRIP_MAX_POINTS = 6_000_000`, `STRIP_MAX_SCANS = 512`, `ROOT_FANOUT = 4`, `ROOT_MAX = 8`,
`MAX_DEPTH = 24`, tile zlib level 4.

This is the C++ scheme (`Builder::makeTiles`: reduce the region to a coarse grid, split,
recurse, stop at a leaf of real data) with two changes: memory is bounded by a point budget per
strip rather than a fixed 2,970 scans (`MZLoader.h:13`), and a pyramid is built above the strip
roots so the number of always-loaded roots stays small.

1. **Read.** Pull MS1 scans from the mzML reader one at a time. Append a SCAN record for each;
   fill the previous record's `rt_end`. Reject RT that is not strictly increasing.
2. **Strip.** Accumulate scans until adding the next would exceed `STRIP_MAX_POINTS` or
   `STRIP_MAX_SCANS` (a strip always holds at least one scan). Hold the next scan back so the
   strip's last `rt_end` is known. Build the strip, write its tiles, free it.
3. **Node(scans s0..s1, m/z lo..hi, depth).** For each scan find its point sub-range in
   `[lo,hi)` by binary search. Let `n` = total points.
   - `n == 0`: no tile.
   - `n ≤ LEAF_MAX_POINTS` or `depth ≥ MAX_DEPTH`: write an **exact** tile.
   - otherwise write a **grid** tile for the node, then split and recurse:
     `st = 4 if scans ≥ 32, 2 if scans ≥ 8, else 1`; `sm = 16 / st`. m/z boundaries are uniform
     across `[lo,hi)`; time boundaries divide the scans into `st` groups of near-equal count.
     Children are the non-empty results. If exactly one child results and it is a grid over the
     same scans, keep it (do not collapse) — simplicity over tile count.
   - The strip root is `Node(all scans, [strip mz_min, strip mz_max + ε], depth 0)`. If the
     strip root would itself be an exact tile, that is allowed.
4. **Grid reduction.** `h = min(GRID_H, scans)`; row `r` holds scans
   `s0 + ⌊r·n/h⌋ .. s0 + ⌊(r+1)·n/h⌋`. `row_rt[r]` = midpoint of (first scan's `rt`, last
   scan's `rt_end`) minus the tile's `rt_min`. Each cell = max intensity of its points.
   (The C++ `MZData::reduce` also spreads values into neighbouring buckets; not in MVP.)
5. **Root pyramid.** Keep every strip root's grid in memory. While there are more than
   `ROOT_MAX` roots: group consecutive roots in fours; each group becomes a parent grid tile
   whose bbox is the union. Parent rows: concatenate the children's rows in time order, then
   merge consecutive rows (max) down to at most `GRID_H`, recomputing `row_rt` as the midpoint of
   the merged span. Parent columns: map each child cell's centre m/z to a parent column, take
   max. A strip root that is an exact tile contributes a grid computed from its points.
6. **Finish.** Assign `level` by breadth-first depth from the top roots and write TIDX in
   breadth-first order so every node's children are contiguous. Write META, TIDX, SCAN,
   Directory; rewrite the header with `flags = 1`.

Output goes through `trait Sink { fn write_at(&mut self, offset: u64, data: &[u8]) -> Result }`.
Input comes through `std::io::Read`. Neither side assumes a filesystem.

### B6. Spectrum mode and `gap_mz`

Each spectrum declares profile (`MS:1000128`) or centroid (`MS:1000127`). META records
`profile`, `centroid`, or `mixed`. For profile data the viewer joins consecutive points of a
scan into a continuous cross-section **only if** their m/z gap ≤ `gap_mz`; otherwise each point
is an isolated block. The builder sets `gap_mz` = 5 × the median m/z spacing between consecutive
points over the first 100 MS1 scans (0 for centroid data). This replaces the C++
`zeroConnectThreshold` (`MZLoader.cpp:29`); consult that code if the rule needs tuning.

### B7. Viewer architecture

**World coordinates** (computed in JavaScript doubles, camera-relative, then cast to float):

- x = (mz − target.mz) · kx · sx, with kx = (16/9) / (mz_max − mz_min)
- z = (rt − target.rt) · kz · sz, with kz = 1 / (rt_max − rt_min)
- y = t(I) · HEIGHT · sy, with HEIGHT = 0.35

The 16:9 footprint matches the C++ (`Landscape.cpp:51`). `sx, sy, sz` are the stretch factors
from sliders mapped as in the C++ (`gui_lcms.cpp:340`): slider `s ∈ [−10,10]`,
`scale = s < 0 ? 1/(1−s) : 1+s`.

**Height function** (same order of operations as `files/vertex.txt`: scale, clamp, transform):

```
n = min(I · gain / intensity_max, clampN)      // gain ≥ 1 from "intensity scale"; clampN ∈ (0,1]
linear: t = n      sqrt: t = sqrt(n)      log: t = log2(1 + n·intensity_max) / log2(1 + intensity_max)
colour coordinate = t / t(clampN)
```

**Grid tiles on the GPU.** One `R32F` 2D array texture, `GRID_W × GRID_H × LAYERS`
(`LAYERS = min(MAX_ARRAY_TEXTURE_LAYERS, 2048)`); one `R32F` 2D texture `GRID_H × LAYERS` for
`row_rt`. A tile owns a layer while resident. One shared mesh of `GRID_W × GRID_H` vertices
(attribute = integer column,row) plus a skirt ring that drops to y = 0. The vertex shader reads
height with `texelFetch` (no filtering extension needed), clamps column/row to the tile's
`w,h`, and places edge vertices on the tile's bbox edges so neighbours meet. Normals come from
`dFdx/dFdy` of world position in the fragment shader (flat shading, replacing the C++ geometry
shader `files/Geometry.txt`).

**Exact tiles on the GPU.** One vertex buffer per tile, 16 bytes per point:
`(dmz f32, intensity f32, rt0 f32, rt1 f32)` — m/z relative to the tile's `mz_min`, times in
seconds relative to the tile's `rt_min` — plus one trailing dummy point with `rt0 = −1`.
Drawn with `drawElementsInstanced` using a shared unit box (8 corners; top, four sides; no
bottom). Instance attribute A reads point `i`; attribute B reads point `i+1` from the same
buffer (offset +16). In the shader: if B is in the same scan (`B.rt0 == A.rt0`), profile mode is
on, and `B.dmz − A.dmz ≤ gap_mz`, the box spans A→B in m/z with top heights `I_A` and `I_B`;
otherwise it is a stick centred on A whose half-width is one pixel at the target distance. In
both cases the box runs from `rt0` to `rt1` at constant height — the "block that runs at the
same m/z until the next scan".

**CPU copies.** Resident grid tiles keep their `Float32Array`; resident exact tiles keep
`mz: Float64Array`, `intensity: Float32Array` and the scan records. These serve picking and the
read-out; the read-out never uses GPU-rounded values.

**LOD selection (each frame).** Depth-first from the roots:

```
visit(t): if bbox(t) outside frustum → return
          px = on-screen size of t's ground rectangle (pixels, larger of width/height)
          if t has children and px > 1500/detail:
              if all children resident → visit each child
              else → request missing children (priority px); draw t
          else draw t
```

`detail ∈ [1,10]`, default 5 (C++ `Settings::detail`). A parent is drawn until **all** its
children are resident, so there are never holes (C++ `canDraw`, `Landscape.cpp:1587-1689`).

**Loading.** A pool of 3 tile workers. Queue ordered by priority, rebuilt each frame; queued
requests no longer wanted are dropped; in-flight HTTP requests for unwanted tiles are aborted.
At most 6 in flight.

**Memory.** Roots are pinned. Budgets: grid = number of layers; exact = 256 MB of vertex buffers.
When over budget, evict least-recently-drawn tiles that have no resident children, down to 90%.
The budget never grows (contrast `Landscape.cpp:1943-2000`).

**ByteSource.** `read(offset, length): Promise<ArrayBuffer>` with two implementations:
`HttpRangeSource` (`fetch` with a `Range` header; must verify status 206) and `BlobSource`
(`blob.slice().arrayBuffer()`, used for picked files and OPFS files).

---

## Part C — MVP stages

Each stage lists: **Goal**, **Do** (worker instructions), **Done when** (supervisor checks).
Stages run in order except where "can run in parallel with" is stated. Difficulty marks:
★ routine, ★★ needs care, ★★★ use the strongest available agent and review line by line.

### S0 — Environment and scaffold ★

**Goal:** a repository that builds an empty Rust workspace and an empty viewer.

**Do**
1. All commands run inside WSL. Run `bash scripts/setup-machine.sh` from the Dropbox seed
   folder (`"$LCMS_DROPBOX/lcmsworld-web"`) and confirm it exits 0 (see `SETUP.md`).
2. Create the working copy: `mkdir -p ~/dev/lcmsworld-web`; copy `PLAN.md`, `SETUP.md`, `AGENTS.md` and
   `scripts/` from the seed folder into it; `chmod +x scripts/*.sh`; `git init -b main`.
   Add `.gitattributes` with `* text=auto eol=lf` (shell scripts must keep LF line endings).
   Keep the scripts and `SETUP.md` current: any stage that adds a tool, a build-output folder
   or a machine-specific path updates them (and the exclude list in `save-to-dropbox.sh`).
3. Create the layout in B1: workspace `Cargo.toml`; three crates with empty `lib.rs`/`main.rs`;
   `viewer/` via Vite's vanilla-ts template; add dev dependencies from B2.
4. npm scripts in `viewer/package.json`: `dev`, `build`, `typecheck` (`tsc --noEmit`), `lint`,
   `test` (`vitest run`), `e2e` (`playwright test`), `wasm`
   (`wasm-pack build ../crates/lcms-wasm --target web --out-dir ../../viewer/src/wasm-pkg`).
5. `.gitignore`: `target/`, `node_modules/`, `dist/`, `testdata/synth/`, `testdata/out/`,
   `viewer/src/wasm-pkg/`.
6. Create `PROGRESS.md` (table: stage, status, date, notes) and empty `DECISIONS.md`.

**Done when**
- `rustc --version`, `wasm-pack --version`, `node --version` (≥ 20) all print versions.
- `cargo build --workspace` and `cargo test --workspace` succeed.
- `cd viewer && npm run typecheck && npm run build` succeed.
- `git status` shows no ignored build output staged.
- The working copy is under `$HOME` (`pwd` does not start with `/mnt/`).
- After the user agrees to the first commit: `git init --bare "$LCMS_DROPBOX/lcmsworld-web.git"`,
  `git remote add dropbox "$LCMS_DROPBOX/lcmsworld-web.git"`, then `bash scripts/save-to-dropbox.sh`
  succeeds, and a fresh `git clone "$LCMS_DROPBOX/lcmsworld-web.git" /tmp/clonecheck` builds
  with `cargo build --workspace` (proves another computer can pick the project up).
- The Dropbox mirror contains source only: no `target`, `node_modules` or `.git` inside it.
- `README.md` has a "build and run" section and links to `SETUP.md`.

### S1 — Format module ★★

**Goal:** `lcms-core::format` encodes and decodes everything in B4, with round-trip tests.

**Do**
1. Structs: `Header`, `DirEntry`, `Meta` (serde), `TileRecord`, `ScanRecord`, `GridTile`,
   `ExactTile { scans: Vec<ExactScan>, mz: Vec<f64>, intensity: Vec<f32> }`.
2. For each: `encode(&self) -> Vec<u8>` and `decode(&[u8]) -> Result<Self, FormatError>`.
   Decoders validate sizes, magic, version, `record_size`, and that payload lengths match counts.
3. `compress(&[u8]) -> Vec<u8>` / `decompress(&[u8], raw_len) -> Result<Vec<u8>>` using zlib
   format (so browsers and `fflate.unzlibSync` can read it).
4. Constants from B5 in one `consts` module.
5. Unit tests: round-trip each struct; decoding truncated or corrupted bytes returns an error and
   never panics; byte-for-byte golden test of a small hand-built header (hex in the test).

**Done when**
- `cargo test -p lcms-core format` passes with ≥ 12 tests.
- Supervisor compares every field offset and type in `format.rs` against the tables in B4.
- `grep -n "unwrap()\|expect(" crates/lcms-core/src/format.rs` shows none outside tests.

### S2 — Streaming mzML reader ★★★

**Goal:** `MzmlReader<R: Read>` yielding MS1 scans one at a time with bounded memory.

**Do**
1. API: `MzmlReader::new(reader) -> Result<Self>`;
   `next_scan(&mut self) -> Result<Option<Scan>>` where
   `Scan { spectrum_index: u32, rt_seconds: f64, mode: Profile|Centroid|Unknown, mz: Vec<f64>,
   intensity: Vec<f32> }`; `bytes_consumed() -> u64` for progress.
2. Use `quick-xml` in streaming mode over a `BufReader` (1 MB buffer). Never load the document.
3. Handle, by accession (reference: `MzmlLoader.cpp:263-381`):
   - `MS:1000511` ms level → skip the spectrum unless 1. For skipped spectra do **not**
     base64-decode binary data.
   - `MS:1000016` scan start time; unit `UO:0000031` minutes (×60) or `UO:0000010` seconds.
     If no unit is given assume minutes (record in `DECISIONS.md` after checking the C++).
   - `MS:1000127` centroid, `MS:1000128` profile.
   - In `binaryDataArray`: `MS:1000514` m/z array, `MS:1000515` intensity array,
     `MS:1000523` 64-bit float, `MS:1000521` 32-bit float, `MS:1000574` zlib,
     `MS:1000576` no compression. Other array types are ignored.
   - Numpress (`MS:1002312`, `MS:1002313`, `MS:1002314`, `MS:1002746`–`MS:1002748`) →
     `Err(Unsupported("MS-Numpress compression"))`.
   - `referenceableParamGroup` definitions and `referenceableParamGroupRef` uses: apply the
     group's cvParams as if written inline.
4. Validate: m/z and intensity arrays have equal length (else error naming the spectrum index);
   if m/z is not ascending, sort the pair by m/z and count it in a `warnings` field.
5. Works for indexed and non-indexed mzML (ignore the index wrapper and trailing index list).
6. Empty MS1 spectra are yielded with empty arrays (the builder records the scan).
7. Tests use hand-written mzML strings in the test module: 64-bit+zlib, 32-bit uncompressed,
   mixed MS1/MS2, minutes vs seconds, param groups, Numpress error, mismatched lengths error,
   empty spectrum.

**Done when**
- `cargo test -p lcms-core mzml` passes with ≥ 10 tests covering every bullet in step 3.
- Reader compiles for wasm: `cargo build -p lcms-core --target wasm32-unknown-unknown`.
- Supervisor confirms by reading the code that MS2 binary data is skipped without decoding and
  that no code path reads the whole input into memory.

### S3 — Synthetic data generator ★ (can run in parallel with S2)

**Goal:** deterministic test data with known ground truth.

**Do**
1. `synth::generate(params) -> Vec<Scan>` with a seeded simple PRNG (implement a small
   xorshift; no `rand` crate): `n_scans`, `mz_range`, `mode` (profile: regular m/z grid with
   gaussian peaks and zero-intensity gaps removed; centroid: sparse sorted peaks), a set of
   "features" (gaussian in m/z and RT), irregular scan spacing (±30%), optional MS2 scans
   interleaved (which the reader must skip).
2. `synth::write_mzml(scans, writer, options)` with options: 32/64-bit, zlib on/off, indexed
   wrapper on/off, RT in minutes or seconds.
3. Presets: `tiny` (20 scans, ~2k points), `small` (300 scans, ~1M points), `big`
   (configurable target size in MB, for throughput tests).

**Done when**
- Unit test: `write_mzml` → `MzmlReader` returns identical scans (bit-exact m/z as f64,
  intensity as f32) for each option combination (needs S2).
- Same seed gives byte-identical output on two runs.

### S4 — Builder ★★★

**Goal:** `builder::build(reader, sink, options, progress) -> Result<BuildSummary>` implementing B5.

**Do**
1. Implement exactly B5 steps 1–6. Keep the functions small and separately tested:
   `partition_scans`, `split_node`, `reduce_grid`, `write_exact`, `merge_roots`, `finish`.
   Input is a trait, not the mzML reader directly:
   `trait ScanSource { fn next_scan(&mut self) -> Result<Option<Scan>>; fn bytes_consumed(&self) -> u64; }`
   implemented by `MzmlReader`. (Phase 5 adds a pipe source for vendor files and live data.)
   For the same reason the builder must stay append-only: never seek back into tile data.
2. `Sink` trait as in B5; provide `FileSink` (native, `cfg(not(target_arch = "wasm32"))`) and
   `VecSink` (tests).
3. `options`: `min_intensity: Option<f32>` (drop points below; sets `faithful = false`), and
   overrides for the B5 constants (tests use small values such as `LEAF_MAX_POINTS = 64` to
   force deep trees on tiny data).
4. `progress(bytes_consumed, scans_done)` called once per strip.
5. Memory: at most one strip's points, the next held scan, all `TileRecord`s, the SCAN table and
   the root grids. Do not keep tile payloads after writing.
6. Errors: no MS1 scans → `NoMs1Data`; RT not increasing → `NotSequential { spectrum_index }`.
7. Tests (with `VecSink` + `reader.rs` from S5 step 1, or decode directly):
   - tiny/small synthetic → file decodes; header `flags = 1`; `file_length` correct.
   - every structural invariant listed in S5 `verify` holds.
   - with forced small constants, tree depth ≥ 3 and root pyramid has ≥ 2 levels.
   - single-scan file; file whose strip root is an exact tile; all-empty scans → `NoMs1Data`.

**Done when**
- `cargo test -p lcms-core builder` passes.
- `cargo build -p lcms-core --target wasm32-unknown-unknown` succeeds.
- Supervisor reads `builder.rs` against B5 point by point and checks the split rule, the row
  grouping formula, the half-open m/z rule and the `rt_end` handling at strip boundaries.

### S5 — Reader, verifier and CLI ★★

**Goal:** a native `lcms` tool that builds, inspects and proves fidelity.

**Do**
1. `reader.rs`: `trait ByteSource { fn read(&mut self, offset, len) -> Result<Vec<u8>> }`,
   `LcmsFile::open(source)` (header → tail → META/TIDX/SCAN), `read_tile(index) -> Tile`.
2. `verify.rs`:
   - **Structure:** children contiguous and in range; each child bbox inside its parent's;
     grid `max_intensity` = max of children's; `n_points` = sum of children's; max cell of a
     grid = its `max_intensity`; roots' `n_points` sum = META `point_count`; exact tiles have
     ascending scans and ascending m/z within a scan and all points inside the bbox;
     payload offsets/lengths inside the file and non-overlapping.
   - **Fidelity** (given the source mzML): for every scan compute `(count, Σ hash(mz_bits,
     intensity_bits))` with wrapping 64-bit addition, once from the mzML and once from all exact
     tiles; every scan must match, and SCAN `rt` must equal the mzML value. Constant memory per
     scan. When `faithful` is false, apply the same `min_intensity` filter to the mzML side.
3. CLI subcommands (clap):
   - `lcms build <in.mzML> [-o out.lcms] [--min-intensity X]` — prints progress, MB/s, summary.
   - `lcms info <file.lcms>` — META, tile counts by kind and level, compression ratio.
   - `lcms verify <file.lcms> [--source in.mzML]` — exit code 0 only if all checks pass.
   - `lcms gen-mzml --preset tiny|small|big [--mb N] [--centroid] [--f32] [--no-zlib] -o f.mzML`
   - `lcms dump-tile <file.lcms> <index>` — human-readable tile contents (first 20 values).

**Done when** (supervisor runs these)
```
cargo run -p lcms-cli --release -- gen-mzml --preset small -o testdata/synth/small.mzML
cargo run -p lcms-cli --release -- build testdata/synth/small.mzML -o testdata/synth/small.lcms
cargo run -p lcms-cli --release -- verify testdata/synth/small.lcms --source testdata/synth/small.mzML
```
- `verify` exits 0 and reports every scan matched. Repeat with `--centroid` and `--f32 --no-zlib`.
- Corrupt one byte in the middle of `small.lcms` (copy first) → `verify` exits non-zero.
- `gen-mzml --preset big --mb 1000` then `build`: record MB/s and peak memory in `PROGRESS.md`.
  Peak memory must stay under 1 GB regardless of input size.
- `build` + `verify --source` pass on each of the four files in `$LCMS_TESTDATA` (A4). Record for each:
  time, MB/s, peak memory, output size, tile counts. Any file that fails gets a reduced fixture
  reproducing the failure and a fix before S6 starts.
- All file offsets and lengths are `u64` in Rust; `grep -n "as u32\|as usize" crates/lcms-core/src`
  is reviewed by the supervisor for any truncation of an offset (the 5.8 GB file must work).

### S6 — Viewer foundation ★★

**Goal:** the viewer opens a `.lcms` and has the tile tree in memory. Nothing drawn yet.

**Do**
1. `io/ByteSource.ts` with `HttpRangeSource` and `BlobSource` (B7). `HttpRangeSource` throws a
   clear error if the server answers 200 instead of 206 ("server does not support range requests").
2. `format/`: TypeScript decoders mirroring S1 for header, directory, META, TIDX, SCAN, grid
   and exact payloads, using `DataView` with explicit little-endian and `fflate.unzlibSync`.
   TIDX and SCAN decode into struct-of-arrays typed arrays (not one object per tile).
3. `tiles/TileTree.ts`: accessors by tile index (bbox, kind, children range, level).
4. `main.ts`: open from `?url=`, from a file input, or from drag-and-drop of a `.lcms`; show META
   as text on the page.
5. Copy `testdata/synth/tiny.lcms` into `viewer/tests/fixtures/` (commit it; it is small).
   vitest: decode the fixture; totals match META; a known tile's values match
   `lcms dump-tile` output pasted into the test.

**Done when**
- `npm test` passes; `npm run typecheck` clean.
- `npm run dev`, open `http://localhost:5173/?url=/fixtures/tiny.lcms` (serve fixtures from
  `public/`) → META is shown. Dropping `small.lcms` on the page shows its META.
- `curl -s -o /dev/null -w "%{http_code}" -r 0-63 http://localhost:5173/fixtures/tiny.lcms` prints 206.

### S7 — WebGL context, camera, ground ★★

**Goal:** an orbit camera around an empty 16:9 ground rectangle.

**Do**
1. `render/gl.ts`: create a WebGL2 context (`antialias: true`); compile/link helpers that throw
   with the shader log; handle `webglcontextlost`/`restored` by rebuilding GPU resources.
   Show a plain message if WebGL2 is unavailable.
2. `camera/OrbitCamera.ts`: state = target `{mz, rt}` (doubles), `distance`, `azimuth`,
   `elevation` (clamped 2°–89°). Perspective 45° FOV, `near = distance/100`,
   `far = distance·100`. Produces view/projection matrices in camera-relative world space (B7).
3. Input (match the C++ behaviour; see `Camera.cpp:168-318`, help text `gui_lcms.cpp:1262`):
   left-drag rotates about the target; right-drag moves the target over the ground; wheel
   zooms toward the target (multiplicative); double-click sets the target to the ground point
   under the cursor. Disable the context menu on the canvas. Arrow keys move the target;
   `W`/`S` zoom. Target is clamped to the data bbox.
4. Draw: background, the ground rectangle (dark, y = 0) and its outline. Render only when
   something changed (camera, data, size) — a `requestRender()` flag, not a free-running loop.
5. `coords.ts`: pure functions data↔world↔screen, unit-tested (round trips, stretch factors).

**Done when**
- vitest covers `coords.ts` and camera matrix basics (target projects to screen centre).
- Manual/Playwright: rectangle visible, all four controls work, resize keeps aspect correct.
- No continuous CPU use when idle (supervisor checks the frame counter stays still).

### S8 — Grid tile rendering ★★★

**Goal:** the root tiles of a file drawn as a lit, coloured surface with working stretch,
gain, clamp and transform uniforms.

**Do**
1. `render/GridRenderer.ts`: allocate the array texture and `row_rt` texture (B7); slot
   allocator (free list); `upload(slot, GridTile)` pads rows beyond `h` with zeros.
2. Shared mesh: `GRID_W × GRID_H` vertices with attribute `(col, row, skirt)`; indexed
   triangles; skirt ring duplicating the border with `skirt = 1`.
3. Vertex shader per B7: clamp `col,row` to `uSize−1`; height from `texelFetch`; x from column
   centre except column 0 → tile left edge and column `w−1` → tile right edge; z from `row_rt`
   except row 0 → 0 and row `h−1` → tile time extent; skirt vertices get y = 0; apply the height
   function from B7. Pass world position and the colour coordinate to the fragment shader.
4. Fragment shader: flat normal from derivatives; `colour = ramp(colourCoord)`; lighting =
   ambient 0.45 + diffuse from a fixed directional light, with a "uniform lighting" switch
   (C++ `flatLighting`); output opaque.
5. Colour ramp: a 256×1 RGBA texture generated in code from a small control-point table.
   Start with one ramp (dark blue → cyan → green → yellow → red → white).
6. Per-tile uniforms computed in doubles then cast: tile origin relative to camera target,
   world units per m/z cell, world units per second, `uSize`, `uLayer`, time extent.
7. Temporary wiring: on open, load all roots on the main thread and draw them.

**Done when**
- `small.lcms` shows a recognisable landscape with the synthetic features at the right m/z/RT
  (supervisor compares against the generator's feature list).
- Changing each uniform from the console (stretch x/z, gain, clamp, transform) updates the
  picture immediately with no tile reload.
- No visible gaps between adjacent root tiles at ground level.
- Playwright screenshot test: canvas is not blank (more than 5% non-background pixels).

### S9 — Streaming, LOD selection, memory ★★★

**Goal:** tiles load on demand as the camera moves; memory stays inside budget.

**Do**
1. `workers/tileWorker.ts`: message `{id, kind, encoding, offset, length, rawLength, source}`
   where `source` is `{url}` or `{blob}`. Fetch the range, inflate, decode, post back typed
   arrays with transfer. For exact tiles also build the 16-byte-per-point instance buffer (B7).
   Errors are posted back, not thrown.
2. `tiles/Loader.ts`: pool of 3 workers; priority queue; ≤ 6 in flight; `AbortController` for
   HTTP; retry once on network error, then mark the tile failed for 10 s.
3. `tiles/Selector.ts`: the `visit` algorithm in B7. Frustum test on the tile's box including
   its maximum possible height. Screen size from the projected ground rectangle; corners behind
   the camera count as "very large". Output: draw list + wanted list with priorities.
4. `tiles/Cache.ts`: resident set, `lastDrawnFrame`, pinned roots, budgets and eviction (B7).
   Evicting frees the GPU slot/buffer and the CPU arrays.
5. Status line: tiles resident (grid/exact), in flight, bytes fetched.
6. Replace the temporary root loading from S8 with this pipeline. Exact tiles are loaded and
   cached but drawn as nothing until S10 (selector treats them as drawable once resident).
7. Unit tests for the selector with a hand-built tree and fake camera: refines when close,
   never draws parent and child together, parent drawn while a child is missing, culls
   off-screen tiles.

**Done when**
- Zooming in on `small.lcms` shows detail increasing without holes or flicker; zooming out
  returns to coarse tiles.
- With budgets temporarily set tiny (16 grid layers, 4 MB exact), flying around never exceeds
  them and never crashes; status counts confirm.
- Throttled network (Chrome devtools "Slow 3G") on a `?url=` file: view stays complete at coarse
  detail and sharpens progressively.
- DevTools memory: 5 minutes of continuous movement shows no steady growth.

### S10 — Exact tiles as blocks ★★★

**Goal:** the finest level drawn as true-data blocks per B7.

**Do**
1. `render/ExactRenderer.ts`: shared unit-box geometry and index buffer; per-tile vertex array
   object binding the tile's instance buffer twice (attribute A at offset 0, attribute B at
   offset 16, both stride 16, divisor 1).
2. Vertex shader: box corner `(u, v, w)` ∈ {0,1}³; implement the connected/stick rule from B7;
   x from `dmz` (tile-relative) and the per-tile origin; z from `rt0`/`rt1`; height via the
   shared height function (same GLSL source as the grid shader — put it in one string and
   include it in both). Skip instances whose A has `rt0 < 0` (the dummy) by emitting a
   degenerate position.
3. Fragment shader: same colour and lighting as the grid shader.
4. Uniforms: `uProfile` (from META), `uGapMz`, `uStickHalfWidth` (one pixel at target distance
   converted to world x).

**Done when**
- Zoomed fully into `small.lcms` (profile): each scan is a distinct strip along time; within a
  scan the cross-section follows the profile points; block edges line up with scan times.
- Centroid file: isolated sticks, one per peak, each running to the next scan.
- Supervisor picks three points from `lcms dump-tile` and confirms a block exists at each
  position (using the read-out from S11 once available; until then by axis position).
- Transition from the deepest grid tile to exact tiles shows peaks in the same place.
- Frame time at the deepest zoom on the supervisor's machine is recorded in `PROGRESS.md`.

### S11 — Picking and nearest-peak read-out ★★★

**Goal:** the cursor finds the nearest real data point, marks it, and shows its true values.

**Do**
1. `pick/ray.ts`: mouse → ray in camera-relative world space → data-space ray.
2. `pick/surface.ts`: `heightAt(mz, rt)` from CPU copies of the tiles currently drawn: exact tile
   → the scan containing `rt`, height of the block covering `mz` (interpolated between
   connected points, or the stick if within its half-width, else 0); grid tile → cell value.
   Heights pass through the same height function as the shader (TypeScript twin, unit-tested
   against hand-computed values).
3. `pick/march.ts`: step along the ray from the point where it enters the data box to where it
   meets the ground (256 steps), find the first step under the surface, refine by 16 bisections.
   No hit → ground intersection.
4. `pick/nearest.ts`: at the hit `(mz, rt)`: if an exact tile is resident there, find the scan
   by binary search on the SCAN table, then within that scan and its two neighbours the point
   nearest to the hit, measured in screen pixels. Return `{exact: true, mz, rt, intensity,
   scanId}` from the CPU arrays. Otherwise return `{exact: false, ...}` with cell-centre values.
   (C++ reference: `MZData::findClosest`, `Landscape::findDataPoint`, `Landscape.cpp:2613`.)
5. Marker: one extra instanced box drawn over the found point in a contrasting colour, plus a
   thin vertical line to the ground.
6. Read-out panel: m/z with 5 decimal places, RT in minutes with 3 decimals, intensity in
   scientific notation, scan number (`scan_id` and mzML `spectrum_index`). When not exact, show
   "approximate — zoom in for real values" and no marker.
7. Run at most once per animation frame, only when the mouse moved or the view changed.
   Double-click now retargets the camera to the picked point.

**Done when**
- Unit tests: `heightAt`, march against a synthetic single-peak surface, `nearest` on a
  hand-built tile.
- For five points taken from `lcms dump-tile` on an exact tile, hovering shows identical m/z
  (to the displayed precision) and intensity. Supervisor also checks one value against the
  original mzML text (decode by hand with the CLI).
- Hovering the side of a tall peak selects that peak, not the ground behind it.
- Read-out updates stay smooth (no visible lag) while moving the mouse.

### S12 — Controls and axes ★★

**Goal:** the MVP user interface.

**Do**
1. Side panel (plain HTML, collapsible), mirroring the C++ `SlidersMenu`/`viewMenu`
   (`gui_lcms.cpp:373`, `:1157`): m/z stretch, time stretch, intensity stretch (each −10..10,
   mapping in B7); intensity scale (gain, logarithmic 1..10,000); maximum peak height (clamp,
   0.001..1 logarithmic); transform (Linear / Square Root / Log); amount of detail (1..10);
   uniform lighting; reset view.
2. Stretching happens about the camera target (the point under the target stays put).
3. Axes: tick marks and numeric labels along the two near ground edges at "nice" intervals
   that adapt to zoom; axis titles "m/z" and "time (min)". Labels are HTML elements positioned
   from projected points, hidden when off-screen. Keep it simple; full grid lines are Phase 2.
4. Persist control values and the last camera per file name in `localStorage` (try/catch).
5. Status bar: file name, loading count, read-out summary.

**Done when**
- Every control changes the view on the next frame with no tile reloads (supervisor watches the
  network panel while dragging sliders).
- LOD responds to stretch: stretching m/z ×10 brings in finer tiles.
- Reload restores settings and camera. Labels show correct values (check against read-out).

### S13 — In-browser build ★★★

**Goal:** drop an mzML on the page; it is converted in a worker to OPFS and opens in the viewer.

**Do**
1. `lcms-wasm`: `#[wasm_bindgen] pub fn build(read: &Function, input_len: f64, write: &Function,
   progress: &Function, options_json: &str) -> Result<String, JsValue>`.
   `read(offset, len) -> Uint8Array` backs a `std::io::Read` adapter; `write(offset, bytes)`
   backs a `Sink`. Returns the build summary as JSON. Install the panic hook.
2. `workers/buildWorker.ts`: receives the `File`. Reads with `FileReaderSync` in 8 MB slices.
   Creates `<name>.lcms` in OPFS and writes through `createSyncAccessHandle()`
   (`handle.write(bytes, {at: offset})`), `flush()` and `close()` at the end. Posts progress
   (bytes, MB/s, scans) at most 5 times a second. On error or cancel, deletes the partial file.
3. Before starting: `navigator.storage.estimate()`; refuse with a clear message if free space is
   less than the input size; call `navigator.storage.persist()`.
4. UI: one drop zone accepting `.mzML` and `.lcms`; progress bar with cancel; on completion open
   the OPFS file through `BlobSource`. "Save .lcms" button (download of the OPFS file).
   "Stored files" list (name, size, open, delete) so a converted file reopens instantly.
5. Friendly errors for: Numpress, no MS1 data, non-sequential RT, out of space, unsupported
   browser (no OPFS sync handles).

**Done when**
- `npm run wasm` builds. Dropping `small.mzML` builds and displays it.
- The saved `.lcms` passes `lcms verify --source small.mzML` (browser output is as faithful as
  native) and is byte-identical in size to the native build of the same input.
- A 1 GB synthetic mzML builds without the tab exceeding ~1.5 GB memory; throughput recorded in
  `PROGRESS.md` alongside the native figure.
- The 5.8 GB real file builds in the browser and opens (offsets beyond 4 GB cross the
  JavaScript/WebAssembly boundary as `f64`, never as 32-bit integers).
- Cancel mid-build leaves no file in the stored list. Works in Chrome/Edge and Firefox.

### S14 — Remote files and deployable build ★

**Goal:** a static bundle that can be hosted anywhere, with a demo file.

**Do**
1. `npm run build` produces `dist/` with relative asset paths (works from a sub-directory).
2. `?url=<path or absolute URL>` opens directly; add `#cam=` restore of the camera later (Phase 2).
3. Landing state: drop zone, stored files, and a "Load demo" button pointing at a bundled or
   configured demo `.lcms` URL.
4. `README.md`: how to build, how to host (server must support Range requests; cross-origin
   data needs CORS headers exposing `Content-Range`), how to pre-build files with the CLI.

**Done when**
- `npx serve dist` (or any static server) → demo loads; `?url=` works with a file in another folder.
- A server without Range support produces the explanatory error from S6.

### S15 — MVP acceptance ★★

**Goal:** evidence that the MVP is good enough to decide on Phase 2.

**Do / Done when** — the supervisor runs all of this and writes results to `PROGRESS.md`:

1. All standing checks green (A5 rule 5); Playwright smoke test passes headless.
2. Fidelity: `verify --source` passes on every available real file, native and browser builds.
3. Scale: the largest real file builds natively and in the browser; record time, MB/s, peak
   memory, output size versus input size.
4. Viewing: on the user's machine, the large file holds ≥ 30 frames per second at default
   detail while moving; first image appears < 2 s after opening an already-built file.
5. Exactness demo: three points chosen from the mzML (by hand, with another tool if available)
   are found in the viewer with matching m/z, RT, intensity.
6. Browsers: Chrome or Edge, and Firefox.
7. A short list of defects and rough edges, each tagged "fix before showing users" or "Phase 2".
8. Hand to the user with: demo instructions, the numbers above, and the Phase 2 proposal.

---

## Part D — Supervisor protocol

1. **Before each stage:** read the stage, Part B sections it cites, and `PROGRESS.md`. Brief the
   worker with: the stage text verbatim, the cited Part B sections verbatim, Part A5 verbatim,
   the repository path, and the exact files it may create or change.
2. **Agent choice:** ★ stages suit a simple agent. ★★ suit a simple agent with full review of the
   diff. ★★★ stages (S2, S4, S8, S9, S10, S11, S13) should be done by the strongest agent
   available or split into the numbered steps, each reviewed before the next.
   **Model assignment (the user has limited Fable use):** supervisor = Opus. Workers = Sonnet
   for ★ and ★★ stages. For ★★★ stages either use an Opus worker, or have Sonnet do one
   numbered step at a time with Opus reviewing each step before the next. Opus (not Sonnet)
   writes or line-reviews: the builder recursion and root pyramid (S4), the selector and
   eviction (S9), the exact-tile shader (S10), and picking (S11). Reserve Fable for: changes
   to Part B, a stage that has failed twice (rule 4), and the S15 review. Haiku is not used
   for code.
3. **After each stage:** run every "Done when" command yourself; never accept the worker's
   report in place of running it. Read the diff against Part B. Check A5 rules 3, 4, 6, 7.
   If a check cannot be run (no GPU, no real data), record it as **not run**, not as passed.
4. **On failure:** send the failing output back to the worker with the specific check. After two
   failed attempts, stop and reassess the stage design; update the plan before retrying.
5. **Record:** update `PROGRESS.md` (status, date, measured numbers, deviations) and
   `DECISIONS.md`. Commit once per passed stage, message `S<n>: <goal>` (confirm with the user
   that committing per stage is wanted).
6. **Plan changes:** any change to Part B or to a stage's scope is made in this file first, with
   a dated note under "Change log" at the end.
7. **Stop and ask the user** when: an A4 item is unresolved; a format change would invalidate
   files already built; a stage needs a dependency outside B2; MVP scope would grow.

---

## Part E — Later phases

Ordered by value. Each needs its own stage breakdown in the style of Part C before work starts.
C++ references are in Part F.

### Phase 2 — Parity with the C++ features users relied on

1. **Annotations / identifications.** Loaders for csv and tab-separated text (column names in
   the C++ `README.md`: m/z, rt, intensity, peptide/sequence, ptm, accession, score), mzIdentML,
   mzTab; then MaxQuant `evidence.txt`, FragPipe `psm.tsv`, DIA-NN reports. Internal table
   (sequence, mods, charge, m/z, RT, score, protein). Features to match: text filter, "select
   all filtered", merge same identifications, number shown, show closest annotation, highlight
   size (3D marker boxes), "mark annotations" radius (surface recolouring via a mask texture),
   labels. Needs a new `SPID` section (native spectrum ids per scan) so mzid spectrum references
   resolve to RT.
2. **Camera sharing and multiple views.** Split-screen panels sharing one camera;
   `BroadcastChannel` sync between tabs; camera string in the URL (`#cam=`), compatible in
   spirit with `Camera::to_string`. Sync in data coordinates, with an optional per-file RT offset.
3. **Display options.** Limit display to m/z/time ranges; "show small values"/base removal as a
   shader discard; full grid lines; axis numbering options; axis marker; background colour; the
   five C++ colour schemes (port `files/heatmap2*.bmp`); information panel layout.
4. **Screenshots.** Save current view; batch "screenshots of all annotations" as a zip.
5. **Builder options.** Noise removal threshold and negative threshold (C++ "Remove small
   values"); MS-Numpress decoding; non-indexed and unusual mzML variants found in testing.
6. **Negative intensities** with the separate colour column (C++ `vertex.txt`, `UV.x = 0.75`).

### Phase 3 — Performance and scale

1. Parallel build: several workers each building strips; one writer. No SharedArrayBuffer.
2. Better tile encoding: delta-encoded m/z, optional float16/log intensity for grid tiles;
   `encoding` field values 2+.
3. Grid reduction with neighbour spreading as in `MZData::reduce`; crack-free LOD borders.
4. Exact-level rendering cost: drop hidden faces, distance cap, impostors for sub-pixel blocks.
5. Touch and trackpad gestures; mobile memory budgets.

### Phase 4 — Beyond the original

Items from the C++ README "future features" and this design discussion: automatic RT
alignment across views; subtraction/difference mode; ion mobility as a fourth dimension;
MS2 display; hosted gallery of pre-built public datasets; embeddable viewer (iframe/URL);
live multi-user camera sync through a small relay; Thermo `.raw` through the native CLI
(or instruct users to convert); generic 2D data such as DEMs (the C++ "TOC"/GeoTIFF variants).

### Phase 5 — Server-side conversion and live acquisition

Requested by the user 2026-11-11. Not part of the MVP, but two MVP design points keep it
cheap (both already required by S4): the builder reads scans through a `ScanSource` trait, and
it only ever appends tiles, strip by strip.

1. **Watch-and-convert service** (`lcms watch <incoming-dir> <web-dir>`, native Rust, runs as a
   service on a server that can see the shared storage):
   - Detect new acquisitions. Treat a file as finished when its size and modification time
     have been stable for a configurable period, or when the vendor reader reports that
     acquisition has ended. Never modify or move anything in the incoming folder.
   - Convert to `<web-dir>/<name>.lcms` (write to a temporary name, rename when complete).
   - Maintain `<web-dir>/catalogue.json` (name, acquisition date, instrument, size, status,
     scan count). The viewer's landing page lists the catalogue; viewing stays static-file
     only (any web server with Range support; access control by the institution's proxy).
   - Retry and error reporting per file; a failed file never blocks the queue.
2. **Vendor files through a pipe adapter** (as the C++ did: `RawLoader.cpp` and a
   separate .NET reader):
   - A small adapter process per vendor writes scans to stdout; `lcms` reads them with a
     `PipeScanSource`. Use a **binary framed protocol** rather than decimal text: per scan a
     fixed header (spectrum index, MS level, RT seconds, mode, point count) followed by
     `f64` m/z and `f32` intensity arrays, little-endian. Lossless and faster than text.
   - Thermo first: a .NET 8 console app using Thermo's RawFileReader library (runs on Windows
     and Linux; check Thermo's licence terms for redistribution). MS1 only, same as mzML.
   - Other vendors later, where a reader library exists (Bruker timsTOF via its SDK; others
     generally need Windows and ProteoWizard).
3. **Live view while acquiring:**
   - Adapter `--follow` mode: keep reading the raw file while the instrument is still writing
     it, emitting each new MS1 scan. To be proven early: that Thermo's reader can follow an
     in-acquisition file over a read-only network share, and with what delay.
   - Builder **checkpoints**: after each strip, rebuild the root pyramid from the in-memory
     root grids, append a fresh tail (META, TIDX, SCAN, Directory), then rewrite the header to
     point at it, with `flags` bit 0 still clear. Old tails become dead space; a final pass
     writes the last tail and sets the flag. No format change is needed.
   - Viewer: when `flags` bit 0 is clear, re-read the header periodically (no HTTP caching),
     load the new tail, add the new tiles, and extend the time axis without resetting the
     camera. Show "acquiring" in the status bar.
   - Open details: provisional `rt_end` for the newest scan; `intensity_max` and the m/z
     range changing during a run (heights must not jump); strip size for live use (smaller
     strips give lower delay).
4. **Deployment notes:** instruments should acquire to their local disk (vendors advise against
   acquiring straight to a network path); a copy or read-only share feeds the server. Avoid
   installing software on the instrument PC unless the facility agrees.

---

## Part F — C++ reference map

Root: `$LCMS_CPP_SRC`, default `/mnt/d/Dropbox/lcmsworld/lcmsWorld/src`
(Windows: `D:\Dropbox\lcmsworld\lcmsWorld\src`). Read-only. Quote the path: it contains spaces.

| Topic | Where |
|---|---|
| LOD build recursion, tile sizes, split factors | `Builder.cpp` `Builder::makeTiles`, `makeLandscape` |
| Chunk size (scans per chunk) | `MZLoader.h:13` |
| Downsampling a region to a grid | `MZData.cpp` `MZData::reduce`; splitting: `MZData::split` |
| mzML parsing, cvParams, time units, MS level | `MzmlLoader.cpp:263-381`, `MzmlLoader2.cpp:190` |
| Zero insertion / connection threshold | `MZLoader.cpp:29`, `:161` |
| Numeric types (all 32-bit float) | `Structs.h:18` |
| File/cache layout, header space, tile I/O | `Cache.cpp:104-300`, metadata `:582-781` |
| Remote tile fetch | `LCHttp.cpp:123`, URL handling `Cache.cpp:758` |
| Load queue pruning and priorities | `Cache.cpp:405`, `Landscape.cpp:1587-1689` |
| Screen-size metric for LOD | `Tile.cpp:300-370`; constants `Settings.h:17-23` |
| Eviction | `Landscape.cpp:1943-2000` `manageQueue`; `Tile.cpp:687` `unLoad` |
| Grid mesh construction | `MakeMesh.cpp:915` `Landscape::makeMesh2` |
| Exact ("jagged") mesh | `MakeMesh.cpp` `Landscape::getJaggedMesh`; `MZData::insertData` |
| Shaders (height scale, clamp, transform, filters, lighting) | `..\files\vertex.txt`, `fragment.txt`, `Geometry.txt` |
| Stretch slider mapping | `gui_lcms.cpp:340` `setSliderValues`; sliders `:373` |
| View menu and options | `gui_lcms.cpp:1157` `viewMenu`; `numbersBox` `:413` |
| World dimensions and aspect | `Landscape.cpp:45-52` |
| Camera behaviour and serialisation | `Camera.cpp` (`to_string :10`, `wheelMove :168`, `dragRotate :210`, `dragTranslate :232`, `updateCameraTarget :258`, `updateCamera :318`) |
| Keyboard and mouse input | `Input2.cpp:140-240` |
| Picking (depth read-back) and nearest point | `Input2.cpp:947`; `Landscape.cpp:2573-2613`; `MZData.h:57-60` |
| Camera sharing between processes | `Input2.cpp:357-378`; `ConcurrentMap.cpp` (simdb) |
| Annotations | `Annotations.cpp`; GUI `gui_lcms.cpp:500-760`, `:1540` |
| Labels, info panel, status bar | `gui_lcms.cpp:780-900`, `:1765-1861` |
| Screenshots | `gui_lcms.cpp:1335-1450` |
| Defaults for every setting | `Settings.cpp:39-120` |
| Help text (documented controls) | `gui_lcms.cpp:1262` |

---

## Part G — Risks and open questions

| Risk | Mitigation |
|---|---|
| Exact-level triangle count too high on integrated graphics | Measure in S10; if under 30 fps, raise the refine threshold for exact tiles or bring forward Phase 3 item 4 |
| Height cracks between neighbouring grid tiles of different LOD | Skirts + ground plane in MVP; Phase 3 item 3 |
| Very large single scans (profile TOF, > 6M points) | A strip always takes at least one scan; verify memory in S5 with a synthetic case |
| mzML variants not covered by synthetic tests | S15 on real files from several vendors' conversions; add fixtures for each failure |
| OPFS quota or eviction by the browser | Estimate + persist request in S13; "Save .lcms" so users keep a real file |
| `MAX_ARRAY_TEXTURE_LAYERS` small on some GPUs | Budget follows the limit; if < 512, log a warning; multiple arrays in Phase 3 |
| Index size on huge files (millions of tiles) | 80 bytes/tile, zlib-compressed; revisit if a file exceeds ~1M tiles |
| RT unit ambiguity when mzML omits the unit | Decision recorded in S2 after checking the C++ |
| Ion-mobility or multi-polarity files interleaving MS1 streams | Out of scope; builder errors on non-increasing RT rather than producing a wrong picture |

Open questions for the user (non-blocking): project name and licence; remote git host for backup;
whether a demo dataset may be hosted publicly.

## Change log

- 2026-11-11 — initial plan.
- 2026-11-11 — A4 items 2 and 3 resolved: tool installs approved; real test files are in `D:\mzml`.
- 2026-11-11 — A4 item 1 resolved: repository stays in Dropbox; build output is Dropbox-ignored; per-machine setup via `scripts/setup-machine.ps1` and `SETUP.md`. (Superseded by the next entry.)
- 2026-11-11 — A4 item 1 revised: development moves to WSL2; working copy in `~/dev/lcmsworld-web`; Dropbox holds a bare git remote and a one-way source mirror (`scripts/save-to-dropbox.sh`); setup script is now `scripts/setup-machine.sh`. S0 steps and checks updated.
- 2026-11-11 — Part D rule 2: model assignment added (Opus supervisor, Sonnet workers, Opus for ★★★ work, Fable reserved).
- 2026-11-11 — Phase 5 added (server-side watch-and-convert, vendor pipe adapters, live acquisition). S4 step 1: builder input is a `ScanSource` trait and stays append-only.
