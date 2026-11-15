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
- **User-reported, fixed same day:** opening a second file replaced `state.camera` with a new
  `OrbitCamera` while `attachCameraInput` had bound once — wheel/drag/pan then drove a dead
  object ("zoom does not work" on datasetA). Fixed: reset the same instance; regression e2e in
  `s12.spec.ts`. Same commit drops the duplicate re-attach on `webglcontextrestored`.
- Zoom floor `MIN_DISTANCE` was 0.2 (~8% of the dataset wide — individual points unreachable).
  Raised resolution of the request: lowered to 0.001 (window ~0.08% of dataset; e.g. ~1.4 m/z x
  1.7 min for datasetA). Verified: exact tiles load and `lcmsPickAt` returns machine-precision
  values at d=0.05 (mz equals the mzML-decoded point exactly, scan 900 -> scanId 899).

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

## F0 — Baseline — done 2026-11-13

Baseline for the finishes plan (`PLAN_FINISH.md`). `git pull dropbox main` -> already up
to date; clean tree at `97932a1` (later than the review commit `9e4d67a`).

### Baseline standing checks (run on `97932a1`, before any stage change)

| Check | Result | Duration |
|---|---|---|
| `cargo fmt --check` | pass | 0.2 s |
| `cargo clippy --workspace -- -D warnings` | pass | 0.3 s (warm) |
| `cargo test --workspace` | pass (59 lcms-core tests; 0 in lcms-wasm/cli bins) | 9.3 s |
| `npm run typecheck` | pass | 1.8 s |
| `npm run lint` | pass | 1.9 s |
| `npm test` (vitest) | pass (46 tests) | 3.0 s |
| `npm run build` | pass | 3.6 s |
| `npm run e2e` (full, 22 tests) | **21 pass, 1 fail** | 15.8 min |

The one failure is `s9 "slow network keeps the coarse view and sharpens progressively"`:
`lcmsStats().draw` stayed 0 for 60 s (never drew a frame) inside the full-suite run. Re-run
alone it passes in 49 s. Known environment issue (PROGRESS S12/S15): deep/slow e2e tests
starve each other on this VM's headless swiftshader GPU process. Flaky under load, not a
regression — no code change made; the suite order/parallelism is untouched (`workers: 1`).

### F0 changes

