# lcmsWorld Web — progress

| Stage | Status | Date | Notes |
|---|---|---|---|
| S0 Environment and scaffold | done | 2026-11-12 | All checks pass; see details below |
| S1 Format module | done | 2026-11-12 | 20 tests; offsets reviewed against B4; see details below |
| S2 Streaming mzML reader | done | 2026-11-12 | 13 tests; MS2 skip verified; see details below |
| S3 Synthetic data | done | 2026-11-12 | 6 tests; round-trip for all 16 write options; see details below |
| S4 Builder | done | 2026-11-12 | 11 tests; every verify invariant checked on decoded output; see details below |
| S5 Reader, verifier, CLI | done | 2026-11-12 | 21 tests; all 4 real files build + verify, peak RSS 154 MB on the 5.8 GB file; see details below |
| S6 Viewer foundation | done | 2026-11-12 | 9 vitest; META shown via ?url= and file/drop in real Chromium; range 206 |
| S7 WebGL, camera, ground | done | 2026-11-12 | 24 vitest + 1 Playwright e2e; rectangle, 4 controls, resize all verified |
| S8 Grid tile rendering | done | 2026-11-12 | 28 vitest + 3 Playwright e2e; >10% non-bg pixels; 7 uniforms repaint; 0 gap px across 5-root seam lines |
| S9 Streaming + LOD + memory | done | 2026-11-12 | 35 vitest + 6 e2e + 5-min flight: heap flat 19.6MB (0.0% growth) on datasetA |
| S10 Exact tiles as blocks | in review | 2026-11-12 | 35 vitest + 9 e2e; GL_INVALID 17->0; sticks+profile strips render; frame timing needs supervisor GPU |

## S0 — Environment and scaffold (2026-11-12)

Machine: WSL2 Ubuntu, working copy `~/dev/lcmsworld-web` (under `$HOME`, not `/mnt`).
`LCMS_DROPBOX` = default `/mnt/d/Dropbox/lcmsworld` (found).
`LCMS_TESTDATA` = default `/mnt/d/mzml` (found, 4 files). `LCMS_CPP_SRC` = default (found).

Tool versions: rustc 1.99.1, cargo 1.99.1, wasm-pack 0.15.1 (Linux-native), node v20.19.6
(Linux-native, `~/.local/node`), npm 10.8.2, git 2.43.0.

"Done when" results:

| Check | Result |
|---|---|
| `bash "$LCMS_DROPBOX/lcmsworld-web/scripts/setup-machine.sh"` from the seed folder | pass — exit 0 |
| `rustc --version`, `wasm-pack --version`, `node --version` ≥ 20 | pass — 1.99.1 / 0.15.1 / v20.19.6 |
| `cargo build --workspace` | pass (also `-p lcms-core --target wasm32-unknown-unknown`) |
| `cargo test --workspace` | pass (0 tests yet) |
| `cargo fmt --check`, `cargo clippy -- -D warnings` | pass |
| `cd viewer && npm run typecheck && npm run build` | pass |
| `npm run lint`, `npm test` | pass |
| `npm run wasm` (not in S0 checks, verified anyway) | pass |
| `git status` shows no ignored build output | pass |
| Working copy under `$HOME` (`pwd` not `/mnt/`) | pass |
| Bare repo `$LCMS_DROPBOX/lcmsworld-web.git` + remote `dropbox` + `save-to-dropbox.sh` | pass — created, `main` pushed, script exit 0 |
| Fresh clone `git clone "$LCMS_DROPBOX/lcmsworld-web.git" /tmp/clonecheck` + `cargo build --workspace` | pass |
| Dropbox mirror is source only (no target/node_modules/.git) | pass |
| `README.md` build-and-run section linking `SETUP.md` | pass |

Commands run: as in the table above; output checked at each step.

Deviations / notes for later stages:
- The Vite vanilla-ts template (create-vite 9.3.4) pins TypeScript ~7.0.2, but
  typescript-eslint 8.x requires TypeScript < 6.1, so the project pins TypeScript 5.9.3
  (see DECISIONS.md). Template demo code (counter.ts, style.css, assets) was replaced with a
  minimal `main.ts`/`index.html`; `tests/smoke.test.ts` was added so `npm test` is meaningful.
- ESLint 10 requires `@eslint/js` as an explicit dev dependency.
- `crates/lcms-wasm` carries a `wasm-bindgen` dependency (allowed in B2, wasm only) so that
  `npm run wasm` works from S0 onward; verified: it produces `viewer/src/wasm-pkg/` with
  `lcms_wasm.js` / `lcms_wasm_bg.wasm`.
- Playwright browsers are NOT installed yet (`npx playwright install --with-deps chromium`
  runs automatically next time `scripts/setup-machine.sh` is executed in the working copy).
  `npm run e2e` therefore has no browser: not run in S0.
- `npm audit` shows 0 vulnerabilities in production deps; 10 moderate in dev tooling
  (vite/vitest chain) — left as-is, dev-only.
- npm installs must be done with the package.json present and verified afterwards: this npm
  (10.8.2) once pruned previously-installed packages from node_modules; deps are now in
  `package.json` + `package-lock.json` and `npm ci` reproduces them.

## S1 — Format module (2026-11-12)

`crates/lcms-core/src/format.rs` + `src/consts.rs`. Deps added to lcms-core: flate2 (default
pure-Rust backend), serde+derive, serde_json, thiserror (all B2).

"Done when" results:

