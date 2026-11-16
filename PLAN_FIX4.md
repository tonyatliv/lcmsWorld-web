# lcmsWorld Web — fix plan 4 (stages H0–H5): level of detail and lighting

Written 2026-11-16. This file takes priority over the earlier plans where they disagree.
The rules of `PLAN_FINISH.md` Part 1 (including "Autonomous run") still apply.

**How to use this plan.** Every step names the file to change and what to write. You do
not need to read the C++ source or design anything; the comparison with the original has
been done and is summarised in Part 1. Where a whole file is supplied in `fix4/`, copy it
exactly and do not edit it: those files have been run and their tests pass. Where a code
block is given, use it as written and only adapt names that differ in the file you are
editing. If a step cannot be done as written, stop that stage, record why in `PROGRESS.md`
as BLOCKED, and move to the next stage. Do not improvise a different design.

Files supplied in `fix4/` (repository root):

| File | Copy to | What it is |
|---|---|---|
| `fix4/Selector.ts` | `viewer/src/tiles/Selector.ts` | Tile selector with the new size rule (H2) |
| `fix4/selector.test.ts` | `viewer/tests/selector.test.ts` | Its tests, 8 tests (H2) |
| `fix4/shaders.ts` | `viewer/src/render/shaders.ts` | Shared shader code with the original lighting (H4) |

---

## Part 1 — Comparison with the original (background; no action needed)

### Level of detail

| | Original C++ | This viewer before this plan |
|---|---|---|
| Tile shape | Data cut into chunks of 2,970 scans; tiles roughly balanced in m/z and time | Strips of about 240 scans across the whole m/z range: very long and thin |
| Split | 6×6 (or 8×2, 16×4, 12×3): about 6,000 points per tile | 4×4: resolution jumps 4× on both axes at each level |
| When to refine | Tile's larger on-screen side against a threshold; detail slider acts as detail² | Mean on-screen cell size (area rule) |
| Result | Fine columns, but tiles could thrash | Stable, but **columns up to 50 pixels wide** |

Measured on `datasetB_noncent.lcms`, 1600×900, detail 5 (widest grid column drawn, pixels):

| Camera distance | Before this plan | After (new builder split + new size rule) |
|---|---|---|
| 3 | 5.6 | 1.5 |
| 1.5 | 13.1 | 2.0 |
| 1 | 24.5 | 2.8 |
| 0.5 | 33.6 | 2.8 |
| 0.3 | 38.6 | 2.7 |
| 0.15 | 50.7 | 2.0 |

Why it was blocky: the area rule (added to stop the thrashing) ignores that a thin tile can
have very wide columns. Why it changed suddenly: each level multiplied the resolution by 4
on both axes at once.

The fix has two parts. (1) The builder splits every tile in **two**, along whichever axis
its grid squeezes the data most, so each level doubles the resolution of one axis: many
gentle levels (19 on this file, was 7). (2) The selector refines a tile when its cells are
larger than 2 pixels **along the coarser axis**, and decides the blockiest tiles first, so
that if the cache budget runs out it is the least blocky tiles that stay coarse. Rebuilt
file: 2,829 MB (was 2,565 MB), 98,510 tiles (was 183,788), build time unchanged. In the
simulated load-and-evict loop it settles at every zoom with no further evictions or
requests.

### Lighting

| | Original C++ (`files/fragment.txt`, `Render.cpp`) | This viewer before this plan |
|---|---|---|
| Lights | One light high above the centre of the plane, with distance fall-off | A directional light plus an invented point light |
| Ambient | 0.7 × colour | 0.32 |
| Diffuse | 0.554 × colour × cos(angle between face and light) at the plane centre | 0.68 × cos |
| Highlight | Grey highlight, 0.28 × 0.554 × cos⁵ (angle to the mirrored light) | none |
| Top faces | 1.25 × colour (bright, saturates) | about 1.0 |
| Vertical sides | 0.7 × colour (ambient only, light is overhead) | 0.3 to 0.7 |
| Normals | One per face, never smoothed | One per triangle (already correct) |
| "Uniform lighting" | Colour × 1.1, no diffuse or highlight | Colour × 1.0 |

The strong difference between bright tops and darker sides is what makes each data point
stand out. Face normals here already come from screen-space derivatives (one per triangle,
never averaged), so that part needs no change. One deliberate difference is kept: "Uniform
lighting" stays at colour × 1.0, because existing tests compare exact colours in that mode.

---

## Part 2 — Stages

Order: H0 → H1 → H2 → H3 → H4 → H5.

### H0 — Clean starting point ★

The working tree has uncommitted work from `FIX3.md`.

