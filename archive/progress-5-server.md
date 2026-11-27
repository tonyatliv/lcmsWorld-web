## K0 - Commit the plan; keep RawFileReader out of git - DONE 2026-11-17

- `git ls-files RawFileReader` printed nothing (the gitlink was already removed at J0/c992eb6
  and `RawFileReader/` is already in `.gitignore`). Appended the plan's ignore block anyway
  (`RawFileReader/`, `server-bundle/`, `tools/raw2scans/bin/`, `tools/raw2scans/obj/`) and
  committed `.gitignore` (1174194). PLAN_SERVER.md + AGENTS.md were already committed in N0.
- `git status --short` shows nothing under `RawFileReader/`. The user's uncommitted
  `viewer/src/camera/input.ts` and `viewer/src/ui/menu.ts` are still in the tree; they are
  not committed by this run.

## K1 - Scan stream in the core library - DONE 2026-11-17

- New `crates/lcms-core/src/scanstream.rs` per 1.4: constants, `ScanStreamWriter`
  (header/META-once-before-scans/scan records/end record with count), `ScanStreamReader`
  (header check, META after the header, scans, END; `metadata()` from the first record
  read on; errors: BadMagic, UnsupportedVersion, UnknownTag, MetaTooLong, MetaMisplaced,
  BadMode, TooManyPoints (>50e6), Truncated, EndCountMismatch, Io). Arrays read with one
  `read_exact` per array and converted with `from_le_bytes`.
- `impl ScanSource for ScanStreamReader<R>` added in `builder.rs` next to the MzmlReader
  impl; `pub mod scanstream;` in lib.rs.
- 13 unit tests: round trips with/without META (incl. a zero-point scan), every error
  variant produced from hand-made bytes, and a stream cut one byte short -> Truncated.
- Done when: `cargo fmt --check`, `cargo clippy --workspace -- -D warnings` pass;
  `cargo test --workspace` 82 tests (69 + 13), 0 fail.

## K2 - CLI: stdin, scan streams, safe output, progress file - DONE 2026-11-17

- `lcms build <INPUT>`: `-` = stdin (`-o` required then). `--format auto|mzml|stream`
  (auto peeks 8 bytes with `BufReader::fill_buf()` for the `LCMSSCAN` magic).
- Safe output: build writes `<output>.part`, renamed only after `finish()`; any error
  deletes the `.part` and exits non-zero.
- `--progress-file <PATH>`: JSON `{state,scans,expected_scans,bytes,input_bytes,elapsed_s}`
  written to `<PATH>.tmp` then renamed, at most once per second (builder progress callback),
  once at start, once at end (`done`), and `failed` with `"error"` on error.
- New `lcms export-stream <IN.mzML> [-o OUT]` (default stdout), expected_scans = 0.
- Deviation: added `impl ScanSource for Box<dyn ScanSource + '_>` in builder.rs — Rust does
  not implement the trait for the boxed trait object and the CLI needs one source type for
  both formats. No behaviour change elsewhere.
- Done when (integration tests, `crates/lcms-cli/tests/cli.rs`, built binary):
  - build x.mzML vs `export-stream x.mzML | lcms build -`: both pass
    `lcms verify --source x.mzML`; info tile/root/point counts equal — pass.
  - stream with last 5 bytes removed: non-zero exit, no b.lcms, no b.lcms.part — pass.
  - `--progress-file` ends with `"state":"done"` — pass.
