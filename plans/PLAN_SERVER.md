# PLAN_SERVER — server deployment, server-side conversion, Thermo .raw input (stages K0–K8, including K2b)

Read `AGENTS.md` first. The "Autonomous run" rules in `PLAN_FINISH.md` Part 1 apply (stages in
order, one commit per finished stage, never push, never run `scripts/save-to-dropbox.sh`,
three attempts then BLOCKED, never fake or weaken a test, summary at the end).
Do `PLAN_FIX5.md` first if it is not finished.

Unlike the fix plans, the code for this plan is NOT supplied ready-made and has not been
run. Every interface, file format, file name and command is fixed below; write the code to
match them exactly. Where this plan gives code, use it as written unless it does not
compile; if you change it, say what and why in `PROGRESS.md`.

## Part 1 — Design (read once; decisions are final)

### 1.1 Viewing a server file without downloading it

Nothing new is needed in the file format. A `.lcms` file is already laid out for this: the
viewer reads the 64-byte header, then the tail (META, tile index, scan table), then single
tiles as the camera needs them, each with an HTTP `Range` request. `?url=` already does this
(`HttpRangeSource` in `viewer/src/io/ByteSource.ts`).

So the server has two ways to deliver bytes, and the viewer treats them the same:

1. **Static file with Range support** (the default). Apache and nginx do this themselves. It
   is the fastest path: no PHP process per tile, and the web server can use sendfile.
2. **`api.php?action=read&file=NAME`** — a PHP stub that answers `Range` requests for files
   kept in a data folder that need not be web-readable. Use it where the web server does not
   honour `Range` for static files, or where files must not be directly downloadable.

One trap that must be handled: if the web server gzip-compresses responses for `.lcms`, Range
requests return wrong bytes. The supplied `.htaccess` switches compression off for them.

### 1.2 Links

`https://HOST/PATH/?file=NAME.lcms` opens that server file (new, short form). The viewer
turns it into the read URL using `server.json` (see K6). `?url=...` keeps working. Neither
downloads the whole file. "Save a copy of the .lcms…" in the File menu stays the explicit
way to download everything.

### 1.3 Conversion on the server

The same Rust builder, compiled as one static Linux executable `lcms`, started by PHP as a
background process. Input is one of:

- an mzML file: `lcms build in.mzML -o out.lcms`
- a **scan stream** on standard input: `raw2scans in.raw | lcms build - -o out.lcms`

`raw2scans` is a small .NET program that opens a Thermo `.raw` file with Thermo's public
RawFileReader library and writes the MS1 scans to standard output in the scan stream format
(1.4). The Rust side knows nothing about Thermo.

### 1.4 Scan stream format, version 1 (all integers and floats little-endian)

```
header, 24 bytes:
  bytes 0..8    magic, the ASCII bytes "LCMSSCAN"
  bytes 8..12   u32 version = 1
  bytes 12..16  u32 flags = 0
  bytes 16..24  u64 expected_scans (number of scan records that will follow; 0 = unknown)

then, optionally, ONE source-metadata record (only directly after the header):
  u32 tag = 0x4154454D            (the ASCII bytes "META")
  u32 length                      (bytes of text that follow; at most 4,194,304)
  length bytes of UTF-8 text: a JSON object describing the original file (see K2b)

then zero or more scan records:
  u32 tag = 0x4E414353            (the ASCII bytes "SCAN")
  u32 spectrum_index              (0-based position of the spectrum in the source file)
  f64 rt_seconds                  (must increase strictly from record to record)
  u32 mode                        (0 = profile, 1 = centroid)
  u32 n                           (number of points)
  n x f64 mz                      (ascending)
  n x f32 intensity

then the end record, 12 bytes:
  u32 tag = 0x20444E45            (the ASCII bytes "END ")
  u64 scan_count                  (number of scan records written)
```

Only MS1 scans are written. A stream that ends without the end record, or whose
`scan_count` is wrong, is an error (the pipe broke); the builder must fail and must not
leave a finished-looking `.lcms` file.

### 1.5 Server folder layout (what K7 packages)

```
lcmsworld/                 <- any folder under the web root
  index.html, assets/…     <- the built viewer (viewer/dist)
  demo/small.lcms
  server.json              <- tells the viewer a server is present (K6)
  convert.html             <- upload + convert page (K6)
  api.php                  <- the only PHP entry point (K5)
  config.php               <- settings, edited by the administrator (K5)
  .htaccess                <- no compression for .lcms; protects the private folders
  bin/lcms                 <- Linux executable (K2/K3)
  bin/raw2scans/           <- self-contained .NET program (K4)
  data/                    <- finished .lcms files           (web-readable)
  inbox/                   <- uploaded source files          (not web-readable)
  jobs/                    <- one JSON + one log per conversion (not web-readable)
```

### 1.6 Security rules (apply everywhere)

