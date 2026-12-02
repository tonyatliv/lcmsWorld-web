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
- **DIA-NN reports** (`.tsv`; recognised by their header columns, not the name):
  - Rows with `Q.Value` above 0.01 are dropped; if the report has a `Channel.Q.Value`
    column, rows above 0.01 in that are dropped too; rows with `Decoy = 1` are dropped.
  - In a multi-run report only the rows whose `Run` names the open file are loaded
    (case-insensitive); the other runs' rows are counted in the notice. If nothing
    matches and the report holds a single run, that run is used with a warning; if
    nothing matches and there are several runs, nothing is loaded and the notice lists
    the run names.
  - Each row is placed by m/z and retention time (`RT`, with `RT.Start`/`RT.Stop` as the
    elution limits); the score is `CScore`. Report rows carry no spectrum ID.
  - DIA-NN 1.8 has no precursor m/z column, so the m/z is computed from the sequence and
    the modification masses (the load notice says so).
  - SILAC channel modifications (`SILAC-K-M`, `SILAC-R-H`, …) use DIA-NN's standard L/M/H
    channel masses; the notice says this was assumed. A modification name with no known
    mass cannot give an m/z: those rows are skipped and counted in the notice.
  - Reports are read as a stream, so a several-gigabyte report loads with the interface
    still responsive and a progress notice every 100 MB; loading by hand has no size
    limit. Automatic companion loading keeps its 512 MB limit, and when a hand-loaded
    report is kept next to a stored `.lcms`, only the header and this run's kept rows
    are stored, not the whole report.
  - `.parquet` reports are not supported (that would need a Parquet reader): export a
    `.tsv` report from DIA-NN.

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
Peptides you select through the DIA fragment pane (drop-down entry, clicked label,
panel row) are drawn beside that set, whatever **Show best** says — the last 25 of
them, heading the list so they keep their labels ([the MS2 pane](ms2-pane.md)).

The **Annotation panel** (Annotations > Annotation panel) has a filter box matching (case
insensitively) anywhere in the label or the protein accession; text made only of letters
also matches inside the bare amino-acid sequence, so `PEPM` finds `PEPM(ox)TIDE`. Buttons
**Show**, **Hide** and **Show only these** act on the filtered entries, so "show me
albumin peptides" is: type `albu`, press **Show only these**. Below, one row per filtered
entry (best first, first 300): the checkbox shows or hides it, and clicking the text flies
the camera to it. Nothing is stored in the `.lcms` file.
