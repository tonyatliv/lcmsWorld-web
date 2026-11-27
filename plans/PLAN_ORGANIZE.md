# PLAN_ORGANIZE — repository tidy-up, code modularisation, documentation

**Status: finished 2026-11-27.** All stages done except O6 (optional, only if asked). Results:
`archive/progress-8-organize.md`.

## Part 0 — Rules for this plan (read first, every stage)

0.1 **No behaviour changes anywhere.** This plan only moves files, splits code behind
    identical public APIs, and writes prose. If a stage seems to need a behaviour change
    (a bug you notice, a test that "should" be different), **stop and report it**; do
    not fix it inside this plan. `PLAN.md` Part B stays untouched and normative.
0.2 **Never run alongside feature work.** Before starting any stage, run `git status`.
    If the working tree has uncommitted changes you did not make in this stage, stop and
    ask. (The input-plugin work is finished and committed as of 2026-11-23, so all stages
    may run in order.)
0.3 **One stage at a time, one commit per stage** (O1 and O4 are explicitly several
    commits; each is listed). Every check in "Done when" passes, with the output shown,
    before the commit. Record each stage in `PROGRESS.md` as usual.
0.4 **Moves use `git mv`**, never copy + delete, so git records renames. A "moves only"
    commit contains nothing but renames: no content edits in the same commit. Check with
    `git show --stat --find-renames HEAD` — every line must be a rename `=>` with
    `0` changed lines, or (for file splits) the split pattern described in that stage.
0.5 **Do not edit historical prose.** Old plan files, old PROGRESS entries and
    DECISIONS.md keep their wording even where it mentions old paths. **A citation by bare
    file name** (e.g. a code comment `// PLAN_SERVER.md 1.4` or `fixes.md F4`) **is not a
    stale path**: the names stay unique after the move. Do not edit code comments to
    change such citations.
0.6 **Full checks** means all of these, from the repo root unless shown:
    ```
    cargo fmt --check
    cargo clippy --workspace -- -D warnings
    cargo test --workspace
    cd viewer && npm run lint && npm run build && npm test && npm run e2e:fast
    ```
    `npm run e2e` (with `@slow`) is required only where a stage says so. Known flaky:
    `ms2-selection.spec.ts` (was `v4`) under swiftshader load (fails at HEAD too, see commit 8e3b9f8); if only
    it fails, re-run it alone once and report both runs.
0.7 **Take a baseline before each code stage (O2–O4).** Run the full checks at the
    starting commit and save the pass/fail list. A stage is done when the list after is
    the same. A test that already failed before is reported, not fixed.
0.8 **File size is a judgement, not a rule** (user, 2026-11-27). There is no maximum
    line count. A file should hold one thing a reader can name ("the MS2 pane glue",
    "the TIDX section"); split it where such a seam exists, and only there. Do not create
    a file to bring a count down, and do not split one coherent piece across files: a
    long file with one clear job is better than three short files that must be read
    together. Small neighbouring parts that are always read together stay in one file.
    Line counts in this plan are reports, never targets.

## Part 1 — Findings (what hurts today)

Numbers checked on 2026-11-23.

1. **Root clutter.** 16 markdown plan/progress files (10.5k lines) sit at the root
   beside the code, and 5 tracked `fix*/` directories (fix2, fix4, fix5, fix6, fix7)
   hold stale copies of source files that have since diverged from the live code.
   Nothing in code or config references them (Vitest only includes `tests/**`, so
   their `*.test.ts` files never run). Only historical prose mentions them.
2. **PROGRESS.md is 3.4k lines / 220 KB** and append-only; the current stage is hard
   to find. Every entry is dated 2026-11, so a split by month would move nothing — it
   is split by plan series instead (O1c). `DECISIONS.md` (64 KB) stays as it is.
3. **AGENTS.md "Current work"** lists ten finished plans before reaching the current
   one, and points agents at `PLAN_FINISH.md` Part 1.
