# Instructions for coding agents

This project is built stage by stage from `PLAN.md`. That file is the single source of truth.

## Current work

The MVP stages S0–S15 of `PLAN.md` are complete, and most of `PLAN_FINISH.md` (F0–F13).
`PLAN_FIX2.md` (G0–G4) is also complete. `PLAN_FIX4.md` (H0–H5) is also complete. `PLAN_FIX5.md` (J0–J4) is also complete. `PLAN_ANNOTATIONS.md` (M0–M5) is also complete.
The minor fixes listed in `fixes.md` (F1-F5) are done and have been reviewed by the user.
`PLAN_ANNOTATIONS2.md` (N0–N7) is also complete.
`PLAN_SERVER.md` (K0–K8) is complete: scan-stream input, server-side conversion,
multi-threaded builds, the .NET raw2scans reader, the PHP server stub and the
deployment bundle. See "Server plan — summary" in `PROGRESS.md`.
`PLAN_MS2_CONVERT.md` (C0–C9) and `PLAN_MS2_VIEW.md` (V0–V9) are complete.
`PLAN_COMPRESS.md` (P0–P7) is complete: packed columns — lossless m/z stored as deltas,
log-scaled intensities (0.1 %, default; `--lossless` keeps them exact), log-scaled grids.
`PLAN_CAMERA.md` (L0–L5) is complete: linked cameras across viewer windows
(BroadcastChannel, poses + offsets in data units, Alt+drag for per-window offset) and the
Shift+drag MS2 box-select pointer-lock fix.
**Current work: none — awaiting the next plan.**
Commit each stage when its checks pass, without waiting for review. The real-data files are
in `testdata/ms2/` and `D:\mzml` (read-only; gitignored copies in `testdata/`, never commit
or delete them).
For the older plan,
`PLAN_FINISH.md`: Read its Part 1, then only the stage you are working on and the findings and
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
- Do not commit or push unless the user asks. (Exception: `PLAN_FINISH.md` Part 1,
  "Autonomous run", authorises one commit per finished stage. Never push.)
- No network access except package installs and `localhost`.

## Commands

- Rust: `cargo build --workspace`, `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, `cargo fmt --check`
- Viewer: `cd viewer && npm ci && npm run build && npm test`
- Machine setup: `bash scripts/setup-machine.sh`

## Paths (environment variables; always quote them, the Dropbox path has spaces)

- `LCMS_TESTDATA` (default `/mnt/d/mzml`): real mzML test files
- `LCMS_CPP_SRC` (default `/mnt/d/Dropbox/lcmsworld/lcmsWorld/src`)
- `LCMS_DROPBOX` (default `/mnt/d/Dropbox/lcmsworld`)

## Reporting

At the end of a stage, update `PROGRESS.md` with: the stage, each "Done when" item and its
result (pass / fail / not run), the commands run, and anything the next stage needs to know.
The user is new to Rust: explain Rust-specific errors briefly.
