# PLAN_MS2_VIEW — showing MS2 spectra, and identifications placed by spectrum ID (stages V0–V9)

Read `AGENTS.md` first. Same autonomous-run rules as `PLAN_MS2_CONVERT.md` (stages in order,
one commit per stage, never push, never `git add -A`, never commit `RawFileReader/` or
`testdata/`, three attempts then BLOCKED, never fake or weaken a test). This plan starts
when `PLAN_MS2_CONVERT.md` C9 is committed. It needs the format of that plan (sections
`SIDS`, `M2IX`, `M2WN`, `M2BK`, META `ms2`) and the fixture
`viewer/public/fixtures/small_ms2.lcms`.

**You cannot judge how the pictures look; the user will.** Build what is specified, keep
the e2e checks numeric (pixel counts, element positions, values), and at the end list in
`PROGRESS.md` exactly what the user should look at (file, view, action, expected result).

## Part 1 — Design (decisions are final)

### 1.1 What the user gets

1. **A spectrum pane** below the 3D view (a horizontal split; about 30 % of the stage height,
   divider draggable between 15 % and 70 %, remembered in settings). It shows one MS2
   spectrum as a line drawing (sticks for centroid spectra, a polyline for profile ones),
   with an m/z axis, a relative-intensity axis (0–100 %), and a title line: native ID, RT
   (min), precursor m/z, charge, isolation window, collision energy, "peaks stored / source
   filter" (from META `ms2`: e.g. "top 20 per 100 m/z").
   - The pane exists only when the open file has `M2IX` with stored peaks. `View > MS2
     spectrum pane` (check, default on) hides/shows it. With `--ms2 off` files the pane is
     absent, but spectrum IDs still place identifications (1.5).
   - Portrait screens: the pane sits between the 3D view and the information panel.
2. **Click to pick a spectrum.** A single click on the 3D view (no drag: the pointer moved
   less than 4 px; not part of a double click) picks the data point under the cursor
   (`pickData`, as hover does) and selects the nearest MS2 spectrum (1.3). The 3D view draws
   a box on the ground around the selected spectrum's isolation window × its time span
   (1.4). Clicking where there is no MS2 within reach clears the selection.
3. **Several spectra.** Shift+click adds the nearest spectrum to the selection (toggle);
   Shift+drag draws a box on the ground and selects every MS2 spectrum whose precursor (DDA)
   or window (DIA) and RT fall inside it (at most 50; the pane says "50 of N" when cut). The
   pane then shows either an **overlay** (up to 8 spectra, distinct colours, a legend; more
   than 8: only the first 8 drawn, the legend says so) or the **average** (1.6). A two-state
   button in the pane switches; the choice is remembered in settings.
4. **Stepping.** With the pane focused (or the 3D view, when one spectrum is selected):
   `[` and `]` select the previous / next spectrum — for DIA the same window in the
   previous / next cycle, for DDA the previous / next MS2 in time.
5. **Precursor dots.** `View > Show MS2 precursors` (check, default on): when the visible
   region contains at most 3000 MS2 precursors (DDA) — counted with the index (binary search
   on RT, then m/z test) — draw each as a small dot on the ground at (precursor m/z, RT).
   More than 3000: no dots (and no cost). For DIA nothing is drawn per spectrum; instead, when
   zoomed in so that a window is wider than 40 px, the window edges of the cycle nearest the
   camera target are drawn as faint lines along time. (Simple first version; the user will
   judge.)
6. **Identifications linked to spectra.** An annotation that came with a spectrum ID shows
   its spectrum when clicked (label, panel row): fly to it as now, and select its spectrum.
7. **Info panel.** When a spectrum is selected, the information panel gets an "MS2" block
   with the same fields as the pane title plus the parent MS1 scan's RT.

### 1.2 Loading (nothing is fetched until needed)

`viewer/src/format/ms2.ts` (new):

