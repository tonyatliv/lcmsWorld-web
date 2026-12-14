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

## 2026-11-19 — checkpoint-view fixes for MS2 (DDA/profile) builds (user report)

- Reported symptom: many "checkpoint view failed: A MessagePort could not be
  cloned because it was not transferred" banners while converting an mzML
  with MS2 in the browser. Root cause: `Ms2BlockFetcher`'s init message
  (io/ms2Fetch.ts) carried the read port in the payload but not in the
  transfer list. Every checkpoint of an MS2 build therefore failed in
  `bindMs2Fetch` (installFile and swapFile); MS1-only fixtures never reach
  that code, which is why F12's e2e missed it. Fix: add the transfer list.
- Decision: `setupMs2Pane` may fail while a build is in progress — the MS2
  sections live in the provisional tail the next strip overwrites (D5), so a
  main-thread read can catch a torn or not-yet-written block ("invalid zlib
  data"). While `file.provisional != null` a failed MS2 index read is treated
  as "no MS2 yet"; the swap to the finished file retries, and there real
  errors still surface. The `void setupMs2Pane(...)` rejections otherwise
  escaped as page errors.
- datasetA cross-check: the browser build matches a fresh CLI build of the
  same mzML (1570 scans, 5177 tiles, rt_max 2097.88, ~72 MB). The stored
  `testdata/out/datasetA.lcms` (275 MB, older code) is not comparable.

## 2026-11-19 — checkpoint-read tearing (datasetB "META: invalid JSON")

- Confirmed user report: loading a large centroided mzML showed repeated
  "checkpoint view failed: META: invalid JSON ...". Cause: D5 layout - the
  provisional tail (header META/TIDX/SCAN/Directory) written at each
  checkpoint is overwritten by the NEXT strip's payloads. An openFile reading
  that region over the read port can catch a half-overwritten state. Two
  handlers could also overlap (both reading different checkpoint states).
- Fix (viewer only, no format change):
  * buildWorker keeps a byte-capped window (64 MB / 64 entries) of the last
    checkpoints' header (64 B) + tail bytes, keyed by header generation
    (u32 LE @ 56). Port reads carry an optional gen; pinned reads are served
    from that snapshot, so a reader always sees one consistent checkpoint.
    After finish() the file is frozen: unpinned reads answer from disk with
    gen -1 (the final header generation has no snapshot).
  * io/ByteSource: PortSource.readGen; PinSource pins the generation of its
    first (header) read and demands it for the rest of the open; if the pin
    leaves the window the read fails as "the file changed while it was being
    read" and the next checkpoint retries the whole open.
  * main.ts: checkpoint opens are serialized (ckBusy); a checkpoint arriving
    during an open is skipped (the next one lands 1.5 s later).
- Banner UX: clicking the (ellipsis-truncated) banner expands it to a
  wrapping, scrollable panel under the menu bar; the full text was already in
  the title tooltip.

## 2026-11-19 — input plugin A1: scan-stream wasm path, test placement

- A1 (input plugin plan, kept outside this repository): the wasm build options gained
  `"input": "mzml" | "scanstream"` and `"source_size"`; `WasmBuild` now holds
  `BuildSession<Box<dyn ScanSource>, JsSink>` so both inputs share one session type.
  Default `mzml` keeps existing behaviour byte-identical.
- The plan suggested the equivalence test in lcms-wasm or lcms-core. Neither fits:
  lcms-wasm has no runnable native/wasm test setup, and lcms-core tests cannot launch the
  `lcms` binary (`CARGO_BIN_EXE_*` is only defined for the crate that declares the bin).
  Simplest fit (rule: simplest that fits): integration test
  `crates/lcms-cli/tests/scanstream_input.rs` builds the same stream through the wasm
  shape — boxed `ScanSource` over a 1 KiB-chunked `Read`, `BuildSession::step(16)` loop,
  `finish_with_sink` — and compares byte for byte with the real `lcms build -`.
- Test data note: the synth `small` preset's jittered RTs can repeat (steps rounded to
  0.01 s), and the builder rejects non-increasing RTs; the test stream therefore sets its
  own strictly increasing RT spacing (3 s) and puts MS2 records +1 s after their MS1.

## 2026-11-20 — index memory for very large files (step 3: no format change)

- Builder: `NodeDraft.children: Vec<usize>` replaced by one flat child-id arena
  (`child_ids: Vec<u32>`, node keeps `child_start u32` + `child_count u16`), in the
  builder and in each parallel `SliceOutput` (rebased at merge). TIDX is encoded
  straight into the section buffer (`format::tidx_header` + `TileRecord::encode_into`)
  instead of building a `Vec<TileRecord>` and a Vec per record first. Output is
  byte-identical (checked with `cmp` on small_dda, datasetA, datasetA with a
  checkpoint every strip, datasetB centroid).
- Viewer: `openFile` takes an optional `decodeIndex` hook for TIDX/SCAN. The viewer
  passes `decodeIndexSectionOffThread` (io/indexDecode.ts): sections whose stored
  bytes are >= 4 MiB inflate + decode in `workers/indexWorker.ts` and the typed arrays
  are transferred back; smaller ones decode inline exactly as before (a worker start
  costs more than it saves; every file we have today stays inline - datasetB non-cent's
  TIDX is ~8 MB raw, well under 4 MiB stored).
- Not done, on purpose: reading TIDX fields straight from the inflated buffer instead
  of the struct-of-arrays copy. The selector and picking index the typed arrays every
  frame (~85 sites); DataView reads would slow that for every file, and the doubled
  memory is only transient (and now lives in the worker for large files).

## 2026-11-21 — secret flight mode (seed for a game)

User request: a hidden mode to fly a small plane or helicopter over the surface,
colliding with peaks; it must not cost the normal viewer anything, else drop it.

- Activation: typing `flyby` (no modifiers, not in a field) with a file open.
  `main.ts` then `import()`s `src/flight/flight.ts`, which Vite emits as its own
  chunk (`flight-*.js`, 18 kB / 7.9 kB gz). Nothing of it is fetched or run before.
- Cost when unused: main chunk 198.89 -> 204.06 kB (72.68 vs 70.70 kB gz: the hook,
  Vite's dynamic-import helper, shared exports). The modulepreload polyfill was
  already there. Per frame: two `flight` null checks in render(). Per key: a
  5-character buffer. No listeners, timers, GL objects or DOM while not flying.
- Camera: the chase camera is expressed as an ordinary orbit pose (target ahead of
  the aircraft on the eye->aircraft line, `physics.chasePose`), so the renderer,
  tile selection, LOD, linked cameras and the info panel run unchanged. The target
  is set unclamped while flying; Esc restores the pose saved at start
  (`applyCamPose`, which clamps). Elevation is raised when high up so the near
  plane (distance/100) never clips the aircraft.
- Input: capture-phase listeners on window take only the flight keys and canvas
  pointer/wheel events, so `camera/input.ts` is untouched; dialogs, fields and
  menus keep their keys. All listeners are removed on exit.
- Collisions: probe points on the airframe (gear vs body), swept along each
  sub-step's motion, against `pick/surface.heightAt` over last frame's drawn
  tiles - the same surface the picker reports, so collisions match what is
  drawn. Gear-only, level, slow contact = landing (also on a peak); anything else
  = crash, wreck, respawn ~2 s back along the path.
- Simulation: fixed sub-steps of <= 1/60 s, up to 0.25 s per frame, so it stays
  real-time on slow GPUs. Everything scales with the aircraft span S (+/- keys).
- 2026-11-21, visuals and sound (user: smoother vehicles, effects, clouds, audio
  with a toggle, light source, day/night): all inside the flight chunk
  (now 44.8 kB / 17.2 kB gz; the main chunk is unchanged at 204.08 kB).
  Smooth-shaded procedural meshes (lathed fuselages, NACA-section wings and
  blades, tubes), Blinn-Phong + hemisphere ambient from the time-of-day sun.
  N: Day / Sunset / Night, blended over 2.5 s: a multiply tint over what the
  viewer drew plus a sky pass at the far plane (gradient, sun/moon disc, stars).
  The surface keeps the viewer's own point light - moving it would mean
  changing the viewer's renderer, so flight mode only tints it. Instanced
  billboard sprites (exhaust, smoke trail T, wingtip vapour, downwash dust,
  fire, sparks, wreck smoke, aircraft lights) and clouds (K) seeded from the
  file's ranges, floating just above the tallest possible peak; inside one the
  view fogs. Sound (M, remembered in localStorage) is synthesised with Web
  Audio: engine + propeller buzz + wind, rotor thumps + turbine whine, crash,
  landing, stall beeps; the AudioContext is closed on exit.
- 2026-11-21, game tuning on datasetA (user: no clouds, too big/fast, flew
  through high peaks):
  - Collisions: point probes slipped between thin peaks (an datasetA peak is
    far narrower in m/z than 1/8 of a wingspan). Airframe pieces (<= 1/8 span)
    now query the tallest drawn surface in the rectangle they sweep each step
    (`flight/collide.ts`: exact-tile points widened by the drawn minimum
    shoulder; grid tiles as the drawn mesh through cell centres, not whole
    cells). Gear stays point-sampled. Host gained `surfaceCtx()`; main chunk
    +90 bytes (204.17 kB). A plane lands only near the floor; a gentle gear
    brush on a peak top is a touch-and-go. Helicopters may land on peaks.
  - Clouds were invisible on Windows: reversed `smoothstep` edges (undefined in
    GLSL, 0 on Direct3D; swiftshader happened to work). Also fixed for stars.
    Clouds now sit among the peaks (15-60 % of the tallest possible peak), 34
    clusters.
  - Scale: span from the data (crossing the m/z range at cruise ~40 s), cruise
    6 spans/s (was 9), camera 14 degrees by default.
- 2026-11-21, the ring game (user: follow a path through rings in 100 s per
  level, each level lower and in denser scenery). `flight/game.ts` (pure,
  unit-tested): `levelSpec(n)` (more and smaller rings, sharper turns, lower,
  denser), `makeCourse` (chain of hops from a start of the wanted density;
  candidates scored by density, each ring clear of the surface under it, the
  straight line from the previous ring cleared by lifting the ring exactly),
  `crossesRing` (segment through the ring's disc, either way), `DensityMap`
  (from the tile index alone: leaf tiles weighted by their tallest peak's
  height, so small, tall tiles = busy scenery; point counts favoured noise).
  Heights for generation come from the finest drawn tile, else the always
  resident root grids (cell = max of its points); while flying, the next two
  rings are re-checked against finer tiles and lifted smoothly, never lowered.
  Crash: back at the last ring passed; time up: the same course again (same
  seed), the level's points taken back. All tuning in `GAME`/`levelSpec`.
  Flight chunk 58.6 kB / 22.8 kB gz; main chunk unchanged (204.17 kB).
- 2026-11-21, game feedback round 2:
  - Grid lines through clouds: the viewer's grid-line blend writes alpha < 1
    into the canvas, so the page showed through the line pixels, which read as
    lines drawn over the clouds. Flight now resets the canvas alpha to 1 after
    its own drawing (colour untouched); the viewer itself is unchanged.
  - Aircraft ~1/3 smaller (crossing the m/z range at cruise ~60 s) and more
    agile: roll 70 deg at 4 rad/s, pitch 1.6 rad/s, turn 2.3 rad/s; camera
    follows turns faster.
  - Levels start among the peaks (altFrac 0.12 -> 0), density target from the
    50th percentile, turns at most 60 deg, shorter hops, height changes
    (random lift above the lowest clear height, slope-limited), rings upright
    (normal horizontal), courses never cross themselves or pass near an
    earlier ring; heading for an edge only turns towards the middle.
  - Density map from the root grids' heights (cells >= 5 % of the tallest
    peak, weighted by height): the tile-size measure tracked point counts.
  - Only the next three rings are drawn (fading), dots to the next and the one
    after, and a light beacon rises above the next ring.
  - Direction arrow by bearing from the heading (left/right edge, tilted by the
    climb; straight ahead off screen: top/bottom; behind: a turn-round sign),
    not by projection (which pointed up for rings behind).
- 2026-11-21, game round 3 (user: levels 1-6 never near the data; level 2 a
  gentle introduction, then a gradual ramp; rings must be generated in real
  time from the loaded file):
  - Real-time courses: `CourseBuilder` places one ring at a time, just ahead
    (the next two), from the tiles loaded then; the start comes from the whole
    file's overview (root grids: a spot with many tall cells within ~36 spans,
    heading into them). Planning the whole course up front used coarse root
    tiles, which smear a narrow peak over a wide cell, so rings were planned
    over or away from the real peaks.
  - Peak-seeking: each new ring scans the loaded surface ahead (maxInRect over
    1.5-2 span cells, ~36 spans) for tall spots; candidates are gates (midway
    between two tall peaks a ring's width plus a few spans apart, facing across
    the gap, approachable within 50 deg), spots just beside a tall peak, and
    random hops leaning towards the peaks ahead. Scored by how far the surface
    close beside the ring and the hop's middle rises above them, minus a high
    surface underneath (valleys, not perches).
  - The next three rings are re-fitted (up or down) as finer tiles arrive,
    keeping each ring's designed height variation and the clear line from the
    previous one.
  - Level table: level 1 warm-up; level 2 gentle (interest 1.3, turns 30 deg);
    from level 3 a ramp (interest +0.45, turns +6 deg, denser, lower, smaller
    rings, shorter hops per level).
  - Measured in flight on datasetA (debug hook `probe`, rings with a peak at
    least 3 spans taller within ~4 spans): before 0-1 of 6 at levels 2-6;
    after, level 3: 3 of 7 (two of them gates between 61- and 15-span peaks);
    level 2 opens with a gate between 37-span peaks. datasetA's tall peaks
    are sparse at this scale, so some hops still cross open ground.
