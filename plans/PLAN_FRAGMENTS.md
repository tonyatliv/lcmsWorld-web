# PLAN_FRAGMENTS — fragment labels in the spectrum pane (stages R0–R7)

Status: **agreed 2026-11-25, not started. Updated 2026-12-01: a ions, DIA-NN reports (R2),
DIA spectra (R6); stages renumbered.** Viewer only: no format, builder or Rust change;
`PLAN.md` Part B is untouched. No new dependencies. Read `AGENTS.md` first. Do not run it at
the same time as a `PLAN_ORGANIZE.md` stage (its rule 0.2).

Documentation impact: `docs/user/annotations.md` (DIA-NN reports, R2), `docs/user/ms2-pane.md`
(fragment labels R5, DIA peptide list R6), `DECISIONS.md` (one entry per stage where a choice
was made that this plan does not fix).

How to use this plan: do the stages in order, one at a time. Each stage lists the design items
(Part 3) it implements; read those items in full before starting. Every number in a "Done
when" is a pass/fail line: record the measured value in `PROGRESS.md` next to it. If a "Done
when" cannot be reached, stop and report; do not loosen the threshold, the tolerance or the
rule.

## Part 1 — What the user gets

When one MS2 spectrum is shown and the loaded identification file has an identification for
it, the peaks that match its a, b and y ions are coloured and labelled (`a2`, `b5`, `y7`,
`y7²⁺`), and the pane shows the peptide with its modifications. Sources of the ions, in this
order of work:

1. **Calculated** from the peptide, its modifications and charge. Covers every file we have.
2. **Stored** in the file (mzIdentML `Fragmentation`), used instead where present.

Identification files: everything loaded today (mzid, mzTab, CSV/TSV), plus **DIA-NN reports**
(`report.tsv`, one run or many), loaded directly with no conversion.

DDA: the identification of the shown spectrum is found automatically (3.6).
DIA: a DIA spectrum holds many peptides at once, so nothing is labelled until a peptide is
chosen: clicking an annotation label (or a panel row) chooses it and opens the DIA spectrum
nearest its apex; the pane also lists the other identified peptides in that spectrum's window
at that time, and clicking one of them labels that peptide instead (3.11).

Not included: overlay (several spectra at once), c/x/z ions, neutral losses, isotopes,
scoring or re-searching, editing identifications, DIA-NN `.parquet` reports (they need a
Parquet reader, which is a new dependency; the loader says so, 3.10).

## Part 2 — Facts this rests on

Measured 2026-11-25:

| File | Identifications | Stored ions | Charge | Modification masses |
|---|---|---|---|---|
| `datasetD.mzid` (PeptideShaker, 183 MB) | 54,043 (14,491 kept) | 300,649, in 46,446 of them | yes | yes, by residue |
| `TMT_Erwinia…mzid` (MS-GF+, 9.8 MB) | 5,656 items (2,685 kept) | none | yes | yes, by residue |
| PEAKS `DB search psm.csv` | 53,506 | none | `Z` | in the sequence, `K(+6.02)` |
| PEAKS `de novo only peptides.csv` | 45,673 | none | `z` | in the sequence |
| PEAKS `protein-peptides.csv` | 20,203 | none | `z` | in the sequence (`K.PEPTIDE.R`) |
| PEAKS `peptide.csv` | not checked | none | **none** | in the sequence |

- Masses are complete: sequence + listed modifications equals the stated mass for every row
  checked (to 0.01 in mzid; PEAKS gives 2 decimals per modification, so to 0.1).
- Cost (PC, busy): calculating and matching 5.6 µs per identification (54 ions, spectrum of
  214 peaks). Parsing the SILAC file 5.3 s now, 5.7 s with its stored ions (inside the
  noise); the 9.8 MB file 0.3 s. All of it is on the main thread today.
- Memory: packed stored ions, 8 bytes each: 2.3 MB (all), 1.5 MB (passing). Plain objects
  would take 128 bytes each. Calculated ions are not stored.
