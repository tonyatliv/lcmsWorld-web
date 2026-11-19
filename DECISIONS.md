# Decisions

One dated entry per decision. Format: date, topic, what was found, what was chosen.

## 2026-11-12 — TypeScript pinned to 5.9.3 (not the template's 7.x)

Found: create-vite 9.3.4's vanilla-ts template pins `typescript@~7.0.2`, but
typescript-eslint 8.72.2 (latest) has peer dependency `typescript >=4.8.4 <6.1.0`.
Chosen: pin `typescript@5.9.3` (latest 5.x). vite 8, vitest 4 and typescript-eslint all
work with it. Revisit when typescript-eslint supports TS 7.

## 2026-11-12 — `compress` is infallible; its unreachable error path panics

Found: PLAN.md S1 fixes the signature `compress(&[u8]) -> Vec<u8>` (no Result). flate2's
encoder API is io::Write-based, so it reports io::Error even when the destination is an
in-memory Vec, where failure cannot occur. Chosen: keep the plan's signature and panic with a
clear message on the impossible error, rather than returning a short/empty Vec silently
(A5 rule 6: no silent fallback). `decompress` does return Result as planned.

## 2026-11-12 — Header::decode requires the whole 64-byte header

Found: B4 says a viewer reads bytes [0,64) in one read; the header table has 12 reserved
bytes after tail_offset. Chosen: `Header::decode` rejects buffers shorter than 64 bytes
(Truncated) and ignores any extra bytes, so a file shorter than a header fails loudly.



## 2026-11-12 — mzML time unit defaults to minutes

Found: PLAN.md S2 says "if no unit is given assume minutes (record in DECISIONS.md after
checking the C++)". C++ `MzmlLoader.h:34` initialises `useSeconds = false`, and
`MzmlLoader.cpp:345-360` only switches to seconds on `UO:0000010`. Chosen: minutes unless
`unitAccession="UO:0000010"`; `UO:0000031` also minutes. Stored in seconds (B3).

## 2026-11-12 — array defaults when cvParams are absent

Found: `MzmlLoader.h:31-34` defaults `bigData64 = 0` (32-bit) and `compressedData = 0`
(uncompressed). Chosen: same defaults in the reader when a binaryDataArray omits
MS:1000521/MS:1000523 or MS:1000574/MS:1000576.

## 2026-11-12 — Numpress errors only for arrays that would be decoded

Found: the plan requires an `Unsupported("MS-Numpress compression")` error, and separately
that skipped (non-MS1) spectra are never base64-decoded. Many real files compress MS2 with
Numpress while MS1 is plain. Chosen: raise the Numpress error when an MS1 m/z or intensity
array declares it; MS2 arrays are skipped silently like other MS2 data.

## 2026-11-12 — MS1 spectrum without scan start time is an error

Found: the C++ silently keeps the previous spectrum's `lcTime` when MS:1000016 is missing —
this would shift scans, violating A5 rule 6 (no silent fallback). Chosen:
`MzmlError::MissingRt { spectrum_index }`.

## 2026-11-12 — unknown referenceableParamGroupRef ids are ignored

Found: the plan says to apply a group's cvParams as if inline, but says nothing about
references to ids that are never defined. Chosen: ignore the dangling reference (the parser
cannot invent parameters); real converters (msconvert, ThermoRawFileParser) define groups
in `paramGroupList` before use.



## 2026-11-12 — ESLint flat config with explicit @eslint/js

Found: ESLint 10.14 does not resolve `@eslint/js` transitively for config imports.
Chosen: add `@eslint/js` as an explicit devDependency (it is part of the ESLint project,
within the B2 "eslint + typescript-eslint" allowance) and use the flat config
`eslint.config.js` with `js.configs.recommended` + `tseslint.configs.recommended`.

## 2026-11-12 — final-scan `rt_end` fallback uses the previous scan, not the previous strip

Found: B4 says the final scan's `rt_end` is `rt + (rt − previous rt)` but does not say which
"previous" when the last strip holds a single scan. Chosen: the immediately preceding MS1
scan wherever it lives (previous scan in the same strip, else last scan of the previous
strip); only a single-scan file falls back to `rt + 1.0`. This keeps scan time spans
uniform at strip boundaries.

## 2026-11-12 — exact-tile bbox is tightened to its own points

Found: B4 fixes the point-ownership rule (`[mz_min, mz_max)`, rightmost sibling includes
`mz_max`) but not whether an exact tile's bbox stores the node split range or the extent of
its points. Chosen: min/max of the tile's actual points (per scan the sub-range can differ,
so the arrays are not globally sorted). B4's ownership rule is consistent with this: a
shared boundary point always lies inside the right sibling's point range and outside the
left sibling's (`mz_max` of the left sibling is its last actual point).

## 2026-11-12 — duplicated m/z values within a spectrum are legal

Found: the 5.8 GB datasetB profile file (datasetB_noncent.mzML) contains consecutive
identical m/z values inside scans; the plan says exact tiles have "ascending m/z within a
scan" but the S2 reader only guarantees non-decreasing order (it sorts strictly decreasing
pairs). Chosen: verification requires non-decreasing m/z only; duplicates pass. Reduced
fixture: `verify::fixture_tests::duplicated_mz_survives_build_and_verify`. The builder's
binary searches and grid binning are unaffected by duplicates.

## 2026-11-12 — gen-mzml --mb targets decoded point bytes, not file bytes

