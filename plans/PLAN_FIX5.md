# PLAN_FIX5 — a balanced top of the tile tree (stages J0–J4)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply: do the
stages in order, commit once per finished stage, never push, never run
`scripts/save-to-dropbox.sh`, three attempts then mark the stage BLOCKED in `PROGRESS.md` and
go on, never fake or weaken a test to make it pass, and write a summary at the end.

Do not redesign anything. All the Rust code for this plan is supplied, already tested, in
`fix5/`. Your job is to install it, rebuild the data files, and make the checks pass.

## Part 1 — What is wrong and what the fix does (background, nothing to do here)

The user's report: on a large file "there is a large difference between the lowest level of
detail shown and the next", and the lowest level is too coarse.

Cause. The builder cuts the run into *strips* (up to 512 scans each). Each strip had ONE root
tile covering the whole m/z range with 128 columns, and the *root pyramid* above the strips
only ever joined strips in time. So every tile above strip level was full m/z width: on the
big datasetB file one column was about 11 m/z wide, however many levels were loaded. The first
tiles that are finer in m/z were inside single strips, which are extremely thin in time. To
show the whole file at 3-pixel columns the viewer had to draw 180 tiles whose cells were
3.0 px wide but 0.1 px deep.

Fix (already written, in `fix5/builder.rs`):

1. Every strip is cut into 8 equal m/z *slices* (`STRIP_MZ_SLICES`). Each slice is the root
   of its own tile tree. The slice edges are fixed by the first strip, so the slices of all
   strips line up exactly.
2. The root pyramid now merges pairs in BOTH directions: two neighbours in time, or two
   neighbours in m/z. Each round halves the table of roots along the axis whose grid cells
   are currently the smaller on the ground plane, so cells stay roughly square at every
   level and each level is one gentle step.

Measured on the rebuilt datasetB file (1600 x 900 window, detail 5), tiles drawn / widest cell /
deepest cell:

| camera distance | before | after |
|---|---|---|
| 3 (whole file) | 180 tiles, 3.0 px / 0.1 px | 8 tiles, 2.9 px / 2.7 px |
| 2 | 363 | 17 |
| 1.5 | 462 | 28 |
| 1 | 678 | 109 |
| 0.7 | 656 | 294 |
| 0.5 | 583 | 353 |
| 0.3 and closer | unchanged | unchanged |

The file size is unchanged (2,828 MB), 98,662 tiles, 8 roots, levels 0..19, and
`lcms verify --source` reports points and RT bit-exact.

The on-disk format does not change. Old `.lcms` files still open; they just keep the old
lopsided tree until rebuilt. The viewer needs no code change.

## Part 2 — Stages

### J0 — Commit what is in the working tree

The working tree contains finished, tested viewer changes made by the supervisor (lighting
configuration, wireframe, camera smoothing, view controls in the menu, removal of
`viewer/src/ui/controls.ts`) plus this plan and `fix5/`.

1. `git status --short` — expect modified files under `viewer/`, one deleted file
   (`viewer/src/ui/controls.ts`), and untracked `PLAN_FIX5.md`, `fix5/`.
2. `git add -A && git commit -m "Viewer fixes (lighting config, wireframe, camera smoothing, menu sliders) + fix plan 5 files"`

Do not change any of those files in this stage.

### J1 — Install the new builder

1. Copy the three supplied files. Do not edit them.
   ```bash
   cp fix5/builder.rs   crates/lcms-core/src/builder.rs
   cp fix5/consts.rs    crates/lcms-core/src/consts.rs
   cp fix5/wasm_lib.rs  crates/lcms-wasm/src/lib.rs
   ```
   What differs from the old files, so you can recognise it:
   - `consts.rs`: new constant `STRIP_MZ_SLICES = 8`.
   - `builder.rs`: new option `strip_mz_slices`; `RootRep` has two new fields `ti`, `cj`;
     the builder has `slice_lo`, `slice_w`, `strips_built`; `build_strip` builds one node
     per slice instead of one per strip; `grid_rows` takes the m/z range as arguments;
     `merge_roots` is rewritten and a new function `merge_reps` follows it; two tests are
     adjusted (`single_scan_file`, `strip_root_can_be_an_exact_tile`) and two are new
     (`strip_slices_line_up_across_strips`, `root_pyramid_merges_in_time_and_in_mz`).
   - `wasm_lib.rs`: one added line, `strip_mz_slices: defaults.strip_mz_slices,`.
2. Run:
   ```bash
   cargo fmt --check
   cargo clippy --workspace -- -D warnings
   cargo test --workspace
   ```
   Expected: no format differences, no warnings, 69 tests pass in `lcms-core`. These exact
   files gave that result when this plan was written. If any other crate fails to compile
   because it builds a `BuilderOptions` value field by field, add
   `strip_mz_slices: lcms_core::consts::STRIP_MZ_SLICES,` (or `..Default::default()`) to
   that value and record it in `PROGRESS.md`.

Done when the three commands pass. Commit: `J1: builder slices strips in m/z; root pyramid merges in time and m/z`.

### J2 — Rebuild the small files and the WebAssembly builder; fix stored numbers

