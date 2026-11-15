# lcmsWorld Web — fix plan 2 (stages G0–G4)

Written 2026-11-15 after the user tested the result of `PLAN_FINISH.md` on
`datasetB_noncent.mzML` (538 million points, 21,814 scans, profile). Two
problems make it unusable. This file takes priority over `PLAN_FINISH.md` and `PLAN.md`
where they disagree. The rules of `PLAN_FINISH.md` Part 1 (including "Autonomous run")
still apply.

**How to use this plan.** Every step says which file to change and what to write. You do
not need to read the C++ source or design anything. Where a whole file is supplied in the
`fix2/` folder, copy it exactly; those files have been run and their tests pass. Where a
code block is given, use it as written and only adapt names that differ in the file you are
editing. If a step cannot be done as written, stop that stage and record why in
`PROGRESS.md`; do not improvise a different design.

Files supplied in `fix2/` (repository root):

| File | Copy to | What it is |
|---|---|---|
| `fix2/Selector.ts` | `viewer/src/tiles/Selector.ts` | New tile selector (G1) |
| `fix2/selector.test.ts` | `viewer/tests/selector.test.ts` | Its tests, 7 tests (G1) |
| `fix2/selstats.ts` | `viewer/scripts/selstats.ts` | Prints what the selector wants for a real file (G1) |
| `fix2/exactShape.ts` | `viewer/src/render/exactShape.ts` | New shape rule (G2) |
| `fix2/exactShape.test.ts` | `viewer/tests/exactShape.test.ts` | Its tests, 11 tests (G2) |
| `fix2/exact.vert.txt` | pasted into `ExactRenderer.ts` | New vertex shader source (G2) |

Already in place: `viewer/src/render/rampData.ts` (the colour table for G3).

---

## Part 1 — What is wrong (background; no action needed)

### P1. Level of detail thrashes on large files

Measured on `testdata/out/datasetB_noncent.lcms` by running the old selector with every tile
assumed loaded (1600×900, detail 5). Cache limits are 2,048 grid tiles and 256 MB of exact
tiles.

| Camera distance | Old selector wants to draw |
|---|---|
| 3 (opening view) | 1,241 grid + 199 exact tiles |
| 1.5 | 5,866 grid + 7,018 exact (596 MB) |
| 1 | 9,348 grid + 7,763 exact (716 MB) |
| 0.5 | 4,594 grid + 19,538 exact (888 MB) |

From a distance of about 1.5 the wanted set cannot fit, so tiles are loaded, evicted,
wanted again and reloaded without end. Causes: (1) a tile's size was measured as the larger
of its on-screen width and height, but tiles here are long and thin, so thin tiles counted
as large; (2) a tile's children were drawn only when all were loaded, including off-screen
ones, which are evicted first and then requested again; (3) the selector had no limit.

The new selector (`fix2/Selector.ts`) on the same file needs at most 1,444 grid tiles and
138 MB, settles, and then makes no further requests or evictions.

### P2. Peaks are not solid at the highest detail

1. Points were joined only when closer than one file-wide threshold (5 × the median
   spacing). Spacing grows with m/z on this instrument, so at high m/z neighbours were not
   joined and were drawn as separate thin spikes with gaps. The original program joins
   every neighbouring pair.
2. The last point of a scan in one tile was never joined to the first point of that scan in
   the next tile, leaving a slit at every tile boundary.
3. A "near-camera dither" added in stage F10 discards the upper part of tall peaks at deep
   zoom through a 4×4 pattern, which looks like a grid.
4. The ground plane used a tint of the background colour and the colour ramp started dark
   navy, so every low area stood out. In the original, entry 0 of the colour map is used for
   both the plane and zero-height surfaces, and the sky is a separate colour.

---

## Part 2 — Rules being implemented (reference)

### E1. Level of detail

- Size of a grid tile = mean on-screen size of one of its cells:
  `sqrt(widthPx × heightPx / (gridW × gridH))`.
- Refine (replace by children) when that is above `16.5 / detail` pixels. A tile refined in
  the previous frame stays refined down to 0.8 × that.
- A child that is loaded is drawn. A child that is not loaded is requested, and its area is
  drawn from the nearest loaded ancestor, clipped to the child's rectangle.
- Off-screen children are never requested.
- The selector stops refining when the tiles it depends on would exceed 70 % of either
  cache limit.
- A tile used in the last 30 frames is never evicted.

### E2. Exact-level shape

- Every point A is joined to the next point B of the same scan: a block from `A.mz` to
  `B.mz`, top edge from A's height to B's height, from the scan's `rt` to its `rt_end`.
- Exception: if `B.mz − A.mz` is greater than the "zero gap" Z (a view setting, default
  0.5 m/z; 0 means "never"), the pair is not joined; A gets a falling shoulder to zero and B
  a rising shoulder from zero, each `min(gap / 2, 0.05)` m/z wide.
