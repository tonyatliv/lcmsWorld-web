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
