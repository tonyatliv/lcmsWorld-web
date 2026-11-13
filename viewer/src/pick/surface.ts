import type { Meta } from "../format/meta.ts";
import type { ScanTable } from "../format/scans.ts";
import type { TileIndex } from "../format/tidx.ts";
import type { TileCache } from "../tiles/Cache.ts";
import type { WorldTransform } from "../coords.ts";
import { tOf } from "../render/GridRenderer.ts";

/**
 * CPU-side surface height from the CPU copies of the drawn tiles (S11/B7).
 * The height function is the exact TypeScript twin of the GLSL heightT, so
 * picking and shading agree.
 */

export const SURFACE_HEIGHT = 0.35;

export interface SurfaceCtx {
  tidx: TileIndex;
  scans: ScanTable;
  meta: Meta;
  cache: TileCache;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  ui: { gain: number; clampN: number; mode: number; sy: number };
  stickHalfMz: number; // must match the GPU uniform (one pixel at target distance)
  drawList: number[];
}

export function surfaceY(raw: number, ui: { gain: number; clampN: number; mode: number; sy: number }, intensityMax: number): number {
  return tOf(Math.min(raw * ui.gain / intensityMax, ui.clampN), ui.mode, intensityMax) * SURFACE_HEIGHT * (1 + ui.sy);
}

export interface SurfaceHit {
  y: number; // world height
  raw: number; // true intensity
  tileIdx: number;
  kind: "grid" | "exact";
}

export function tileAt(ctx: SurfaceCtx, mz: number, rt: number): number {
  const { tidx } = ctx;
  let best = -1;
  for (const idx of ctx.drawList) {
    if (mz < tidx.mzMin[idx] || mz > tidx.mzMax[idx]) continue;
    if (rt < tidx.rtMin[idx] || rt > tidx.rtMax[idx]) continue;
    if (!ctx.cache.has(idx)) continue;
    if (best < 0 || tidx.level[idx] > tidx.level[best]) best = idx;
  }
  return best;
}

export function heightAt(ctx: SurfaceCtx, mz: number, rt: number): SurfaceHit | null {
  const idx = tileAt(ctx, mz, rt);
  if (idx < 0) return null;
  const entry = ctx.cache.get(idx)!;
  const ui = ctx.ui;
  const imax = ctx.meta.intensity_max;
  if (entry.kind === "grid") {
    const w = ctx.tidx.gridW[idx];
    const h = ctx.tidx.gridH[idx];
    const cellMz = (ctx.tidx.mzMax[idx] - ctx.tidx.mzMin[idx]) / w;
    const col = Math.min(w - 1, Math.max(0, Math.floor((mz - ctx.tidx.mzMin[idx]) / cellMz)));
    const rowRt = entry.cpu?.rowRt;
    if (!rowRt) return null;
    // B5: row_rt is seconds relative to the tile's rt_min
    const row0 = ctx.tidx.rtMin[idx];
    let row = h - 1;
    for (let r = 0; r < h; r++) {
      if (rt < row0 + rowRt[r]) {
        row = Math.max(0, r - 1);
        break;
      }
    }
    const raw = entry.cpu?.plane ? entry.cpu.plane[row * 128 + col] : 0;
    return { y: surfaceY(raw, ui, imax), raw, tileIdx: idx, kind: "grid" };
  }

  // exact: scan containing rt
  const scans = ctx.scans;
  const scanIds = entry.cpu?.scanIds;
  const offs = entry.cpu?.scanOff;
  const counts = entry.cpu?.scanCount;
  const mzs = entry.cpu?.mz;
  const intens = entry.cpu?.inten;
  if (!scanIds || !offs || !counts || !mzs || !intens) return null;
  let slot = -1;
  for (let s = 0; s < scanIds.length; s++) {
    const ord = scanIds[s];
    if (scans.rt[ord] <= rt && rt <= scans.rtEnd[ord]) {
      slot = s;
      break;
    }
  }
  if (slot < 0) return null;
  const off = offs[slot];
  const count = counts[slot];
  const stickHalf = ctx.stickHalfMz;
  // binary search the point covering mz within this scan
  let lo = off;
  let hi = off + count - 1;
  let i = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (mzs[mid] === mz) {
      i = mid;
      break;
    }
    if (mzs[mid] < mz) lo = mid + 1;
    else hi = mid - 1;
  }
  let raw = 0;
  if (i >= 0) raw = intens[i];
  else {
    const j = hi; // last point below mz
    if (j >= off && j + 1 < off + count) {
      const gap = ctx.meta.gap_mz;
      const connected = mzs[j + 1] - mzs[j] <= gap && ctx.meta.spectrum_mode !== "centroid";
      if (connected && mz >= mzs[j] && mz <= mzs[j + 1]) {
        const f = (mz - mzs[j]) / (mzs[j + 1] - mzs[j]);
        raw = intens[j] + (intens[j + 1] - intens[j]) * f;
      } else if (mz - mzs[j] <= stickHalf) raw = intens[j];
      else if (mzs[j + 1] - mz <= stickHalf) raw = intens[j + 1];
    } else if (j >= off && mz - mzs[j] <= stickHalf) raw = intens[j];
  }
  return { y: surfaceY(raw, ui, imax), raw, tileIdx: idx, kind: "exact" };
}