- What the parser drops today: charge, modification masses and positions, the full sequence
  (`label` is cut at 60 characters), `Fragmentation`.
- **Finding the identification of a spectrum is the uncertain part.** `placeBySpectrum` sets
  `spectrumIndex` only from a native spectrum ID, and only for rows that have **no** RT
  (`annotations/place.ts`, the `if (Number.isFinite(a.rt) || !a.spectrumId)` test). MS-GF+ has
  native IDs. PeptideShaker has `index=46251` (a position in an `.mgf`) and PEAKS `F1:31522`
  (fraction : scan).

Measured 2026-12-01 (DIA, PRIDE PXD039578):

| Item | Value |
|---|---|
| Raw file | `testdata/ms2/dia_PXD039578/20220603_QE1_TB_A3R1_DIA1.raw` (4.5 GB, Q Exactive HF, datasetB, SILAC L/M/H) |
| Built file | `viewer/public/local/dia_c5_top.lcms` (also linked as `viewer/public/local/20220603_QE1_TB_A3R1_DIA1.lcms`); `lcms info`: source `20220603_QE1_TB_A3R1_DIA1.raw`, 2,920 MS1 scans, 75,896 MS2 spectra (`dia`), 26 windows [402 .. 982.8] m/z about 22.3 wide, cycle about 2.16 s, RT 0–6302 s; peaks stored top 50 per 100 m/z (38.1M of 626.0M) |
| DIA-NN output | `testdata/ms2/dia_PXD039578/DIA-NN_output_Hela_SILAC_benchmark_DIA_strictpg.zip` (2.1 GB, DIA-NN 1.8.1, 12 runs). Inside: `report.tsv` 2.79 GB (all 12 runs), `report.log.txt` (the command line), `lib.tsv` (has `PrecursorMz`, light channel only) |
| One-run extract | `testdata/ms2/dia_PXD039578/DIA1_report.tsv` (228 MB): header + the 271,778 rows whose `Run` is `20220603_QE1_TB_A3R1_DIA1`. All have `Q.Value` ≤ 0.01; **136,395** also have `Channel.Q.Value` ≤ 0.01 |
| Reference conversion | `testdata/ms2/dia_PXD039578/DIA1_annotations.tsv` (136,395 rows: `modified sequence`, `m/z`, `rt (min)`, `charge`, `score`, `protein`), made by `diann_to_tsv.py` in the same folder. Its m/z agrees with `lib.tsv` `PrecursorMz` for all 141,717 light library precursors to within 0.0011 |
| Report columns (1-based) | 2 `Run`, 3 `Protein.Group`, 4 `Protein.Ids`, 14 `Modified.Sequence`, 15 `Stripped.Sequence`, 16 `Precursor.Id`, 17 `Precursor.Charge`, 18 `Q.Value`, 33 `RT` (minutes, apex), 34 `RT.Start`, 35 `RT.Stop`, 48 `CScore`, 54 `MS2.Scan`, 57 `Channel.Q.Value`. **No precursor m/z column** in 1.8 |
| Modifications in DIA1 | `(SILAC-K-L)` 71,664, `(SILAC-K-M)` 54,947, `(SILAC-K-H)` 55,145, `(SILAC-R-L)` 59,758, `(SILAC-R-M)` 47,378, `(SILAC-R-H)` 47,620, `(UniMod:4)` 49,264, `(UniMod:35)` 2,991; no N-terminal modification; every `Stripped.Sequence` uses only the 20 standard letters |
| SILAC masses (from `report.log.txt`, `--channels`) | L: K +0, R +0; M: K +4.025107, R +6.020129; H: K +8.014199, R +10.008269 |
| Peptides per DIA spectrum | identified precursors whose m/z is in a spectrum's window and whose `RT.Start`–`RT.Stop` covers its time: median 16, 90th percentile 30, max 80. Median elution width 0.28 min |

- DIA-NN's `MS2.Scan` is DIA-NN's own index; it has not been shown to equal the file's scan
  number. It is **not** used (3.10).