4. **Rust layout is already good** (core / cli / wasm). The pain is three big files in
   `lcms-core`: `builder.rs` 3 723 lines, `format.rs` 2 684, `mzml.rs` 2 102. In each,
   roughly the last 40–50 % is the inline `#[cfg(test)] mod tests` block
   (builder from line 2286, format from 1613, mzml from 1133). Both `format.rs` and
   `builder.rs` already have `// --- Section ---` comments marking natural seams;
   `builder.rs` already splits `impl Builder` into three blocks (core/MS1 at 587,
   strips/roots/tail at 825, MS2 at 1614).
5. **Viewer layout is already good** — `format/ io/ tiles/ render/ ui/ camera/ ms2/
   annotations/ plugins/ workers/ flight/ pick/ server/` are clean seams. One monolith
   remains: `src/main.ts`, 3 782 lines, with 44 top-level `let` variables. Its real
   bulk (line numbers as of 2026-11-23; re-check with `grep -n` before moving):
   | Lines | What | Approx. size |
   |---|---|---|
   | 567–1033 | `render()` | 467 |
   | 1034–1170 | `drawAnnotations`, `annPool` | 135 |
   | 1170–1330 | `drawGrid`, `drawWire`, `stickHalfMz`, ground helpers (546–567) | 180 |
   | 1330–1447 | pick glue: `pickSurfaceCtx`, `marchHit`, `doPick`, `updateMarker` | 115 |
   | 1447–1760 | open/build routing: `swapFile`, `bindMs2Fetch`, `makeLoader`, `urlBaseName`, `startUrlBuild`, `openBlob`, `closeFile` | 310 |
   | 1764–1930 | annotation/companion loading | 165 |
   | 2005–2470 | dialogs + menu builders (`fileItems` … `helpItems`, `wireMenus`) | 465 |
   | 2472–2566 | plugin menu + `acceptFile` | 95 |
   | 2669–3196 | MS2 pane: ~25 `ms2*` state variables, merge controls, selection | 525 |
   | 3300–3434 | `loadPlugins` | 135 |
   | 3446–3672 | `probeOffset`, `captureFullFrame` | 225 |
   | 3672–3782 | `window.lcms*` test hooks used by e2e | 110 |
6. **e2e specs are named by stage code** (`s7`, `f1`, `g1`, `h4`, `k6`, `l4`, `m3`,
   `n6`, `p3..p5`, `v3..v8`, `c7`…); the mapping to features exists only inside the
   finished plan docs. Some already have feature names (`flight`, `plugin`, `merge`,
   `idx`) and keep them.
7. **`.gitignore` has duplicates and overlaps** (`RawFileReader/` ×2, `testdata/synth/`
   ×2, and bare `testdata/` superseding five narrower `testdata/...` lines).
8. Disk-only noise (`target/`, `dist/`, `client-bundle/`, `server-bundle/`,
   `viewer/plugins-local/`, `tools/raw2scans/bin|obj`, `test-results/`) is already
   gitignored — no action.
9. `crates/lcms-cli/src/main.rs` is 1 280 lines with subcommands `build`, `info`,
   `ids`, `values`, `verify`. Fine for now (see O6).

## Part 2 — Target layout

```
AGENTS.md  README.md  SETUP.md            # working docs
PLAN.md                                   # normative: format (Part B) + standing plan
PLAN_ORGANIZE.md (this)  PLAN_INDEX.md    # open plans stay at the root
DECISIONS.md  PROGRESS.md                 # current records (PROGRESS.md now short)
plans/                                    # every finished plan: PLAN_FINISH, PLAN_FIX2,
                                          # FIX3.md, PLAN_FIX4, PLAN_FIX5, PLAN_ANNOTATIONS,
                                          # PLAN_ANNOTATIONS2, fixes.md, PLAN_SERVER,
                                          # PLAN_MS2_CONVERT, PLAN_MS2_VIEW, PLAN_COMPRESS,
                                          # PLAN_CAMERA
plans/fix-sources/fix2/ … fix7/           # the old fix*/ dirs (moved, never edited)
archive/                                  # old PROGRESS.md sections, one file per series
docs/                                     # Part 4
crates/  viewer/  server/  tools/  scripts/
```