Found: `gen-mzml --preset big --mb 1000`: the C++ `makeLandscape` sizes the run by point
count; mzML text (base64 + tags) is ~2× the decoded f64+f32 point bytes. Chosen: `big(mb)`
generates `mb * 10^6 / 12` points (12 B per decoded point), so `--mb 1000` yields a ~2 GB
mzML file. Recorded so the supervisor's S5 memory numbers can be interpreted.

## 2026-11-12 — quick-xml read_event_into requires the caller to clear the buffer

Found: the 2 GB synthetic build hit 2.1 GB RSS; quick-xml 0.42 appends each event's bytes
to the caller's buffer and never clears it (its examples clear at the end of the loop).
Chosen fix: `mzml.rs` clears the buffer before each `read_event_into` — reader memory is now
constant. Regression guard: none in unit tests (would need a large input); the S5 CLI checks
on the 2 GB and 5.8 GB files cover it via `MALLOC`/`time -v`.

## 2026-11-12 — camera control constants for the web camera

Found: C++ Camera.cpp uses `Globals::mouseSpeed` (user slider), MIN_DISTANCE = 242 and
MAX_DISTANCE = 647500 in its own un-normalised world units, and the wheel feeds a
distance-proportional dragZoom (plus a second, elevation-only wheelMove). The plan
explicitly specifies "wheel zooms toward the target (multiplicative)". Chosen: rotation
sensitivity 0.006 rad/px; multiplicative wheel `d *= exp(0.0015·deltaY)`; distance clamp
0.2..100 B7-normalised world units (the B7 ground footprint is ~1.8×1, so these bracket a
reasonable min/max view); C++'s user "mouse speed" slider arrives with the UI stage and
scales these. Arrow keys step 2 % of the data span. Double-click re-aims within the data
bbox exactly like C++ updateCameraTarget's range check.

## 2026-11-12 — window.lcmsState global for e2e/debug

The Playwright e2e needs the target/camera state (e.g. target clamping on pan). Chosen:
main.ts assigns `window.lcmsState` (the single state object) — a debug/e2e hook, harmless
in production. Revisit if the state is ever moved into a module with ownership semantics.

## 2026-11-12 — grid GPU details (S8)

Array texture is R32F exactly as B7 specifies. `upload()` rewrites the entire 128x64
plane rather than h rows: texStorage contents are undefined, and full-plane writes mean
"pad beyond h with zeros" needs no clear pass and leaves no stale layer data. Cull face is
off: main-quad winding is fine but skirt-wall winding in a shared ring is error-prone; at
~130k tris/tile cost is nil (S9 frustum culling does the real work). `window.lcmsUi` Proxy
setter calls requestRender() so console uniform tweaks repaint "immediately" per the S8
check; the S9/S11 slider UI will drive the same object. Playwright fixtures small.lcms and
datasetA.lcms are copied into public/fixtures from testdata (gitignored; the specs
test.skip when missing) to avoid committing 180MB to git.

## 2026-11-12 — exact tile scan_id is the ingestion ordinal (format semantics)

Found: PLAN B4 says exact-tile scan records carry "the scan id"; the Rust builder writes
`base + ordinal` (position in ingestion order, == index into the SCAN section) while
SCAN.spectrum_index carries the mzML id (non-contiguous when MS2 spectra are interleaved).
A TS worker that binary-searched spectrum_index values failed on real files. Chosen:
keep the Rust side (verify is self-consistent) and document the ordinal semantics in the
worker comment; the viewer worker indexes SCAN rt/rtEnd by ordinal. If the format doc
meant mzML ids, that is a Rust-side change to raise for review — no current consumer
needs the mzML id on GPU paths, and picking (S11) can map ordinal -> row of scans soa.

## 2026-11-12 — Loader cancellation keeps workers accountable

A cancelled in-flight request must still report its worker back before that worker can be
reused; the first implementation deleted the inflight entry at cancel time and deadlocked
the pool. Now the entry stays (flagged) until the worker's reply drops it; sync() will not
re-dispatch a tile while its old request is still occupying a worker.

## 2026-11-12 — exact-tile GPU buffers live in the cache entry

The plan's exact budget counts "256 MB of vertex buffers", so buffers are allocated at
cache insert (createTileBuffers in installTile) and freed on eviction via the same freed()
callback as grid layers; no separate buffer pool. `state.showGrid/showExact` are debug
toggles for the supervisor and e2e (not part of the S15 UI list).

## 2026-11-12 — picking runs on CPU copies, deepest drawn tile wins

`heightAt`/`nearest` consult `CacheEntry.cpu` (plane+rowRt / mz+inten+scanIds),
never the GPU. When a grid parent and exact children overlap at the hit point,
the highest-`level` drawn+resident tile is used, so the read-out becomes exact
as soon as the children under the cursor are resident. Stick-interpolation in
`heightAt` (exact kind, between-profile surfaces) mirrors the GPU connected
rule: linear ramp inside a `gap_mz` bridge, else the stick's constant value.

## 2026-11-12 — marker reuses the ground program

The S11 marker is line geometry (4 top edges, 4 verticals, 1 ground line)
through the existing uVP/uColor ground shader - no new program. The read-out
panel is a `#readout` div; picking is throttled by (hover-move | camera-signature)
so idle frames do zero pick work.

## 2026-11-12 — panel state IS the render state

The side panel edits `state.ui`/`state.detail` directly (no shadow model); the
same object is persisted to localStorage debounced per file. Axes are rebuilt
from scratch each rendered frame (a handful of divs) instead of diffing label
identities. Persistence keys on the load label (`?url=...` or the uploaded file
name).

## 2026-11-12 — one builder for both worlds