1. In `viewer/`: `npm run typecheck && npm run lint && npm test`.
2. If they pass: `git add -A && git commit -m "FIX3 rounds 1-3 (as left) + fix plan 4 files"`.
3. If they fail: fix the failure (three attempts), then commit. If it cannot be fixed, record
   it in `PROGRESS.md` and continue; do not discard the uncommitted work.

Done when: the tree is committed and contains `PLAN_FIX4.md` and `fix4/`.

---

### H1 — Builder: split every tile in two ★★

Files: `crates/lcms-core/src/builder.rs`, `crates/lcms-core/src/consts.rs`.

#### Step 1. `consts.rs`

Change `pub const ROOT_FANOUT: usize = 4;` to `pub const ROOT_FANOUT: usize = 2;` and its
comment to "The root pyramid groups this many consecutive roots per parent."

#### Step 2. `builder.rs`, function `build_node`

Find these lines (they follow `let id = self.write_grid(strip, &ranges, r, n)?;`):

```rust
        let count = s1 - s0;
        let st = if count >= 32 {
            4
        } else if count >= 8 {
            2
        } else {
            1
        };
        let sm = 16 / st;
```

Replace them with:

```rust
        // PLAN_FIX4 H1: split in two, along the axis on which this tile's grid merges
        // the most data. time_merge = scans per grid row; mz_merge = points per scan
        // per grid column. Each level therefore doubles the resolution of the coarser
        // axis: many gentle levels of detail instead of a few 4x4 jumps.
        let count = s1 - s0;
        let rows = (self.options.grid_h as usize).min(count).max(1);
        let time_merge = count as f64 / rows as f64;
        let mz_merge = (n as f64 / count as f64) / self.options.grid_w as f64;
        let (st, sm): (usize, usize) = if count >= 2 && time_merge > mz_merge {
            (2, 1)
        } else {
            (1, 2)
        };
```

Leave the two `for` loops below unchanged (they already use `st` and `sm`).

#### Step 3. Tests

1. `cargo test --workspace`. With exactly these two changes all 66 existing tests passed
   when this plan was written. If a test fails, it is comparing against a stored tile count,
   file size or level; update the stored value and list it in `PROGRESS.md`.
2. Add a builder test `every_grid_tile_has_at_most_two_children`: build a synthetic file
   with options that give several levels (reuse the options of an existing builder test with
   small `leaf_max_points` and `strip_max_scans`), decode the tile index, and assert that
   every grid tile below the root pyramid has 1 or 2 children, and that at least one grid
   tile has children that differ in m/z range and at least one has children that differ in
   time range.
3. Rebuild the fixtures and demo exactly as in `PLAN_FIX2.md` G2 step 6 (tile counts in
   them change). Update tests that embed a tile count or file size; list each in
   `PROGRESS.md`.

Done when: `cargo fmt --check`, `cargo clippy --workspace -- -D warnings` and
`cargo test --workspace` pass.

---

### H2 — Selector: refine on the coarser axis, blockiest first ★

1. ```bash
   cp fix4/Selector.ts      viewer/src/tiles/Selector.ts
   cp fix4/selector.test.ts viewer/tests/selector.test.ts
   ```
   Do not edit either file. The exported names and types are the same as before, so no
   other file needs to change. Three things differ inside: `cellPx` is now the larger of
   (width ÷ columns) and (height ÷ rows); `CELL_PX_AT_DETAIL_1` is 10 (2 pixels at detail 5);
   tiles are decided in order of `cellPx`, largest first.
2. `cd viewer && npm test`. The 8 selector tests must pass.
3. e2e specs that assert a number of drawn tiles or a specific level may need new numbers.
   Keep each assertion's meaning; record old and new values in `PROGRESS.md`.

Done when: `npm run typecheck`, `npm run lint`, `npm test` pass.

---

### H3 — Rebuild the real files and measure ★

1. `cargo build --release -p lcms-cli`
2. Rebuild the four real files with the commands in `PLAN_FIX2.md` G4 step 1, and run
   `./target/release/lcms verify --source <mzML> <lcms>` on each.
3. `cd viewer && node scripts/selstats.ts ../testdata/out/datasetB_noncent.lcms` — every line
   must end `ok`. Paste the output into `PROGRESS.md`.
4. `./target/release/lcms info testdata/out/datasetB_noncent.lcms` — record the tile count and
   level range. Expected: about 98,500 tiles, levels 0..18.

Done when: all four verify; `selstats` is all `ok` (or "not run: file absent").

---

### H4 — Lighting as in the original ★★

#### Step 1. Shared shader code

```bash
cp fix4/shaders.ts viewer/src/render/shaders.ts
```

