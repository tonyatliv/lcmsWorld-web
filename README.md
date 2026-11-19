# lcmsWorld Web

A browser-based 3D viewer (m/z × retention time × intensity) for LC/MS data, the successor to
the C++ lcmsWorld viewer. `PLAN.md` is the single source of truth; stage history is in
`PROGRESS.md`, design decisions in `DECISIONS.md`.

Setting up a computer for the first time: see [SETUP.md](SETUP.md).

.lcms files built before 2026-11-15 still open, but must be rebuilt to get seamless joins at tile boundaries.

## Build and run (quick reference)

All commands run inside WSL from `~/dev/lcmsworld-web`.

### Rust (core library + command-line tool)

```bash
cargo build --workspace          # compile everything (add --release for the fast build)
cargo test --workspace           # run the tests
cargo run -p lcms-cli -- --help  # run the `lcms` command-line tool
```

The core library `crates/lcms-core` also compiles to WebAssembly:

```bash
cargo build -p lcms-core --target wasm32-unknown-unknown
```

For the server, build one static Linux executable that runs on any 64-bit Linux
without installing anything:

```bash
rustup target add x86_64-unknown-linux-musl
cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl
```

The result is `target/x86_64-unknown-linux-musl/release/lcms`.

### Viewer

```bash
cd viewer
npm ci           # install the exact locked dependency versions
npm run dev      # dev server; open http://localhost:5173 in a Windows browser
npm run build    # production build into dist/
npm test         # unit tests (vitest)
npm run typecheck
npm run lint
```

### Annotations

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

### Checks every stage must pass

```bash
cargo fmt --check
cargo clippy --workspace -- -D warnings
cargo test --workspace
cd viewer && npm run typecheck && npm run lint && npm test
```

### Moving work between computers

Commit your work, then `bash scripts/save-to-dropbox.sh` (pushes to the bare git repo in
Dropbox and refreshes the readable source mirror). On the next computer:
`git pull dropbox main`. See `SETUP.md` for the full routine.

## Updating old files

`.lcms` files stay readable across code updates, but to rebuild one with the current
builder's tile layout (for example after a viewer change), re-index it from itself —
no access to the original mzML or .raw file is needed:

```bash
lcms export-stream old.lcms | lcms build - -o new.lcms --source-name <the name from `lcms info old.lcms`>
```

Add `--allow-filtered` to re-index a file that was converted with `--min-intensity`
(its points were filtered, so it is not faithful to the original).

Files built since format v0.3 store intensities log-scaled (±0.1 %) by default.
Re-indexing such a file rounds the already-rounded intensities again, so the error
can grow with each round trip. Rebuild from the original mzML or .raw file when you
can; if you expect to re-index a file, build it with `--lossless`.

## Hosting the viewer (S14)

```bash
cd viewer
npm run wasm     # build crates/lcms-wasm -> src/wasm-pkg (needed for in-browser builds)
npm run build    # static bundle in dist/ (relative asset paths; serves from any sub-directory)
```

Serve `dist/` with any static server (`npx serve dist`). Requirements:

- **Range requests**: the viewer fetches byte ranges of `.lcms` files; a server that answers
  `Range` with a plain 200 makes the viewer show an explanatory error (by design).
- **CORS for cross-origin data**: serving `.lcms` files from another origin needs
  `Access-Control-Allow-Origin` **and** `Access-Control-Expose-Headers: Content-Range`.
- **In-browser builds** need a secure context (https or localhost) and Chrome/Edge/Firefox
  (OPFS sync handles). Free storage must cover the input; check the browser's storage quota.

Open a file directly with `?url=`:

- `/app/?url=demo/small.lcms` — file inside the bundle (a demo ships in `dist/demo/`)
- `/app/?url=/files/run.lcms` — another folder on the same server
- `/app/?url=https://other-host/data/run.lcms` — cross-origin (CORS as above)

Pre-build large files with the CLI instead of in the browser:

```bash
cargo run --release -p lcms-cli -- build myrun.mzML myrun.lcms
cargo run --release -p lcms-cli -- verify --source myrun.mzML myrun.lcms
```

then drop `myrun.lcms` on the page (or upload it) — it opens instantly; the browser build
output is byte-identical to the CLI output anyway.