`lcms-wasm` calls the exact `lcms_core::builder::build` the CLI uses (no wasm-specific
copy of the format logic), through a JS-backed `Read` adapter and `Sink`. That is what
makes browser output byte-identical to native (verified for small/datasetA/datasetB,
`verify --source` passes on the downloaded browser file). Cancellation is cooperative:
the worker sets a flag, read/write throw "cancelled", the worker deletes the partial
OPFS file and reports by the flag (the parser's error chain eats the marker text).

## 2026-11-12 — headless Chromium's ~1 GB ephemeral storage cap

Ephemeral Playwright profiles cap OPFS at ~1 GB regardless of `estimate()`; use
`launchPersistentContext` with a real user-data-dir for the 1 GB/5.8 GB probes.

## 2026-11-13 — ?url= is page-relative

Boot rewrites `?url=` to an absolute URL before handing it to the range worker; relative
URLs would otherwise resolve against the worker script's location (`/assets/` in dist).
The absolute URL doubles as the localStorage persistence key, so dev (origin-local) and
dist-hosted runs share one entry per dataset.

## F4 — axes layout (2026-11-14)

- PLAN_FINISH F4 gives the layout algorithm, not the C++ one (Landscape::addMarkers uses
  ad-hoc 0.001..1000 step tables and a 20 px screen gap). Followed the plan; recorded the
  two places the plan's wording needed interpretation:
  1. "26 px further out" for titles: along the line normal pointing away from the stage
     centre (the direction the numbers themselves sit, extended).
  2. "the end nearer the camera" for number placement: squared world distance of the line's
     ground endpoints to camera.eye() (ground y=0), compared before screen clipping; the
     clipped end then decides between the "14 px beyond the data edge" and "just inside the
     border" placement.
- Grid lines are a GL LINES program (aPos/uVP/uColor) with SRC_ALPHA blending at alpha 0.3
  ("text colour at 30 %"), depth test on, drawn between the ground quad and the tiles;
  render() was reordered ground->lines->tiles to match the plan's depth intent (tiles were
  previously drawn before the ground quad, equivalent under the depth test).

## F7 - D1 exact-level geometry (join, inferred zeros, caps)

- Amended drawing rule implemented in `viewer/src/render/exactShape.ts` (pure CPU
  reference: `pieces()`, `pieceAt()`, `heightAt()`) and mirrored in the
  `ExactRenderer` vertex shader. The shader and the CPU twin interpolate in
  WORLD HEIGHT (after gain/clamp/transform), never raw intensity.
- Named constant `CENTROID_SHOULDER_MZ = 0.02` (exactShape.ts), used as S0 for
  centroid data; profile/mixed uses `gap_mz / 5`.
- Joining requires `joinGap > 0` as well as `B.mz - A.mz <= joinGap`: the plan's
  "Centroid data: 0 (nothing joins)" is read as "centroids never join", so
  duplicate m/z values in centroid data get two zero-width shoulders instead
  of a zero-width segment.
- "Same scan" across the instance buffer (`[dummy, p0..pn-1, dummy]`) is
  `rt0 == rt0 && rt1 == rt1 && rt0 >= 0` per the plan; the dummy records mark
  absent neighbours at slice ends.
- Tile-boundary notches: neighbours only join inside one tile; a point at a
  tile edge gets the profile flat cap (S0/2), which is exactly half the median
  point spacing because the builder writes `gap_mz = 5 x median spacing`.
- `pick/surface.ts` uses `exactShape.pieceAt` and interpolates both world
  height and raw intensity along the covering piece (the plan's
  "never picked/reported" applies to the inferred zeros themselves).
- F7 e2e reduction (agreed): the centroid "coloured width doubles when the m/z
  stretch doubles" pixel test could not be made reliable on this VM - at the
  ~0.05 zoom needed for the 0.02 Th shoulder to be measurable the view is a
  grid-line wash at ~120 px/Th, and tall points clip the near plane into giant
  wedges (pre-existing, unrelated to D1). That behaviour is covered instead by
  a vitest (`tests/exactShape.test.ts`: centroid piece span is fixed in m/z, so
  world width doubles with the stretch). The profile "continuous coloured run
  across an exact-tile join" e2e is kept and runs at distance 1.5 (@slow).

## F8 - D2 marker

- `NearestCtx` gained `cursor: [number, number]` (canvas px): D2 measures
  distance from the cursor to the projected point, not from the surface hit.
  `window.lcmsPickAt` (synthetic) passes the projection of its own hit.
- Exact `world` is rebuilt in doubles from the point itself
  (`(mz-target.mz)*kx*sx`, height, `(scan rt - target.rt)*kz*sz`); the hit's
  world is used only to locate the scan/mz neighbourhood.
- Marker is a DOM element (`#pick-marker` in index.html CSS, two `<i>` bars,
  ink lines + 1 px --bg outline) positioned in `main.ts:updateMarker` from the
  same `vp` the scene used.
- F1/B7 twin fix: `surfaceY` multiplies by `stretchScale(ui.sy)` to match the
  GPU `sy` uniform for negative stretch (the old `1 + sy` formula was the
  CPU/GPU mismatch noted in F7; F8 is where the plan fixes it).

## F9 - Wireframe (D3)

- Chromium/SwiftShader probe finding: a *second* WebGL program used only for
  `gl.LINES` rasterized nothing on this VM (vertex attribs verified correct in a
  fill-mode probe of the same geometry). Decision: the wireframe pass reuses the
  tile fill program with `uMixBlack = 0.55` and `uUseFade`/`vFade`, drawing the
  line index buffers (`b.vaoLine`) with `gl.LINES`, depth writes off, blend on.
  Same uniform/attribute layout, so one program is enough.
