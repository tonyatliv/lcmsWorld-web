# PLAN_ANNOTATIONS — peptide / feature annotations (stages M0–M5)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply (stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end). Never use
`git add -A` or `git add .`: add files by name, and never commit anything under
`RawFileReader/`. This plan is independent of `PLAN_SERVER.md`; it needs `PLAN_FIX5.md` to be
finished.

The parsing and label-placement code is supplied, already tested (17 unit tests), in
`fix6/`. Copy it; do not rewrite it. The rest (drawing, menus, dialog) is specified below
step by step.

## Part 1 — What the feature is (read once; decisions are final)

The user loads an identification file for the open `.lcms` file. Each identification is a
point (m/z, retention time) with a label (peptide sequence or name). The viewer shows labels
over the 3D view, each above a small dot at the top of the data at that point.

Kept deliberately simple (user instruction):
- No colouring by proximity, no merging of identical identifications, no per-annotation
  styling, no editing, nothing stored in the `.lcms` file.
- Which labels are shown: those whose point is on screen, at most N (setting, default 50),
  highest score first (annotations without a score after those with one), then nearest to
  the screen centre, skipping any label that would overlap one already placed.
- A "Find annotation…" dialog: type text, see matching annotations, click one to fly to it.
  Optionally show only the matching labels.

File formats (parsing follows the C++ `Annotations.cpp`, see `fix6/parse.ts` for details):
- CSV or TSV with a header row. Needs a label column (`peptide`, `sequence`, `name`,
  `modified sequence` or `label`), an m/z column (`m/z`, `mz`, `precursor m/z`, …) and an RT
  column (`rt`, `retention time`, …). Optional: `score`, `accession`, `ptm`/`modifications`.
  RT unit: from the header if it says `(min)` / `(s)`, otherwise the C++ rule: values above
  1.3 × the run length in minutes are seconds, else minutes.
- mzTab (PSM section, else peptide section). RT in seconds, as the standard says.
- mzIdentML (`.mzid`), rank-1 identification of each spectrum; decoys, items with
  `passThreshold="false"` and spectra without a retention time are skipped.
- Any of them gzip-compressed (`.gz`).

Measured: a 114 MB mzIdentML with 200,000 identifications parses in about 3 s (Node).

## Part 2 — Stages

### M0 — Commit the plan

```bash
git add PLAN_ANNOTATIONS.md fix6/ AGENTS.md
git commit -m "Annotation plan + supplied parser and layout code"
```
(Skip if there is nothing to commit.)

### M1 — Install the supplied modules

```bash
mkdir -p viewer/src/annotations
cp fix6/parse.ts              viewer/src/annotations/parse.ts
cp fix6/layout.ts             viewer/src/annotations/layout.ts
cp fix6/annotations.test.ts   viewer/tests/annotations.test.ts
cp fix6/make-demo-annotations.ts viewer/scripts/make-demo-annotations.ts
cd viewer && npm run typecheck && npm run lint && npm test
```
All must pass (17 new tests). Do not edit the copied files.

What they provide:
- `parse.ts`: `parseAnnotations(name, bytes, runRtMaxSec) -> ParseResult`
  (`annotations: Annotation[]`, `format`, `skipped`, `rtUnit`, `warnings`); throws
  `AnnotationError` with a readable message when the file cannot be used.
  `Annotation = { mz, rt (seconds), label, score (number | null), accession, mods }`.
- `layout.ts`: `layoutLabels(input) -> PlacedLabel[]` implements the "which labels" rule
  of Part 1; `matchesFilter(a, filter)`; constants `LABEL_H`, `LABEL_GAP`.

Commit `M1: annotation parsers and label layout (supplied)`.

### M2 — State, settings and loading

1. `viewer/src/ui/settings.ts`: add two settings.
   - `showAnnotations: boolean`, default `true` (add the key to the boolean list in
     `sanitize`).
   - `annotationLabels: number`, default `50`. In `sanitize`: accept it only if it is a
     finite number; round it and clamp it to 0..300.
   Add both to `tests/settings.test.ts` defaults and round-trip tests.
2. `viewer/src/main.ts`, `state`: add
   ```ts
   annotations: null as null | {
     name: string;              // file name shown to the user
     list: Annotation[];
     format: string;
     rtUnit: string;
     skipped: number;
     filter: string;            // lower-case; "" = show all
   },
   ```
   Set it to `null` wherever a new `.lcms` file is opened (`showFile`) and in `closeFile`.
