## PLAN_ORGANIZE — repository tidy-up, code splits, docs (2026-11-23)

Order (plan Part 5): O1a → O1b → O1c → D1 → D3 → D4 → O2 → O3a…O3e → D2 → D5 → D6 →
O4a → O4b → O4c → O5 → D7; O6 only if asked. No behaviour changes (Part 0.1).

### e2e baseline established at the O1b run

`npm run e2e:fast` at this point: **73 passed, 2 failed** in 49.5 min (single worker,
reused Vite dev server). The two failures are pre-existing and unrelated to any move —
`git diff e37b436 -- viewer` is empty (renames touched no code), and both fail when
re-run alone:

- `f6.spec.ts:108` "the View controls sliders follow the keyboard changes" — reads
  the intensity stretch slider (`.menu-slider` index 2) expecting `> 0`, got `0`.
- `s12.spec.ts:24` "side panel exists and m/z stretch pulls in finer tiles" —
  `.menu-slider` first no longer contains "m/z stretch".

Both look like the "View controls" menu markup having drifted from these old specs. They
are **not fixed here** (Part 0.1: report, don't fix inside this plan). Treat 73/2 as the
baseline; later code stages must not add new failures.

### O1a — tidy .gitignore — done 2026-11-23
- Rewrote `.gitignore` into five commented groups (build output; node/vite/playwright;
  test data + local files; licensed third-party; deployment bundles). Removed the
  duplicate `testdata/synth/` and `RawFileReader/`; collapsed the five narrow
  `testdata/...` lines into `testdata/`; kept the four `viewer/public/fixtures/*` lines
  verbatim.
- Done when: `git status --ignored --porcelain` diff before/after — the ignored set is
  identical (empty diff of the `!!` entries; the only full-diff line is the `M .gitignore`
  edit itself). PASS.

### O1b — move finished plans and fix sources to plans/ — done 2026-11-23
- `git mv` 13 finished-plan files into `plans/` and fix2/4/5/6/7 into `plans/fix-sources/`.
- Done when: `git show --stat --find-renames HEAD` = 34 renames, 0 line changes; full checks
  match baseline (cargo fmt/clippy/test 166 ok; viewer lint/build/vitest 304; e2e:fast 73/2).
  PASS.

### O1c — split PROGRESS.md into archive/; update pointers — done 2026-11-23
- Split the old 3 374-line PROGRESS.md by `## ` headings into `archive/progress-1…7` plus a
  new short top header (current work + finished-plan→plan-file→archive table + "see
  archive/plans"). Everything after `## L5` (dated entries from 2026-11-19 on) stays in
  PROGRESS.md (now 243 lines + this section).
- Done when: byte-for-byte reconstruction diff (header 1–16 + archive 1…7 + the rest) against
  `git show HEAD:PROGRESS.md` — empty, PASS. `git grep` for followable stale plan paths in the
  working docs/scripts/config shows only `PLAN_ORGANIZE.md` (root, correct), the updated
  `plans/PLAN_FINISH.md`, and code-comment citations (`fixes.md F5`, `PLAN_SERVER.md 1.6`)
  left untouched per Part 0.5 — PASS. Full checks match baseline (docs-only; e2e:fast 73/2).

### O2 — viewer drawing helpers out of main.ts — done 2026-11-23

Baseline (clean HEAD, full `npm run e2e` with `@slow`, 1 worker, 1.3 h):
**91 passed / 3 failed / 1 skipped**. Failure set (all pre-existing, reported not fixed):
- `f6.spec.ts:108` View-controls slider (fast set, known from the O1b baseline)
- `s12.spec.ts:24` View-controls / `m/z stretch` slider (fast set, known)
- `f7.spec.ts:169` "a scan's last point joins its ghost…" `@slow` deep-zoom flake (only in the
  full set; passes `f7:57`)

**Process lesson:** never edit viewer source while an e2e run is live — the Vite dev server
hot-reloads the file the tests are driving. An early baseline attempt was corrupted that way
(80 failures as a half-edited `main.ts` was served). Baselines/after-runs were then taken from
clean trees only (WIP stashed), no concurrent edits.

Moved (behaviour-preserving): `groundQuad`, `groundCorners`, `dataWindowClip`, `intersectClip`,
`drawGrid`, `drawWire`, `stickHalfMz` → `viewer/src/render/scene.ts` (246 lines); `drawAnnotations`,
`hideAnnPool`, the `annPool`/`annKey`/`annCharW` cache → `viewer/src/annotations/draw.ts` (147
lines). Each moved function takes the live values it reads as parameters (the `state` slice, and a
`viewMeta()` getter / `canvas` for the file that changes over time) — nothing imports `main.ts`.
The five `annKey = ""` stale-key resets in `main.ts` became `invalidateAnnotations()`. Call order in
`render()` unchanged.

Done when: full checks green (cargo fmt/clippy/test; viewer lint/build/vitest 304; no `eslint-disable`,
no unused imports) and full `npm run e2e` **91 / 3 / 1 — identical to the baseline**; `git diff
viewer/tests viewer/e2e` empty; main.ts 3 782 → 3 477 lines. PASS. This 91/3/1 set is now the shared
baseline for the remaining behaviour-preserving O-stages.

## PLAN_ORGANIZE — status checkpoint (2026-11-23, stopped at user request)

Done and committed (all green, no behaviour change, no e2e regression):

| Stage | Commit | Result |
|---|---|---|
| O1a tidy `.gitignore` | 42d04de | ignored set unchanged (diff of `!!` entries empty) |
| O1b move plans + fix sources | bb36a2b | 34 renames, 0 line changes |
| O1c split PROGRESS.md → `archive/` | 943725b | byte-for-byte reconstruction diff empty |
| (record) O1 results | f0e42a3 | docs |
| D1 `docs/` skeleton | ca42954 | all doc links resolve |
| D3 `architecture.md` + `format.md` | 52abfac | all doc links resolve |
| D4 `plugins.md` | a90c6e2 | no vendor named |
| O2 scene + annotation drawing out of `main.ts` | 687b0a5 | e2e `@slow` **91 / 3 / 1 = baseline**; main.ts 3 782 → 3 477 |

**Shared e2e baseline for the rest of the plan** (clean HEAD, full `npm run e2e` with `@slow`,
1 worker, 1.3 h): **91 passed / 3 failed / 1 skipped**. The three failures are pre-existing and
must not be "fixed" inside this plan (Part 0.1): `f6.spec.ts:108`, `s12.spec.ts:24`, and the
deep-zoom flake `f7.spec.ts:169` (`@slow`). Later behaviour-preserving O-stages must reproduce
this set, not add to it. (Earlier `e2e:fast` baseline: 73 / 2 — `f6:108`, `s12:24`.)

**Process lesson (do not repeat):** an e2e run must never overlap a source edit. The Vite dev
server hot-reloads the very file the Playwright tests are driving; an early O2 baseline was
corrupted (80 failures) because `main.ts` was edited mid-run. Take baselines/after-runs from
clean trees (stash WIP), one e2e at a time.

**Work remaining** (not started): O3a–O3e, D2, D5, D6, O4a–O4c, O5, D7. The user chose to
**defer the main.ts O3 splits** (each ~80-min `@slow` e2e run, high regression risk — O3a alone
threads ~40 `main.ts` internals into `installTestHooks`) and to next do the **docs (D2, D5, D6,
D7)** and the **Rust `lcms-core` splits (O4a–O4c)**, which are verified by `cargo doc` API
equality + byte-identical `lcms build` output + `e2e:fast` rather than the full `@slow` suite.

For O4, the Part 3 extra baselines (API list `all.html`, and `lcms build` output bytes for
`small.mzML` and `small_dda.mzML --ms2 top`) have **not** been taken yet — take them at the O4a
starting commit before cutting.

## 2026-11-27 — PLAN_ORGANIZE revised; O3-0 `app/state.ts`

- Plan revised with the user (see PLAN_ORGANIZE.md Part 5 "Revision — 2026-11-27"): O3 now,
  new Part 0.8 (file size is a judgement, not a rule), lighter per-step e2e.
- **New shared baseline** (commit 8c93560, `npm run e2e` with `@slow`, 1.3 h): **92 passed /
  4 failed / 1 skipped** (97). Failing: `f6.spec.ts:108`, `s12.spec.ts:24`, `f7.spec.ts:169`
  (known) and **`f8.spec.ts:31` (@slow, marker jumps between exact points) — new since the
  2026-11-23 baseline**; not investigated here (Part 0.1), reported for a separate fix.
  Rust at 8c93560: fmt, clippy clean; 166 tests pass.
- O3-0: `state` object (and `GpuResources`) moved byte-for-byte into
  `viewer/src/app/state.ts` (checked with `diff`); eight loose module `let`s (`cameraStep`,
  `infoRefresh`, `orientMarker`, `camLink`, `serverCfg`, `serverCfgPromise`, `openedFromLink`,
  `ms2Fetcher`) became fields of an exported `app` object; `requestRender`, `showBanner` and
  `bannerEl` moved there. `main.ts` registers `render` with `setRenderFn` once at load;
  `requestRender` throws if called before that (no silent fallback). `main.ts` diff: only the
  moved block, `app.` prefixes and imports. 3 542 -> 3 430 lines.
- Checks: lint clean; typecheck + vite build pass; vitest 359 pass; `e2e:fast` 74 passed /
  3 failed: `f6:108`, `s12:24` (baseline) and `flight.spec.ts:183` (ring game, timed out
  waiting 400 s for a game phase under load). `flight.spec.ts` re-run alone: 3 / 3 pass
  (24.3 min) — flaky under load, as `v4` is. Cargo: not re-run (no Rust change).

## 2026-11-27 — O3a–O3e: `main.ts` split into `viewer/src/app/`

Commits b81c740 (O3a), 0b587a1 (O3b), d32c78c (O3c), b878d57 (O3c2), f63c9e5 (O3d), 9af805c (O3e).
`main.ts` 3 542 -> 975 lines (report, not a target). New modules:

| Module | Holds |
|---|---|
| `app/state.ts` (O3-0, O3b) | `state`, `app` handles, `requestRender`, `showBanner`, `canvas`, `viewMeta`, `touchScreen`, `renderDistance` |
| `app/testHooks.ts` | the `window.lcms*` e2e hooks except the MS2 ones; `installTestHooks(deps)` |
| `app/pick.ts` | `pickSurfaceCtx`, `marchHit`, `doPick`, `updateMarker`, `makeSurfaceTop`, `makeProjector`, `projectData` |
| `app/menus.ts` | menu bar + dialogs; `wireMenus(actions: MenuActions)` |
| `app/plugins.ts` | `createPlugins(deps)`: Plugins menu, accept list, file routing, unlock words |
| `app/ms2pane.ts` | MS2 pane state (private), selection/merge, `ms2Overlays()` (the MS2 block of `render()`, user OK), MS2 hooks, `applyPanelVisibility` |
| `app/open.ts` | `createOpener(deps)`: open/build/swap/close, `buildUi` |
| `app/annotations.ts` | annotation + companion loading, `createAnnotationPanel()`, `flyTo` |

- Import graph: `state` is a leaf; no `app/` module imports `main.ts`; no cycles.
- Every moved block was compared with the old `main.ts` (whitespace/`export` ignored): identical
  except the listed renames: `!flight` -> parameter `flying`; `flyTo` assigns `state.target`
  instead of `cameraHooks().setTarget` (which did exactly that); menu/plugin/open code calls
  `actions.` / `deps.` instead of main's functions; `setting()` moved to `ui/settings.ts`.
- Deviations from the plan text (Part 0.8 judgement): `makeProjector`/`projectData` and
  `makeSurfaceTop` are real app code (render, annotations), not test hooks -> `app/pick.ts`;
  MS2 hooks moved with the pane in O3d; annotation loading got its own module instead of
  sharing `app/open.ts`; `cameraHooks` and `loadServerConfig` stay in `main.ts` (input wiring,
  boot); the annotation panel is created by an explicit `createAnnotationPanel()` call at its
  old place in `main.ts` (not at import), so start-up order is unchanged.
- Fixed in passing: the `loadPlugins` doc comment left orphaned by O3c2 moved with it (O3e).
- Checks: each commit: typecheck, eslint clean, vitest 359 pass. O3a: full `npm run e2e`
  92 passed / 4 failed / 1 skipped — identical to the baseline. O3b–O3e (user: one full run
  after all of them, roll back if needed): see the result line below.
- **Result after O3e** (9af805c, full `npm run e2e` with `@slow`, 1.2 h): **92 passed / 4 failed /
  1 skipped — identical to the baseline** (same four: `f6:108`, `s12:24`, `f7:169`, `f8:31`).
  O3 is complete. Next (Part 5): O5, then O4a–O4c, then D2, D5, D6, D7.

## 2026-11-27 — O5, O4a–O4c, D2, D5, D6, D7: PLAN_ORGANIZE finished

- **O5** (commits up to e2be454): mapping table in `docs/dev/tests.md`; 36 specs renamed by feature
  (renames only, 0 lines changed); old names updated in spec comments and
  `playwright.config.ts`. `playwright test --list`: 97 tests in 40 files (unchanged). Full
  e2e: 92 / 4 / 1, same four failures under their new names (`pick-marker:31`,
  `profile-joins:169`, `stretch-shortcuts:108`, `view-persistence:24`).
- **O4a–O4c** (6e4f676, eef1986, ccd0dd6, each after a rename-only commit): `format/` (7
  section files + tests), `mzml/` (`numpress.rs` + tests; reader kept whole), `builder/`
  (`intake`, `strips`, `ms2`, `slice` + tests). Splits recorded in DECISIONS.md. For each:
  fmt, clippy clean; 166 Rust tests pass; `cargo doc` API list (all.html hrefs) identical to
  the baseline; `lcms build` output byte-identical for `small.mzML` and
  `small_dda.mzML --ms2 top` (builds checked deterministic first); `npm run wasm`, viewer
  build and 359 unit tests pass. Full e2e after O4c (1.4 h): 92 / 4 / 1 — matches the baseline.
- **D2**: `docs/cli.md` (six commands from `lcms --help`; the plan's list of five was out of
  date), `docs/reference/server-json.md`, `docs/reference/plugin-manifest.md`. `cargo doc
  --workspace --no-deps` had 3 warnings at baseline (XML tag names in doc comments); now 0,
  and it is in the README checks.
- **D5**: README Annotations and Hosting sections moved to `docs/user/` (README keeps a link);
  new `docs/user/menus.md`, `ms2-pane.md`, `cameras.md`, and `docs/dev/tests.md`. All
  relative links in `docs/` and README resolve.
- **D6**: `docs/deploy.md`. **D7**: AGENTS.md maintenance rules (file size, viewer `app/`
  and Rust layout, documentation impact, finishing a plan).
- Not done: O6 (CLI split) — optional, only if asked. Pre-existing e2e failures (four, above)
  are untouched by this plan; `pick-marker:31` is new since 2026-11-23 and needs its own fix.