- File names accepted from the client must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$` and must
  not contain `..`. Anything else: HTTP 400. Never build a path from unchecked input.
- `upload`, `convert` and `delete` require the header `X-Lcms-Token` to equal `$TOKEN` from
  `config.php`. If `$TOKEN` is the empty string those three actions are disabled (HTTP 403).
  `list`, `read` and `status` are public.
- Arguments passed to a process always go through `escapeshellarg`.

## Part 2 — Stages

### K0 — Commit the plan; keep Thermo's repository out of git

The user has cloned Thermo's RawFileReader repository into `RawFileReader/` at the top of
this project. It is Thermo's code under Thermo's licence and must never be committed here.
An earlier `git add -A` recorded it as a one-line "gitlink" entry; remove that entry (this
does not delete the folder):

```bash
git ls-files RawFileReader          # prints "RawFileReader" if the entry exists
git rm --cached RawFileReader       # only if the line above printed something
printf '\n# Thermo RawFileReader clone (their licence; never commit)\nRawFileReader/\nserver-bundle/\ntools/raw2scans/bin/\ntools/raw2scans/obj/\n' >> .gitignore
git add .gitignore PLAN_SERVER.md AGENTS.md
git commit -m "Server deployment plan; ignore the Thermo RawFileReader clone"
```

From here on never use `git add -A` or `git add .` in this plan; add the files of each stage
by name, and check `git status --short` shows nothing under `RawFileReader/` before every
commit.

Tools on this machine when the plan was written:
- `php` is installed in WSL.
- In WSL, `dotnet` is only the .NET 10 *runtime*; there is no SDK (`dotnet --list-sdks`
  prints nothing), so `dotnet build` does not work there unless the user has since
  installed one (`sudo apt-get install -y dotnet-sdk-10.0`; you cannot run sudo — do not try).
- Windows has the .NET SDK 9.0.300 at `/mnt/c/Program Files/dotnet/dotnet.exe`.
- The Thermo packages for .NET 8 are in `RawFileReader/Libs/NetCore/Net8/` (version 8.0.42),
  and Thermo's example program is `RawFileReader/ExampleProgram/Framework/Program.cs`.

### K1 — Scan stream in the core library

New file `crates/lcms-core/src/scanstream.rs`, added to `lib.rs` as `pub mod scanstream;`.

1. Constants: `MAGIC: [u8; 8] = *b"LCMSSCAN"`, `VERSION: u32 = 1`, `TAG_SCAN: u32 = 0x4E41_4353`,
   `TAG_END: u32 = 0x2044_4E45`.
2. `pub struct ScanStreamWriter<W: Write>` with
   `pub fn new(w: W, expected_scans: u64) -> io::Result<Self>` (writes the header),
   `pub fn write_metadata(&mut self, json: &str) -> io::Result<()>` (the optional META
   record; returns an error if a scan has already been written or it is called twice),
   `pub fn write_scan(&mut self, scan: &Scan) -> io::Result<()>`,
   `pub fn finish(self) -> io::Result<W>` (writes the end record with the count).
3. `pub struct ScanStreamReader<R: Read>` with
   `pub fn new(r: R) -> Result<Self, ScanStreamError>` (reads and checks the header),
   `pub fn expected_scans(&self) -> u64`, `pub fn bytes_consumed(&self) -> u64`,
   `pub fn metadata(&self) -> Option<&str>` (the META record's text, available once the
   first `next_scan` call has returned; a META record anywhere else is an error),
   `pub fn next_scan(&mut self) -> Result<Option<Scan>, ScanStreamError>`.
   `next_scan` returns `Ok(None)` only after a valid end record. Errors (each a variant of
   `ScanStreamError`, which implements `std::error::Error`): bad magic, unsupported version,
   unknown tag, mode not 0 or 1, end of input before the end record ("truncated stream"),
   end-record count different from the number of records read, I/O error.
   Read the arrays with one `read_exact` into a byte buffer per array, then convert with
   `f64::from_le_bytes` / `f32::from_le_bytes`; do not read value by value.
   Refuse `n` above 50,000,000 (corrupt input guard).
4. `impl<R: Read> ScanSource for ScanStreamReader<R>` in `builder.rs`, next to the existing
   impl for `MzmlReader` and written the same way.
5. `mode` maps to the existing `SpectrumMode` enum used by `Scan` (0 = profile, 1 = centroid).
6. Unit tests in the same file: round trip of 3 scans (one with zero points), once with
   and once without a META record; each error
   above produced from a hand-made byte vector; a stream cut one byte short is "truncated".

Done when `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`,
`cargo test --workspace` pass. Commit `K1: scan stream format`.

### K2 — Command line: standard input, stream input, safe output, progress file

In `crates/lcms-cli/src/main.rs`:

1. `lcms build <INPUT>`: `<INPUT>` may be `-`, meaning standard input.
2. New option `--format <auto|mzml|stream>` (default `auto`). `auto`: read the first 8 bytes;
   if they equal `LCMSSCAN` it is a stream, otherwise mzML. Implement by wrapping the input
   in a `BufReader` and using `fill_buf()` to look at the bytes without consuming them, so
   this works for a pipe.
3. Safe output: write to `<output>.part`; after a successful finish rename it to `<output>`.
   On any error delete the `.part` file and exit with a non-zero code. (Standard output is
   never the output; `-o` is required when the input is `-`.)
4. New option `--progress-file <PATH>`: at most once per second, and once at the end, write
   a JSON object to `<PATH>.tmp` and rename it to `<PATH>`:
   `{"state":"running","scans":1234,"expected_scans":0,"bytes":123456,"input_bytes":0,"elapsed_s":12.3}`
   `state` is `running`, `done` or `failed`; on `failed` add `"error":"<message>"`.
   `input_bytes` is the input file size, or 0 for standard input. `expected_scans` comes
   from the stream header, or 0. Use the builder's existing progress callback.
5. New command `lcms export-stream <INPUT.mzML> [-o <OUT>]` (default: standard output):
   reads mzML with the existing reader and writes a scan stream with `expected_scans = 0`.
   It exists so the stream path can be tested without a Thermo file.
6. Tests (integration test in `crates/lcms-cli/tests/` using the built binary and a small
   synthetic mzML made with the existing `gen-mzml` command):
   - `lcms build x.mzML -o a.lcms` and `lcms export-stream x.mzML | lcms build - -o b.lcms`
     give byte-identical files apart from the source name and size stored in META; compare
     them with `lcms verify --source x.mzML` on both, and compare tile count, root count and
     point count from `lcms info`.
   - a stream with the last 5 bytes removed: exit code non-zero, no `b.lcms`, no `b.lcms.part`.
   - `--progress-file` ends with `"state":"done"`.
7. Static Linux build. Add to `README.md`, and run once:
   ```bash
   rustup target add x86_64-unknown-linux-musl
   cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl
   ```
   The result `target/x86_64-unknown-linux-musl/release/lcms` runs on any 64-bit Linux
   server without installing anything. If the musl target cannot be installed, use the
   normal `target/release/lcms` and record that in `PROGRESS.md`.

Commit `K2: lcms build reads stdin and scan streams; export-stream; progress file`.

### K2b — A file format that survives code updates

Goal (user requirement): a `.lcms` file converted now must stay usable after future code
changes, without going back to the original mzML or .raw file. Four parts:
(A) readers tolerate additions; (B) each scan records whether it is profile or centroid;
(C) the file keeps the source file's metadata; (D) a `.lcms` file can be re-indexed from
itself. MS2 spectra are deliberately NOT stored (user decision).

All four parts keep the major version at 1: files written before this stage still open,
and files written after it open in the previous viewer too.

#### A. Tolerant readers (Rust `format.rs` / `reader.rs` and TypeScript `viewer/src/format/`)

1. Minor version. The header has 12 reserved zero bytes after `tail_offset`
   (`format.rs`, `Header::encode`, the line `b.extend_from_slice(&[0u8; 12]); // reserved`).
   The first 4 of them become `minor_version: u32`. Add `pub const FORMAT_MINOR: u32 = 1;`
   to `consts.rs`; the builder writes it. Old files have 0 there.
   Rule in both readers: `version` (major) greater than 1 is refused with the message
   "this file needs a newer viewer (format N)"; ANY minor version is accepted. Remove
   nothing else from the header checks.
