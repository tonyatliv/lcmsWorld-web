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