- No row in a DIA-NN report has a spectrum ID; rows are placed by m/z and RT only.

## Part 3 — Design

3.1 **Annotation fields.** `Annotation` (`annotations/parse.ts`) gains optional fields:
    `charge?: number`; `seq?: string` (full stripped sequence, upper case, never cut);
    `modDeltas?: [number, number][]` (position, mass delta in Da; position 0 = N-terminus,
    1..n = residue, n + 1 = C-terminus, as in mzid; sorted by position; several entries may
    share a position); `rtStart?: number`, `rtStop?: number` (seconds, elution limits, DIA-NN
    only); `mzCalculated?: true` (the m/z was computed from the sequence, not read). `label`
    and `mods` stay exactly as they are. A row whose sequence has a letter outside the 20
    standard residues, or whose charge is unknown, or that has a modification with no known
    mass, keeps its label and gets no ions; the parser counts each reason and the load
    banner reports the counts (never a guess).

3.2 **Masses** (`annotations/masses.ts`, pure, created in R1): monoisotopic residue masses
    (G 57.021464, A 71.037114, S 87.032028, P 97.052764, V 99.068414, T 101.047679,
    C 103.009185, L 113.084064, I 113.084064, N 114.042927, D 115.026943, Q 128.058578,
    K 128.094963, E 129.042593, M 131.040485, H 137.058912, F 147.068414, R 156.101111,
    Y 163.06332, W 186.079313), water 18.010565, proton 1.007276, CO 27.994915.
    `precursorMz(seq, modDeltas, charge)` = (sum of residues + sum of deltas + water +
    charge × proton) / charge. A UNIMOD table for names found in mzTab and DIA-NN:
    1 Acetyl 42.010565, 4 Carbamidomethyl 57.021464, 5 Carbamyl 43.005814, 7 Deamidated
    0.984016, 21 Phospho 79.966331, 27 Glu->pyro-Glu −18.010565, 28 Gln->pyro-Glu
    −17.026549, 34 Methyl 14.01565, 35 Oxidation 15.994915, 36 Dimethyl 28.0313, 121 GG
    114.042927, 188 Label:13C(6) 6.020129, 214 iTRAQ4plex 144.102063, 259 Label:13C(6)15N(2)
    8.014199, 267 Label:13C(6)15N(4) 10.008269, 481 Label:2H(4) 4.025107, 737 TMT6plex
    229.162932, 2016 TMTpro 304.207146. A unit test checks each value against this list.
    Names outside the table give "modification with no known mass" (3.1).

3.3 **Ions** (`annotations/fragments.ts`, pure): `fragmentIons(seq, modDeltas, charge)`
    gives, for i = 1..n−1: b_i = (residues 1..i + deltas at positions 0..i + z × proton) / z;
    a_i = b_i − CO / z; y_i = (residues n−i+1..n + deltas at positions n−i+1..n+1 + water +
    z × proton) / z; each at charges z = 1 to max(1, charge − 1), at most 3. Ion type is
    `"a" | "b" | "y"`. `matchIons(ions, mz, intensity, tol)` gives for each ion the most
    intense peak within the tolerance; a peak matched by several ions keeps only the
    closest ion (ties: y before b before a). Matching works on a `PaneSpectrum` (single or
    merged).

3.4 **Tolerance:** 20 ppm by default; from mzid `FragmentTolerance` (Da or ppm) when given
    (SILAC: 0.02 Da); a setting in the MS2 menu: 10 / 20 / 50 ppm / 0.02 / 0.5 Da. Low-resolution
    data need the last. The setting, when changed by the user, wins over the file's value.

3.5 **Mass check:** if `precursorMz(seq, modDeltas, charge)` differs from the stated
    precursor m/z by more than 0.03 m/z, after allowing isotope offsets of 0 to 3 neutrons
    (1.003355 × k / charge, k = 0..3), no ions are drawn and the pane says "the modifications
    do not explain the precursor mass". Rows with `mzCalculated` skip the check and the pane
    title says "m/z calculated from the sequence". (User decision 2026-12-01: was 0.02; the
    TMT_Erwinia mzid measured 99.479 % under 0.02 — 14 MS-GF+ measured-m/z tails at
    0.020..0.028 past it, data otherwise complete; see DECISIONS.md. 0.03 gives every Part 2
    file 100 %.)