- Fills get `GL_POLYGON_OFFSET_FILL` (1,1) so lines win the depth test where
  they share the surface.
- Line fade (D3): on-screen width 3 px -> 0, 8 px -> 1, computed per tile from
  the tile cell size under the current camera; tiles fading out are skipped.
- Wireframe toggle and "Show small values" menu items enabled.

## F10 - Depth fade and frame log

- `NEAR_FADE_MIN = 0.15`, `NEAR_FADE_MAX = 0.40` (fraction of camera distance,
  `r = (1/gl_FragCoord.w) / uCamDist`): discard below the min, Bayer-4x4 dither
  dissolve between the two, so geometry approaching the near plane disappears
  progressively instead of popping.
- `state.frameLog`: 600-frame ring of `{frame, dist, drawn tiles, evicted,
  wanted, minDepthRatio}`; `window.lcmsFrameLog` reads it, `window.lcmsZoomProbe`
  replays a wheel sequence, reads back the non-background fraction per frame and
  returns flagged frames as PNGs; `window.lcmsMinWidthOff` disables the F7
  per-depth minimum width for A/B testing.

## F11 - checkpointed builds

- The checkpoint tail is written at the same `payload_end` that `finish` later
  uses. This keeps tile payload offsets stable for a viewer holding tile
  offsets from an earlier checkpoint, and makes the final file byte-identical to
  a no-checkpoint build after `sink.truncate(file_length)`.
- Provisional META records `{bytes_consumed, source_size_bytes}`. The checkpoint
  view extrapolates `rt_max` from that ratio, so the estimated data extent is a
  viewer-only display value; stored complete files have no provisional META.
- `Sink::truncate` is a real operation on the Rust sinks and maps to the OPFS
  sync access handle in F12.

## F12 - viewing while building

- The build worker keeps the OPFS handle open after `finish` until the main
  thread posts `{close:true}`. This lets an in-flight `PortSource` checkpoint
  read finish against the completed file instead of returning zero-filled
  reads.
- Checkpoint messages arriving after `done` (or after a build has been
  cancelled/finished while `openFile` is awaiting) are stale and are ignored.
- `showFile` was split from `installFile`; F12 checkpoint opening reuses the
  already-parsed file instead of opening the same port twice.
- During F12 e2e debugging, the F9 grid wireframe code created the line IBO
  while the grid fill VAO was still bound, which overwrote the fill VAO's
  element-array binding and produced a GL buffer-size error storm. Decision:
  unbind the VAO before allocating/binding the shared line IBO, then bind the
  line IBO only inside the line VAO.

## Fix plan 3 (H-rounds, viewer render/control fixes)

- Grid line step choice follows the C++ `get2d` rule (Landscape.cpp:1041-1057):
  project the camera target and one candidate step away along the axis with the
  real view-projection matrix; the smallest 1/2/5*10^k step whose projected
  distance is >= 30 px wins (`get2d` is the full perspective transform, so this
  is the same metric the C++ uses). Sampling two lines at shared span positions
  (what the web code did before) collapses to ~0 px when looking straight down
  an axis, because those samples lie on the sight line - that caused the
  "0 or 1 m/z grid lines" report. The step is re-picked at most every 250 ms
  (the C++ caches its range between frames for the same anti-flicker reason).
- Axis numbers form ONE chain per axis instead of each number taking whichever
  end is nearer the camera: every line's camera-near end is classified by end
  IDENTITY (which floor/data end, or which stage border the clipped end sits
  on), and only the edge with the most numbers gets labels - no 90-degree bend
  through a corner (user requirement). With equidistant ends (view straight
  down an axis) the tie prefers the rightward, then lower end; the previously
  dominant edge keeps the chain while within one line of the leader.
  Axis titles follow the chain's first/last number as before.
- Right-side labels are anchored `translateX(-100%)` (flipX set when
  x > viewW-60) so they are not cut off by the stage border.
- Wheel zoom is animated, not per-notch: `OrbitCamera.zoomToward(factor)` sets
  `distanceTarget`; `stepZoom()` (lerp 0.2, called from `render()`; the frame
  keeps requesting renders while animating) approaches it. `setDistance` stays
  instant for tests/hooks.

## 2026-11-17 - PLAN_MS2_CONVERT C1: synthetic MS2 mzML data

- Synthetic DDA precursor m/z: the plan says "precursor = a strong MS1 peak", but
  the DDA/DIA decision rule (1.6) rounds isolation windows to 0.01 m/z and needs
  more than 100 distinct windows among the first 500 MS2 spectra to classify as
  DDA; the `small` preset has one dominant peak per scan. Decision: precursor =
  strongest peak of the scan + a deterministic 0-2 m/z offset
  (`dda_window_offset`), so windows are unique per spectrum. The precursor stays
  within 2 m/z of a real strong peak.
- Every spectrum written by the synth mzML writer now gets a native ID
  `controllerType=0 controllerNumber=1 scan=N` (N counts all spectra from 1) as
  the mzML `id` attribute; old presets keep their data unchanged (no MS2
  metadata) and only the `id` attribute text changes, which the reader ignores.
- `small_im.mzML`: the MS:1002476 drift-time cvParam is written inside `<scan>`;
  C3's ion-mobility detection scans every cvParam of the spectrum, wherever it
  sits.
- `xmllint` is not installed here: the four files were checked instead by
  parsing each end-to-end with `lcms build` (MzmlReader) - all parse.

## 2026-11-17 — C4 decisions

