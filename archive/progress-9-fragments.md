## PLAN_FRAGMENTS - fragment labels in the spectrum pane (2026-12-01)

Stages R0-R7 in order, plus two user amendments on top of R5. Plan:
`plans/PLAN_FRAGMENTS.md`. Per-stage gates and measured numbers in each section.

## 2026-12-01 — PLAN_FRAGMENTS R0 — parse annotations in a worker

Done-when items and results:
- "the existing parse tests pass unchanged" — pass. vitest 406 tests. Note: the inline
  fixture strings of `tests/annotations.test.ts` moved to the shared
  `tests/fixtures/annotationParseFixtures.ts`; the tests' inputs and assertions are
  unchanged (DECISIONS.md 2026-12-01).
- "a test compares worker and direct results for every fixture" — pass.
  `tests/parseWorker.test.ts`: all 12 fixtures compared for equality between
  `parseAnnotations` and the worker handler, plus File/URL inputs, progress reports,
  error replies and cancellation (stub `Worker` on `globalThis`).
- "the longest main-thread task while loading the 9.8 MB file is under 100 ms
  (recorded)" — pass, **33.9 ms** measured. New e2e `annotations.spec.ts` "parsing a
  9.8 MB mzid leaves the main thread free (R0)" @slow. The plan's
  `PerformanceObserver("longtask")` produces no entries in this headless Chromium
  (a known 150 ms task yields nothing), so the test times a 4 ms timer chain and first
  proves the measurement against that known task. A parse on the main thread (~212 ms)
  would fail the gate.
- "the SILAC file's parse time is recorded" — **3,673 ms** direct (Node 24,
  174.8 MiB `datasetD.mzid`, 14,491 kept / 39,552 skipped). For reference
  the 9.4 MiB TMT mzid parses directly in 212 ms.

Commands run: `npm run typecheck`, `npm run lint`, `npm test` (33 files / 406),
`npm run build`, `npx playwright test e2e/annotations.spec.ts e2e/ms2-id-placement.spec.ts
e2e/companion-files.spec.ts` (11 passed incl. the new @slow test). Not run: the rest of
the e2e suite (no code path outside annotation loading changed); cargo (no Rust change).

For the next stage (R1): run TypeScript scripts with `/usr/bin/node` (NodeSource 24;
this shell's PATH holds `~/.local/node/bin/node` v20 first, which cannot execute `.ts`).

## 2026-12-01 — PLAN_FRAGMENTS R1 — keep what is needed (done; 3.5 tolerance widened 0.02 -> 0.03 by the user)

Implemented (3.1, 3.2): `annotations/masses.ts` (residue/UNIMOD tables, `precursorMz`,
`massExplainsPrecursor`), `Annotation` gains `charge`/`seq`/`modDeltas` (all-or-nothing,
DECISIONS.md 2026-12-01) plus the R2 fields `rtStart`/`rtStop`/`mzCalculated`; `parseSeqField`
handles PEAKS `(±d)`/context-dot and mzTab `[UNIMOD:n]` styles; `ParseResult.noIon` counts
the 3.1 reasons and the banner reports them; `viewer/scripts/check-masses.ts` added.

Done-when results (check-masses.ts, `/usr/bin/node` = Node 24):
- mass check >= 99.9 % of rows with complete data, per file:
  - `datasetD.mzid`: complete 14,491; passed 14,491 -> **100.000 %**
  - `TMT_Erwinia...mzid`: complete 2,685; passed 2,685 -> **100.000 %**. First measured
    under the plan's original 0.02 tolerance: 99.479 % (14 measured-m/z tails,
    0.020..0.028 past it, sequence+mods exact); the user chose to widen the 3.5 tolerance
    0.02 -> 0.03 (dated note in PLAN_FRAGMENTS.md 3.5, DECISIONS.md 2026-12-01), all
    files then 100.000 %.
  - `DB search psm.csv`: 53,506 / 53,506 -> **100.000 %**
  - `de novo only peptides.csv`: 45,673 / 45,673 -> **100.000 %**
  - `protein-peptides.csv`: 20,203 / 20,203 -> **100.000 %**
  - `peptide.csv`: 0 complete rows (the file has no charge column, as Part 2 says) ->
    gate vacuous; all 18,577 rows counted as unknown-charge.
- "label output is byte-identical to before (a test compares labels for every fixture
  with a copy saved before the change)" - pass: `tests/fixtures/label-golden.ts` (copied
  from the parser before this stage's edits) + the byte-comparison test; all corpus
  labels identical.