When a plan finishes in future, its file moves to `plans/` in the same commit that
marks it complete.

## Part 3 — Stages

### O1 — root tidy-up (three commits: O1a, O1b, O1c)

Touches no code. Check Part 0.2 first.

**O1a — `.gitignore` only.**
1. Save the current ignore result: `git status --ignored --porcelain > /tmp/ign-before.txt`
   (use the scratchpad if you have one).
2. Rewrite `.gitignore` grouped with one comment per group: build output, node/vite/
   playwright output, test data, licensed third-party code, deployment bundles. Remove
   the duplicates; replace the five `testdata/...` lines with the single `testdata/`.
   Keep `viewer/public/fixtures/*` lines exactly as they are (some fixtures are
   tracked, some are not).
3. Run the same command into `ign-after.txt`; `diff` the two files. It must be empty.
Done when: the diff is empty (show it); commit `O1a: tidy .gitignore (no change in
what is ignored)`.

**O1b — move finished plans and fix dirs (moves only).**
1. `mkdir -p plans/fix-sources`
2. `git mv` each file listed under `plans/` in Part 2 into `plans/`, and
   `git mv fix2 fix4 fix5 fix6 fix7 plans/fix-sources/`. Do **not** move `PLAN.md`,
   `PLAN_INDEX.md`, `PLAN_ORGANIZE.md`, `PROGRESS.md`, `DECISIONS.md`, `README.md`,
   `SETUP.md`, `AGENTS.md`.
3. `git status` must show only renames. Run full checks (nothing should change; this
   proves no build or test depended on the moved files).
Done when: `git show --stat --find-renames HEAD` after committing shows only renames
with 0 line changes; full checks pass. Commit `O1b: move finished plans and fix
sources to plans/ (renames only)`.

**O1c — split PROGRESS.md and fix live references.**
1. Create `archive/` and split `PROGRESS.md` by its `## ` headings into these files,
   cutting at heading boundaries only and copying text byte for byte:
   | File | PROGRESS.md sections |
   |---|---|
   | `archive/progress-1-mvp.md` | S0 … S15 |
   | `archive/progress-2-finish.md` | F0 … F12 |
   | `archive/progress-3-fixes.md` | G0 … "Fix plan 5" (incl. PLAN_FIX4, PLAN_FIX5) |
   | `archive/progress-4-annotations.md` | M0 … N6, "Annotations plan 2 - summary", "fixes.md - minor fixes" |
   | `archive/progress-5-server.md` | K0 … "Server plan" summary |
   | `archive/progress-6-ms2.md` | C0 … "MS2 view plan - summary" |
   | `archive/progress-7-compress-camera.md` | P0 … L5, "Extra fix after PLAN_COMPRESS" |
   Everything after L5 (the dated `## 2026-11-19` … entries onward, flight mode, plugin
   work, large-file index) **stays** in `PROGRESS.md`.
   The text before the first `## S0` heading (lines 1–16) stays at the top of
   `PROGRESS.md`. Do this split **before** step 2, then check it: concatenate
   PROGRESS.md lines 1–16, `archive/progress-1…7` in number order, then the rest of
   PROGRESS.md, and `diff` the result against `git show HEAD:PROGRESS.md`. It must be
   empty. Only then add the step 2 header.
2. Put a short header at the top of `PROGRESS.md`: one paragraph naming the current
   work, a table "finished plan → its plan file in `plans/` → its archive file", and
   the line "Older entries: see `archive/`. Finished plans: see `plans/`."
   Move the summary sections ("Server plan — summary" etc.) into that table only as
   links — do not copy their text.