```ts
export interface Ms2Index {
  count: number;
  rt: Float64Array; precursorMz: Float64Array; isoLo: Float32Array; isoHi: Float32Array;
  spectrumIndex: Uint32Array; parentIndex: Uint32Array; window: Uint16Array;
  charge: Uint8Array; flags: Uint8Array; block: Uint32Array; firstPeak: Uint32Array;
  nPeaks: Uint32Array; collisionEnergy: Float32Array; precursorIntensity: Float32Array;
}
export interface Ms2Block { offset: number; length: number; rawLength: number;
  firstSpectrum: number; spectrumCount: number; peakCount: number; encoding: number; }
export interface Ms2Spectrum { i: number; mz: Float64Array; intensity: Float32Array; centroid: boolean; }
export function decodeM2ix(buf: ArrayBuffer): Ms2Index;      // tolerant: record_size >= 56
export function decodeM2bk(buf: ArrayBuffer): Ms2Block[];    // record_size >= 32
export function decodeM2wn(buf: ArrayBuffer): { lo: Float64Array; hi: Float64Array };
export function decodeSids(buf: ArrayBuffer): Map<string, number>; // native id -> spectrum_index
```

`LcmsFile` gains `ms2(): Promise<Ms2Data | null>` (cached; null when the file has no `M2IX`)
where `Ms2Data = { index, blocks, windows, spectrum(i): Promise<Ms2Spectrum> }` and
`ids(): Promise<Map<string, number> | null>` (cached; null without `SIDS`). Block payloads
are fetched with one range read each, decoded in the tile worker (new message kind
`"ms2block"`: inflate, then split into the two arrays — never block the main thread on a
multi-megabyte inflate), and kept in a small LRU (8 blocks). An unknown block `encoding` →
the spectrum is reported as "stored in a newer encoding" in the pane, not an exception.

The index is loaded when (a) the pane is first shown, (b) the first click, (c) annotations
with spectrum IDs are loaded, or (d) precursor dots are needed — whichever comes first —
and a banner "Loading MS2 index…" is shown if it takes longer than 300 ms.

### 1.3 Nearest spectrum to a click (pure function, unit-tested)

`viewer/src/ms2/select.ts`:

```ts
export function nearestSpectrum(ix: Ms2Index, mz: number, rt: number, opts: {
  acquisition: "dda" | "dia" | "unknown"; rtReach: number; mzReach: number; }): number | -1;
```

- DDA / unknown: candidates are spectra with `|rt - ix.rt| <= rtReach` (binary search) and
  `|mz - precursorMz| <= mzReach`. Score `(Δrt / rtReach)² + (Δmz / mzReach)²`; lowest wins;
  ties → the earlier spectrum. `-1` when none.
- DIA: candidates are spectra whose window contains `mz` (`isoLo <= mz < isoHi`); the one
  with the smallest `|Δrt|` within `rtReach` wins.
- Reaches come from the view: `rtReach = max(3 s, 3 % of the visible RT span)`,
  `mzReach = max(0.02, 3 % of the visible m/z span)` (DDA). The visible span is the axes'
  `visibleRegion`.

`boxSelect(ix, mz0, mz1, rt0, rt1, acquisition, cap = 50): number[]` for Shift+drag.

### 1.4 The selection box in 3D

On the ground (y = 0), drawn with the existing ground line program after the grid lines and
before the tiles (so peaks hide it, as grid lines are hidden): a rectangle from
`isoLo`..`isoHi` (DDA with no isolation bounds: `precursorMz ± 0.5`) × from the spectrum's
RT to the next MS2 spectrum's RT in the same window (DIA) or `rt ± 1 s` (DDA). Plus a small
upright marker (a vertical line from the ground to 25 % of the height scale at the precursor
m/z and RT) so the selection is visible behind peaks. Colour: the theme's highlight colour
(add one to `theme.ts` if there is none: a saturated orange that reads on both themes).
Several selected spectra: one rectangle each, in their overlay colours.

### 1.5 Identifications by spectrum ID (annotations)

`viewer/src/annotations/parse.ts` (pure, as now):

- `Annotation` gains `spectrumId?: string` and `spectraData?: string` (the `name` of the
  `SpectraData` the result refers to, else its file name from `location`).
- mzid: read `SpectraData` (`id`, `name`, `location`), `SpectrumIdentificationList` →
  `SpectrumIdentificationResult` `spectrumID` and `spectraData_ref`. A result with no RT is
  no longer skipped when it has a `spectrumID`: it is returned with `rt = NaN`. mz missing
  as well → NaN (filled in later). The rest (rank 1, decoys, threshold) is unchanged.
- mzTab PSM: `spectra_ref` (`ms_run[1]:controllerType=0 controllerNumber=1 scan=5782`) →
  `spectrumId` (after the colon) when `retention_time` is missing.
- CSV/TSV: optional columns `spectrum id` / `spectrumid` / `scan` / `scan number` (a bare
  number N becomes `scan=N` and is matched by scan number, below).