- Each scan in an exact tile also carries a **ghost point**: the next point of that scan
  beyond the tile. The last real point joins to it by the same rule. A ghost is never drawn
  as a point of its own, never picked, never reported.

### E3. File format addition: ghost points

Exact tile payload, after the existing `f32 intensity[n_points]`: zero padding to a multiple
of 8 bytes, then `f64 ghost_mz[n_scans]`, then `f32 ghost_intensity[n_scans]`. `ghost_mz` is
NaN (and `ghost_intensity` 0) for a scan with no further point. A payload that ends right
after `intensity` is the old format (no ghosts) and must still be readable. Nothing else in
the file changes; no META key is added.

### E4. Colours

Colour ramp = `rampData.ts` (512 entries; entry 0 is the base colour `#94a5bc`). The ground
plane is drawn in entry 0. The sky is `settings.background`.

---

## Part 3 — Stages

### G0 — Clean starting point ★

1. Run the standing checks (`PLAN_FINISH.md` Part 1 rule 4), using `npm run e2e:fast`.
2. If they pass: `git add -A` then `git commit -m "F12 (as left) + fix plan 2 files"`.
3. If they fail: fix what is failing. If a failure belongs to unfinished F12 work and cannot
   be fixed in three attempts, `git stash -u`, note the stash name in `PROGRESS.md`, check
   the checks pass, then `git stash pop` only the files `PLAN_FIX2.md`, `AGENTS.md`, `fix2/`
   and `viewer/src/render/rampData.ts` back (`git checkout stash@{0} -- <path>`), and commit.

Done when: standing checks pass on a clean committed tree that contains `PLAN_FIX2.md`,
`fix2/` and `viewer/src/render/rampData.ts`.

---

### G1 — Level-of-detail selection and cache ★★★

#### Step 1. Install the supplied files

```bash
cp fix2/Selector.ts      viewer/src/tiles/Selector.ts
cp fix2/selector.test.ts viewer/tests/selector.test.ts
mkdir -p viewer/scripts && cp fix2/selstats.ts viewer/scripts/selstats.ts
```

Do not edit `Selector.ts`. The old `selector.test.ts` tested functions that no longer exist
(`groundPx`, the old `select`); replacing it is intended. Say so in `PROGRESS.md`.

New API you will use from `Selector.ts`:

```ts
select(input: SelectInput): Selection
// SelectInput = { tidx, transform, target, vp, viewW, viewH, detail, maxHeight, isResident,
//                 prevRefined: Set<number>, budgets: { gridLayers: number; exactBytes: number } }
// Selection   = { draw: DrawItem[]; want: Wanted[]; refined: Set<number>; used: number[] }
// DrawItem    = { idx: number; clip: [x0, x1, z0, z1] | null }   // world rectangle, or whole tile
```

#### Step 2. `viewer/src/tiles/Cache.ts`

1. Rename the field `lastDrawnFrame` to `lastUsedFrame` everywhere in the file (interface
   `CacheEntry`, `insert`, `evict`).
2. Rename the method `markDrawn` to `markUsed`.
3. Add above the class: `export const KEEP_FRAMES = 30;`
4. In `evict`, replace the candidate filter line
   `e.lastDrawnFrame < this.frame - 1,` with `e.lastUsedFrame < this.frame - KEEP_FRAMES,`
   and sort by `lastUsedFrame`.
5. Update the comment on `evict` to say "used within the last 30 frames".

#### Step 3. `viewer/src/render/GridRenderer.ts` — clip rectangle

1. In `FRAG_SRC`, add two uniforms and a discard as the first statement of `main`:
   ```glsl
   uniform vec4 uClip;      // world x0, x1, z0, z1
   uniform float uUseClip;  // 1 = discard outside uClip
   ```
   ```glsl
   if (uUseClip > 0.5 && (vWorld.x < uClip.x || vWorld.x > uClip.y || vWorld.z < uClip.z || vWorld.z > uClip.w)) discard;
   ```
2. Add `"uClip"` and `"uUseClip"` to the list of uniform names looked up in the constructor.
3. Add a last parameter `clip: [number, number, number, number] | null` to both `draw(...)`
   and `drawLine(...)`. In both, before the draw call:
   ```ts
   gl.uniform1f(this.u.uUseClip, clip ? 1 : 0);
   if (clip) gl.uniform4f(this.u.uClip, clip[0], clip[1], clip[2], clip[3]);
   ```

#### Step 4. `viewer/src/main.ts`

1. Imports: `import { select, type DrawItem } from "./tiles/Selector.ts";`
2. In the `state` object add:
   ```ts
   prevRefined: new Set<number>(),
   drawItems: [] as DrawItem[],
   evictions: 0,
   installs: 0,
   ```