Commands run: `npm run typecheck`, `npm run lint`, `npm test` (34 files / 422),
`npm run build`, `npx playwright test e2e/annotations.spec.ts e2e/ms2-id-placement.spec.ts`
(5 passed). Not run: the rest of the e2e suite; cargo (no Rust change).

One Done-when was not reachable as written (TMT 99.479 % < 99.9 % under the 0.02
tolerance); per the plan it was reported, not worked around. The user then decided to
widen the 3.5 tolerance to 0.03 m/z (plan updated with a dated note), after which every
file with complete rows measures 100.000 %. R1 committed on that basis; R2 is next.

## 2026-12-01 — PLAN_FRAGMENTS R2 — DIA-NN reports (done)

3.10: `annotations/diann.ts` (header recognition, `LineSplitter`, `DiannCollector`,
`parseDiannText`, the streaming `readAnnotationByteStream`); parse worker kinds
`file` / `url` / `stream` now feed it, `bytes` reaches it through `detectFormat`;
`.parquet` refused; progress banner every 100 MB; 512 MB companion cap kept,
manual loads uncapped; N6 stores header + kept lines via `ParseResult.companionText`.
`AnnotationError` moved to its own module (DECISIONS.md 2026-12-01 for all choices).

Done when:

| Item | Result |
|---|---|
| unit tests named by the stage | pass — `tests/diann.test.ts` (33 tests): header detection; modification positions (residue, two on one peptide, position 0); SILAC names; unknown name; run selection (match, single non-matching, several non-matching incl. the 5-name list, provisional-run discard); a line split across two stream chunks (and 1-byte chunks); `.parquet` error; plus q/channel-q/decoy filters, field mapping, Precursor.Mz + `noIon`, companion copy, progress wording, BOM/CRLF |
| full gates | `npm test` 455 pass (35 files); `tsc --noEmit`, `eslint .`, `npm run build` clean |
| companion link | `viewer/public/local/20220603_QE1_TB_A3R1_DIA1.tsv` -> `DIA1_report.tsv` (227,846,567 B, under the cap) |
| full report | `testdata/ms2/dia_PXD039578/report.tsv` extracted (2,792,046,564 B; gitignored) |
| `DIA1_report.tsv` == reference | **pass** — exactly **136,395** annotations; largest m/z difference **5.00e-6** (reference written to 5 decimals) <= 0.0001; row count, labels, charges, RT and scores match every row; skipped 135,383; script `viewer/scripts/check-diann.ts` (228 MB parsed in 3.4 s) |
| e2e companion (`@slow`) | pass — `/?url=/local/20220603_QE1_TB_A3R1_DIA1.lcms` auto-loads the report: `annotations.set.list.length` 136,395, format `diann` (~4.6 s) |
| e2e full report (`@slow`) | pass — `report.tsv` via `#annotation-input`: **136,395** again; banner "…135383 skipped; 0 outside this file's range. 3030896 from other runs skipped. SILAC channel masses assumed…" (the 3,030,896 rows of the 11 other runs, count verified with awk); load time **16.4 s**; page `usedJSHeapSize` peak **26 MB** over 63 samples < 1.5 GB (the parse runs in the worker; the page heap is what the plan measures) |
| `docs/user/annotations.md` | DIA-NN bullet added: q-value filters, run matching, computed m/z, SILAC assumption, streaming + size limits, `.parquet` |

Regression: e2e `companion-files`, `annotations` (incl. the R0 @slow main-thread test),
`ms2-id-placement`, `server-open` — 15 pass with the companion flow moved to streams.

For the next stage (R3): `fragmentIons`/`matchIons` go in `annotations/fragments.ts`;
the 3.5 check hooks `massExplainsPrecursor` to `mzCalculated`-less rows (DIA rows
currently all carry `mzCalculated`).

## 2026-12-01 — PLAN_FRAGMENTS R3 — ions and matching (done)

3.3/3.4/3.5: `annotations/fragments.ts` (fragmentIons, matchIons,
matchedIntensityShare, FragTolerance + resolveTolerance, ionsForAnnotation); mzid
`<FragmentTolerance>` -> `ParseResult.fragTolerance` (SILAC: 0.02 Da; TMT: none ->
20 ppm default). y-ion numbering follows 3.3 (y_i carries the last i residues). The
MS2-menu tolerance control comes with the pane stage (3.7). DECISIONS.md 2026-12-01.

Done when:

| Item | Result |
|---|---|
| hand-computed ion tests | pass — `tests/fragments.test.ts` (16 tests): modified peptide (b/a/y by hand, delta in b from its residue on, in y from the other side); C-terminal delta (in every y, no b) and N-terminal (reverse); charge 3 (charges 1..2, b2 2+ by hand), charge 4 capped at 3, charge 1 stays 1; a_i = b_i - CO/z exact at charges 1, 2, 4; match rules (most-intense-in-window, nearest-claim, y-b-a ties, unsorted merge); ppm vs Da windows incl. the inclusive Da edge; 3.5 reasons; FragmentTolerance parse (Da read, ParentTolerance ignored) |
| gates | `npm test` 471 pass (36 files); tsc, eslint, build clean; e2e annotations + ms2-id-placement (fast) 4 pass |
| matched share vs shuffled, PXD000001 | **pass** — `node scripts/check-ions.ts` on `public/local/PXD000001.lcms` + its mzid, 2,685 spectra with a native-ID identification (all placed rows measurable: 0 without ion data, 0 failing 3.5, 0 without stored peaks), tolerance 20 ppm (file has none): a ions **on** real 0.0134 vs shuffled 0.0062 = **2.14x**; a ions **off** 0.0116 vs 0.0047 = **2.49x** (gate >= 2x). Absolute shares are low because the file stores top-50 peaks per 100 m/z; the ratio is what the stage measures |

For the next stage (R4): 3.6 rules b/c against these same annotations;
`ionsForAnnotation`/`fragmentIons` are what the pane will call (R5).

## 2026-12-01 — PLAN_FRAGMENTS R4 — DDA spectrum matching (done)

3.6: `place.ts` rule a links rows by native ID even when they carry an RT, rule b
(`scan=` suffix) only when the run is this one's (own stem or the chosen group; no
guessing when the run is unknown); `annotations/matchSpectra.ts` rule c (10 ppm,
5 s, charge-when-both-known, one-peptide-or-nothing). `Annotation.placedBy`
records the link kind. DECISIONS.md 2026-12-01 for the choices, incl. the run gate
changing the "no match at all" behaviour on purpose.

Done when:

| Item | Result |
|---|---|
| unit tests named by the stage | pass — `tests/matchSpectra.test.ts` (9 tests): 10 ppm window inside/outside, RT 5 s edge, charge agree-only-when-both-known, two peptides ambiguous / same peptide two charges one candidate, best score answers, mod makes a different peptide, unusable m/z+RT, peptideKey; `tests/place.test.ts` (13 tests) now covers rule a on RT-bearing rows (`placedBy`), rule b run gate incl. the chosen group and the unknown-run case, `index=N`/`F1:5` never suffix-match |
| gates | `npm test` 483 pass (37 files); `tsc --noEmit`, `eslint .`, `npm run build` clean; e2e `annotations`, `ms2-id-placement`, `companion-files` (placement behaviour changed) — **11 pass** (7.2 m) |
| PXD000001 rule c gate | **pass** — `node scripts/check-dda.ts` on `public/local/PXD000001.lcms` + its mzid, native IDs hidden from the matcher: 6,103 MS2 spectra, 2,685 claimed by a native ID; rule c answered **2,671 of 2,685 (99.48 %)** and **agreed on 2,671/2,671 = 100 %** (gate 95 %); 14 ambiguous on known spectra; 11 answers on spectra no native ID claims — counting those as non-agreement still gives 99.59 % |

For the next stage (R5): the pane finds a spectrum's identification via
`spectrumIndex` when set, else via `MassMatcher` (its `ambiguous` result is the
"several identifications fit" wording); `ionsForAnnotation` + `matchIons` +
`resolveTolerance` are the drawing inputs; the MS2 menu gains the user side of
`resolveTolerance` (3.7).

## 2026-12-01 — PLAN_FRAGMENTS R5 — fragment labels in the pane (done)

3.7/3.8/3.9: `ms2/fragLabels.ts` (identification by rule a/b/c, `PEPTM[+15.995]K[+8.014]`
line, ion labels + plan wordings for 3.5/3.6c/3.8); `ui/spectrumPane.ts` draws ion
colours (b/y/a), unmatched peaks at 40 %, <=30 labels via chooseLabels, matched peaks
lose the m/z label, hover shows ion + calculated m/z + ppm; View menu gains Fragment
labels / a ions / Fragment tolerance (user > file > 20 ppm, `state.annotations.fragTolerance`).
DIA spectra stay unlabelled until R6. DECISIONS.md 2026-12-01 (incl. merged-plain view
and fixture choices). User changes queued on top of R5 (not in this stage): borrowed IDs
on merged/overlay with a warning icon (amends 3.9), DIA window-wise box select, 500 caps.

Done when:

| Item | Result |
|---|---|
| `viewer/e2e/fragment-labels.spec.ts` | **pass** (3 tests, 6.2 s) — fixture `public/fixtures/frag_demo.*` (`scripts/make-frag-fixture.ts`: two DDA cycles whose MS2 peaks sit exactly on the ions of PEPTIDEK/2 and PEPTIDELK/3 + 3 unexplained peaks each): "21 of 21 ions", "ions calculated", "by spectrum ID" on the line; every drawn label is a real ion, in its type's colour, within 2 px of its computed x, one per peak; <=30 cap on the 47-of-48 spectrum; overlay draws none |
| a ions off removes every a label | **pass** — menu View > a ions: no label starts with "a" after, line re-counts to "14 of 14 ions" (a ions not calculated at all), labels remain |
| gates | `npm test` 497 pass (38 files, +14 in `tests/fragLabels.test.ts`); `tsc --noEmit`, `eslint .`, `npm run build` clean; `npm run e2e:fast` 79 pass / 1 fail in 1.0 h |
| the one e2e:fast failure | pre-existing flake, not R5 — `annotations` panel "fly to" waits `camera.distance <= 0.15` with an 800 s timeout under swiftshader; timed out under the full suite's load (the same run's `flight.spec` alone took 34 min); re-ran alone: **pass 6.5 m** |
| `docs/user/ms2-pane.md` | "Fragment ion labels" section added |
| user looks at | **not run** — PXD000001 + mzid: labelled spectrum, a/b/y, tolerance menu, zoomed, dark, portrait is a manual look (user) |

## 2026-12-01 — PLAN_FRAGMENTS amendments on top of R5 (done, commits 7ee8dad, a40ad41)

User-requested changes, recorded in DECISIONS.md and (3.9 only) in PLAN_FRAGMENTS;
the completed PLAN_MS2_VIEW.md was left as written:

- Borrowed IDs on merged selections and overlays (`ms2FragBorrowed`, off by default):
  `selectionIdentification` + `borrowedFragments` (top ion strip at calculated m/z,
  ⚠ tooltip when the answer was synthesized from the merged precursor). e2e: the 4th
  fragment-labels test (fixture grew scan=7 identified / scan=9 unidentified cycles);
  508 unit tests pass.
- DIA box select is window-wise (touching a window in m/z selects it whole; RT bounds
  the cycles), and box/merge caps raised 50 -> 500 (`MERGE_MAX`, `BOX_SELECT_MAX`).
  New boxSelect unit tests; merge DIA cap test resized; ms2-selection e2e cap 500.
  Gates: tsc, lint, 508 unit, build, e2e ms2-selection/merge/ms2-pane/fragment-labels
  9 pass (57 s).

For the next stage (R6): the DIA peptide list (`ms2/fragList.ts`, `fragActive` in
app/state); the pane currently returns no fragments for `acquisition === "dia"` -
that guard is where R6 hooks in.

## 2026-12-01 — PLAN_FRAGMENTS R6 — DIA spectra (done)

3.11: `ms2/fragList.ts` (window+elution candidates, matched-share sort, 10 + "and N
more"); `state.fragActive` (label/list pick; cleared on 3D click, box, new file,
annotation load/clear, window no longer carrying the m/z; kept across step and merge);
pane `div.frag-list` under the title (scrolls past 30 %, click picks, active
highlighted); `flyTo` DIA path selects via `nearestSpectrum` (10 s, mzReach 0) and
banners "No MS2 window contains m/z X near RT Y" when none; line wordings "peptide from
the list" / "from a clicked label" and "+x.x s from apex". List and labels show for a
single spectrum and a widget merge only; Fragment labels off hides the list too.
DECISIONS.md 2026-12-01 (R6).

Done when:

| Item | Result |
|---|---|
| unit tests (`tests/fragList.test.ts`) | **pass** - candidates (window bounds, DIA-NN elution, 30 s rule), share sort incl. tie-break, 0-ion rows kept last, 10 + "N more"; whole suite 515 pass (39 files) |
| 500 seeded identifications find a spectrum | **pass** - `scripts/check-dia.ts` (seed 20261201, DIA1 file + `DIA1_report.tsv`): 500/500 = 100 % (gate >= 99 %) |
| intensity share vs shuffled (same spectra) | **pass** - a ions on 0.0160 vs 0.0055 = 2.90x; a ions off 0.0132 vs 0.0040 = 3.31x (gate >= 1.5x, both ways) |
| peptide list median length | **recorded** - median 22, p90 39, max 73 over the 500 spectra (Part 2 predicted about 16; it counted unfiltered precursors) |
| `viewer/e2e/fragment-labels-dia.spec.ts` | **pass** (1.5 m, @slow, skips without the local data) - label click selects + labels + list highlights (subtitle "peptide from a clicked label" + "s from apex"); list-entry click replaces the labels ("peptide from the list", active row moves); a 3D click clear of the labels (via `zoomToSpectrum`) drops labels and keeps the list |
| gates | `tsc --noEmit`, `eslint .`, `npm run build` clean; `vitest` 515 pass; e2e fragment-labels + fragment-labels-dia + ms2-selection + merge + ms2-pane + ms2-precursor-dots all pass (12 + 1 tests) |
| `docs/user/ms2-pane.md` | "The DIA peptide list" section added |
| user looks at | **not run** - manual: DIA1 file, click a label, step cycles, merge, pick another peptide from the list |

