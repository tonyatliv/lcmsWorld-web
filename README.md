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