3. In `render()`, in the block that starts with the comment
   `// streaming pipeline: select -> evict -> load -> draw (S9)`, replace the `select({...})`
   call, the `markDrawn` loop and the `evict` call with:
   ```ts
   const sel = select({
     tidx: state.file.tidx,
     transform: t,
     target: state.target,
     vp,
     viewW: canvas.clientWidth,
     viewH: canvas.clientHeight,
     detail: state.detail,
     maxHeight,
     isResident: (idx) => state.cache!.has(idx),
     prevRefined: state.prevRefined,
     budgets: {
       gridLayers: state.cache.budgets.maxGridLayers,
       exactBytes: state.cache.budgets.maxExactBytes,
     },
   });
   state.prevRefined = sel.refined;
   for (const idx of sel.used) state.cache.markUsed(idx);
   let evicted = 0;
   state.cache.evict(isRoot, (e) => {
     evicted++;
     state.evictions++;
     freedGpu(e);
   });
   ```
   In the frame-log block just below, `sel.draw` is now a list of objects: change
   `for (const idx of sel.draw)` to `for (const { idx } of sel.draw)`.
   Replace `state.lastDraw = sel.draw;` with:
   ```ts
   state.drawItems = sel.draw;
   state.lastDraw = [...new Set(sel.draw.map((d) => d.idx))]; // unique tile indices, used by picking
   ```
4. `drawGrid`: change the loop header `for (const idx of state.lastDraw) {` to
   `for (const { idx, clip } of state.drawItems) {` and pass `clip` as the new last argument
   of `state.grid!.draw(...)`. Exact tiles ignore `clip` (it is always null for them).
5. `drawWire`: same loop change; pass `clip` as the new last argument of
   `state.grid.drawLine(...)`.
6. `installTile`, exact branch: replace its body with
   ```ts
   const bytes = reply.instances!.byteLength;
   if (state.cache.exactBytes + bytes > state.cache.budgets.maxExactBytes) {
     state.cache.evict(isRoot, (e) => { state.evictions++; freedGpu(e); }, { exactBytes: bytes });
     if (state.cache.exactBytes + bytes > state.cache.budgets.maxExactBytes) {
       state.loader?.markFailed(idx);
       return;
     }
   }
   const buffers = state.exact ? state.exact.createTileBuffers(reply.instances!) : null;
   state.cache.insert({ ...base, kind: "exact", gpuLayer: null, gpuBuf: buffers });
   state.installs++;
   ```
   In the grid branch, add `state.installs++;` after `state.cache.insert(...)`, and make its
   existing `evict` callback also do `state.evictions++`.
7. Wherever a file is opened or swapped (`showFile`, `swapFile`, and the close-file
   function that sets `state.lastDraw = []`), add
   `state.prevRefined = new Set(); state.drawItems = [];`
8. `window.lcmsStats`: add `evictions: state.evictions`, `installs: state.installs`,
   `drawTiles: state.drawItems.length` (and to its type declaration).
9. Remove any remaining use of `groundPx` (`grep -rn "groundPx" viewer/`).

#### Step 5. `viewer/src/tiles/Loader.ts` — do not cancel on a brief absence

1. Add `misses: number;` to the `Inflight` interface; set `misses: 0` where an `Inflight`
   object is created in `pump()`.
2. In `sync()`, replace the loop that cancels in-flight requests with:
   ```ts
   for (const fly of [...this.inflight.values()]) {
     if (wantedIds.has(fly.idx) || this.isRoot(fly.idx)) {
       fly.misses = 0;
     } else if (++fly.misses >= 10 && !fly.cancelled) {
       this.cancel(fly);
     }
   }
   ```

#### Step 6. Tests

1. `viewer/tests/cache.test.ts`: update for the renames and for the 30-frame rule. Keep
   every existing case; where a case relied on "drawn this or last frame", advance the
   frame counter by 31 instead of 2. Add one case: a tile marked used 10 frames ago is not
   evicted; the same tile 31 frames later is.
2. Other tests or e2e specs that call `select`, `markDrawn`, `lastDrawnFrame`, or assume a
   specific number of drawn tiles: update the calls. If a draw-count expectation changes,
   keep the assertion's meaning (for example "more tiles after zooming in") and record the
   old and new numbers in `PROGRESS.md`.
3. New e2e `viewer/e2e/g1.spec.ts`, tagged `@slow`, skipped when
   `testdata/out/datasetB_noncent.lcms` does not exist: serve the file with the range server
   used by `s14.spec.ts`; open it; for each camera distance in `[1, 0.4, 0.1]` set
   `lcmsState.camera.setDistance(d)`, request a render, wait until
   `lcmsStats().inFlight + lcmsStats().queued === 0` (timeout 60 s), record
   `lcmsStats().evictions` and `.installs`, wait 5 s, and assert both are unchanged.