- Bare MS2 spectra (ms_level 2 with no precursor information of any kind, as
  produced by the legacy `ms2_every` synth preset) get no `Ms2Info` from the
  reader and are not indexed by the builder; they are counted in
  `BuildSummary.ms2_bare`. Required so `small.mzML` satisfies the C4 test
  "no M2IX/M2BK/M2WN" while still carrying 12 legacy bare MS2 spectra.
- `Header.generation` counts tail writes (plan 1.3), so a checkpointed build's
  final header differs from an uncheckpointed one in exactly bytes 56..60.
  The D5 byte-identity tests mask those bytes (`assert_same_except_generation`).
- MS2 peak blocks close *before* the spectrum that overflows the cap is added:
  at most `m2bk_max_spectra` spectra per block and the record's peaks always
  live in the block its `block` field names.
- The DIA window table (M2WN) is computed at each `write_tail` from whole-run
  pair counts (>= 3 occurrences, first-seen order, cap 4096, sorted by lo) and
  every M2IX record's `window` index is filled at that time. A checkpoint's
  M2WN is provisional, overwritten by the next tail.
- MS2-peak decoding is a `ScanSource::set_ms2_peaks` hook, called once in
  `Builder::new` (mode != Off). The CLI's `ThreadedSource` applies it to the
  reader before spawning its thread; its thread loop now yields spectra of
  every level (`next_spectrum`).
- Finding, not a choice: `20111219…_centroid.mzML` classifies as *dia* under
  the normative 1.6 rule (95 distinct isolation windows in the first 500 MS2
  spectra, every one used ≥3 times). The implementation follows the rule as
  written; the plan's illustrative "(dda)" info line for 78836 spectra does
  not override 1.6.

## 2026-11-18 — C5 decisions

- Stream v2 `MS2 ` records carry no target flag; the Rust reader sets
  `precursor_is_target` when `precursor_mz` lies within 0.1 % of the isolation
  window centre (raw2scans writes the monoisotopic m/z when non-zero, else the
  target, per the plan).
- `scan_range` for thermo streams: the RawFileReader 8.0.42 filter object does not
  expose `MassRanges`; raw2scans falls back to the first MS1 scan event's first
  mass range (identical values to the filter string in both test files).
- `ThreadedSource::source_metadata()` clones the reader-thread META text instead
  of taking it, because the builder's `acquisition_hint` is consulted later
  (inside `write_tail`) than the SRCM read.
- The MS1-only `next_scan()` semantics are kept everywhere a v1 caller exists
  (scanstream reader, CLI streaming, Box forwarders); the builder uses
  `next_spectrum()`.

## 2026-11-18 (C7) std::time on wasm32 and the browser memory hook

- C4's phase timers broke the WASM converter: `Instant::now()` compiles for
  wasm32-unknown-unknown but panics at runtime (`sys/time/unsupported.rs`).
  `builder.rs` uses a private `Timer` with two cfg'd impls: native keeps exact
  C4 timing; wasm reports 0 (the summary durations are display-only).
- Headless Chromium has no `performance.memory` in workers, so the C7 memory
  test measures the wasm linear memory instead: the build worker wraps
  `WebAssembly.instantiateStreaming`/`instantiate` (before `initWasm`) to
  capture the module's exported `Memory`, and `heapSample()` returns the JS
  heap if present else `memory.buffer.byteLength`. Same hook applied to the
  pre-plan worktree so both numbers measure the same thing.
- C7 memory reference: datasetB centroid, browser build: 126.1 MB peak now vs
  126.1 MB pre-MS2 (d578f7f) - delta 0 MB, well inside the plan's +64 MB.
- e2e expectations that encode builder output sizes must be re-measured when
  META gains fields: s13 `nativeSize` 5589633 -> 5590582 (dir_crc32/generation
  header fields are size-neutral; the `acquisition` block in META is not).

## 2026-11-18 (C8) fixtures, CRC in TS, and gen-mzml --scans

- TS CRC-32 (`viewer/src/format/crc32.ts`) is a 256-entry reflected-table
  implementation, no new dependency; unit test pins CRC("123456789") =
  0xCBF43926 (same value the Rust `flate2::Crc` produces).
- The 1.3 retry wraps only the header+directory read (the two reads the CRC
  covers). A failed `sectionCount` consistency check is not retried; only a
  CRC mismatch is a "the file changed" condition.
- The C8 fixtures rebuilt with the new builder keep identical data; sizes and
  META bytes change, so the two tests that compare built bytes to a reference
  were updated: f12 masks generation bytes 56..60 (per the C4 decision) and
  asserts the generation counts; s13 pins the new native size 5590582.
- `lcms gen-mzml --scans N` (any preset) was added to build the plan's
  `small_ms2.lcms` fixture under 3 MB (120 scans -> 2.63 MB) without changing
  the committed small-dda preset the other tests rely on. `cmd_gen_mzml` now
  takes a flattened `GenMzmlArgs` clap struct to stay under clippy's 7-arg
  limit.

## 2026-11-18 (V1) MS2 fixture and reference generation

- Fixture: `gen-mzml --preset small-dda --scans 3` keeps `tiny_ms2.lcms` at 61 KB
  (< 100 KB plan limit). Peaks reference committed as `tiny_ms2_spectrum0.ts`
  (JSON.parse of the exact `lcms ms2-peaks` output: f32 intensities print as
  exact f64 decimals; committing them as JS literals trips no-loss-of-precision,
  so the module embeds the JSON as a string).