3. New function in `main.ts`:
   ```ts
   async function loadAnnotations(name: string, bytes: Uint8Array): Promise<void>
   ```
   - If no file is open: `showBanner("Open an .lcms file first, then load its annotations.")`, return.
   - `showBanner(\`Loading annotations from ${name}…\`)`, then
     `await new Promise((r) => requestAnimationFrame(() => r(null)))` so the banner paints
     before the (blocking) parse.
   - `parseAnnotations(name, bytes, state.file.meta.rt_max)`. On `AnnotationError` (or any
     error): `showBanner(\`Annotations: ${message}\`)` and return.
   - Count how many annotations fall inside the file's m/z and RT range (`meta.mz_min..mz_max`,
     `meta.rt_min..rt_max`). If none: banner
     `Annotations: none of the ${n} entries fall inside this file's m/z and time range (RT read as ${rtUnit}).`
     and do not keep them. Otherwise keep them all in `state.annotations` (filter `""`), and
     banner `Annotations: ${n} loaded from ${name} (${format}, RT in ${rtUnit}); ${skipped} skipped; ${outside} outside this file's range.`
     plus the parser's warnings joined with "; " if any.
   - `infoRefresh?.(); requestRender();`
4. Ways to load, all calling `loadAnnotations`:
   - A hidden `<input type="file" id="annotation-input" accept=".csv,.tsv,.txt,.mztab,.mzid,.gz">`
     added to `index.html` next to the existing file input; its `change` handler reads
     `file.arrayBuffer()` and resets `value` to `""`.
   - The document `drop` handler (search `document.addEventListener("drop"`): if a file is
     open and the dropped file name matches `/\.(csv|tsv|txt|mztab|mzid)(\.gz)?$/i`, load it
     as annotations instead of calling `acceptFile`.
   - URL parameter `ann`: in `boot`, after the `.lcms` named by `?url=` (or `?file=` if the
     server plan is done) has opened, if `ann` is present resolve it against the page URL,
     `fetch` it (whole file), and load it. Errors go to the banner. The link
     `?url=data/x.lcms&ann=data/x.mzid` therefore opens both.
5. Information panel (`viewer/src/ui/infoPanel.ts`): in the FILE section add a row
   `annotations` showing `N (format)` or `—`. Pass what it needs through `InfoPanelCtx`
   the same way the existing rows get their values.
6. Tests: unit test that `sanitize` clamps `annotationLabels` (-5 → 0, 1000 → 300, "x" → 50).

Commit `M2: annotation state, settings and loading (menu input, drop, ?ann=)`.

### M3 — Drawing the labels

1. `index.html`: inside `#stage`, directly after `<div id="axes"></div>`, add
   `<div id="annotations"></div>` with CSS:
   ```css
   #annotations { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
   .ann-dot { position: absolute; width: 6px; height: 6px; margin: -3px 0 0 -3px; border-radius: 50%;
              background: #d0342c; box-shadow: 0 0 0 1px #fff; }
   .ann-stem { position: absolute; width: 1px; background: #d0342c; }
   .ann-label { position: absolute; height: 16px; line-height: 14px; padding: 0 4px; box-sizing: border-box;
                font: 11px monospace; white-space: nowrap; color: var(--ink);
                background: color-mix(in srgb, var(--bg) 85%, transparent);
                border: 1px solid #d0342c; border-radius: 3px; pointer-events: auto; cursor: pointer; }
   ```
2. `main.ts`: turn the bodies of the two e2e hooks into named functions and make the hooks
   call them (no behaviour change):
   - `function projectData(mz: number, rt: number, y: number): [number, number] | null`
     — the current body of `window.lcmsProject`;
   - `function surfaceTopY(mz: number, rt: number): number | null` — the current body of
     `window.lcmsSurfaceAt`.
3. `main.ts`, new function `drawAnnotations(): void`, called at the end of `render()`
   right after the axes overlay is drawn (search `renderAxesDom(`), and also when there is
   no file (it then clears the overlay):
   - `const el = document.querySelector<HTMLElement>("#annotations")`; if absent return.
   - If `!state.file || !state.annotations || !settings().showAnnotations`: empty `el`
     (`el.replaceChildren()`) and return.
   - Measure text width once with a canvas 2D context set to `11px monospace` and cache
     the width of one character (monospace): `textWidth = (s) => s.length * charW`.
   - Call `layoutLabels` with: the annotations, the filter, `settings().annotationLabels`,
     `viewW = canvas.clientWidth`, `viewH = canvas.clientHeight`,
     `projectGround = (mz, rt) => projectData(mz, rt, 0)`,
     `projectTop = (mz, rt) => projectData(mz, rt, surfaceTopY(mz, rt) ?? 0)`, `textWidth`.
   - Rebuild the overlay's children (simple `replaceChildren` with new elements; at most 300
     labels, so no pooling is needed). For each placed label create:
     a `.ann-dot` at (`x`, `y`); a `.ann-stem` from `y - LABEL_GAP` to `y` at `x`
     (`left: x px; top: y - LABEL_GAP px; height: LABEL_GAP px`); a `.ann-label` at
     (`bx`, `by`) with width `bw`, text = the label, and `title` =
     `${label}\nm/z ${mz.toFixed(4)}  RT ${(rt / 60).toFixed(2)} min` plus
     `\nscore ${score}` if not null, `\n${accession}` and `\n${mods}` if not empty.
     Clicking the label calls `flyTo(annotation)` (M4).
   - Dots and labels may be hidden behind peaks in 3D; that is accepted (no occlusion test).