3.6 **DDA: finding the identification of spectrum i** (acquisition `dda` or `unknown`), most
    certain first; the pane says which was used:
    a. native ID (today's `spectrumIndex`; R4 also sets it for rows that have both an RT and
       a spectrum ID, which today are never linked);
    b. `scan=` in a native ID, when the identification's run (its `spectraData`, compared
       with `runStem` from `place.ts`) matches the open file's `meta.source.name`;
    c. precursor m/z within 10 ppm, the same charge where both are known, RT within 5 s, and
       only **one** candidate peptide (different `seq` + `modDeltas`; the same peptide at
       several charges counts as one). Several candidates: none is used, and the pane says
       "several identifications fit this spectrum".
    `index=N` of an mgf is never used as a scan number or position.

3.7 **Drawing** (`ui/spectrumPane.ts`, wired from `app/ms2pane.ts`): b `#1864ab`, y
    `#c92a2a`, a `#2b8a3e`, other stored ion types grey `#868e96`; unmatched peaks drawn at
    40 % opacity while labels are shown; labels on at most 30 matched peaks, most intense
    first, not overlapping (reuse the separation logic of `chooseLabels`); the existing m/z
    labels are not drawn on peaks that carry an ion label. Hover on a matched peak shows the
    ion, its calculated m/z and its error in ppm. Title line: the peptide with modification
    masses in brackets after the residue (`PEPTM[+15.995]K[+8.014]`, N-terminal before the
    first residue, C-terminal after the last), charge, and "18 of 46 ions" (matched of
    calculated, all shown types). MS2 menu: `Fragment labels` (check, on), `a ions` (check,
    on), tolerance (3.4).

3.8 **One source per spectrum, never a mix:** stored ions if the identification has any, else
    calculated. The pane says which ("ions from the file" / "ions calculated").

3.9 **Views:** single spectrum and merged spectrum (its peaks carry m/z the same way) are
    labelled. Overlay of several spectra: no labels by default.
    (User decision 2026-12-01, later stage: an opt-in switch - default off - also gives a
    merged multi-selection or an overlay the identification of the **selection**: native-ID
    agreement of the members, else m/z+time (3.6c) against the merged precursor/charge/RT.
    Those ions are drawn as a top strip at their calculated m/z (not tied to plotted
    peaks), and a warning icon with a tooltip says the labels are not of the plotted
    spectra. Built for expert review; may be removed later.)

