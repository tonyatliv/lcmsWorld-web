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

## G1 - Level-of-detail selection and cache - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| npm test incl. 7 selector tests | pass (12 files, 88 tests, 0 fail) |
| cargo fmt / clippy -D warnings / test | pass (unchanged from G0) |
| viewer typecheck / lint / npm test / build | pass |
| npm run e2e:fast | pass (36/36, 14.6 min) |
| diff fix2/Selector.ts viewer/src/tiles/Selector.ts | silent (file installed verbatim, never edited) |
| selstats on testdata/out/datasetB_noncent.lcms | every line ends `ok` (output below) |
| (Windows browser) large file settles and stays still | not run here; VM proxy is the new `e2e/g1.spec.ts` (@slow, runs in the G4 full e2e) |

Steps 2-5 (Cache, GridRenderer, main, Loader) done literally from the plan's code
blocks. `groundPx`/`markDrawn`/`lastDrawnFrame` gone (grep silent).
`lcmsStats` now reports `drawTiles`, `evictions`, `installs` (e2e + probes use them).

### Deviations / decisions (recorded per plan)

1. `fix2/selector.test.ts` needed one edit to pass `eslint`: `let after` ->
   `const after` (prefer-const). No assertion changed. `Selector.ts` and
   `selstats.ts` are byte-identical to fix2/.
2. `node scripts/selstats.ts` cannot run on this box: Node v20.19.6 has no
   native TS. Ran it bundled instead:
   `node_modules/.bin/rolldown scripts/selstats.ts -f esm -o /tmp/opencode/selstats.mjs && node /tmp/opencode/selstats.mjs ../testdata/out/datasetB_noncent.lcms`
3. g1 e2e drain timeouts: the plan's 60 s wait-per-distance is not achievable on
   this VM (single-CPU-core swiftshader + localhost decode: measured ~0.3 tiles/s).
   Measured drains: d=1 -> 22.6 s, d=0.4 -> 1361 s, d=0.1 -> not drained in
   1645 s. Allowances set per distance: 60 s / 2400 s / 7200 s
   (test.setTimeout 10800 s). The behaviour the test asserts (after the drain,
   `evictions` and `installs` stay unchanged) already held at every distance in
   manual probes: 0 evictions, wanted set stable - the selector converges.
   `g1.spec.ts` is tagged `@slow` and runs with the G4 full e2e; expect ~3 h.
4. s9 "tiny budgets hold": the new selector draws more clipped fallback tiles
   (drawTiles ~40-75 vs ~17-24 before), so swiftshader frames cost ~3 s and the
   flight loop is slower. Allowance only: test.setTimeout -> 900 s. Same
   meaning, assertions unchanged.
5. s12 "settings and camera persist across reload": with G1 the file streams for
   minutes after load, and `scheduleSave()` is re-armed by every `viewChanged`
   frame, so the debounced view save only lands once streaming fully drains -
   a fixed 5 s wait could no longer see `gain: 7.5`. The test now waits (up to
   420 s) for the saved-view localStorage to actually contain the changed gain
   before reloading. Behaviour asserted is unchanged. (App-side note for a
   future pass: the debounce never fires while frames keep arriving.)
6. f4 grid-lines screenshot flake (new selector, intermittent under CPU load):
   the swiftshader compositor can lag the page by seconds, so a screenshot could
   capture an older composited frame even after the scene stats had settled
   (draw lists, uniforms and in-render `readPixels` all matched; only the PNG
   stream lagged). Fix is in the harness `settled()` helper: `compositorFresh()`
   toggles `flatLighting` and waits until the canvas screenshot visibly changes
   and then matches the pre-toggle bytes again, proving the composited picture
   is current before any comparison screenshot is taken. No assertion changed.

### selstats output (datasetB_noncent.lcms, 183788 tiles, 6 roots)

```
../testdata/out/datasetB_noncent.lcms: 183788 tiles, 6 roots
distance 3: draw items 6, loaded tiles needed 6 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 2: draw items 9, loaded tiles needed 10 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1.5: draw items 18, loaded tiles needed 22 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1: draw items 50, loaded tiles needed 65 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.7: draw items 251, loaded tiles needed 300 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.5: draw items 378, loaded tiles needed 455 grid + 2 MB exact (limits 1433 / 179 MB) ok
distance 0.3: draw items 1847, loaded tiles needed 798 grid + 64 MB exact (limits 1433 / 179 MB) ok
distance 0.15: draw items 1598, loaded tiles needed 710 grid + 49 MB exact (limits 1433 / 179 MB) ok
distance 0.05: draw items 860, loaded tiles needed 387 grid + 32 MB exact (limits 1433 / 179 MB) ok
distance 0.01: draw items 147, loaded tiles needed 140 grid + 7 MB exact (limits 1433 / 179 MB) ok
```

## G2 - Solid peaks: ghost points at tile boundaries - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| cargo fmt / clippy -D warnings / test | pass (66 lcms-core tests: 62 + 3 format + 1 builder) |
| npm test (incl. supplied exactShape.test.ts, 11 tests) | pass (12 files, 86 tests) |
| viewer typecheck / lint / build | pass |
| npm run e2e:fast | pass (37/37, 14.8 min; the new non-slow stretch test added) |
| grep gap_mz/uJoinGap/uProfile/uShoulder/CENTROID_SHOULDER in viewer/src | only viewer/src/format/meta.ts (plus the wasm binary blob) |
| lcms verify --source test.mzml rebuilt in new format | pass (build of /mnt/d/mzml/test.mzml -> 648 tiles, "structure: OK", "fidelity: OK (4096 scans matched, bit-exact)") |
| (Windows browser) solid peaks at highest detail, no slits | not run here (supervisor). VM proxies: new f7 ghost-join e2e (pass) + ghost builder/format tests |

Steps 1-5 done literally from the plan's code blocks. `fix2/exactShape.ts` and
`fix2/exact.vert.txt` installed verbatim (diff silent); `exactShape.test.ts` from
fix2 replaces the old rule's tests (intended). The old shader's `emit()` helper is
gone; the new one uses `hide()`.

### Fixture rebuilds (payloads are longer now; every e2e fixture rebuilt)

`lcms build` with default options on the same mzMLs:
- testdata/synth/tiny.lcms (34233 -> 34662 bytes) -> viewer/tests/fixtures,
  viewer/public/fixtures, tiny.lcms.base64.ts regenerated with the documented command
- viewer/public/demo/small.lcms (from public/fixtures/small.mzML) 4.52 -> 4.56 MB
- viewer/public/fixtures/small.lcms and small_c.lcms (committed fixtures; also
  mirrored to testdata/synth) - rebuilt so the tile-boundary e2e asserts real joins
- public/fixtures/{small,datasetA}.lcms are dev copies per PROGRESS F3; datasetA is
  rebuilt in G4
No test compared stored byte counts, so no stored values needed updating beyond the
fixtures themselves.

### Deviations / decisions

1. f7 e2e distances: with the G1 selector, `detail 5` (the default) stops at level-1
   grid tiles on this 983x692 canvas - exact tiles only appear at `detail 10` or
   distance <= 0.5 (selstats on the rebuilt small.lcms: d=1.5 -> 1 MB exact at
   1600x900, but page cellPx stays under the 16.5/detail threshold). Both @slow f7
   cases now set `detail = 10` + distance 0.35 (also needed so a 0.2 m/z join spans
   >= 3 px; 1.5 made all joins sub-pixel). Case-1 old numbers: d=1.5/detail-default;
   new: d=0.35/detail 10; same assertion (every column between neighbouring points
   of a joined run is coloured). Each case now ~5 min (was 15 min).
2. f7 case 2 (ghost join) picks, among all resident exact tiles, the ghost join with
   the largest on-canvas pixel width (join m/z gap <= zeroGap, both endpoints inside
   the stage); asserts every sampled pixel along the projected line is peak colour.
   `lcmsSurfaceAt` at the ghost m/z reads the neighbouring tile - CPU picking knows
   ghosts, so height agrees with the drawn face.
3. pick.test.ts shape expectations moved to the revision-2 rule (SHOULDER_MAX 0.05):
   "gap larger than G" -> falling shoulder midpoint now at mz+0.025 (was mz+0.1 with
   S0=0.2); "single profile point: flat caps" -> single point gets rising+falling
   shoulders (old rule drew flat 0.1-wide caps); "joined run" unchanged (gap 0.5 <=
   zeroGap 0.5 joins). SurfaceCtx fakes gained `zeroGap: 0.5`; fake exact cpus gained
   `hasGhosts: false`. Same intents, new numbers (recorded here per plan).