- `lcms ms2-peaks <file> <index>` hidden subcommand (CLI) = the normative
  reference dumper for viewer MS2 tests, same spirit as `lcms ids`/`dump-tile`.
- Viewer block fetch goes through the existing tile worker (new "ms2block"
  message) via a dedicated single worker (`io/ms2Fetch.ts`), not the tile
  loader's 3-worker pool: blocks are fetched on user action, one at a time.

## 2026-11-18 V4 - MS2 selection input (PLAN_MS2_VIEW)

- "Nearest to the cursor" (1.3) means the **ground point under the cursor**
  (camera.rayToGround), not the 3D surface pick: a peak-top pick can be far in
  m/z-RT from the ground point and made clicks near a precursor select an
  unrelated spectrum. The ground point is what the box-selection corners use
  too, so click and box share one coordinate space.
- Click vs double click (1.8): a press-release < 4 px, < 400 ms schedules the
  pick 250 ms later; a second press inside that window cancels the first pick
  **and** suppresses picking after the second release, so a double click
  (retarget) never changes the selection.
- Shift semantics: press-release under 4 px = Shift+click (toggle the nearest
  spectrum in the selection); 4 px or more = box selection (the DOM rectangle
  replaces the rotate drag). Both keep the camera still (no rotate/pan).
- The 3D selection box (1.4) is drawn with the existing ground-line program
  (`GridLinesRenderer`, new `alpha` parameter; HIGHLIGHT colour from theme.ts at
  0.85) after the grid lines and before the tiles; marker lines rise to
  25 % of the height scale (`0.25 * HEIGHT * stretchScale(sy)`).
- e2e: the "click where nothing is in reach clears" step grid-searches a 40x40
  ground lattice for the point maximising the weighted distance to every
  precursor (>= 1 = outside every reach ellipse) so it is fixture-independent.

## 2026-11-18 V5 - precursor dots and DIA window lines (PLAN_MS2_VIEW)

- The 1.1 item 5 count is `viewer/src/ms2/dots.ts` `visibleMs2Count`: RT binary
  search then the m/z test, **stopping at cap+1** so the 3000-cap check never
  scans a 78k-row index (measured 0.1 ms on datasetB, budget 2 ms).
- DIA: the datasetB data scans one window per spectrum, so "the cycle nearest the
  target" has a single spectrum at one RT and grouping by equal RT is useless.
  The lines come from the **M2WN window table** instead (it is the per-cycle
  window list): each window whose edges project > 40 px at the target RT gets
  its two edges drawn as time lines over the visible RT span. `diaCycleWindows`
  (the equal-RT grouping idea) was dropped with the code unused.
- e2e zooming: at shallow zoom the tilted camera still sees past the data
  edges, so `visibleRegion` stays the full bbox; only deep zoom (distance near
  `MIN_DISTANCE`) narrows it. The spec wheel-zooms 20 notches after moving
  `lcmsState.target` onto a known precursor, and sets `lcmsState.detail = 1`
  (deep zoom in software GL renders the finest tiles at ~4 s/frame and the
  test flakily exceeds its timeout).
- Playwright `waitForFunction` with a predicate that calls an app function
  behaved unreliably here (timed out although `page.evaluate` showed the
  value); `expect.poll(() => page.evaluate(...))` is used for these waits.
- V5 test data: `testdata/out/datasetB_centroid.lcms` is the pre-MS2 baseline
  (`meta.ms2` null, 350 MB); the MS2 file the plan means is
  `testdata/out/datasetB_centroid_c4.lcms` (570 MB, dia, 78836 MS2). V8 should use
  the `*_c4`/`*_c5` files.

## 2026-11-18 V6/V7/V8 - identifications by spectrum ID (PLAN_MS2_VIEW)

- `Annotation.spectrumIndex` stores the **M2IX row** (not the file-wide
  spectrum_index) so a label click can feed `state.ms2Sel` directly. MS1-ID
  annotations get rt only and no spectrumIndex (nothing to select).
- Click-to-select is wired inside `flyTo` itself: every path that aims the
  view at an annotation (label click, panel row, double-click retarget) also
  selects its spectrum when one is known.
- mzid `SpectraData` identity: `name` attribute, falling back to the file
  name from `location` (1.5); run-stem comparison strips folders, `.gz`,
  `.mzML/.mzXML/.raw/.mgf/.d` and a trailing `-YYYYMMDD`.