4. Run `cd viewer && node scripts/selstats.ts ../testdata/out/datasetB_noncent.lcms` when the
   file exists. Every line must end in `ok`. Paste the output into `PROGRESS.md`.

Done when: `npm test` passes including the 7 selector tests; standing checks pass;
`selstats` prints `ok` on every line (or "not run: file absent"); **(Windows browser)** the
large file settles within a few seconds at any zoom and then stays still.

---

### G2 — Solid peaks: join every point, ghost points at tile boundaries ★★★

#### Step 1. Rust — `crates/lcms-core/src/format.rs`

1. Add two fields to `pub struct ExactTile`:
   ```rust
   /// E3: per scan, the next point of that scan beyond this tile (NaN m/z = none).
   /// Both empty = old format without ghosts; otherwise both have `scans.len()` entries.
   pub ghost_mz: Vec<f64>,
   pub ghost_intensity: Vec<f32>,
   ```
2. In `encode`, after the loop that writes `self.intensity`, add:
   ```rust
   if !self.ghost_mz.is_empty() {
       debug_assert_eq!(self.ghost_mz.len(), self.scans.len());
       debug_assert_eq!(self.ghost_intensity.len(), self.scans.len());
       let end = b.len();
       b.resize(end.div_ceil(8) * 8, 0);
       for v in &self.ghost_mz {
           b.extend_from_slice(&v.to_le_bytes());
       }
       for v in &self.ghost_intensity {
           b.extend_from_slice(&v.to_le_bytes());
       }
   }
   ```
3. In `decode`, replace the block `if c.remaining() != 0 { return Err(... "exact tile
   trailing bytes" ...) }` and the final `Ok(ExactTile { ... })` with:
   ```rust
   let mut ghost_mz = Vec::new();
   let mut ghost_intensity = Vec::new();
   if c.remaining() != 0 {
       let target = c.pos.div_ceil(8) * 8;
       while c.pos < target {
           if c.u8("exact ghost padding")? != 0 {
               return Err(FormatError::CountMismatch {
                   what: "exact ghost padding",
                   declared: 0,
                   actual: 1,
               });
           }
       }
       ghost_mz = (0..n_scans as usize)
           .map(|_| c.f64("exact ghost mz"))
           .collect::<Result<Vec<_>, _>>()?;
       ghost_intensity = (0..n_scans as usize)
           .map(|_| c.f32("exact ghost intensity"))
           .collect::<Result<Vec<_>, _>>()?;
       if c.remaining() != 0 {
           return Err(FormatError::CountMismatch {
               what: "exact tile trailing bytes",
               declared: 0,
               actual: c.remaining() as u64,
           });
       }
   }
   Ok(ExactTile {
       scans,
       mz,
       intensity,
       ghost_mz,
       ghost_intensity,
   })
   ```
4. Every other place that builds an `ExactTile { ... }` literal (the compiler lists them)
   gets `ghost_mz: Vec::new(), ghost_intensity: Vec::new(),` unless stated below.
5. Tests in `format.rs`: add a round-trip test with ghosts (3 scans, ghost m/z
   `[101.5, f64::NAN, 300.25]`; compare with `to_bits()` because NaN != NaN); a test that
   an old-format payload (encode with empty ghost vectors) decodes with empty ghost vectors;
   a test that one extra trailing byte after the ghost arrays is an error.

#### Step 2. Rust — `crates/lcms-core/src/builder.rs`, function `write_exact`

Replace the loop and the tile construction with:

```rust
let mut scans = Vec::new();
let mut mz = Vec::new();
let mut intensity = Vec::new();
let mut ghost_mz = Vec::new();
let mut ghost_intensity = Vec::new();
for (i, (a, b)) in ranges.iter().enumerate() {
    if a == b {
        continue;
    }
    scans.push(ExactScan {
        scan_id: base + (s0 + i) as u32,
        point_offset: mz.len() as u32,
        point_count: (b - a) as u32,
    });
    let ss = &strip[s0 + i];
    mz.extend_from_slice(&ss.mz[*a..*b]);
    intensity.extend_from_slice(&ss.intensity[*a..*b]);
    // E3 ghost: the next point of this scan beyond the tile, if any
    if *b < ss.mz.len() {
        ghost_mz.push(ss.mz[*b]);
        ghost_intensity.push(ss.intensity[*b]);
    } else {
        ghost_mz.push(f64::NAN);
        ghost_intensity.push(0.0);
    }
}
let tile = ExactTile {
    scans,
    mz,
    intensity,
    ghost_mz,
    ghost_intensity,
};
```

Leave the rest of the function unchanged (the bounding box and `n_points` use real points
only).