- Commands: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`,
  `cargo test --workspace` (82 lib + 3 cli), all pass.
- Static build (K2 step 7): `rustup target add x86_64-unknown-linux-musl` succeeded;
  `cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl` -> `file` says
  "static-pie linked". README documents both commands.

## K2b - Tolerant readers, per-scan mode, source metadata, re-index - DONE 2026-11-17

A. Tolerant readers (Rust + TS):
- minor_version: first 4 reserved header bytes become `minor_version` (format.rs
  `Header`, TS `header.ts`); `consts::FORMAT_MINOR = 1` written by the builder.
  Major > 1 refused with "this file needs a newer viewer (format N)" (new
  `FormatError::NeedsNewerViewer`); ANY minor accepted. Old files: minor 0.
- TIDX/SCAN record_size: >= known size accepted; records stepped with the stored
  size, first 80/32 bytes decoded (Rust `decode_tidx`/`decode_scans`, TS
  `decodeTidx`/`decodeScans`). Smaller is still an error.
- Unknown directory sections: both readers were already lookup-based; test added
  (XTRA entry appended to a real file; opens fine).
- Unknown tiles: `TileRecord::decode` keeps any kind/encoding; `LcmsFile::read_tile`
  returns the new `ReadError::UnknownTileKind` (per tile; fires for kind not in
  {0,1} OR encoding not in {0,1} — the plan's "encoding not 1" read as "not a
  known encoding"); TS `tileUnknown()` helper; `Selector.select` never draws or
  requests such tiles nor their children. `lcms verify` prints
  `WARNING: N tile(s) of unknown kind/encoding were skipped` and does not fail
  (`verify::unknown_tile_count`).

B. Per-scan mode flags: `ScanRecord.flags` (was the 4-byte padding); builder sets
  bit 0 always, bit 1 for centroid (`StripScan` now carries `mode`);
  `format::scan_mode(rec, file_mode)` (valid flags win; Mixed -> Profile);
  TS `scans.flags: Uint32Array`. Test: both modes in one file, right flag per scan.

C. Source metadata: optional `SRCM` directory section (raw, final tail only, never
  in checkpoint tails — tested). `ScanSource::source_metadata` (default None),
  called once in `finish()`; non-object text skipped, `BuildSummary.srcm_invalid`
  added and `lcms build` warns on stderr. `HeadCapture` (1 MiB cap) in mzml.rs;
  deviation: an extra thin wrapper `MzmlSource<R>` (mzml.rs) carries it because the
  generic `ScanSource for MzmlReader<R>` impl cannot be specialised; its
  `source_metadata` is `{"source_format":"mzML","mzml_header":...}` cut before
  `<spectrumList`. The wasm builder uses `MzmlSource` too (the plan's "if easy":
  one-line swap) so browser and native builds stay byte-identical.
  `lcms build --source-name`; `lcms info` prints `source metadata: mzML, N bytes`
  and `info --source-metadata` dumps the JSON. Viewer: `file.sourceMetadata`,
  Properties shows a Source block (strings cut at 200 + "…") with a Copy all
  button.

D. Re-index: `lcms export-stream` detects `.lcms` by magic; refuses faithful=false
  without `--allow-filtered` and incomplete files (build flag). `ScanReindex`
  (reader.rs) walks the SCAN table with a sliding window of decoded exact tiles
  (sorted by rt_min, added when rt_min <= rt, dropped when rt_max <= rt, binary
  search in each tile's ascending scan list, slices ordered by first m/z);
  new errors name the scan (`ReindexPointsMismatch`, `ReindexMZNotAscending`).
  README gained "Updating old files".
  datasetA (K2b-D): `export-stream testdata/out/datasetA.lcms | build -` took
  11.2 s; `verify --source datasetA mzML` printed structure OK + fidelity OK in
  5.9 s; counts identical (1570 scans, 28,553,453 points, 5177 tiles, 7 roots).

Fixtures rebuilt (J2 commands; SRCM + flags change only sizes):
  tiny 35,446 -> 35,662; small 5,589,417 -> 5,589,633; small_c 166,822 -> 167,039;
  datasetA -> 164,401,039 (+3,973 = SRCM 3,941 + dir entry 32). Tile/root counts
  unchanged. `tiny.lcms.base64.ts` regenerated. Changed stored numbers:
  viewer/e2e/s13.spec.ts `nativeSize 5589417 -> 5589633` (browser build now
  carries SRCM too, byte-compare green). No other stored numbers changed.

Done when:
| Check | Result |
|---|---|
| `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings` | pass |
| `cargo test --workspace` | pass — 95 lib + 5 cli |
| `cargo build -p lcms-core --target wasm32-unknown-unknown`, `npm run wasm` | pass |
| `npm run typecheck`, `npm run lint`, `npm test` | pass — 133 tests |
| `npm run e2e:fast` | first run 47/48 (f1 flaked), f1 solo 6/6, re-run 48/48 |

## K3 - Multi-threaded native conversion - DONE 2026-11-17

- Step 1 `lcms build --timing` (hidden): phase seconds printed to stderr
  (`BuildSummary.timing` measured inside the builder).
  datasetB_noncent (5818 MB mzML), before threading:
  `timing: read 62.82 s, tiles 31.96 s, compress 105.49 s, write 4.26 s` (wall 205.5 s).
- Step 2 `ThreadedSource` (CLI only): reader thread + `sync_channel::<Result<Scan,
  SourceError>>(64)`, `bytes_consumed` in an `Arc<AtomicU64>`; the source's SRCM
  text is handed back through an `Arc<Mutex<Option<String>>>` set by the reader
  thread before the sender drops. `Box<dyn Read>` became `Box<dyn Read + Send>`.
- Step 3 feature `parallel` in lcms-core (optional `rayon` 1.10, `parallel =
  ["dep:rayon"]`); lcms-cli enables it, lcms-wasm does not. `build_node`,
  `write_grid`, `write_exact` and `grid_rows` became methods of a `SliceCtx`
  holding `&BuilderOptions` (the plan's allowed context-struct form); each slice
  builds a `SliceOutput` (DFS-order node drafts with local indices, compressed
  payloads, local root, grid rows); `build_strip` runs them through
  `into_par_iter()` in slice order and merges sequentially, adding `node_base`
  to child indices — same order as before, byte-identical output.
  `lcms build --threads <N>` runs the build in a rayon pool of N threads
  (1 = effectively sequential). Deviation: the boxed-Send source needs
  `impl ScanSource for Box<dyn ScanSource + Send + '_>` in builder.rs.
  Timing note: with slices the tile compression happens inside `build_slice`,
  so `--timing` now counts it under `tiles` (the `compress` counter only sees
  the tail sections).