2. Record sizes. In the TIDX and SCAN section decoders (Rust: the two places that compare
   `record_size` with `TIDX_RECORD_SIZE` / `SCAN_RECORD_SIZE`; TypeScript: `tidx.ts` and
   `scans.ts`), accept a `record_size` that is GREATER than the known size: step through
   the records using the stored `record_size` and read only the first 80 (or 32) bytes of
   each. A smaller `record_size` is still an error.
3. Unknown sections in the directory are skipped, not an error. Check both readers; if
   either rejects an unknown section name, change it to skip.
4. Unknown tiles. A tile whose `kind` is not 0 (grid) or 1 (exact), or whose `encoding` is
   not 1, must not make the file unreadable. Rust `LcmsFile::read_tile` returns a new error
   variant `ReadError::UnknownTileKind` for that tile only; `lcms verify` reports the
   count of such tiles as a warning line and does not fail. In the viewer, `parseTidx`
   keeps the record, and the tile selector (`viewer/src/tiles/Selector.ts`, function
   `select`) treats such a tile as not visible (it is never drawn or requested, and
   neither are its children).
5. META: unknown JSON keys are already ignored (see the comment in `format.rs` at
   `struct Meta`). Add a test for it in both readers if none exists.
6. Tests, Rust and TypeScript, each built by patching the bytes of a small valid file in
   memory: minor version 7 opens; major version 2 is refused with the message above;
   TIDX with `record_size` 96 and SCAN with `record_size` 40 (each record padded with
   extra bytes) decode to the same values as the unpadded file; an extra directory section
   named `XTRA` is ignored; a tile with `kind` 9 does not stop the file opening, and in the
   viewer the selector never returns it.

#### B. Per-scan mode flag

`ScanRecord` (`format.rs`) is 32 bytes of which 28 are used; the last 4 are padding. They
become `pub flags: u32`:
- bit 0 (value 1): the flags are valid (always set by the new builder);
- bit 1 (value 2): the scan is centroid (clear = profile).
Old files have 0 (not valid). `SCAN_RECORD_SIZE` stays 32. The builder sets the flags from
each scan's `mode` in `build_strip`, where it pushes the `ScanRecord`. The TypeScript scan
table reader exposes `flags` as a `Uint32Array`. Add helper
`fn scan_mode(rec: &ScanRecord, file_mode: SpectrumMode) -> SpectrumMode`: valid flags
decide; otherwise the file-level META `spectrum_mode`, with `Mixed` treated as profile.
Test: a synthetic file with both profile and centroid scans stores the right flag per scan.

#### C. Source metadata

1. New optional directory section named `SRCM`, stored the same way as the META section
   (same compression, same directory entry form). Content: UTF-8 JSON, one object.
   It is written only in the final tail (not in provisional checkpoint tails).