- 2026-11-21, game round 4: early levels change height gently (largest step
  between rings: 2.5 spans at level 1, 3 at level 2, +1.5 per level after,
  capped at 15; bigger steps cost 3+ in the score, re-fitting keeps within the
  step unless the surface forces a rise). Before level 8 clouds are moved out
  of the way (user's suggestion): any puff near a new hop or a re-fitted ring
  drifts up until its bottom clears the hop by a few spans; the generator can
  also avoid clouds itself (CourseEnv.inCloud, used by tests, not by the game).
  Measured on datasetA: no ring in cloud at levels 1-3; steps 0-3.7 spans,
  except one forced rise of 18.5 at level 3 (a peak found under the ring when
  finer tiles arrived).

## 2026-11-21 — hidden input plugins (unlock word)

- User: a plugin still being tested can be hidden until someone types a word
  (server-side loading unaffected). Kept vendor-neutral: the manifest entry may carry an optional `unlock` word
  (3-32 lowercase letters; anything else rejects the entry, as for other
  keys). Such an entry is treated as not installed (no Plugins menu, no
  extensions in the file input or the drop/Open routing, not in About) until
  the word is typed outside a text field; then it appears for the rest of the
  tab session (sessionStorage). The word lives only in the deployed
  manifest (viewer/plugins-local/, gitignored; server-bundle/ and
  client-bundle/ copies updated); the repository names no vendor. Main chunk
  +0.7 kB.
- 2026-11-22, game round 5 (user): rings never move once placed (a ring
  jumping up as you approach is unfair). Placement measures grid tiles by
  whole cells (`maxInRect(..., cells = true)`: each cell is the tallest point
  in it), never lower than finer tiles will show, so no re-fit is needed;
  the re-fit code is gone. The first ring is placed when the level is set
  up, the start is at its height (the line to it is clear either way) and
  faces it on levels 1-2; later levels start turned up to 20 deg away
  (seeded), the ring still on screen (checked at levels 1, 4, 7). Ring
  collection is generous: within the radius plus 0.6 span (`RING_MARGIN`)
  through the plane, or 0.6 span from the rim when clipping it from outside.
  Logo: pale blue (#d6e9f8) background instead of black (all three copies).
- 2026-11-22: ring placement no longer stutters. Placing a ring (scan of ~1000
  area queries for peaks, gates, candidates) took up to 33 ms on datasetA, all
  in the frame that passed a ring. `CourseBuilder.steps()` is a generator that
  pauses every few queries; the game runs it 3 ms per frame (`GEN_BUDGET_MS`)
  while the ring is still two ahead. Measured: at most 5.4 ms in any frame,
  ~7 frames per ring (on the test VM). `next()` runs the same steps at once
  (tests check both give the same rings). The first ring of a level is still
  placed at once, at level start.
- 2026-11-22, efficiency check (user's datasetB_raw.lcms, profile data,
  333 M points). JavaScript per frame while playing, measured with temporary
  timers (removed): flight step 24.3 -> 5.8 ms average (worst 45 -> 15.5),
  collisions 14.1 -> 1.2 ms, viewer render 6.1 -> 3.5 ms, worst ring-placement
  frame 25.6 -> 8.5 ms. Changes:
  - Collisions once per frame, sweeping the frame's motion (were per 1/60 s
    physics step: a slow frame made the next one do more work). Particles and
    debris once per frame.
  - Area queries: a 64x64 lookup grid of drawn tiles (built per batch) instead
    of scanning the draw list; exact tiles keep the maximum of each block of 32
    points (cached per tile) and skip blocks that cannot beat the best so far
    (unit test against brute force).
  - Ring placement pauses every 4 surface queries / every candidate.
  - Sprite sort without per-frame allocation.
  - While flying the viewer skips the cursor pick, the (hidden) axis labels and
    the save-view timer, and refreshes the info panel 4 times a second; one
    `flight` check each, nothing when not flying.
  - F toggles a read-out (frame rate, flight / draw / viewer JavaScript ms,
    drawn tiles, particles, sprites) for checking on a real GPU.
- 2026-11-22, HUD: small panels at the edges (status top left, clock top right,
  instruments bottom left, H help card in the middle only on request); while
  flying the axis numbers, precursor markers (main.ts: `&& !flight`),
  orientation marker and touch drag button are hidden, restored on exit.
- 2026-11-22, ring height steps are a hard limit (2.5 spans at level 1, 3 at
  level 2, +1 per level to 8); over it only the gentlest climb up to 2.5x, a
  turn, or the course ends early (user: a ring that took a minute of
  climbing at level 8).
- 2026-11-22: HUD fields have fixed widths (monospace, padded), so the panels
  no longer change size as values change ('below' switching between "-" and a
  number). With collisions once per frame, a slow frame could leave the gear a
  fraction of a span into the ground and the body just above it touching too,
  turning a gentle landing into a crash: gear in by less than a span is now
  settled first (aircraft lifted onto it) and the contact checked again. The
  aircraft holds still while a level is not in play (countdown, time up,
  complete); it used to fly on unattended and crash, hiding "Time up".
  Checks: vitest 295, lint, build; e2e flight 3/3.
- 2026-11-22, phones showed no surface at livplay.uk/lcms (tiles: resident 0,
  in flight 3, queued 5; desktop fine). Cause (checked with curl, user's OK):
  the host's front-end nginx cache answered a plain GET for
  assets/tileWorker-fAUUG3xs.js with a stored `304 Not Modified` and no body
  (the same URL with any query string: 200, identical to the bundle's file).
  Browsers with a cached copy cope; new visitors (phones, a fresh Firefox) got
  an empty worker that could not start. The bundle's .htaccess had invited
  shared caching (`Cache-Control: public, max-age=31536000, immutable`); it is
  now `private` (browsers still cache the content-hashed files). The stored
  entry has to be purged on the host. Also: tile-worker start/crash errors
  were swallowed (`w.onerror = () => {}`), leaving tiles waiting forever with
  nothing said; they are now reported in the message bar
  (TileLoader.onWorkerError), and a GL failure to allocate the grid texture
  array or to build the surface renderers is reported instead of thrown away.
- 2026-11-22: a level fails at 3 crashes (GAME.maxCrashes; retried like a
  time-up); levels after 10 lose 5 s each (levelTime, never under 50 s); after
  a level is complete the aircraft flies on and crashes are not counted.
- 2026-11-22 (user): a plugin and a hidden test variant of it may serve the same
  extension. Unlocked plugins are listed first, so they take over their file types
  (the viewer routes a file to the first enabled plugin for its extension).

## 2026-11-23 — axis grid step, missing-file message, unlock word (user fixes)

- Grid step no longer floored at visible-span/99 (FIX3's "max 100 lines per
  axis"). Below ~22.5° elevation the horizon is on screen, the visible region
  runs to the far data edge, and that floor made the step ~20x coarser than the
  30 px-at-target rule asks for: a one-degree elevation change made the grid
  sparse, and with few lines reaching the bottom border the m/z numbers rose up
  the screen or vanished. The line count is now bounded at 1001 per axis by
  keeping the lines nearest the camera (user: start at the bottom of the
  screen and stop drawing at the top): a contiguous run around the eye's own
  coordinate on that axis, slid to stay inside the visible region. A step whose test point lands behind the camera counts as wide
  enough (was 0 px, which fell back to the coarsest step).
- HttpRangeSource: a 200 answer with `Content-Type: text/html` is reported as
  "file not found" (static hosts and `vite preview` serve the app page for a
  missing path); 404/410 are reported as "file not found" too. A 200 with any
  other type is still "server does not support range requests".
- Grid step measured as if the camera were no lower than 25° (user: the grid
  still thinned as the elevation dropped). At a shallow angle the lines that
  run across the view are squashed at the target, so the 30 px rule picked a
  step growing ~1/sin(elevation); below 25° the step now stays what it is at
  25°. Unchanged above 25°.
- Info panel Cursor section: always five single-line rows (blank rows where a
  value does not apply; long values end in an ellipsis with the full text as a
  tooltip), so its height no longer changes with the pick (user). The grid-pick
  note is shortened to "approximate (zoom in)".
- Axis number chain: of the edges at least two lines reach, the one lowest on
  screen (nearest the camera) is used; before, the edge most lines reached.
  Looking along an axis, its far lines are packed tight, so more of them ended
  on the far data edge than crossed the window border near the camera, and the
  numbers sat on a row near the horizon with the data filling the bottom of the
  window (user; found by a random view search). Hysteresis: the previous chain
  is kept while it is within 40 px of the lowest.
- Diagnostics shows a copyable `view: {...}` JSON line (camera, target, view
  bbox, stretch, canvas size) so a reported axis layout can be reproduced.

## 2026-11-23 — flight mode fixes (user)

- Ring game: a level never has fewer rings than it asks for. When no new
  position works at all (not even the quiet escape spot), the next ring re-uses
  the first ring's position (the next ring's, if the aircraft is at the first),
  lifted if the straight line to it would clip the surface; with no ring yet, a
  short hop from the start towards the middle. Such rings carry
  `why.reused`; course-quality tests (crossings, turn limit, peaks nearby)
  leave them out.
- Free flight start and free-flight respawn: the height is raised above the
  tallest surface (cell maxima) in a corridor 6 s ahead at cruise, ±3 spans
  wide, plus 3 spans, so the aircraft does not fly straight into a peak.
- Flight markers (user): edge numbers moved too fast in flight (tried, then
  dropped; #axes stays hidden while flying). Instead, markers fixed in the
  scenery: a lattice of round m/z and time steps about 30 wingspans apart
  (5 s at cruise), chosen from the flight scale only, so the gaps never depend
  on the viewpoint and nothing jumps when circling. Each "m/z / min" label lies
  flat just above height 0, 12 spans across, in one fixed orientation (reads
  normally looking towards lower time; upside down the other way - user: no
  quarter-turn flips). Drawn in GL (flight/marks.ts: a text atlas, quads with
  the depth test on and no depth writes, after the sky and before the
  aircraft), so the terrain and the aircraft hide them (a DOM overlay sat on
  top of the plane). The nearest 40 in view within 170 spans, warm grey,
  fainter with distance (a fade-out near the camera was tried and dropped, user).
- Flight particles: wingtip vapour and engine exhaust (plane and helicopter)
  emit from both sides on each tick, at half the rate per side. They picked the
  side from the loop counter (`i % 2`), but at these rates one particle is due a
  frame, so every one came off the same side (user: the trail only came off the
  left wing whichever way the plane banked).
- View controls, stretch sliders (user: they could not return to x1 - 200
  steps of 0.1 on a 150 px track skipped it; then a snap zone lost the values
  near x1): the slider position p in [-1, 1] maps to the setting 10 p |p|, so a
  pixel near x1 is under 1 % (x1.007, x1.016, ...) and ~0.3 at the ends; the
  stored setting and the keyboard steps are unchanged. A drag within 1 % of
  the range of x1 (about one pixel) snaps to it, and a double-click resets it.
  Menu slider items take an optional `home`.
- Tile cache eviction (user: some tiles stayed at low resolution in flight):
  once 2,048 grid layers were in use, nothing could be freed. B7 only evicts
  tiles with no resident children, and exact tiles were skipped while the exact
  budget had room, so old exact tiles pinned their grid parents, which pinned
  the grandparents, and so on; every new grid tile was fetched, dropped and
  retried after 2 s. `Cache.evict` now frees an old grid tile whose only
  resident children are old exact tiles together with those children (children
  first). Simulated flight over datasetB_raw.lcms with the real selector
  and cache, 90 s: before, all ~1,900 unused grid tiles pinned and up to 2,387
  installs dropped; after, 0 dropped in 180 s. The selector's 70 % budget never
  blocked a refinement in either, so distant on-screen tiles were not the cause.
- 2026-11-25, rings too high, some above the altitude ceiling (user: even at
  level 2). A re-used position (nowhere new to go) was lifted until the straight
  line to it was clear, with no limit: a peak just after the previous ring, over
  a long hop, lifts it hundreds of spans. Also the course allowed rings up to
  1.6 maxH + 3 R while the aircraft stops at 1.5 maxH. Now one
  `flightCeiling(maxH, S)` (game.ts) serves both; every way of placing a ring
  keeps all of it, and a span, below that (`ringCeiling`). A re-used position is
  the first earlier ring (or the start) whose line is clear within the level's
  height step (then 2.5x it); failing that, back to the ring before, the way the
  aircraft came. The aircraft's ceiling is also never below the next ring, in
  case the size or height settings change mid-level. Courses simulated on
  datasetB_raw.lcms (real tiles), highest ring before -> after, spans
  (ceiling 107): level 2 192 -> 14 (90 % of rings under 9), level 2 at gain 20
  355 -> 25, level 6 617 -> 17; rings over the step limit 24 of 480 -> 0.
- 2026-11-25, level ramp (user: early levels reasonably high with little
  variation, later ones lower with more extreme variation). It was front-loaded:
  nearly all the drop was from level 1 to 2, and the growing random lift then
  kept the average flat. The level minimum now falls over levels 1-6 (0.12, 0.1,
  0.08, 0.06, 0.035, 0 of the tallest peak); the lift grows to level 12 (2 to
  10 spans) and is skewed low (`liftSkew`): mostly low rings with the odd high
  one; the slope limit grows to 0.6. The height step limit is unchanged.
  Simulated on datasetB_raw.lcms, mean ring height in spans at levels 1, 2,
  3, 4, 5, 6, 8, 10: 9.6 6.5 5.9 6.5 6.5 6.7 6.4 5.9 before, 9.6 8.4 7.3 6.5
  6.0 5.9 5.6 5.0 after; mean change from ring to ring 0.8 to 2.1 before, 0.8 to
  2.3 after (level 12: 2.5). No ring above the ceiling.
- 2026-11-25, tile size measure (user: a low-detail block mid-screen, looking along
  m/z at a low angle). `cellPx` was the average cell along the tile's mid-lines. In
  a tile running away from the camera the near end is many times larger: on
  datasetB_raw.lcms a level 7 tile with 11.8 x 7.4 px cells at the screen
  centre was rated 2.2 px (limit 3) and never refined, between level 10-13
  neighbours. The measure is now the largest cell inside the view
  (`visibleCellPx`: local size at the corners of the tile's ground clipped to the
  view, or of its box when no ground shows). This replaces the mid-line measure of
  PLAN_FIX4 H2; threshold, hysteresis and budgets are unchanged. Largest drawn cell
  over 8 views at detail 5: up to 13.4 px before, at most 2.9 after. Grid tiles
  needed, before -> after: reported view 258 -> 334, distance 1 72 -> 138, distance
  0.3 649 -> 658, opening view 8 -> 8.
- The same measure sets the load order, so tiles reaching behind the camera no
  longer get priority 1e9 (fetched before everything else, unordered, even when
  nothing of them showed); `focusWeight` uses the part in front of the camera.
- 2026-11-25, rings alternating between two positions (user: guessed that the next
  ring could not be placed). It could not, but not for want of a clear line: nearly
  every rejection was "crosses the course". Two faults. (1) A hop must stay 3 R + 2
  spans from earlier rings; hops to peaks can be shorter (0.5 hopMin), so the ring
  before the last was within that of the hop's start and ruled out every hop; a
  re-used position has an earlier ring exactly at it, so one re-use forced the
  next. A ring beside the hop's start no longer counts, though the new ring itself
  must be clear of it (`brushes`). (2) The escape ring (quietCandidate) was checked
  against the ring it starts from, distance 0, so it never worked (81 of 81 tries).
  Also, when boxed in, the rules give way one at a time before anything is re-used:
  after level 3 the line may be blocked (its first 5 and last 3 spans are clear,
  a hopMax hop is tried first: room to go round), then the course may cross itself (never
  a ring on an earlier one), then both. A re-used position is the one used longest ago.
  Courses on datasetB_raw.lcms (real tiles, 20 each), re-used rings at levels
  2, 3, 4, 6, 8, 10: 6, 8, 20, 18, 22, 29 % before, 0 after; a ring back where it was
  two rings ago (position, within 2 R): level 10 15.4 -> 0 %, level 8 9.6 -> 0, level
  4 8.5 -> 0. No line was blocked in those courses (the case is rare); 1 % of rings
  at level 10 cross. Mean ring height and steps are unchanged.
- 2026-11-25, `select()` cost. The size measure above (`visibleCellPx`) clipped with
  arrays and made select 2.4 to 4.5 x slower. It now uses reused buffers and clips only
  what needs it, and the frustum test no longer normalises the planes again for every
  tile (only the sign matters). Same result (200 random views). Median ms on
  datasetB_raw.lcms, moving camera, before the measure / as committed / now: flight
  0.51 / 1.40 / 0.52, orbit 0.94 / 2.53 / 1.21, pan 1.19 / 2.19 / 1.05; detail 10: orbit
  1.56 / 3.96 / 1.84.
- `SizeCache`: tile sizes are kept while the view stays the same (exact; nothing is
  measured twice). Tried and removed: in a moving view, measuring only one tile in N each
  frame (user: odd/even, or mod 4) and reusing sizes up to N - 1 frames old. By eye 1 in 4
  showed no problem, but it saved little: the rest of select (on-screen test, tree walk,
  sort) is a fixed 0.3 to 0.4 ms, and 31 to 47 % of tiles still had to be measured (those
  reaching the camera or with no ground in view, or the worst cell was over 1,000 px).
  Saved at 1 in 4, median ms: desktop 0.14 to 0.25, phone-sized views 0.04 to 0.10 (a
  phone needs a quarter to a third of the tiles). It also needed jump detection and a
  settling frame.
- 2026-11-25, the end of a drag opened the MS2 window (user). A click was told from a drag
  by the distance from press to release; under pointer lock (taken for every drag, never
  in the e2e run) clientX/Y do not move, so any drag shorter than 400 ms was a click. It is
  now the farthest the press got from where it began, from the movement events. A
  cancelled press is not a click either.
- 2026-11-25, a click's duration is the time between the events (timeStamp), not between
  their handling: on a slow frame a quick click counted as a long one and picked nothing.
- 2026-11-25, spectrum pane (user): the overlay and the merged view have one m/z range, that
  of every selected spectrum (`commonMzRange`). The overlay draws at most 8 of them and the
  merged view all, and each took its range from what it drew. Heights: as before.
- 2026-11-25, refine limit 15 -> 18 px at detail 1 (3.6 px at detail 5; user's choice). The
  largest cell reads about 30 % above the old average, so at the same limit views refined
  further: over 16 views on datasetB_raw.lcms, before the measure / limit 15 / limit
  18: 5,717 / 6,235 / 4,918 tiles loaded, 9.9 / 11.2 / 7.8 M exact points drawn, worst
  cell 17.3 / 2.9 / 3.5 px. Found by e2e: small_ms2.lcms at 983 x 692 drew 384 k points at
  the opening view (70 k before), so slow in software rendering that the click tests in
  `v3` and `v4` failed from 1b60389 on (they pass at 73dd1e3, and at 18). They had been put
  down to known flakiness; they were not flaky.
- 2026-11-25, flight (user): the last ring of a level is chequered black and white, thicker and
  unlit (a green glow was tried and looked poor), with a white beam. After a level the
  aircraft does one barrel roll in 1.5 s, drawn only (with its shadow, lights and smoke):
  flying, collisions and the camera use the real attitude. Not on the ground.
- 2026-11-25, the mouse in flight (user): while a button is held on the view, moving it pushes
  a virtual stick that centres itself (260 px from the middle to the stop, springing back
  63 % in 0.35 s), used as the arrow keys are. The cursor is hidden and locked meanwhile, as
  when dragging in the normal view. A key held takes its axis over. Tried before and dropped:
  steering towards the pointer's place (switched on by a click), movement as a whole key
  press (too sensitive), and movement speed as the key (jittery).
- 2026-11-25, see-through rings are drawn depth first (`solid`): their unsorted far side showed
  over their near side, plainly so on the chequered one.
- 2026-11-25, tile loading: tiles and MS2 blocks are unpacked with the browser's own
  DecompressionStream (2.8 to 3.0 x faster than fflate in Chromium, 400 real tiles), fflate
  where it is missing (silent, shown in Diagnostics; user). A tile must now unpack to its
  stated length. Each of the 3 workers holds up to two requests, so 6 are on the way (the
  limit in PLAN.md B7). That alone changed nothing over HTTP: Chromium sends range requests
  of one URL one at a time through its cache (measured at the server: 1 at once, before and
  after), so tiles are now fetched with `cache: "no-store"` (6 at once). Cost: tiles are not
  kept in the browser's cache, so a reload fetches them again. 558 tiles of
  datasetB_raw.lcms in the viewer (headless Chromium, drawing stubbed): no delay 2.5 ->
  1.0 s; 20 ms and 50 MB/s 12.0 -> 2.6 s; 60 ms and 10 MB/s 34.6 -> 6.3 s. Not measured in
  Firefox or Safari.
- 2026-11-26, refine limit 18 -> 20 (user: "a bit less detail"; also the limit at which the
  click tests in `v3` and `v4` pass reliably in software rendering).
- 2026-11-26, render distance and resolution, for phones and low-power graphics (user: choppy
  on mobile at shallow angles). View > Render distance: beyond `detail` camera distances tiles
  must be blockier before they are refined (by the square of how much further), and nothing
  beyond `draw` is drawn or fetched: full (none), long 12, medium 6, short 3 / draw 8;
  automatic is short on touch screens, medium elsewhere. On a desktop-sized view (datasetB, close
  in at a shallow angle) it halves the points drawn (2.19 -> 1.12 M at medium); on
  phone-sized views it does little (380 k -> 380 k at elevation 0.15): there the costly tiles
  are near. So View > Resolution as well: canvas pixels per CSS pixel, full (the screen's own,
  2 to 3 on phones), standard (at most 1), low (0.6); automatic is standard on touch screens.
  Not measured on a phone: which helps more there is for the user to judge.

## 2026-11-27 — PLAN_ORGANIZE O4b/O4c: where `mzml.rs` and `builder.rs` are cut

- `mzml.rs` -> `mzml/mod.rs` + `mzml/numpress.rs` + `mzml/tests.rs`. The plan suggested four
  parts (XML event loop, binary arrays, MS2/precursor, metadata), but `impl MzmlReader` is one
  state machine (~440 lines) whose event arms set the array, MS2 and metadata state together;
  cutting it would make a reader follow one parse across three files (PLAN_ORGANIZE Part 0.8).
  The MS-Numpress decoders (`NumpressKind`, `numpress_from_*`, `decode_numpress*`, the
  half-byte reader; ~200 lines) are a self-contained codec with their own spec, so they get
  their own file. Base64/zlib array decoding (`finish_array`) stays with the reader that
  calls it.
- `builder.rs`: as the plan says, one file per existing `impl Builder` block, with the
  plan's `core.rs` named `intake.rs` (a module named `core` would shadow the `core` crate
  inside `builder/`): `intake.rs` construction and MS1 intake, `strips.rs`
  strips/roots/tail (+ `root_hi`, only it uses it), `ms2.rs` MS2 store; `slice.rs`
  (`SliceCtx`, `build_slice`, payload helpers); types/traits/`BuildSession`/`build` and the
  two public helpers `normalize_ms1_key`/`classify_ms2` (which sat below the old
  `// --- Tests ---` marker) in `mod.rs`. 16 methods/functions called across files and the
  two slice structs became `pub(super)`; `Builder` fields needed nothing (child modules see
  their parent's private fields).

## 2026-11-27 — picking reads the drawn depth instead of ray-marching (user report)

- Problem: at deep zoom the hover pick came from the background unless the cursor was near a
  peak's top. The CPU ray-march (S11 step 3) took a fixed 256 steps from where the ray entered
  the data box to the ground; at low elevation that stretch is ~0.8 world units, so a step
  (~0.003) was longer than a peak is wide (~0.001) and jumped over it. Found by
  `pick-marker.spec.ts:31`, which started failing after the selector change of 2026-11-25
  (`1b60389`) made the test start from different points.
- Decision (user): follow the C++ viewer (Input2.cpp:947), which reads the depth buffer in a
  5 x 5 window round the cursor and unprojects the nearest depth. WebGL2 cannot read the depth
  buffer, so the two tile shaders get a switch (`uPickDepth`, in FRAG_COMMON): in a pick pass
  they write `gl_FragCoord.z` packed in 24 bits of RGB, alpha 1 = drawn.
- The pick pass draws only the tiles whose screen rectangle covers the window (usually one or
  two), with a pick-window matrix (like gluPickMatrix) into a 5 x 5 target. Depth is unchanged
  by that matrix, so the window gets exactly the frame's depths.
- The 5 x 5 read is synchronous, as in the C++: it waits for the GPU to finish the frame
  queued before it. An asynchronous read (pixel buffer + fence) was tried and dropped:
  Chrome only signals the fence once the canvas presents a new frame, so waiting for it
  means drawing extra full frames (timer or animation-frame polling without drawing never
  saw it signal; polling by re-rendering made deep-zoom picks take seconds under the e2e
  software GPU). The pick time is in `lcmsStats().pickMs`.
- The pick runs at the start of `render()`, before the new frame is queued, so the read
  waits only for the small pick pass (it draws the previous frame's tiles from the current
  camera). At the end of the frame it waited for the whole frame: in the e2e software
  renderer a deep-zoom hover pick took ~21 s there and ~1 s at the start; on a real GPU
  both are far smaller (not measured here).
- `pick-marker.spec.ts:31` chose its points without checking they were visible, and hovered
  half-way up a point's body. With the pick now following the drawn surface, that spot is
  usually covered by the next scan's block of the same chromatographic peak, or by a taller
  peak in front, and the cursor rightly picks those (seen in a screenshot; the old ray-march
  picked the same front point there). The test now hovers each point's top (visible from
  above) and takes the first of up to 12 candidate runs whose first point, hovered, picks a
  point of its own scan; its checks are unchanged. It also runs in 2.7 min instead of ~20.
- No tile pixel in the window: the hit is the ground under the cursor (`rayToGround`), as the
  ray-march did when it reached the ground.
- Which data point: the one whose drawn shape the hit is on (`pointUnderHit`, pick/nearest.ts:
  its body or shoulders, or the nearer end of a joined segment), found with the same shape
  code the shaders mirror (`exactPieceAt` in pick/surface.ts, shared with `heightAt`). The
  hit is first moved a quarter pixel along the view ray so a hit on a face lies inside the
  body. User report (2026-11-27, after the depth pick alone): the pick still went beyond the
  surface under the cursor, because `nearest()` chose the point whose *top* projects closest
  to the cursor among the scans either side, and a taller peak behind can win that. The C++
  (`Landscape::findDataPoint`) uses the 3D distance to the cursor point instead; the drawn
  shape is more direct still. `nearest()` stays for hits on bare ground and on grid tiles.
  `pick/march.ts` and its two tests were removed (nothing used it any more); `heightAt` stays
  (annotation labels, test hooks). Code: `pick/depth.ts` (maths, unit-tested),
  `render/depthPick.ts` (GL), `app/pick.ts` (glue).

## 2026-11-27 — minor fixes batch (user requests)

- **Double-click** glides to the point under the cursor (a pending move eased like a pan) and
  zooms in by `DOUBLE_CLICK_ZOOM` = 0.5 of the camera distance (the wheel's smooth zoom).
  Automated browsers still get the move at once (the e2e tests read the camera straight away).
- **Clicking an MS2 spectrum** selects it only when its marker is within `CLICK_PX` (14 CSS px)
  of the cursor and no other spectrum's marker (DIA: the same window's other cycles) is within
  `DISTINCT_PX` (6 px) of it, i.e. zoomed in far enough to tell them apart
  (`clickableSpectrum`, ms2/select.ts). A click that selects nothing clears the selection,
  as before. Shift+drag box selection is unchanged.
- **Precursor markers only when not crowded** (user chose crowding over fixed zoom levels):
  shown once the thinning keeps at least half (`CROWD_SHOWN`) of the visible precursors,
  hidden below (`uncrowded`, ms2/dots.ts), decided with the thinning when the view settles;
  the existing move/settle fade does the transitions. A first version faded them in
  gradually with crowding; the user found it unreliable and unneeded. `lcmsMs2DotsProbe().drawn`
  still counts the thinned set (the e2e tests check thinning with it); `lcmsMs2Fade().shown`
  says whether they are drawn. DIA window lines are unchanged (only drawn when wider than 40 px).
- **Spectrum pane labels**: m/z labels on the tallest peaks *in view*, as many as fit 38 px
  apart (44 px with 3 decimals, used below a 5 m/z span), at least 10 and up to one per 44 px
  of plot width, none on peaks under 2 % of the plot height (`chooseLabels`). Before: the ten
  most intense peaks of the whole spectrum, so zooming in showed few.
- **Spectrum pane height stretch** (user chose Shift+wheel): x1 to x1000; taller peaks clip at
  the plot top; the % axis and a "height xN" note follow; double-click, double-tap and a new
  spectrum reset it. Chrome sends Shift+wheel as horizontal scroll, so deltaX is read then.
- **Ring game**: `GAME.safeStart` = 1.5 s (first 3 s; the user shortened it) after a level starts (the countdown flies too), at
  GO, and after a respawn from a crash: a contact then settles the craft on what it hit
  instead of crashing (passing through would let it sink under the floor).
- **Detail**: `CELL_PX_AT_DETAIL_1` 20 -> 24 (refine at 4.8 px cells at detail 5 instead of
  4 px). Measured with the selector on real files at six zooms and two elevations (views
  over 1 M triangles): 79 % (datasetA) and 73 % (datasetB_centroid) of the old triangle count.
  Steps are coarse (tiles refine in whole levels), so single views range 59-99 %.
- **Touch screens** ("short" render distance, automatic there): detail distance 3 -> 4, so
  at the draw limit (8) far tiles may be 4x coarser than near ones instead of 7x.
- **Chrome's "Press Esc to show your cursor"** popup on drags: left as it is (user). It comes
  with pointer lock, which Chrome announces on every lock and a page cannot hide.

## 2026-11-27 — axis numbers along the near boundary, time on the left, titles inside (user report)

- Report (datasetB_centroid, elevation 0.93): m/z numbers only for 1050-1400, time numbers on the
  right, both titles cut off. Cause: each axis numbered one chain, a single edge; the near
  data edge crossed the window diagonally, so m/z 300-~920 ended on it, not on the window's
  bottom border, and were dropped. Titles sat 26 px outward of numbers that were already on
  the window border (time title at x 1112 of 1100, m/z title at y 646 of 634).
- Now: a chain is the lines' near ends towards one window border, on the border or on the
  data edge where the line stops before it (one continuous near boundary). The side axis
  (time, usually) goes on the left unless fewer than two lines end there and the right has
  more (user preference; replaces "the side the camera-near ends are on").
- Titles are centred on their point (renderAxesDom: translate(-50%, -50%) rotate), placed
  outward when the turned text fits in the window, else inward clear of the numbers
  (20 px across a bottom chain, 40 px across a side chain), and clamped inside. The fixes.md
  F2 rule (left titles 15 px further left) was a workaround for top-left anchoring and is
  gone; its test now checks that the title does not overlap the numbers.
- Regression tests from the reported view: tests/axes.test.ts ("user view 2026-11-27").
- Follow-ups (user, same evening): time numbers on a data edge on the left now grow
  leftwards from their anchor, off the data (they overlapped it); at the window's left
  border they still grow rightwards. Titles keep clear of the numbers by measuring the
  numbers' text boxes along the chain's normal instead of a fixed 26 px.
- Double-click is detected from the pointer events (a second quick press within 10 px while
  the first click's 250 ms wait is still running), not from the browser's `dblclick`: with
  pointer lock taken on every press and released on every release, Chrome did not send
  `dblclick`, so double-click did nothing in a real browser. The e2e tests never take the
  lock (it is skipped under automation), which is why they passed; the unit tests now drive
  press/release pairs with the lock taken.
- Second report (view from behind, azimuth 3.13): the time chain ran up the window's left
  border and then along a data edge, and its title, angled from the first number to the
  last, came out tilted at -60 degrees over the data. A side chain's title is now level,
  just above its top number (below the bottom one if there is no room above), like a
  column heading. Regression test: "user view 2026-11-27 #2".

## 2026-12-01 — R0: annotation parsing moves to a module worker (PLAN_FRAGMENTS)

- `parseAnnotations` now runs in `viewer/src/annotations/parseWorker.ts`: one worker per
  parse, started and terminated by `annotations/parseClient.ts`. A worker that cannot
  start is reported through the existing error banner; there is no main-thread fallback
  parse. The pure parser stayed in `parse.ts`, so the unit tests still call it directly.
- The message protocol (fixed now, for R2's streaming DIA-NN reader) accepts bytes
  (transferred in), a `File` or a URL; for `File`/`URL` the worker reads the byte stream
  itself and posts `{ progress: { bytesDone, bytesTotal } }` reports (every 8 MiB and at
  the end). Today's callers pass bytes; the client forwards progress to an optional
  callback.
- Bytes are transferred, which detaches the caller's buffer. The N6 stored-copy path
  needs the bytes after the parse, so it snapshots a `Blob` before starting the worker.
- Cancellation ("opening another file cancels it"): one `AbortController` per load;
  `app/open.ts` calls `cancelAnnotationParse()` when a file is installed or closed. A
  cancelled parse's promise never settles - its result is stale by definition and its
  caller has moved on, so it neither banners nor touches state. A checkpoint's
  `swapFile` is the same logical file and does not cancel; the placement then uses the
  meta captured at call time, as before.
- The one-frame banner wait is gone: the parse no longer blocks the main thread.
- Shared fixture corpus: `viewer/tests/fixtures/annotationParseFixtures.ts`;
  `tests/annotations.test.ts` imports it (its tests and assertions are unchanged) and
  `tests/parseWorker.test.ts` compares worker vs direct results for every fixture, the
  `File`/`URL`/progress paths, the error replies and the cancellation, against a stub
  `Worker` on `globalThis`. The real module worker starts in the browser: the annotation
  e2e specs and the new R0 long-task spec all load annotations through it.
- Measurements (this machine; WSL2, headless Chromium; Node 24 for direct timings):
  direct parse of the 9.8 MB TMT_Erwinia mzid 212 ms (2,685 kept); datasetD
  mzid 174.8 MiB direct parse 3,673 ms (14,491 kept, 39,552 skipped). While the TMT file
  loads in the browser the longest main-thread block was 33.9 ms (test e2e
  annotations.spec.ts "parsing a 9.8 MB mzid leaves the main thread free"). The plan's
  PerformanceObserver `longtask` route does not fire in this headless Chromium (verified:
  a known 150 ms task produced no entries), so the test times a 4 ms `setTimeout` chain
  instead and proves the measurement against a known 150 ms blocking task first.

## 2026-12-01 — R1: keeping charge, sequence and modification masses (PLAN_FRAGMENTS)

- `Annotation` gains the 3.1 fields. They are set TOGETHER or not at all (a row with an
  unknown charge or an unresolvable modification gets none of `charge`/`seq`/`modDeltas`),
  so downstream code never has to re-check parts of the triple. The reasons are counted
  per file in `ParseResult.noIon` (`charge`, `residue`, `mod`) and the load banner names
  the non-zero counts. `label` and `mods` are untouched; `tests/fixtures/label-golden.ts`
  holds a byte-for-byte copy of the corpus labels taken before the change and a test
  compares against it.
- mzid: charge from the `chargeState` attribute; modDeltas from `Modification`'s
  `location` + `monoisotopicMassDelta` (position 0 allowed). A `location="null"`
  (unlocalised) modification has a mass but no place to put it: counted under `mod`.
  Verified against both real files (SILAC and MS-GF+ TMT use `chargeState`; MS-GF+
  carries no `MS:1000041` cvParam and no `Fragmentation`).
- mzTab: the core spec's `modifications` column is an ordered CV list without positions,
  and the C++ tree has no mzTab loader to copy. The positions come from the bracket form
  the mzTab writers actually use (`PEPT[UNIMOD:35]M...`, brackets before the first
  residue = position 0); names resolve through the 3.2 UNIMOD table, other bracket names
  (CHEBI:..., plain words) count as unknown mass.
- Delimited: charge column names `charge` / `z` / `precursor charge` (PEAKS `Z`). The
  sequence cell is parsed by `parseSeqField`: `(±d)` and `[UNIMOD:n]` after the modified
  residue; PEAKS cleavage context `K.PEPTIDE.G` strips a single residue around a leading
  and a trailing dot only - any other dot means "this is not a plain sequence" (counted
  under `residue`), as do letters outside the 20 (digits, X, O) and the PEAKS empty tag
  `-`. Brackets inside PEAKS cells may hold a number (a delta) or a UNIMOD name.
- The 3.5 "stated precursor m/z" is the annotation's own m/z: for mzid that is the
  measured `experimentalMassToCharge`. Checked and rejected the alternative
  (`calculatedMassToCharge`): MS-GF+ writes float32(measurement) there, not a
  theoretical mass (TMT pass rate drops to 98.4 %, and SILAC's doubles carry their own
  isotope/0.5 Da outliers).
- R1 gate, reported then resolved by the user: under the plan's 0.02 tolerance the
  TMT_Erwinia mzid measured 99.479 % (< 99.9 %): 14 rows are MS-GF+ precursor measurement
  tails (|measured - theoretical| = 0.020..0.028 past the tolerance or past the
  +1-isotope band) while their sequences and listed modifications match the theoretical
  mass exactly. Reported per plan; the user chose to widen the 3.5 tolerance to 0.03 m/z
  (dated note in PLAN_FRAGMENTS.md 3.5). Every Part 2 file with complete rows then
  measures 100.000 %; `peptide.csv` has no charge column and therefore no complete rows
  (as its Part 2 line predicts), so its gate is vacuous. See PROGRESS.md 2026-12-01.

## 2026-12-01 — R2: DIA-NN reports (PLAN_FRAGMENTS 3.10)

- The streaming reader (`readAnnotationByteStream`, `annotations/diann.ts`) takes the
  byte stream behind a `File.stream()`, a `Response.body` or a stream transferred to the
  worker (`ParseInput` kind `"stream"`; `ReadableStream` is structured-cloneable). It
  peeks the first line on raw bytes - so the gzip magic can be checked before anything
  is decoded, and the byte count for progress is exact - and decodes with one
  `TextDecoder` fed `{ stream: true }`, which is what `TextDecoderStream` does
  internally, on the same peeked stream. `LineSplitter` keeps the part after the last
  newline between chunks. A non-DIA-NN stream comes back as one byte array for
  `parseAnnotations` (gzip included), so other formats keep today's behaviour.
- Progress units are decimal MB/GB and 100 MB = 100e6 bytes: the plan's own example
  "1.2 of 2.8 GB" matches the 2 792 046 564-byte report in decimal, not binary.
- Run selection (3.10) needs the rows while reading, but cannot know the chosen run
  until the stream says so. The rows whose `Run` matches the stem are collected; until
  the first matching row, the first run seen is collected provisionally - a later
  matching row discards the provisional set and moves its rows to the other-runs
  count. At the end: one run and no match keeps it with the plan's warning wording;
  more than one run and no match loads nothing and the error (shown in the banner)
  lists up to 5 run names. Every row of a run that is not the chosen one counts in
  "from other runs skipped" whether or not it passes q - 3.10 says "Other runs' row
  count"; q/decoy failures inside the chosen run count in `skipped`, an empty `Run`
  cell too.
- `label` = `Modified.Sequence` uncut: the 60-character cut is the delimited parser's
  rule; 3.10 defines the DIA-NN label without it. `mods` = the bracketed names joined
  with ", "; modification position = the count of residue letters before the bracket
  (letters inside names do not count), 0 before the first residue.
- Without a `Precursor.Mz` column (DIA-NN 1.8) a row with an unknown modification name,
  a letter outside the 20 or an unknown charge has no m/z to compute: it is skipped and
  counted, with a warning line giving the unknown-modification count (3.10). With the
  column (1.9+) the same rows keep their label and m/z and are counted in `noIon` per
  3.1; the 3.5 mass check then applies at display time (R3/R5), not in the parser.
- N6 (3.10): `ParseResult.companionText` carries the header plus the chosen run's lines
  that passed the q-value and decoy filters; the app writes it as the stored companion
  instead of the bytes. A line kept here but later skipped for a bad field stays in the
  copy - reparsing the copy skips it the same way, so the copy is stable.
- The companion flow keeps its main-thread fetch, its 512 MB content-length check and
  today's silent skip of empty and HTML bodies (the first chunk is read for that), then
  hands the rest of the body over as a stream; `?ann=` is fetched by the worker
  (kind `"url"`). A manually dropped file is sniffed over its first 512 bytes: only a
  DIA-NN header (or a `.parquet` name, refused without reading) takes the streaming,
  size-limit-free path.
- `AnnotationError` moved to `annotations/annotationError.ts`, re-exported from
  `parse.ts`, so `diann.ts` can throw it without importing `parse.ts` (which imports
  `diann.ts`).

## 2026-12-01 — R3: fragment ions, tolerance, matching (PLAN_FRAGMENTS 3.3-3.5)

- `annotations/fragments.ts` is pure (no DOM): `fragmentIons` follows 3.3 exactly,
  including the numbering - a y ion is numbered by the residues it carries
  (y_i = residues n-i+1..n), so `Ion.pos` is the label number a b/y ion would be
  drawn with, not the cleavage index. A delta position outside 0..n+1 or a residue
  outside the 20 throws: the contract says the caller excluded them (3.1).
- `matchIons` (3.3): each ion takes the most intense peak in its tolerance window;
  a peak several ions reached goes to the closest, ties y before b before a; an ion
  whose peak was taken is simply unmatched (no fallback to its second-best peak -
  3.3 words it that way). Peaks are searched by binary search on m/z, with a
  sorted-index fallback when the spectrum is not ascending (a merge).
- Tolerance (3.4): `FragTolerance = { unit: "ppm" | "da", value }`; the mzid
  `<FragmentTolerance>` block is read from the MS:1001412 cvParam's value and
  `unitAccession` (UO:0000221 -> Da - the SILAC file's 0.02; UO:0000169 -> ppm) into
  `ParseResult.fragTolerance`; `ParentTolerance` (precursor) is not touched.
  `resolveTolerance(user, file)` puts the user setting over the file over the
  default 20 ppm; the MS2-menu setting itself belongs to the pane stage (3.7).
- `ionsForAnnotation` (3.1 + 3.5) returns ions or a named reason: `no-data` (row
  without the 3.1 triple), `bad-mass` (3.5 fails; rows with `mzCalculated` skip the
  check), `short`. R5 draws the reason; nothing here guesses.
- The R3 control (scripts/check-ions.ts): shuffle keeps first and last residue
  (mulberry32 seed 20261201, one stream over the corpus); the shuffled ions skip
  the 3.5 check by design (the shuffle breaks mass agreement on purpose), every
  other step is identical to the real measurement.

## 2026-12-01 — R4: spectrum-to-identification matching (PLAN_FRAGMENTS 3.6)

- Rule a now also links rows that already carry an RT (3.6a): the native ID adds
  `spectrumIndex` (and takes m/z from the precursor only where the row has none);
  the row's own RT survives. Before R4 such rows were never linked to a spectrum.
- Rule b (`scan=N` suffix) is gated on the run: it applies only when the row's
  SpectraData is this run's - its own stem equal to the source's, or the group the
  run selection picked by common prefix. When the run cannot be told at all
  ("showing all runs" warning), rule b does not guess either: ID-only rows are
  reported unmatched, rows with their own RT load unlinked. This changed the
  "no match at all" case of `tests/place.test.ts` on purpose (plan-driven, 3.6b).
  `index=N` (mgf) and `F1:scan` (PEAKS) are never read as scan numbers.
- `Annotation.placedBy` = `"native" | "scan"` records how a link formed.
- `annotations/matchSpectra.ts` (3.6c): candidates within 10 ppm and 5 s, charge
  required to agree only where both sides know it; candidates grouped by peptide =
  `seq`+`modDeltas` (fallback `label`+`mods`), so the same peptide at several
  charges is ONE candidate and the best-scoring row of it answers; two or more
  peptides answer nothing ("several identifications fit"). Rows without an m/z or
  RT can never match; a spectrum with unusable m/z or RT answers nothing.
- The R4 measurement (`scripts/check-dda.ts`) hides the native IDs by
  construction: the matcher reads only m/z, charge and RT, never
  `spectrumIndex`. Ground truth = the rows the native IDs (rules a/b) placed on a
  spectrum; agreement = the matcher's peptide equals the native one's
  (`peptideKey`). Answers on spectra no native ID claims are recorded but kept out
  of the ratio (there is no native ID to agree or disagree with); the plan's gate
  is met either way (11 such answers would still leave 99.59 %).

## 2026-12-01 — R5: drawing fragment labels (PLAN_FRAGMENTS 3.7-3.9)

- The pure half lives in `ms2/fragLabels.ts`: `findIdentification` (rule a/b rows
  by `spectrumIndex`, best score wins; else rule c via `MassMatcher`),
  `formatPeptideMods` (3.7's `PEPTM[+15.995]K[+8.014]`, three decimals, several
  modifications of one residue stacked in file order) and `buildFragmentLabels`
  (ions + matching + the pane line). The pane (`ui/spectrumPane.ts`) only draws.
- The identification line goes on the pane's subtitle row (the title row keeps the
  spectrum ID, RT, precursor as before); it carries the plan's wordings for 3.5
  ("the modifications do not explain the precursor mass"), 3.6c ("several
  identifications fit this spectrum") and mzCalculated ("m/z calculated from the
  sequence"), plus the source ("ions calculated" - R7 adds "ions from the file")
  and the rule used (3.6 "the pane says which was used").
- A matched peak loses its plain m/z label whether or not its ion label survived
  the 30-cap and the spacing; unmatched peaks drop to 40 % opacity (in the merged
  view this multiplies the existing fraction dimming). A spectrum with an
  identification but no matched peak dims nothing: nothing is labelled.
- 3.9 read as: labels need one identification - a single selection, or the merge
  widget's merged spectrum (its anchor's identification). A plain multi-selection
  merged view has no single identification and gets no labels; overlay has none.
- The tolerance menu stores a choice id in settings (`ms2FragTol`, "file" = not
  chosen) and `resolveTolerance` orders user > file (`state.annotations.fragTolerance`)
  > default; the pane repaints through a settings subscription, so the menu items
  stay plain check/radio rows.
- e2e fixture: the committed synthetic MS2 spectra of `small_ms2.lcms` are random
  peaks - no mzid's ions could land on them - so R5 ships its own tiny fixture
  (`scripts/make-frag-fixture.ts` -> `public/fixtures/frag_demo.mzML|.mzid|.lcms|
  .json`): two real DDA cycles whose MS2 peaks sit exactly on the calculated ions
  of PEPTIDEK/2 and PEPTIDELK/3, plus three unexplained peaks each. The json
  records the expected matched counts, label texts and peak positions; the 0.1 %
  intensity storage cannot reorder the peaks (7-unit steps, rounding 5). The
  fixture needed an MS1 at each MS2's time: the file's RT range comes from the
  MS1 scans, and an orphan MS2 lands outside it.
- `window.lcmsMs2FragmentLabels()` (test hook) reports the labels the pane drew
  last with their CSS x, so the e2e checks positions against the fixture json.

## 2026-12-01 — 3.9 amendment: borrowed IDs on merged selections and overlays

- User decision (same day as R5): the "overlay: no labels" rule stays the default, but an
  opt-in View switch (`ms2FragBorrowed`, off) gives a merged multi-selection or an
  overlay an identification of the *whole selection*, for comparison work. PLAN_FRAGMENTS
  3.9 carries the dated amendment.
- `selectionIdentification` (ms2/fragLabels.ts): every member's native-ID link must
  exist and claim one peptide (best score answers, how = native/scan, no warning); else
  rule c runs against a synthesized query - intensity-weighted precursor, majority
  charge, mean RT - via the new `MassMatcher.matchQuery`, and its answer is "selection".
- A borrowed identification is drawn as a top strip: a tick per ion at its calculated
  m/z plus short labels where they do not collide (chooseLabels again), never tied to
  plotted peaks, and nothing dims. `borrowedFragments` writes the line ("N ions", not
  "matched of calculated") and the warning text, set only for a synthesized answer:
  the pane then shows an orange ⚠ (span in the title, CSS in index.html) whose tooltip
  says the labels are not of the plotted spectra.
- The e2e fixture grew two more PEPTIDEK cycles: scan=7 (identified - overlay with
  scan=3 must agree and show no warning) and scan=9 (absent from the mzid - overlay with
  scan=3 must fall to the merged query and show the warning).

## 2026-12-01 — box select and merges: DIA windows, cap 500

- User changes to the completed `plans/PLAN_MS2_VIEW.md` 1.3/1.6 (recorded here, not
  written back into the archived plan):
- **DIA box selection is window-wise.** A shift-drag box selects a whole isolation window
  as soon as it touches it in m/z (`isoLo <= boxHi && isoHi >= boxLo`); the old rule
  (window fully inside the box) was unusable at high zoom, where a window is wider than
  the screen. The box's RT range still decides which cycles of the window are in. DDA is
  unchanged (precursor m/z inside the box).
- **Caps 50.** The box and a merge may each hold 500 spectra (was 50): low- or no-gradient
  runs concentrate a peptide across many cycles, so wide merges are useful. `MERGE_MAX`
  is 500; the box limit is `BOX_SELECT_MAX` in `app/ms2pane.ts`, which keeps the
  whole-box count for the "500 of N" note (`boxSelect` itself is uncapped by default,
  `cap` stays a parameter). Fetch cost was checked: the MS2 block-peak LRU makes a
  500-spectrum ascending traversal sequential block reads.

## 2026-12-01 — R6: DIA spectra and the peptide list (3.11)

- `ms2/fragList.ts` (pure): a candidate's m/z must be in the shown window
  (`isoLo <= mz < isoHi`, the nearestSpectrum convention) and its elution cover the
  spectrum's time (DIA-NN rows: `rtStart..rtStop`; others within 30 s). Sorted by
  matched intensity share; ties: matched ion count, then score. 10 entries + "and N
  more". A candidate whose ions cannot be calculated is listed with 0, never dropped.
- `state.fragActive = { ann, how: "label" | "list" }` (3.11). `flyTo` sets it for DIA
  files and, for the rows that carry no spectrum ID (all DIA-NN rows), selects the
  spectrum by `nearestSpectrum` with `rtReach: 10, mzReach: 0`; with no such window the
  plan's message goes to the banner - the pane may not be open yet, and the banner is
  where every other "could not" message lives.
- fragActive clears on: a 3D-view click or box selection (also the tap test hook),
  another file opening, annotations loading or clearing, and a shown window that no
  longer carries the peptide's m/z (checked in `diaFragment`). Step and merge keep it.
- The list and its labels appear for a single spectrum and a widget merge only; a plain
  multi-selection (overlay or merged) never shows the list - a box selection can span
  several windows and 3.9's borrowed IDs already own those views. **Fragment labels
  off hides the list too**: with labels off, picking a peptide would do nothing.
- The DIA line wordings: "peptide from the list" / "peptide from a clicked label", and
  the "+4.3 s from apex" time - `FragHow` grew "list" and "label", and
  `buildFragmentLabels` an optional `apexSec`.
- The e2e's final 3D click must dodge the annotation labels: the peptide's own label
  sits at its projected position, and clicking it is a label click (flyTo), which sets
  a peptide instead of clearing one.
- Gates (`scripts/check-dia.ts`, fixed seed 20261201, DIA1 file + report): 500 of 500
  picked identifications found a spectrum (100 %; gate 99 %); mean matched intensity
  share real vs shuffled 0.0160 vs 0.0055 = 2.90x with a ions, 0.0132 vs 0.0040 =
  3.31x without (gate 1.5x); peptide-list length median 22, p90 39, max 73 (Part 2
  predicted about 16 - it counted every identified precursor, the viewer only lists
  rows passing the report's 1 % channel-q filter and carrying a sequence).

## 2026-12-01 — R7: stored ions from the identification file (3.8)

- Storage follows the plan: one `Float32Array` of m/z and one `Uint8Array` of four
  bytes per ion (type, charge, position, name index), one shared store per file
  (`ParseResult.fragIons`, carried on `state.annotations.fragIons`), with
  `ionStart`/`ionCount` on the rows that have ions. The spare byte is a name index so
  an "other" ion type keeps the file's name (table entry 0 = none, capped at 256
  names); `MS:1001229`/`MS:1001224`/`MS:1001220` become a/b/y, any other accession is
  "other", labelled with its cvParam name minus the "frag: " prefix, grey.
- Ion source is decided in one place, `ionsForAnnotation`: stored ions first when the
  row has them, else calculated (3.3). 3.5 still decides for a stored row that has a
  sequence — a precursor the sequence cannot explains loses its ions stored or not; a
  stored row without a sequence cannot be checked and is drawn as stored. With
  **a ions** off, stored a ions are dropped like calculated ones. The pane line says
  "ions from the file" or "ions calculated"; borrowed views (3.9) use the same source.
- The scanner reads the m/z from a `FragmentArray` `values` attribute whose
  `measure_ref` names MZ, or from a `param` under `fragmentIonMzValues`/`FragmentArray`
  (mzid 1.1). Binary-encoded ion values are not read: those ions are calculated
  instead, and the user is told once per file (a ParseResult warning) - no silent
  fallback. Ions are collected on rank-1 items only (one annotation per SIR, as since
  PLAN_ANNOTATIONS); the out loop stores them only for retained annotations.
- The Done-when says the parser's count equals the independent count (300,649 all;
  193,985 in passing rank-1 items). Both plan numbers reproduce over the raw XML when
  an ion is counted as a FragmentArray m/z value token (the `index` attributes carry
  5,856 extra positions without m/z; every IonType has exactly one MZ array). The
  store itself holds 193,427: the difference is 558 ions on 44 passing rank-1 items
  whose peptide evidence is all decoy - rows the viewer never lists (decoy rule,
  PLAN_ANNOTATIONS), so their offsets could point at nothing. `scripts/
  check-stored-ions.ts` reports the reconciliation: 193,985 = 193,427 + 558, with no
  unexplained ions either way; the accession/name table is printed with it
  (SILAC: MS:1001220/MS:1001224 as expected, MS:1001239 "frag: immonium ion" -> other).
- Accession/name agreement: no mismatch in the SILAC file. Names table after a real
  parse: ["", "immonium ion"].
- The DIA e2e's final 3D click: points spread across the isolation window's m/z fall
  outside the view once `zoomToSpectrum` centres on the precursor (window 23 Da, view
  4 Da), so the click can hit nothing; the R6 run only passed by luck. The points are
  now screen offsets beside the marker's projection, still skipping label boxes.

## 2026-12-02 — DIA peptide list becomes a drop-down (user request)

- The 3.11 picker under the spectrum title was a scrolling list of divs; even with its
  area fixed (0e7315d) it spent pane height the spectrum could use. The user asked for a
  drop-down: "a more consistent use of space". It is now a native `<select>`
  (`.frag-select`, no new dependencies), one line tall, showing the peptide currently
  labelling the spectrum.
- Option 0 is a placeholder ("label the spectrum with a peptide…") and choosing it
  clears the labels: `onFragPick(-1)` sets `fragActive = null` and repaints, the same
  clear a 3D click does. Selection stays in the same `onFragPick` path as the label and
  panel-row routes, so 3.11's rules are untouched - only the widget changed. The e2e
  picks an entry with `selectOption` instead of a click.
- Same day, same user: a disabled "and N more" option hid candidates that had to be
  reachable ("there needs to be some way to view all of the options"). A native select
  popup scrolls, so 3.11's top-10 cut is simply gone: `fragListFor` returns every
  candidate ranked (the `FragList` entries/more wrapper and FRAG_LIST_MAX are removed -
  scoring already covered all candidates, the cap only trimmed the display).
- A clicked annotation must name itself in the drop-down, even when it is not a
  candidate for the shown spectrum's time (its DIA-NN elution limits miss the spectrum's
  RT). `fragListFor` gained an `active` argument: that annotation joins the list like
  any candidate (scored, sorted by its real share - usually last), never duplicated.
  The drop-down therefore always displays the peptide that is labelling the spectrum
  instead of falling back to the placeholder under drawn fragment labels.

## 2026-12-02 — recent picks in the main view (user request)

- The one-line drop-down shows only the current peptide; earlier comparisons vanish.
  A drop-down pick now joins a list of the last 50 (same day: the user reduced the cap
  to 25, `RECENT_MAX` - "it will fit on screen better"; off-screen or crowded-out picks
  were accepted as a limit of the view, not the list), newest first, dedup by row
  identity (a re-pick moves the row up). Pure rule `addRecentPick` (unit-tested); the
  list lives in `app/recents.ts`, which imports no other app module - the re-pick
  callback is injected at start-up.
- Recorded, at first, were only drop-down picks; the user widened it the same day:
  "when user selects an id, through any means, it can be added". So `flyTo` (the shared
  route of label clicks, panel rows and re-shows) records on DIA too, and re-showing
  moves the ID to the front (dedup, never a duplicate row). `how: "recent"` (pane line
  "peptide from a recent pick") marks the re-show route.
- The list is history, not state: a 3D click/box that clears the labels leaves it;
  a new file or a new annotation set clears it, because its rows name Annotation
  objects of that set.
- First cut listed the picks in a panel at the bottom right; the user rejected the
  space ("try it as a dropdown") and said the picks must "appear as an annotation in
  the main window - as well as 'best x'". So the picks are drawn by the annotation
  overlay itself: `drawList` gained a `forced` parameter (shown ones only - a hidden
  row stays hidden; merged: the group's shown lead; `forced` joins the cache key).
  Head-of-list was not enough: `layoutLabels` re-sorts by score, so it gained a
  `priority` predicate - priority rows place first, and when two of them clash the
  loser is still placed with `labelShown: false`, keeping its dot and stem (a pick
  never vanishes; verified on a SILAC light/heavy pair at one spot). A dot-less
  priority row claims no label space in the clash test. `drawAnnotations` resolves
  the picks to indices by reference identity, memoised per (set version, pick
  version) - `recentVersion()` is in the overlay cache key and a pick repaints
  through the existing requestRender path.
- The UI shrinks to a single `.recents-select` line at the bottom right, shown only
  with two or more picks (one pick stands out as an annotation on its own), reading
  just "recent id" - the user: "change the size and wording to just be 'recent id'".
  Its fixed 86 px width keeps it small (an unstyled select would size to the longest
  ident); option titles carry the full text where the narrow popup clips. Option 0 is
  the label line the handler snaps back to, so re-picking the same row fires again.
  Its `bottom` is a CSS variable (--recents-bottom) that applyMs2Pane sets from the
  same maths as the pane height (frac % + 7 px divider + gap) - #ms2pane lives inside
  #stage, and a plain offset sat the control on top of the spectrum pane (caught in a
  screenshot check).

## 2026-12-03 — PLAN_EMBED E1: hook seam call sites (plan 3.3 leaves the where to the code)

- `annotationClicked` sits on the two `flyTo` **call sites a user reaches** (the
  `annotationDeps()` object's `flyTo` wrapper in `main.ts`, the Annotations panel ctx
  wrapper in `app/annotations.ts`), not inside `flyTo` itself: the host's own `select`
  message (E5) will fly the view through `flyTo`, and that must not echo an
  `annotationClicked` back to the host. The recent-picks drop-down (how "recent") does
  not report; the plan names only "a label or panel row".
- `pointPicked` runs in `cameraHooks.onClick`: when hooks exist, `doPick(px, py)` runs
  first and its `PickResult` is reported; `pickSpectrumAt` still runs, so the MS2 pane
  behaves identically embedded or not. Standalone never evaluates the pick.
- The Ctrl+O and flyby/plugin-word handling are guarded **inside** the existing keydown
  listener (an `embedded` flag), not split into a second listener: one listener keeps
  the exact check order of the standalone handler, and the file/annotation/drop wiring
  block moves whole into `if (embed.hooks === null)`.
- `boot()` became `async` solely so `await import("./embed/index.ts")` can precede
  `loadSettings()` (the settings-key swap of 3.2 must be in place first). Standalone
  takes no await (`?embed=1` absent → the ternary picks `null`), so its start-up stays
  synchronous and frame-for-frame as before; measured main-chunk growth 689 B (< 2 KB),
  the chunk itself 552 B and never fetched without the switch (e2e-checked).
- E1's `embed/index.ts` carries the console-logging transport stub the plan names; its
  `ready` lists `capabilities: []` until the protocol (E2) gives it something to name.

## 2026-12-03 — PLAN_EMBED E2: transport and protocol choices the plan leaves open

- `config` gained a boolean `allowCrossOrigin`: the 3.5 table only *names*
  `config.allowCrossOrigin` in the `open` row without listing it under `config`, and the
  open rule has to live in some message - a config boolean matches how the other page
  switches are set.
- A message from an origin other than `parentOrigin` is dropped with ONE console warning
  per session, then silently (3.4 says "dropped", not "reported"): a hostile or confused
  embedder must not be able to fill the console, and a viewer reply to the wrong origin
  is dropped by `postMessage(targetOrigin)` without a browser warning of its own.
- The landing text "Waiting for data…" is set by the chunk's `start()` in E2 rather than
  waiting for E3: E2's Done-when already requires `close` to return to it. The rest of
  the 3.2 page work (menus, panels) stays in E3.
- `TileLoader.onWorkerError` is replaced in embedded mode to also send `{type:"error"}`
  (3.6); the standalone banner stays (the handler shows both).
- e2e: the wrong-origin test needs a public/null-context parent (about:blank), which
  Chromium's Local Network Access check blocks from reaching localhost entirely
  (ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS; 127.0.0.1 and other localhost ports are
  blocked as well). The spec file turns the check off via `test.use({ launchOptions:
  { args: ["--disable-features=LocalNetworkAccessChecks"] } })`; Playwright starts a
  separate browser for that file, so every other spec runs unchanged.

## 2026-12-03 — PLAN_EMBED E3: the embedded page (menus, landing, config)

- Menu trimming is `wireMenus(actions, embed)`: a second parameter, not a MenuActions
  field. The bar is rebuilt by calling `wireMenus` again (buildMenuBar clears the root),
  and the embedded call passes `true` once at boot from `embedMod !== null`. The item
  builders are lazy (re-run on every open), so the trimmed File/annotation-loader/
  plugin-item omissions reflect the flag with no per-item state. (3.3 "the means to
  omit items" = this flag.)
- Hiding the menu bar and the landing Open row uses inline `style.display`, not the
  `hidden` attribute: `.menubar{display:flex}` and `#landing .row{display:flex}` outrank
  the `[hidden]` UA rule, so `el.hidden = true` left them visible. The `config.menus`
  handler toggles `#menubar` display between "none" and "".
- `config` panel start states route through new `EmbedDeps.setMs2Pane/setAnnotationPanel`
  rather than the chunk importing ms2pane/panel code: `setMs2Pane` does the same
  `saveSettings({ms2Pane}) + applyMs2Pane()` the View menu checkbox does, so it persists
  under the embed key (3.2); `setAnnotationPanel` opens/closes the panel object that lives
  in main.ts and cannot be imported from the chunk.

## 2026-12-03 — PLAN_EMBED E4: navigation (fitRegion, goto, viewChanged throttle)

- `fitRegion` (new `camera/fit.ts`) treats the plan's "viewport and the 5 % margin"
  as: every region corner lands at |NDC| ≤ 0.95 on both axes, found by bisection on the
  camera distance (the smallest distance that still satisfies it, so the fit is not
  looser than needed). The margin is per-axis in NDC, which is what a "5 % margin
  around the screen" means in clip space; the target is the region centre clamped into
  the file as any target is.
- `goto` without spans keeps the current angles and distance unless the distance is
  larger than 0.15 world units, then zooms to 0.15 - the existing flyTo zoom-in rule
  (`app/annotations.ts`), reused so a host `goto` feels like clicking an annotation.
- `view` in `getView`/`viewChanged` is `null`/suppressed while no file is open:
  `visibleGroundRect` around a default camera would report a rectangle around nothing.
- `navTo` animates like flyTo: azimuth/elevation set at once, distance eased by
  pointing `distanceTarget` (the existing `stepZoom` loop); `animate:false` uses
  `setDistance` for an instant jump. `dMz` converts to world distance as
  `dMz · kx · sx` and clamps to the camera's distance limits.
- The `viewChanged` throttle leaves a trailer armed after every immediate send, so
  "once after movement stops" holds even when the last frame of a drag sent
  immediately; the trailer re-checks the 250 ms gate before sending (an immediate send
  after it was scheduled must not produce a second view inside the period) and never
  re-arms itself, so an idle page sends nothing. `viewSig` includes `lastDraw.length`,
  so progressive tile draws also raise `viewChanged` - intended (3.6: the drawn surface
  on screen changed), and the e2e counts them like any other event.
- e2e: the ≤1.25× bound after `region` only holds for a screen-shaped, near-file
  region: `fitRegion` fits the region to the NDC box, but a small interior region
  legitimately shows much more ground than itself (the slack axis plus the rotation
  mix in file extent). The region used (m/z 120–480, RT 5–485 of the file's
  100–499.96 / 0–489.94) measures 1.111×/1.021×, identically at four canvas aspects -
  the ratio is aspect-invariant because the fit and the read-back are both in NDC.

## 2026-12-03 — PLAN_EMBED E5: annotations from the host

- Host-item validation (embed/hostAnn.ts) follows the parser rules with the 3.7
  deviations: a residue outside the 20 is an error for the item (a CSV row keeps its
  label without ions); `seq` is upper-cased like a parsed sequence; `rtStart`/`rtStop`
  must be given together; `score`, when present, must be a finite number; the label is
  cut with parse.ts's `cutLabel`, now exported so the truncation cannot drift. A
  message's `annId`s must be non-empty and unique; repeats are counted skips.
- `AnnotationFormat` gains "host" (the rule is that the *Annotation* type does not
  change; the format string only feeds the info panel line). `tolerance` maps to
  `state.annotations.fragTolerance`, the pane's ion window (PLAN_FRAGMENTS 3.4), which
  is the role a file's tolerance has today.
- The annId map is rebuilt after placement: `placeBySpectrum` preserves list order and
  either keeps an object or returns a spread copy, so one walk over (pairs, placed)
  matches by reference or by `sameAnnotation` (every host-set field equal; the spread
  copies share the modDeltas array identity). Only in-range annotations are bound, so
  `select`/`show` cannot reach what is not drawn.
- The chunk does not import the app UI (annotationPanel, ms2pane): a first build that
  did pulled their shared subtree into a new eager chunk and reshuffled the standalone
  chunk layout. The refresh work is one EmbedDeps method (`annotationsReplaced`,
  mirroring the file loader's housekeeping incl. refreshMs2Pane); `select` and `show`
  likewise act through deps (flyTo / setShown / showOnly live in main.ts). The chunk
  keeps only pure annotation modules, so its import graph stays a subset of the
  entry's.
- `config.annotationPanel` true is remembered and applied again when annotations
  arrive (opening the panel without data is a no-op).
- e2e caveats found (Playwright 1.65, fake-webview pages): `expect.poll` and
  `waitForFunction` read a stale `window.lcmsState` at some points while a node-side
  `page.evaluate` loop sees the true value - state waits after a protocol reply use
  the node-side read. For the 200 ms task bound, LoAF must be observed with
  `durationThreshold: 16` (the 50 ms default hides everything), a `t0` initialised to
  Infinity (callbacks fire while the item-building loop yields), and a two-frame wait
  before disconnecting so the frame carrying the last chunk is recorded.

## 2026-12-03 — PLAN_EMBED E6: picks, spectra, settings, and the host docs

- `spectrumSelected` carries `nativeIds` parallel to `rows`; the id is `""` for a
  row the file gave no SIDS entry for. A parallel array keeps the message JSON-flat
  and the empty string is distinguishable from a real id (native IDs are never empty).
- `selectSpectrum` resolves the selector first (`ms2HasRow` / `ms2RowForNativeId`,
  a linear scan — the ID map is keyed the other way and this is a rare host message),
  then runs exactly today's `selectAnnotationSpectrum`, so a host-driven selection is
  a label click's MS2 behaviour (merge anchor, note, paint). It therefore *does*
  echo a `spectrumSelected` (the hook sits on `paintSelection`): 3.6 says the message
  fires when "the MS2 selection changed", and a host that just set the selection can
  ignore one echo, while a host driving from a list learns the final merged rows.
- `settings` validates values at the protocol boundary (`SETTING_TYPES` per key) and
  filters to present allow-list keys in the executor; unknown keys are refused with
  the key named, and a message with no allowed key answers an error rather than ok —
  a typo must not look applied. Applied values go through the ordinary `saveSettings`
  subscriber path (under the embed key set by `install()`), the same code the menu
  items use, so panel, canvas and persistence update together.
- `pointPicked` reuses the existing pick at the click site (E3's hook line): the
  clicked point equals the Cursor panel's hover pick (same `doPick`, same view); the
  click still also selects the nearest MS2 spectrum as standalone does.
- The C# WebView2 example is shown, not built (plan E6). Whether the virtual-host
  folder mapping answers Range with 206 is **not run** — no Windows machine; the docs
  say so and present the `WebResourceRequested` handler as the route to use until
  someone checks the mapping on Windows.
- e2e: "applied" for `settings` is observed through the canvas backing-store ratio
  (`resolution: "low"` is 0.6 px per CSS px, the default is 1) rather than pixels —
  cheap, exact and specific to the settings subscriber having run.

## 2026-12-03 — PLAN_EMBED closes at E6 (user decision)

- The user chose to close the plan at E6: E7 (Windows `lcms.exe` — needs a toolchain
  install here and a Windows machine for the byte-identical check) and E8 (build from
  a host stream — needs a design) are dropped, not deferred mid-plan. `PLAN_EMBED.md`
  moved to `plans/`, its PROGRESS sections to `archive/progress-10-embed.md`.

## 2026-12-05 — Embed: hover coordinates and a host 3D overlay (user request, no plan)

The user asked for three things the embedded viewer did not have: window setup and menu
removal (already covered by `config`, PLAN_EMBED 3.2/E3 — no new choice), mouse hover
coordinates back to the host, and receiving small chunks of 3D data (e.g. ion mobility)
that need no LOD conversion. Choices for the two new messages:

- `pointerMoved` (viewer -> host): `{x, y, mz, rt, intensity}`. x/y are canvas CSS
  pixels; mz/rt/intensity are the hover pick under the cursor (null where there is no
  data), so a host can sync a crosshair or a chromatogram marker without re-picking.
  The message fires from the render's pick block (same frame as the pick) and is gated
  at 50 ms with a trailer — the `viewChanged` pattern at a faster period, because hover
  is cursor tracking, not a view summary. `pointerleave` sends the null form once so a
  host highlight clears. Nothing fires during flight mode (no pick is computed there).
- `overlay3d` (host -> viewer): `{lines: [{points: [[mz, rt, height], ...], color?,
  width?}]}`. Each message replaces the whole overlay (an empty `lines` array clears
  it), so a host sends the full set or nothing. Bounds: 1000 lines, 50000 points in
  total — "a small chunk"; beyond that a named error, never a silent drop. `height`
  is the surface's world y (0 = the ground plane). Defaults: color "#e8590c", width 2.
- The overlay is drawn **as received** on a 2D canvas (`#overlay3d`, pointer-events
  none) above the WebGL canvas, through the same projector the annotation overlay uses
  (`makeProjector`). It never enters the tile/LOD pipeline — that is the "may
  optionally not need to be converted into different levels of detail" part: host data
  is small enough to draw directly, and the tile cache stays untouched. Points behind
  the camera break the polyline (the projector returns null there); a one-point line
  draws as a dot. No depth test against the surface: overlay data is annotation-like,
  not terrain, and drawing it on top is what a host expects from "draw my data".

## 2026-12-09 — Embed: host colours and host fragment ions; ion-coloured peaks (user request, no plan)

the host application's developer asked for MS2 peaks coloured by fragment annotation (b/y). The
user chose three changes:

- **Matched peaks take their ion's colour** (all builds, not only embedded): a peak an
  ion explains is drawn in that ion's label colour (`b` blue, `y` red, `a` green, other
  grey); unmatched peaks stay faint in the spectrum colour. Profile spectra are one
  polyline and are not recoloured (as before: they are not dimmed either).
- **`ions {annId, ions: [{mz, name, color?, labelColor?}]}`**: the host's own fragment
  ions for one identification (the host application calculates them per selected PSM with its own
  fragment model, so it sends them on selection rather than with the bulk `annotations`
  list). They become `Annotation.hostIons` and take precedence in `ionsForAnnotation`
  over stored and calculated ions; no a-ion filter and no 3.5 mass check (the host made
  them). Each is an ion of type "other" with charge 1, so its `name` is shown exactly as
  sent. The viewer still matches them to the shown peaks by m/z within the fragment
  tolerance rather than taking peak indices: the pane can show a merged spectrum or a
  different spectrum of the same precursor, and the host's peak list need not be the
  `.lcms` one. Label text: `labelColor`, else `color`, else grey. Empty list = back to
  the viewer's ions. At most 5000 ions per message (my bound). The pane line says
  "ions from the host".
- **Per-annotation `color` and `labelColor`** (`#rrggbb`): `color` is the 3D label's dot,
  stem and border plus a 3 px stripe on the panel row; `labelColor` the 3D label text.
  They do not touch the MS2 pane (peak colours come from the ions). Bad values skip the
  item with a named reason.
- `ionsForAnnotation` now returns `source: "host" | "file" | "calculated"` in place of
  the `fromFile` flag.
- Amended 2026-12-11 (user): the default ion colours take the host application's hues
  (the host application `DefaultIonColorProvider`: b Blue, y Red, a LightBlue, unassigned LightGray),
  softened at the user's request: b `#1d4ed8`, y `#e03131`, a `#4dabf7` with label text
  `#1c7ed6` (LightBlue text is unreadable on the light-grey pane), other `#868e96`. In a
  labelled spectrum unmatched peaks are the ink colour at 40 % (the host application's grey, and
  it follows a dark background), and matched peaks are drawn last so no neighbour covers
  them. The pane background is unchanged (it follows the 3D view's background).

## 2026-12-12 — PLAN_MOBILITY I3: `lcms-tims` crate and Bruker `.d` conversion (plan 0.2 / 0.3)

- **Native-only `crates/lcms-tims` crate:** all `timsrust` (`=0.6.8`) usage is isolated in
  `crates/lcms-tims`, which only `lcms-cli` depends on. `lcms-core` and `lcms-wasm` have
  zero dependency on `timsrust` (`cargo tree -p lcms-wasm | grep -c timsrust` = 0) and
  continue to build unchanged for `wasm32-unknown-unknown`. `TimsSource` is `Send`, so
  `lcms build` wraps it in `ThreadedSource::spawn` like the mzML and scan-stream readers.
- **Summed MS1 spectra use spectrum mode `Profile`:** summing detector counts per TOF bin
  across a frame's mobility scans leaves adjacent TOF bins across each chromatographic peak,
  so marking summed MS1 scans `SpectrumMode::Profile` joins adjacent bins into continuous peak
  profiles rather than isolated centroid spikes.
- **`timsrust` default m/z and 1/K0 conversions:** `lcms-tims` uses `timsrust`'s built-in TDF
  `mz_converter` (recovered and verified as `(intercept + slope * tof)^2` to within 1e-12
  relative error) and `im_converter` without adding `timsrust-calibration`. On the measured
  run (`PXD029836 / …_1418.d`), `timsrust`'s default m/z is closer to 3,000 DIA-NN-identified
  theoretical precursor m/z values (median +8.4 ppm vs −17.9 ppm with `timsrust-calibration`),
  while its default 1/K0 sits ~0.026 low (median −0.026 vs DIA-NN's IM, ~2.6 % of the
  0.6–1.6 range). Keeping the single approved dependency avoids extra dependencies and keeps
  the closer m/z; the 1/K0 offset is documented for users.
- **`format::compress` pinned directly to `miniz_oxide` (user decision, 2026-12-12):**
  `timsrust = "=0.6.8"` pulls in `filemanager` → `parquet 57` with default features, which
  enables `flate2/zlib-rs` across the Cargo workspace and would switch `flate2::write::ZlibEncoder`
  away from `miniz_oxide` in native `--workspace` / `lcms-cli` builds while `lcms-wasm` kept
  `miniz_oxide`. Calling `miniz_oxide` directly in `format::compress` (approved in `PLAN.md`
  Part B2) preserves bit-identical deflate payloads across native CLI, WASM, and the C2
  baseline fixture.

## 2026-12-12 — PLAN_MOBILITY I5: mobility split view defaults and shortcut (plan 0.2)

- **Mobility view defaults and `i` shortcut:** the split view defaults to shown (`true`) when
  a `.lcms` file with mobility sections is opened in standalone mode, placed on the `right`
  at `50 %` of `#views`' width (`mobilityFrac = 0.5`, clamped to `0.15 .. 0.85`), summing `1`
  MS1 frame and `4` mobility scans per slab with neighbour prefetch `on` (`±1` frame). Pressing
  `i` (without modifiers and outside text inputs or flight mode) toggles `mobilityView`.

## 2026-12-12 — PLAN_MOBILITY I6: mobility 3D view following the main view (plan 0.2)

- **Followed frame = MS1 scan nearest `state.target.rt`:** on every render while the mobility
  view is shown, `framesFor(scans.rt, recordOfScan, state.target.rt, settings().mobilityFrames)`
  selects the `1`/`3`/`5`/`9` MS1 frames with mobility records centred on the main camera's
  orbit target RT (screen centre). At most one `view` request is in flight to
  `mobilityWorker.ts` at a time; newer changes replace a single queued slot and the previous
  GPU buffer continues drawing until the reply lands so the view never blanks while panning.
- **Hover read-out m/z tolerance matches drawn thin-peak shoulders:** `nearestPoint` uses
  `mzTol = max(3 × 2·sqrt(mz)·slope, minShoulderMz)` where `minShoulderMz` is the ground
  half-width of `THIN_PEAK_CONFIG.minShoulderPx` (`1.5` CSS px). At deep zoom `3` TOF bin
  widths dominates; at full-frame zoom (`~1.25–2.5 Da/px`) a peak's `1.5 px` drawn shoulder is
  wider than `3` TOF bins (`~0.013 Da`), so hovering any pixel visibly covered by a peak on
  `#mobgl` finds it while empty background outside the shoulder clears `#mobreadout`.
- **Secondary camera input isolation:** `attachCameraInput` gained optional `keyboard` and
  `dragModeButton` flags (both default `true`), set `false` on `#mobgl` so window arrow/W/S
  shortcuts drive only the main view and `#drag-mode` is not duplicated over `#mobtitle`.
- **Lazy, signature-cached `nonBackgroundFrac` on `window.lcmsMobility()`:** `nonBackgroundFrac`
  is exposed as an enumerable getter cached by the mobility render signature, so `waitForFunction`
  polls checking `pending`/`scanIds` on 250k-point real timsTOF frames do not stall software
  rendering with repeated `gl.readPixels` passes while `page.evaluate(() => window.lcmsMobility())`
  still serializes the exact pixel fraction.

## 2026-12-14 — mobility viewer options, View menu, magnify lens, converter releases (user requests, no plan)

- **Smooth surface** (per window, off by default): no wireframe in that window, and normals
  averaged between neighbouring faces: both directions on grid tiles (a connected height
  map), along m/z only on exact peaks (each scan is its own step in time, so the faces
  between scans stay flat). My choice: the steps are not smoothed, because they are not
  connected faces.
- **Noise floor** (per window, off by default): heights and colours use
  `max(0, intensity - floor)` in the shader (`uFloor`), and the CPU height twin
  (`pick/surface.ts`) does the same so the cursor stays on the drawn surface. Subtracting,
  not hiding, so peaks keep their shape. Zoomed-out tiles hold each cell's largest value,
  so the same floor removes less there (documented).
- **m/z binning for the mobility view:** measured on the dia run, neighbouring points in one
  mobility scan are almost never in adjacent TOF bins (frame 1600: 0.0 % of gaps are 1 bin,
  77 % are > 50), so the joins between points are correct and the spikes are the data.
  Summing 1/2/4/8/16/32 TOF bins (drawn at the bin centre) is the m/z counterpart of scans
  per slab; the join distance and hover tolerance scale with the bin size.
- **View menu** (user agreed the layout): Show, Main view, Ion mobility view, MS2 spectrum
  pane, Both views; "View controls" removed. The mobility view has its own m/z, 1/K0 and
  intensity stretches.
- **Magnify lens** (`app/magnify.ts`, `WARP_FN`), the user's "accordion" idea as an
  alternative to the split view. Choices made: the warp is piecewise linear in world z
  (stretch M inside a window centred on the screen centre, shift beyond it); inside the
  lens the summed tiles are hidden and each frame's slabs are laid across that frame's own
  time interval with 1/K0 increasing with time; a frame splits into about M slabs (at least
  2, never finer than Scans per slab) so a slab stays about one unstretched frame wide;
  heights are normalised per frame (tallest slab = the frame's tallest summed point; the
  user asked for heights similar to the summed peaks); a warm colour map and alternating
  purple ground strips mark the lens data; panning along time is divided by the stretch.
  Not yet placed through the lens: time-axis numbers and annotations (hidden while open),
  the cursor's retention time.
- **Converter release track** (user request): tags `lcms-v<version>`, built by
  `scripts/make-converter-release.sh` (Windows x64 zip, static Linux x64 tarball, README,
  LICENSE, third-party licence notices from `scripts/third_party_licenses.py`). All 259
  third-party crates declare permissive licences. The static Linux build needs musl-gcc
  (C code in timsrust's dependencies).
