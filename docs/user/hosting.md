# Hosting the viewer

_Audience: users and administrators who serve the viewer themselves._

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

With the PHP server bundle (upload, conversion, `?file=` links) see [../deploy.md](../deploy.md).