4. Every change that already causes a render (camera, stretch, settings, tile arrival)
   therefore also updates the labels. Nothing else is needed.
5. Tests: e2e `viewer/e2e/m3.spec.ts` on `/?url=/demo/small.lcms`:
   - load `viewer/public/demo/small-annotations.csv` (created in M5; create it now with the
     command in M5 step 1) through `page.setInputFiles("#annotation-input", path)`;
   - wait for the scene to settle (copy the `settled` helper from `e2e/h4.spec.ts`);
   - `#annotations .ann-label` count is between 1 and 50, and every label's box lies inside
     the canvas;
   - set `annotationLabels` to 2 through the View menu slider (M4) or directly through
     `saveSettings` exposed for tests (add `window.lcmsSaveSettings` next to the other e2e
     hooks if needed): at most 2 labels;
   - untick View > Annotations > Show annotations: 0 labels.

Commit `M3: annotation labels drawn over the view`.

### M4 — Menus and the Find dialog

1. File menu (`fileItems`), after "Properties…":
   - `Load annotations…` — enabled when a file is open; clicks `#annotation-input`.
   - `Clear annotations` — enabled when `state.annotations` is not null; sets it to null,
     refreshes the info panel, renders.
2. View menu (`viewItems`), after "Show small values", a submenu `Annotations`:
   - check `Show annotations` (setting `showAnnotations`);
   - slider `Labels shown`, 0–300, step 10, value = `settings().annotationLabels`,
     format = the number; `set` saves the setting and renders;
   - action `Find annotation…` (enabled when annotations are loaded) → `showFindDialog()`.
3. `function flyTo(a: Annotation)`: `setTarget` to `clampTarget(a.mz, a.rt, meta)` (use the
   same target-setting path the double-click uses, see `cameraHooks().setTarget`), then
   `state.camera.zoomToward(...)` so the distance becomes `Math.min(state.camera.distance, 0.15)`
   (call `state.camera.zoomToward(target / state.camera.distance)`; it animates), then
   `requestRender()`.
4. `showFindDialog()` using `showDialog` from `ui/dialog.ts`:
   - a text input (autofocus), a checkbox `Show only matching labels` (checked if the
     current filter is not empty), a line `N matches`, and a list.
   - On each input event: `filter = input.value.trim().toLowerCase()`; matches =
     annotations where `matchesFilter(a, filter)`; sort by score (descending, nulls last),
     then label; show the first 200 rows, each:
     `label — m/z 500.2500 — 12.50 min — accession` (accession part only if not empty).
     If the checkbox is checked, set `state.annotations.filter = filter` and render.
   - Checkbox change: filter becomes the input text (checked) or `""` (unchecked); render.
   - Clicking a row: `flyTo(that annotation)`, close the dialog.
   - Button `Close`.
   Keys typed in the dialog must not move the camera: check that the existing keyboard
   handler ignores events from inputs (it does for `INPUT`; verify).
5. Tests: e2e (extend `m3.spec.ts`): open Find, type `peak 1`, the list shows `Peak 1`
   first (also `Peak 10`, `Peak 11`, `Peak 12`); click it: `window.lcmsState.target` is
   within 0.01 m/z and 1 s of that annotation, and the camera distance (after the zoom
   animation, wait 1 s) is at most 0.15. With "Show only matching labels" ticked and text
   `peak 2`, every visible label contains `Peak 2`.

Commit `M4: annotation menus and Find dialog`.

### M5 — Demo file, documentation, full check

1. Create the demo annotation file and commit it:
   ```bash
   cd viewer && node scripts/make-demo-annotations.ts public/demo/small.lcms public/demo/small-annotations.csv
   ```
   (12 local maxima of the demo file, labelled "Peak 1"… with a score.)
2. Help menu or landing page: nothing new. In `README.md` add a short section
   "Annotations": the accepted formats and columns (copy the list from Part 1), how to load
   (File menu, drag and drop, `&ann=` in the link), and the demo link
   `?url=demo/small.lcms&ann=demo/small-annotations.csv`.
3. Full check: `cd viewer && npm run typecheck && npm run lint && npm test && npm run build && npm run e2e:fast`.
4. If a real identification file for one of the test data files exists in `$LCMS_TESTDATA`
   (look for `*.mzid`, `*.mzid.gz`, `*.mztab`, `*.csv`): load it in an e2e or node check
   against the matching `.lcms` and record the count, skipped, and outside numbers in
   `PROGRESS.md`. If none exists, list "a real .mzid for a test file" under "Needs the user".
5. `PROGRESS.md` section "Annotations plan — summary"; `AGENTS.md` "Current work": say
   `PLAN_ANNOTATIONS.md` (M0–M5) is complete.

Commit `M5: annotation demo file, docs; annotations plan complete`.

## Part 3 — Not in this plan

- Hiding labels behind peaks (occlusion), proximity colouring, merging identical
  identifications, label colours by score.
- Storing annotations inside `.lcms` files or on the server.
- Parsing in a worker: a large mzIdentML blocks the page for a few seconds while it loads;
  the banner says it is loading.