- e2e hooks added: `lcmsMs2Ids()` (up to 100 ID pairs, sampled evenly - the
  map's first N entries all sit at the start of the run),
  `lcmsMs2Windows()` (M2WN table size) and `lcmsSelectSpectra(rows[])`
  (multi-select for the average check).
- V8 uses the MS2-era builds (`datasetB_centroid_c4.lcms` copied to
  `viewer/public/local/` - vite dev refuses symlinks outside the root;
  `PXD000001.lcms`, `dia_c5_top.lcms`); V5's note about the old 350 MB
  datasetB_centroid.lcms still stands.

## 2026-11-19 — PLAN_COMPRESS P1: pack.rs (2026-11-18)

- `libm = "0.2"` added to `lcms-core` per PLAN_COMPRESS 1.3 ("add the allowed
  dependency"). Natural log is `libm::log` (C naming); `libm::exp` for decode.
- `pack.rs` API (not fixed by the plan, smallest that fits P2's needs):
  `encode_mz_column -> (kind, bytes)`, `decode_mz_column(kind, n, bytes)`,
  `encode_int_column(values, rel_error) -> IntColumn { kind, l0, step, bytes }`,
  `decode_int_column(kind, n, l0, step, bytes)`. Grid values reuse the
  intensity codec with `e = 0.001` (the caller passes it).
- Codes saturate before the `> 65535` fallback check: `round((ln v - L0)/step)`
  can reach u32::MAX for extreme ratios (e.g. `rel_error` tiny), and `1 +`
  would overflow; `saturating_add` then trips the fallback (plan: "largest
  code would exceed 65535" -> kind 0).
- Empty intensity column and all-zero column both fall back to kind 0
  (plan: "Empty column -> kind 0"; all-zero has no `min ln(v)`).

## 2026-11-19 — PLAN_COMPRESS P2: encoding 2 in format.rs/reader.rs

- Payload codecs live in format.rs per plan 1.7 (`encode/decode_exact_packed`,
  `encode/decode_grid_packed`, `encode/decode_ms2_packed`); grid values always
  log16 with `SCHEME1_REL_ERROR` (1.3), exact tiles and MS2 blocks take an
  `IntensityStorage` from the caller.
- `FormatError::Pack(#[from] PackError)` maps column-level decode errors;
  `NewerPacking(u8)` prints exactly "stored in a newer packing (N)" (1.2).
- `tile_payload` now inflates whenever `encoding != ENCODING_RAW` (1.2: an
  encoding-2 payload is zlib-wrapped like encoding 1; only raw is bare).
- `decode_ms2_packed` also checks the payload's `peak_count` against the M2BK
  record (cheap, and turns a mismatched table entry into a named error).
- Reserved fields in the packed layouts are written 0 and ignored on read
  (tolerant-reader rule A1 for future use), but lengths are checked exactly
  (1.4).

## 2026-11-19 - PLAN_COMPRESS P3: builder encoding 2, verify tolerance

- `verify_structure`'s grid-cell-max check uses the tolerance whenever the
  tile's encoding is PACK, not `meta.storage.losstype`: grid values are
  log16 in every encoding-2 payload (1.3) even when intensities are lossless.
- Unit tests that assert C2 payload byte-identity or exact decoded values
  (builder/reader/verify mod-tests) are pinned to encoding 1 with the
  test-only `BuilderOptions::encoding_override: Some(1)`; the scheme-1
  default path is covered by `crates/lcms-core/tests/packing.rs` and the
  CLI `--lossless` test. `check_invariants` became encoding-aware
  (packed grid/exact decoders; `max_intensity` and TIC checks tolerant by
  `SCHEME1_REL_ERROR + 1e-6` for packed tiles, exact elsewhere).
- WASM-vs-native identity for P3 is checked byte-for-byte only
  (`viewer/e2e/p3.spec.ts`, `lcmsSaveCopy` download); rendering encoding 2
  is P4. The committed `viewer/src/wasm-pkg` must be regenerated with
  `npm run wasm` after touching lcms-wasm (npm run build does not).
- The packed grid payload reuses the GridTile layout with log16 value codes;
  `encode_grid_packed` hard-codes SCHEME1_REL_ERROR (grids are never
  lossless, 1.3).

## 2026-11-19 — PLAN_COMPRESS P4: viewer packing decoders and fixtures

- Added the decode-only viewer mirror `viewer/src/format/pack.ts` (f64/f32
  byte-plane columns, log16 intensities) and routed encoding 2 through
  `payloads`, `ms2`, `open`, `tidx` and `tileWorker`.
- Added a hidden CLI helper `lcms values <file>` that emits every decoded tile
  and MS2 block as JSON for cross-language fixtures. Non-finite decoded values
  (ghost `NaN`s) are serialized as `null`, not invalid JSON, and the Vitest
  decoders treat `null` as `NaN`.
- `viewer/tests/pack.test.ts` compares every decoded m/z bit-for-bit and every
  intensity with a one-ulp f32 bit-distance test.
- The regenerated default fixtures are encoding 2, so `format.test.ts` now
  decodes `tiny.lcms` with the packed decoder and allows one f32 ulp from the
  Rust fixture values. Its "rebuilt fixture" minor-version assertion became
  `>= 2` so `tiny_v1.lcms` and the old `small_ms2_v2.lcms` still cover minors 0
  and 2 while the regenerated `tiny.lcms` is minor 3.
- The old MS2 unknown-encoding test used encoding 2 as a future value. That is
  now supported, so the test uses future encoding 3.
- `small_ms2.lcms` was regenerated from `gen-mzml --preset small-dda --scans
  120` with `--source-name small_dda.mzML`, not from the current 300-scan
  `testdata/synth/small_dda.mzML`, to preserve the fixture geometry expected by
  the MS2 e2e suite. The pre-regeneration minor-2 file was kept as
  `viewer/public/fixtures/small_ms2_v2.lcms`, with `viewer/e2e/p4.spec.ts`
  proving it still opens.

## 2026-11-19 — PLAN_COMPRESS P5: storage UI and build options

- `Meta.storage` is optional in TS. The info panel uses the short plan wording
  (`±0.1 % (scheme1)` or `exact`), while Properties uses the CLI-compatible
  storage line (`intensities …; m/z lossless; grids log16`).
- The browser build worker now has an explicit `lossless` message field, but
  the existing `window.lcmsBuildOptions` hook still forwards `lossless` into the
  WASM options JSON as well. No separate in-browser checkbox was added; the plan
  only requires a convert-page checkbox for the server path plus a worker option.
- The server convert API uses `lossless=1` because the existing API uses query
  parameters, not a JSON body.
- Annotation fly-to sets the camera animation target directly to
  `min(current distance, 0.15)`. The previous multiplicative
  `zoomToward(wanted / current)` multiplied `distanceTarget`, which could leave
  a stale target slightly above the intended `0.15` when `distance` and
  `distanceTarget` differed.
- `viewer/e2e/m3.spec.ts` had the "Show all restores the earlier value" count
  captured *after* "Show only these", so it compared the restored full-view
  count with the filtered only-view count. The captured value now comes from
  before "Show only these". The deep-zoom convergence timeout was also raised on
  this VM; the assertion `camera.distance <= 0.15` is unchanged.
- `server/api.php` treats an empty `.exit` file as still running. PHP's job
  status check could race with `echo $? > file`, which truncates/creates the
  file before writing the exit code.

## 2026-11-19 — P5 follow-up: mzML URLs and non-blocking notices

- A `?url=...mzML` link now fetches the mzML and starts the in-browser build
  instead of passing it to the `.lcms` parser and showing "bad magic". URLs over
  256 MB are reported in the status notice and must be downloaded/dropped.
- The F3 overlay banner is now a menu-bar status notice (`#banner` moved into
  `#menubar`). It is not a modal dialog, has no Dismiss button, and does not
  cover the data screen. Existing tests that inspect `#banner` remain valid.

## 2026-11-19 — PLAN_COMPRESS P6: real-data timing and worker decode stats

- Worker tile-decode timing is measured around inflate + payload decode + GPU
  buffer construction (not network fetch time). `Loader` keeps only the last 200
  samples for the median.
- The P6 real-data targets were met without packing-format changes or build
  tuning: no lossless fallback or encoding downgrade was used.
- `viewer/public/local/` was replaced with the new default builds for the @slow
  v5/v8 specs. The local `.lcms` files remain gitignored and are not committed.

## 2026-11-19 — MS-Numpress mzML reader support

- The MS-Numpress decoder follows the bundled reference in
  `$LCMS_CPP_SRC/mzParser/MSNumpress.cpp`: Linear, Pic and Slof half-byte
  decoders.
- **The fixed point (first 8 bytes of Linear and Slof) is big-endian on disk.**
  The reference's `is_big_endian()` returns true on x86, so it byte-swaps on
  PCs; files written by msconvert therefore store it big-endian. Verified by
  compiling the reference: its bytes and decoded values are fixed test vectors
  in `mzml.rs` (`REF_LINEAR`, `REF_PIC`, `REF_SLOF`). (Review fix 2026-11-19:
  the first version read it little-endian and its own test encoder made the
  same mistake, so real files would have decoded to wrong values.)
- Accessions (normative): `MS:1002312/3/4` = Linear / Pic / Slof;
  `MS:1002746/7/8` = the same **followed by zlib**, which msconvert writes for
  Numpress+zlib with no separate `MS:1000574` term — inflate first. A separate
  `MS:1000574` also inflates first.
- Only for a Numpress term with an unknown accession is the `name` used
  (linear prediction / positive integer / short logged float, "zlib" in the
  name = inflate first). Any other Numpress term is an explicit "unsupported
  variant" error, never a guess.
- The WASM package was regenerated because the web file loader shares the Rust
  `MzmlReader`.

## 2026-11-19 — PLAN_CAMERA L1: wantsPointerLock

- `hasBoxSelect` is `h.onBoxSelect || h.onClick` (the exact condition of the box
  branch in `pointerdown`): Shift+left with only a click handler still takes the
  box branch (Shift+click), so it must not lock either.
- Pointer lock is no longer requested for the middle or other buttons: the plan
  fixes lock to the rotate/pan path, and the middle button never starts a drag
  (`dragging` stays null), so locking it had no purpose.

## 2026-11-19 — PLAN_CAMERA L2: link.ts

- A window ticks the check item with no file open: the `lock on:true` message is
  posted **without** a pose (there is nothing to send); receivers apply a pose
  only when the message carries one. When the ticking window later opens a file
  the normal file-open rule applies (1.5).
- The `hello` of 1.5 is sent from the `CameraLink` constructor, since the link
  is constructed at boot and `hello` is a boot message.
- A locked window also updates its stored shared pose when it **posts** one
  (`lastShared` in `frame()`), so View ▸ Reset camera offset always jumps to the
  current shared view, not to a stale received one.

## 2026-11-19 — PLAN_CAMERA L3: wiring and UI

- The 1.5 "end of showFile, after the saved view is restored" hook sits at the
  end of `installFile`, which is where the saved view is restored (`showFile`
  only wraps it with the error banner). `swapFile` (build checkpoints) does not
  call it: swapping keeps the camera (F12), and the link already tracks the pose.
- `MenuItem` gained an optional `title` (action/check), used for the disabled
  "Link cameras across windows" item: "Not supported by this browser".
- The `#cam-link` span lives in index.html next to `#banner` and is moved into
  the menu bar in `wireMenus`, exactly as the banner is (F2 pattern).

## 2026-11-19 — PLAN_CAMERA L4: two-page e2e findings

- Headless Chromium starves a second live WebGL page: without
  `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding
  --disable-background-timer-throttling` (added to playwright.config.ts) the
  non-active tab's RAF and BroadcastChannel delivery are throttled to ~1 Hz,
  and at 1280x720 (swiftshader) the background page's BeginFrames stop
  entirely. The l4 context uses a 640x480 viewport so both pages keep ~60 Hz.
- The l4 spec's drags are sized so every pose stays inside BOTH files' clamp
  ranges (small_ms2's RT range is 2.4x shorter): a pose legitimately outside
  the receiving file's bbox must clamp, and the clamped pose is the correct
  result (verified in the probe: mz matched bit-exactly, rt clamped to rt_max).