New builder test `ghosts_are_the_next_point_of_the_scan`: build a synthetic file with small
`leaf_max_points` (use the options of an existing builder test that produces many exact
tiles). Decode every exact tile. For each scan id, collect all `(mz, intensity)` pairs from
all exact tiles and sort by m/z. Then for every exact tile and every scan in it: let `last`
be the m/z of that scan's last point in the tile; the expected ghost is the first collected
pair of that scan with m/z greater than `last`; assert the tile's ghost equals it (m/z and
intensity), or that the ghost m/z is NaN when there is none. Also assert at least one
non-NaN ghost exists in the file.

`verify.rs` needs no change (fidelity reads only real points). In `lcms-cli` `dump-tile`,
print one extra line per scan: `ghost <mz> <intensity>` or `ghost none`.

Run `cargo test --workspace`. Tests that compare a built file against stored bytes or
sizes will change because payloads are longer; update the stored values and list each in
`PROGRESS.md`.

#### Step 3. TypeScript — `viewer/src/format/payloads.ts`

1. `ExactTile` gains `ghostMz: Float64Array | null; ghostIntensity: Float32Array | null;`
2. In `decodeExactTile`, replace the length check and the return with:
   ```ts
   const need = dataStart + 8 * nPoints + 4 * nPoints;
   const ghostStart = Math.ceil(need / 8) * 8;
   const needGhost = ghostStart + 12 * nScans;
   if (payload.byteLength !== need && payload.byteLength !== needGhost) {
     throw new FormatError(`exact: ${payload.byteLength} bytes, expected ${need} or ${needGhost}`);
   }
   ```
   (keep the existing code that reads `mz` and `intensity`), then:
   ```ts
   let ghostMz: Float64Array | null = null;
   let ghostIntensity: Float32Array | null = null;
   if (payload.byteLength === needGhost && nScans > 0) {
     ghostMz = new Float64Array(nScans);
     ghostIntensity = new Float32Array(nScans);
     for (let i = 0; i < nScans; i++) ghostMz[i] = v.getFloat64(ghostStart + 8 * i, true);
     const gi = ghostStart + 8 * nScans;
     for (let i = 0; i < nScans; i++) ghostIntensity[i] = v.getFloat32(gi + 4 * i, true);
   }
   return { scans, mz, intensity, ghostMz, ghostIntensity };
   ```
3. `viewer/tests/format.test.ts`: add a hand-built payload with ghosts (2 scans) and check
   the decoded ghost arrays; keep the existing old-format test.

#### Step 4. TypeScript — `viewer/src/workers/tileWorker.ts`

1. `FetchOk` gains:
   ```ts
   ghostMz?: Float64Array;    // exact: per scan slot, NaN = none
   ghostInten?: Float32Array; // exact: per scan slot
   instOff?: Int32Array;      // exact: record index in `instances` of each scan's first point
   hasGhosts?: boolean;       // exact: the tile payload carried ghost arrays
   ```
2. Replace the code from `const n = e.mz.length;` down to the lines that write the trailing
   dummy with:
   ```ts
   const n = e.mz.length;
   const nScans = e.scans.length;
   const hasGhosts = e.ghostMz !== null;
   const ghostMz = new Float64Array(nScans).fill(NaN);
   const ghostInten = new Float32Array(nScans);
   let nGhost = 0;
   for (let s = 0; s < nScans; s++) {
     if (e.ghostMz && !Number.isNaN(e.ghostMz[s])) {
       ghostMz[s] = e.ghostMz[s];
       ghostInten[s] = e.ghostIntensity![s];
       nGhost++;
     }
   }
   // Records: [dummy, scan 0 points, scan 0 ghost?, scan 1 points, scan 1 ghost?, ..., dummy].
   // Each record is (dmz, intensity, rt0, rt1). Dummy: rt0 = rt1 = -1.
   // Ghost: same rt0/rt1 as its scan, intensity stored as -(I + 1) so the shader can tell.
   const inst = new Float32Array((n + nGhost + 2) * 4);
   inst[2] = -1;
   inst[3] = -1;
   const instOff = new Int32Array(nScans);
   let r = 1; // next record index
   for (let s = 0; s < nScans; s++) {
     const sc = e.scans[s];
     const k = scanSlot(sc.scanId);
     if (k < 0) throw new Error(`exact tile: scan ${sc.scanId} not in SCAN section`);
     const t0 = rtStart[k] - req.rtMin;
     const t1 = rtEnd[k] - req.rtMin;
     instOff[s] = r;
     for (let p = sc.pointOffset; p < sc.pointOffset + sc.pointCount; p++) {
       inst[r * 4 + 0] = e.mz[p] - req.mzMin;
       inst[r * 4 + 1] = e.intensity[p];
       inst[r * 4 + 2] = t0;
       inst[r * 4 + 3] = t1;
       r++;
     }
     if (!Number.isNaN(ghostMz[s])) {
       inst[r * 4 + 0] = ghostMz[s] - req.mzMin;
       inst[r * 4 + 1] = -(ghostInten[s] + 1);
       inst[r * 4 + 2] = t0;
       inst[r * 4 + 3] = t1;
       r++;
     }
   }
   inst[r * 4 + 2] = -1;
   inst[r * 4 + 3] = -1;
   ```
