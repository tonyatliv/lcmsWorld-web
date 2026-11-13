import type { Meta } from "./format/meta.ts";

/** B7 world coordinates and stretch mapping. All pure functions (unit-testable). */

export const HEIGHT = 0.35;

/** Slider `s ∈ [-10,10]` -> stretch factor (C++ gui_lcms.cpp:340). */
export function stretchScale(s: number): number {
  return s < 0 ? 1 / (1 - s) : 1 + s;
}

export interface WorldTransform {
  kx: number;
  kz: number;
  sx: number;
  sz: number;
}

/** Transform from META spans and slider stretch factors. */
export function makeTransform(meta: Meta, sxSlider: number, szSlider: number): WorldTransform {
  const kx = 16 / 9 / (meta.mz_max - meta.mz_min);
  const kz = 1 / (meta.rt_max - meta.rt_min);
  return { kx, kz, sx: stretchScale(sxSlider), sz: stretchScale(szSlider) };
}

/** m/z -> world x, camera-relative (target is the world origin). */
export function mzToWorld(mz: number, targetMz: number, t: WorldTransform): number {
  return (mz - targetMz) * t.kx * t.sx;
}

/** RT -> world z, camera-relative. */
export function rtToWorld(rt: number, targetRt: number, t: WorldTransform): number {
  return (rt - targetRt) * t.kz * t.sz;
}

export function worldToMz(x: number, targetMz: number, t: WorldTransform): number {
  return targetMz + x / (t.kx * t.sx);
}

export function worldToRt(z: number, targetRt: number, t: WorldTransform): number {
  return targetRt + z / (t.kz * t.sz);
}

/** Clamp a data-space target into the dataset bbox (S7 step 3). */
export function clampTarget(mz: number, rt: number, meta: Meta): { mz: number; rt: number } {
  return {
    mz: Math.min(Math.max(mz, meta.mz_min), meta.mz_max),
    rt: Math.min(Math.max(rt, meta.rt_min), meta.rt_max),
  };
}