3. Rewrite the top of AGENTS.md (everything above "Commit each stage when…") to: one
   line "Finished plans and their summaries: see the table at the top of
   `PROGRESS.md`", the input-plugins paragraph unchanged, and the "Current work:
   `PLAN_ORGANIZE.md`" line unchanged. Change `PLAN_FINISH.md` to `plans/PLAN_FINISH.md` in the
   "commit exception" rule and the "For the older plan" sentence. Change "See 'Server
   plan — summary' in `PROGRESS.md`" to point at `archive/progress-5-server.md`.
4. README.md line 5: keep the pointers, add `plans/` and `archive/`.
5. Find remaining live paths: `git grep -nE '(PLAN_[A-Z0-9_]+|FIX3|fixes)\.md|fix[2-7]/'
   -- AGENTS.md README.md SETUP.md scripts/ viewer/*.json viewer/*.ts server/*.json`.
   Fix only real paths a person or script would follow. Leave citations in code
   comments and in historical files alone (Part 0.5).
Done when: the step 1 diff is clean (show it); `git grep` of step 5 shows no
followable stale path; full checks pass. Commit `O1c: split PROGRESS.md into
archive/; update AGENTS.md and README pointers`.

### O2 — viewer drawing helpers out of `main.ts`

Baseline first (Part 0.7).

Two TypeScript rules that will otherwise break the build or the behaviour:
- **An imported `let` cannot be assigned by the importer.** `import { x } from "./m"`
  then `x = 1` is a compile error. So a moved function must not take ownership of a
  variable that `main.ts` still assigns. Either the variable stays in `main.ts` and is
  passed in as an argument / getter, or it moves with its functions inside one exported
  object (`export const annState = { pool: [] as ... }`) and `main.ts` mutates
  `annState.pool`.
- **New modules must never import from `main.ts`** (that creates an import cycle and
  `main.ts` runs boot code on import). Everything they need comes in as arguments.
  For state that changes over time (the open file, the transform), pass a **getter**,
  following the existing `cameraHooks()` pattern in `main.ts` (search "fixes.md F5"):
  a snapshot that goes stale was a real bug once.

Steps:
1. Create `viewer/src/render/scene.ts`. Move `groundQuad`, `groundCorners`, `drawGrid`,
   `drawWire`, `stickHalfMz` (and `dataWindowClip` if only they use it). For each, list
   the module-level names it reads (`state`, `gl`, `gpu`, `file`…); turn each into a
   parameter. Prefer passing the few values used (e.g. `gl`, `prog`, `meta`) over
   passing all of `state`.
2. Create `viewer/src/annotations/draw.ts`. Move `drawAnnotations` and `annPool`
   (the pool moves with it; it is only used by drawing). Same parameter rule.
3. In `main.ts`, replace each body with a call; keep call order exactly as before.
4. `npm run lint` must not gain warnings; no `// eslint-disable` added.
Done when: full checks + `npm run e2e` (with `@slow`) match the baseline; no test file
changed (`git diff --stat viewer/tests viewer/e2e` empty); `main.ts` lost these
functions (show `wc -l`). Commit `O2: move scene and annotation drawing out of main.ts`.

### O3 — viewer app modules out of `main.ts` (one commit per step)

Baseline first. Same two TypeScript rules as O2, with one change (revised 2026-11-27):
modules under `app/` may import the shared app state from `app/state.ts` (O3-0) instead
of receiving each value as an argument or getter. `app/state.ts` is a leaf: it imports
no `app/` module and runs no boot code, so it creates no cycle. Code outside `app/`
(`render/`, `pick/`, `ui/`, `annotations/`, …) keeps taking plain arguments and never
imports `app/`.

Where state lives: state used by one area moves **with** that area into its module
(e.g. the `ms2*` variables into `app/ms2pane.ts`, `plugins`/`allPlugins` into
`app/plugins.ts`). Only state that several areas read or write goes into
`app/state.ts`.