3. Add `ghostMz, ghostInten, instOff, hasGhosts` to the returned object, and add
   `"ghostMz", "ghostInten", "instOff"` to the list of keys whose buffers are transferred.
4. `ExactRenderer.createTileBuffers` already computes the instance count as
   `instances.length / 4 - 2`; that stays correct.

#### Step 5. TypeScript — shape rule and shader

1. ```bash
   cp fix2/exactShape.ts      viewer/src/render/exactShape.ts
   cp fix2/exactShape.test.ts viewer/tests/exactShape.test.ts
   ```
   Do not edit `exactShape.ts`. The old tests tested the old rule; replacing them is
   intended.
2. `viewer/src/render/ExactRenderer.ts`:
   - Replace the whole contents of the `VERT_SRC` template string (between the backticks)
     with the contents of `fix2/exact.vert.txt`. The line `${HEIGHT_FN}` inside it must stay
     as written (it is a template placeholder).
   - In the list of uniform names, remove `"uProfile"`, `"uJoinGap"`, `"uShoulder"`; add
     `"uZeroGap"`, `"uHasGhosts"`.
   - Change the `opts` parameter type in `draw`, `drawLines` and `uniforms` to
     `{ zeroGap: number; hasGhosts: boolean; pxScale: number; minWidthOff?: boolean }`.
   - In `uniforms`, replace the three lines that set `uProfile`, `uJoinGap`, `uShoulder` with
     ```ts
     gl.uniform1f(u.uZeroGap, opts.zeroGap);
     gl.uniform1f(u.uHasGhosts, opts.hasGhosts ? 1 : 0);
     ```
   - Update the comment at the top of the file to describe revision 2.
3. `viewer/src/main.ts`:
   - `state.ui` gains `zeroGap: 0.5`. `resetView()` sets `state.ui.zeroGap = 0.5`. Add
     `state.ui.zeroGap` to the array that builds `sig` (the view signature) in `render()`.
   - In `drawGrid` and `drawWire`, replace the option object passed to `state.exact.draw` /
     `drawLines` with
     `{ zeroGap: state.ui.zeroGap, hasGhosts: entry.cpu?.hasGhosts ?? false, pxScale, minWidthOff: state.minWidthOff }`
     (omit `minWidthOff` in `drawWire` if it was not there). Delete the now-unused
     `const profile = ...` lines and the `CENTROID_SHOULDER_MZ` import.
   - `pickSurfaceCtx`: add `zeroGap: state.ui.zeroGap` to the returned object.
   - `window.lcmsWireProbe`: delete the lines `const profile...`, `const joinGap...` and the
     `if (joinGap > 0) {` wrapper (keep its body). Read `const instOff = cpu?.instOff;` and
     skip the tile if it is missing. Replace
     `if (!(b > a && b - a <= joinGap * 1.5)) continue;` with
     `if (!(b > a && (state.ui.zeroGap <= 0 || b - a <= state.ui.zeroGap))) continue;`.
     Replace `const pa = (off + i + 1) * 4;` with `const pa = (instOff[s] + i) * 4;` and
     `const pb = (off + i + 2) * 4;` with `const pb = pa + 4;`.
4. `viewer/src/ui/store.ts`: add `zeroGap: number;` to `SavedView["ui"]`. No migration is
   needed: `Object.assign(state.ui, saved.ui)` leaves the default when an old saved view
   lacks the field.
5. `viewer/src/ui/controls.ts`: after the "max peak height" slider add
   ```ts
   addSlider("zero gap (m/z)", 0, 5, 0.05, () => v.zeroGap, (x) => (v.zeroGap = x), (x) => (x === 0 ? "off" : x.toFixed(2)));
   ```
