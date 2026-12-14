import type { Meta } from "../format/meta.ts";
import type { ScanTable } from "../format/scans.ts";
import type { TileIndex } from "../format/tidx.ts";
import type { TileCache } from "../tiles/Cache.ts";
import { HEIGHT, stretchScale, type WorldTransform } from "../coords.ts";
import { tOf } from "../render/GridRenderer.ts";
import { pieceAt, type Piece, type ShapeParams } from "../render/exactShape.ts";

/**
 * CPU-side surface height from the CPU copies of the drawn tiles (S11/B7).
 * The height function is the exact TypeScript twin of the GLSL heightT, so
 * picking and shading agree.
 */

const SURFACE_HEIGHT = HEIGHT; // F1/R13: one definition (coords.ts)

export interface SurfaceCtx {
  tidx: TileIndex;
  scans: ScanTable;
  meta: Meta;
  cache: TileCache;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  ui: { gain: number; clampN: number; mode: number; sy: number; floor?: number };
  stickHalfMz: number; // must match the GPU uniform (one pixel at target distance)
  zeroGap: number;
  drawList: number[];
}

export function surfaceY(
  raw: number,
  ui: { gain: number; clampN: number; mode: number; sy: number; floor?: number },
  intensityMax: number,
): number {
  const above = Math.max(raw - (ui.floor ?? 0), 0); // noise floor, as uFloor in the shader
  return tOf(Math.min(above * ui.gain / intensityMax, ui.clampN), ui.mode, intensityMax) * SURFACE_HEIGHT * stretchScale(ui.sy);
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

  const piece = exactPieceAt(ctx, idx, mz, rt);
  if (piece === null) return null;
  if (piece === "empty") return { y: 0, raw: 0, tileIdx: idx, kind: "exact" };
  const { off, i, pc, f, nextRaw } = piece;
  const intens = entry.cpu!.inten!;
  const rawAt = (code: 0 | 1 | 2): number => (code === 0 ? 0 : code === 1 ? intens[off + i] : nextRaw);
  const y0 = surfaceY(rawAt(pc.h0), ui, imax);
  const y1 = surfaceY(rawAt(pc.h1), ui, imax);
  return { y: y0 + (y1 - y0) * f, raw: rawAt(pc.h0) + (rawAt(pc.h1) - rawAt(pc.h0)) * f, tileIdx: idx, kind: "exact" };
}

/** The drawn piece of an exact tile under (mz, rt): the scan slot, the point it belongs to
 *  (`i`, within the scan), the piece and where mz lies along it (`f`, 0..1).
 *  "empty": the scan covering rt draws nothing at mz (height 0); null: no scan covers rt. */
export function exactPieceAt(
  ctx: SurfaceCtx,
  idx: number,
  mz: number,
  rt: number,
): { slot: number; ord: number; off: number; count: number; i: number; pc: Piece; f: number; nextRaw: number } | null | "empty" {
  const entry = ctx.cache.get(idx);
  if (!entry || entry.kind !== "exact") return null;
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
  if (count <= 0) return "empty";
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
  if (!found) return "empty";
  const { i, pc } = found;
  const f = pc.x1 > pc.x0 ? (mz - pc.x0) / (pc.x1 - pc.x0) : 0;
  const nextRaw = i + 1 < count ? intens[off + i + 1] : ghostRaw;
  return { slot, ord: scanIds[slot], off, count, i, pc, f, nextRaw };
}