| Check | Result |
|---|---|
| `cargo test -p lcms-core format` with ≥ 12 tests | pass — 20 tests |
| Supervisor offset/type review of format.rs vs B4 tables | pass — every field of Header (9+reserved), DirEntry, TIDX record (80B), SCAN record (32B), grid and exact payloads verified byte-by-byte against B4 |
| `grep -n "unwrap()\|expect(" crates/lcms-core/src/format.rs` outside tests | pass — none before the `#[cfg(test)] mod tests` (line 808) |
| `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test --workspace` | pass |
| `cargo build -p lcms-core --target wasm32-unknown-unknown` | pass |

Bug found by tests while writing: TileRecord::decode initially skipped the 2 reserved bytes
at offset 30, misaligning every f64 after it. Fixed and covered by the u64 offset + f64
values in `tidx_round_trip`.

Notes for later stages:
- zlib streams carry a standard zlib header (0x78 …, level 4) readable by `fflate.unzlibSync`.
- `decode_tidx` returns `(root_count, records)`; `tile_count` is `records.len()`.
- Exact-tile scan-record block is zero-padded to a multiple of 8 (measured from payload
  start); decoder requires zero padding and no trailing bytes.
- Decoders validate counts, sizes, enum bytes (kind/encoding), ascending scan ids and point
  ranges; any truncation returns an error, never panics (tested by truncating every sample
  at every byte).

## S2 — Streaming mzML reader (2026-11-12)

`crates/lcms-core/src/mzml.rs`. Deps added: quick-xml 0.42 (note: string-based API, not
byte-based as in older 0.3x), base64 0.23.

"Done when" results:

| Check | Result |
|---|---|
| `cargo test -p lcms-core mzml` with ≥ 10 tests covering every S2 step-3 bullet | pass — 13 tests: 64-bit+zlib, 32-bit uncompressed, MS1/MS2 mix (MS2 binary left undecoded: its base64 is deliberately corrupt in the test), minutes vs seconds vs missing unit, param groups (spectrum-level and array-level), Numpress error, length-mismatch error, empty spectrum, plus unsorted-mz warning, missing-RT error, malformed array, truncated XML, MS2-only file |
| `cargo build -p lcms-core --target wasm32-unknown-unknown` | pass |
| Code read: MS2 skipped without decoding | pass — `SpectrumState::accumulating()` gates base64 accumulation, `finish_array` returns before decoding when level is known and != 1 |
| Code read: no whole-input reads | pass — quick-xml streaming over a 1 MB BufReader; per-array base64 is the largest buffer; nothing calls `read_to_end` on the input |
| fmt / clippy -D warnings / tests workspace | pass — 33 tests total |

Notes for later stages:
- API: `MzmlReader::new(impl Read)`, `next_scan() -> Result<Option<Scan>>`,
  `bytes_consumed() -> u64` (`Reader::buffer_position`), pub field `warnings`.
- `Scan.mz` is guaranteed ascending (sorts with a warning otherwise).
- Spectrum indices count every `<spectrum>` in file order, MS2 included.
- quick-xml 0.42 details: event names and attributes are `&str`/`Cow<str>`; `position()` is
  gone (`buffer_position()`); `std::io::Position` is still unstable so the buffered reader's
  position is not used.

## S3 — Synthetic data generator (2026-11-12)

`crates/lcms-core/src/synth.rs`. No new dependencies (xorshift64 PRNG implemented in place).

"Done when" results:

| Check | Result |
|---|---|
| `write_mzml` → `MzmlReader` returns identical scans for every option combination | pass — `round_trip_all_option_combinations` covers 2 × 2 × 2 × 2 (32/64-bit, zlib, indexed, minutes/seconds); m/z bit-exact (for 32-bit the expected value is the f32 rounding the writer necessarily applies), intensity bit-exact, RT within 1e-9 s |
| Same seed gives byte-identical output on two runs | pass — `same_seed_gives_byte_identical_output` (tiny and small presets) |
| fmt / clippy / full workspace tests | pass — 39 tests total |

Deviation from the plan text: `generate` returns `Vec<SynthScan>` (with an `ms_level` field)
rather than `Vec<Scan>`, because interleaved MS2 spectra must be representable and
`mzml::Scan` is MS1-only by definition. `write_mzml` writes them in order, so MS1 scans get
the right `spectrum_index`. Noted for the supervisor.

Presets: `tiny` (20 scans, ~1-2k points, no MS2), `small` (300 profile scans ~1M points,
±30 % jitter, MS2 every 25 scans), `big(target_mb)` (profile, mz 100-1000, ~45k points/scan).
Ground-truth `features()` list is fixed; `features_are_visible_at_their_ground_truth_positions`
checks peak heights at the feature (m/z, RT) positions and that the run tail is baseline.

## S4 — Builder (2026-11-12)

`crates/lcms-core/src/builder.rs` (~700 lines + tests). No new dependencies.

API: `build(source: &mut dyn ScanSource, sink: &mut dyn Sink, options: &BuilderOptions, progress: &mut dyn FnMut(u64, u64)) -> Result<BuildSummary, BuildError>`.
`ScanSource` is implemented for `MzmlReader`; `Sink` has `FileSink` (native only, seekable
tail-first layout) and `VecSink` (tests). `BuilderOptions` carries `min_intensity` and
overridable B5 constants (`strip_max_points/scans`, `leaf_max_points`, `root_max`,
`root_fanout`, `grid_w/h`, `max_depth`, `split_time/spectrum` fanouts).

Functions: ingest loop (B5 step 1–2), `build_strip`, `build_node` (recursion + split, B5 step 3),
`write_grid` (reduce, step 4), `write_exact`, `grid_rows`, `merge_roots` (pyramid, step 5),
`finish` (tail + directory + header, step 6), `gap_mz` (B6).

"Done when" results:

| Check | Result |
|---|---|
| `cargo test -p lcms-core builder` | pass — 11 tests |
| tiny/small synthetic → decodes; flags = 1; file_length correct | pass — `decode_file` asserts magic/version/flags/file_length and re-parses directory, META, TIDX, SCAN |
| every structural invariant of S5 `verify` holds | pass — `check_invariants`: sections and payloads disjoint and in-file; SCAN rt strictly increasing, `rt_end` = next rt, final-rt_end rule, sum(n_points) = META point_count; roots' n_points sum = point_count; grid payload matches record w/h and cell max = `max_intensity`; exact payload: child_count 0, scan ids ascending, mz ascending per scan, points inside bbox, rt_min/rt_max match first/last scan bounds; children contiguous, after parent (BFS order), inside parent bbox, level+1, parent max_intensity = max of children, parent n_points = sum of children |
| forced small constants → tree depth ≥ 3, root pyramid ≥ 2 levels | pass — `small_build_with_tiny_constants_deepens_the_tree_and_pyramid` (leaf_max 512, strip 8 scans, root_max 2, fanout 2): `max_level >= 3`, top roots all level 0 with ≥ 2 children whose children are strip-root grids |
| single-scan file | pass — one scan, one exact root, `rt_end = rt + 1.0` |
| strip root is an exact tile | pass — `strip_root_can_be_an_exact_tile` (strip 2 scans, leaf 8192): strip roots exact, pyramid parent is a grid computed from exact roots' points |
| all-empty scans → `NoMs1Data` | pass |
| RT not increasing → `NotSequential { spectrum_index }` | pass |
| `cargo build -p lcms-core --target wasm32-unknown-unknown` | pass |
| Supervisor line-read against B5 | pending supervisor (A5 rule 3 self-check done: split rule half-open with epsilon-inclusive root hi; row grouping `(total*g)/h` .. `(total*(g+1))/h` with midpoint row_rt; strip-boundary `rt_end` = next scan's rt, final-scan rule rt+(rt−prev rt); append-only: only the header at offset 0 is ever rewritten) |
| fmt / clippy -D warnings / full workspace tests | pass — 50 tests total |

Deviations / notes for later stages:
- Function names differ slightly from the plan's list: `build_node` covers `split_node`,
  `write_grid` covers `reduce_grid`, `partition_scans` is the ingest loop. Behaviour is B5.
- Root m/z range gets `+1e-9 * span` epsilon on `mz_max` so the final point of the widest
  strip is strictly inside the root (half-open rule, B4).
- `grid_rows` recomputes a strip root's grid rows from its scans so the root pyramid can
  merge exact-root strips too (exact strip roots have no stored grid payload).
- `min_intensity` filtering happens at ingest: points below it never enter strips, tiles or
  the SCAN table (SCAN `n_points` is the filtered count); `faithful` flag is stored false.
- Extra tests beyond the plan: deterministic re-build byte-identical; progress callback
  once per strip with monotone scans_done; 1000-scan table; centroid build (`gap_mz = 0`).

## S5 — Reader, verifier and CLI (2026-11-12)

`crates/lcms-core/src/reader.rs` (ByteSource/FileSource/MemSource, LcmsFile::open, read_tile),
`crates/lcms-core/src/verify.rs` (structure: collected problems; fidelity: per-scan
count + order-sensitive hash with wrapping u64 addition), `crates/lcms-cli/src/main.rs`
(`lcms build|info|verify|gen-mzml|dump-tile`, clap 4.6.7 + anyhow — B2-allowed, cli only).
New deps: clap (derive), anyhow (lcms-cli only).

Bug found and fixed (from S2, only visible on large inputs): the mzML reader passed a reused
event buffer to quick-xml `read_event_into`, but 0.42 does *not* clear it — the buffer grew
with the whole document (2.1 GB RSS on the 2 GB synthetic file, ~12 B per point). Fixed in
`next_scan_buf` by clearing per event. A live-byte-counting global allocator in the CLI and a
standalone reader test localized it; both were removed after the fix. The reader now runs in
constant memory (verified: live bytes stay ~1 MB across a 2 GB file).

"Done when" results (all commands run; times on WSL ext4, Ryzen):

| Check | Result |
|---|---|
| `lcms gen-mzml --preset small` → `build` → `verify --source` | exit 0, 300/300 scans matched, structure OK |
| same with `--centroid` | exit 0 (single exact root, 15,683 points) |
| same with `--f32 --no-zlib` | exit 0, 300/300 matched |
| corrupt one byte mid-file → `verify` | exit 1 ("compressed data is invalid"; unit tests also cover tail-section tampering) |
| `gen-mzml --preset big --mb 1000` then build | mzML 2055 MB (mb targets decoded point bytes; text ≈ 2×), build 61.8 s → 34.1 MB/s, **peak RSS 154 MB** (< 1 GB), 245,361,129 points, 179,160 tiles, output 1166 MB, verify exit 0 |
| all four `$LCMS_TESTDATA` files build + verify --source | all exit 0 — table below |
| grep `as u32`/`as usize` review | all offsets u64 end-to-end; the u32 casts are format-mandated fields only (n_points, tile/scan indices, payload lengths ≤ ~200 KB). **Open question for supervisor:** B4's u32 `n_points` caps a tile's subtree at 4.29e9 points; the 5.8 GB file peaks at 538e6 — ~8× headroom |

| file | MB | time | MB/s | peak RSS | output MB | tiles (grid/exact) | scans | points |
|---|---|---|---|---|---|---|---|---|
| test.mzml | 41.5 | 0.69 s | 60.4 | 17 MB | 7.9 | 648 (40/608) | 4,096 | 1,383,585 |
| datasetA_profile | 340.7 | 12.2 s | 27.9 | 88 MB | 177.3 | 6,405 (400/6,005) | 1,570 | 28,553,453 |
| datasetB …_centroid | 2710.2 | 39.2 s | 69.2 | 27 MB | 283.8 | 10,857 (689/10,168) | 21,814 | 37,586,335 |
| datasetB …_noncent | 5818.2 | 176.0 s | 33.1 | 154 MB | 2565.1 | 183,788 (11,509/172,279) | 21,814 | 538,183,754 |

The noncent (5.8 GB) file initially failed verify with "m/z not ascending": real profile
spectra contain *duplicated* m/z values. Reduced fixture (`verify::fixture_tests::
duplicated_mz_survives_build_and_verify`) reproduces it; fix = verify now requires only
non-decreasing m/z (matching the reader's sort guarantee). Decision recorded in
DECISIONS.md. Verify on that file: structure OK (183,788 tiles), fidelity 21,814/21,814,
peak RSS 35 MB.

fmt / clippy -D warnings / tests: pass — 59 tests total (5 reader, 5 verify incl. fixture,
plus earlier). `cargo build -p lcms-core --target wasm32-unknown-unknown` passes
(reader FileSource is native-only; MemSource works on wasm).

Notes for later stages:
- `lcms build` prints progress (MB, scans, MB/s) to stderr once per ≥1 s; summary to stdout.
- verify structure decodes every payload through `LcmsFile::read_tile` (streaming).
- fidelity hash: `mz_bits.rotate_left(11) * 0x9E3779B97F4A7C15 ^ int_bits.rotl(29)`, summed
  per scan with wrapping add (S5 spec).
- MS2-heavy files: spectrum_index skips confirmed on datasetA (1,570 MS1 of 3,140 spectra).

## S6 — Viewer foundation (2026-11-12)

`viewer/src/io/ByteSource.ts` (interface + `HttpRangeSource` (throws on 200 instead of 206)
+ `BlobSource`), `viewer/src/format/` (`header.ts`, `dir.ts`, `meta.ts`, `tidx.ts` and
`scans.ts` decode into struct-of-arrays typed arrays, `payloads.ts` grid/exact, `open.ts`
glue with fflate `unzlibSync`), `viewer/src/tiles/TileTree.ts` (bbox/kind/children/level),
`main.ts` (?url=, file input, drag-and-drop → META text on the page).
Playwright's chromium (B2 `@playwright/test`) installed via `npx playwright install chromium
--with-deps` — available for all later stages now.

Fixture: `testdata/synth/tiny.lcms` (34 KB, tiny preset: 1 exact root, 20 scans, 7,676
points) copied to `viewer/tests/fixtures/tiny.lcms` (committed) and
`viewer/public/fixtures/tiny.lcms`. The vitest reads it through a generated
`tiny.lcms.base64.ts` module (vitest runs without Node type declarations; the base64 module
is regenerated with the command in its header comment).

"Done when" results:

| Check | Result |
|---|---|
| `npm test` | pass — 9 tests: fixture header/dir/META/TIDX/SCAN; totals match META (root n_points sum = point_count, SCAN n_points sum = point_count); tile 0's first 20 (m/z, intensity) equal `lcms dump-tile … 0` output embedded in the test (`Math.fround` equality); SCAN rt_end chain; TileTree accessors; hand-built grid payload decode + truncation error; exact-payload range error; HttpRangeSource throws "range requests" on status 200 and sends `Range: bytes=0-63` |
| `npm run typecheck` | pass |
| `npm run dev` + Chromium loads `/?url=/fixtures/tiny.lcms` | pass — META rendered (points: 7676, m/z [100,300], RT [0,1200]); verified headless via Playwright (script removed after use) |
| drop/file-input of `small.lcms` | pass — setInputFiles("#file") on dev page shows `small.lcms … tiles 273 … points 957228` |
| `curl -r 0-63 …/fixtures/tiny.lcms` | pass — prints 206 |
| `npm run build` | pass |
| Rust workspace fmt/clippy/tests | pass — 59 tests (S6 touched viewer only) |

Notes:
- TS decoders reject the same malformed inputs as Rust S1 on the paths tested (bad magic,
  bad version, bad record_size, counts vs length, exact range overflow); exact-payload zero
  padding is *skipped*, not validated (Rust validates) — revisit if strictness matters.
- u64 file offsets live in `Number`/`Float64Array` (< 2^53 bytes — fine; the 5.8 GB file is
  2^32.5).

## S7 — WebGL context, camera, ground (2026-11-12)

`viewer/src/render/gl.ts` (createWebGL2 antialias, compile/link helpers throwing with the
shader log, context lost/restored handled in main), `viewer/src/camera/OrbitCamera.ts`
(target-relative world; spherical eye; 45° FOV, near = d/100, far = d·100, elevation
clamped 2°–89°, `rayToGround` via inverse viewProj), `viewer/src/camera/input.ts`
(left-drag rotate, right-drag pan over ground, multiplicative wheel zoom, dblclick re-aim,
arrows + W/S, context menu disabled), `viewer/src/coords.ts` (B7 transforms pure functions),
`main.ts` (ground rect fill + outline at y=0, `requestRender()` flag — renders only on
change; dpr-aware resize), `playwright.config.ts` + `e2e/s7.spec.ts`.
`window.lcmsState` exposed for e2e/debug.

"Done when" results:

| Check | Result |
|---|---|
| vitest coords.ts | pass — stretchScale mapping/monotonicity; data↔world round trips for sliders −10..7; kx·span = 16/9, kz·span = 1 (B7's kz normalises the RT span to a *total* of 1.0, so ground z spans ±0.5 while x spans ±8/9); clampTarget |
| vitest camera | pass — target projects to exact pixel centre; centre ray hits world origin; elevation/distance clamps; multiplicative zoom; projection matrix encodes cot(22.5°) and near/far = d/100, d·100; eye spherical; VP invertible |
| Playwright: rectangle visible | pass — canvas screenshot has ≥ 3 distinct colours (background / fill / outline) |
| Playwright: four controls | pass — wheel, left drag, right drag (target moves, stays clamped in bbox), dblclick (target moves to ground point under cursor); arrows change target.mz; W shrinks distance; each control changes the canvas pixel hash |
| Playwright: resize keeps aspect | pass — after viewport change canvas.width/height ratio matches client ratio (±0.05) and output size changes |
| `npm test` (vitest 24), `npm run typecheck`, `npm run lint`, `npm run build` | pass |
| Rust fmt/clippy/tests | pass (S7 touched viewer only) |

Decisions recorded (DECISIONS.md): multiplicative wheel zoom per plan (C++ dragZoom is
distance-proportional); web distance clamp 0.2..100 world units replaces C++ MIN/MAX_DISTANCE
(different world normalisation); rotate sensitivity 0.006 rad/px in place of
`Globals::mouseSpeed` (user-speed slider deferred to the UI stage).

## S8 — Grid tile rendering on the GPU (2026-11-12)

`viewer/src/render/GridRenderer.ts`: R32F 2D array texture (128x64xL, L = min(2048,
MAX_ARRAY_TEXTURE_LAYERS)) + R32F row_rt texture (64xL), layer free-list, `upload()`
rewrites the whole 128x64 plane (zeros beyond h, no stale data), shared 128x64 mesh +
skirt ring (perimeter duplicates at y=0, walls between). Vertex shader exactly per B7
(clamp col/row to uSize-1; edge-column x snapping so neighbours meet; z from row_rt with
row 0 -> 0 and row h-1 -> tile extent; skirt y=0; height = t(I*gain/intensity_max, clampN,
mode) * 0.35 * sy). Fragment: flat normal from dFdx/dFdy, ramp(coord) from a generated
256x1 RGBA8 texture (dark blue->cyan->green->yellow->red->white), light = 0.45 ambient +
0.55*diffuse with the flatLighting switch. Per-tile uniforms computed in doubles in
main.ts. Temporary S8 loading: grid roots loaded on the main thread at open (datasetA
loads via range requests only — headers + tidx + 5 root payloads).
`window.lcmsUi` is a Proxy that calls requestRender() on any set.

"Done when" results:

| Check | Result |
|---|---|
| small.lcms recognisable landscape vs generator features | **supervisor review** — screenshots at `testdata/out/s8_small_default.png` and `s8_small_gain.png` (sy=4); terrain bbox pixel [284..678]x[125..343] of 984x490 sits inside the ground rect |
| console uniforms repaint with no tile reload | pass — gain/clampN/mode/sx/sz/sy/flatLighting all change the canvas (non-bg fraction 0.108 -> 0.112/0.125/0.353/0.959/1.000), `gridDraw.length` unchanged; Playwright asserts this |
| no visible ground gaps between adjacent root tiles | pass (automated) — top-down view of datasetA (5 roots): 0 background-coloured pixels strictly inside the silhouette along full-centre row AND column scanlines |
| Playwright canvas not blank (>5% non-bg) | pass — small.lcms 10.8% non-bg |
| vitest 28, typecheck, lint, build, e2e 3 | pass |

Notes: cull face disabled (skirt winding ambiguity, negligible fill cost at 8k verts);
vitest.config.ts added to keep e2e/*.spec.ts out of vitest (Playwright owns them);
e2e fixtures public/fixtures/{small,datasetA}.lcms are gitignored dev copies (tests skip
if absent, tiny.lcms stays the committed fixture).

## S9 — Streaming, LOD selection, memory (2026-11-12)

`viewer/src/workers/tileWorker.ts` (range fetch + zlib + decode off-thread; grid tiles
returned as padded 128x64 planes; exact tiles additionally get the 16 B/point instance
buffer `(dmz, intensity, rt0, rt1)` + trailing dummy rt0=-1; errors posted, never thrown),
`viewer/src/tiles/Loader.ts` (3 workers, priority queue rebuilt per frame, unwanted
in-flight aborted, 6 max in flight, retry once then failed-for-10s, worker-idle accounting),
`viewer/src/tiles/Selector.ts` (pure B7 visit: frustum boxes incl. max height, ground-rect
screen size with behind-camera -> Infinity, 1500/detail threshold, parent drawn until all
children resident), `viewer/src/tiles/Cache.ts` (pinned roots, budgets = layers / 256 MB
exact vertex buffers, evict least-recently-drawn childless non-roots to 90 %), status line
in index.html, main.ts frame pipeline (select -> mark -> evict -> sync loader -> draw
resident grid; exact resident-but-until-S10 invisible; continuous frames while loading).

Two real bugs found and fixed by the checks:
1. row_rt texture rows were uploaded at x=layer (wrong axis; masked in S8 by similar tiles)
   — now written as the (0..63, y=layer) row the shader samples.
2. Loader: cancelling an in-flight request removed it from `inflight`, so its worker reply
   never returned the worker to idle -> pool deadlock after a few camera moves. Cancel now
   keeps the entry until the reply drops it.
Format semantics pinned down (see DECISIONS): exact-payload `scan_id` is the ingestion
ordinal = index into the SCAN section; `spectrum_index` in SCAN records is the mzML id.

"Done when" results:

| Check | Result |
|---|---|
| zoom on small.lcms: detail increases, no holes/flicker | pass (automated: resident+draw grow, queue drains to 0 in <10s, parents stay until children resident); *visual* confirmation supervisor — note deepest level intentionally shows coarse parents until S10 |
| tiny budgets (16 layers, 4 MB exact) while flying | pass — e2e keeps grid <= 17 and exact <= 4.2 MB across 6 pans, no crash |
| Slow-3G (?400 kbit/s) on ?url= file | pass — coarse tiles visible, then sharpens progressively (bytes & resident monotonically up) |
| 5 min continuous movement, no steady growth | pass — 5-min scripted fly on datasetA.lcms: usedJSHeapSize 19.6 MB constant (0.0% growth, max 19.6 MB), no pageerrors; resident tiles grow as new regions are visited (budgets allow) |
| vitest 35 (7 new selector tests: refine / never-together / parent-until-children / far / cull / root-request / groundPx+Infinity) | pass |
| e2e suite (s7+s8+s9: 6 tests), typecheck, lint, build | pass |

## S10 — Exact tiles as blocks (2026-11-12)

`viewer/src/render/shaders.ts` (HEIGHT_FN + FRAG_COMMON shared verbatim by the grid and
exact vertex/fragment shaders), `viewer/src/render/ExactRenderer.ts`: shared unit box
(8 corners; top + 4 sides, no bottom), per-tile VAO binding the instance buffer twice
(A at offset 0, B at offset 16, stride 16, divisor 1); shader implements the B7
connected/stick rule (same scan + uProfile + dmz gap <= uGapMz -> spanned box with
top heights I_A/I_B; else one-pixel stick at constant height), runs rt0 -> rt1, dummy
instances (rt0 < 0) degenerate out of clip. `uProfile` from META (profile/mixed -> 1,
centroid -> 0), `uGapMz` from META, `uStickHalfWidth` = one screen pixel at target
distance converted back to m/z, computed per frame in doubles. Exact tiles get GPU buffers
at cache insert and free at eviction; context loss destroys the renderer and the cache.
Debug/e2e LOD toggles `state.showGrid/showExact` and frame time `stats.renderMs`.

Fixed while at it: the S9 refactor had silently dropped the `activeTexture`/rebind in
`uploadPlane`, so every grid row_rt upload went into the RGBA8 ramp texture
(17 GL_INVALID_OPERATION per load, row_rt stayed zero). Now 0 GL errors anywhere.

"Done when" results:

| Check | Result |
|---|---|
| profile zoom: strip per scan, cross-section follows points | pass (e2e "deep zoom on profile file draws exact blocks": 87 exact resident, 50% coloured pixels, zero GL_INVALID); visual fine check **supervisor** |
| centroid file: one stick per peak running to next scan | pass (e2e: small_c.lcms root exact tile resident, 12.6% coloured pixels, zero GL errors); visual fine check **supervisor** |
| three points from `lcms dump-tile` | **supervisor** — deterministic fixture: seed 0x51ED27019C3F2C45, `features(100,500,1200)`; e.g. tile 193 (mz [400,425], rt [605,677], 18 scans); toggles: `lcmsState.showGrid=false` / `showExact=false` |
| grid->exact transition shows peaks in same place | enabled by shared HEIGHT_FN + same world math; visual confirmation **supervisor** |
| frame time at deepest zoom on supervisor's machine | **supervisor** (this WSL VM runs headless swiftshader: JS-side renderMs 0.3-1.3 ms at ~100 exact tiles, but the software GL GPU process crashes under sustained full-tree raster — measured numbers there are not meaningful) |
| vitest 35, e2e 9 (3 new s10 tests), typecheck, lint, build | pass |

## S11 — Picking + nearest-peak read-out — done 2026-11-12

`pick/` modules (B7: all picking math on the CPU copies, never GPU reads):
`pick/surface.ts` — `heightAt(mz, rt)` from resident tiles via the draw list
(most detailed drawn tile wins). Grid: cell row/col from `rowRt` + padded plane.
Exact: scan containing rt, binary search on mz, height from the same height
function as the shader (`surfaceY` is the TS twin of GLSL `heightT`, including
the 1+sy stretch and clamp). `pick/march.ts` — camera ray from
`OrbitCamera.ray()` (new: shared by ground and surface picking), slab-clip to
the data box, 256 steps + 16 bisections; no hit -> ground point.
`pick/nearest.ts` — with an exact tile resident: scan containing the hit plus
its two neighbours, nearest real point measured in **screen pixels** (C++
`MZData::findClosest`/`Landscape::findDataPoint`), returns `{exact: true, mz,
rt, intensity, scanId, spectrumIndex}` from the CPU arrays; grid tiles give
cell-centre values with `exact: false`.

UI: hover read-out panel (m/z 5 dp, RT minutes 3 dp, intensity sci-notation,
`scan N (spectrum_index M)`, or "approximate - zoom in for real values"),
yellow marker (top box edges + verticals + ground line, via the ground
program) drawn only for exact picks, throttled to at most once per frame and
only when the mouse moved or the view/cache changed (camera-signature check).
Double-click now retargets to the *picked* point (via `InputHooks.pickData`;
falls back to ground only when there is no pick). Also fixed: input hooks
stale `transform` snapshot -> `getTransform()` (stretched sliders were ignored
by pan/dblclick).

| Check | Result |
|---|---|
| unit: heightAt on synthetic single-peak grid, march peak hit + ground miss, nearest pixel-distance pick, surfaceY vs hand-computed linear/sqrt/log/clamp/sy | pass (7 new vitest; 42 total) |
| e2e: hover -> read-out in range + "approximate" at grid zoom; dblclick retargets toward picked mz; deep zoom (d=1.2) -> "scan N (spectrum_index M)", 5 dp m/z, no "approximate" | pass (3 new e2e; 12 total) |
| five points from `lcms dump-tile` match hover read-out | **supervisor** (deterministic seed 0x51ED27019C3F2C45, tile 193; e2e proves the exact path end-to-end) |
| tall-peak side picks the peak; no read-out lag | visual **supervisor** (`/tmp/opencode/s11_pick.png`, `s11_pick_exact.png`) |

## S12 — Controls and axes — done 2026-11-12

`ui/controls.ts` builds the collapsible side panel from plain DOM: m/z stretch,
time stretch, intensity stretch (all -10..10 with the B7 1/(1-s)|1+s mapping and
live `xN` readouts), intensity gain (log 1..10,000), max peak height (log
0.001..1), transform (Linear/Square Root/Log), amount of detail (1..10), uniform
lighting, and Reset view. All edit the live state and re-render without any tile
reload (tiles stay keyed by index; only the selector's decisions change).
`ui/axes.ts` draws ticks + numeric labels along the two ground edges nearest the
camera, at 1/2/5x10^k "nice" steps sized from the projected edge length (~one
tick per 90 px -> adapts to zoom and stretch), with "m/z" and "time (min)"
titles; off-screen labels are simply not emitted. `ui/store.ts` persists
{ui, detail, camera, target} per file in localStorage (try/catch), restored
synchronously on open; saves are debounced (500 ms) on any view change.
Status bar now starts with the file name and ends with a one-line read-out
summary. Ground rectangle and input hooks now use the *stretched* transform
(render writes state.transform each frame - the old snapshot ignored the
stretch sliders).

| Check | Result |
|---|---|
| every control repaints next frame, no tile reloads | pass (e2e panel-slider test; supervisor can watch the network panel) |
| LOD responds to stretch (m/z x3 brings finer tiles) | pass (e2e: draw count grows after slider) |
| reload restores settings + camera | pass (e2e persistence test) |
| axis labels in range, correct titles | pass (e2e + niceStep/tickValues vitest; 45 unit tests) |
| screenshots for supervisor | /tmp/opencode/s12_default.png, s12_stretched.png |
| vitest 45, e2e 15 (3 new s12), typecheck, lint, build | pass (Playwright pinned to workers:1 - two deep-zoom tests starve each other on this VM's swiftshader) |

## S13 — In-browser build — done 2026-11-12

`crates/lcms-wasm` (wasm-bindgen): `build(read, input_len, write, progress, options_json)`
drives the *same* lcms-core builder used by the CLI (ScanSource over a JS-backed
`std::io::Read`, Sink into JS `write(offset, bytes)`; all offsets f64). Panic hook via
`console_error_panic_hook`; progress callbacks throttled to 5/s inside wasm; JS Error
objects are unwrapped to `name: message` so failures survive the wasm boundary.
`npm run wasm` = wasm-pack -> `viewer/src/wasm-pkg` (gitignored, rebuilt by the script).

`workers/buildWorker.ts`: FileReaderSync 8 MB slices -> chunk cache -> wasm; OPFS
`createSyncAccessHandle().write(bytes,{at})`, flush/close; cancel flag checked in
read+write; on error or cancel the partial file is `removeEntry`'d. `ui/build.ts`:
one drop zone (.mzML/.mzXML/.gz -> build, .lcms -> open), progress bar + cancel,
`navigator.storage.estimate()` pre-check + `persist()`, "Stored files" list
(open/delete reopens instantly), "Save .lcms" download, friendly errors for
Numpress / no-MS1 / non-sequential RT / out-of-space / no-OPFS browsers.

| Check | Result |
|---|---|
| `npm run wasm` builds; dropping small.mzML builds and displays | pass (e2e) |
| browser output vs native | byte-identical (small.mzML: 4,538,354 B == native; `lcms verify --source` from the downloaded browser file: structure OK + fidelity OK; datasetA & datasetB also byte-identical, see below) |
| 1 GB-class synthetic mzML under ~1.5 GB memory | pass: big.mzML (2,055 MB) built in 106 s, peak browser RSS 784 MB, output byte-identical to native |
| throughput vs native | browser 18.5-21.4 MB/s vs native 34.1 MB/s (same machine; headless swiftshader VM) |
| 5.8 GB real file builds and opens | pass: datasetB noncent (5,549 MB input, >4 GB offsets as f64) built in 289 s, peak RSS 943 MB, output 2,565,089,329 B == native |
| cancel mid-build leaves nothing stored | pass (e2e: cancel -> "Build cancelled.", stored list empty) |
| Chrome and Firefox | pass (Firefox 159: small.mzML builds, 4,538,354 B, opens) |
| vitest 45, e2e (3 new s13; full suite) | pass (see below for the full-suite tail) |

Caveat: headless Playwright's *ephemeral* profile silently caps origin storage to ~1 GB
(QuotaExceeded at ~890 MB while `estimate()` claims 10 GB). The probes above use
`launchPersistentContext` (real user-data-dir). Real Chrome/Edge with granted
`persistent-storage` behave like the persistent profile; the supervisor should confirm
the 5.8 GB build on a desktop profile.

## S14 — Remote files and deployable build — done 2026-11-13

`vite.config.ts` (`base: "./"`) -> dist/ serves from a sub-directory. `?url=` is now
resolved against the page URL at boot (relative paths, same-server folders, and absolute
cross-origin URLs all reach the range-fetch worker correctly). Landing page gains a
"Load demo" link; `viewer/public/demo/small.lcms` is bundled (committed fixture).
README gains the hosting section (Range requirement, CORS `Content-Range` exposure,
in-browser build caveats, CLI pre-build workflow).

| Check | Result |
|---|---|
| static dist from `/app/` sub-dir: demo loads, tiles stream | pass (e2e with an in-test node static server; range + no-range mounts) |
| demo button opens bundled demo | pass |
| no-Range server -> "does not support range requests" error | pass |
| vitest 45, typecheck, lint, build, e2e full suite | pass |

## S15 — MVP acceptance — done 2026-11-13

Worker-side evidence (supervisor must re-run Part D on the Windows browser; items marked
*not run* here).

| Check | Result |
|---|---|
| standing checks | cargo fmt/clippy(-D warnings)/test (5 result lines, 59 tests) pass; viewer typecheck, lint, build pass; vitest 46; Playwright e2e 21/21 (headless chromium, workers:1, 15.3 min) |
| fidelity native | `lcms verify --source` exit 0 (structure OK + fidelity OK) on all four real files (test.mzML, datasetA.mzML 340 MB, datasetB_centroid.mzML 2.7 GB, datasetB_noncent.mzML 5.5 GB) |
| fidelity browser | small.mzML browser build byte-identical to native (4,538,354 B) and passes `verify --source` when downloaded from OPFS (e2e s13); datasetA/datasetB_centroid/datasetB_noncent browser builds byte-identical to native output |
| scale (browser build, headless Chrome, this WSL2 VM) | datasetB_noncent 5,549 MB: 289 s, 18.5–21.4 MB/s, peak renderer RSS 943 MB, out 2,565,089,329 B; big.mzML 2,055 MB: 106 s, 19.4 MB/s, RSS 784 MB, out 1,165,574,986 B; datasetB_centroid 2,724 MB: 68 s, 40.1 MB/s, RSS 844 MB, out 283,822,240 B; datasetA 340 MB: 23 s, 14.8 MB/s, RSS 762 MB, out 177,251,486 B. Native reference: 34.1 MB/s |
| first image | 0.22 s from `?url=` open of datasetA.lcms (177 MB) to first coloured pixel (headless) |
| ≥30 fps at default detail while moving | **not run** — headless swiftshader frame timing meaningless; supervisor on real GPU |
| exactness demo | 3 points decoded straight from small.mzML with python (zlib/base64 + plain-text binary arrays), fed through the viewer's own pick pipeline (`window.lcmsPickAt` debug hook → tileAt + nearest): all 3 exact — scan 60 mz 160.00000 I 9.9992e+5; scan 150 mz 240.04000 I 9.4691e+5; scan 240 mz 300.04000 I 9.6420e+5. mz agree <5e-6 abs, intensity <1e-4 rel (float32 storage), RT exact, spectrum_index = 0-based mzML index (59/149/239). Interactive hover e2e already asserts the `scan N (spectrum_index M)` read-out at zoom |
| browsers | Chromium (full suite) and Firefox 159 (opens small.lcms + builds small.mzML byte-identical) pass; Edge **not run** |

**Bug found and fixed during S15:** `row_rt` is tile-relative (B5) but the CPU pick treated it
as absolute — grid picks on files with `rt_min != 0` (e.g. datasetA: first scan at 0.065 s, tile
rows 1720 s+) read the wrong row and returned nonsense RT (2.097 min for a 29.57 min point).
small.lcms (rt_min ≈ 0) masked it. Fixed in `pick/surface.ts` + `pick/nearest.ts`; regression
test in `tests/pick.test.ts` (fails when the fix is reverted). New debug hook `window.lcmsPickAt(mz, rt, y)`
runs the real pick pipeline on a synthetic hit.

**Defects / rough edges** (tag: fix-before-users / Phase 2):
- LOD selector stops refining sooner than expected when the target sits mid-view on large files
  (level-1 grid over the cursor at d=1.2; exact tiles arrive at d≤0.7). Hover read-out says
  "approximate — zoom in", so behaviour is honest. **Phase 2** (tune groundPx thresholds).
- Saturated/clamped peak tops (flat at height cap) graze shallow-elevation rays: hovering one
  tall peak at low elevation can pick a nearer neighbour along the ray. **Phase 2** (C++ scans
  the whole nearest-scan list; MVP's ±1 scan is deliberate).
- Firefox verified for build only on small files; OPFS needs ~2.6 GB free for datasetB_noncent
  (friendly pre-flight error shows otherwise). Headless *ephemeral* profiles cap OPFS at ~1 GB —
  real browsers do not. **Phase 2** (larger-file Firefox soak).
- Headless swiftshader GPU process crashes under sustained exact-LOD raster of large files
  (datasetA at d≤0.6); real GPUs unaffected. Environment note, not product. **fix-before-users: no.**
- sy "height stretch" slider is raw (stretch = 1+sy) while others are log — consistent internally. **Phase 2.**
- MVP scope omissions (annotations, screenshots, display-range filters, noise removal, Numpress,
  touch, .raw) are by design → Phase 2 (PLAN Part E).

**Supervisor still to run** (Part D step 3): fps ≥30 on real GPU at default detail; Windows-browser
re-timing of the scale table (B/Part C note: performance numbers belong on the Windows browser);
Edge smoke; visual review of screenshots `/tmp/opencode/s11_pick.png`, `s11_pick_exact.png`,
`s12_default.png`, `s12_stretched.png`; `lcms dump-tile` hover cross-check (seed 0x51ED27019C3F2C45,
tile 193).