- Step 4 tests: `cargo test -p lcms-core` 95 pass, `--features parallel` 95
  pass; CLI integration test `thread_count_does_not_change_the_bytes`
  (--threads 1 vs --threads 4, byte compare) pass;
  `cargo build -p lcms-wasm --target wasm32-unknown-unknown` pass.
- Step 5 datasetB_noncent (12 cores available):
  | run | timing (s) | wall |
  |---|---|---|
  | `--threads 1` | read 42.24, tiles 136.52, compress 0.56, write 2.59 | 186.4 s |
  | default     | read 43.66, tiles 57.38,  compress 0.56, write 2.53 | 105.2 s |
  1.77x faster (>= 1.3x required); `cmp` of the two files: byte-identical.
- fmt/clippy/test all pass.

## K4 - raw2scans (Thermo .raw -> scan stream, .NET) - DONE 2026-11-17

- `tools/raw2scans/` (not in the cargo workspace): `raw2scans.csproj` (net8.0,
  Exe, InvariantGlobalization), `nuget.config` (local folder
  `../../RawFileReader/Libs/NetCore/Net8` + nuget.org), `README.md`, `Program.cs`.
  Package refs `ThermoFisher.CommonCore.RawFileReader` + `…Data` 8.0.42; the
  restore found every dependency in the local folder, no extra refs needed.
- Built with the WSL SDK (preference 1): `dotnet publish -c Release -r linux-x64
  --self-contained true -o server-bundle/bin/raw2scans` (SDK 10.0.115 building a
  net8.0 project). `server-bundle/bin/raw2scans/raw2scans` present, `chmod +x`.
- Checks:
  - `raw2scans /nonexistent/missing.raw` -> exit 1, message on stderr, 0 bytes
    on stdout. Pass.
  - `raw2scans datasetC_6h.raw | lcms build -` -> 40.6 s wall.
    raw2scans stderr: `scans 1-32955, MS1 scans 8530` and `wrote 8530 scans`.
    `lcms info`: `scans 8530` (equal), m/z [297.01, 2020.23],
    RT [0.099 s, 6300.27 s] (~105 min gradient), faithful true, mode Profile,
    source metadata thermo-raw 660 bytes (Q Exactive Orbitrap, method file,
    creation_date 2015-12-02T23:57:33Z). Pass.
- Deviations from the plan text (all minor): `FileHeader.CreationDate` is a
  DateTime, written as ISO 8601 (`"O"`); `FileHeader.Revision` is an int and
  `SampleInformation.InjectionVolume` a double, so those META keys are JSON
  numbers, not strings; `raw_file_reader_version` = the assembly version
  `8.0.42.0`; added a null guard after `FileFactory`. Call patterns otherwise as
  in the Thermo example (FileFactory 191, MS order 845/1241, RT 998/1193,
  centroid/segmented 890-920).

## K5 - PHP server stub - DONE 2026-11-17

- `server/`: `api.php` (all actions: list/read/upload/upload_done/convert/status/
  delete, name rule 1.6, X-Lcms-Token on the three write actions, CORS +
  OPTIONS 204, single-range 206/416 handling, 64 KB piece streaming with the
  output-buffer unwinding), `config.php` (as in the plan), `.htaccess` (as in
  the plan), `server.json` (`{"api":"api.php","data":"data/","useApiRead":false}`),
  `README-DEPLOY.md` (nginx equivalents), `tests/api_test.sh`, and empty
  `data/ inbox/ jobs/` (with `.gitkeep` so the bundle shape survives git).
