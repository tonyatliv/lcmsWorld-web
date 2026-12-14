// Scene drawing, moved out of main.ts (PLAN_ORGANIZE O2). These are pure drawing
// helpers: the live viewer state they read is passed in (a getter for the open
// file's meta), never imported from main.ts - a new module must not import
// main.ts (import cycle; main.ts runs boot code on import).

import {
  HEIGHT,
  mzToWorld,
  rtToWorld,
  stretchScale,
  type WorldTransform,
} from "../coords.ts";
import { type GridUniforms, type GridRenderer } from "../render/GridRenderer.ts";
import { type ExactRenderer } from "../render/ExactRenderer.ts";
import { THIN_PEAK_CONFIG, WIREFRAME_CONFIG } from "../render/shaders.ts";
import { settings } from "../ui/settings.ts";
import { type DrawItem } from "../tiles/Selector.ts";
import { type TileCache } from "../tiles/Cache.ts";
import { type LcmsFile } from "../format/open.ts";
import type { Meta } from "../format/meta.ts";

type Clip = [number, number, number, number];
type Target = { mz: number; rt: number };

/** The slice of viewer state the scene drawing reads; passed from main.ts. */
export interface SceneState {
  file: LcmsFile | null;
  target: Target;
  camera: { distance: number };
  ui: {
    sx: number;
    sz: number;
    sy: number;
    gain: number;
    clampN: number;
    mode: number;
    flatLighting: boolean;
    zeroGap: number;
  };
  cache: TileCache | null;
  drawItems: DrawItem[];
  showGrid: boolean;
  showExact: boolean;
  minWidthOff: boolean;
  /** magnify lens (shaders.ts WARP_FN) */
  warp: [number, number, number, number];
  exact: ExactRenderer | null;
  grid: GridRenderer | null;
}

/** Intersection of two world clip rects; a degenerate rect discards the whole tile. */
function intersectClip(clip: Clip | null, b: Clip): Clip {
  if (!clip) return b;
  return [Math.max(clip[0], b[0]), Math.min(clip[1], b[1]), Math.max(clip[2], b[2]), Math.min(clip[3], b[3])];
}

export function groundQuad(target: Target, t: WorldTransform, mzMin: number, mzMax: number, rtMin: number, rtMax: number): number[] {
  // bbox -> camera-relative world corners (B7; doubles first, float32 storage)
  const tMz = target.mz;
  const tRt = target.rt;
  const pts: number[] = [];
  for (const [dMz, dRt] of [
    [mzMin, rtMin],
    [mzMax, rtMin],
    [mzMax, rtMax],
    [mzMin, rtMax],
  ] as [number, number][]) {
    pts.push(mzToWorld(dMz, tMz, t), 0, rtToWorld(dRt, tRt, t));
  }
  return pts;
}

export function groundCorners(target: Target, viewMeta: () => Meta, t: WorldTransform): Float32Array {
  const vm = viewMeta();
  return new Float32Array(groundQuad(target, t, vm.mz_min, vm.mz_max, vm.rt_min, vm.rt_max));
}

/** World-space rect of the file's m/z x time window (camera-relative), fixes.md F4. */
export function dataWindowClip(target: Target, viewMeta: () => Meta, t: WorldTransform): Clip {
  const vm = viewMeta();
  return [
    mzToWorld(vm.mz_min, target.mz, t),
    mzToWorld(vm.mz_max, target.mz, t),
    rtToWorld(vm.rt_min, target.rt, t),
    rtToWorld(vm.rt_max, target.rt, t),
  ];
}

/** Draw resident grid tiles from the selection; exact tiles wait for S10. */
/** Depth-pick pass options (app/pick.ts): write packed depth, and draw only these tiles. */
export interface PickDraw {
  pickDepth: true;
  only: Set<number>;
}

export function drawGrid(
  s: SceneState,
  canvas: HTMLCanvasElement | null,
  viewMeta: () => Meta,
  vp: Float32Array,
  t: WorldTransform,
  pick?: PickDraw,
): void {
  const m = s.file!.meta;
  const tidx = s.file!.tidx;
  // fixes.md: root grid tiles may span slightly past the data window (the
  // builder slices m/z at grid edges); clip every grid draw to the file's m/z
  // and time rect so their zero-value borders cannot paint outside it
  const win = dataWindowClip(s.target, viewMeta, t);
  const worldPerSec = t.kz * t.sz;
  const ui: GridUniforms = {
    gain: s.ui.gain,
    clampN: s.ui.clampN,
    mode: s.ui.mode,
    intensityMax: m.intensity_max,
    sy: stretchScale(s.ui.sy),
    flatLighting: s.ui.flatLighting,
    smallCutoff: 10 ** -settings().smallValueDecimals,
    pickDepth: pick !== undefined,
    smooth: settings().smoothMain,
    floor: settings().floorMain,
    warp: s.warp,
  };
  const worldPerMz = t.kx * t.sx;
  const pxScale = canvas && canvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / canvas.clientHeight : 0;
  for (const { idx, clip } of s.drawItems) {
    if (pick && !pick.only.has(idx)) continue;
    const entry = s.cache!.get(idx);
    if (!entry) continue;
    if (entry.kind === "exact") {
      if (!s.showExact || !s.exact || !entry.gpuBuf) continue;
      s.exact.draw(
        entry.gpuBuf,
        vp,
        mzToWorld(tidx.mzMin[idx], s.target.mz, t),
        rtToWorld(tidx.rtMin[idx], s.target.rt, t),
        worldPerMz,
        worldPerSec,
        {
          zeroGap: s.ui.zeroGap,
          hasGhosts: entry.cpu?.hasGhosts ?? false,
          pxScale,
          minWidthOff: s.minWidthOff,
        },
        ui,
        s.grid!.rampTexture,
        HEIGHT,
      );
      continue;
    }
    if (!s.showGrid || entry.gpuLayer === null) continue;
    const cellX = (mzToWorld(tidx.mzMax[idx], s.target.mz, t) - mzToWorld(tidx.mzMin[idx], s.target.mz, t)) / tidx.gridW[idx];
    s.grid!.draw(
      vp,
      {
        gridW: tidx.gridW[idx],
        gridH: tidx.gridH[idx],
        mzMin: tidx.mzMin[idx],
        mzMax: tidx.mzMax[idx],
        rtMin: tidx.rtMin[idx],
        rtMax: tidx.rtMax[idx],
      },
      entry.gpuLayer,
      cellX,
      worldPerSec,
      mzToWorld(tidx.mzMin[idx], s.target.mz, t),
      rtToWorld(tidx.rtMin[idx], s.target.rt, t),
      ui,
      intersectClip(clip, win),
    );
  }
}