Checks per step (revised 2026-11-27): full checks with `e2e:fast` (Part 0.6) plus, run
by name, the `@slow` specs of the area moved (listed in each step). The full `npm run e2e`
with `@slow` runs once, after O3e, and must match the shared baseline.

Create `viewer/src/app/`. Do the steps in this order; each is its own commit with
its checks green; stop after any step if the seam turns out not to be clean and
report which variables crossed it.

- **O3-0 `app/state.ts`** — move the `state` object literal (and the types only it
  uses, e.g. `GpuResources`) out of `main.ts` unchanged, as `export const state`. Also
  move the cross-cutting module-level `let`s that several later modules will need
  (`cameraStep`, `infoRefresh`, `orientMarker`, `camLink`, `serverCfg`,
  `serverCfgPromise`, `openedFromLink`, `ms2Fetcher`) as fields of one exported `app`
  object, so importers can assign them (`app.camLink = …`). Move `requestRender` and
  `showBanner`: `requestRender` calls a render function that `main.ts` registers once at
  boot (`setRenderFn(render)`), so `state.ts` does not import `main.ts`. Every read and
  write in `main.ts` becomes `app.x` / unchanged `state.x`; nothing else changes. Checks:
  full checks with `e2e:fast`; `git diff` of `main.ts` shows only the moved block, the
  `app.` prefixes and the import line.

- **O3a `app/testHooks.ts`** — the `window.lcms*` assignments (lines ~3672–3782,
  plus `surfaceTopY`, `makeSurfaceTop`, `makeProjector`, `projectData`). Export one
  `installTestHooks(deps)` called where the assignments used to run. Hook names and
  return values must stay identical — the e2e specs call them. The hooks are used
  mostly by `@slow` specs, so this step runs the full `npm run e2e` with `@slow`.
- **O3b `app/pick.ts`** — `pickSurfaceCtx`, `marchHit`, `doPick`, `updateMarker`
  (pure maths already lives in `pick/`; this is the glue).
- **O3c `app/menus.ts`** — dialogs and menu builders from `openUrlDialog` through
  `wireMenus` (lines ~2005–2470). Menu items call back into the app; pass those
  actions as one `MenuActions` object built in `main.ts`.
- **O3c2 `app/plugins.ts`** — the plugin glue: `pluginItems`, `openWithPlugin`,
  `visiblePlugins`, `unlockPlugin`, `applyPluginAccept`, `acceptFile`, `loadPlugins`
  (the pure plugin code already lives in `plugins/`; this is the `main.ts` side).
  `e2e/plugin.spec.ts` must pass; run it by name and show the output.
- Leave the flight-mode glue (`main.ts` ~281–340, started by typing "flyby") in
  `main.ts`; it hooks into render and keys and is not part of this plan.
- **O3d `app/ms2pane.ts`** — the `ms2*` state block (lines ~2669–2745) moves into one
  exported `ms2` state object; then `attachMs2Pane`, `applyMs2Pane`,
  `closeSpectrumPane`, `setupMs2Pane`, merge functions, selection functions through
  `showSpectrum`. `render()` reads `ms2.*` fields instead of the old variables. This
  is the largest step; if it needs more than renaming variable reads in `render()`,
  stop and report. **Decided 2026-11-27 (user: "splitting render is fine if it makes
  sense"):** the MS2 overlay block of `render()` (selection boxes, precursor markers and
  their fade, DIA window lines) moves unchanged into `app/ms2pane.ts` as
  `ms2Overlays(gl, canvas, vm, t, vp, flying)`, which `render()` calls; the MS2 test hooks
  move there too, so all pane state stays private to the module. Run `v3`–`v8` and `merge`
  by name. Do this step before
  `PLAN_FRAGMENTS.md` starts, so its fragment labels are added in `app/ms2pane.ts`
  rather than in `main.ts`.