Do not edit it. It exports `HEIGHT_FN` (unchanged), `FRAG_COMMON` (new lighting),
`lighting` (per-frame state: `lightPos`, `eyePos`, `gain`) and `LIGHT_HEIGHT`. It no longer
exports `POINT_LIGHT`. The fragment code now uses the uniforms `uLightPos`, `uEyePos`,
`uLightGain`, `uFlatLighting`, `uRamp`. It no longer uses `uLightDir` or `uPointLight`.

#### Step 2. `viewer/src/render/GridRenderer.ts` and `viewer/src/render/ExactRenderer.ts`

Do the same four things in both files.

1. Imports: remove `POINT_LIGHT`; import `lighting`:
   `import { FRAG_COMMON, HEIGHT_FN, lighting } from "./shaders.ts";`
   (in `GridRenderer.ts` delete the separate `import { POINT_LIGHT } ...` line).
2. In the list of uniform names, replace `"uLightDir", "uPointLight"` with
   `"uLightPos", "uEyePos", "uLightGain"`.
3. Replace the two lines
   ```ts
   gl.uniform3f(u.uLightDir, 0.4, 0.9, 0.3);
   gl.uniform4f(u.uPointLight, POINT_LIGHT[0], POINT_LIGHT[1], POINT_LIGHT[2], POINT_LIGHT[3]);
   ```
   with
   ```ts
   gl.uniform3f(u.uLightPos, lighting.lightPos[0], lighting.lightPos[1], lighting.lightPos[2]);
   gl.uniform3f(u.uEyePos, lighting.eyePos[0], lighting.eyePos[1], lighting.eyePos[2]);
   gl.uniform1f(u.uLightGain, lighting.gain);
   ```
4. Leave the `uFlatLighting` line as it is.

#### Step 3. `viewer/src/main.ts` — set the lighting once per frame

1. Imports: remove `import { POINT_LIGHT } from "./render/shaders.ts";` and add
   `import { FRAG_COMMON, lighting, LIGHT_HEIGHT } from "./render/shaders.ts";`
2. In `render()`, immediately after the line
   `const t = makeTransform(vm, state.ui.sx, state.ui.sz);` add:
   ```ts
   // PLAN_FIX4 H4: one light high above the centre of the plane (as in the C++ original).
   // It is raised with the horizontal stretch so the fall-off stays even, and the gain
   // keeps the brightness at the plane centre constant.
   {
     const eye = state.camera.eye();
     const stretch = Math.max(1, t.sx, t.sz);
     lighting.eyePos = [eye[0], eye[1], eye[2]];
     lighting.lightPos = [
       mzToWorld((vm.mz_min + vm.mz_max) / 2, state.target.mz, t),
       LIGHT_HEIGHT * stretch,
       rtToWorld((vm.rt_min + vm.rt_max) / 2, state.target.rt, t),
     ];
     lighting.gain = stretch * stretch;
   }
   ```

#### Step 4. `viewer/src/main.ts` — the ground plane uses the same lighting

The plane must be shaded by the same code as the tiles, so that the feet of peaks merge
into it.

1. Change the first line of the existing `VS` shader from `in vec3 aPos;` to
   `layout(location = 0) in vec3 aPos;`
2. Below the existing `FS` constant add:
   ```ts
   const GROUND_LIT_VS = `#version 300 es
   layout(location = 0) in vec3 aPos;
   uniform mat4 uVP;
   out vec3 vWorld;
   void main() { vWorld = aPos; gl_Position = uVP * vec4(aPos, 1.0); }
   `;
   const GROUND_LIT_FS = `#version 300 es
   precision highp float;
   in vec3 vWorld;
   out vec4 outColor;
   ${FRAG_COMMON}
   void main() { outColor = shaded(vWorld, 0.0); }
   `;
   ```
3. `interface GpuResources` gains:
   ```ts
   litProgram: WebGLProgram;
   litU: Record<"uVP" | "uRamp" | "uLightPos" | "uEyePos" | "uLightGain" | "uFlatLighting", WebGLUniformLocation | null>;
   ```
4. In `initGpu()`, after the existing program is linked, add
   ```ts
   const litProgram = linkProgram(gl, GROUND_LIT_VS, GROUND_LIT_FS, "ground-lit");
   const litU = {
     uVP: gl.getUniformLocation(litProgram, "uVP"),
     uRamp: gl.getUniformLocation(litProgram, "uRamp"),
     uLightPos: gl.getUniformLocation(litProgram, "uLightPos"),
     uEyePos: gl.getUniformLocation(litProgram, "uEyePos"),
     uLightGain: gl.getUniformLocation(litProgram, "uLightGain"),
     uFlatLighting: gl.getUniformLocation(litProgram, "uFlatLighting"),
   };
   ```
   and add `litProgram, litU,` to the object that `initGpu` returns.