/** F9 wireframe: one line pass per tile after all fills, alpha-skipped when dense. */
export function drawWire(s: SceneState, canvas: HTMLCanvasElement | null, viewMeta: () => Meta, vp: Float32Array, t: WorldTransform): number {
  if (!settings().wireframe || settings().smoothMain || !s.cache || !canvas) return 0;
  const m = s.file!.meta;
  const tidx = s.file!.tidx;
  const win = dataWindowClip(s.target, viewMeta, t); // fixes.md F4: same window clip as the fills
  const worldPerSec = t.kz * t.sz;
  const worldPerMz = t.kx * t.sx;
  const pxScale = canvas.clientHeight > 0 ? (2 * Math.tan((45 * Math.PI) / 360)) / canvas.clientHeight : 0;
  if (pxScale <= 0) return 0;
  const ui: GridUniforms = {
    gain: s.ui.gain,
    clampN: s.ui.clampN,
    mode: s.ui.mode,
    intensityMax: m.intensity_max,
    sy: stretchScale(s.ui.sy),
    flatLighting: s.ui.flatLighting,
    smallCutoff: 10 ** -settings().smallValueDecimals,
    floor: settings().floorMain,
    warp: s.warp,
  };
  const showSmall = settings().showSmallValues;
  // fade on the on-screen width (WIREFRAME_CONFIG.gridFadeStartPx -> 0, gridFadeFullPx -> 1)
  const fadeOf = (worldW: number, cx: number, cz: number): number => {
    const clipW = Math.max(vp[3] * cx + vp[11] * cz + vp[15], 1e-4);
    const pxW = worldW / (pxScale * clipW);
    const span = Math.max(1e-3, WIREFRAME_CONFIG.gridFadeFullPx - WIREFRAME_CONFIG.gridFadeStartPx);
    return Math.min(Math.max((pxW - WIREFRAME_CONFIG.gridFadeStartPx) / span, 0), 1);
  };
  let draws = 0;
  for (const { idx, clip } of s.drawItems) {
    const entry = s.cache.get(idx);
    if (!entry) continue;
    const originX = mzToWorld(tidx.mzMin[idx], s.target.mz, t);
    const originZ = rtToWorld(tidx.rtMin[idx], s.target.rt, t);
    const spanX = mzToWorld(tidx.mzMax[idx], s.target.mz, t) - originX;
    const spanZ = (tidx.rtMax[idx] - tidx.rtMin[idx]) * worldPerSec;
    if (entry.kind === "exact") {
      if (!s.showExact || !s.exact || !entry.gpuBuf) continue;
      // no per-tile test: the shader fades each piece on its own on-screen width
      s.exact.drawLines(
        entry.gpuBuf,
        vp,
        originX,
        originZ,
        worldPerMz,
        worldPerSec,
        {
          zeroGap: s.ui.zeroGap,
          hasGhosts: entry.cpu?.hasGhosts ?? false,
          pxScale,
        },
        ui,
        s.grid!.rampTexture,
        HEIGHT,
        showSmall,
      );
      draws++;
      continue;
    }
    if (!s.showGrid || entry.gpuLayer === null || !s.grid) continue;
    const cellX = spanX / tidx.gridW[idx];
    const cellZ = spanZ / Math.max(1, tidx.gridH[idx]);
    const fade = fadeOf(Math.min(cellX, cellZ), originX + spanX / 2, originZ + spanZ / 2); // closest line spacing
    if (fade < 0.02) continue;
    s.grid.drawLine(
      vp,
      {
        gridW: tidx.gridW[idx],
        gridH: tidx.gridH[idx],
        mzMin: tidx.mzMin[idx],
        mzMax: tidx.mzMax[idx],
        rtMin: tidx.rtMin[idx],
        rtMax: tidx.rtMax[idx],
      },
      entry.gpuLayer,
      cellX,
      worldPerSec,
      originX,
      originZ,
      ui,
      fade,
      showSmall,
      intersectClip(clip, win),
    );
    draws++;
  }
  return draws;
}

export function stickHalfMz(s: SceneState, canvas: HTMLCanvasElement | null, worldPerMz: number): number {
  if (!canvas || canvas.clientHeight === 0) return 0;
  // the same minimum shoulder width as the vertex shader (THIN_PEAK_CONFIG), at the target distance
  return (THIN_PEAK_CONFIG.minShoulderPx * 2 * Math.tan((45 * Math.PI) / 360) * s.camera.distance) / canvas.clientHeight / worldPerMz;
}
