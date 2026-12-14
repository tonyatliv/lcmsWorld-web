# Running the tests

_Audience: developers._

The full list of checks every change must pass is in the README ("Checks every stage must
pass"). This page explains the test suites.

## Rust

```bash
cargo test --workspace        # unit and integration tests of lcms-core, lcms-tims, lcms-cli, lcms-wasm
```

Unit tests sit beside the code (`mod tests` in `tests.rs` files, e.g.
`crates/lcms-core/src/builder/tests.rs`). Real-data mzML test files are found through
`$LCMS_TESTDATA`, and Bruker timsTOF `.d` runs for `lcms-tims` through `$LCMS_TIMSTOF`
(see [SETUP.md](../../SETUP.md)).

## Viewer unit tests (Vitest)

```bash
cd viewer
npm test                      # vitest run: tests/**/*.test.ts
```

Pure logic (selection, picking maths, settings, parsers, …) is tested here without a
browser. Keep new logic in modules that can be tested this way; `main.ts` and `app/` wire it
to the page.

## Browser tests (Playwright)

```bash
cd viewer
npm run e2e:fast              # everything except tests tagged @slow (about 50 minutes)
npm run e2e                   # all tests, including @slow (about 80 minutes)
npx playwright test e2e/ms2-pane.spec.ts    # one spec
```

- Playwright starts the Vite dev server itself (`npm run dev`, port 5173) or reuses a
  running one (`viewer/playwright.config.ts`).
- Tests run one at a time (`workers: 1`): deep-zoom tests saturate the headless software
  renderer. Some are timing-sensitive under load; if one fails, run that spec alone once
  before suspecting a change.
- **Do not edit source files during a run.** The dev server reloads changed files into the
  page under test, which breaks unrelated tests.
- Tests drive and inspect the viewer through `window.lcms*` hooks
  (`viewer/src/app/testHooks.ts`, the MS2 hooks in `viewer/src/app/ms2pane.ts`, and the
  ion-mobility hooks in `viewer/src/app/mobility.ts`). Their names and return values are part
  of the test contract.

### Fixtures

`viewer/public/fixtures/` holds the files the specs open. `small.lcms`, `small_ms2.lcms`,
`small_ms2_v2.lcms`, `small_mobility.lcms` and `tiny.lcms` are tracked in git. The others are
listed in `.gitignore` and must be copied in: `small.mzML` and `small_dda.mzML` from
`testdata/synth/`, `datasetA.lcms` and `timstof_dia.lcms` (built from
`$LCMS_TIMSTOF/PXD029836/…_1418.d`) from `testdata/out/`, and `small_c.lcms`.
A spec whose fixture is missing is skipped with a message naming the file. The plugin
fixture is `viewer/e2e/fixtures/plugin-scanstream/` (see [../plugins.md](../plugins.md)).

## e2e spec names

The Playwright specs in `viewer/e2e/` were named after the plan stage that added them until
PLAN_ORGANIZE O5 renamed them by feature. Old names still appear in finished plans,
`archive/`, `DECISIONS.md` and old commit messages; this table maps them. "Plan" is the plan
file in `plans/` (or `PLAN.md` Part C for the S-stages).

| Old name | New name | What it tests (first test) | Origin |
|---|---|---|---|
| `c7.spec.ts` | `build-memory.spec.ts` | datasetB centroid mzML builds in the browser and records peak build memory | C7, PLAN_MS2_CONVERT |
| `f1.spec.ts` | `ground-and-layers.spec.ts` | ground quad uses the live stretch sliders; a second file frees the first file's grid layers | F1, PLAN_FINISH |
| `f2.spec.ts` | `menus.spec.ts` | each top-level menu opens and closes by click and by Esc | F2, PLAN_FINISH |
| `f3.spec.ts` | `info-panel.spec.ts` | information panel: exact and grid picks | F3, PLAN_FINISH |
| `f4.spec.ts` | `grid-lines-axes.spec.ts` | grid lines and axis numbering | F4, PLAN_FINISH |
| `f5.spec.ts` | `orientation-marker.spec.ts` | orientation marker | F5, PLAN_FINISH |
| `f6.spec.ts` | `stretch-shortcuts.spec.ts` | keyboard and wheel stretch shortcuts | F6, PLAN_FINISH |
| `f7.spec.ts` | `profile-joins.spec.ts` | profile: one continuous coloured run across an exact-tile join | F7, PLAN_FINISH |
| `f8.spec.ts` | `pick-marker.spec.ts` | the pick marker jumps between exact points; hidden over a grid tile | F8, PLAN_FINISH |
| `f9.spec.ts` | `wireframe.spec.ts` | wireframe lines visible at deep zoom, almost invisible fully out | F9, PLAN_FINISH |
| `f12.spec.ts` | `build-live-view.spec.ts` | build while viewing: strips appear, camera survives checkpoints | F12, PLAN_FINISH |
| `g1.spec.ts` | `large-file-settle.spec.ts` | large file settles at every zoom (no thrash) | G1, PLAN_FIX2 |
| `g3.spec.ts` | `ground-and-sky.spec.ts` | ground plane is the ramp base, sky is the background | G3, PLAN_FIX2 |
| `h4.spec.ts` | `lighting.spec.ts` | lit ground at the plane centre, bright tops, darker sides | H4, PLAN_FIX4 |
| `k6.spec.ts` | `server-open.spec.ts` | `?file=` opens through `data/` with Range requests; server menu items | K6, PLAN_SERVER |
| `l4.spec.ts` | `linked-cameras.spec.ts` | linked cameras across windows | L4, PLAN_CAMERA |
| `m3.spec.ts` | `annotations.spec.ts` | annotation labels over the demo view; the Annotations panel | M3, PLAN_ANNOTATIONS |
| `n6.spec.ts` | `companion-files.spec.ts` | a companion annotation file next to the .lcms loads automatically | N6, PLAN_ANNOTATIONS2 |
| `p3.spec.ts` | `wasm-native-bytes.spec.ts` | wasm build bytes match native build bytes | P3, PLAN_COMPRESS |
| `p4.spec.ts` | `old-ms2-fixture.spec.ts` | the minor-2 `small_ms2_v2` fixture still opens and reports MS2 | P4, PLAN_COMPRESS |
| `p5.spec.ts` | `intensity-storage.spec.ts` | intensity storage reported for default and lossless builds | P5, PLAN_COMPRESS |
| `s7.spec.ts` | `controls.spec.ts` | ground rectangle is visible and all controls move the view | S7, PLAN.md |
| `s8.spec.ts` | `root-tiles.spec.ts` | root grid tiles render; no ground gaps between roots | S8, PLAN.md |
| `s9.spec.ts` | `refinement.spec.ts` | zooming refines without holes; tiny budgets; slow network | S9, PLAN.md |
| `s10.spec.ts` | `exact-tiles.spec.ts` | deep zoom draws exact blocks; exact layer toggles | S10, PLAN.md |
| `s11.spec.ts` | `picking.spec.ts` | hover pick and read-out; double-click retargets | S11, PLAN.md |
| `s12.spec.ts` | `view-persistence.spec.ts` | side panel and stretch; axis labels; settings and camera persist across reload | S12, PLAN.md |
| `s13.spec.ts` | `build-in-tab.spec.ts` | dropping an mzML builds it in the tab and matches the native build | S13, PLAN.md |
| `s14.spec.ts` | `hosting.spec.ts` | static dist served from a sub-directory; Range errors | S14, PLAN.md |
| `stretchSlider.spec.ts` | `stretch-slider.spec.ts` | stretch sliders snap back to x1 and reset on double-click | (user fix) |
| `v3.spec.ts` | `ms2-pane.spec.ts` | the spectrum pane shows a spectrum, zooms and hides | V3, PLAN_MS2_VIEW |
| `v4.spec.ts` | `ms2-selection.spec.ts` | MS2 selection by click, box, keys and touch | V4, PLAN_MS2_VIEW |
| `v5.spec.ts` | `ms2-precursor-dots.spec.ts` | DDA precursor dots are thinned by screen spacing | V5, PLAN_MS2_VIEW |
| `v6.spec.ts` | `ms2-id-placement.spec.ts` | mzid without RT places by spectrum ID; clicking a label selects the spectrum | V6, PLAN_MS2_VIEW |
| `v7.spec.ts` | `ms2-companion-server.spec.ts` | `?file=` with an mzid companion places by ID | V7, PLAN_MS2_VIEW |
| `v8.spec.ts` | `ms2-real-data.spec.ts` | real-data MS2 checks (PXD000001, datasetB, DIA) | V8, PLAN_MS2_VIEW |

Unchanged: `flight.spec.ts`, `idx.spec.ts`, `merge.spec.ts`, `plugin.spec.ts`. Added in later
plans: `fragment-labels.spec.ts`, `fragment-labels-dia.spec.ts`, `diann-report.spec.ts`
(`PLAN_FRAGMENTS`), `embed-*.spec.ts` (`PLAN_EMBED`), and `mobility-view.spec.ts`
(`PLAN_MOBILITY`).