`viewer/src/annotations/place.ts` (new, pure, unit-tested):

```ts
export function placeBySpectrum(list: Annotation[], ctx: {
  sourceName: string;                       // META.source.name
  ids: Map<string, number> | null;          // SIDS
  ms2: Ms2Index | null; scans: ScanTable;   // to find rt / precursor m/z by spectrum_index
}): { placed: Annotation[]; otherRuns: number; unmatched: number; warnings: string[] };
```

1. **This run only.** Group by `spectraData`. If there is one group (or none), keep it. If
   there are several, keep the group whose name stem (file name without folders, without
   `.gz`, `.mzML`, `.mzXML`, `.raw`, `.mgf`, `.d` and a trailing `-YYYYMMDD`) equals the
   stem of `sourceName`; else the group with the longest common prefix with it, if that
   prefix is at least 80 % of the shorter stem; else keep all and warn
   `could not tell which results belong to this run; showing all N runs`. Dropped rows are
   counted in `otherRuns`.
2. **Place.** For an annotation with `rt` NaN and a `spectrumId`: look the ID up in `ids`
   (exact string); if not found and the ID contains `scan=N`, match the stored ID that ends
   in `scan=N`. Found spectrum_index → its MS2 record (map spectrum_index → M2IX row) gives
   `rt` and, when `mz` is NaN, `precursorMz`; an MS1 spectrum gives `rt` only. Not found →
   `unmatched`.
3. The result feeds `makeAnnotationSet` as now. The banner adds `; N from other runs
   skipped; M without a matching spectrum`.

`main.ts` `loadAnnotations`: parse (as now), then if any annotation has a `spectrumId`,
await `file.ids()` and `file.ms2()` and call `placeBySpectrum` before the range filter. Keep
the spectrum index of each placed annotation (`Annotation.spectrumIndex?: number`) so a
click on its label selects that spectrum (1.1 item 6).

The PXD000001 mzid (no RT, Thermo IDs, `SpectraData` name `…_01-20141210.mzML` vs source
`…_01.raw`) must place ≥ 99 % of its passing rank-1 results (V8 check).

### 1.6 Averaging (pure, unit-tested)

`viewer/src/ms2/average.ts`: `averageSpectra(spectra, binMz = 0.01)`: each spectrum is first
scaled so its highest peak is 1; peaks are summed into `round(mz / binMz)` bins; each bin's
m/z is the intensity-weighted mean of its peaks; intensity = sum / number of spectra;
result normalised to a highest peak of 1 and sorted by m/z. Profile spectra are averaged the
same way (bins of 0.01 m/z) and drawn as a polyline.

### 1.7 Drawing the spectrum (Canvas 2D)

`viewer/src/ui/spectrumPane.ts`: `attachSpectrumPane(root, ctx)` returns `{ show(spectra,
mode), clear(), resize() }`. Canvas 2D at device-pixel resolution; colours from the theme;
m/z axis with 1/2/5 steps (reuse `stepCandidates`-style logic), at least 5 labels; intensity
axis 0–100 %. Interaction: drag horizontally to zoom into an m/z range, double-click to reset,
hover shows the nearest peak's m/z (4 decimals) and relative intensity in a small tooltip.
Labels for the 10 most intense peaks (m/z, 2 decimals) when they do not overlap. Must work
with touch (one-finger drag = zoom range; double-tap = reset).

### 1.8 Mouse and touch rules (3D view)

`camera/input.ts` gains `onClick?(px, py, shift: boolean)` and `onBoxSelect?(x0, y0, x1, y1)`:
a click is pointerdown+pointerup with < 4 px movement and < 400 ms, delivered after the
double-click window has passed (250 ms) so a double-click (retarget) does not also pick a
spectrum. Shift+left-drag draws a screen rectangle (a DOM overlay) instead of rotating and
calls `onBoxSelect`; main maps the four corners to the ground (existing ground-ray code) and
uses the bounding m/z × RT box. Touch: a tap = click; no box select on touch in this plan.

## Part 2 — Stages

### V0 — Read the convert plan's summary

Read "MS2 convert plan — summary" in `PROGRESS.md`. If C9 is not committed, stop: BLOCKED.
No commit for this stage.

### V1 — Decoders and lazy loading

