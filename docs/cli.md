# The `lcms` command-line tool

_Audience: users and developers._

`lcms` is the native build of the same builder the viewer runs in the browser
(`crates/lcms-cli`, built on `crates/lcms-core`). Build it with `cargo build --release`; the
binary is `target/release/lcms`.

Released Windows and Linux builds are published as `lcms-v<version>` GitHub releases (see the
README, "Converter releases").

Every command documents its own options: run `lcms <command> --help`. This page lists the
commands only, so it does not go stale when an option changes.

| Command | What it does |
|---|---|
| `build` | Build a `.lcms` file from an mzML file, a Bruker timsTOF `.d` folder, or a scan stream (`-` = standard input) |
| `info` | Print META, tile counts, compression ratio, and (when present) MS2 and ion-mobility summaries |
| `verify` | Check structure (including MS2 and mobility sections), and fidelity when `--source` is given |
| `gen-mzml` | Generate a synthetic mzML file |
| `synth-mobility` | Build a deterministic synthetic `.lcms` file with ion-mobility sections (`MOBX`/`MOIM`) |
| `dump-tile` | Dump a tile's record and first values |
| `export-stream` | Write an mzML or `.lcms` file back out as a scan stream (default: stdout); from a `.lcms` this re-indexes the file from itself |

(Source: `lcms --help`, from the clap definitions in `crates/lcms-cli/src/main.rs`.)

### Bruker timsTOF `.d` input

Passing a `.d` directory (containing `analysis.tdf` and `analysis.tdf_bin`) to `lcms build`
converts every MS1 frame into a profile scan summed over ion mobility and—unless `--mobility off`
is passed—also stores each MS1 frame's mobility scans in a compressed block indexed by `MOBX`
(see [user/mobility-view.md](user/mobility-view.md) and
[`plans/PLAN_MOBILITY.md`](../plans/PLAN_MOBILITY.md)). MS2 frames are counted and reported on
standard error (`timsTOF: <n> MS1 frames converted, <m> MS2 frames skipped (not converted)`).
On files with mobility sections, `lcms info` prints:

```
mobility: <frames> frames × <scans> scans, 1/K0 <min>–<max>, <points> points, <bytes> bytes in blocks
```

The scan-stream format that `build -` reads and `export-stream` writes is specified in
`PLAN.md` Part B; see [format.md](format.md).