- `server/tests/api_test.sh` runs against `php -S 127.0.0.1:8099` (PHP 8.3.6):
  all 19 checks pass - empty list, whole-file read (cmp), the three Range
  forms (206 + dd compare), bad name 400, upload without token 403, two-piece
  upload reassembles, convert of `testdata/synth/tiny.mzML` reaches
  `state: done` and `lcms verify` passes on the output.
- Deviations: `.gitkeep` files for the three data folders; token compared with
  `hash_equals`; upload over `$MAX_UPLOAD_BYTES` answered 413; the convert name
  check accepts the three suffixes case-insensitively; `delete` also removes
  `.mzid .mzid.gz .mzTab .mztab .csv .tsv .csv.gz .tsv.gz` with the same root
  (as N6; note PLAN_ANNOTATIONS2 also lists these, the plan text omitted
  `.tsv.gz`, added it).

## K6 - Viewer: server links, server file list, convert page - DONE 2026-11-17

- New `viewer/src/server/link.ts`: `ServerConfig`, `parseServerConfig`,
  `nameOk` (the 1.6 rule), `serverReadUrl(cfg, pageHref, name)` (both
  `useApiRead` forms; null for a bad name). Unit-tested in
  `viewer/tests/serverlink.test.ts` (10 checks).
- `viewer/src/main.ts`: `loadServerConfig()` fetches `server.json` (relative to
  the page, `cache: "no-store"`) at boot start; `serverCfg` null = behave
  exactly as before. `?file=NAME`: bad name -> banner; no server.json ->
  banner "This copy of the viewer has no server files."; otherwise
  `showFile(new HttpRangeSource(readUrl), NAME)` then `loadCompanionFromUrl`
  (unless `&ann=`; `?url=` wins). File menu when `serverCfg` is set:
  "Open from server…" (dialog listing `list.files`, name + MB + date, newest
  first, click navigates to `?file=`) and "Copy link to this view"
  (enabled when the file came from `?url=`/`?file=`, copies via
  navigator.clipboard). Deviation: menu items are conditionally appended in
  `fileItems()` rather than hidden flags (menu rebuilds on every open).
- `server/convert.html` + `server/convert.js` (plain JS, no build step): token
  field (sessionStorage), 8 MB upload pieces (409 -> resume from the answer's
  `size`, then `upload_done`), `convert`, `status` poll every 2 s (scans,
  expected scans, elapsed), done -> `./?file=<output basename>` link + copy,
  failed -> log text, plus the full job list from `list`.
- e2e `viewer/e2e/k6.spec.ts` (4 tests, no PHP: page.route serves server.json,
  small.lcms with proper 206 ranges, and the companion): range-only requests
  all <= 4 MB and draw>0; menu item present; without server.json absent;
  companion labels for useApiRead false (`data/small.csv`) and true
  (`api.php?action=read&file=small.csv`). All pass; full fast suite 52/52
  (48 old + 4 new); `npm run build` and `tsc --noEmit` clean.

## K7 - Bundle - DONE 2026-11-17

- `scripts/make-server-bundle.sh`: `npm run build`; copies `viewer/dist` (the
  1.5 layout), every `server/` file except `tests/`, empty
  `data/ inbox/ jobs/` with `.gitkeep`; `bin/lcms` = musl release build if
  present, else normal release; publishes `bin/raw2scans` with `dotnet publish`
  when dotnet exists (else copies `tools/raw2scans/publish/` if present, else
  warns); prints the tree and size. `server-bundle/` is git-ignored.
- `server/README-DEPLOY.md` extended: copy + permissions + `chmod +x`, set
  `$TOKEN`, PHP only needs `exec` allowed (chunked uploads bypass
  upload_max_filesize), the test sequence (list, demo link, 206 range check
  else `"useApiRead": true`), nginx lines, Thermo licence note.
- Bundle built (252 MB; includes the viewer's `public/fixtures` from dist - the
  whole dist is copied as the plan says). Local run `php -S 127.0.0.1:8098 -t
  server-bundle` + curl: `list` lists `small.lcms` (copied into data);
  `read` whole file matches (cmp); `api read` Range 0-63 -> 206, 64 bytes;
  `convert` of `tiny.mzML` -> state `done` (progress file decoded, elapsed
  shown) and `lcms verify` structure OK on `data/tiny.lcms`.
  Static-file range on php -S answers **200** (noted as the plan allows);
  the api path (and `"useApiRead": true`) works.
- Found and fixed: the musl `lcms` binary was stale (K2 vintage, no
  `--source-name`), so the first bundle `convert` failed; `cargo build
  --release -p lcms-cli --target x86_64-unknown-linux-musl` re-run, bundle
  rebuilt, convert then passed. Rebuild musl before packaging.

## Server plan — summary (K0–K8, complete 2026-11-17)