`format/ms2.ts`, `LcmsFile.ms2()` / `ids()`, worker message `"ms2block"`, LRU. Unit tests
with `tiny_ms2` built in memory or a small committed fixture (`viewer/tests/fixtures/
tiny_ms2.lcms` + base64, under 100 KB): every decoder, a record_size larger than known, a
spectrum read back equal to the builder's stored peaks (compare with values printed by a Rust
test or `lcms` subcommand into a JSON fixture), unknown encoding handled.

### V2 — Selection logic

`ms2/select.ts`, `ms2/average.ts` with unit tests: DDA nearest (inside / outside reach, tie),
DIA window choice, box select cap, stepping order for DDA and DIA, averaging of two known
spectra (exact expected output).

### V3 — Spectrum pane

`ui/spectrumPane.ts`, layout in `index.html` (`#ms2pane` inside `#stage`'s column; divider;
portrait rule), settings `ms2Pane`, `ms2PaneFrac`, `ms2Overlay`. e2e (`v3.spec.ts`) with
`small_ms2.lcms`: a test hook `window.lcmsSelectSpectrum(i)` shows a spectrum; the pane's
canvas has non-background pixels; the title text contains the native ID; drag-zoom changes
the axis labels; double-click restores them; hiding the pane via the View menu gives the 3D
canvas the full stage height (compare `canvas.clientHeight`).

### V4 — Click / box selection and the 3D box

`input.ts` hooks (1.8), selection state in `main.ts` (`state.ms2Sel: number[]`), the ground
box and marker (1.4), info panel block (1.1 item 7), `[` / `]`. e2e (`v4.spec.ts`): click at
the projected position of a known precursor (use `window.lcmsProject`) selects that spectrum
(`window.lcmsState.ms2Sel`), the pane title matches; a double-click does not change the
selection; Shift+drag over a region selects the expected count; `]` steps to the expected
next index; clicking empty ground clears.

### V5 — Precursor dots and DIA window lines

As 1.1 item 5. e2e: zoomed in on `small_ms2.lcms` the dot count (a test hook returning how
many were drawn) equals the index count inside `visibleRegion`; zoomed out past 3000 it is 0.
Timing: with the datasetB centroid file (78k MS2) the per-frame cost of the count is < 2 ms
(measure with `performance.now()` around it in a probe; record the number).

### V6 — Identifications by spectrum ID

`parse.ts` changes, `annotations/place.ts`, `loadAnnotations` wiring, label/panel click
selects the spectrum. Unit tests: the mzid parser keeps RT-less results with IDs; `place`
with exact ID, `scan=N` fallback, other-run filtering (one group; two groups with one
matching stem; the `-YYYYMMDD` case; no match → keep all + warning), MS1 vs MS2 IDs,
unmatched count. e2e: load a small mzid (write one in the test with three results whose IDs
exist in `small_ms2.lcms` and no RT) → three labels appear at the right positions; clicking
one selects its spectrum.

### V7 — Companion and server paths

The automatic companion loading (N6) works unchanged for mzid with IDs (it goes through
`loadAnnotations`). Check it with the k6/n6 e2e patterns: `small_ms2.lcms` + `small_ms2.mzid`
served next to it → labels appear. No new menu items.

### V8 — Real data checks (record numbers; no commit of data)

Convert (if not already in `testdata/out/` from the convert plan) and open in the viewer
through the dev server (`?url=` with the files symlinked or copied under
`viewer/public/local/`, which must be added to `.gitignore` first):

1. PXD000001 `.lcms` + its mzid: report placed / total, other runs, unmatched (expect ≥ 99 %
   placed), time to load the mzid with ID placement.
2. datasetB centroid `.lcms`: MS2 index load time, a click selects a spectrum, block fetch time
   for one spectrum over HTTP from the dev server, dots count/frame time (V5).
3. DIA `.lcms` (if converted): window table size, click inside a window selects the right
   window, stepping `]` stays in the window; average of 5 adjacent cycles.

Write a "What to look at" list for the user in `PROGRESS.md` (for each: the file, the URL,
what to click, what should appear).

### V9 — Full check and summary

Full Rust + viewer checks (as C9), `npm run e2e:fast`, then "MS2 view plan — summary" in
`PROGRESS.md`. Commit. Stop: do not start anything else.

## Part 3 — Not in this plan

Fragment annotation (b/y ions) in the pane; mirror plots against a library; XIC/chromatogram
views; MS3; ion mobility; editing identifications; live acquisition.