5. In `render()`, replace the block that starts at the comment
   `// E4: the plane is the ramp's base colour, lit like an upward-facing surface` and ends
   at the line `const gfill = [base[0] * lit * 255, base[1] * lit * 255, base[2] * lit * 255];`
   with:
   ```ts
   // E4 / H4: the plane is the ramp's base colour, shaded by the same code as the tiles
   const base = rampBase();
   const gfill = [base[0] * 255, base[1] * 255, base[2] * 255]; // unlit; used only for the not-yet-built part
   // Draws the 4 vertices currently in the buffer as a lit quad, then restores the flat program.
   const litFill = (): void => {
     if (!state.grid) {
       gl.uniform4f(gpu.uColor, gfill[0] / 255, gfill[1] / 255, gfill[2] / 255, 1);
       gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
       return;
     }
     gl.useProgram(gpu.litProgram);
     gl.uniformMatrix4fv(gpu.litU.uVP, false, vp);
     gl.uniform3f(gpu.litU.uLightPos, lighting.lightPos[0], lighting.lightPos[1], lighting.lightPos[2]);
     gl.uniform3f(gpu.litU.uEyePos, lighting.eyePos[0], lighting.eyePos[1], lighting.eyePos[2]);
     gl.uniform1f(gpu.litU.uLightGain, lighting.gain);
     gl.uniform1f(gpu.litU.uFlatLighting, state.ui.flatLighting ? 1 : 0);
     gl.activeTexture(gl.TEXTURE2);
     gl.bindTexture(gl.TEXTURE_2D, state.grid.rampTexture);
     gl.uniform1i(gpu.litU.uRamp, 2);
     gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
     gl.useProgram(gpu.program);
     gl.uniformMatrix4fv(gpu.uVP, false, vp);
   };
   ```
6. In the same function there are two places where the ground fill is drawn with
   ```ts
   gl.uniform4f(gpu.uColor, gfill[0] / 255, gfill[1] / 255, gfill[2] / 255, 1);
   gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
   ```
   (one for the built part while a file is being built, one in the `else` branch for a
   finished file). Replace both pairs of lines with the single line `litFill();`.
   Leave the "50 % lighter" quad, the frontier line and the outline as they are.

#### Step 5. Tests

1. New e2e `viewer/e2e/h4.spec.ts` on `demo/small.lcms`, default camera:
   - Find a ground position with no data as in `g3.spec.ts` (`lcmsSurfaceAt` returns 0) and
     project it with `lcmsProject`.
   - Uniform lighting **on** (`lcmsUi.flatLighting = true`): that pixel is `#94a5bc` within 3
     per channel.
   - Uniform lighting **off**: the pixel is brighter. Expected about (189, 211, 239);
     assert each channel is within 12 of that.
   - Uniform lighting off: read a pixel on the top face and a pixel on a vertical side face
     of the same tall block (use `lcmsWireProbe()` or the method of `f9.spec.ts` to find a
     block; sample the top at its centre and the side at half its height). Assert the top
     pixel's brightest channel is at least 25 greater than the side pixel's.
2. Update existing tests that asserted lit colours; list each changed value in
   `PROGRESS.md`.
3. Check: `grep -rn "POINT_LIGHT\|uPointLight\|uLightDir" viewer/src` prints nothing.

Done when: tests pass; the grep is clean; **(Windows browser)** tops of data points are
bright, their sides clearly darker, each face a single flat shade, and the feet of peaks
merge into the plane.

---

### H5 — Check ★

1. Full standing checks, including the full `npm run e2e`.
2. Write `## Fix plan 4 — summary` in `PROGRESS.md`: one line per stage, every "not run"
   item, every changed expected test value with its reason.

---

## Part 3 — Supervisor checks

1. `diff fix4/Selector.ts viewer/src/tiles/Selector.ts` and
   `diff fix4/shaders.ts viewer/src/render/shaders.ts` print nothing.
2. `lcms info` on the rebuilt large file shows about 98,500 tiles and levels 0..18.
3. Windows browser, large file, detail 5: no column wider than a few pixels at any zoom;
   detail increases in small steps while zooming; picture settles and stays still.
4. Windows browser: lighting as described under H4 "Done when"; toggle Uniform lighting and
   confirm the plain colours return.

## Part 4 — Not in this plan (possible follow-ups)

- **More cache for grid tiles.** With the present limit of 2,048 grid tiles the widest column
  is 3.1 pixels at mid zoom; with 4,096 it would be 2.0 pixels at every zoom. That needs a
  second texture page in `GridRenderer`.
- **Cross-fade between levels.** The original faded new tiles in over about a third of a
  second. With two-way splits the steps are already small.