3.10 **DIA-NN reports** (`annotations/diann.ts`, pure parsing + a streaming reader).
    - Recognised by header: the tab-separated first line contains `Run`, `Modified.Sequence`,
      `Precursor.Charge` and `RT`. Checked before the generic CSV/TSV parser. A file named
      `*.parquet` gets the error "DIA-NN .parquet reports are not supported; export a .tsv
      report".
    - Rows kept: `Q.Value` ≤ 0.01, and `Channel.Q.Value` ≤ 0.01 when that column exists.
      Rows with `Decoy` = 1 (if the column exists) are dropped.
    - Run: rows whose `Run` equals `runStem(meta.source.name)` (case-insensitive) are kept. If
      none match and the report has exactly one run, it is used with the banner warning
      "report run X does not match this file's name Y". If none match and there are several
      runs, nothing is loaded and the banner lists up to 5 run names. Other runs' row count
      goes into the banner's existing "from other runs skipped" count.
    - Fields: `label` = `Modified.Sequence`; `seq` = `Stripped.Sequence`; `charge` =
      `Precursor.Charge`; `rt` = `RT` × 60; `rtStart`/`rtStop` = `RT.Start`/`RT.Stop` × 60;
      `score` = `CScore` (absent: `1 − Q.Value`); `accession` = `Protein.Ids`; `mods` = the
      bracketed names joined with ", "; `spectraData` = `Run`.
    - Modifications: each `(name)` in `Modified.Sequence` applies to the residue before it
      (position = that residue's 1-based index); one before the first residue is position 0.
      `UniMod:N` uses the table in 3.2. Names `SILAC-K-L|M|H` and `SILAC-R-L|M|H` use the
      DIA-NN standard channel masses in Part 2, and the banner says "SILAC channel masses
      assumed: DIA-NN standard L/M/H". Any other name: no known mass (3.1); that row is
      skipped as an annotation (it has no m/z) and counted in the banner.
    - m/z: `Precursor.Mz` when the column exists (DIA-NN 1.9 and later), and then the mass
      check 3.5 applies; else `precursorMz(...)` and `mzCalculated = true`.
    - `MS2.Scan` is not read.
    - Size: the whole file is never held as one string. The reader takes a `File` (manual load)
      or a `Response` (URL / companion), reads `.body` through `TextDecoderStream`, splits
      lines across chunk boundaries, and keeps only kept rows. It runs in the parse worker
      (R0). It reports progress in the banner every 100 MB read ("Reading DIA-NN report: 1.2 of
      2.8 GB").
    - The 512 MB companion limit (`MAX_COMPANION_BYTES`) stays for automatic companion loads.
      Manual load (Annotations > Load annotations…, drag and drop) of a DIA-NN report has no
      size limit. Other formats keep today's behaviour.
    - When a manually loaded report is stored next to a stored `.lcms` (N6,
      `companionStoreName`), what is stored is a `.tsv` with the header and only the kept
      lines of this run, not the whole report.

3.11 **DIA: choosing the peptide** (acquisition `dia`). The "active identification" is a new
    field in `app/state.ts`: `fragActive: { ann: Annotation; how: "label" | "list" } | null`.
    - Clicking an annotation label or panel row (`flyTo` in `app/annotations.ts`) sets
      `fragActive` and, when the annotation has no `spectrumIndex`, selects the spectrum
      `nearestSpectrum(ix, a.mz, a.rt, { acquisition: "dia", rtReach: 10, mzReach: 0 })`
      (`ms2/select.ts`; window contains the m/z, nearest RT). If that returns −1 the pane
      says "no MS2 window contains m/z X near RT Y" and nothing is selected.
    - The shown spectrum is labelled with the ions of `fragActive.ann` while the spectrum's
      window (`isoLo` ≤ m/z < `isoHi`) contains its m/z. Stepping to neighbouring cycles of
      the same window (`stepMs2Selection`) keeps it; the title adds the time from the apex
      ("+4.3 s from apex"). Merging keeps it.
    - `fragActive` is cleared when the user selects a spectrum by clicking or box-selecting in
      the 3D view, when the shown spectrum's window does not contain its m/z, when annotations
      are cleared, and when another file is opened.
    - Peptide list: whenever one DIA spectrum (or a merge) is shown, the pane lists the
      identifications whose m/z is in its window and whose `rtStart`–`rtStop` covers its time
      (rows without them: |rt − spectrum time| ≤ 30 s). Sorted by matched intensity share
      (sum of matched peak intensity / sum of all intensity, with the current settings),
      highest first; at most 10 shown, then "and N more". Each entry shows label, charge and
      "n ions"; clicking one sets `fragActive = { ann, how: "list" }` and labels it. The
      active one is highlighted. The list is a `<div class="frag-list">` inside the spectrum
      pane, under the title, scrolling if it is taller than 30 % of the pane.
    - With no `fragActive`, a DIA spectrum is shown without fragment labels (the list is
      still there). The DDA rules in 3.6 are never applied to DIA spectra.
    - Rule 3.6a still applies first if a DIA annotation carries a `spectrumIndex`.

3.12 **Test data links** (gitignored, never committed): `viewer/public/local/` holds symlinks
    `20220603_QE1_TB_A3R1_DIA1.lcms` → `dia_c5_top.lcms` and `20220603_QE1_TB_A3R1_DIA1.tsv` →
    `../../../testdata/ms2/dia_PXD039578/DIA1_annotations.tsv`. The dev server
    (`cd viewer && npx vite`) serves them at `/local/…`; the viewer loads the `.tsv`
    automatically as the companion of the `.lcms`.

## Part 4 — Stages

### R0 — Parse in a worker ★★
Move `parseAnnotations` into a module worker (`annotations/parseWorker.ts`), transferring the
bytes; the banner and the menus keep working meanwhile; opening another file cancels it.
Results and error messages unchanged. A worker that cannot start is reported, not worked
around on the main thread. The worker's message protocol must already allow a `File` or a
URL as input (instead of bytes) and progress messages, for R2.
**Done when:** the existing parse tests pass unchanged; a test compares worker and direct
results for every fixture; the longest main-thread task while loading the 9.8 MB file is
under 100 ms (recorded), and the SILAC file's parse time is recorded.

### R1 — Keep what is needed ★
3.1 and 3.2 for mzid, mzTab (`sequence`, `charge`, `modifications`: positions and UNIMOD
names) and delimited files (PEAKS `Z`/`z`, `(+6.02)` in the sequence). Write the check as a
script `viewer/scripts/check-masses.ts` (run from `viewer/` as `node scripts/check-masses.ts
<file>`, like `scripts/cellstats.ts`; it imports from `src/` and adds no dependency) that reads each
file in Part 2's first table and prints, per file: rows, rows with complete data (3.1), and
rows passing the mass check (3.5).
**Done when:** for each file in Part 2's first table the mass check passes for at least
99.9 % of rows with complete data (recorded per file); label output is byte-identical to
before (a test compares labels for every fixture with a copy saved before the change).

### R2 — DIA-NN reports ★★
3.10. Unit tests: header detection; modification positions (a residue modification, two
modifications on one peptide, a position-0 modification); SILAC names; an unknown name;
run selection (match, single non-matching run, several non-matching runs); a line split
across two stream chunks; `.parquet` error. Then point the companion link at the real
report: `ln -sf ../../../testdata/ms2/dia_PXD039578/DIA1_report.tsv
viewer/public/local/20220603_QE1_TB_A3R1_DIA1.tsv` (228 MB, under the companion limit).
For the multi-run check, extract the full report once (2.8 GB, gitignored):
`unzip -p testdata/ms2/dia_PXD039578/DIA-NN_output_Hela_SILAC_benchmark_DIA_strictpg.zip
report.tsv > testdata/ms2/dia_PXD039578/report.tsv`.
**Done when:**
- loading `DIA1_report.tsv` gives exactly 136,395 annotations, and each one's m/z equals the
  `m/z` of the same row in `DIA1_annotations.tsv` within 0.0001 (both files are in the same
  row order after filtering; compare in a script, record the largest difference);
- an e2e spec `viewer/e2e/diann-report.spec.ts` (tagged `@slow`; `test.skip` with a reason
  when the files are missing) opens `/?url=/local/20220603_QE1_TB_A3R1_DIA1.lcms`, waits for
  the companion to load, and checks `window.lcmsState.annotations.set.list.length` is 136,395;
- the same spec loads the full 2.8 GB `report.tsv` through `#annotation-input` and again gets
  136,395 annotations, with the rows of the 11 other runs reported as skipped in the banner; the page's JS heap
  (`performance.memory.usedJSHeapSize`, Chromium) stays under 1.5 GB during the load
  (recorded) and the load time is recorded;
- `docs/user/annotations.md` lists DIA-NN reports, the q-value filters, run matching and the
  SILAC assumption.

### R3 — Ions and matching ★
3.3, 3.4 and 3.5, with unit tests against hand-computed m/z for at least four peptides: one
modified, one with a C-terminal modification, one charge 3, and one checking a ions (a_i =
b_i − 27.994915 at charge 1).
**Done when:** on PXD000001 (`viewer/public/local/PXD000001.lcms` + its `.mzid` in
`testdata/ms2/dda_PXD000001/`), spectra with an identification (via 3.6a) have a mean matched
intensity share at least twice that of the same spectra matched against shuffled sequences
(first and last residue kept, the middle shuffled with a fixed seed, modifications kept on
the same positions); recorded with a ions on and off.

### R4 — Match DDA spectra to identifications ★★
3.6. **Done when:** on PXD000001, rule c applied with the native IDs hidden agrees with the
native IDs for at least 95 % of those it answers, and its answered share is recorded. If it
cannot reach 95 %, stop and report; do not loosen the rule.

### R5 — Drawing ★
3.7, 3.8 (calculated ions only until R7) and 3.9. **Done when:** an e2e spec
`viewer/e2e/fragment-labels.spec.ts` checks label positions and counts on a fixture with a
small committed mzid; turning off `a ions` removes every `a` label; lint, typecheck, unit
tests and `npm run e2e:fast` pass.
**The user looks at:** PXD000001 + its mzid: a labelled spectrum with a, b and y ions, the
tolerance menu, zoomed in, dark background, portrait.

### R6 — DIA spectra ★★
3.11. Unit tests (pure parts, e.g. in `ms2/fragList.ts`): the peptide list for a given
spectrum (window and elution tests, sorting, the 10 + "N more" cut); when `fragActive` is kept
or cleared.
**Done when:**
- with `DIA1_report.tsv` loaded on the DIA1 file: for 500 identifications drawn at random
  (fixed seed) the rule in 3.11 finds a spectrum for at least 99 % (recorded);
- for the same 500, the mean matched intensity share at the chosen spectrum is at least
  1.5 × that of shuffled sequences (as in R3) on the same spectra (recorded, a ions on and
  off). If it is lower, stop and report;
- the peptide list's median length over those 500 spectra is recorded (Part 2 predicts
  about 16);
- e2e `viewer/e2e/fragment-labels-dia.spec.ts` (`@slow`, skips with a reason when the data
  are missing): click a label → a spectrum is selected, fragment labels are drawn, the list
  shows the peptide highlighted; click another list entry → its labels replace the first;
  click in the 3D view → labels gone, list stays;
- `docs/user/ms2-pane.md` describes the DIA peptide list.
**The user looks at:** the DIA1 file with its report: click a label, step a few cycles either
side, merge, pick another peptide from the list.

### R7 — Stored ions ★
3.5 (stored form: one `Float32Array` of m/z and one `Uint8Array` of (type, charge, position,
spare) for the whole file, with an offset per identification; only passing rank-1 items) and
3.8. Ion types are read from the mzid `IonType` cvParam: `MS:1001229` a, `MS:1001224` b,
`MS:1001220` y; any other accession is "other" (grey, labelled with the cvParam `name`
without its `frag: ` prefix). Check the accession and the name agree in the SILAC file before
relying on them; record any that do not.
**Done when:** the parser's ion counts equal those counted independently in the SILAC file
(300,649 in all; 193,985 in items passing threshold), and memory for them is recorded under
5 MB. Showing them needs the SILAC run's spectra, which are not on this disk: that check is
reported as "not run" unless the user supplies the run.

## Part 5 — Decisions (2026-11-25 and 2026-12-01; left to "whatever is reasonable for the viewer")

1. Default tolerance 20 ppm (3.4).
2. Unmatched peaks are drawn fainter (3.7), only while labels are shown.
3. Matching by m/z, time and charge (3.6c) is used, with the 95 % check of R4.
4. a ions are calculated and shown by default, with an MS2-menu switch (3.7); the user asked
   for them (2026-12-01).
5. DIA spectra are labelled only for a peptide the user chose (label click or list), never
   automatically: a DIA spectrum holds a median of 16 identified peptides (Part 2).
6. DIA-NN reports are read directly, filtered at 1 % precursor and channel q-value; SILAC
   channel names use DIA-NN's standard masses; `MS2.Scan` is not used; `.parquet` is not
   supported (no new dependency).