6. `viewer/src/pick/surface.ts`:
   - `SurfaceCtx` gains `zeroGap: number;`.
   - Change the import from `exactShape.ts` to `import { pieceAt, type ShapeParams } from "../render/exactShape.ts";`
   - In the exact branch of `heightAt`, replace everything from the comment
     `// D1/F7: the drawn shape` to the end of the function with:
     ```ts
     // E2: the drawn shape, via the shared reference implementation.
     const ghostMzArr = entry.cpu?.ghostMz;
     const ghostIntenArr = entry.cpu?.ghostInten;
     const ghostMz = ghostMzArr ? ghostMzArr[slot] : NaN;
     const ghostRaw = ghostIntenArr && !Number.isNaN(ghostMz) ? ghostIntenArr[slot] : 0;
     const params: ShapeParams = {
       zeroGap: ctx.zeroGap,
       minHalfWidthMz: ctx.stickHalfMz,
       hasGhosts: entry.cpu?.hasGhosts ?? false,
     };
     const found = pieceAt(mzs, off, count, ghostMz, mz, params);
     if (!found) return { y: 0, raw: 0, tileIdx: idx, kind: "exact" };
     const { i, pc } = found;
     const f = pc.x1 > pc.x0 ? (mz - pc.x0) / (pc.x1 - pc.x0) : 0;
     const nextRaw = i + 1 < count ? intens[off + i + 1] : ghostRaw;
     const rawAt = (code: 0 | 1 | 2): number => (code === 0 ? 0 : code === 1 ? intens[off + i] : nextRaw);
     const y0 = surfaceY(rawAt(pc.h0), ui, imax);
     const y1 = surfaceY(rawAt(pc.h1), ui, imax);
     return { y: y0 + (y1 - y0) * f, raw: rawAt(pc.h0) + (rawAt(pc.h1) - rawAt(pc.h0)) * f, tileIdx: idx, kind: "exact" };
     ```
   - `pick/nearest.ts` needs no change: it searches the `mz` / `inten` arrays, which never
     contain ghosts.
7. Any test that builds a `SurfaceCtx` or a fake `cpu` object (`viewer/tests/pick.test.ts`)
   gets `zeroGap: 0.5` and, where it fakes an exact tile, `hasGhosts: false`.
8. Check: `grep -rn "gap_mz\|uJoinGap\|uProfile\|uShoulder\|CENTROID_SHOULDER" viewer/src`
   must print only lines in `viewer/src/format/meta.ts`.

#### Step 6. Fixtures and real files

1. Build the CLI: `cargo build --release -p lcms-cli`.
2. Regenerate the committed fixtures with the same commands that made them (find them with
   `grep -n "tiny.lcms\|small.lcms\|gen-mzml" PROGRESS.md`): `testdata/synth/tiny.lcms` →
   `viewer/tests/fixtures/tiny.lcms`, `viewer/public/fixtures/tiny.lcms`, the generated
   `tiny.lcms.base64.ts`, and `viewer/public/demo/small.lcms`
   (`./target/release/lcms build viewer/public/fixtures/small.mzML -o viewer/public/demo/small.lcms`).
3. `README.md`: add one line: ".lcms files built before 2026-11-15 still open, but must be
   rebuilt to get seamless joins at tile boundaries."

#### Step 7. Tests

- Rust: the three format tests and the builder test of steps 1 and 2.
- vitest: `exactShape.test.ts` (11 tests, supplied), `format.test.ts` addition.
- e2e, in the existing `viewer/e2e/f7.spec.ts` (the profile join-continuity test): update
  it for the new rule, and add a second case on `demo/small.lcms` that places its pixel scan
  across a tile boundary. To find one in the page: loop over `lcmsState.lastDraw`, take an
  exact tile whose `cache.get(idx).cpu.ghostMz` has a non-NaN entry for scan slot `s`; the
  scan line runs in m/z from that scan's last real point to its ghost m/z, at the middle of
  the scan's time range. Project those two world points with `window.lcmsProject(mz, rt, height)`
  (already used in this spec), at half the smaller of the two points' heights, and assert that every pixel on the line between them is not the ground
  colour.
- e2e: with the m/z stretch slider doubled, the on-screen width between two neighbouring
  real points doubles (use `lcmsHoverPick` or the projection helper; do not assert a fixed
  pixel width).

Done when: all tests pass; standing checks pass; the grep of step 5.8 is clean;
`./target/release/lcms verify --source <mzML> <lcms>` passes on `test.mzml` rebuilt in the
new format; **(Windows browser)** at the highest detail peaks are solid across the whole
m/z range with no blank ground inside a peak and no slits.

---

### G3 — Colours, and removal of the near-camera dither ★

#### Step 1. Colour ramp — `viewer/src/render/GridRenderer.ts`

1. `import { RAMP_SIZE, rampRgba } from "./rampData.ts";`
2. Delete `RAMP_STOPS` and `rampTextureData`.
3. In `makeRampTexture`, use
   `gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, RAMP_SIZE, 1);` and
   `gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RAMP_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, rampRgba());`
4. `viewer/tests/render.test.ts` (or wherever `rampTextureData` was tested): test `rampRgba`
   instead: length `512 * 4`; first entry `[0x94, 0xa5, 0xbc, 255]`; every alpha 255.

#### Step 2. Shared fragment code — `viewer/src/render/shaders.ts`