For the next stage (R7): stored ions from mzid Fragmentation/IonType (MS:1001229 a,
MS:1001224 b, MS:1001220 y), packed Float32Array + Uint8Array per file, counts 300,649
all / 193,985 passing in the SILAC file, < 5 MB; "showing them" stays "not run" unless
the user supplies the SILAC run's spectra. 3.8's "ions from the file" text replaces
"ions calculated" where stored ions exist; `ms2/fragList.ts` and `fragLabels.ts` should
take ions from one source (3.8: stored first, never a mix).

## 2026-12-01 — PLAN_FRAGMENTS R7 — stored ions (done)

3.8: mzid `Fragmentation/IonType` ions are stored and used. One `Float32Array` of m/z
plus one `Uint8Array` (type, charge, position, name index) per file
(`ParseResult.fragIons` -> `state.annotations.fragIons`); rows carry
`ionStart`/`ionCount`. a/b/y by accession, anything else is grey "other" labelled with
its cvParam name minus "frag: ". `ionsForAnnotation` picks the source (stored first,
never mixed); 3.5 decides for stored rows that have a sequence; a-off filters stored a
ions; the pane line says "ions from the file" vs "ions calculated" (also for borrowed
3.9 views and DIA list scoring). An m/z encoding the scanner cannot read is reported
once as a parse warning - never silently calculated over. DECISIONS.md 2026-12-01 (R7).

Done when:

| Item | Result |
|---|---|
| parser's ion count = independent count | **pass with reconciliation** - `scripts/check-stored-ions.ts` over `datasetD.mzid` (175 MB, read-only): independent raw-XML count reproduces both plan numbers exactly (300,649 in all; 193,985 in passing rank-1 items - an ion is a FragmentArray m/z value token; the index attributes carry 5,856 extra positions with no m/z). The store holds 193,427: the difference is 558 ions on passing rank-1 items whose evidence is all decoy - rows the viewer never lists (PLAN_ANNOTATIONS decoy rule), so their ions have no annotation to point at. 193,985 = 193,427 + 558, nothing unexplained |
| memory < 5 MB | **pass** - 1.48 MB (mz 0.74 + info 0.74) |
| accession/name agreement recorded | **recorded** - MS:1001220 "frag: y ion" ok, MS:1001224 "frag: b ion" ok, MS:1001239 "frag: immonium ion" -> other (the only name in the table). No mismatch |
| unit tests | **pass** - `MZID_IONS` fixture (both m/z forms; rank-2 and failed items' Fragmentations ignored; offsets and packed bytes asserted), `ionsFromStore`/`ionsForAnnotation` stored-first + 3.5 + a-off + no-sequence rows, "ions from the file" line, `ionLabelText` for "other"; whole suite see gates |
| showing them | **not run** - the SILAC run's spectra (.mzML/.lcms) are not on disk; the user's manual check stays open |
| gates | see commit checks below |
| `viewer/e2e/fragment-labels-dia.spec.ts` | **pass** (1.4 m) after a test fix: the final 3D click's candidate points are now screen offsets beside the zoomed marker's projection; spread across the whole isolation window they fell outside the view (zoom centres on the precursor; the window here is 23 Da wide) and the click hit nothing - the R6 run had passed on luck. Assertions unchanged |
| gates | `tsc --noEmit`, `eslint .`, `npm run build` clean; `vitest` 525 pass; e2e annotations + fragment-labels (8 tests) + fragment-labels-dia pass; `scripts/check-stored-ions.ts` all PASS (output in the first row) |
| `docs/user/ms2-pane.md` | "ions from the file" paragraph added |

Plan complete: PLAN_FRAGMENTS R0-R7 done; the plan file moved to `plans/`, its
PROGRESS sections to `archive/progress-9-fragments.md`, table row added.
