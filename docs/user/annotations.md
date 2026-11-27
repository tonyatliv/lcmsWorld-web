# Annotations

_Audience: users._

The viewer can overlay peptide/feature identifications on the 3D view: each identification is
a point (m/z, retention time) drawn as a dot with a label above it.

Accepted files (any may be gzip-compressed, `.gz`):

- **CSV or TSV** with a header row. Required columns: a label column (`peptide`, `sequence`,
  `name`, `modified sequence` or `label`), an m/z column (`m/z`, `mz`, `precursor m/z`, …)
  and an RT column (`rt`, `retention time`, …). Optional: `score`, `accession`,
  `ptm`/`modifications`. The RT unit comes from the header if it says `(min)` / `(s)`;
  otherwise values above 1.3 × the run length in minutes are read as seconds, else minutes.
- **mzTab** (PSM section, else the peptide section); RT in seconds.
- **mzIdentML** (`.mzid`): the rank-1 identification of each spectrum; decoys, items with
  `passThreshold="false"` and spectra without a retention time are skipped.

Loading: **Annotations > Load annotations…** with a file open, or drag the identification
file onto the viewer. A link can open both at once:
`?url=demo/small.lcms&ann=demo/small-annotations.csv`.

Matching files load automatically: when a `.lcms` file opens from a URL (`?url=`, Open from
URL) or from the browser's stored files, the viewer looks next to it for an annotation file
with the same root name, trying `run1.mzML.mzid`, `run1.mzML.mzid.gz`, `run1.mzML.mzTab`,
`run1.mzML.mztab`, `run1.mzML.csv`, `run1.mzML.tsv`, `run1.mzML.csv.gz`, then `run1.mzid`,
`run1.mzid.gz`, `run1.mzTab`, `run1.mztab`, `run1.csv`, `run1.tsv`, `run1.csv.gz`; the first
one that loads is used, and a file that cannot be read never stops the `.lcms` from opening.
To deploy a demo with annotations, just put `run1.csv` (or `.mzid` …) next to `run1.lcms`
on the web server. Local files (Open…, drag and drop) cannot do this: a browser cannot look
at neighbouring files. For stored files, an annotation file loaded by hand is kept next to
the stored `.lcms` and reloads automatically next time. Turn this off with
**Annotations > Load matching annotation files**.

The **Annotations menu** holds: Load/Clear, **Show annotations**, **Show best** (only the
best *shown* entries are drawn; steps 0, 10, 25, 50, 100, 200, 500, 1000, hard cap 1000;
default 50), **Merge same idents** (annotations with the same peptide label become one
entry, drawn once at its best-scoring member), **Show all** / **Hide all**, and the
**Annotation panel**. On loading, annotations outside the file's m/z and time range are
dropped and the rest are sorted best first; each has a *shown* flag, all shown at first.

The **Annotation panel** (Annotations > Annotation panel) has a filter box matching (case
insensitively) anywhere in the label or the protein accession; text made only of letters
also matches inside the bare amino-acid sequence, so `PEPM` finds `PEPM(ox)TIDE`. Buttons
**Show**, **Hide** and **Show only these** act on the filtered entries, so "show me
albumin peptides" is: type `albu`, press **Show only these**. Below, one row per filtered
entry (best first, first 300): the checkbox shows or hides it, and clicking the text flies
the camera to it. Nothing is stored in the `.lcms` file.
