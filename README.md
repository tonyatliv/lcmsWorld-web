# lcmsWorld Web

A browser-based 3D viewer (m/z × retention time × intensity) for LC/MS data, the successor to
the C++ lcmsWorld viewer. `PLAN.md` is the single source of truth; stage history is in
`PROGRESS.md` (older entries in `archive/`), design decisions in `DECISIONS.md`, and the
finished plan documents in `plans/`.

Setting up a computer for the first time: see [SETUP.md](SETUP.md).
Documentation (user, developer, deployment guides): see [docs/README.md](docs/README.md).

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

See [docs/user/annotations.md](docs/user/annotations.md).

### Checks every stage must pass

```bash
cargo fmt --check
cargo clippy --workspace -- -D warnings
cargo test --workspace
cargo doc --workspace --no-deps   # must print no warnings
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

See [docs/user/hosting.md](docs/user/hosting.md).

## Licence

GNU Affero General Public License v3.0 (`AGPL-3.0-only`), the licence of the original
lcmsWorld this viewer is ported from. See [LICENSE](LICENSE).