- **O3e `app/open.ts`** — `swapFile`, `bindMs2Fetch`, `makeLoader`, `urlBaseName`,
  `startUrlBuild`, `openBlob`, `closeFile`, `loadServerConfig`, and annotation/companion
  loading (`loadAnnotations` … `removeStoredCompanions`). `swapFile` assigns the
  current file: keep the variable in `main.ts` and pass a `setFile` callback.

Done when (each step): the per-step checks above match the baseline; no test file
changed. After O3e: the full `npm run e2e` (with `@slow`) matches the shared baseline,
and report `wc -l viewer/src/main.ts` (expected roughly 1 800–2 000; the number is a
report, **not** a target — do not move more code to reach it, Part 0.8).
`render()` stays in `main.ts`, except for the MS2 overlay block (O3d decision).

### O4 — `lcms-core` file splits (one commit per file: O4a format, O4b mzml, O4c builder)

Baseline first, plus two extra baselines taken at the starting commit:
- **API list:** `cargo doc -p lcms-core --no-deps` then save
  `target/doc/lcms_core/all.html` as `api-before.html`.
- **Output bytes:** `cargo build --release` then
  `./target/release/lcms build viewer/public/fixtures/small.mzML -o /tmp/before.lcms --source-name small.mzML`
  and the same for `viewer/public/fixtures/small_dda.mzML` with `--ms2 top`.

Mechanics (same for each file; shown for `format`):
1. `git mv crates/lcms-core/src/format.rs crates/lcms-core/src/format/mod.rs`
   — **commit this rename alone first** (`O4a-1: format.rs -> format/mod.rs`), so git
   history follows the file.
2. Cut each `// --- Section ---` block from `mod.rs` into its own file:
   `container.rs` (Header + Directory: always read together, ~140 lines), `meta.rs`
   (META), `tidx.rs` (TIDX), `scan.rs` (SCAN), `ms2.rs` (SIDS, M2IX, M2WN, M2BK),
   `tiles.rs` (grid + exact payloads), `packed.rs` (encoding 2). Keep in `mod.rs`:
   `FormatError`, the constants, `crc32`, the 29-line zlib helpers, `Cursor`,
   `decode_fixed_section`, then `mod container; pub use container::*;` etc.
   (Revised 2026-11-27 under Part 0.8: no file for a part too small to stand alone.)
3. Move the `mod tests { … }` block unchanged into `format/tests.rs`; in `mod.rs` write
   `#[cfg(test)] mod tests;`. Its `use super::*;` still works.
4. **Visibility:** when the compiler says an item is private, widen it only to
   `pub(super)` (used by a sibling or by tests) or `pub(crate)` (used elsewhere in the
   crate). **Never** make a private item `pub` — that changes the public API.
   Private helpers the tests use need `pub(super) use cursor_mod::Cursor;`-style lines
   in `mod.rs` so `use super::*` finds them.
5. Rust error you will likely see: *"E0603 … is private"* — fix as in step 4.
   *"E0432 unresolved import"* — a `use` path still says `crate::format::x` for an item
   that is now in a private submodule without a `pub use` in `mod.rs`; add the re-export.
For `mzml/`: split the reader by its natural parts (XML event loop, binary-array
decoding, MS2/precursor parsing, metadata) — read the file first and record the chosen
split in `DECISIONS.md` before cutting. For `builder/`: one file per existing `impl
Builder` block (`core.rs`, `strips.rs`, `ms2.rs`), plus `slice.rs` (`SliceCtx`,
`build_slice`), `session.rs` (`BuildSession`, `build`), types/options stay in
`mod.rs`. Struct fields of `Builder` used across files become `pub(super)`.

Done when (each file): full checks pass with the same test count; `cargo doc
-p lcms-core --no-deps` has no warnings; `all.html` is identical to `api-before.html`
apart from item order (compare `grep -o 'href="[^"]*"' | sort` of both); both output
files are byte-identical to the baseline (`cmp`); `cargo test -p lcms-wasm` and a
viewer `npm run wasm && npm run build` still pass.

### O5 — e2e specs renamed by feature