1. `cargo build --release -p lcms-cli`
2. Rebuild the fixtures and the demo exactly as in `PLAN_FIX2.md` G2 step 6 (the same
   commands stage H1 of `PLAN_FIX4.md` used; `grep -n "tiny.lcms\|small.lcms\|gen-mzml" PROGRESS.md`
   shows them). Also rebuild `viewer/public/fixtures/datasetA.lcms` the way stage H3 did
   (build `testdata/out/datasetA.lcms`, then copy it).
3. Rebuild the in-browser builder: `cd viewer && npm run wasm`.
4. `cd viewer && npm run typecheck && npm run lint && npm test`
5. `cd viewer && npm run e2e:fast`

What will change, and what to do about it:

- **Root counts.** A file with one strip now has up to 8 roots (one per slice) instead of 1;
  a file with several strips has at most 8 roots. Any test or comment that states a root
  count (for example the "datasetA, 5 roots" wording in `viewer/e2e/s8.spec.ts`) must be
  updated to the new number. Find the number with `./target/release/lcms info <file>`.
- **Tile counts, levels, file sizes.** Any test that stores one (for example the stored
  size in `viewer/e2e/s13.spec.ts`) must be updated to the new value.
- **Counts of drawn or resident tiles.** Fewer tiles are needed for the same view now. If a
  test asserts "more than N tiles", keep the meaning of the assertion (for example "zooming
  in loads more tiles than before zooming") and use numbers measured on the new files.
- While a file is being built in the browser, the provisional tile index now has up to 8
  roots per finished strip (before: 1). `viewer/e2e/f12.spec.ts` may count them.

For every changed number write one line in `PROGRESS.md`: file, old value, new value, why.
Do not delete an assertion, and do not loosen one to "greater than 0".

Done when steps 4 and 5 pass. Commit: `J2: fixtures, demo and wasm rebuilt for the sliced builder; stored numbers updated`.

### J3 — Rebuild the real files and measure

1. Install the measuring script: `cp fix5/cellstats.ts viewer/scripts/cellstats.ts`
2. Rebuild the four real files with the commands in `PLAN_FIX2.md` G4 step 1 and run
   `./target/release/lcms verify --source <mzML> <lcms>` on each. Each must print
   `structure: OK` and `fidelity: OK`. The big datasetB file takes about 4 minutes to build.
3. `./target/release/lcms info testdata/out/datasetB_noncent.lcms` — expected: 98,662 tiles,
   8 roots, levels 0..19 (level 0: 8, level 1: 16, level 2: 26, level 3: 48).
4. `cd viewer && node scripts/selstats.ts ../testdata/out/datasetB_noncent.lcms` — every line
   must end `ok`.
5. `cd viewer && node scripts/cellstats.ts ../testdata/out/datasetB_noncent.lcms` — expected
   (small differences in the last digit are fine; each real line also ends with a list of
   tree levels such as `| L0:8`, which is not shown here):
   ```
   roots only, opening view: widest cell 2.9 px, deepest 2.7 px
   distance 3: draw 8 (8 grid), widest cell 2.9 px, deepest 2.7 px
   distance 2: draw 17 (17 grid), widest cell 2.4 px, deepest 2.8 px
   distance 1.5: draw 28 (28 grid), widest cell 2.9 px, deepest 2.9 px
   distance 1: draw 109 (80 grid), widest cell 3.0 px, deepest 3.0 px
   distance 0.7: draw 294 (292 grid), widest cell 3.0 px, deepest 2.9 px
   distance 0.5: draw 353 (344 grid), widest cell 3.0 px, deepest 2.8 px
   ```
   The two things that must hold: no line has a widest or deepest cell above 3.1 px, and
   "distance 3" draws fewer than 20 tiles.
6. Paste the output of steps 3–5 into `PROGRESS.md`.

If `D:\mzml` (`$LCMS_TESTDATA`) is not available, write "not run: source files absent" for
this stage in `PROGRESS.md` and go on; do not invent numbers.

Done when all four files verify and steps 4–5 meet the conditions. Commit:
`J3: real files rebuilt with the sliced builder; cellstats script`.

### J4 — Full check and summary

1. `cargo fmt --check && cargo clippy --workspace -- -D warnings && cargo test --workspace`
2. `cd viewer && npm run typecheck && npm run lint && npm test && npm run build && npm run e2e`
   (`npm run e2e` includes the slow tests.)
3. In `AGENTS.md`, section "Current work", change the sentence that names `PLAN_FIX4.md` as
   current work to say that `PLAN_FIX5.md` (J0–J4) is complete.
4. Add a section "Fix plan 5 — summary" to `PROGRESS.md`: what was installed, every stored
   number that changed (old → new), every failing or skipped check with its output, and
   anything marked BLOCKED.

Commit: `J4: fix plan 5 complete`.

## Part 3 — Known limits (do NOT work on these; they are notes for the user)

- Eight slices is a compromise. Below camera distance about 0.7 on the datasetB file the tree is
  the same as before (single strips, thin in time), so the number of tiles drawn there is
  unchanged. More slices would help further in, but while a file is being built in the
  browser every finished strip contributes one root per slice, and roots are always kept
  loaded; with 8 slices the limit of 1,433 loaded grid tiles is reached at about 180 strips
  (roughly 90,000 MS1 scans). Going beyond 8 needs a provisional pyramid at each checkpoint.
- The builder keeps one small grid (128 x up to 64 values) per slice per strip in memory
  until the end: about 25 MB for the datasetB file.
- There is still no cross-fade between levels of detail.