2. `ScanSource` gets a new method with a default:
   `fn source_metadata(&mut self) -> Option<String> { None }`.
   The builder calls it once in `finish()`, before `write_tail`, and writes the section if
   it returned `Some` and the text parses as a JSON object (otherwise it is skipped with a
   warning through the progress/log path; never fail the build for metadata).
3. mzML source. New small wrapper `pub struct HeadCapture<R: Read>` in `mzml.rs`: it
   passes `read` calls through and keeps a copy of the first 1,048,576 bytes that went
   through. The CLI wraps the input file in it before creating `MzmlReader`.
   `source_metadata` for the mzML reader returns
   `{"source_format":"mzML","mzml_header":"<text>"}` where `<text>` is the captured bytes
   up to (not including) the first occurrence of `<spectrumList`, converted with
   `String::from_utf8_lossy`; if `<spectrumList` is not within the capture, the whole
   capture is used. (This is the mzML header: file description, software, instrument
   configuration, data processing.) The in-browser builder does the same if the wrapper is
   easy to apply there; if not, record that in `PROGRESS.md` and leave it without metadata.
4. Stream source: `source_metadata` returns the META record's text unchanged.
5. `lcms info <file>` prints `source metadata: <source_format>, N bytes` (or `none`), and
   `lcms info --source-metadata <file>` prints the JSON itself.
6. Source name: `lcms build` gets `--source-name <NAME>`; when given it is stored in META
   `source.name` instead of the input path (needed when the input is `-`). Without it and
   with input `-`, the name is `stdin`.
7. Viewer: `openFile` reads `SRCM` when present and keeps the parsed object as
   `file.sourceMetadata` (null when absent or not valid JSON). File > Properties… shows a
   "Source" block: `source_format`, then every other top-level key whose value is a string
   or number as `key: value`, strings longer than 200 characters cut to 200 with "…", and a
   "Copy all" button that copies the full JSON.
8. Tests: a file built from synthetic mzML has an `SRCM` section whose `mzml_header`
   starts with `<?xml` or `<mzML` / `<indexedmzML` and does not contain `<spectrumList`;
   a file built from a stream with a META record stores exactly that text; a file built
   from a stream without one has no `SRCM` section and opens normally in both readers.

#### D. Re-index a `.lcms` file from itself

`lcms export-stream` (K2) also accepts a `.lcms` file as input (decide by the file's first
8 bytes: the `.lcms` magic, otherwise mzML). It writes: header with `expected_scans` = the
scan count; a META record with the file's `SRCM` text if it has one; every scan; the end
record. So `lcms export-stream old.lcms | lcms build - -o new.lcms --source-name <name from old META>`
rebuilds a file with whatever tile layout the current builder produces, with no access to
the original source.

Refuse (non-zero exit, clear message) if META `faithful` is false (points were filtered
out at conversion) unless `--allow-filtered` is given, or if the file is not complete.

