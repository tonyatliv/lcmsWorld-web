# PLAN_FRAGMENTS — fragment labels in the spectrum pane (stages R0–R5)

Status: **agreed 2026-11-25, not started.** Viewer only: no format,
builder or Rust change; `PLAN.md` Part B is untouched. No new dependencies. Read `AGENTS.md`
first. Do not run it at the same time as a `PLAN_ORGANIZE.md` stage (its rule 0.2).

## Part 1 — What the user gets

When one MS2 spectrum is shown and the loaded identification file has an identification for
it, the peaks that match its b and y ions are coloured and labelled (`b5`, `y7`, `y7²⁺`), and
the pane shows the peptide. Two sources, in this order of work:

1. **Calculated** from the peptide, its modifications and charge. Covers every file we have.
2. **Stored** in the file (mzIdentML `Fragmentation`), used instead where present.

Not included: overlay (several spectra at once), a/c/z ions, neutral losses, isotopes, scoring
or re-searching, editing identifications.

## Part 2 — Facts this rests on (measured 2026-11-25)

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
  `spectrumIndex` only from a native spectrum ID. MS-GF+ has native IDs. PeptideShaker has
  `index=46251` (a position in an `.mgf`) and PEAKS `F1:31522` (fraction : scan).

## Part 3 — Design

3.1 `Annotation` gains optional `charge`, `seq` (full) and `mods: [position, delta][]` as
    `modDeltas` (position 0 = N-terminus, n + 1 = C-terminus, as in mzid). `label` and `mods`
    stay as they are. A row whose sequence has a letter outside the 20 residues, or no
    charge, keeps its label and gets no ions (with a counted reason, never a guess).
3.2 `annotations/fragments.ts` (pure): `fragmentIons(seq, modDeltas, charge)` gives b1..b(n-1)
    and y1..y(n-1), at charges 1 to max(1, charge - 1), at most 3; `matchIons(ions, mz, tol)`
    gives for each ion the most intense peak within the tolerance, each peak taking the
    closest ion.
3.3 Tolerance: 20 ppm by default; from mzid `FragmentTolerance` (Da or ppm) when given (SILAC:
    0.02 Da); a setting in the MS2 menu: 10 / 20 / 50 ppm / 0.02 / 0.5 Da. Low-resolution data
    need the last.
3.4 Mass check: if sequence + modifications + charge differs from the stated precursor m/z by
    more than 0.02 (allowing for isotope offsets of 0 to 3 neutrons), no ions are drawn and
    the pane says the modifications do not explain the mass.
3.5 Stored ions: one `Float32Array` of m/z and one `Uint8Array` of (type, charge, position,
    spare) for the whole file, with an offset per identification. Only passing rank 1 items.
3.6 Finding the identification of spectrum i, most certain first; the pane says which was used:
    a. native ID (today's `spectrumIndex`);
    b. `scan=` in a native ID, when the file's source name matches the open file;
    c. precursor m/z within 10 ppm, the same charge where both are known, RT within 5 s, and
       only **one** candidate peptide. Several candidates: none is used, and the pane says so.
    `index=N` of an mgf is never used as a scan number or position.
3.7 Drawing (`spectrumPane.ts`): b `#1864ab`, y `#c92a2a`, immonium and others grey; unmatched
    peaks drawn fainter; labels on at most 30 matched peaks, most intense first, no overlap;
    the hover shows the ion and its error in ppm. Title line: peptide with modification
    masses, "18 of 46 ions". MS2 menu: `Fragment labels` (check, on), tolerance.
3.8 One source per spectrum, never a mix: stored if the identification has any, else
    calculated. The pane says which.
3.9 Merged view: labelled too (its peaks carry m/z the same way). Overlay: no labels.

## Part 4 — Stages

### R0 — Parse in a worker ★★
Move `parseAnnotations` into a module worker (`annotations/parseWorker.ts`), transferring the
bytes; the banner and the menus keep working meanwhile; opening another file cancels it.
Results and error messages unchanged. A worker that cannot start is reported, not worked
around on the main thread.
**Done when:** the existing parse tests pass unchanged; a test compares worker and direct
results for every fixture; the longest main-thread task while loading the 9.8 MB file is
under 100 ms (recorded), and the SILAC file's parse time is recorded.

### R1 — Keep what is needed ★
3.1 for mzid, mzTab (`sequence`, `charge`, `modifications`: positions and UNIMOD names; a name
without a known mass gives no ions) and delimited (PEAKS `Z`/`z`, `(+6.02)` in the sequence).
**Done when:** for each file in Part 2 a script reports rows with complete data and the mass
check (3.4) passes for at least 99.9 % of them; label output is byte-identical to before.

### R2 — Ions and matching ★
3.2, 3.3 and 3.4, with unit tests against hand-computed m/z for at least three peptides (one
modified, one with a C-terminal modification, one charge 3).
**Done when:** on PXD000001, spectra with identifications have a mean of matched intensity at
least twice that of the same spectra with shuffled sequences (recorded).

### R3 — Match spectra to identifications ★★
3.6. **Done when:** on PXD000001, rule c applied with the native IDs hidden agrees with the
native IDs for at least 95 % of those it answers, and its answered share is recorded. If it
cannot reach 95 %, stop and report; do not loosen the rule.

### R4 — Drawing ★
3.7 and 3.9. **Done when:** e2e checks label positions and counts on a fixture with a small
committed mzid; lint, typecheck, unit tests and `npm run e2e:fast` pass.
**The user looks at:** PXD000001 + its mzid: a labelled spectrum, the tolerance menu, zoomed
in, dark background, portrait.

### R5 — Stored ions ★
3.5, 3.8. **Done when:** the parser's ion counts equal those counted independently in the
SILAC file (300,649 in all; 193,985 in items passing threshold), and memory for them is
recorded under 5 MB. Showing them needs the SILAC run's spectra, which are not on this disk:
that check is reported as "not run" unless the user supplies the run.

## Part 5 — Decisions (2026-11-25; left to "whatever is reasonable for the viewer")

1. Default tolerance 20 ppm (3.3).
2. Unmatched peaks are drawn fainter (3.7), only while labels are shown.
3. Matching by m/z, time and charge (3.6c) is used, with the 95 % check of R3.