What was built:

- K0 `1174194`: plan committed; Thermo `RawFileReader/` clone, `server-bundle/`
  and `tools/raw2scans/bin|obj` kept out of git.
- K1 `e4d2d78`: scan stream v1 (`scanstream.rs`): header/META/SCAN/END records,
  truncation detection, `ScanSource` over the stream. 13 new tests.
- K2 `7f706d0`: `lcms build -` (stdin), `--format`, `.part` + rename safe
  output, `--progress-file`, `export-stream`; musl static binary; 3 CLI
  integration tests.
- K2b `cae446a`: format minor version + tolerant readers (Rust and TS),
  per-scan mode flags, `SRCM` source-metadata section, `ScanReindex` re-index
  (`export-stream <file>.lcms`), unknown-tile skipping with a warning, viewer
  Properties Source block. Fixtures rebuilt; 13 new tests.
- K3 `070dc23`: CLI reader thread (`ThreadedSource`) + rayon `parallel` feature
  building strip slices in parallel; `--threads`; output byte-identical at any
  thread count; `--timing` hidden flag. datasetB_noncent (5818 MB mzML):
  | run | wall | timing (s) |
  |---|---|---|
  | before K3 | 205.5 | read 62.8, tiles 32.0, compress 105.5, write 4.3 |
  | `--threads 1` | 186.4 | read 42.2, tiles 136.5, compress 0.6, write 2.6 |
  | default (12 cores) | 105.2 | read 43.7, tiles 57.4, compress 0.6, write 2.5 |
  1.77x faster than single-thread (target was 1.3x); `cmp` byte-identical.
- K4 `bfd1d51`: `tools/raw2scans` (.NET 8, Thermo RawFileReader 8.0.42 from the
  local NuGet folder) writes the scan stream; self-contained linux-x64 publish.
  Test with `/mnt/d/mzml/datasetC_6h.raw`: 32955 scans, 8530 MS1 ->
  40.6 s raw2scans+build, `lcms info` scans 8530 (equal), m/z [297.0, 2020.2],
  RT [0.1 s, 6300 s], Q Exactive metadata 660 B.
- K5 `6586c8a`: `server/` PHP stub (`api.php` list/read/upload/upload_done/
  convert/status/delete, name rule, token, single-Range 206/416, detached
  `bash -c 'set -o pipefail'` convert jobs) + `server/tests/api_test.sh`
  (19 checks, all pass, incl. end-to-end convert of tiny.mzML).
- K6 `d117652`: viewer `server.json`/`?file=`/range reads/Open-from-server
  dialog/Copy link; `server/convert.html` chunked upload + job polling;
  10 unit checks + 4 new e2e (52/52 on the fast suite).
- K7 `53d1f7e`: `scripts/make-server-bundle.sh` + README-DEPLOY; the bundle was
  served locally with `php -S` and list/read/convert re-checked (static-file
  Range on php -S answers 200 - documented; the api/`useApiRead:true` path
  answers 206).

Full K8 run: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace` (101 tests) pass; viewer `typecheck`, `lint`,
141 unit tests, `build` pass; `server/tests/api_test.sh` all pass. Full
`npm run e2e`: 62 passed, 1 skipped, 1 failed —
`e2e/f7.spec.ts:169` "a scan's last point joins its ghost across the tile
boundary" @slow. Checked in a worktree of `c7f479d` (N7, before this plan): the
same test fails there identically ("no exact tile with a usable ghost point on
screen": the largest on-screen ghost join came out sub-pixel in this
environment), so it predates the server plan and was not touched here. It is
@slow (not in `e2e:fast`), deterministic on this machine, and looks
environment/canvas-size sensitive.

Checks not run, and why:

- The Windows-SDK fallback for `raw2scans` (plan step 2): not needed, the WSL
  SDK built it directly.
- Apache `.htaccess` rules: no Apache here; verified by reading only. The
  php -S bundle test covers api behaviour, not htaccess.

Needs the user:

- A real web server (Apache/nginx) to deploy `server-bundle/` to, and the
  `$TOKEN` set in `config.php` (uploads/convert are disabled until then).
- A look at `e2e/f7.spec.ts:169` (@slow ghost-join test): fails at N7 as well
  - decide whether to re-tune the camera/zoom in that test or retire it.
- The uncommitted working-tree edits to `viewer/src/camera/input.ts` and
  `viewer/src/ui/menu.ts` are the user's own (touch support, menu overflow);
  they were deliberately left out of every stage commit.
- Remember `cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl`
  before `scripts/make-server-bundle.sh`: a stale musl binary broke the bundle
  convert until it was rebuilt.

