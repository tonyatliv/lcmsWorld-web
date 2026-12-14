# Architecture

_Audience: developers._

One page, one diagram. It names the parts of the pipeline and the files that hold them. The
`.lcms` byte layout is **not** described here — see [`format.md`](format.md) and
`PLAN.md` Part B.

## Data flow

```
   mzML file              Bruker .d folder               vendor raw files
        |                        |                             |
        |                        +-- crates/lcms-tims ---------+-- tools/raw2scans (.NET) --+
        |                                  |                                                |
        +-- scan stream --+                | (native CLI only)                              |
                          v                v                                                v
   input plugins (viewer/src/plugins)  ->  produce a scan stream ---------------------------+
                                                          |
                                                          v
                                           lcms-core builder (crates/lcms-core)
                                                          |
                              +----------------------------+-----------------------------+
                              |                                                        |
                  native CLI: lcms-cli (lcms build ...)        in-browser: lcms-wasm
                              |                                (built to viewer/src/wasm-pkg
                              |                                 by `npm run wasm`)
                              v                                                        v
                                  the .lcms file  <------------------------------------
                              |
              reader: viewer/src/io (ByteSource - HTTP Range, OPFS, or api.php)
                              |
              workers: indexWorker (TIDX/SCAN), tileWorker (grid/exact tiles, MS2 blocks),
                       mobilityWorker (MOBX frame fetch, slab sum, exact instances)
                              |
                       tile cache (viewer/src/tiles) & mobility view (viewer/src/app/mobility.ts)
                              |
                       renderers (viewer/src/render)
```

## The crates

- **`crates/lcms-core`** — the streaming mzML reader, the LOD builder and the `.lcms`
  writer/reader. It builds for both native targets and `wasm32-unknown-unknown`. Modules:
  `mzml` (reader), `scanstream` (scan-stream reader), `builder`, `format` (file read/write,
  including `format/mobility.rs`), `reader`/`verify` (open + checks), `pack` (column codecs),
  `synth` and `synth_mobility` (synthetic test data), `consts` (see `crates/lcms-core/src/lib.rs`).
- **`crates/lcms-tims`** — native-only Bruker timsTOF `.d` (`analysis.tdf` / `analysis.tdf_bin`)
  reader built on `timsrust` (`crates/lcms-tims/src/`). Produces summed profile MS1 scans plus
  per-frame mobility blocks for the `lcms-core` builder. `lcms-core` and `lcms-wasm` never
  depend on it.
- **`crates/lcms-cli`** — the native command-line tool (`lcms build|info|ids|values|verify|synth-mobility`;
  see [`cli.md`](cli.md)).
- **`crates/lcms-wasm`** — a thin `wasm-bindgen` wrapper around the core builder
  (`crates/lcms-wasm/src/lib.rs`).

## The wasm boundary

`crates/lcms-wasm` exposes a `WasmBuild` object: JavaScript supplies the mzML bytes through a
`read(offset, len)` callback and receives the `.lcms` bytes through `write(offset, bytes)`.
Byte offsets cross the boundary as `f64`, so inputs and outputs beyond 4 GB work
(`crates/lcms-wasm/src/lib.rs`). `wasm-pack build` produces `viewer/src/wasm-pkg/`; run it with
`npm run wasm` in `viewer/` (see the `wasm` script in `viewer/package.json`). `wasm-pkg` is
build output and is git-ignored.

## The viewer workers

Four web workers, in `viewer/src/workers/` (sharing HTTP Range / Blob reads via `readRange.ts`):

- **`buildWorker.ts`** — mzML → `.lcms` in the browser (S13/F12). Reads the dropped file in 8 MB
  slices, drives `WasmBuild` one time-slice at a time, writes the OPFS file through a sync access
  handle, checkpoints after strips, and serves random reads over `MessagePort`s so the viewer
  renders while the file builds.
- **`indexWorker.ts`** — off-thread inflate + decode of a large `TIDX` / `SCAN` section at open,
  so a file with millions of tiles does not freeze the page.
- **`tileWorker.ts`** — fetches and decodes grid/exact tile payloads and MS2 peak blocks; never
  throws at message level, errors are posted back with the request id.
- **`mobilityWorker.ts`** — fetches, inflates and decodes `MOBX` mobility blocks into an LRU
  frame cache, sums neighbouring frames and mobility-scan slabs (`viewer/src/mobility/`), builds
  `ExactRenderer` instance arrays for `viewer/src/app/mobility.ts`, and prefetches neighbouring
  frames.

## How the server fits

The reference server is a small PHP stub under `server/`: `api.php` answers the JSON API
(file list, convert, read), `config.php` holds settings, and `convert.html` / `convert.js` are
the in-page conversion page that posts a raw file to the server and links the built `.lcms`.
Raw uploads land in `server/inbox`, builds in `server/jobs`, and served data in `server/data`.
See `server/README-DEPLOY.md` for deployment. The viewer can read served files either directly
by HTTP Range or through `api.php` (see [`reference/server-json.md`](reference/server-json.md)).