1. Write the full mapping table first in `docs/dev/tests.md` (needs D1): one row per
   spec, old name → new name → one-line description from its first `test(` title →
   origin stage. New names are kebab-case feature names, e.g. `s7` → `controls.spec.ts`,
   `s11` → `picking.spec.ts`, `v3` → `ms2-pane.spec.ts`. Keep `flight`, `plugin`,
   `merge`, `idx` as they are.
2. `git mv` each spec; one commit with renames only.
3. Search for old names in comments and config (`git grep -nE '\b(s|f|g|h|k|l|m|n|p|v|c)[0-9]+\.spec'`
   — e.g. `playwright.config.ts` line 16 mentions `l4.spec`) and update them in a
   second small commit.
Done when: `npm run e2e` matches the baseline with the same test count.

### O6 (optional, last)

Split `crates/lcms-cli/src/main.rs` into `cmd/{build,info,ids,values,verify}.rs` only
if, after O4, the user asks for it. Same rules as O4; the CLI `--help` output must be
identical before and after (`diff`).

## Part 4 — Documentation plan

Process docs (PLAN/PROGRESS/DECISIONS) are strong; *product* docs are thin. README
covers building, annotations and hosting; there is no architecture, plugin, server-API
or testing guide, and the format spec lives only inside `PLAN.md` Part B.
Plain markdown in `docs/`, rustdoc for Rust. No new tools or dependencies.

Writing rules for every D-stage:
- **Never restate `PLAN.md` Part B** (byte layouts, constants, algorithms). Link to it
  by section number. Same for any other normative text: link, don't copy.
- **Every fact must come from the code or an existing doc**, read in this stage. Cite
  the source file (`viewer/src/plugins/…`) beside each claim when writing; if you can't
  find a source for something, leave it out rather than guess.
- Short pages, plain sentences, audience named at the top of each page.
- When a doc moves text out of README, README keeps a one-line link in its place.

**D1 — skeleton (may run now).** `docs/README.md` index with three sections — *Using
the viewer*, *Developing*, *Deploying* — and an empty-but-titled page for each D-stage
below, each saying "To be written (stage Dn)". README.md links to `docs/README.md`.
Done when: every link in `docs/` resolves (`grep -o '](\S*)' docs -r` and check each
path exists).

**D2 — generated references.**
- Rust: confirm `cargo doc --workspace --no-deps` runs without warnings; add it to
  README "Checks every stage must pass".
- CLI: `docs/cli.md` says "run `lcms <command> --help`" and lists the five commands with
  one line each from their clap help. Do not paste full `--help` output (it goes stale).
- `docs/reference/server-json.md` and `docs/reference/plugin-manifest.md`: one table
  each (key, type, default, meaning), taken from the code that reads them.

**D3 — architecture (developers; do this one early, it helps review O2–O4).**
`docs/architecture.md`: one page and one ASCII data-flow diagram:
mzML / scan stream (raw2scans, plugins) → builder (`lcms-core`, native CLI or WASM) →
`.lcms` file → reader / workers → tile cache → renderers. Cover: the crate split; the
wasm boundary (`crates/lcms-wasm` ↔ `viewer/src/wasm-pkg`, built by `npm run wasm`);
which workers exist (read `viewer/src/workers/`) and what each does; how the server
fits (PHP stub, `convert.html`). `docs/format.md` is a pointer page only: what the
file is for, the section tags list with one line each, and links to PLAN.md Part B.

**D4 — plugins.** `docs/plugins.md`: manifest
schema (link to D2 table), the notice dialog, how extensions join Open/drop, the scan
stream a plugin must produce (link to the scan-stream section of the spec, don't
copy), and a walk-through of `viewer/e2e/fixtures/plugin-scanstream/`. Must not name
any vendor or the private plugin repository.

