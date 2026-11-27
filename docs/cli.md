# The `lcms` command-line tool

_Audience: users and developers._

`lcms` is the native build of the same builder the viewer runs in the browser
(`crates/lcms-cli`, built on `crates/lcms-core`). Build it with `cargo build --release`; the
binary is `target/release/lcms`.

Every command documents its own options: run `lcms <command> --help`. This page lists the
commands only, so it does not go stale when an option changes.

| Command | What it does |
|---|---|
| `build` | Build a `.lcms` file from an mzML file or a scan stream (`-` = standard input) |
| `info` | Print META, tile counts and compression ratio |
| `verify` | Check structure, and fidelity when `--source` is given |
| `gen-mzml` | Generate a synthetic mzML file |
| `dump-tile` | Dump a tile's record and first values |
| `export-stream` | Write an mzML or `.lcms` file back out as a scan stream (default: stdout); from a `.lcms` this re-indexes the file from itself |

(Source: `lcms --help`, from the clap definitions in `crates/lcms-cli/src/main.rs`.)

The scan-stream format that `build -` reads and `export-stream` writes is specified in
`PLAN.md` Part B; see [format.md](format.md).