1. Delete the `uniform float uCamDist;` line, the two `NEAR_FADE_*` constants, the comment
   above them and the whole `nearFade()` function.
2. In `shaded`, replace the line that computes `idx` with
   `int idx = clamp(int(vColorCoord * 511.0 + 0.5), 0, 511);`

#### Step 3. Remove the dither calls

1. In `GridRenderer.ts` and `ExactRenderer.ts`: delete the line `nearFade(); // F10` from
   both fragment shaders; remove `"uCamDist"` from the uniform name lists; delete every
   `gl.uniform1f(... uCamDist, camDist);` line; remove the `camDist` parameter from `draw`,
   `drawLine`, `drawLines` and `uniforms`.
2. In `main.ts`: remove the `state.camera.distance` argument that was passed for `camDist`
   in the four draw calls.
3. Check: `grep -rn "nearFade\|uCamDist\|camDist" viewer/src` prints nothing. Keep the frame
   log and `lcmsZoomProbe`.

#### Step 4. Ground plane colour — `viewer/src/main.ts`, `viewer/src/ui/theme.ts`

1. `import { rampBase } from "./render/rampData.ts";`
2. In `render()`, replace `const gfill = groundFillColor(settings().background);` with:
   ```ts
   // E4: the plane is the ramp's base colour, lit like an upward-facing surface
   const base = rampBase();
   const lit = state.ui.flatLighting ? 1.0 : 0.45 + 0.55 * (0.9 / Math.hypot(0.4, 0.9, 0.3));
   const gfill = [base[0] * lit * 255, base[1] * lit * 255, base[2] * lit * 255];
   ```
   (the code below already divides `gfill` by 255 and already mixes it with the background
   for the not-yet-built part of the ground; leave that).
3. Delete `groundFillColor` from `ui/theme.ts`, its import in `main.ts`, and its test if any.
   `groundOutlineColor` and `inkColor` stay.
4. Make sure the background presets in the View menu include `#788390` named "Slate".

#### Step 5. Tests

- e2e `viewer/e2e/g3.spec.ts` on `demo/small.lcms`, uniform lighting on:
  (a) read a pixel on the ground plane where there is no data. To find one, call
  `window.lcmsSurfaceAt(mz, rt)` over a coarse grid of positions until it reports height 0,
  then project that position with `window.lcmsProject(mz, rt, 0)`. Assert the pixel equals
  `#94a5bc` within 3 per channel;
  (b) read a pixel in the sky (top-left corner of the canvas with the camera at the default
  view): assert it equals the background setting within 3 per channel and differs from (a);
  (c) change the background preset: the sky pixel changes, the ground pixel does not.
- Update existing tests that asserted old ramp colours or the old ground colour; list each
  changed expected value in `PROGRESS.md`.

Done when: tests pass; the grep of step 3.3 is clean; **(Windows browser)** the feet of
peaks merge into the plane and the plane is visibly different from the sky.

---

### G4 — Check on the real files ★

1. Rebuild (skip a file that is absent, and say so):
   ```bash
   ./target/release/lcms build "$LCMS_TESTDATA/test.mzml" -o testdata/out/test.lcms
   ./target/release/lcms build "$LCMS_TESTDATA/datasetA_profile.mzML" -o testdata/out/datasetA.lcms
   ./target/release/lcms build "$LCMS_TESTDATA/datasetB_centroid.mzML" -o testdata/out/datasetB_centroid.lcms
   ./target/release/lcms build "$LCMS_TESTDATA/datasetB_noncent.mzML" -o testdata/out/datasetB_noncent.lcms
   ```
   (`ls "$LCMS_TESTDATA"` first and use the exact file names shown.)
2. `./target/release/lcms verify --source <mzML> <lcms>` for each; all must pass.
3. `cd viewer && node scripts/selstats.ts ../testdata/out/datasetB_noncent.lcms` — every line `ok`.
4. Full standing checks, including the full `npm run e2e` (with the `@slow` tests).
5. Write `## Fix plan 2 — summary` in `PROGRESS.md`: one line per stage, every "not run"
   item, every changed expected test value with its reason.

Done when: the summary is written and nothing is red.

---

## Part 4 — Supervisor checks

1. G1: `diff fix2/Selector.ts viewer/src/tiles/Selector.ts` prints nothing. Run `selstats`
   yourself.
2. G2: `diff fix2/exactShape.ts viewer/src/render/exactShape.ts` prints nothing. The grep of
   G2 step 5.8 is clean. `cmp` a browser-built file against a native one.
3. G3: the grep of G3 step 3.3 is clean.
4. Windows browser, large file: zoom in steps from the opening view to single points. At
   each step the picture settles and stays still; peaks are solid; plane and sky differ; the
   cross marker still lands on real points and the information panel shows their values.