**D5 — user guide.** Move README "### Annotations" (lines 51–97) to
`docs/user/annotations.md`. Add short pages from what the menus actually contain
(read `main.ts` menu builders / `app/menus.ts`): menus and controls, MS2 spectrum pane,
linked cameras. Move README "## Hosting the viewer (S14)" to `docs/user/hosting.md`.
Write `docs/dev/tests.md`: how to run unit tests and e2e (`e2e:fast` vs `e2e`, the
`@slow` tag), where fixtures come from, and (after O5) the spec mapping table.

**D6 — deploy.** `server/README-DEPLOY.md` **stays where it is** — it is copied into
the server bundle by `scripts/make-server-bundle.sh`. `docs/deploy.md` is a short
page linking to it and to `docs/user/hosting.md`.

**D7 — maintenance rule.** Add to AGENTS.md: every future plan has a line
"Documentation impact: none / <files>"; a finished plan moves to `plans/` and its
PROGRESS sections move to a new `archive/progress-N-<name>.md` in the commit that
finishes it; no doc restates PLAN.md Part B.

## Part 5 — Order

Done: **O1a → O1b → O1c → D1 → D3 → D4 → O2**.
Remaining (revised 2026-11-27): **O3-0 → O3a … O3e (incl. O3c2) → O5 → O4a → O4b → O4c →
D2 → D5 → D6 → D7**, then O6 only if asked.
Any stage may be stopped and reported; none may be partly committed.

### Revision — 2026-11-27 (user decision: do O3 now)

The user asked for the plan to be finished with the focus on code that is understandable,
simple, modular and easy to maintain. `main.ts` (3 542 lines, 43 top-level `let`s) is the
largest obstacle to that, so O3 comes first, made cheaper by two changes: O3-0 moves the
shared state into `app/state.ts` so later steps import it instead of threading ~40 values
through `deps` arguments; and the full `@slow` e2e runs only at O3a and after O3e, with
`e2e:fast` plus the area's specs in between. O5 (spec renames) moves before O4 because it
is cheap and helps every later reader. Docs come last so they describe the final layout.
Part 0.8 (file size is a judgement, not a rule) was added at the user's request.

The feature work of 2026-11-25/26 was committed first (`49314f1`), so the e2e baseline
below is out of date: **retake it at the O3-0 starting commit** and use the new one.
`PLAN_FRAGMENTS.md` (committed, not started) waits until O3d is done.

### Work remaining — as of 2026-11-23 (superseded by the revision above)

Done: **O1a, O1b, O1c, D1, D3, D4, O2** (see `PROGRESS.md`). Not started: **O3a, O3b, O3c, O3c2,
O3d, O3e, D2, D5, D6, O4a, O4b, O4c, O5, D7**.

The user chose to do the **docs (D2, D5, D6, D7)** and the **Rust `lcms-core` splits
(O4a–O4c)** next, and to **defer the `main.ts` O3 splits**. Reason: each O3 step is deep surgery
on a now 3 477-line `main.ts` gated by an ~80-minute full `@slow` e2e run (O3a alone threads
~40 `main.ts` internals into one `installTestHooks(deps)`), whereas O4 is verified mechanically
by `cargo doc` API equality + byte-identical `lcms build` output + `e2e:fast`.

Carry forward:
- **Shared e2e baseline** for the rest of the plan is **91 / 3 / 1** (`npm run e2e` with `@slow`,
  clean tree). Pre-existing failures `f6.spec.ts:108`, `s12.spec.ts:24`, `f7.spec.ts:169`
  (`@slow` deep-zoom flake) — reported, never "fixed" here (Part 0.1). `e2e:fast` baseline is
  73 / 2. Later stages must not add failures.
- **Never edit source during an e2e run** — the Vite dev server hot-reloads the file under test
  (this corrupted an O2 baseline: 80 failures). Stash WIP; one run at a time.
- **O4 extra baselines not yet taken** — at the O4a starting commit capture `cargo doc`
  `all.html` (API list) and `lcms build` output bytes for `small.mzML` and
  `small_dda.mzML --ms2 top`, before cutting.