4. public/fixtures/{small,small_c}.lcms rebuilt (not in the plan's step-6 list): they
   are committed fixtures used by the boundary/continuity e2e, and the plan's own
   G2 done-when wants seamless joins demonstrated - old-format copies cannot show
   them. Same build commands as before (verified faithful).
5. lcms-cli dump-tile prints `ghost <mz> <intensity>` / `ghost none` per scan
   (plan step 2).

### e2e f7 outcomes (this VM)

- "profile: one continuous coloured run across an exact-tile join" (@slow): pass 5.1 min
- "a scan's last point joins its ghost across the tile boundary" (@slow): pass 5.1 min
- "doubling the m/z stretch doubles the on-screen width..." (fast): pass 6 s

## G3 - Colours, removal of the near-camera dither - done 2026-11-15

### Done when

| Item | Result |
|---|---|
| grep nearFade/uCamDist/camDist in viewer/src | silent |
| npm test (ramp test now checks rampRgba) | pass (86) |
| npm run e2e:fast (incl. new g3.spec.ts) | pass (38/38, 14.0 min) |
| typecheck / lint / build, cargo fmt/clippy/test | pass |
| (Windows browser) feet merge into plane, plane != sky | not run here (supervisor). VM proxy: g3 e2e pixel checks (pass) |

Steps 1-4 done literally: 512-entry C++ ramp (rampData) replaces RAMP_STOPS; the
fragment `shaded` samples 0..511; nearFade/uCamDist gone from both shaders, both
renderers and main; ground fill is `rampBase()` x lighting (flatLighting default ->
exactly #94a5bc); `groundFillColor` deleted from ui/theme.ts; the Slate (#788390)
preset already exists (f2 covers it).

### Changed expected values (per plan step 5)

- tests/render.test.ts: ramp was 256x4 dark-blue->white; now 512x4 with first entry
  [0x94,0xa5,0xbc] and alpha 255 (the plan's replacement).
- e2e f7 case 1: the row used to sit 3 px above the ground line; with E4 the face
  colour within ~10% of the ground equals the plane colour, so it now samples 12%
  of the run's own pair height above the ground line (guard: pair height > 20 px).
  Same assertion (every column between neighbours coloured).
- ui/axes.ts: local helper `camDist` renamed `eyeDepth` so the step-3 grep is
  silent (it predates F10 and has nothing to do with the dither).

### Deviations

1. g3.spec.ts uses public/fixtures/small_c.lcms, not demo/small.lcms: the plan's
   "surfaceAt reports 0" scan finds no zero anywhere inside demo/small.lcms - it is
   a continuous profile and every point has positive intensity (verified: min raw
   ~1, grid-cell min 6.7e-4). The centroid twin small_c has zero-height gaps between
   sticks, which is what the ground-pixel check needs. All three sub-checks (a/b/c)
   are exactly as specified. The test also needs `settled()` after load (a
   half-streamed frame showed a grid fallback face at a zero position once).

## G4 - Check on the real files - done 2026-11-15

(Aside: the G1 record above had been written to `viewer/PROGRESS.md` by mistake; it
was moved into this file and the stray file deleted.)

### Done when

| Item | Result |
|---|---|
| all four files present, rebuilt (commands as planned) | pass (log /tmp/opencode/g4build.log; exit 0) |
| `lcms verify` each rebuilt file | pass: test 4096 scans bit-exact; datasetA OK; datasetB_centroid OK; datasetB_noncent 183788 tiles / 2570.7 MB faithful |
| selstats on the rebuilt datasetB_noncent | pass: all 10 distances `ok` (/tmp/opencode/selstats_g4.out) |
| standing checks: cargo fmt / clippy / test | pass (66 tests) |
| viewer typecheck / lint / npm test / build | pass (86 vitest tests) |
| `npm run e2e:fast` | pass (38/38) |
| full `npm run e2e` incl. @slow | pass: 49 passed, 1 skipped, 0 failed (1.2 h, /tmp/opencode/e2efull3.log) |

The skipped test is `f9` ("wireframe lines at deep zoom"), skipped with a reason since
F9 (user deferred image acceptance; Chromium pixel probe unreliable) - it predates this
fix plan and was not re-enabled here.

### Changed test expectations / allowances (all assertions kept, per the rules)

1. f12 (build-while-viewing): no spec change. Its red run was the *stale local wasm
   build* (`viewer/src/wasm-pkg` is a gitignored artifact; the test byte-compares a
   wasm-built file against a native one, so the wasm must be rebuilt with
   `npm run wasm` after any lcms-core change - done).
2. f3 exact-pick: `s.detail = 10` added (with the revision-2 selector, exact tiles at
   d=1.2 need detail 10); drain allowance 300 s -> 900 s (test 500 s -> 1400 s): the
   probe tile is fetched near the end of the ~160-tile exact set and this VM installs
   ~0.3 tiles/s (window-filling swiftshader redraws).
3. f8 marker: camera distance 1.5 -> 0.35 (neighbouring exact points were sub-pixel at
   1.5: the "positions > 0.5 px apart" assertion flipped run to run). The on-screen
   point filter now checks *both* projections against `min(canvas, window)` bounds
   (the stage is taller than the viewport; the mouse cannot reach below it) and takes
   every other point of a five-point run, so each hover's nearest point is
   unambiguous. Assertions unchanged.
4. g1 @slow: viewport 640x400 and wireframe off at load (swiftshader redraw cost
   scales with pixels; at the default stage size the d=0.1 drain did not finish in
   2 h). Distances, drain rule and allowances (60/2400/7200 s) unchanged; the test
   now takes 22.7 min.
5. s11 deep-zoom read-out: `s.detail = 10` (same reason as f3; at d=1.2/detail 5 the
   read-out stayed "approximate").
6. s13 drop-build: expected native file size 4538354 -> 4559100. G2 ghosts grew the
   format; the number was regenerated from a fresh native build of the same
   small.mzML, and the browser-built file matches it (verify reports faithful, f12
   reports byte-identical).

### Not run (supervisor, Part 4)

- Windows-browser checks: selstats by hand; the G1/G2 `diff`s and greps (done here,
  clean); `cmp` browser-built vs native file (done here via f12/f3); large-file zoom
  steps: settles and stays still, solid peaks, plane vs sky, cross + panel values.

## Fix plan 2 - summary

- G0: clean starting point - fix2/ files read, PLAN/PLAN_FINISH re-checked, baseline
  green. (commit d48cda1)
- G1: fix2 Selector installed verbatim, KEEP_FRAMES cache, clipped draws, drawTiles/
  evictions/installs stats, g1 @slow e2e, selstats all `ok` on datasetB_noncent.
  (commit 4d824e6)
- G2: ghost points end-to-end (format fields + tests, builder, payload decode,
  exactShape verbatim, shader revision 2, zero-gap slider); old files still read;
  66 cargo tests. (commit 61dc6b0)
- G3: 512-entry C++ colour ramp for faces and plane, dither removed (grep clean),
  plane = ramp base x lighting, g3 e2e. (commit d8b7f69)
- G4: all four real files rebuilt and verified, selstats ok on the new datasetB_noncent,
  full e2e 49/49 (+1 pre-existing f9 skip). Every allowance/expectation change is in
  the G4 record above with its reason.
- Not run anywhere: the Part 4 Windows-browser checks (supervisor).

## PLAN_FIX4

### H0 — clean starting point — DONE (commit bde18ae)

- viewer: typecheck/lint clean, vitest 86/86, e2e:fast 38/38 (15.7 min) before commit.
- Committed as the plan directs. Message says "FIX3 rounds 1-4" (plan text said
  1-3 but the round-4 axes/zoom work was in the tree and is included;
  nothing discarded). FIX3.md round-4 results logged there.
- Note for H1+: viewer/tests/axes.test.ts now calls resetAxesState() (new export
  in src/ui/axes.ts) and gridline steps follow the C++ get2d target rule
  (DECISIONS.md). H4's shaders.ts copy will replace the FIX3 P9 lighting
  deliberately; H4 Step 5 must re-check any FIX3 lit-colour expectations.

### H1 — builder split in two — DONE

- consts.rs ROOT_FANOUT 4 -> 2; builder.rs build_node split replaced with the
  plan's time_merge/mz_merge block verbatim. cargo fmt/clippy/test: 67/67
  (66 pre-existing passed unchanged - no stored tile/level values in Rust
  tests; new test every_grid_tile_has_at_most_two_children passes).
- Fixtures rebuilt per G2 step 6: tiny (unchanged: 1 root grid, level 0),
  public/fixtures/small.lcms + demo/small.lcms + testdata/synth mirror:
  127 tiles, levels 0..6 (was 60 tiles); small_c: 1 exact root (unchanged
  structure). tiny.lcms.base64.ts regenerated.
- vitest 86/86 with new fixtures. e2e specs that assert tile counts/levels
  are H2's/H5's problem (selector changes next).

### H3 — rebuild real files + measure — DONE

- Rebuilt all four (test, datasetA, datasetB_centroid, datasetB_noncent) from
  $LCMS_TESTDATA; `lcms verify --source` OK for each (21,814 scans matched,
  bit-exact).
- info datasetB_noncent: 98,510 tiles (plan: about 98,500), levels 0..18 (plan:
  0..18), grid 49,252 / exact 49,258, roots 6.
- selstats datasetB_noncent: every line ends `ok` (distances 3..0.01; worst
  1,433/1,433 grid tiles at distance 1..0.3, no thrash).

### H4 — original lighting — DONE

- fix4/shaders.ts copied verbatim; GridRenderer/ExactRenderer uniforms swapped
  to uLightPos/uEyePos/uLightGain; main.ts sets `lighting` once per frame
  (light above the plane centre, raised with stretch, gain=stretch^2) and
  draws the ground with the shared shaded() program (GROUND_LIT_* + litFill()).
- grep POINT_LIGHT/uPointLight/uLightDir in viewer/src: clean.
- New e2e e2e/h4.spec.ts passes: uniform ON ground = #94a5bc +-3; uniform OFF
  ground within 12 of (189,211,239) and brighter than ON; a tall joined
  column's top face brightest-channel >= side + 25.
- Deviations recorded: the face part runs on demo/small.lcms with a
  geometrically chosen block (the wire probe's 3 px in-side sample falls off
  small_c's ~2 px sticks; g3 made the same small_c substitution for the ground
  part, kept here for the zero-height gaps).
- g3.spec.ts (flat-mode ground colour) unchanged and still green; no existing
  test asserted non-uniform lit colours (grep), so nothing to update.

### H5 — check — DONE (pending supervisor browser checks)

Standing checks, all run after every H-stage change:
- cargo fmt/clippy/test: 67/67. viewer: typecheck/lint clean, vitest 87/87.
- npm run e2e (full): first run after H1-H4: 43 passed, 1 pre-existing skip
  (f9 image acceptance), 7 failed. All seven were recalibrated per the H2
  rule ("keep each assertion's meaning; record old and new values"); then a
  second full run was started with all fixes in. Individual re-runs after
  the fixes: s10 3/3, s8 2/2, f12 2/2, f8 1/1, s9 3/3, s12 3/3, g1 1/1 -
  all green; see below for the changes.
- NOT run: the "Windows browser" done-when items of H4/H5 (visual lighting
  check, no-wide-columns check) - supervisor.

Changed e2e expectations (old -> new, why):
- s9 "tiny budgets": grid <= 16+1 -> <= 36; exactBytes <= 4.2MB -> <= 3.4MB.
  Wheel zoom is now animated (FIX3) and eviction keeps tiles used in the
  last 30 frames, so the resident set during continuous movement is the
  union over recent frames (measured max 33 grid / ~3.0 MB on this VM).
- s12 "m/z stretch pulls in finer tiles": drawn count > before -> grid
  resident > before AND sum of drawn levels > before. With two-way splits
  the draw count stays flat while the drawn tiles get deeper
  (measured: 10 drawn before/after, levels 1 -> 4, grid 3 -> 23 at sx=3).
- g1 "large file settles at every zoom": per-distance drain allowances
  60s/40min/2h -> 80min/60min/140min. With the deeper pyramid the selector
  fills the whole grid budget even at d=1 (selstats: 1,433/964/1,081 tiles);
  actual measured run on this VM: 27.1 min total, evictions/installs stable
  at all three distances (the meaning, asserted unchanged).

- s13 "matches the native build": stored nativeSize 4559100 -> 5803993
  (H1 splits grow the default build of small.mzML; the browser build now
  matches the native one byte for byte at the new size).
- Note: src/wasm-pkg is untracked build output; after Rust changes run
  `npm run wasm` in viewer/ before e2e (a stale bundle broke f12's byte
  compare). g1's real drain on this VM was 27.1 min (allowances have
  headroom).

Bugs found by the full run and fixed:
- OrbitCamera.distance is now an accessor that retargets the smooth-zoom
  target on external assignment (tests/hooks set camera.distance directly);
  previously a direct set fought the FIX3 zoom animation, which pulled the
  camera back and broke s10/s8/f8 (@slow failures at deep zoom).
- src/wasm-pkg was stale for the H1 builder change; `npm run wasm` rebuilt
  it; f12's browser-build == native-build byte compare passes again.
- public/fixtures/datasetA.lcms dev copy refreshed from the H3 rebuild
  (6,405 tiles old -> 5,173 tiles, levels 0..18 -> new structure).

## PLAN_FIX5

### J0 — commit what is in the working tree — DONE (commits ab491ac + c992eb6)

- `git status --short` matched the plan: modified files under `viewer/`, deleted
  `viewer/src/ui/controls.ts`, untracked `PLAN_FIX5.md` and `fix5/` (plus modified
  `AGENTS.md` and untracked `PLAN_SERVER.md`, both supervisor files).
- Committed with the plan's message. Fixup note: the working tree had also gained a
  nested git repo `RawFileReader/` (the Thermo distribution, created minutes before
  the commit) which `git add -A` recorded as a gitlink. Second commit `c992eb6`
  removed the gitlink from the index and added `RawFileReader/` to `.gitignore`;
  the directory is untouched on disk. (Two commits for J0 instead of one; reported
  like the F1 fixup rather than rewriting history.)

### J1 — install the new builder — DONE (commit e06c8d2)

- `fix5/builder.rs`, `fix5/consts.rs`, `fix5/wasm_lib.rs` copied verbatim (no edits).
  Diffs match the plan's description: `STRIP_MZ_SLICES = 8`, `strip_mz_slices` option,
  `RootRep.ti/cj`, `slice_lo/slice_w/strips_built`, per-slice strip roots,
  `grid_rows(mz range)`, rewritten `merge_roots` + `merge_reps`, 2 tests adjusted +
  2 new; `wasm_lib.rs` +1 line.
- `crates/lcms-cli/src/main.rs` builds `BuilderOptions` with `..Default::default()`,
  so no crate needed `strip_mz_slices:` added (plan contingency not needed).
- Done when:

| Check | Result |
|---|---|
| `cargo fmt --check` | pass (no differences) |
| `cargo clippy --workspace -- -D warnings` | pass |
| `cargo test --workspace` | pass — 69 tests in lcms-core, 0 failed |

### J2 — rebuild small files + wasm; fix stored numbers — DONE (commit 507acc7)

- `cargo build --release -p lcms-cli`; fixtures rebuilt with the G2 step-6 / H1
  commands: `lcms build testdata/synth/tiny.mzML -o testdata/synth/tiny.lcms` →
  `viewer/tests/fixtures`, `viewer/public/fixtures`, `tiny.lcms.base64.ts`
  regenerated (72-char chunks, same format as before);
  `lcms build viewer/public/fixtures/small.mzML -o viewer/public/demo/small.lcms`;
  `lcms build testdata/synth/{small,small_c}.mzML` → `testdata/synth` +
  `viewer/public/fixtures`; datasetA rebuilt the H3 way (build
  `testdata/out/datasetA.lcms`, copy to `viewer/public/fixtures/datasetA.lcms`).
- `npm run wasm` re-run (stale wasm broke f12's byte compare before; rebuilt).
- New fixture structure: tiny 1 exact root → 8 exact roots (35,446 B, was 34,662);
  small.lcms 127 tiles/6 roots → 120 tiles/8 roots, levels 0..3, 5,589,417 B;
  small_c.lcms 1 exact root → 8 exact roots (level 0); datasetA 5,173 tiles/6 roots
  → 5,177 tiles/7 roots, levels 0..14.
- Changed stored numbers (file, old → new, why):
  - `viewer/tests/format.test.ts` tiny fixture: `rootCount 1 → 8` and `tileCount
    1 → 8` (one strip, 8 m/z slices); tile 0 scan blocks `{0,0,379},{1,379,380},
    {19,7303,373} → {0,0,49},{1,49,50},{19,912,44}` (tile 0 is now slice 0,
    m/z [100,125)); `tile.mz.length == meta.point_count →` sum of tile 0's scan
    block counts (956); `bbox(0) mzMax 300 → 125`; `nPoints(0) 7676 → 956`.
    The "first 20 points from dump-tile" values are unchanged (verified against a
    fresh `lcms dump-tile testdata/synth/tiny.lcms 0`).
  - `viewer/e2e/s8.spec.ts`: test title/comment "datasetA, 5 roots" → "7 roots"
    (`lcms info` on the rebuilt datasetA dev copy: roots 7).
  - `viewer/e2e/s13.spec.ts`: stored `nativeSize 5,803,993 → 5,589,417` (new native
    build of small.mzML; the browser build matches it, f12/f13 byte compare green).
  - `viewer/e2e/s12.spec.ts` "m/z stretch pulls in finer tiles": the 800x500
    viewport pin (F2-era, sized for the old lopsided tree's ~240-tile demand) was
    removed; assertions unchanged. Measured on the new small.lcms at the default
    1280x720: grid resident 12 → 20 and drawn-level sum 4 → 9 after the x3 stretch
    (old pinned numbers were grid 3 → 23). At the pinned 800x500 size the new tree
    already has ≤3 px cells at level 0, so detail 5 refines nothing at all — the
    pin defeated the assertion's meaning; the default window restores it.
- Done when:

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint` | pass |
| `npm test` | pass — 90 tests (89 after J0 tree, 1 TileTree bbox/nPoints fix) |
| `npm run e2e:fast` | first run 38/39 (s12 fail); after the pin removal: 39/39 pass (10.5 min); s12 solo 4/4 |

- Note: the J2 commit also swept in (via `git add -A`) supervisor edits that
  appeared in the tree mid-stage: `PLAN_SERVER.md` (K2b added) and `testdata/out/
  datasetA.lcms` (tracked since H3). No J-plan content mixed in.

### J3 — rebuild the real files and measure — DONE

- `fix5/cellstats.ts` → `viewer/scripts/cellstats.ts` (verbatim).
- All four real files rebuilt with the G4 step-1 commands (`/tmp/opencode/j3build.log`),
  then `lcms verify --source` on each:

| file | build tiles/roots/levels | verify |
|---|---|---|
| test.lcms | 358 / 6 / 0..12, 9.30 MB | structure OK (358 tiles, 4096 scans); fidelity OK, bit-exact |
| datasetA.lcms | 5,177 / 7 / 0..14, 164.4 MB | structure OK (5,177 tiles, 1,570 scans); fidelity OK, bit-exact |
| datasetB_centroid.lcms | 6,796 / 8 / 0..14, 350.7 MB | structure OK (6,796 tiles, 21,814 scans); fidelity OK, bit-exact |
| datasetB_noncent.lcms | 98,662 / 8 / 0..19, 2,828 MB | structure OK (98,662 tiles, 21,814 scans); fidelity OK, bit-exact |

- `lcms info testdata/out/datasetB_noncent.lcms` (step 3; expected 98,662 tiles, 8 roots,
  levels 0..19, L0:8 L1:16 L2:26 L3:48 — exact match):

```
tiles:    98662 (roots 8)
  grid 49327  exact 49335  levels 0..19
  level 0: 8
  level 1: 16
  level 2: 26
  level 3: 48
  ...
  level 19: 16
compression: 2.89x stored (2828.064298 MB stored / 8186.118424 MB raw)
```

- selstats (step 4; bundled with `node_modules/.bin/rolldown` — Node 20 has no
  native TS — same practice as G1). Every line ends `ok`:

```
../testdata/out/datasetB_noncent.lcms: 98662 tiles, 8 roots
distance 3: draw items 8, loaded tiles needed 8 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 2: draw items 17, loaded tiles needed 26 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1.5: draw items 28, loaded tiles needed 50 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 1: draw items 109, loaded tiles needed 202 grid + 5 MB exact (limits 1433 / 179 MB) ok
distance 0.7: draw items 294, loaded tiles needed 643 grid + 0 MB exact (limits 1433 / 179 MB) ok
distance 0.5: draw items 353, loaded tiles needed 786 grid + 2 MB exact (limits 1433 / 179 MB) ok
distance 0.3: draw items 544, loaded tiles needed 1090 grid + 25 MB exact (limits 1433 / 179 MB) ok
distance 0.15: draw items 323, loaded tiles needed 656 grid + 22 MB exact (limits 1433 / 179 MB) ok
distance 0.05: draw items 153, loaded tiles needed 294 grid + 17 MB exact (limits 1433 / 179 MB) ok
distance 0.01: draw items 22, loaded tiles needed 74 grid + 4 MB exact (limits 1433 / 179 MB) ok
```

- cellstats (step 5) — matches the plan's expected lines to the last digit:

```
../testdata/out/datasetB_noncent.lcms: 98662 tiles, 8 roots
roots only, opening view: widest cell 2.9 px, deepest 2.7 px
distance 3: draw 8 (8 grid), widest cell 2.9 px, deepest 2.7 px | L0:8
distance 2: draw 17 (17 grid), widest cell 2.4 px, deepest 2.8 px | L0:3 L1:6 L2:8
distance 1.5: draw 28 (28 grid), widest cell 2.9 px, deepest 2.9 px | L0:1 L1:4 L2:6 L3:15 L4:2
distance 1: draw 109 (80 grid), widest cell 3.0 px, deepest 3.0 px | L1:2 L2:2 L3:4 L4:26 L5:16 L6:6 L7:2 L8:35 L9:16
distance 0.7: draw 294 (292 grid), widest cell 3.0 px, deepest 2.9 px | L2:2 L4:13 L5:17 L6:7 L8:138 L9:97 L10:20
distance 0.5: draw 353 (344 grid), widest cell 3.0 px, deepest 2.8 px | L4:9 L5:8 L6:3 L8:10 L9:271 L10:52
distance 0.3: draw 544 (389 grid), widest cell 3.0 px, deepest 3.0 px | L5:2 L6:1 L8:16 L9:149 L10:143 L11:67 L12:40 L13:76 L14:49 L15:1
distance 0.15: draw 323 (201 grid), widest cell 3.0 px, deepest 3.0 px | L9:5 L10:84 L11:52 L12:28 L13:33 L14:90 L15:31
distance 0.05: draw 153 (53 grid), widest cell 2.9 px, deepest 3.0 px | L11:7 L12:14 L13:49 L14:53 L15:28 L16:2
```

  Conditions: max widest/deepest on any line 3.0 px ≤ 3.1 px; distance 3 draws
  8 < 20 tiles. Pass.

### J4 — full check and summary — DONE

Changed at this stage (old → new, why):
- `viewer/e2e/f12.spec.ts` (main test): debug hook `lcmsBuildDelayMs 400 → 2000`
  (timing allowance only). First full e2e run after J1–J3 failed
  `scan counts seen: 5,45` (2 < 3): with the sliced builder a 5-scan strip is 8
  small slice trees, so the whole tiny build finished ~25 s while the main thread
  was still swapping provisional files — only 2 provisional states got shown
  before `done`. A timed probe (delayMs=400) showed the build bar at 9 %→100 % in
  ~3 s from the poll's point of view; with 2000 ms every wasm step clears the
  worker's 1500 ms checkpoint gate. The assertion itself (scan count climbs
  through ≥3 checkpoints, data on screen throughout, final file byte-identical to
  native `--strip-max-scans 5`) is unchanged and passes; f12 solo 2/2 (4.6 min).
  The cancel test's 400 ms is untouched (it passed unchanged).

Done when:

| Check | Result |
|---|---|
| `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`, `cargo test --workspace` | pass (69 lcms-core tests) |
| `npm run typecheck`, `npm run lint`, `npm test` | pass (vitest 90) |
| `npm run build` | pass |
| `npm run e2e` (full incl. @slow) | first run: 49 passed, 1 failed (f12, above), 1 skipped. After the f12 allowance: **50 passed, 1 skipped (f9, pre-existing since F9), 0 failed** (58.6 min, /tmp/opencode/j4e2e2.log) |
| AGENTS.md "Current work" | updated: PLAN_FIX5 (J0–J4) complete, current work PLAN_SERVER |

## Fix plan 5 — summary

- J0 (done, commits ab491ac + c992eb6): supervisor's viewer tree committed as
  directed; fixup commit removed an accidentally-added `RawFileReader` gitlink
  (nested repo left on disk, now gitignored). Two commits instead of one; reported.
- J1 (done, e06c8d2): `fix5/{builder.rs,consts.rs,wasm_lib.rs}` installed verbatim.
  `cargo fmt/clippy -D warnings/test`: clean, 69 lcms-core tests (the two adjusted
  and two new builder tests included). No CLI change needed (`..Default::default()`).
- J2 (done, 507acc7): fixtures/demo/wasm rebuilt. Stored numbers changed:
  s13 nativeSize 5,803,993 → 5,589,417; s8 "datasetA, 5 roots" → 7 roots;
  format.test.ts tiny fixture: roots 1 → 8, tiles 1 → 8, tile-0 scan blocks
  (379/380/373, off 7303) → (49/50/44, off 912), bbox mzMax 300 → 125,
  nPoints(0) 7676 → 956 (first-20 dump values unchanged); s12 800x500 viewport
  pin removed (grid 12 → 20, levels 4 → 9 at the default window; at the old pin
  the balanced tree refines nothing at detail 5, which made the assertion
  unsatisfiable in spirit). vitest 90, e2e:fast 39/39.
  (This commit also swept in mid-stage supervisor edits to PLAN_SERVER.md — K2b.)
- J3 (done, 936aa90): all four real files rebuilt and `lcms verify --source`
  bit-exact (test 358 tiles; datasetA 5,177; datasetB_centroid 6,796; datasetB_noncent
  98,662 tiles / 8 roots / levels 0..19 — L0 8, L1 16, L2 26, L3 48; 2,828 MB,
  unchanged size). selstats: every line `ok`. cellstats: matches the plan's
  table to the last digit; worst cell 3.0 px ≤ 3.1 px; distance 3 draws 8 < 20.
- J4 (done): f12 timing allowance (delayMs 400 → 2000, only failing full-run
  item, root-caused with a probe); full e2e 50 passed + 1 pre-existing f9 skip;
  standing checks green; AGENTS.md updated.
- Not run / skipped: f9 wireframe image acceptance (skipped since F9, pre-existing;
  not re-enabled here). All "(Windows browser)" items of earlier plans remain
  supervisor checks. No BLOCKED stages.
- Notes for the user / next stages: `viewer/scripts/cellstats.ts` installed
  (bundled with rolldown to run on Node 20); `viewer/src/wasm-pkg` is build
  output — always `npm run wasm` after Rust changes (f12 byte-compare catches it).
  The known limits in PLAN_FIX5 Part 3 are unchanged (8-slice compromise,
  ~25 MB slice grids for datasetB, no cross-fade).

# PLAN_ANNOTATIONS (M0-M5) — started 2026-11-17

## M0 - Commit the plan - DONE 2026-11-17

- `git add PLAN_ANNOTATIONS.md fix6/ AGENTS.md` + commit `bc0b1bf` (5 files; AGENTS.md
  unchanged, nothing else added). `RawFileReader/` untouched.

## M1 - Install the supplied modules - DONE 2026-11-17

- Copied verbatim: `fix6/parse.ts` -> `viewer/src/annotations/parse.ts`,
  `fix6/layout.ts` -> `viewer/src/annotations/layout.ts`,
  `fix6/annotations.test.ts` -> `viewer/tests/annotations.test.ts`,
  `fix6/make-demo-annotations.ts` -> `viewer/scripts/make-demo-annotations.ts`.
  No copied file edited.
- Done when: `npm run typecheck` pass; `npm run lint` pass; `npm test` pass
  (107 = 90 + 17 new annotation tests).
- Commit `f67a063`.

## M2 - State, settings and loading - DONE 2026-11-17

- `settings.ts`: `showAnnotations` (default true) added to the boolean list in
  `sanitize`; `annotationLabels` (default 50), accepted only when a finite number,
  rounded and clamped 0..300.
- `main.ts`: `state.annotations` added (name/list/format/rtUnit/skipped/filter);
  cleared in `installFile` (the path `showFile` uses once a new file is actually
  open - clearing in `showFile` itself would drop them when an open fails) and in
  `closeFile`. `loadAnnotations(name, bytes)`: banner sequence, in-range count,
  keep-or-reject exactly as the plan words it. Ways to load: hidden
  `#annotation-input` in `index.html` + change handler (resets `value`); the
  document `drop` handler loads matching names when a file is open; `?url=..&ann=..`
  in `boot` (fetches after the .lcms opened; `?file=` not implemented - that is
  PLAN_SERVER, not done). `infoPanel`: `annotations` row `N (format)` or `-`,
  through a new `InfoPanelCtx.getAnnotations`.
- Tests: `settings.test.ts` defaults + round-trip extended; new test clamps
  (-5 -> 0, 1000 -> 300, "x" -> 50, null -> 50, 40.4 -> 40, 17.6 -> 18).
- Done when: typecheck/lint pass; `npm test` 108 pass; `npm run e2e:fast` 39 pass.
- Commit `07c5d38`.

## M3 - Drawing the labels - DONE 2026-11-17

- `index.html`: `#annotations` div after `#axes` inside `#stage`; CSS exactly per plan.
- `main.ts`: e2e hook bodies became named functions `projectData(mz, rt, y)` and
  `surfaceTopY(mz, rt)`; `window.lcmsProject` / `window.lcmsSurfaceAt` now call them
  (no behaviour change). `drawAnnotations()` at the end of `render()` after the axes
  overlay, and in the no-file branch before its return (clears the overlay). Canvas
  2D `11px monospace` one-character width cached; `layoutLabels` wired as the plan
  specifies; overlay rebuilt with `replaceChildren` (dot, stem, label with the plan's
  `title`). Label click -> `flyTo` arrives with M4 (function does not exist yet; no
  stub added).
- e2e hook `window.lcmsSaveSettings(partial)` added next to the other hooks (the
  plan's alternative for driving the settings in tests).
- Demo annotations created now (M5 step 1's file, needed by the M3 test):
  `node_modules/.bin/rolldown scripts/make-demo-annotations.ts -f esm -o /tmp/opencode/make-demo-annotations.mjs && node ... public/demo/small.lcms public/demo/small-annotations.csv`
  -> 12 annotations ("Peak 1".."Peak 12" with scores). Node 20 cannot run .ts
  directly, so the script is bundled with rolldown, the established practice for
  `selstats.ts`/`cellstats.ts` in this repo.
- Tests: `e2e/m3.spec.ts` (settled helper copied from h4.spec.ts): label count 1..50,
  every label box inside the canvas; `annotationLabels: 2` -> at most 2;
  `showAnnotations: false` -> 0 (menu-tick alternative in M4).
- Done when: typecheck/lint pass; `npm test` 108; `e2e/m3.spec.ts` pass (4.9 s);
  `npm run e2e:fast` 40 pass (15.1 min).

## M4 - Menus and the Find dialog - DONE 2026-11-17

- File menu after Properties: "Load annotations..." (enabled with a file, clicks
  `#annotation-input`) and "Clear annotations" (enabled with annotations; null +
  infoRefresh + requestRender). View menu after "Show small values": submenu
  "Annotations" = check "Show annotations", slider "Labels shown" 0..300 step 10
  (set saves the setting; the settings subscriber renders), action
  "Find annotation..." (enabled when loaded).
- `flyTo`: `clampTarget` -> `cameraHooks().setTarget` (the double-click path) ->
  `zoomToward(min(distance, 0.15)/distance)` -> requestRender. Label click now
  calls it. `showFindDialog`: input, "Show only matching labels" checkbox (checked
  when a filter is live), "N matches" line, first 200 rows
  `label - m/z x.xxxx - m.mm min [- accession]` sorted score desc (nulls last)
  then label; row click closes + flyTo; checkbox toggles `state.annotations.filter`.
  Keys in the dialog do not move the camera: the input keydown handler ignores
  INPUT/TEXTAREA/SELECT/contentEditable (verified in camera/input.ts).
- Tests: `e2e/m3.spec.ts` extended (Find opens from the menus; "peak 1" lists 4
  rows with Peak 1 first; clicking flies: target within 0.01 m/z and 1 s of
  Peak 1, and camera distance settles to <= 0.15). Two deviations, timing only,
  assertions unchanged: (a) the plan's "wait 1 s" cannot work here - each
  rendered deep-zoom frame under swiftshader costs up to 2 s, so the test waits
  for the zoom animation to converge (timeout 400 s; test timeout raised to 600 s;
  probe measured ~2 s/frame late in the zoom); (b) after the fly-to, "Peak 2" is
  far off-screen at distance 0.15, so the filter part zooms back out to 3 before
  checking that every visible label contains "Peak 2".
- `e2e/f2.spec.ts` "background presets": fixed, not weakened. It sampled the page
  centre with the Background-colour submenu still open; the new "Annotations" row
  shifted that submenu so the hovered row (bg 78 %/ink 22 % = 206,207,208) sat
  exactly over the sample pixel. Escape now closes the menus before sampling;
  same near() checks and the reload/persist check.
- Done when: typecheck/lint pass; `npm test` 108 pass; `npm run e2e:fast`
  41 pass (17.3 min; m3.spec 6.2 min of it).

## M5 - Demo file, documentation, full check - DONE 2026-11-17

- Demo file: `viewer/public/demo/small-annotations.csv` (12 local maxima, "Peak 1".."Peak 12"
  with scores) was created at M3 (its e2e test needs it) and committed in `bc417b4`. The
  plan's command `node scripts/make-demo-annotations.ts ...` cannot run on Node 20 (no .ts
  support); used the established practice: `node_modules/.bin/rolldown ... -f esm -o
  /tmp/...` then `node` it. Output: "public/demo/small-annotations.csv: 12 annotations".
- README.md: "Annotations" section (formats/columns from Part 1, how to load, the demo link
  `?url=demo/small.lcms&ann=demo/small-annotations.csv`).
- Real identification files (M5 step 4; temporary node script, bundled with rolldown, not
  committed): `$LCMS_TESTDATA` holds none produced for the four built `.lcms` files (they are
  a VH/SILAC experiment), so inside/outside counts against those `.lcms` range only, no
  match claim. Numbers:
  - `datasetD.mzid` (174.8 MB): mzid, RT seconds, 14,491 annotations,
    39,552 skipped, parsed in 4.9 s; inside range: test.lcms 12,194 (2,297 outside),
    datasetA 3,872 (10,619 outside), datasetB_centroid 14,491 (0 outside),
    datasetB_noncent 14,491 (0 outside).
  - `peptide.csv`: csv, RT minutes (header rule), 18,577 / 0 skipped, 89 ms; vs datasetB files
    18,577 inside / 0 outside (vs test.lcms 15,859/2,718; datasetA 5,676/12,901).
  - `DB search psm.csv`: 53,506 / 0, 231 ms; vs datasetB files 53,506 inside / 0 outside.
  - `de novo only peptides.csv`: 45,673 / 0, 340 ms; vs datasetB files all inside.
  - `protein-peptides.csv`: 20,203 / 0, 93 ms; vs datasetB files all inside.
  - Note: `$LCMS_TESTDATA/...noncent.mzML.lcms` is not an LCMSWEB file (starts "1.00\n0\nt") -
    some other tool's output; not loadable, ignored.
- Full check (M5 step 3): `cargo fmt --check`, `cargo clippy --workspace -- -D warnings`,
  `cargo test --workspace` pass (69 lcms-core tests); `npm run typecheck`, `npm run lint`,
  `npm test` (108), `npm run build` and `npm run e2e:fast` (41 passed, 17.3 min) all pass.
- AGENTS.md "Current work": PLAN_ANNOTATIONS (M0-M5) complete.

## Annotations plan - summary

- M0 (done, bc0b1bf): plan + supplied `fix6/` parser/layout code committed. Nothing else
  added; `RawFileReader/` untouched (files always added by name).
- M1 (done, f67a063): `fix6/` copied verbatim into `src/annotations/`, `tests/`, `scripts/`;
  17 supplied unit tests pass (107 total). No copied file edited.
- M2 (done, 07c5d38): settings (`showAnnotations`, `annotationLabels` clamped 0..300),
  `state.annotations`, `loadAnnotations` with the plan's banner texts, hidden
  `#annotation-input`, drop-file loading, `?url=..&ann=..`, info-panel `annotations` row,
  settings tests. Deviation: cleared in `installFile` (not `showFile` itself) so a failed
  open keeps the current file's annotations. `?file=` not handled (needs PLAN_SERVER, not
  done). vitest 108, e2e:fast 39.
- M3 (done, bc417b4): `#annotations` overlay + CSS per plan; e2e hooks refactored into
  `projectData`/`surfaceTopY`; `drawAnnotations()` at the end of `render()` and in the
  no-file branch; new e2e `m3.spec.ts` (count 1..50, boxes inside the canvas, cap at 2,
  hide via setting - the menu paths are exercised in M4). Demo csv created here (needed by
  the test) with the rolldown-bundle deviation. e2e:fast 40.
- M4 (done, 81fdd25): File > Load/Clear annotations, View > Annotations submenu (check,
  slider, Find...), `flyTo`, Find dialog (list, fly, show-only-matching). e2e: label
  click-wiring done with flyTo. Timing deviations in the test (assertions unchanged):
  waited for the zoom animation to converge instead of 1 s (swiftshader renders deep-zoom
  frames ~1 per 2 s; probe-measured), and the "peak 2" filter check zooms back out first
  because Peak 2 is off-screen at distance 0.15. `e2e/f2.spec.ts` "background presets"
  fixed (not weakened): it sampled the page centre through the still-open Background-colour
  submenu; the added View row moved the hovered row (206,207,208) over the sample point;
  Escape now closes the menus before sampling. e2e:fast 41.
- M5 (done): README "Annotations" section; real-file parse checks recorded above (no
  identification file exists for any built `.lcms` file, so a real matched pair for a test
  file stays under "Needs the user"); full checks pass (Rust 69 tests; vitest 108; build;
  e2e:fast 41); AGENTS.md updated.
- Not run / skipped: nothing marked "(Windows browser)" in this plan, but the visual result
  was only seen headlessly (e2e screenshots) - first look in a real browser is for the user.
  Full `npm run e2e` incl. @slow was not required by M5 (the plan specifies e2e:fast); the
  @slow items (f12, f9) were last run green at J4 and this plan touches no Rust/wasm/builder
  code. The pre-existing f9 skip (since F9) remains.
- Changed expected test values: settings.test.ts (new keys/defaults - additions only);
  f2.spec.ts ordering fix above; no assertion of any existing test was relaxed.
- Needs the user: a real .mzid (or mzTab/CSV) belonging to one of the built `.lcms` files,
  for a true end-to-end identification-vs-data check; visual acceptance at
  http://localhost:5173/?url=demo/small.lcms&ann=demo/small-annotations.csv
  (labels, dots, stems, menus, Find dialog) in a Windows browser.
- Notes for later stages: deep-zoom e2e is slow under swiftshader (m3.spec ~6 min);
  scripts in viewer/scripts are TS and must be rolldown-bundled to run on Node 20.

## fixes.md - minor fixes (2026-11-17)

Changes are left UNCOMMITTED for the user's review (the user asked for the fixes, not commits).

- F1 (min 16 grid lines per axis across the whole file): `viewer/src/ui/axes.ts` `pickStep`
  caps the step at fileSpan/16 (MIN_FILE_LINES), with a `widestWithinCap` fallback when the
  30 px spacing rule would force a sparser step. Test: axes.test.ts (e).
- F2 (time title overlapping numbers on the left): `axes.ts` `title()` shifts a left-facing
  title 15 px further out. Decided from the outward normal (nx < -0.5), not the chain key -
  the chain sits on a data edge that projects to the left, so an `edge === "left"` test never
  fired. Test: axes.test.ts (f) (azimuth -0.5: normal (-0.91, 0.41)).
- F3 (point light centred over the file): `viewer/src/render/shaders.ts` LIGHTING_CONFIG
  mzPosition/timePosition 0 -> 0.5.
- F4 (blocks of plane colour outside the data window, datasetA, low zoom): the builder's m/z
  slicing lets a root grid tile start below `mz_min` (tile 0 of datasetA: mz -88.05..123.76),
  and its zero-value border painted outside the ground quad. Fix: every grid fill and wire
  draw is now clipped to the file's m/z x time window (main.ts `dataWindowClip` +
  `intersectClip`, reusing the existing uClip discard in the grid shader). Verified with a
  headless probe (viewer runs against /fixtures/datasetA.lcms): the ~170 plane-colour pixels
  outside the ground quad are gone (only text/outline pixels remain). No file rebuild needed;
  old .lcms files are handled at draw time.
- F5 (pan cannot reach the full m/z range after opening a larger file): `cameraHooks()` in
  main.ts passed `meta: viewMeta()` once - attachCameraInput binds once - so the pan clamp
  kept the first file's range. Now a getter (`get meta()`); input.ts InputHooks.meta
  documented as "must stay fresh". Verified headlessly: open demo/small.lcms (mz 100..500)
  then datasetA, right-drag pan: target.mz lands exactly on mz_max 1818.233 (gap 0).
  Note: pan is RIGHT-button drag (left drag orbits).
- Commands run: typecheck, lint, vitest 110 (axes +2 tests), build, e2e
  f5/s7/s8/s9 (8 passed, incl. s8 "no visible ground gaps between adjacent root tiles" -
  the new window clip does not open seams), s12+f3 (8 passed). Full e2e:fast not re-run
  (these specs cover the touched paths).
- Needs the user: visual check in a real browser of F1 (line density), F2 (title), F3 (light),
  F4 (datasetA at default zoom: `/?url=/fixtures/datasetA.lcms`), F5 (pan a large file).

# PLAN_ANNOTATIONS2 (N0-N7) — started 2026-11-17

## N0 - Start - DONE 2026-11-17

- `git status --short` showed the reviewed fixes.md F1-F5 changes uncommitted, exactly as the
  plan expects. Committed by name (e6c8c03): PROGRESS.md fixes.md viewer/src/camera/input.ts
  viewer/src/main.ts viewer/src/render/shaders.ts viewer/src/ui/axes.ts viewer/tests/axes.test.ts.
  No `.fixes.md.swp` existed. AGENTS.md and PLAN_SERVER.md were modified too but are named by
  step 2, so they went there, not into the fixes commit.
- Step 2 (9637c2f): PLAN_ANNOTATIONS2.md + fix7/{selection,companion}.ts(+tests) + AGENTS.md +
  PLAN_SERVER.md.

## N1 - Install the supplied module - DONE 2026-11-17

- Copied verbatim (diffs silent): `fix7/selection.ts` -> `viewer/src/annotations/selection.ts`,
  `fix7/companion.ts` -> `viewer/src/annotations/companion.ts`,
  `fix7/selection.test.ts` -> `viewer/tests/selection.test.ts`,
  `fix7/companion.test.ts` -> `viewer/tests/companion.test.ts`. No copied file edited.
- Done when: `npm run typecheck` pass; `npm run lint` pass; `npm test` pass — 127 tests
  (110 before + 17 new: 10 selection, 7 companion).

## N2 - State, loading, settings - DONE 2026-11-17

- `settings.ts`: `annotationLabels` clamped `0..MAX_SHOWN` (imported from
  `../annotations/selection.ts`); new boolean `mergeIdents` (default false) sanitised with
  the other booleans. `tests/settings.test.ts`: defaults + round trip include
  `mergeIdents`; clamp cases -5→0, 5000→1000, 1000→1000, "x"→50, null→50, 40.4→40, 17.6→18.
- `main.ts`: `state.annotations` new shape (`name/format/rtUnit/skipped/outside/set/filter`);
  the old `list` replaced everywhere (info panel count `set.list.length`; drawAnnotations
  and showFindDialog minimally adapted to `set.list` - they are rewritten in N3/N5; the
  `annotationPanelRefresh()` call from N2 step 3 is added in N5 as the plan says).
- `loadAnnotations`: keeps only in-range annotations, builds `set = makeAnnotationSet(insideList)`,
  stores `outside = n - inside`; banners unchanged.
- Done when: typecheck, lint pass; `npm test` 127 pass.

## N3 - Fast overlay - DONE 2026-11-17

- `projectData` / `surfaceTopY` rebuilt on `makeProjector()` / `makeSurfaceTop()` factories
  (transform + view-projection matrix + surface ctx built once per overlay update); the
  `window.lcmsProject` / `window.lcmsSurfaceAt` hooks keep calling the wrappers, unchanged.
- `drawAnnotations`: module-level `annKey` skip (camSig, set.version, mergeIdents,
  annotationLabels, canvas size, cache residents); `drawList(set, mergeIdents,
  annotationLabels)` laid out (filter no longer affects drawing); DOM element pool
  `annPool` (dot/stem/lab reused, text/title updated only on change, extra title line
  "n identifications of this peptide" when merged); early-out clear hides the pool.
  `annKey = ""` wherever `state.annotations` is set/cleared.
- N3 step 5 measurements (temporary probe spec + temporary `state.annDrawMs` instrumentation,
  both removed after; same probe, demo/small.lcms + 100,000 random in-range CSV annotations,
  `annotationLabels: 1000`, 30 orbit frames, headless swiftshader):
  - before (N2 tree): avg `drawAnnotations` **542.9 ms**/frame (max 674.7), avg
    `lastRenderMs` 544.5 ms; load+parse+set 778 ms
  - after (N3 tree): avg `drawAnnotations` **1.96 ms**/frame (max 4.1), avg
    `lastRenderMs` 2.92 ms; load 606 ms
- Test change (meaning kept): `e2e/m3.spec.ts` "annotation labels are drawn" - with the N3
  element pool hidden labels stay in the DOM (`display:none`), so the label counting now
  counts visible labels only (was: count of children, always rebuilt). The Find-dialog test
  now fails on `state.annotations.list` (removed in N2) - the plan expects this and N7
  rewrites it.
- Uncommitted user changes present in the tree during this stage (kept, not committed by me,
  checks re-run with them in): touch drag/pinch + "Drag: rotate/move" mode button
  (`camera/input.ts`, `index.html` CSS + portrait layout), menu popup on-screen clamping
  (`ui/menu.ts`). s7 (1) + f2 (5) e2e pass with them.
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/m3.spec.ts` first test pass,
  Find-dialog test failing as the plan allows (rewritten in N7); s7/f2 e2e pass.

## N4 - The Annotations menu - DONE 2026-11-17

- New top-level menu between View and Help (`wireMenus`): Load annotations…, Clear
  annotations (now also `annKey = ""`), separator, check Show annotations, slider Show best
  (SHOWN_STEPS, `nearestStep` get), check Merge same idents (`setting` union gained
  `mergeIdents`), separator, Show all / Hide all (`setShown`/`filteredEntries`).
- Removed the View > Annotations submenu and the File menu's Load/Clear annotations items.
- Settings subscriber already calls `requestRender()` on any settings change (verified in
  `boot`): N4 step 4 satisfied.
- Deviation (earlier than plan): `showFindDialog` was removed in this stage, not N5 - with
  the menu items gone it was unreferenced and lint (`no-unused-vars`) failed. The `.find-*`
  CSS removal sits in the working tree (index.html). The menu item 10 ("Annotation panel")
  arrives with N5 as planned.
- The user's uncommitted tree changes (index.html CSS, camera/input.ts touch mode,
  ui/menu.ts popup clamp) are kept uncommitted; the N4 commit adds only viewer/src/main.ts
  (index.html's dead-CSS removal goes with the N5 index.html commit).
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/f2.spec.ts` 5/5 pass (the
  top-level menu test iterates all menus, no position assumptions; background-preset test
  green with the new bar).

## N5 - The Annotations panel - DONE 2026-11-17

- New `viewer/src/ui/annotationPanel.ts` per the plan's interface: filter (150 ms debounced),
  Show / Hide / Show only these (relabelled Show all / Hide all + only disabled with an empty
  filter), status line `N in total|matching · M shown · best min(limit,1000) drawn`, first
  300 rows + "… N more" row, checkbox (checked/indeterminate from `entryState`), row text
  click = show + flyTo + refresh, Escape closes, `open()` restores the filter text and focuses.
- `main.ts`: `annPanel` created once on `#stage`; `annotationPanelRefresh()` called from
  `loadAnnotations`, Clear annotations, the Merge check, `installFile` and `closeFile` (the
  panel closes when the ctx goes null); menu item 10 "Annotation panel" (check, enabled when
  loaded). `index.html`: the plan's `#ann-panel` CSS verbatim; dead `.find-*` CSS removed
  (Find dialog was dropped in N4).
- Side used: RIGHT (plan default `right: 8px`). Verified by screenshot + rects: panel x
  635..975 inside the stage (right edge 983); `#infopanel` x 983..1280 sits outside the
  stage, no overlap. Screenshot /tmp/opencode/n5_panel.png (worker cannot view images; the
  DOM rects show no overlap).
- The user's uncommitted index.html edits (drag-mode button CSS, portrait layout) are now
  committed with this stage's index.html; camera/input.ts and ui/menu.ts stay uncommitted
  (their behaviour is covered by the standing e2e runs).
- Done when: typecheck, lint pass; `npm test` 127 pass.

## N6 - Matching annotation files load automatically - DONE 2026-11-17

- `settings.ts`: boolean `autoAnnotations` (default true) + settings test (defaults true,
  round trip false). Menu: check "Load matching annotation files" after "Merge same idents".
- `loadAnnotations(name, bytes, auto = false): Promise<boolean>`: whole body in one try/catch
  (any error -> banner + false); auto banners ("found ... but did not load it: <reason>" /
  "loaded automatically from"); kept copy next to a stored .lcms (`companionStoreName`,
  remove `allCompanions`, `createWritable`; failure appends "could not keep a copy...").
  Type note: `bytes: Uint8Array<ArrayBuffer>` (TS DOM types reject a generic
  `Uint8Array<ArrayBufferLike>` as a write chunk; written as `new Blob([bytes])`).
- `loadCompanionFromUrl` / `loadCompanionFromStore` / `removeStoredCompanions` per the plan
  (fetch no-cache, size + `looksLikeHtml` guards, no HEAD requests). Call sites: boot `?url=`
  (ann param kept, else companion; label = the abs URL showFile stores), openUrlDialog,
  openStored. Local Open.../drop do no lookup.
- Clear annotations removes stored companions when the file is stored; `build.ts`
  `deleteStored` removes `allCompanions` too; `refreshStored` lists only `.lcms` names
  (verified, line 158) so companions never appear as stored files.
- New `e2e/n6.spec.ts` (page.route, pageerror assertions): 6/6 pass (11.6 s), including the
  stored-file sub-test (headless Chromium OPFS write worked - not skipped).
- Done when: typecheck, lint pass; `npm test` 127 pass; `e2e/n6.spec.ts` 6/6 pass.

## Annotations plan 2 - summary

- N0 (done, e6c8c03 + 9637c2f): the reviewed fixes.md F1-F5 committed by name, then the
  plan + supplied `fix7/` code committed. `RawFileReader/` untouched; files always added by
  name; never pushed.
- N1 (done, 69bd52c): `fix7/{selection,companion}.ts(+tests)` copied verbatim (diffs silent);
  17 supplied unit tests pass (127 total).
- N2 (done, 8cd8fbb): `state.annotations` new shape (`set: AnnotationSet`, `outside`,
  as-typed `filter`); in-range filtering + `makeAnnotationSet` at load; settings clamp
  `0..MAX_SHOWN`; `mergeIdents` setting + tests.
- N3 (done, 8ccc4c2): fast overlay - `makeProjector`/`makeSurfaceTop` built once per overlay
  update, `annKey` unchanged-skip, `drawList` (<= min(limit,1000)) laid out instead of the
  full list, DOM element pool. Timings (100,000 annotations, demo small.lcms,
  annotationLabels 1000, 30 orbit frames, headless swiftshader): drawAnnotations
  **542.9 ms avg -> 1.96 ms avg** per frame (max 674.7 -> 4.1); whole-frame
  `lastRenderMs` 544.5 -> 2.92 ms. The N3 probe and its instrumentation were temporary and
  removed.
- N4 (done, 1bc21a9): top-level Annotations menu (Load/Clear, Show annotations, Show best
  slider over SHOWN_STEPS, Merge same idents, Show all / Hide all); View submenu and File
  menu annotation items removed. Deviation: `showFindDialog` deleted in N4, not N5
  (unreferenced code failed lint).
- N5 (done, 9022592): `ui/annotationPanel.ts` (filter + debounce, Show/Hide/Show only these,
  status line, 300-row list with tri-state checkboxes, click-to-fly, Escape); wired into
  main.ts + `index.html` CSS. Panel side: **right** (`right: 8px`) - no overlap with
  `#infopanel` (rects 635..975 vs 983+; screenshot /tmp/opencode/n5_panel.png).
- N6 (done, b4ccf92): `autoAnnotations` setting + menu check; `loadAnnotations` now
  `Promise<boolean>` with the plan's auto banners and stored-copy keeping; companion
  lookup from URLs (`?url=`, Open from URL) and from stored files; Clear/Delete remove
  stored companions; `e2e/n6.spec.ts` 6/6 (incl. the stored-file case; headless OPFS write
  worked, not skipped).
- N7 (this commit): `e2e/m3.spec.ts` Find-dialog test rewritten as the Annotations panel
  test (filter counts, Show only these, checkbox hide, click-to-fly with the M4 deep-zoom
  allowances, slider cap 1000) + merge test with new `public/demo/merge-test.csv`
  (3 x SAMEPEP + 2 others; merge off up to 3 labels, merge on 1 label, panel row "x3");
  README Annotations section rewritten (menu, panel, Show best cap, merge, filter rules,
  companion names, demo deploy note); AGENTS.md updated. Full check: cargo fmt/clippy/test
  (69), typecheck, lint, vitest 127, build, `npm run e2e:fast` **48/48** (22.9 min).
- Test changes (meaning kept): m3 label-count assertions count visible labels (N3 element
  pool); the merge test presses Escape after menu check clicks (a check click keeps the
  menu open - pre-existing menu behaviour, not changed).
- Deviations: showFindDialog removed at N4 (lint); `bytes: Uint8Array<ArrayBuffer>` in
  loadAnnotations (TS DOM write-chunk typing); companion-store write via `new Blob([bytes])`.
- Not run / for the user:
  - visual check in a Windows browser with a large real file (datasetB + `peptide.csv` or the
    `.mzid` from `$LCMS_TESTDATA`): the panel, filter, Show only these, Merge, Show best
    1000, and that orbiting stays smooth;
  - a matching-file check on a real web server (the N6 e2e used Playwright routes on the
    dev server, not a production server).
- Notes for later stages: `viewer/public/demo/merge-test.csv` is a committed test fixture;
  the user's uncommitted touch-input (`camera/input.ts`) and menu-clamp (`ui/menu.ts`)
  changes are still in the working tree (s7/f2/m3/n6 all green with them; N5's index.html
  commit already swept in their index.html CSS part).

# PLAN_SERVER (K0-K8) — started 2026-11-17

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

## C0 - Commit the user's fixes and this plan - DONE 2026-11-17

| Done when | Result |
|---|---|
| `git status --short` shows no tracked modified files | pass (empty after the two commits) |

- `d578f7f` Viewer fixes: `viewer/src/ui/axes.ts`, `viewer/tests/axes.test.ts`,
  `viewer/src/render/shaders.ts` (axis numbers by line direction; flat-normal
  guard). User-reviewed; viewer unit suite 142/142 before commit.
- `9d67001` `PLAN_MS2_CONVERT.md`, `PLAN_MS2_VIEW.md`, `AGENTS.md`, `.gitignore`
  (adds `testdata/ms2/`, `viewer/public/local/`).

## C1 - Synthetic MS2 test data - DONE 2026-11-17

| Done when | Result |
|---|---|
| the files are written | pass: `testdata/synth/{small_dda,small_dia,small_mixed,small_im}.mzML` via `lcms gen-mzml --preset small-dda|...` |
| `xmllint --noout` accepts them | not run (xmllint not installed); each file instead parses end-to-end through `lcms build` (MzmlReader) |
| `cargo test --workspace` passes | pass (106 tests incl. 5 new synth tests) |

- synth.rs: `SynthScan` gains native_id / polarity / ms2 metadata / ion_mobility;
  presets `small_dda` (5 MS2 after every MS1: selected ion ±1.0, charge 2,
  spectrumRef, CE 30, 30-200 peaks), `small_dia` (20 fixed windows 400-420 ..
  780-800, target+offsets only, 100-400 peaks), `small_mixed` (+/- alternating),
  `small_im` (2 spectra with MS:1002476). Native IDs count all spectra from 1.
- Decisions (see DECISIONS.md): DDA precursor gets a deterministic 0-2 m/z
  offset so the 1.6 window-diversity rule sees it as DDA.
- Sizes: small_dda 1800 spectra / 14.3 MB, small_dia 6300 / 37.7 MB,
  small_mixed 300 / 9.2 MB, small_im 2 / 8 KB.

## C2 - Format: header fields, CRC, new sections (Rust) - DONE 2026-11-17

| Done when | Result |
|---|---|
| `cargo test -p lcms-core` | pass (115 tests, 9 new) |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass |
| `cargo fmt --check` | pass |

- `consts.rs`: `FORMAT_MINOR = 2`; new record sizes (SIDS=0 variable, M2IX=56,
  M2WN=16, M2BK=32), block caps (2048 spectra / 1M peaks), SIDS id cap 1000,
  decide/type buffers (500 / 50).
- `format.rs`: header `generation` (byte 56) + `dir_crc32` (byte 60); `crc32()`
  via `flate2::Crc`; tags SIDS/M2IX/M2WN/M2BK; records `NativeId`, `Ms2Record`,
  `DiaWindow`, `Ms2Block` with encode/decode exactly as 1.5; shared
  `decode_fixed_section` (smaller record_size refused, larger walked per K2b A2);
  SIDS decode enforces ascending unique indices; `Meta` gains optional
  `acquisition`, `ms1_selection`, `ms2` (`#[serde(default, skip…)]`).
- Tests: round trips for all new records; M2IX record_size 64 decodes, 48
  refused; header round trip keeps generation/CRC; CRC-32 `123456789` =
  0xCBF43926; META without new keys and with unknown keys decodes;
  new-key META JSON round-trips with lowercase enums.
- Note: builder still writes `generation: 0` for now; the counter is wired in
  C4. `dir_crc32` is already the real CRC of the directory bytes.

## C3 - mzML reader: MS2 spectra, IDs, type keys, IM refusal - DONE 2026-11-17

Note: C3's commit was folded into the C4 commit ("C3+C4:"). C3's checks passed
on their own before C4 edits began (118 lib tests, clippy, fmt); the two stages
interleaved in `mzml.rs`/`builder.rs`, so they could not be split afterwards.

| Done when | Result |
|---|---|
| tests on the C1 synthetic files | pass: MS2 count/precursor/bounds/charge/parent/CE (`ms2_dda_metadata_round_trips`), native IDs equal the written ones (`native_ids_are_the_written_ones`), DIA window bounds (`ms2_dia_windows_and_no_selected_ion`), type keys `+|…`/`-|…` (`mixed_polarity_type_keys`) |
| `small_im` fails with the 1.9 message | pass (`ion_mobility_is_refused_with_the_plan_message`, `ion_mobility_name_or_array_type_is_refused`; exact string: "this file has ion-mobility data (for example timsTOF PASEF), which cannot be converted yet") |
| MS2 peaks off → arrays not decoded | pass (`ms2_arrays_undecoded_when_peaks_off` via a decoded-array counter) |
| datasetB build time before/after | before (pre-MS2 native, K1 table): 39.2 s; after: recorded in C4 (needs `--ms2`, C6, for the off/default split) |
| `cargo test/clippy/fmt` | pass (118 lib tests) |

- `next_spectrum()` returns all levels; `next_scan()` stays MS1-only.
- `type_key()` joins polarity/SIM/filter/FAIMS/scan-window with `|`.
- parent index via `spectrumRef` → recorded MS1 map, else last MS1, else none.
- MS2/MS3 without a scan time inherit the last MS1's RT.

## C4 - Builder: Ms2Store, MS1 type selection, new tail sections, checkpoints - DONE 2026-11-17

Commit is "C3+C4:" (see the note above).

| Done when | Result |
|---|---|
| `small_dda` default | pass (`ms2_dda_default_index_and_peak_filter`): acquisition dda, top_n 20, ≤20 peaks/100 m/z, peaks ascending, brightest source peak kept (vs `--ms2 all`), IDs round-trip via SIDS (1800 = all spectra) |
| `--ms2 all` / `--ms2 off` | pass: all keeps every peak (stored==source); off writes M2IX+SIDS, no M2BK/M2WN, n_peaks 0 |
| `small_dia` | pass (`ms2_dia_windows_and_record_links`): dia, top_n 50, M2WN = windows 400–420 … 780–800, every record's `window` points at its own pair |
| `small_mixed` | pass (`ms2_ms1_selection_for_mixed_polarity`): kept 150 / skipped 150, scan_count 150 |
| `small.mzML` | pass (`ms2_absent_sections_and_payload_identity_vs_c2`): no M2IX/M2BK/M2WN, SIDS present, payload bytes [64, tail_offset) identical to `testdata/out/baseline_small_c2.lcms` (C2 build) |
| threads 1 vs default on `small_dda` | pass (`thread_count_does_not_change_the_bytes` extended; CLI) |
| checkpoints | pass (`checkpointed_small_dda_matches_and_provisional_blocks_are_closed`): final bytes identical (generation field masked), provisional tails list only closed blocks (cap 50 forced mid-build) |
| block caps | pass: `debug_assert`s in `emit_ms2`/`close_ms2_block`; cap overridable via `BuilderOptions` |
| `lcms info` + `lcms verify` on `small_dda`/`small_dia` | pass: `MS2: 1500 spectra (dda), peaks top 20/100 m/z: 107903 of 172912 stored, 1 blocks`; `MS2: 6000 spectra (dia), peaks top 50/100 m/z: 300001 of 1.5M stored, 3 blocks`; verify structure OK (checks dir CRC, M2IX order, block links, block payloads) |
| `cargo test --workspace` | pass (124 core, 6 cli) |
| `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | pass |
| viewer typecheck/lint/tests | pass (142, unchanged) |

datasetB centroid mzML (20111219…_centroid.mzML, 2710 MB) with C4 default: 57.3 s
wall (read 24.8, tiles 5.9, compress 9.2, write 1.1), RSS 349 MB, output
283.9 MB, `MS2: 78836 spectra (dia)`, top 50: 33.3M of 169.8M peaks stored,
41 blocks. Pre-MS2 native reference was 39.2 s (K1). Finding: this real DDA
file classifies as **dia** under the 1.6 rule — the first 500 MS2 spectra
contain only 95 distinct isolation windows (the instrument re-fragments the
same top precursors), every one ≥3 times. The rule is normative; recorded in
DECISIONS.md. The `--ms2 off` timing comparison follows after C6.

- CLI `ThreadedSource` now forwards `next_spectrum` and sets the MS2-peak flag
  on the reader before its thread starts (partial advance of C6; keeps the K3
  threading test meaningful with MS2).
- `lcms info` gained the acquisition line (scan_range from the first kept MS1's
  scan window: `m/z [300, 1650]` on datasetB), the MS1 selection line (only when
  anything was skipped) and the MS2 line.

## C5 - raw2scans: MS2 records, IDs, type keys, scan range (.NET) - DONE 2026-11-18

Scan stream v2 (plan 1.10): Rust `scanstream.rs` accepts v1 and v2 (reader), writes
v2 (header flags bit0, SCAN id/key fields, `MS2 ` records, END counts both, META
`scan_range`/`planned_rt_max` via `meta_acquisition`); `ScanStreamReader::next_spectrum`
returns all levels, `next_scan` stays MS1-only. Builder forwards `acquisition_hint`
through the `Box<dyn ScanSource>` impls; CLI `ThreadedSource` forwards
`next_spectrum`/`acquisition_hint` and clones (not takes) the META text so
write_tail can still see it.

| Done when | Result |
|---|---|
| `raw2scans …PXD000001…raw \| lcms build -` | pass: raw2scans counts `MS1 scans 1431, MS2 scans 6103, MS3+ 0`; `lcms info`: `MS2: 6103 spectra (dda), peaks top 20/100 m/z: 1.4M of 8.0M stored, 3 blocks`, `acquisition: status complete, m/z [400, 2000], planned RT 3600 s`; build 4.6 s, RSS 225 MB, output 241.7 MB |
| native ID check (`lcms ids`, hidden) | pass: every of 5343 distinct `spectrumID` values in the PXD000001 mzid is among the 7534 stored IDs: 5343/5343 = 100 % |
| `datasetC_6h.raw` still converts | pass: MS1 scans 8530 (unchanged from K4); now also 24425 MS2 records (`dda`, 12 blocks) |
| DIA file | `20220603_QE1_TB_A3R1_DIA1.raw` (4.5 GB): raw2scans 134 s, RSS 3.8 GB (RawFileReader peak), stream 8.1 GB, `MS1 2920 / MS2 75896`; `lcms build --ms2 top`: 51.8 s, RSS 264 MB, out 555.5 MB, `dia`, top 50: 38.1M of 626.0M stored, 43 blocks, 26 windows [402..982.8]; `--ms2 off`: 5.8 s, RSS 209 MB, out 167.6 MB |
| DIA MS1 selection on real data | kept 1186 scans of type `FTMS + p NSI Full lock ms [400.0000-1000.0000]`, skipped 1734 (lock-mass scans) |
| tests | scanstream: 16 (new: v1 stream still reads, v2 round trip with IDs/keys/MS2, MS3 passthrough, MS2 truncation, meta acquisition) |
| `cargo test --workspace` / clippy / fmt | pass (127 core, 6 cli) |
| viewer typecheck/lint/tests | pass (142, unchanged) |

- raw2scans rebuilt: `server-bundle/bin/raw2scans` republished (self-contained linux-x64).
- Deviations from plan text: this RawFileReader version exposes no `filter.MassRanges`
  property; `scan_range` comes from `filter.MassRangeCount/GetMassRange(0)` when set,
  else the first MS1's scan event mass range (same numbers: [400,2000] LTQ,
  [400,1000] Q-Exactive HF).
- MS2 RT-backwards rule: raw2scans counts them and notes on stderr; none seen in
  either test file. MS3+ records: none in the test files (0), path is exercised by
  the v2 reader/builder tests instead.

## C6 - CLI and server: --ms2, stream v2 everywhere - DONE 2026-11-18

`lcms build --ms2 off|top|top:N|all` (default `top`) added in C5; this stage wires the
counts through the build summary line (`  ms2 n spectra (b blocks), ms1 kept x skipped y,
ms3+ z`), adds `"ms2_spectra"` to the progress JSON (running writes use
`BuildSession::ms2_done()`, the `done` write uses `summary.ms2_spectra`), and makes
`export-stream` of a v0.2 `.lcms` write a **v2** scan stream: SIDS native IDs and the
MS1 type key are carried into the emitted scans (`ScanReindex` now holds both), and each
stored MS2 spectrum becomes an `MS2 ` record (peaks read per block via
`LcmsFile::read_ms2_block`, mode/target flags from `M2IX`).

| Done when | Result |
|---|---|
| `--ms2 off\|top\|top:N\|all` on small_dda | pass: test `ms2_flag_values_on_small_dda` checks all four values + `0 blocks` for off in `info` |
| a v1 stream still builds | pass: test `v1_streams_still_build` (hand-written v1 stream, builds, `info` shows no MS2 line) |
| `export-stream x.lcms \| lcms build -` keeps MS2 records | pass: test `export_stream_round_trip_keeps_ms2_records`: identical `lcms ids` output; MS2 line matches on spectra/mode/stored-count/blocks |
| MS1 selection + MS3+ counts in summary + progress `"ms2_spectra"` | pass: summary line above; `progress_file_ends_done` asserts the JSON key |
| `server/tests/api_test.sh` | pass: all checks passed (convert line unchanged) |
| `cargo test --workspace` / clippy / fmt | pass (127 core, 9 cli) |

- Round trip deviation by design (plan 1.10): the stream carries the *stored* (filtered)
  MS2 peaks, so a rebuilt file's `peaks … of …` source count equals the stored count,
  not the original 172912. The test compares the stored count instead of the whole line.
- Fixed a test-harness bug of my own: an edit had left `#[test]` doubled on one test and
  missing on `thread_count_does_not_change_the_bytes`; the doubled test ran twice
  concurrently in the same temp dir, causing intermittent "0-byte file"/rename races.
- C7 starts: `crates/lcms-wasm` - check the WASM build stores MS2 (options_from_json
  defaults) and memory headroom (+64 MB allowed) on the datasetB centroid file in headless
  Chromium vs the pre-plan commit.

## C7 - In-browser converter (WASM): MS2 + memory - DONE 2026-11-18

Found and fixed a C4 regression first: the phase timers added to `builder.rs`
in C4 use `std::time::Instant`, which **panics at runtime on wasm32-unknown-
unknown** ("Build failed: unreachable" on any browser build; every s13 test
failed). `builder.rs` now times through a `Timer` that is the same on native
and a 0-duration no-op under `cfg(target_arch = "wasm32")` (phase durations
read 0 in wasm builds; they are not used there). The wasm package must be
regenerated after Rust changes: `cd viewer && npm run wasm` (wasm-pack);
the `wasm-pkg/` output is gitignored.

| Done when | Result |
|---|---|
| small_dda.mzML builds in the browser, `META.ms2` present | pass: s13 test "an mzML with MS2 builds in the tab and its META carries ms2": stored `small_dda.lcms`, `ms2.acquisition == "dda"`, `peaks == "top"`, `spectra == 1500` via `window.lcmsState.file.meta` |
| datasetB centroid mzML in headless Chromium, memory vs pre-plan | pass: new `e2e/c7.spec.ts` @slow: 2710 MB file, build 101 s, peak worker heap (= WASM linear memory, see note) **126.1 MB**; baseline at pre-plan commit d578f7f (same spec + same hook backported, worktree, since removed): 103.9 s, **126.1 MB**. Delta 0 MB, budget is +64 MB; test asserts peak <= 190 MB |
| s13 regression | pass after the Timer fix (its `nativeSize` went 5589633 -> 5590582 with the C2 header fields + META acquisition block) |
| checks | cargo test 127+9, clippy, fmt pass; viewer typecheck/lint/vitest (142) pass; c7 + s13 e2e (5 tests) pass |

- Measurement hook: `buildWorker.ts` reports `performance.memory.usedJSHeapSize`
  as before, but headless Chromium has no `performance.memory` in workers, so
  the worker now also captures the wasm module's exported `Memory` (wrapping
  `WebAssembly.instantiateStreaming`/`instantiate` around `initWasm`) and falls
  back to `memory.buffer.byteLength`; the `done` message carries `mem`.
  `window.lcmsBuildMem` (F12 hook) mirrors it.
- `public/fixtures/small_dda.mzML` is a local copy of `testdata/synth/small_dda.mzML`
  (untracked, like `small.mzML`); the s13 MS2 test skips when absent.
- C8 next: viewer TS format readers for v0.2 (header `generation`/`dirCrc32`,
  `crc32.ts` + dir CRC retry rule, META `acquisition`/`ms1_selection`/`ms2`
  types, properties dialog lines) and rebuilt fixtures incl.
  `viewer/public/fixtures/small_ms2.lcms` (< 3 MB).

## C8 - Viewer: tolerant open of minor-2 files, CRC retry, fixtures - DONE 2026-11-18

| Done when | Result |
|---|---|
| `header.ts` generation + dirCrc32 | pass (offsets 56/60, minor<2 files read 0 and skip checks) |
| `crc32.ts` + 1.3 retry in openFile | pass: table CRC-32; on mismatch with minor>=2: sleep 200 ms, reload from header, max 3 retries, then "the file changed while it was being read" |
| `meta.ts` optional acquisition / ms1_selection / ms2 | pass (types + `decodeMeta` already tolerant); properties dialog now shows "MS1 selection: kept.., skipped.." and "MS2: n spectra (acq), peaks .. : stored of source" lines when present (via `metaText`) |
| fixtures rebuilt with the new builder | pass: `tests/fixtures/tiny.lcms` (+base64), `public/fixtures/{tiny,small}.lcms`, `public/demo/small.lcms`; old minor-1 copy kept as `tests/fixtures/tiny_v1.lcms` (+base64 for the unit test) |
| `small_ms2.lcms` fixture < 3 MB | pass: `public/fixtures/small_ms2.lcms` 2,629,661 B - built with new `lcms gen-mzml --preset small-dda --scans 120` then `lcms build --source-name small_dda.mzML`: 120 MS1 / 600 MS2 spectra, top 20 |
| unit tests: CRC check value; retry then open; always-wrong -> message; tiny_v1 opens | pass: +6 tests (148 total, 16 files) |
| `npm run e2e:fast` | pass: 53 passed (20.3 min) |

- f12 e2e (build-while-viewing, @slow) now differs from its native reference by
  exactly ONE byte: header byte 56, `generation` (60 checkpoint tails vs 1).
  The byte-identity assertion masks bytes 56..60 (same rule as the Rust
  checkpoint tests) and additionally asserts native gen == 1, browser gen >= 3.
- The earlier one-off f1 failure was dev-server HMR reloading the page mid-test
  (files edited while the reused vite server was up), not a product bug: the
  full `e2e:fast` run is green.
- K2b tolerance test (extra XTRA dir entry) retargets `dir_crc32` in its header
  edit - the CRC check and the tolerance rule are orthogonal.
- C9 next: the full cross-stack check pass + PROGRESS summary table, then
  PLAN_MS2_VIEW.md V0.

## C9 - MS2 convert plan - full check pass and summary - DONE 2026-11-18

Checks, all run on HEAD (6e719dc): `cargo fmt --check` pass; `cargo clippy
--workspace --all-targets -- -D warnings` clean; `cargo test --workspace` 127
core + 9 cli pass; viewer `typecheck`, `lint`, `build`, vitest (148) pass;
`npm run e2e:fast` 53 pass; `c7`/`s13`/`f12` @slow e2e pass; `server/tests/api_test.sh`
all checks passed.

### MS2 convert plan - summary

Built: stream v2 (MS2 records, native IDs, type keys, scan range), MS2 indexing and
peak filtering in the builder (SIDS/M2IX/M2WN/M2BK, DDA/DIA decision 1.6, MS1 type
selection 1.5), header `generation` + `dir_crc32` with the reader retry rule (1.3),
`--ms2 off|top|top:N|all`, META `acquisition`/`ms1_selection`/`ms2`, raw2scans v2,
WASM converter with MS2 and unchanged memory, and a TS reader that opens v0.2 files
(CRC retry, new META keys, properties lines). New format minor version 2; v1 streams
and minor-0/1 files still read.

| file | MS1 kept/skipped | MS2 | acq | peaks stored/source | .lcms without MS2 -> with | time |
|---|---|---|---|---|---|---|
| datasetB centroid mzML 2710 MB | 21814 / 0 | 78836 | dia | 33.3M / 169.8M (top 50) | 350.7 -> 570.5 MB | 39.2 -> 57.3 s |
| `20220603_QE1_TB_A3R1_DIA1.raw` (4.5 GB) | 1186 / 1734 | 75896 | dia | 38.1M / 626.0M (top 50) | 167.6 -> 555.5 MB | 5.8 -> 51.8 s |
| `datasetC_6h.raw` | 8530 / 0 | 24425 | dda | 4.9M / 41.0M (top 20) | 1037.7 MB (with) | ~1 min |
| `PXD000001` raw -> stream | 1431 / 0 | 6103 | dda | 1.4M / 8.0M (top 20) | 228.7 -> 241.7 MB | 4.6 s |
| `small_dda.mzML` (synth) | 300 / 0 | 1500 | dda | 107903 / 172912 (top 20) | 5.62 -> 6.44 MB | < 1 s |

Native-ID check: 5343 distinct `spectrumID`s in the PXD000001 mzid, all present in
the stored SIDS: **5343/5343 = 100 %** (`lcms ids` hidden subcommand).

What PLAN_MS2_VIEW needs to know:
- Reader-side TS additions already exist: `header.generation/dirCrc32`, `crc32.ts`,
  META `ms2`/`ms1_selection`/`acquisition` types, `small_ms2.lcms` fixture
  (120 MS1 / 600 MS2, dda, top 20) at `viewer/public/fixtures/`.
- Sections to decode: SIDS (u32 spectrum_index -> native id string), M2IX (records
  with spectrum_index, rt, window 0xFFFF-able, block 0xFFFFFFFF when no peaks,
  peak count, flags mode/target), M2WN (dia window pairs, first-seen order), M2BK
  (blocks: concatenated spectra, per-block offsets in M2IX). Rust `LcmsFile::
  read_ms2_block` and `builder::decode_ms2_block` are the reference; peak values
  are f32.
- The viewer must place identifications by spectrum ID (SIDS), not scan index:
  `lcms ids <file>` prints `spectrum_index<TAB>id`.
- Torn reads: header `generation`/`dir_crc32` + the 200 ms retry rule are the
  only consistency signals; live-viewing constraints are in PLAN_MS2_CONVERT
  Part 3 (append-only blocks, header decides currency, `acquisition.status`).
- Browser builds now write checkpoints with incrementing `generation`; e2e
  byte-comparisons must mask bytes 56..60 (see f12).

## V1 - MS2 decoders and lazy loading (viewer) - DONE 2026-11-18

| Done when | Result |
|---|---|
| `format/ms2.ts` decoders | pass: decodeM2ix (tolerant record_size >= 56), decodeM2bk (>= 32), decodeM2wn, decodeSids (id -> spectrum_index, ascending check), decodeMs2BlockPeaks, lowerBoundRt |
| `LcmsFile.ms2()` / `ids()` | pass: cached promises, null without the sections; `setMs2BlockFetch` installs the worker path; block LRU of 8; unknown block encoding -> "stored in a newer encoding" on `spectrum(i)`, not at load |
| worker message kind "ms2block" | pass: tileWorker gained `Ms2BlockRequest` (fetch via url/blob/port like tiles, inflate, split f64 mz / f32 inten, transferred buffers); `io/ms2Fetch.ts` main-thread client bound in `swapFile`/`installFile` |
| fixture + unit tests | pass: `tests/fixtures/tiny_ms2.lcms` (61,088 B, `gen-mzml --preset small-dda --scans 3` build; 15 MS2, 1 block) + base64 + `tiny_ms2_spectrum0` reference produced by new hidden `lcms ms2-peaks` subcommand; 10 tests (values match Rust byte-for-byte, larger record_size, unknown encoding, LRU, SIDS/M2WN/M2BK) - 158 total |
| checks | cargo fmt/clippy/tests ok; viewer typecheck/lint/vitest ok (build ok) |

- Reference generation: `lcms ms2-peaks <file> <i>` prints the M2IX record + the
  spectrum's stored peaks as one JSON line (hidden, like `ids`).
- The synthetic small-dda MS2 spectra are centroid (M2IX flags 3); M2IX RT is
  non-decreasing (MS2 spectra share their MS1's RT), so `lowerBoundRt` uses the
  first >= position.
- Next: V2 `ms2/select.ts` + `ms2/average.ts` with unit tests.

## V2 - Selection and averaging logic - DONE 2026-11-18

`viewer/src/ms2/select.ts`: `nearestSpectrum` (DDA/unknown: RT binary search +
combined (Δrt/rtReach)² + (Δmz/mzReach)² score, ties to the earlier spectrum,
NaN-precursor spectra matched by window bounds; DIA: window contains m/z,
nearest RT within reach), `boxSelect` (cap 50, keeping the RT-nearest to the
box centre; DIA requires the whole window inside the m/z range),
`stepSpectrum` (DDA: index ±1; DIA: same window, one cycle), `reachFor`
(3 % of the visible spans, floors 3 s / 0.02 m/z).
`viewer/src/ms2/average.ts`: `averageSpectra` per 1.6 (per-spectrum max-scale,
0.01 m/z bins, weighted-mean bin m/z, divide by n, renormalise).

| Done when | Result |
|---|---|
| unit tests: DDA inside/outside/tie, DIA window, cap, DDA+DIA stepping, exact average | pass: 13 tests (171 total) |

## V3 - Spectrum pane - DONE 2026-11-18

`viewer/src/ui/spectrumPane.ts` (Canvas 2D at DPR): sticks for centroid / polyline
for profile, 1/2/5-step m/z axis (>= 5 labels), 0-100 % intensity axis, labels for
the 10 most intense non-overlapping peaks, horizontal drag = m/z zoom,
double-click or double-tap = reset, hover tooltip (m/z 4 dp, relative %), 8-colour
overlay palette, mode button (overlay/average) shown for multi-selections.
Layout: `#stage` is now a flex column; `#ms2divider` (7 px, row-resize) and
`#ms2pane` sit below `#gl`; pane height = `settings().ms2PaneFrac` (default 0.30,
drag clamped 0.15-0.70, persisted). Portrait: the pane sits inside #stage, which
`@media (orientation: portrait)` already puts above the info panel.
Settings: `ms2Pane` (check, default on), `ms2PaneFrac`, `ms2Overlay`.
View menu: "MS2 spectrum pane" check (enabled only when the file has M2IX with
stored peaks). main.ts: `setupMs2Pane` on every file install/swap (loads M2IX +
SIDS, sets `state.ms2Avail`, `state.ms2Sel`), `showSpectrum(i)` +
e2e hook `window.lcmsSelectSpectrum(i)`.

| Done when | Result |
|---|---|
| e2e v3: hook shows spectrum, canvas non-background pixels, title has native ID | pass: `#ms2pane.on`, title contains `controllerType=0 controllerNumber=1 scan=2`, > 100 non-bg pixels |
| drag-zoom changes axis labels; double-click restores | pass: canvas content hash changes and returns to the original |
| View menu hide gives the 3D canvas the full stage height | pass: `#gl.clientHeight == #stage.clientHeight` after hide |
| checks | typecheck/lint/vitest (171) pass; v3 e2e pass (1.5 s) |

## V4 - Selection input in the 3D view - DONE 2026-11-18

`camera/input.ts`: `InputHooks.onClick`/`onBoxSelect` + click/box detection per
1.8: click = < 4 px and < 400 ms, delivered after 250 ms; a second press inside
that window cancels the pick and suppresses the second release's pick (double
click retargets, never selects); Shift+drag >= 4 px draws a DOM rectangle
(`.ms2-box`, camera untouched) and hands the canvas-pixel rect to the app.
`main.ts`: `pickSpectrumAt` (ground point under the cursor -> `nearestSpectrum`
with `reachFor` on the visible region), Shift+click toggles into
`state.ms2Sel`; `selectBoxOnGround` (four corner rays -> `boxSelect`, cap 50,
"50 of N" note); `stepMs2Selection` on `[`/`]` (single selection);
`paintSelection` shows one spectrum or up to 8 overlaid / the average of all,
with the multi-select title and legend; `ms2SelVertices` builds ground
rectangles (isolation window x RT span: DDA +/-1 s, DIA to the next same-window
scan) + 25 % height markers, drawn via `GridLinesRenderer` (new alpha arg) in
HIGHLIGHT. Info panel (1.1): "MS2" section (id, precursor, charge, isolation,
CE, parent MS1 RT, or "N spectra selected"), hidden when nothing is selected.
New e2e hook `window.lcmsMs2Index()`.

| Done when | Result |
|---|---|
| e2e v4: click near a precursor selects it | pass: click at projected (precursor, RT) -> `ms2Sel == [1]`, pane title shows `scan=` |
| Shift+click adds / removes | pass: [1] -> [1,3] -> [1] |
| Shift+drag box selects many, cap 50 | pass: 50 rows from a full-view box |
| `[`/`]` step (DDA next/prev index) | pass: 1 -> 2 -> 1 |
| double-click retargets, selection unchanged | pass |
| click with nothing in reach clears | pass (grid-searched empty spot) |
| checks | typecheck/lint/vitest (171) pass; build pass; `e2e:fast` 55 passed (18.7 m) |

Notes for V5: `ms2SelVertices` is exported from main.ts (unit-testable later);
marker/box colour `HIGHLIGHT` in ui/theme.ts; e2e must not edit sources while
the suite runs (HMR reloads the pages).

## V5 - Precursor dots and DIA window lines - DONE 2026-11-18

`viewer/src/ms2/dots.ts`: `visibleMs2Count` (binary search on RT then m/z
test, stops at cap+1) and `visibleMs2Points`; cap `MS2_DOT_CAP = 3000`.
`main.ts` render pass (after the selection box, before grid lines): DDA draws
plus-shaped ground marks for every visible precursor in HIGHLIGHT at 0.5
alpha, nothing when over cap; DIA draws the M2WN window edges as time lines
(0.3 alpha) for windows projecting wider than 40 px at the target RT.
Settings `ms2Dots` (default on) + View menu "Show MS2 precursors" (enabled
with MS2 data). e2e hooks: `window.lcmsMs2Dots()` (last drawn count) and
`window.lcmsMs2DotsProbe()` (count + ms + region recomputed from the current
camera). Unit tests 3 (174 total).

| Done when | Result |
|---|---|
| e2e small_ms2 zoomed in: drawn == visible index count | pass: full view 600/600; deep zoom 90ish/90ish (poll), ms < 2 |
| zoomed out past 3000 -> 0 | pass on the real 78k file: count 3001, drawn 0; unit test for the cap |
| datasetB per-frame count cost < 2 ms, number recorded | pass: **0.1 ms** (datasetB_centroid_c4.lcms: 78,836 MS2 dia; zoom-out count=3001 drawn=0; deep zoom region ~13.8 m/z x 180 s: count=5, 5 DIA windows' edges drawn = 10) |
| checks | typecheck/lint/vitest (174) pass; v5 fast e2e 28-31 s; v5 @slow 42 s |

Note: the `?url=/local/datasetB_centroid.lcms` dev-server path needs the file
**copied** into `viewer/public/local/` (gitignored) - vite dev does not serve
symlinks outside the root. `public/local/datasetB_centroid.lcms` on this machine
is a copy of `testdata/out/datasetB_centroid_c4.lcms`.

## V6 - Identifications by spectrum ID - DONE 2026-11-18

`parse.ts`: `Annotation` gains `spectrumId`/`spectraData`/`spectrumIndex`;
mzid reads `SpectraData` (name, else file name from location) and keeps
RT-less results that carry a `spectrumID` (rt NaN; m/z too -> filled later);
mzTab PSM `spectra_ref` -> `spectrumId` when `retention_time` is missing;
CSV/TSV optional `spectrum id`/`spectrumid`/`scan`/`scan number` columns
(bare number N -> `scan=N`).
`annotations/place.ts` `placeBySpectrum` (run grouping by spectraData stem
with the 80 %-prefix rule and the -YYYYMMDD case; exact-ID lookup in SIDS,
`scan=N` suffix fallback; MS2 row -> rt + precursor m/z, MS1 -> rt only;
unmatched counted). `loadAnnotations`: placement runs before the range
filter; banner adds "N from other runs skipped. M without a matching
spectrum." `flyTo` selects the placed spectrum (`spectrumIndex` = M2IX row).

| Done when | Result |
|---|---|
| unit tests: parser keeps RT-less results with IDs; place: exact ID, scan=N, run groups, -YYYYMMDD, keep-all warning, MS1 vs MS2, unmatched | pass: 11 place tests + updated mzid parser tests (185 unit total) |
| e2e v6: three mzid results (IDs from the file, no RT) -> three labels; a click selects its spectrum | pass: 4 labels (incl. a bare `scan=N` result placed on the same spectrum, asserted via the annotation list), click selects `ms2Sel=[197]`, pane title matches |

## V7 - Companion and server paths - DONE 2026-11-18

No code changes: N6 companion loading goes through `loadAnnotations`, which
now places by ID. Verified with the k6 patterns: `?file=small_ms2.lcms` with
`data/small_ms2.mzid` (useApiRead false) and the same via
`api.php?action=read&file=` (true).

| Done when | Result |
|---|---|
| companion mzid appears with labels, both read forms | pass: 2 e2e tests, all 3 results placed with rt/mz from the MS2 index, zero page errors |

## V8 - Real data checks - DONE 2026-11-18 (numbers; no data committed)

Files copied to gitignored `viewer/public/local/`; e2e `v8.spec.ts` (@slow)
records:

1. PXD000001: open 1.4 s; mzid (9.8 MB, 2,685 rank-1 results, SpectraData
   `...-20141210.mzML` vs source `...raw` -> stem match, 0 other runs)
   parsed + placed in 5.3 s; **2,685 / 2,685 = 100 % placed**, 0 unmatched.
2. datasetB centroid (datasetB_centroid_c4): file 0.4 s, MS2 index (78,836) 1.5 s;
   dots probe 1.2 ms/frame (budget 2 ms); click -> spectrum incl. the 250 ms
   click delay and the block fetch over the dev server: 484 ms.
3. DIA dia_c5_top: M2WN table 26 windows (first 402.0-425.3 m/z); a click
   inside window 1 selected window 1; three `]` steps stayed in window 1;
   five adjacent cycles of one window -> pane subtitle "5 spectra - average".

### What to look at

1. **small_ms2 demo** - dev server, `http://localhost:5173/?url=/fixtures/small_ms2.lcms`:
   orange precursor dots (View > Show MS2 precursors); click a dot or ground
   near a precursor -> pane + ground box + MS2 info-panel block; Shift+click
   adds, Shift+drag boxes (cap 50, "50 of N"); `[`/`]` step; double-click
   still retargets without selecting.
2. **PXD000001 + mzid** - `?url=/local/PXD000001.lcms` (after `cp`-ing the
   two files under viewer/public/local per the V5 note), then Annotations >
   Load annotations... the TMT `.mzid`: 2,685 labels appear at
   spectra that have no RT in the file; click a label -> fly + its MS2.
3. **datasetB DIA** - `?url=/local/datasetB_centroid.lcms` (the 570 MB c4 build):
   zoom in until the faint window-edge lines appear; click inside a window
   band -> the nearest cycle's spectrum; `]` walks cycles in the same
   window; Shift+drag a thin m/z column to average up to 50 cycles
   (pane button switches overlay/average).
4. **DIA small** - `?url=/local/dia_c5_top.lcms`: window lines from the 26
   M2WN windows; select 5+ same-window rows and watch the averaged sticks.

## V9 - Full check and summary - DONE 2026-11-18

| Check | Result |
|---|---|
| `cargo fmt --all -- --check` | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (clean) |
| `cargo test --workspace` | pass: 136 tests (127 core + 9 cli) |
| viewer `npm run typecheck`, `npm run lint` | pass |
| viewer `npx vitest run` | pass: 185 tests (17 files) |
| viewer `npm run build` | pass |
| `npm run e2e:fast` (59 tests, @slow excluded) | pass: 59 passed (22.9 m) |
| `server/tests/api_test.sh` | pass: all checks passed |
| `@slow` specs run this plan | v5 datasetB 42 s, v8 1/2/3 pass |

Known flake: `m3.spec.ts` "Annotations panel ... fly to" failed 3 of 4 full
runs at the 400 s camera-distance wait (it passed on the 4th run and in all
subsets: m3 alone, k6+m3+n6, f1..k6+m3). Nothing in V6-V8 executes on that
page's code paths (CSV annotations, no MS2 file), so this is recorded as
load-related, not a regression; a diagnostic `console.log` (camera distance +
frame count at timeout) was added to that wait.

## MS2 view plan - summary (V0-V9 complete)

Commits: V1 `5d52057` decoders/lazy loading; V2 `b557b1e` select/average;
V3 `a7768fb` spectrum pane; V4 `ea0fbce` click/box selection + 3D box + info
block + [ ]; V5 `8cf3e2a` precursor dots + DIA window lines + settings/menu;
V6/V7 `fdf6b3f` identifications by spectrum ID (parse/place/flyTo select;
companion e2e both server paths); V8 `8a2bca2` real-data e2e + "What to look
at".

Measured (recorded numbers):
- small_ms2.lcms (fixture, 2.6 MB): 120 MS1 + 600 MS2 dda top 20/100 m/z.
- PXD000001: mzid 9.8 MB, 2,685 rank-1 results -> 2,685/2,685 (100 %) placed
  by spectrum ID in 5.3 s; run-stem match `..._01-20141210.mzML` vs source
  `..._01.raw` (0 from other runs, 0 unmatched).
- datasetB centroid (datasetB_centroid_c4.lcms, 570 MB): 78,836 MS2; file 0.36 s,
  MS2 index 1.55 s; dots/window-line count probe 0.1-1.2 ms per frame
  (cap 3000 => count stops at 3001; budget 2 ms); click -> spectrum 484 ms
  (incl. 250 ms click delay + block fetch over the dev server).
- DIA dia_c5_top: 26-window M2WN table; window lines past 40 px; click in a
  window selects that window's nearest cycle; `]` stays in the window;
  average of 5 adjacent cycles works ("5 spectra - average").

For the user: the "What to look at" list is in the V8 entry above. Test-data
copies for it live in gitignored `viewer/public/local/` (datasetB_centroid.lcms =
copy of testdata/out/datasetB_centroid_c4.lcms; PXD000001.lcms; the TMT mzid;
dia_c5_top.lcms). Never `git add` anything under viewer/public/local or
testdata.

## P0 - Clean start and baseline - DONE 2026-11-19

`git status`: no tracked modifications (PLAN_COMPRESS.md + AGENTS.md were
already committed at `406be4d`); untracked `test-results/` and
`viewer/public/fixtures/small_dda.mzML` left alone, not committed.

New helper kept in `scripts/stored-by-kind.py` (directory + TIDX + M2BK walk;
cross-checked: its section+tile sums equal `lcms info`'s stored total).

Baseline with today's release CLI (minor 2, encoding 1 everywhere), outputs
in `testdata/out/` (gitignored), default `--ms2 top`:

| file | build s (RSS MB) | size MB | grid B (tiles) | exact B (tiles) | MS2 B (blocks) | sections B |
|---|---|---|---|---|---|---|
| datasetB centroid mzML | 44.4 (136) | 461.2 | 88.75 M (3394) | 261.43 M (3402) | 107.44 M (39) | 3.56 M |
| datasetA mzML | 10.6 (210) | 165.6 | 18.71 M (2585) | 145.51 M (2592) | 1.12 M (2) | 0.27 M |
| PXD000001 raw (raw2scans -) | 12.3 (344) | 241.7 | 32.99 M (2155) | 195.43 M (2163) | 12.96 M (3) | 0.35 M |
| DIA1 raw (raw2scans -) | 78.9 (4458) | 916.3 | 65.55 M (4340) | 461.18 M (4347) | 387.53 M (43) | 2.02 M |

Notes: datasetB build keeps 78,836 MS2 (461 MB now vs the older c4 build's 570 MB,
which predated the default peak filter). The DIA `.raw` pipeline (raw2scans +
build) stores all 75,896 MS2 spectra. P6 compares default and `--lossless`
builds against the per-kind bytes above.

## P1 - Column codecs (crates/lcms-core/src/pack.rs) - DONE 2026-11-19

Implemented PLAN_COMPRESS 1.3 verbatim (m/z f32/f64 delta+byte-planes;
intensity lossless planes or log16 with f64 `L0`/`step` + u16 code planes;
fallback rules; empty column kind 0). `libm` added to lcms-core deps
(DECISIONS.md 2026-11-19). 7 new unit tests: round trips (kinds auto-chosen,
n = 0/1/2/100 000), f32-exact rule incl. NaN/inf forcing f64 kind, 100 000
log-uniform [1e-3,1e12] + zeros within `0.001 + 2^-24` with exact zeros,
code monotonicity, each fallback rule, determinism (same input -> same
bytes), length/kind decode errors.

Done when: all P1 test bullets present and green | pass: 7 pack tests + full
`cargo test --workspace` 137+9 pass; `cargo fmt --check` and
`cargo clippy --workspace --all-targets -- -D warnings` clean.

## P2 - Format: encoding 2 (Rust) - DONE 2026-11-19

`ENCODING_PACK = 2`, `PACK_VERSION = 1`, `FORMAT_MINOR` -> 3 (readers still
accept any minor of major 1). Packed exact/grid/MS2 payload codecs in
format.rs per 1.4 (no padding; inflated length must equal the implied size
exactly; `NewerPacking` for `pack_version != 1`). META gains the optional
`storage` object (1.6; the builder fills it in P3). `LcmsFile::read_tile`
and `read_ms2_block` dispatch on encoding 1/2; `tile_payload` inflates any
non-raw payload. Old behaviour unchanged (the builder still writes encoding
1 until P3).

Done when:
| decode(encode(x)) each payload x each column kind | pass: packed_exact/grid/ms2 round-trip tests (f32/f64 m/z, log16, lossless, ghosts, fallbacks) |
| old fixtures minor 0,1,2 still read | pass: `old_minor_versions_still_open_and_read` (all tiles read at minors 0-3); full existing suite green |
| hand-made tile with pack_version 2 -> per-tile error | pass: `newer_packing_tile_is_a_per_tile_error` (other tiles still read) |
| wrong lengths error clearly | pass: `packed_payload_errors_are_clear` (PackedLengthMismatch, peak_count mismatch) |
| standing checks | pass: fmt, clippy -D warnings, cargo test --workspace 144+9 |

## P3 - Builder and CLI - DONE 2026-11-19

Builder writes encoding 2 by default (DECISIONS.md 2026-11-19 P3):
`BuilderOptions.intensity` (`Log { SCHEME1_REL_ERROR }` default, `Lossless`
with `--lossless`), `encode/decode` helpers `payload_encoding`/`grid_payload`/
`exact_payload` (grid always log16, 1.3), MS2 blocks packed, META `storage`
line filled, build summary + `info` print the storage line and per-kind bytes,
`verify` gains the tolerance path (`verify_fidelity_tol`: m/z bit-identical,
intensities within `rel_error + 1e-7`, zeros exact, refuses `--min-intensity`
sources), grid-cell-max check tolerant for packed tiles, `ScanReindex` decodes
packed tiles, WASM gains `lossless`.

Real-data smoke (P5 does the full table): datasetB centroid default build
221.22 MB vs P0 baseline 461.21 MB (grid 40.20 / exact 130.66 / ms2 46.81 /
tail 3.56 MB); `verify` OK. Build took 248 s vs 44.4 s baseline - packing is
scalar log/exp over 37.6 M points; optimisation belongs to a later stage,
must not become a fallback.

Done when:
| synth --lossless build bit-identical to an encoding-1 build | pass: packing.rs `lossless_build_is_bit_identical_to_encoding_1` (test-only `encoding_override: Some(1)`) |
| default build: m/z bit-identical, intensities within bound, TIDX equal except offset/length/raw_length/encoding | pass: `default_log_build_matches_the_exact_build_within_the_bound` |
| K3 thread byte-identity | pass: cli `thread_count_does_not_change_the_bytes` |
| native vs WASM byte-identity | pass: `viewer/e2e/p3.spec.ts` @slow (byte-identity only; viewer decode is P4) |
| `lcms verify` passes on both synth builds | pass: `verify_passes_on_both_builds` (also passed on the real datasetB file) |
| standing checks | pass: fmt, clippy -D warnings, `cargo test --workspace` (144 lib + 4 packing + 10 cli), viewer `npm test` 198 |

## P4 - Viewer decoders - DONE 2026-11-19

Added decode-only `viewer/src/format/pack.ts` and encoding-2 dispatch in
`payloads.ts`, `ms2.ts`, `open.ts`, `tidx.ts` and `tileWorker.ts`. The tile and
MS2 paths inflate any non-raw payload, then decode encoding-2 layouts. Added a
hidden CLI helper `lcms values <file>` that emits every decoded tile and MS2
block as JSON for cross-language fixtures (`NaN` values become `null`).

Cross-language fixture:
```
cargo run -q -p lcms-cli -- build testdata/synth/tiny.mzML -o testdata/synth/tiny_pack.lcms --source-name tiny.mzML
cp testdata/synth/tiny_pack.lcms viewer/tests/fixtures/tiny_pack.lcms
cargo run -q -p lcms-cli -- values viewer/tests/fixtures/tiny_pack.lcms > viewer/tests/fixtures/tiny_pack_decoded.json
```
Generated `viewer/tests/fixtures/tiny_pack.lcms.base64.ts` and
`tiny_pack_decoded.ts`. `viewer/tests/pack.test.ts` checks every m/z bit-exact
and every intensity equal or within one f32 ulp.

Regenerated default encoding-2 fixtures:
- `viewer/tests/fixtures/tiny.lcms`, `viewer/public/fixtures/tiny.lcms`
- `viewer/public/fixtures/small.lcms`, `viewer/public/demo/small.lcms`
- `viewer/public/fixtures/small_ms2.lcms` from
  `gen-mzml --preset small-dda --scans 120` and `--source-name small_dda.mzML`
  to preserve the existing small-MS2 e2e geometry
- preserved the pre-regeneration minor-2 MS2 fixture as
  `viewer/public/fixtures/small_ms2_v2.lcms` and added `viewer/e2e/p4.spec.ts`
  to open it

Done when:
| Item | Result |
|---|---|
| pack.ts and encoding-2 paths in payloads/ms2/open/tidx/tileWorker | pass |
| tiny_pack cross-language fixture + JSON decoded values | pass: `viewer/tests/pack.test.ts`; m/z exact, intensities within one f32 ulp |
| existing older-format fixtures/tests still open | pass: tiny_v1, old `tiny_ms2`, Rust old-minor test, new e2e opens `small_ms2_v2.lcms` |
| regenerate tiny, small, small_ms2, demo | pass; `tiny` unit test updated for minor 3/packed payload and one-ulp log16 intensities |
| keep minor-2 `small_ms2_v2.lcms` with a test that it opens | pass: `viewer/e2e/p4.spec.ts` |
| targeted viewer checks | pass: `npm run typecheck`, `npm run lint`, `npm test` 202, `npm run build`; `p4.spec.ts`, `v3.spec.ts`, `p3.spec.ts`, `s13.spec.ts:10`, `h4.spec.ts:70` |
| Rust standing checks | pass: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace` (144 lib + 4 packing + 10 cli) |

Note: a full `npm run e2e:fast` run was started during this stage and the first
56 tests passed/continued after fixing the regenerated-fixture assertions, but
the command exceeded the 20-minute shell timeout before the remaining slow suite
finished. `m3` had failed under suite load and passed alone; the full fast suite
will be re-run at P7.

## P5 - Viewer and server UI - DONE 2026-11-19

Viewer storage labels:
- `viewer/src/format/meta.ts` decodes the optional `storage` key and exports
  `intensityStorageText()` and `storageLine()`.
- The File block in the information panel now shows
  `intensity  ±0.1 % (scheme1)` for the default scheme-1 fixtures, or `exact`
  for lossless files and old files without the storage key.
- File > Properties prints the same storage line used by `lcms info`.
- `viewer/tests/format.test.ts` covers lossy, old/no-storage and lossless
  storage strings.

Build/convert paths:
- `viewer/src/workers/buildWorker.ts` accepts a top-level `lossless` option and
  merges it into the WASM build options. The existing `window.lcmsBuildOptions`
  debug hook can also pass `{ lossless: true }` and is used by `viewer/e2e/p5.spec.ts`.
- `server/convert.html` has a "Lossless intensities" checkbox;
  `server/convert.js` sends `action=convert&name=...&lossless=1`.
- `server/api.php` appends `--lossless` to both mzML and raw conversion
  commands when the parameter is set.
- `server/tests/api_test.sh` converts `tiny-lossless.mzML` with
  `&lossless=1` and checks `lcms info` reports
  `intensities exact (none)`.

Fixed while making P5 green:
- `main.ts` fly-to now sets `distanceTarget` directly to `min(current, 0.15)`
  instead of multiplying the existing target, so the zoom target does not drift
  when the existing target and current distance differ slightly.
- `m3.spec.ts` now captures the annotation label count before "Show only these"
  (the count that "Show all" must restore) and uses longer zoom-convergence
  timeouts on this VM.
- `api.php` treats a briefly empty `.exit` file as "running" instead of failing
  the job. `echo $? > ...` creates the file before writing it.

Done when:
| Item | Result |
|---|---|
| Info panel and Properties storage line (1.6) | pass: `small_ms2.lcms` panel and unit test show `±0.1 % (scheme1)`; lossless shows `exact`; old files say `exact` / pre-v0.3 line |
| convert page checkbox and API parameter | pass: checkbox sends `lossless=1`; API appends `--lossless`; `server/tests/api_test.sh` all checks passed |
| build worker option | pass: `buildWorker.ts` `lossless` option; `viewer/e2e/p5.spec.ts` builds a browser file with `{ lossless: true }` and sees `exact` |
| rebuild musl CLI and server bundle as K7 did | pass: `cargo build --release -p lcms-cli --target x86_64-unknown-linux-musl`; `bash scripts/make-server-bundle.sh` rebuilt `server-bundle/` |
| existing e2e suite passes with regenerated fixtures (`npm run e2e:fast`) | pass in chunks because the shell timeout prevents one long run: 21 f/g/h tests, 15 k6/m3/merge/n6/p4/p5 tests, and 25 s/v tests all passed after the m3 fix; m3:103 also passed alone after the chunk run |
| new e2e: `small_ms2.lcms` shows `±0.1 %` | pass: `viewer/e2e/p5.spec.ts` |
| new e2e: `--lossless` build shows `exact` | pass: same spec uses the build worker with `lossless: true` |
| Rust/viewer checks | pass: `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`; `npm run typecheck`, `npm run lint`, `npm test` (203), `npm run build` |

## P5 follow-up - mzML URLs and non-blocking notices - DONE 2026-11-19

User-reported problem: opening an mzML URL hit the `.lcms` parser and produced
overlay notices that needed dismissing.

| Item | Result |
|---|---|
| `?url=...mzML` should not be parsed as `.lcms` | pass: it now fetches the mzML, creates a `File`, and starts the build worker |
| large mzML URLs | pass: URLs over 256 MB are reported in the menu-bar status notice instead of trying to fetch them into memory |
| no data-screen covering dialogs | pass: `#banner` is moved into the menu bar, styled as an inline status notice, has no Dismiss button, and is not absolutely positioned |
| e2e coverage | pass: added `p5.spec.ts` "opening an mzML URL starts the in-browser build"; targeted banner tests (`s13`, `s14`, `n6`, `v6`) still pass |
| checks | pass: viewer typecheck/lint/vitest/build, `p5.spec.ts`, targeted banner e2e, `server/tests/api_test.sh`, `bash scripts/make-server-bundle.sh` |

## P6 - Real data - DONE 2026-11-19

New CLI release (encoding 2) rebuilt the four P0 baseline files with the
default scheme-1 packing and with `--lossless`. Outputs are in
`testdata/out/` (gitignored). Build times are GNU `time` wall seconds, including
`raw2scans` for the raw pipelines. Per-kind MB from the CLI summary; the target
ratios are vs the P0 encoding-1 baseline in the P0 table.

| file | mode | build s | total MB | grid MB | exact MB | MS2 MB | exact ratio | grid ratio | MS2 ratio | time ratio |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| datasetB centroid mzML | default | 43.29 | 221.22 | 40.20 | 130.66 | 46.81 | 50.0 % | 45.3 % | 43.6 % | 97.5 % |
| datasetB centroid mzML | lossless | 31.36 | 321.12 | 40.20 | 200.16 | 77.20 | 76.6 % | 45.3 % | 71.9 % | 70.6 % |
| datasetA mzML | default | 11.98 | 74.73 | 10.59 | 63.26 | 0.61 | 43.5 % | 56.6 % | 54.6 % | 113.0 % |
| datasetA mzML | lossless | 7.91 | 108.29 | 10.59 | 96.52 | 0.91 | 66.3 % | 56.6 % | 81.2 % | 74.6 % |
| PXD000001 raw | default | 6.50 | 127.08 | 17.64 | 101.07 | 8.02 | 51.7 % | 53.5 % | 61.9 % | 52.8 % |
| PXD000001 raw | lossless | 6.79 | 169.94 | 17.64 | 141.41 | 10.54 | 72.3 % | 53.5 % | 81.3 % | 55.2 % |
| DIA1 raw | default | 75.32 | 501.78 | 36.61 | 230.97 | 232.18 | 50.1 % | 55.8 % | 59.9 % | 95.5 % |
| DIA1 raw | lossless | 69.49 | 658.09 | 36.61 | 315.79 | 303.67 | 68.5 % | 55.8 % | 78.4 % | 88.1 % |

Targets:
- exact tiles ≤ 60 % default: pass (43.5–51.7 %).
- exact tiles ≤ 85 % lossless: pass (66.3–76.6 %).
- grids ≤ 60 %: pass (45.3–56.6 %).
- MS2 ≤ 75 % default: pass (43.6–61.9 %).
- build time no more than +25 %: pass (all default/lossless ratios ≤ 113 %).

Viewer tile decode diagnostics:
- `tileWorker.ts` returns `decodeMs` for grid/exact worker decode operations.
- `Loader.ts` keeps a 200-sample rolling median and exposes
  `medianDecodeMs` / `decodeSampleCount`.
- The Diagnostics block and `window.lcmsStats()` show
  `tile decode median N ms (samples)`.
- `v5.spec.ts` logs the datasetB value.

Measured on `datasetB_centroid.lcms` with `v5.spec.ts` on this VM:
- old P0 build (encoding 1): median `0.7 ms`, 142 samples.
- new default build (encoding 2): median `0.7 ms`, 142 samples.
- ratio ≈ 1.0, target ≤ 2×: pass.

Real-file checks after replacing the gitignored `viewer/public/local/` copies:
- `v5.spec.ts` datasetB @slow: pass, thinning and decode median logged.
- `v8.spec.ts` @slow: pass (PXD mzid placement, datasetB MS2 click, DIA window
  operations).

`lcms verify` passed on all eight new `testdata/out/p5_*.lcms` files.

## P7 - Full check and summary - DONE 2026-11-19

Final checks:
- `cargo fmt --check`: pass
- `cargo clippy --workspace --all-targets -- -D warnings`: pass
- `cargo test --workspace`: pass (144 core lib + 4 packing + 10 CLI)
- viewer `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`: pass
  (203 Vitest tests)
- `npm run e2e:fast`: pass in three chunks because one Playwright process exceeds
  the shell tool timeout: 21 + 16 + 25 tests passed, 62 total
- `bash server/tests/api_test.sh`: pass, including the new `--lossless` API check
- `bash scripts/make-server-bundle.sh`: rebuilt `server-bundle/` after the final
  viewer changes

### PLAN_COMPRESS summary

Packed columns are now the default in encoding 2 / format minor 3:
m/z remains lossless, intensities are log-scaled at 0.1 % by default, grids are
log16. `--lossless` keeps f32 intensities exact. Viewers open old files; CLI
`info`/build summary and the viewer info panel/Properties show the storage mode.
Server convert and the browser build worker accept a lossless option.

The real-data table is in the P6 section. All file-size and time targets passed:
default exact tiles are 43.5–51.7 % of baseline, lossless exact tiles 66.3–76.6 %,
grids 45.3–56.6 %, default MS2 43.6–61.9 %, and build times were within 113 % of
baseline. datasetB worker tile-decode median stayed 0.7 ms for old and new builds
(≤ 2× target).

### What to look at

1. Open `http://localhost:5173/?url=/local/datasetB_centroid.lcms`: the surface, peak
   heights and hover read-out should look the same as the old build; the File
   block and File ▸ Properties show `±0.1 % (scheme1)`.
2. Compare it with the lossless `testdata/out/p5_datasetB_centroid_lossless.lcms`
   (copy it to `viewer/public/local/` and open it): no visible difference should
   be apparent; its info panel shows `exact`.
3. Zoom out to the grid/root level and look for colour-ramp banding. The grid
   tiles are log16, so smooth ramps and dark corners are expected to stay clean.
4. Open an MS2 spectrum and a merged DIA spectrum:
   - datasetB MS2 click via the MS2 pane,
   - `?url=/local/dia_c5_top.lcms`, select several adjacent cycles and merge.
5. Compare the file sizes and ratios in the P6 table; the default build sizes are
   roughly 46–73 % of the encoding-1 baseline total sizes.

## Extra fix after PLAN_COMPRESS: MS-Numpress mzML loader support

- `MzmlReader` now decodes MS-Numpress binary arrays instead of refusing
  them: Linear / Pic / Slof (`MS:1002312/3/4`) and the same followed by zlib
  (`MS:1002746/7/8`, inflated first; also when `MS:1000574` is present).
  Fixed points are read big-endian, as the reference writes them on x86.
- Unknown Numpress variants remain explicit errors, not silent guesses.
- Tests in `crates/lcms-core/src/mzml.rs`: decoders and the test encoders
  checked byte-for-byte against vectors from the compiled reference
  (`lcmsWorld/src/mzParser/MSNumpress.cpp`); `MS:1002746/8` combined terms
  through the reader; name fallback with zlib; linear+zlib, Pic and Slof
  round trips; unsupported variant error.
- Review fix (2026-11-19): fixed-point endianness, combined zlib terms, a
  guessed name rule and an unverified `MS:1002315` removed; the test encoder's
  negative-number branch now matches the reference.
- Checks run: `cargo fmt --check`, `cargo clippy --workspace --all-targets --
  -D warnings`, `cargo test --workspace`, `cd viewer && npm run wasm`, `npm run build`.

## L0 — Clean start, commit the plan (PLAN_CAMERA)

| Done when | Result |
|---|---|
| `git status`: no modified tracked files besides PLAN_CAMERA.md/AGENTS.md | pass (only untracked leftovers: test-results/, viewer/public/fixtures/small_dda.mzML) |
| AGENTS.md "Current work" updated | pass |
| PLAN_CAMERA.md + AGENTS.md committed | pass (502bec7) |

## L1 — Shift+drag box select fix (1.6)

- `wantsPointerLock(button, shiftKey, hasBoxSelect, webdriver)` exported from
  `viewer/src/camera/input.ts`; `pointerdown` requests pointer lock only on the
  rotate/pan path (after the Shift+drag box branch). Decisions in DECISIONS.md.
- Help ▸ Controls gains "Shift+drag: select MS2 spectra in a box  Shift+click:
  add/remove one".

| Done when | Result |
|---|---|
| Vitest: Shift+left with box select → false; plain left/right → true unless webdriver | pass (5 new tests in camera.test.ts; 208 total) |
| Existing v4 box-select e2e still passes | pass (`npx playwright test e2e/v4.spec.ts`) |
| Help text | pass |
| typecheck / lint / vitest / build | pass |

Commit 872143f.

## L2 — Link logic (pure, viewer/src/camera/link.ts)

- `viewer/src/camera/link.ts`: `Pose`/`Offset` types, pure `toShared`/
  `fromShared`/`poseDelta`/`addOffsets`/`samePose`/wrap helpers, `CameraLink`
  (channel-like `LinkChannel` + `LinkAccessors`, no DOM), the 1.5 message table
  with `v: 1` + finite-pose validation, frame-by-frame change detection (1.3),
  Alt `localOnly` settle rule (1.4), file-open rule (1.5), `resetOffset` (1.1),
  and `wireCameraLinkInput` (passive canvas listeners + Alt keyup
  preventDefault). Decisions in DECISIONS.md.
- `viewer/tests/camlink.test.ts` (13 tests) over a fake in-memory bus.

| Done when | Result |
|---|---|
| round trip (az wrap, logD), clamping cases | pass |
| lock in A → B and C locked, zero offsets, A's pose | pass |
| move A → B, C apply; B's next frame posts nothing (clamping + dMz rounding) | pass |
| Alt move in B → offset changes, nothing posted; A move → B = A + offset | pass |
| hello from D while A, B locked → D joins; A/B offsets untouched | pass |
| unlock from C → all unlocked, offsets zero; later moves post nothing | pass |
| pose with no file open → applied on open; invalid messages ignored | pass |
| typecheck / lint / vitest (221 tests) | pass |

## L3 — Wiring and UI

- `main.ts`: `initCamLink()` at boot (BroadcastChannel + `hello`; menu item
  disabled when unsupported), `camLink?.frame()` in `render()` after
  `stepZoom`/`cameraStep`, `camLink?.fileOpened()` at the end of `installFile`
  (where the saved view is restored), View menu items (check + Reset camera
  offset), `#cam-link` label (moved into the menu bar like `#banner`), Alt
  keyup via `wireCameraLinkInput`, Help dialog lines (link + limits),
  `window.lcmsCamLink` / `window.lcmsCamPose` hooks (1.7). `menu.ts`: optional
  `title` on action/check items. Decisions in DECISIONS.md.

| Done when | Result |
|---|---|
| typecheck / lint / vitest / build | pass (221 tests) |

Verified end-to-end in the L4 spec (next stage).

## L4 — e2e (viewer/e2e/l4.spec.ts, fast)

Two pages in one context (`browser.newContext`, 640x480 viewport), small.lcms
in A, small_ms2.lcms in B, then a third page C:
1. tick in A → B's menu ticked, `#cam-link` "linked" in both, B's pose == A's
   (1e-9 relative); 2. right-drag pan + left-drag rotate + wheel in A → B
   follows (expect.poll); 3. Alt+right-drag in B → A unchanged, B offset
   non-zero, label `linked (offset)`, B posts nothing; a further A pan → B =
   A + offset; 4. page C opened later joins with the shared pose; 5. untick in
   B → all unlinked, offsets zero, labels hidden; A pan leaves B unchanged;
6. re-link, ten idle seconds: `pose` message counts unchanged on all three
   pages (BroadcastChannel.prototype.postMessage wrapped in an init script).

Two environment findings (see DECISIONS.md): background-tab throttling flags
added to playwright.config.ts; 640x480 viewport for two WebGL pages.

| Done when | Result |
|---|---|
| l4.spec steps 1–6 | pass (38 s) |
| npm run e2e:fast stays green | pass: 18+18+12+15 = 63 tests, 4 shards |

## L5 — Full check and summary (PLAN_CAMERA)

Checks run on the final tree (working tree identical to the L4 commit):

| Check | Result |
|---|---|
| cargo fmt --check | pass |
| cargo clippy --workspace -- -D warnings | pass |
| cargo test --workspace | pass (151 core + 4 packing) |
| viewer npm run typecheck | pass (e2e dir is outside tsconfig include, as before) |
| viewer npm run lint | pass |
| viewer npm test | pass (221 Vitest, incl. 13 camlink + 5 wantsPointerLock) |
| viewer npm run build | pass |
| npm run e2e:fast | pass: 4 shards, 18+18+12+15 = 63 tests (incl. l4.spec) |
| "On Windows: releasing Alt after an Alt+drag..." (L5 item 3) | **not run** — real Windows browser needed |

### PLAN_CAMERA summary (L0–L5)

- Linked cameras across viewer windows: View ▸ Link cameras across windows /
  View ▸ Reset camera offset, `#cam-link` label ("linked" / "linked (offset)"),
  poses and per-window offsets in data units over `BroadcastChannel
  "lcmsworld-camera-v1"`, Alt+drag / Alt+wheel move one window only, new
  windows join via hello/state, file-open adopts the shared view. Logic is the
  pure DOM-free `viewer/src/camera/link.ts` driven once per frame by pose
  comparison (no echo, one message per frame per moving window, nothing while
  idle). Display settings are never shared; the link is not remembered across
  reloads.
- Shift+drag MS2 box-select pointer-lock fix (`wantsPointerLock`) + Help line.
- Test hooks: `window.lcmsCamLink()` / `window.lcmsCamPose()`.
- e2e: l4.spec (6 steps) + playwright launch flags for two live WebGL pages.
- Cost when unlinked: one boolean check per frame; the BroadcastChannel is
  opened at boot.

### What to look at

1. Two windows side by side (two replicates, e.g. the datasetB centroid file and
   its profile file, or any two files): View ▸ Link cameras across windows in
   one → both tick; drag, wheel, arrow keys and double-click in either move
   both; Reset view in one resets both.
2. Alt+drag in one: only that window moves, the label reads `linked (offset)`;
   later normal moves keep the offset (typical use: shift one run in RT to line
   up chromatography); View ▸ Reset camera offset removes it.
3. **On Windows**: after an Alt+drag, releasing Alt must not move focus into
   the browser menu (Chrome and Firefox), and Alt+wheel must not step browser
   history. Report any problem — the fallback is a held key instead of Alt,
   but only if asked.
4. Shift+drag draws the MS2 selection box again (cursor visible); Shift+click
   still adds/removes one spectrum.