How to read the scans back. A scan's points are spread over several exact tiles (one per
m/z range). In an exact tile, `scans[i].scan_id` is the index of the scan in the SCAN
table, and its `point_count` points follow each other in `mz` / `intensity`, in the order
of the `scans` list. Ghost arrays are derived data: ignore them.
1. List all exact tiles (kind 1) with their TIDX `rt_min`, `rt_max`; sort by `rt_min`.
2. Walk the SCAN table in order with a "window" of decoded tiles:
   - before handling scan `k` (time `rt`), decode and add to the window every not-yet-added
     tile with `rt_min <= rt`; remove from the window every tile with `rt_max <= rt`;
   - for every tile in the window that contains `scan_id == k` (binary search in its
     `scans` list, which is ascending), take that scan's slice of `mz` and `intensity`;
   - order the slices by their first m/z and concatenate them: that is the scan
     (`spectrum_index` and `rt` from the SCAN record, mode from part B's `scan_mode`);
   - check the total equals the SCAN record's `n_points`, and that m/z is ascending;
     if not, stop with an error naming the scan.
   For each tile keep, alongside the decoded arrays, the prefix sums of `point_count` so a
   scan's slice is found without scanning. The window never holds more than the tiles of
   about one strip, so memory stays bounded for large files.
3. Tests:
   - round trip: synthetic mzML `x` -> `a.lcms`; `a.lcms` -> stream -> `b.lcms`;
     `lcms verify --source x.mzML b.lcms` prints `fidelity: OK`; `lcms info` of `a` and `b`
     agree on scans, points, tiles, roots and m/z / time ranges; `b`'s `SRCM` text equals
     `a`'s; per-scan flags are equal.
   - the same starting from a file with both profile and centroid scans.
   - a file built with `--min-intensity` is refused without `--allow-filtered`.
   - If `testdata/out/datasetA.lcms` exists: re-index it and run
     `lcms verify --source <datasetA mzML>` on the result (expected: OK). Record the time.

Add a short section "Updating old files" to `README.md` with the one-line re-index command.

Done when `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`,
`cargo test --workspace`, and in `viewer/`: `npm run wasm`, `npm run typecheck`,
`npm run lint`, `npm test`, `npm run e2e:fast` pass. Rebuild the fixtures and demo as in
`PLAN_FIX5.md` J2 (they gain the minor version, flags and `SRCM`), and update stored sizes
the same way. Commit `K2b: tolerant readers, per-scan mode, source metadata, re-index from .lcms`.

### K3 — Multi-threaded conversion (native only)

Goal: the command-line converter uses several CPU cores. The WebAssembly build stays
single-threaded. The output must be byte-for-byte the same whatever the number of threads.

Step 1 — measure first. Add a hidden option `--timing` to `lcms build` that prints to
standard error, at the end, the seconds spent in: reading and decoding input; building
tiles (binning and sorting); compressing tile payloads; writing. Run it on
`testdata/out` source `datasetB_noncent` (or the largest available file) and paste the result
into `PROGRESS.md`. The three steps below are ordered by expected gain; do them in order.

Step 2 — reader thread. In the CLI only, run the input reader (`MzmlReader` or
`ScanStreamReader`) on its own thread and pass scans to the builder through
`std::sync::mpsc::sync_channel::<Result<Scan, SourceError>>(64)`. Implement it as a small
struct `ThreadedSource` that implements `ScanSource`; `bytes_consumed` is kept in an
`Arc<AtomicU64>` updated by the reader thread. No change to `lcms-core` is needed for this.

Step 3 — parallel slices. Add a cargo feature `parallel` to `lcms-core` (dependency
`rayon`, optional). `lcms-cli` enables it; `lcms-wasm` does not.
In `build_strip`, the slices of one strip are independent of each other. Change the code so
that building a slice does not touch the builder's shared state:
- Introduce `struct SliceOutput { nodes: Vec<NodeDraft>, payloads: Vec<Vec<u8>>, root: Option<usize> }`
  where node indices and child indices are local to the slice (0-based) and `payloads[i]`
  is the already-compressed payload of local node `i`. `NodeDraft.offset` is left 0 and
  `length` / `raw_length` are filled in.
- Make `build_node`, `write_grid`, `write_exact` free functions (or methods on a small
  context struct holding `&BuilderOptions`) that push into a `SliceOutput` instead of
  `self.nodes` / `self.put_payload`. Compression happens inside them, so it runs in parallel.
- In `build_strip`: compute the `SliceOutput` of every slice — with the feature, by
  `rayon`'s `into_par_iter()` over the slice numbers, collected into a `Vec` in slice order;
  without it, by a plain loop. Then, in slice order and in each slice's node order, write
  each payload with the existing sequential code (this assigns `offset`), push the node
  into `self.nodes`, and add the base index to its child indices. This order is exactly the
  order the sequential builder used, so the file is identical.
- `grid_rows` for each slice can be computed in the same parallel step and returned in
  `SliceOutput`.
Add option `--threads <N>` to `lcms build` (default: all cores; `1` = no parallelism) by
building a rayon thread pool with that size and running the build inside `pool.install`.

Step 4 — tests.
- Existing 69 builder tests must still pass with and without the feature
  (`cargo test -p lcms-core` and `cargo test -p lcms-core --features parallel`).
- New CLI integration test: the same input built with `--threads 1` and `--threads 4` gives
  byte-identical files (compare the bytes).
- `cargo build -p lcms-wasm --target wasm32-unknown-unknown` still compiles.

Step 5 — record `--timing` and total time for the big file with `--threads 1` and the
default, in `PROGRESS.md`. If the default is not at least 1.3 times faster, keep the code
(it is correct) and say so plainly; do not tune further.

Commit `K3: multi-threaded native conversion`.

### K4 — `raw2scans`: Thermo .raw to scan stream (.NET)

New folder `tools/raw2scans/` with `raw2scans.csproj` (console program, `net8.0`) and
`Program.cs`. It is NOT part of the cargo workspace.

Thermo's RawFileReader library is already on this machine, in the user's clone at
`RawFileReader/` (see K0). Do not copy its files into `tools/` and do not commit them.

- `tools/raw2scans/nuget.config` names two package sources: the local folder
  `../../RawFileReader/Libs/NetCore/Net8` and `https://api.nuget.org/v3/index.json`.
- `raw2scans.csproj`: `<TargetFramework>net8.0</TargetFramework>`, `<OutputType>Exe</OutputType>`,
  `<Nullable>enable</Nullable>`, `<InvariantGlobalization>true</InvariantGlobalization>`, and
  package references to `ThermoFisher.CommonCore.RawFileReader` and
  `ThermoFisher.CommonCore.Data`, both version `8.0.42`. If restore reports a missing
  dependency, add a reference to the package it names from the same folder
  (`ThermoFisher.CommonCore.BackgroundSubtraction`, `…MassPrecisionEstimator`,
  `…RandomAccessReaderPlugin`, all 8.0.42).
- `tools/raw2scans/README.md`, five lines: where the Thermo clone must be, that its licence
  (`RawFileReader/RawFileReader-DistributionLicense.doc`) applies to the published program,
  and the publish command.

How to build, in this order of preference:
1. `dotnet --list-sdks` in WSL prints an SDK: use `dotnet` normally.
2. Otherwise use the Windows SDK from WSL. It needs Windows paths:
   ```bash
   DOTNET="/mnt/c/Program Files/dotnet/dotnet.exe"
   "$DOTNET" publish "$(wslpath -w tools/raw2scans/raw2scans.csproj)" -c Release -r linux-x64 \
     --self-contained true -o "$(wslpath -w server-bundle/bin/raw2scans)"
   ```
   The SDK is version 9; it builds a `net8.0` project. The published folder contains a
   Linux program `raw2scans` (no extension); run `chmod +x` on it.
3. If both fail, write the source files anyway, mark the stage "written, not compiled:
   <the error>" in `PROGRESS.md`, and go on.

Command line: `raw2scans <file.raw>` writes the stream to standard output; messages go to
standard error; exit code 0 on success, 1 on any error.

Behaviour, in order:
1. Open the file with `RawFileReaderAdapter.FileFactory(path)`; fail if `IsError` or
   `InAcquisition`. Select the mass-spectrometer device: `SelectInstrument(Device.MS, 1)`.
2. First and last scan number from `RunHeaderEx.FirstSpectrum` / `LastSpectrum`.
3. First pass: count the MS1 scans (`GetFilterForScanNumber(n).MSOrder == MSOrderType.Ms`).
   Write the stream header with that count as `expected_scans`.
   Then write the META record (format 1.4): a JSON object, built with
   `System.Text.Json`, with `"source_format": "thermo-raw"`, `"file_name"` (name only, no
   folder), and whatever of these the library provides (leave a key out if it is empty or
   throws): from `GetInstrumentData()`: `instrument_model`, `instrument_name`,
   `serial_number`, `software_version`, `hardware_version`; from `FileHeader`:
   `creation_date` (ISO 8601), `who_created`, `file_revision`; from `SampleInformation`:
   `sample_name`, `sample_id`, `comment`, `vial`, `injection_volume`,
   `instrument_method_file`; from `RunHeaderEx`: `first_scan`, `last_scan`, `start_time`,
   `end_time`, `low_mass`, `high_mass`; plus `ms1_scans` (the count) and
   `raw_file_reader_version` (the Thermo assembly's version). Thermo's example prints most
   of these near the top of `Program.cs` (lines 220–300): copy the property names from it.
4. Second pass, for each MS1 scan number `n`, in order:
   - `rt_seconds = RetentionTimeFromScanNumber(n) * 60.0` (the library returns minutes).
   - `spectrum_index = n - FirstSpectrum`.
   - `stats = GetScanStatsForScanNumber(n)`.
   - If `stats.IsCentroidScan && stats.SpectrumPacketType == SpectrumPacketType.FtCentroid`:
     `GetCentroidStream(n, false)`, arrays `Masses` and `Intensities`, mode = 1.
   - Otherwise: `GetSegmentedScanFromScanNumber(n, stats)`, arrays `Positions` and
     `Intensities`; mode = 1 if `stats.IsCentroidScan`, else 0 (profile).
     (This is the same choice Thermo's example makes: `Program.cs` lines 890–920.)
   - Drop points whose intensity is exactly 0 only if BOTH neighbours are also 0 (keeps the
     zero on each side of a peak, drops long runs of zeros). Keep m/z ascending.
   - If `rt_seconds` is not greater than the previous written scan's, skip the scan and
     count it in a warning printed at the end.
   - Write the record. Use a `BufferedStream` of 1 MB over standard output and write arrays
     with `MemoryMarshal.AsBytes` (the machine is little-endian; fail at start if
     `BitConverter.IsLittleEndian` is false).
5. Write the end record, flush.

Every call named in steps 1–4 appears in Thermo's example,
`RawFileReader/ExampleProgram/Framework/Program.cs` (opening the file: lines 191–220; MS
order filter: 845 and 1241; retention time: 998 and 1193; reading scan data: 890–920). Read
those parts before writing `Program.cs` and copy the call patterns, including the `using`
lines. If version 8.0.42 names something differently, follow the package and record the
difference in `PROGRESS.md`.

Publish command for the README (run from `tools/raw2scans/`):
`dotnet publish -c Release -r linux-x64 --self-contained true -o ../../server-bundle/bin/raw2scans`

Checks:
- The publish step succeeds and `server-bundle/bin/raw2scans/raw2scans` exists.
- `raw2scans missing.raw` exits 1 with a message on standard error and writes nothing to
  standard output. (The published Linux program runs in WSL without any .NET install.)
- Look for a Thermo file to test with: `find /mnt/d/mzml "$LCMS_TESTDATA" -maxdepth 2 -iname "*.raw" 2>/dev/null`.
  If one exists: `raw2scans x.raw | lcms build - -o /tmp/x.lcms`, then `lcms info /tmp/x.lcms`
  must report a scan count equal to the number of MS1 scans `raw2scans` printed to
  standard error, and the m/z and time ranges must be plausible; paste both into
  `PROGRESS.md`. If none exists, list "a .raw file to test with" under "Needs the user".

Commit `K4: raw2scans (.NET, Thermo RawFileReader)`.

### K5 — PHP server stub

New folder `server/` with `api.php`, `config.php`, `.htaccess`, `server.json`.
PHP 7.4 or newer, no extensions beyond the standard ones, no framework, one file.

`config.php`:
```php
<?php
$DATA_DIR  = __DIR__ . '/data';      // finished .lcms files
$INBOX_DIR = __DIR__ . '/inbox';     // uploaded source files
$JOBS_DIR  = __DIR__ . '/jobs';      // job state and logs
$LCMS_BIN  = __DIR__ . '/bin/lcms';
$RAW2SCANS = __DIR__ . '/bin/raw2scans/raw2scans';
$TOKEN     = '';                     // empty = upload/convert/delete disabled
$MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024;
$THREADS   = 0;                      // 0 = all cores
```

`api.php?action=...` (JSON answers use `Content-Type: application/json`; errors are
`{"error":"..."}` with a 4xx/5xx status):

| action | method | parameters | does |
|---|---|---|---|
| `list` | GET | — | `{"files":[{"name","size","mtime"}],"jobs":[job…]}`: every `*.lcms` in `$DATA_DIR`, every job in `$JOBS_DIR` |
| `read` | GET/HEAD | `file` | sends the file from `$DATA_DIR`, honouring `Range` (below) |
| `upload` | POST | `name`, `offset`; body = raw bytes | appends the body to `$INBOX_DIR/name.upload` if its current size equals `offset` (else 409 with `{"size":N}`); answers `{"size":N}` |
| `upload_done` | POST | `name` | renames `name.upload` to `name` |
| `convert` | POST | `name` (a file in the inbox, ending `.mzML`, `.mzml` or `.raw`) | starts a job, answers the job object |
| `status` | GET | `job` | the job object |
| `delete` | POST | `file` | deletes a `.lcms` from `$DATA_DIR` |

**Annotation files (from PLAN_ANNOTATIONS2 N6).** An annotation file with the same root name
as a `.lcms` (`run1.mzid`, `run1.mzid.gz`, `run1.mzTab`, `run1.mztab`, `run1.csv`, `run1.tsv`,
`run1.csv.gz`, also `run1.mzML.<ext>` for `run1.mzML.lcms`) may sit next to it in `$DATA_DIR`.
`read` serves it like any other file whose name passes the name rule (a plain GET without
`Range` returns the whole file). A missing file answers 404 with the JSON error; the viewer
treats that as "no such file". `list` still lists only `*.lcms`. `delete` of a `.lcms` also
deletes its annotation files (same root names, those extensions).

`read` — required behaviour:
- No `Range` header: status 200, whole file, `Accept-Ranges: bytes`, `Content-Length`.
- `Range: bytes=A-B` (also `A-` and `-N`): status 206, `Content-Range: bytes A-B/SIZE`,
  `Content-Length: B-A+1`, exactly those bytes. Only a single range is supported; several
  ranges or an unsatisfiable one: status 416 with `Content-Range: bytes */SIZE`.
- Always: `Content-Type: application/octet-stream`, `Cache-Control: public, max-age=3600`,
  `ETag: "<size>-<mtime>"`, and `Access-Control-Allow-Origin: *` with
  `Access-Control-Allow-Headers: Range` and `Access-Control-Expose-Headers: Content-Range, Accept-Ranges`
  (answer `OPTIONS` with 204 and those headers).
- Before sending: `ini_set('zlib.output_compression', '0')`, end all output buffers
  (`while (ob_get_level()) ob_end_clean();`), then `fopen`, `fseek(A)`, and copy in 64 KB
  pieces with `fread` / `echo` / `flush` until B. Never `readfile` the whole file for a range.

`convert` — required behaviour:
- Job id: 16 hex characters from `random_bytes(8)`. Output name: the input name with its
  extension replaced by `.lcms`. Refuse (409) if a job for the same output is running.
- Command for mzML:
  `LCMS build IN -o OUT --source-name NAME --progress-file JOBS/ID.progress [--threads N]`
  Command for .raw:
  `RAW2SCANS IN | LCMS build - -o OUT --source-name NAME --progress-file JOBS/ID.progress [--threads N]`
  (NAME is the uploaded file's name, already checked against the rule in 1.6.)
  The pipe must fail if either side fails, so run it as `bash -c 'set -o pipefail; …'`
  (plain `sh` has no `pipefail`). If `bash` is missing answer 500 "bash is required".
- Start it detached so the HTTP request returns at once:
  `nohup bash -c '<command>; echo $? > JOBS/ID.exit' > JOBS/ID.log 2>&1 &` via `exec()`.
- Write `JOBS/ID.json`: `{"id","input","output","started":<unix time>}`.
- The job object returned by `status` and `list` is that JSON plus `progress` (the decoded
  `ID.progress` file, or null) and `state`: `done` if `ID.exit` contains `0` and the output
  file exists; `failed` if `ID.exit` exists with anything else (include the last 2,000
  bytes of `ID.log` as `log`); otherwise `running`.
- Requires `exec` to be allowed in PHP; if `function_exists('exec')` is false answer 501
  with a message naming `disable_functions`.

`.htaccess` (Apache):
```apache
<IfModule mod_deflate.c>
  SetEnvIfNoCase Request_URI "\.lcms$" no-gzip dont-vary
</IfModule>
<IfModule mod_mime.c>
  AddType application/octet-stream .lcms
</IfModule>
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteRule ^(inbox|jobs|bin)/ - [F,L]
  RewriteRule ^config\.php$ - [F,L]
</IfModule>
```
Write the equivalent nginx lines in `server/README-DEPLOY.md` (`gzip off` for `.lcms`,
`deny all` for the three folders and `config.php`).

Tests: `server/tests/api_test.sh`, a bash script that starts `php -S 127.0.0.1:8099 -t <temp bundle>`
and checks with `curl`: `list` on an empty folder; `read` whole file equals the file
(`cmp`); `read` with `Range: bytes=64-127`, `bytes=100-` and `bytes=-32` return status 206
and the right bytes (compare with `dd`); a bad name gives 400; `upload` without a token
gives 403; with a token, a two-piece upload reassembles the file; `convert` of a small
synthetic mzML reaches `state: done` within 60 s and the output passes `lcms verify`.
If `php` is not installed: write everything, mark "written, not run: php not installed",
go on.

Commit `K5: PHP server stub (range reads, upload, convert jobs)`.

### K6 — Viewer: server links, server file list, convert page

1. `server/server.json`: `{"api":"api.php","data":"data/","useApiRead":false}`.
   At start the viewer fetches `server.json` relative to the page (`cache: "no-store"`). If
   it is missing (404) or not valid JSON the viewer behaves exactly as today and shows no
   server items. Keep the parsed object in a module variable.
2. `?file=NAME` (in `boot`, where `?url=` is handled; `?url=` wins if both are present):
   check NAME against the rule in 1.6; the read URL is `data + NAME` when `useApiRead` is
   false, else `api + "?action=read&file=" + encodeURIComponent(NAME)`. Open it with
   `HttpRangeSource` exactly as `?url=` does. If there is no `server.json`, show the banner
   "This copy of the viewer has no server files."
3. File menu, shown only when `server.json` loaded: "Open from server…" opens a dialog
   (use the existing dialog helper in `viewer/src/ui/dialog.ts`) listing `list.files`
   (name, size in MB, date), newest first; clicking one navigates to `?file=NAME`. And
   "Copy link to this view" (enabled when the open file came from `?file=` or `?url=`):
   copies the current address to the clipboard.
4. `server/convert.html` + `server/convert.js` (plain JavaScript, no build step, no
   framework): a token field (kept in `sessionStorage`), a file chooser, an "Upload and
   convert" button, a progress line, and the job list.
   - Upload in 8 MB pieces with `fetch(api + "?action=upload&name=…&offset=…", {method:"POST", body: blob.slice(…)})`,
     sequentially; on 409 continue from the `size` in the answer (this also resumes an
     interrupted upload); then `upload_done`, then `convert`.
   - Poll `status` every 2 s; show scans done, expected scans if not 0, elapsed time.
   - When `state` is `done` show the link `./?file=<output>` and a "Copy link" button; when
     `failed` show the log text.
5. Tests. Unit test for the `?file=` to URL function (both `useApiRead` values, bad names
   rejected). e2e test `viewer/e2e/k6.spec.ts` that serves a `server.json` and one fixture
   through Playwright's `page.route` (no PHP needed): `?file=small.lcms` opens the file and
   the network log contains only `Range` requests for it, none without a `Range` header and
   none larger than 4 MB; the File menu shows "Open from server…"; without `server.json`
   the item is absent.

6. Annotation files (PLAN_ANNOTATIONS2 N6). After a `?file=` open, and after opening from
   "Open from server…", call `loadCompanionFromUrl(readUrl, <label>)` exactly as the `?url=`
   path does, unless `&ann=` is given. `companionUrls` already handles both read URL forms
   (`data/run1.lcms` and `api.php?action=read&file=run1.lcms`). Add a case to the k6 e2e
   test: route `small.csv` next to the served `small.lcms` and check that labels appear,
   once with `useApiRead` false and once true.

Commit `K6: viewer server links, server file list, convert page`.

### K7 — Bundle

`scripts/make-server-bundle.sh` creates `server-bundle/` (git-ignored) with the layout in
1.5: `npm run build` output; everything in `server/` except `tests/`; `bin/lcms` (the musl
build if it exists, else the normal release build); `bin/raw2scans/` if it was published;
empty `data/`, `inbox/`, `jobs/` each with a `.gitkeep`. It prints the final tree and size.

`server/README-DEPLOY.md` (short, for the administrator): copy the folder to the web
server; make `data`, `inbox`, `jobs` writable by the web server user; `chmod +x bin/lcms
bin/raw2scans/raw2scans`; set `$TOKEN` in `config.php`; PHP settings needed (`exec`
allowed; nothing else, because uploads are chunked and do not depend on
`upload_max_filesize`); how to test (`api.php?action=list`, then the demo link, then
`curl -I -H "Range: bytes=0-63" …/data/x.lcms` must answer 206 — if it answers 200, set
`"useApiRead": true` in `server.json`); the nginx lines; that `bin/raw2scans` contains Thermo's library and is covered by Thermo's licence.

Run the bundle once locally with `php -S 127.0.0.1:8098 -t server-bundle` and, with `curl`,
repeat the `list`, `read` and `convert` checks of K5 against it. (The PHP built-in server
may not honour `Range` for static files; test static range reading only if it answers 206,
otherwise note it and test with `"useApiRead": true`.)

Commit `K7: server bundle script and deployment notes`.

### K8 — Full check and summary

1. `cargo fmt --check && cargo clippy --workspace -- -D warnings && cargo test --workspace`
2. `cd viewer && npm run typecheck && npm run lint && npm test && npm run build && npm run e2e`
3. `bash server/tests/api_test.sh` (if php is installed).
4. `PROGRESS.md`, section "Server plan — summary": what was built; timings from K3; every
   check not run and why; and a list "Needs the user": a real `.raw` file to test (if none was found), a real
   web server to deploy to, the upload token, and anything in K4 that could not be compiled.
5. `AGENTS.md` "Current work": say `PLAN_SERVER.md` (K0–K8) is complete.

Commit `K8: server plan complete`.

## Part 3 — Not in this plan

- User accounts or per-user files. One shared token guards uploads.
- Batching several tiles into one request. Each tile is one Range request; with HTTP/2 this
  is cheap. Revisit only if a real deployment shows it is slow.
- Vendor formats other than Thermo. Any other reader only has to write the scan stream.
- Deleting old inbox files or old jobs automatically.
