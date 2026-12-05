# Instructions for coding agents

This project is built stage by stage from `PLAN.md`. That file is the single source of truth.

## Current work

Finished plans and their summaries: see the table at the top of `PROGRESS.md`.

Input plugins are complete (viewer side): an optional `plugins/manifest.json` beside the
deployed page lists ES-module plugins whose file extensions join the Open/drop routing and
feed the existing scan-stream build path, with a per-plugin notice dialog. No
vendor-specific code lives in this repository; with no plugin installed the viewer behaves
exactly as before. Plugins themselves are developed outside this repository.
**Current work: none in progress.** On 2026-12-05, at the user's request (no plan): the
embedded viewer gained `pointerMoved` (hover coordinates to the host) and `overlay3d`
(host 3D chunks drawn as received); choices in DECISIONS.md, record in PROGRESS.md.
`PLAN_EMBED` (embeddable viewer driven by a host application, E0–E6) finished on
2026-12-03 (`plans/PLAN_EMBED.md`); its optional stages E7/E8 were dropped by the user
(DECISIONS.md). Before it, `PLAN_FRAGMENTS` (fragment labels in the spectrum pane,
R0–R7) finished on 2026-12-01 (`plans/PLAN_FRAGMENTS.md`). No plan is agreed for next.
Commit each stage when its checks pass, without waiting for review. The real-data files are
in `testdata/ms2/` and `D:\mzml` (read-only; gitignored copies in `testdata/`, never commit
or delete them).
For the older plan,
`plans/PLAN_FINISH.md`: Read its Part 1, then only the stage you are working on and the findings and
decisions that stage names. `PLAN.md` remains the reference for the file format, the builder
and the viewer architecture.

## Before doing anything

1. Read `PLAN.md` Part A5 (standing rules) and Part D (supervisor protocol).
2. Read `PROGRESS.md` (if it exists) to find the current stage. If it does not exist, the
   current stage is S0.
3. Read only the current stage in Part C, plus the sections of Part B that the stage names.
   Do not load the whole plan unless your context window is at least 64k tokens.

## Rules that are never broken

- Work on one stage at a time. Do not start the next stage until every "Done when" item of the
  current one passes, with the command output shown.
- Part B (file format, constants, algorithms) is normative. Do not change it. If it seems wrong
  or impossible, stop and report; do not work around it.
- Use only the dependencies listed in Part B. Do not add others.
- When a design decision is not covered by the plan, read the original C++ source under
  `$LCMS_CPP_SRC` (Part F maps features to files), follow it, and record the decision in
  `DECISIONS.md`.
- `$LCMS_CPP_SRC` and `$LCMS_TESTDATA` are read-only. Never write, move or delete there.
- Never build or edit under `/mnt/`. The working copy is `~/dev/lcmsworld-web`.
- No silent fallbacks, no stubbed functions, no skipped or deleted tests to make a stage pass.
  A check that cannot be run is reported as "not run", with the reason.
- Do not commit or push unless the user asks. (Exception: `plans/PLAN_FINISH.md` Part 1,
  "Autonomous run", authorises one commit per finished stage. Never push.)
- No network access except package installs and `localhost`.

## Keeping the code and docs tidy (PLAN_ORGANIZE D7)

- **File size is a judgement, not a rule.** Split a file only where a part has one job you
  can name; never to bring a line count down, and never across one coherent piece.
- **Viewer layout:** `viewer/src/main.ts` is start-up, `render()`, GPU set-up and input
  wiring only. App features live in `viewer/src/app/` (one module per feature: menus, MS2
  pane, opening files, annotations, plugins, picking, test hooks). Shared state is in
  `app/state.ts`, which imports no other `app/` module. No module imports `main.ts`.
  Pure logic (no DOM, testable with Vitest) goes in the feature folders (`ms2/`, `pick/`,
  `annotations/`, `tiles/`, `ui/`, …), not in `app/`.
- **Rust layout:** `lcms-core` keeps one file per section or stage (`format/`, `mzml/`,
  `builder/`), with tests in a `tests.rs` beside them. Widen visibility only to
  `pub(super)`/`pub(crate)`; never make an item `pub` just to share it between files.
- **Every plan** has a line "Documentation impact: none / <files>". No doc restates
  `PLAN.md` Part B; docs link to it.
- **When a plan finishes:** in the commit that marks it complete, move its file to `plans/`
  and its PROGRESS.md sections to a new `archive/progress-N-<name>.md`, and add its row to
  the table at the top of `PROGRESS.md`.
- e2e specs are named by feature (`viewer/e2e/<feature>.spec.ts`), not by stage code.

## Commands

- Rust: `cargo build --workspace`, `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, `cargo fmt --check`, `cargo doc --workspace --no-deps` (no warnings)
- Viewer: `cd viewer && npm ci && npm run build && npm test`
- Machine setup: `bash scripts/setup-machine.sh`

## Paths (environment variables; always quote them, paths may contain spaces)

- `LCMS_TESTDATA` (default `/mnt/d/mzml`): real mzML test files. Code, tests and notes name
  the non-public data files neutrally (`datasetA` … `datasetD`); a machine whose copies have
  other names links them under the neutral ones in a gitignored folder (e.g. `testdata/mzml/`)
  and points `LCMS_TESTDATA` there. Public PRIDE files keep their own names.
- `LCMS_CPP_SRC` (default `/mnt/d/Dropbox/lcmsworld/lcmsWorld/src`)
- `LCMS_DROPBOX` (default `/mnt/d/Dropbox/lcmsworld`)

## Reporting

At the end of a stage, update `PROGRESS.md` with: the stage, each "Done when" item and its
result (pass / fail / not run), the commands run, and anything the next stage needs to know.
The user is new to Rust: explain Rust-specific errors briefly.