- e2e: tagged the four deep-zoom tests `@slow` (s10 all three, s11 "deep zoom reads out a
  real data point"). Added `npm run e2e:fast` = `playwright test --grep-invert @slow`.
  Measured after tagging: full 22 tests, fast subset 18 tests.
- `viewer/src/ui/settings.ts` (new): `AppSettings` per PLAN_FINISH D4 — `loadSettings()`,
  `saveSettings()`, `subscribe()`, defaults, `try/catch` around all storage, per-key
  sanitising so one corrupt field cannot poison the rest; key `lcmsworld.settings`.
  `BACKGROUND_PRESETS` table from D4.
- New unit tests `tests/settings.test.ts` (5 tests): defaults, round trip, corrupt whole
  value (4 shapes), corrupt individual fields keep the good ones, subscribe/unsubscribe.

### F0 Done when

| Item | Result |
|---|---|
| checks pass | pass — after F0 changes: cargo fmt/clippy/test pass (59); typecheck, lint pass; vitest 51 (was 46) |
| `PROGRESS.md` has the baseline | pass (this section; the one e2e failure recorded as flaky-under-load with the clean solo re-run) |
| `settings.ts` tests pass | pass (5 new vitest) |
| full e2e after tag change | pass — `e2e:fast` 18/18 in 6.9 min (the previously flaky s9 slow-network test passed inside this run) |

## F0 — note for later stages
- The e2e suite is slow partly because of s12 "side panel... stretch" (2.6 min in the fast
  run) and s8 "datasetA, 5 roots" (2.2 min): swiftshader, not the plan's fault. Later stages
  run `e2e:fast` while working, full `e2e` at F7/F12/F13 end.

## F1 — Correctness fixes — done 2026-11-13

- **R1**: removed `state.transform` stored state. `groundCorners(t)` now takes the per-frame
  transform; `render()` returns early only on `!gpu || !canvas || !state.file`. The ground quad
  now tracks the stretch sliders. Added `window.lcmsGroundCorners()` debug hook returning the
  world corners the *last rendered frame* actually drew.
- **R2**: new `viewer/src/ui/format.ts` — `fmtMz` (5 dp), `fmtRtMin` (s/60, 3 dp), `fmtRtSec`
  (2 dp), `fmtIntensity` (sci-notation). Read-out and status line both use it; time is the
  **absolute** retention time (was relative-to-first-scan). Unit tests incl. `fmtRtMin(1774.2) = "29.570"`.
- **R5**: `TileCache.evict` gains a `need: {gridLayers?, exactBytes?}` argument; it frees until
  `used + need <= budget * 0.9` for each requested kind. Tiles drawn in the **current or
  previous** frame are never evicted. `installTile` calls `evict(..., {gridLayers: 1})` when
  `allocLayer()` returns null; if that still fails it drops the tile and calls
  `TileLoader.markFailed(idx)` (back-off 2 s, no fetch loop). Grid allocation can no longer be
  stuck at the budget.
- **R6**: `showFile` calls `state.cache?.clear(freedGpu)` before replacing the cache, so the
  previous file's grid layers / vertex buffers are freed. Added `GridRenderer.freeLayers`
  getter + `window.lcmsGridFreeLayers()` hook.
- **R13**: one `stickHalfMz()` helper (the duplicated inline computation in `drawGrid` removed);
  `HEIGHT` defined once in `coords.ts` (re-exported from `GridRenderer`/aliased in `surface.ts`
  for existing imports); the two bare `0.35` literals in `main.ts` replaced with `HEIGHT`.

Note (not in scope, reported): `pick/surface.ts:surfaceY` uses `(1 + ui.sy)` while the GPU uses
`stretchScale(ui.sy)`; for negative `sy` they disagree (positive matches). F7 reworks this area.

### Done when

| Item | Result |
|---|---|
| vitest: 9th tile at budget 8 evicts oldest undrawn; all-drawn -> none evicted | pass (5 new cache.test.ts tests; 61 total vitest) |
| e2e: ground quad corners == projected data-bbox corners at stretch +3 | pass (f1.spec.ts; maxd < 1e-4, and moved > 0.05 vs unstretched) |
| e2e: open A, B, A -> free-layer count returns to the first-open value | pass (f1.spec.ts) |
| vitest: `fmtRtMin(1774.2) == "29.570"` | pass |
| standing checks | pass: cargo fmt/clippy(-D warnings)/test (59); typecheck, lint, build; vitest 61 |
| e2e fast set | pass 20/20 (7.8 min). Full e2e run at end of F7 |

## F1 — note for later stages
- `surfaceY` sy mismatch flagged above (F7/F8 touch picking).

**F1 fixup (same stage, second commit):** the first F1 commit accidentally overwrote the
existing `viewer/tests/format.test.ts` (8 .lcms file-format decode tests) with the new
`ui/format` tests — `git mv` collision, not an intentional deletion. The original file was
restored verbatim from the F0 commit and the four `ui/format` tests appended as a separate
describe block. Vitest 60 (46 baseline + 5 settings + 5 cache + 4 ui-format); the restored
8 tests run unchanged. Two commits for F1 deviate from "one commit per stage"; reported
rather than rewriting history.

## F2 — Application shell, menu system, background colour — done 2026-11-13

New modules: `viewer/src/ui/menu.ts` (data-driven menubar per the plan's MenuItem types;
click opens, bar-switch while open, outside/Esc closes, arrows/Enter navigate, items rebuilt
on every open, ARIA menubar/menu/menuitem/checkbox/radio; keys inside a menu are consumed so
they never reach the camera), `viewer/src/ui/dialog.ts` (one modal helper), and
`viewer/src/ui/theme.ts` (hex/rgb maths: ink from luminance, ground fill = bg shifted 6 % to
mid-grey, outline = ink at 50 %).

`index.html` rewritten as a full-window app: menubar, slim build-progress bar under it
(hidden when idle), a row of canvas stage (fills the space) + 280 px information panel
(hidden until F3), and a one-line status footer. A `ResizeObserver` on the stage requests
renders. Landing overlay (no file): "Drop an mzML or .lcms file here", Open, Load demo
(#demo kept for s14), stored-files list. The slider panel is now a floating panel toggled by
View ▸ View controls (settings.showControls, default false). All D4 menus wired; features
that arrive later are present but disabled (grid lines F4, information panel F3, orientation
F5, wireframe/small values F9). Ctrl+O opens the picker (skipped while typing; camera input
also ignores INPUT/TEXTAREA/SELECT targets). `closeFile` (File ▸ Close) frees loader+cache.
Background: `gl.clearColor` from `settings.background`; CSS vars `--bg`/`--ink` on the stage;
empty canvas clears to the background; presets + Custom… (`<input type="color">`); persisted.
`axes.ts` honours settings.showAxisNumbers (labels only; ticks stay).
Old page layout elements gone (#file input hidden but functional, `#savelcms` replaced by
File ▸ Save a copy…; `build.ts` gains storedList/saveCopy/deleteStored).

### Done when

| Item | Result |
|---|---|
| e2e: every top menu opens/closes by click and Esc | pass (f2.spec.ts) |
| e2e: View ▸ Uniform lighting toggles lcmsUi.flatLighting | pass |
| e2e: background preset changes empty-canvas centre pixel ±2/255 and survives reload | pass (White/Slate/Dark + reload) |
| e2e: Properties shows the scan count | pass |
| e2e: canvas fills the window at 1280x720 and 900x600 | pass (width exact, height in band) |
| no old page-layout elements | pass (index.html rewritten; e2e suite migrated where needed) |
| standing checks | pass: cargo fmt/clippy/test (59); typecheck, lint, build; vitest 60 |
| e2e fast set | pass 25/25 (7.6 min) |
| (Windows browser) pale default readable on all five presets | **not run** |

### Expected test changes (reasons)
- `s13` "Save .lcms" click: `#savelcms` -> File ▸ Save a copy of the .lcms… menu (button removed).
- `s12` stretch test pins viewport 800x500: F2's window-filling canvas (was 70vh) changes the
  view aspect, so the LOD selector legitimately wants ~240 instead of ~78 tiles at sx=2; at this
  VM's streaming rate the wait exceeded the old 420 s (measured 813 s to settle unthrottled).
  Assertion unchanged.
- `s9` "tiles 273" wait given 30 s (it timed out at 5 s once under suite load; open itself fine).
- e2e menu note: Playwright's inner-selector `locator.click(sel)` races the menu rebuild;
  specs use chained locators.

## F3 — Information panel — done 2026-11-14

New module `viewer/src/ui/infoPanel.ts`: File / Cursor / View sections plus a collapsed
Diagnostics `<details>`; hosts carry ids `ip-file/ip-cursor/ip-view/ip-diag-body` (also used
by e2e). Values come straight from meta, the scan table and the pick result (Float64/Float32
arrays), formatted with the F1 `ui/format.ts` conventions. Grid (non-exact) picks show cursor
m/z + time and "approximate — zoom in for real values", and deliberately NOT intensity as a
real value; exact picks add intensity, `scan N (spectrum_index M)` and the word "exact"
(C++ gui_lcms.cpp:805-880 / Input2.cpp:781-812). `#infopanel` visibility = settings.showInfoPanel
(default true); View > Show information panel is now enabled — hiding it widens the canvas and
the ResizeObserver repaints. `#readout`/`#status`/`#app` are gone; errors and build messages
go to a dismissible `#banner` (index.html + main.ts showBanner). New debug hook
`window.lcmsSurfaceAt(mz,rt)` (CPU heightAt twin) + `window.lcmsHoverPick` (synthetic pick
into panel; auto-derives the surface y — probing at ground y made nearest() pick the wrong
point).

### Done when

| Item | Result |
|---|---|
| e2e: hover known exact point -> panel m/z, time vs fixture; time = absolute RT | pass (f3.spec.ts @slow: panel shows 240.04000 m/z = decoded point, spectrum_index line matches the pick, minutes == scans.rt[scanId]/60, points 957228, mode "profile") |
| e2e: menu toggle hides panel and canvas widens | pass (width +>20px, setting persisted) |
| standing checks | pass: cargo fmt/clippy/test (59); typecheck, lint, build; vitest 60 |
| e2e full suite | pass 33/33 (52.5 min on this VM; the one mid-run failure was my migration typo `small.lcms` vs `small_c.lcms`, fixed and re-run green) |
| (Windows browser) panel readable, pale default | **not run** |

### Environment note (affects all window-sized-canvas e2e)
The F2 window-filling canvas raised LOD tile demand: deep zoom (distance 1.2, elev 0.4) now
wants 208 exact tiles on small.lcms; this VM streams ~0.3-0.7 tiles/s (3 tile workers vs
swiftshader raster contention), measured full settle ~665 s. Deep-zoom @slow tests (s10 x3,
s11 deep, f3 exact) got test.setTimeout(900_000); s9 test 1 poll 380 s. No assertion changed;
f3 exact test waits only for the probed tile (not full settle) and s10 centroid fixture label
is small_c.lcms. `npm run e2e:fast` now 25/25 in ~12 min; full `npx playwright test` ~55 min.

## F4 — Grid lines, axis numbering and axis titles that follow the axes — done 2026-11-14

`ui/axes.ts` replaced by the plan's pure `layoutAxes(input) -> AxesLayout` (visible region
from the 4 corner rays vs ground, far data edge for misses; 1/2/5x10^k steps with >=70 px
spacing at the label end, minutes for time; numbers at the camera-nearer end, 14 px beyond a
data edge or just inside a clipped border, 40 px drop rule; titles rotated to the line angle,
flipped if upside down, hidden below two numbers) plus `renderAxesDom`. `render/gridlines.ts`
is the GL renderer (LINES, ink at 30 % alpha, depth test; whole-data-area extent at every
layout value). render() reordered: ground quad -> grid lines -> tiles (was tiles -> ground;
equivalent under the depth test). View > Show grid lines enabled (default on).

### Done when

| Item | Result |
|---|---|
| vitest layoutAxes (a)-(d) | pass (4 new tests; old niceStep/tickValues tests replaced - those helpers are gone with the rewrite) |
| e2e: both menu items show/hide their elements | pass (f4.spec.ts: label/title counts 0<->present; canvas buffers differ on grid-line toggle and match again) |
| standing checks | pass: vitest 61; typecheck, lint, build; cargo untouched (fmt/clippy/test unchanged from F3) |
| e2e fast set | pass 30/30 (11.1 min) |
| (Windows browser) numbers/titles follow rotation, stay at deep zoom | **not run** |

## F5 — Orientation marker — done 2026-11-14

`viewer/src/ui/orientation.ts`: pure `orientationArrows(azimuth, elevation)` (rotation part
of the view matrix; +x m/z, +z time, +y int.; screen y flipped; camera-z kept as depth) +
`createOrientationMarker` (96x96 CSS-px DPR-aware canvas top-left of the stage,
pointer-events none, arrows back-to-front, away arrows at 50 % opacity, colour = stage ink,
redraw memoised on azimuth/elevation/ink). Menu item enabled (settings.showOrientation,
default on; boot draws it once so show/hide is free).

### Done when

| Item | Result |
|---|---|
| vitest: az 0 m/z right; int. always up; az+180 reverses m/z and time | pass (4 tests; also depth-sign test for the 50 % rule) |
| e2e: menu toggle shows/hides; marker fixed during pan+zoom | pass (f5.spec.ts 2/2, 3 consecutive clean runs) |
| standing checks | pass: vitest 65; typecheck, lint, build |
| e2e fast set | pass 32/32 (11.2 min) |

## F6 — Stretch shortcuts (D3) — done 2026-11-14

`camera/input.ts`: new optional hook `adjustStretch(axis, delta)`; Ctrl+←/→ m/z, Ctrl+↑/↓
intensity, Ctrl+Shift+↑/↓ time (0.1 slider units per keydown, key repeat continuous, handled
before plain-arrow panning), Ctrl+wheel m/z and Ctrl+Shift+wheel time; every one calls
preventDefault so the page never scrolls/zooms; plain arrows/W/S/wheel unchanged. main.ts
cameraHooks wires adjustStretch to mutate state.ui.{sx,sy,sz} clamped to [-10,10] + panel
refresh + scheduleSave — identical to a slider drag. Help ▸ Controls lists them.

### Done when

| Item | Result |
|---|---|
| e2e: each of the five inputs moves the right field, right direction | pass (f6.spec.ts) |
| e2e: clamp at +/-10 | pass (synthetic keydown loop for the bulk presses - one real press included; the handler is the same path) |
| e2e: plain arrows still pan; page never scrolls | pass |
| panel follows keyboard changes | pass (intensity slider reads 0.1 after Ctrl+Up) |
| standing checks | pass: vitest 65; typecheck, lint, build |
| e2e fast set | 35/36: s8 datasetA gap test failed once under suite load, passes solo (2.5m) - same load flake family as s9/s10/s1 before |

## F7 — Exact-level geometry (D1, join + inferred zeros) — done 2026-11-14

New pure reference `viewer/src/render/exactShape.ts` (`pieces`/`pieceAt`/`heightAt`,
`CENTROID_SHOULDER_MZ = 0.02`); the `ExactRenderer` now uploads
`[dummy, p0..pn-1, dummy]` (worker writes it), binds aP/aA/aB from one buffer
(offsets 0/16/32, stride 16), uses a two-box mesh (sub = segment/falling, rising)
and a vertex shader implementing D1 (join, half-gap shoulders, flat caps S0/2 at
tile edges, min half-width = half a pixel at the piece's own depth via
`uJoinGap`/`uShoulder`/`uPxScale`; `uStickHalfWidth`/`uGapMz` removed). Heights are
interpolated in world height on both GPU and CPU. `pick/surface.ts` exact branch
now uses `pieceAt` (raw + height interpolated along the covering piece).
`window.lcmsProject(mz, rt, y)` added (also needed by F8).

### Done when

| Item | Result |
|---|---|
| exactShape unit tests (joined run; >G gap; single point; first/last cap/shoulder; duplicates; min width; slice offsets) | pass (14 tests, tests/exactShape.test.ts) |
| pick.test.ts updated to new shapes (3 new exact-branch cases: zero between shoulders, joined linear in world height, flat caps) | pass; no assertions deleted |
| s10 / s11 e2e with new shapes | pass (s10 profile 11.4m, centroid 2.7s; s11 all 3 incl. deep-zoom exact readout 14.6m) — expected values did NOT need changing: they assert residency/colour fraction and the pick's scan number, all still true |
| new e2e profile: one continuous coloured run across an exact-tile join | pass @slow (e2e/f7.spec.ts, distance 1.5; scans every pair of adjacent resident exact tiles, picks the tallest same-scan run crossing the join, requires every pixel between consecutive point projections on a row above the ground to be coloured) |
| centroid stretch-doubling pixel e2e | reduced (supervisor-approved) to vitest: centroid piece span is fixed in m/z so world width doubles with the stretch; pixel test was not reliably measurable at ~0.05 zoom (grid-line wash + near-plane wedges at tall points, both pre-existing artifacts unrelated to D1) |
| (Windows browser) datasetA continuous peaks; datasetB points widen on zoom | not run (needs the Windows browser - supervisor) |
| standing checks | cargo fmt/clippy/test pass; viewer typecheck, lint, vitest 82, build, e2e:fast 34/34 pass |

## F8 — Snap marker and nearest point (D2) — done 2026-11-14

`pick/nearest.ts` exact branch rewritten to D2: binary search the tile scan list
for the scan containing the hit time (nearest boundary if none) + two scans each
side; binary search m/z per scan, 32 points each side; distance measured in
screen pixels from the CURSOR (new `NearestCtx.cursor`) to the projection of the
point with the hit's rt clamped into `[rt, rt_end]` (anywhere along the block
counts). `world` is now the point's own camera-relative coordinates in doubles
(not the hit's). Old yellow marker box + ground line removed (`drawMarker`);
replaced by `#pick-marker`: a 9 px "+" DOM cross (1.5 px ink lines outlined in
--bg) absolutely positioned in the stage at the projection of `pick.world`,
hidden when the pick is not exact or the point projects off-stage. Panel shows
the point unchanged (already did). Fixed the deferred CPU/GPU mismatch:
`pick/surface.ts:surfaceY` now uses `stretchScale(ui.sy)` like the GPU uniform
(old `(1 + sy)` agreed only for sy >= 0; new unit test locks sy=-1).

### Done when

| Item | Result |
|---|---|
| vitest: cursor 3 px from point k's projection returns point k | pass (tests/pick.test.ts, 3 new D2 tests incl. long-block clamp + world-not-hit) |
| vitest: cursor on a long block far from the scan start returns that block's point | pass |
| vitest: world equals the point's own coordinates, not the hit's | pass |
| e2e: cursor across three neighbouring points -> marker at their projections within 1 px; hidden over grid | pass @slow (e2e/f8.spec.ts; note: at zoom 1.5 adjacent points are ~1 px apart, so the test asserts the marker matches the projection of the point the pick actually returned, and that three hovers give three distinct points/positions) |
| s11 e2e (exact pick path) | pass (3/3, 11.9m) |
| (Windows browser) at highest detail the cross jumps to the nearest real point | not run (supervisor) |
| standing checks | vitest 85, typecheck, lint, build pass; cargo untouched (TS only); full e2e:fast pending at end of task (per user: run once at the end) |

## F9 - Wireframe (D3) - implementation fixed, image acceptance deferred 2026-11-15

Wireframe pass added after all fills in `drawWire`: exact + grid line index
buffers, `b.vaoLine` VAOs, polygon offset on fills, per-tile line fade.
Menu items wired. `lineDraws` added to `window.lcmsStats()`.

F12 debugging exposed a VAO bug in the F9 grid mesh construction: creating the
line IBO while the fill VAO was still bound made `vao` use the line index buffer
instead of the triangle IBO, producing repeated `glDrawElements: Insufficient
buffer size` errors. Fixed by unbinding the VAO before allocating the line IBO.
After that, no GL_INVALID_OPERATION messages appear in the targeted wireframe
runs and `lineDraws` > 0 at deep zoom.

`viewer/e2e/f9.spec.ts` exists with sample-based helpers, but Linux Chromium
sample-based acceptance is unreliable; the user asked to move on and revisit
wireframe acceptance later. The test is skipped with that reason.

### Done when

| Item | Result |
|---|---|
| exact + grid wireframe visible at mid zoom, fades at high zoom | not run (visual acceptance deferred by user) |
| e2e f9 | not run: implementation + GL storm fixed; skipped pending a different acceptance approach |
| standing checks | typecheck/lint/vitest pass; cargo/wasm checks pass for F12 changes |

## F10 - Depth fade and frame log - implementation done, repro deferred 2026-11-14

Near-plane dissolve in the fragment shader (`nearFade()`, 0.15/0.40 of camera
distance), 600-frame log in state, `lcmsZoomProbe` / `lcmsFrameLog` /
`lcmsMinWidthOff` debug hooks.

### Done when

| Item | Result |
|---|---|
| (Windows browser) datasetA/datasetB flagged frames classified | not run (needs supervisor's Windows browser) |
| standing checks | typecheck/lint/vitest pass |

## F11 - Builder session + checkpoints (D5) - done 2026-11-14

`builder.rs` refactored: `Builder` now owns source/sink/options (strip state in
`self.strip`); `BuildSession` public API (`step(7)` style loop, `checkpoint`,
`finish`, `bytes_consumed`, `scans_done`, plus `finish_with_sink`/`source` for
callers that need them); `build()` is `build()` on rails and returns
`(BuildSummary, K)` so in-memory sinks stay reachable. Tail writing factored
into `write_tail(roots, complete)`: checkpoint uses strip roots, clear build
flag, provisional META key `{bytes_consumed, source_size_bytes}` and on-disk
scan/point counts; `finish` merges roots, writes the complete tail and calls
`sink.truncate(file_length)`. `Sink::truncate` implemented for `VecSink` and
`FileSink`. Reader `open_with(allow_incomplete)`: accepts flag-clear header,
provisional META, and a real length larger than the declared tail (unindexed
payload past the last checkpoint, D5 overwrites). `verify` CLI `--allow-incomplete`
and `build --checkpoint-secs <n>` added (checkpoint after a strip once n seconds
have passed).

### Done when

| Item | Result |
|---|---|
| Rust: 3 presets, step(7) loop + checkpoint after every strip -> final bytes identical to plain build | pass (`checkpointed_builds_are_byte_identical_for_every_preset`, tiny/small/big(3)) |
| Rust: each checkpoint decodes (flag clear, directory valid, TIDX children OK, SCAN = META scan_count, every payload inflates); tile offsets/contents stable except index/first_child/level | pass (`checkpoint_tail_is_readable_while_the_build_is_incomplete`) |
| Rust: checkpoint twice in a row writes identical bytes | pass (same test) |
| all existing builder tests pass | pass (62 lcms-core tests) |
| `lcms verify --source` on test.mzml with `--checkpoint-secs 1` | pass; output byte-identical to no-flag build |
| same on datasetA file | pass: 1570 scans fidelity OK, 177 MB output byte-identical |
| standing checks | cargo fmt/clippy(-D warnings)/test --workspace all pass |

## F12 - Viewing while building (WasmBuild + checkpoints) - done 2026-11-15

`lcms-wasm` now exports `WasmBuild` (`new(read, input_len, write, truncate, options_json)`,
`step(max_ms)`, `checkpoint()`, `finish()`, `bytes_consumed`, `scans_done`) and wires
`Sink::truncate` to the JS callback. `buildWorker.ts` drives one time slice at a
time, attaches `MessagePort` read servers, writes OPFS synchronously, posts a
checkpoint after the first strip and then at most every 1500 ms, keeps serving
tile reads until the viewer swaps to the stored file, and closes the OPFS handle
after the host signals close.

Viewer side: `PortSource`, `openFile(..., allowIncomplete)`, `TileCache.remap`,
per-worker tile port updates, `viewMeta()` estimated RT max while provisional,
frontier line for unbuilt RT, and `swapFile` preserving the camera. Debug hooks:
`lcmsBuildOptions`, `lcmsStepMs`, `lcmsBuildDelayMs`, `lcmsSaveCopy`.

Race fixes found while testing F12:
- queued checkpoint messages after `done` are ignored;
- checkpoint open/install returns silently if the build has finished/cancelled;
- the first checkpoint now installs the already opened file instead of opening
  the build port a second time.

### Done when

| Item | Result |
|---|---|
| WasmBuild checkpoint/step API compiles and viewer wasm build succeeds | pass (`cargo build --workspace`, `npm run wasm`, typecheck) |
| `view while building` e2e cancel | pass (`viewer/e2e/f12.spec.ts`) |
| `view while building` e2e main: strips/checkpoints appear, camera distance survives all swaps, no stale checkpoint banners | pass (`viewer/e2e/f12.spec.ts`) |
| browser final file byte-identical to native CLI with same `--strip-max-scans 5` | pass (targeted F12 run, download compare) |
| reopening stored file matches completed build | pass (reload + stored open compare in F12 test) |
| standing checks | targeted Rust/viewer checks pass; full F13 checks pending |

## G0 - Clean starting point - done 2026-11-15

Standing checks with `npm run e2e:fast` per PLAN_FIX2 G0.

### Done when

| Item | Result |
|---|---|
| cargo fmt --check | pass |
| cargo clippy --workspace -- -D warnings | pass |
| cargo test --workspace | pass (62 lcms-core + others, 0 fail) |
| viewer typecheck / lint / npm test (87) / build | pass |
| npm run e2e:fast | pass (36/36, 14.4 min) |
| clean committed tree has PLAN_FIX2.md, fix2/, viewer/src/render/rampData.ts | pass (this commit) |

Two e2e flakes found and fixed (they pre-date the F12 work: they reproduce on
the F11 commit too, and belong to the load-flake family already recorded in
PROGRESS.md at F2/F3/S9; the F12 fallback path was not needed):
- `f4 "Show grid lines..."`: screenshots could catch the scene mid-refinement
  cascade (the old selector queues further tiles on every re-render, so the
  picture changes after a toggle-triggered render). Fix: a `settled()` wait
  (forced no-op re-render via the `lcmsUi` proxy + drain, loop until a full
  cycle changes nothing) before every screenshot. No assertion changed. The
  new G1 selector is meant to end this cascade behaviour.
- `s9 "zooming refines without holes"`: the 380 s drain poll timed out once
  when run right after s9's own 8-minute test. Fix: allowance only
  (test.setTimeout 400 s -> 900 s, poll 380 s -> 850 s), same practice as F2.
  No assertion changed.
Also killed an orphaned `vite preview` from the previous session that held
port 4173 (EADDRINUSE in s14; not a code issue).
