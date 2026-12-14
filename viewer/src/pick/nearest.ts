import type { Meta } from "../format/meta.ts";
import type { ScanTable } from "../format/scans.ts";
import type { TileIndex } from "../format/tidx.ts";
import type { TileCache } from "../tiles/Cache.ts";
import type { WorldTransform } from "../coords.ts";
import { exactPieceAt, heightAt, surfaceY, tileAt, type SurfaceCtx } from "./surface.ts";

/**
 * Nearest real data point to a pick hit, measured in screen pixels
 * (S11 step 4; C++ MZData::findClosest / Landscape::findDataPoint).
 */

export interface PickResult {
  exact: boolean;
  mz: number;
  rt: number;
  intensity: number;
  scanId?: number; // ingestion ordinal (SCAN section row)
  spectrumIndex?: number; // mzML id
  tileIdx: number;
  world: [number, number, number]; // marker position (camera-relative world)
}

export interface NearestCtx {
  tidx: TileIndex;
  scans: ScanTable;
  meta: Meta;
  cache: TileCache;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  ui: { gain: number; clampN: number; mode: number; sy: number; floor?: number };
  vp: ArrayLike<number>;
  viewW: number;
  viewH: number;
  cursor: [number, number]; // cursor position in canvas px (D2 distance)
}

function projectPx(ctx: NearestCtx, mz: number, rt: number, y: number): [number, number] | null {
  const x = (mz - ctx.target.mz) * ctx.transform.kx * ctx.transform.sx;
  const z = (rt - ctx.target.rt) * ctx.transform.kz * ctx.transform.sz;
  const m = ctx.vp;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w <= 0) return null;
  const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  return [((cx + 1) / 2) * ctx.viewW, ((1 - cy) / 2) * ctx.viewH];
}

export function nearest(
  ctx: NearestCtx,
  hit: { mz: number; rt: number; world: [number, number, number] },
  drawList: number[],
): PickResult | null {
  const { tidx } = ctx;
  let tile = -1;
  for (const idx of drawList) {
    if (!mzInRange(tidx, idx, hit.mz) || !rtInRange(tidx, idx, hit.rt) || !ctx.cache.has(idx)) continue;
    if (tile < 0 || tidx.level[idx] > tidx.level[tile]) tile = idx;
  }
  if (tile < 0) return null;
  const entry = ctx.cache.get(tile)!;
  const imax = ctx.meta.intensity_max;

  if (entry.kind === "exact") {
    const scanIds = entry.cpu?.scanIds;
    const offs = entry.cpu?.scanOff;
    const counts = entry.cpu?.scanCount;
    const mzs = entry.cpu?.mz;
    const intens = entry.cpu?.inten;
    if (!scanIds || !offs || !counts || !mzs || !intens) return null;
    // D2: the scan whose [rt, rt_end) contains the hit time (tile scan list is
    // rt-sorted; binary search), else the scan with the nearest boundary,
    // plus two scans each side
    let a = 0, b = scanIds.length;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (ctx.scans.rtEnd[scanIds[mid]] <= hit.rt) a = mid + 1;
      else b = mid;
    }
    let slot: number;
    if (a < scanIds.length && ctx.scans.rt[scanIds[a]] <= hit.rt) slot = a;
    else if (a <= 0) slot = 0;
    else if (a >= scanIds.length) slot = scanIds.length - 1;
    else {
      const dPrev = ctx.scans.rt[scanIds[a - 1]] >= hit.rt ? ctx.scans.rt[scanIds[a - 1]] - hit.rt : 0;
      const dNext = ctx.scans.rt[scanIds[a]] - hit.rt;
      slot = dPrev <= dNext ? a - 1 : a;
    }
    let best: PickResult | null = null;
    let bestD = Infinity;
    for (let s = Math.max(0, slot - 2); s <= Math.min(scanIds.length - 1, slot + 2); s++) {
      const ord = scanIds[s];
      const off = offs[s], cnt = counts[s];
      if (!cnt) continue;
      const rt0 = ctx.scans.rt[ord], rt1 = ctx.scans.rtEnd[ord];
      // binary search m/z, up to 32 points each side of the hit
      let c0 = off, c1 = off + cnt;
      while (c0 < c1) {
        const mid = (c0 + c1) >> 1;
        if (mzs[mid] < hit.mz) c0 = mid + 1;
        else c1 = mid;
      }
      for (let p = Math.max(off, c0 - 32); p < Math.min(off + cnt, c0 + 32); p++) {
        const y = surfaceY(intens[p], ctx.ui, imax);
        // cursor anywhere along the block counts as on it: clamp for distance only
        const rtC = Math.min(Math.max(hit.rt, rt0), rt1);
        const px = projectPx(ctx, mzs[p], rtC, y);
        if (!px) continue;
        const d = (px[0] - ctx.cursor[0]) ** 2 + (px[1] - ctx.cursor[1]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = {
            exact: true,
            mz: mzs[p],
            rt: rt0,
            intensity: intens[p],
            scanId: ord,
            spectrumIndex: ctx.scans.spectrumIndex[ord],
            tileIdx: tile,
            world: [
              (mzs[p] - ctx.target.mz) * ctx.transform.kx * ctx.transform.sx,
              y,
              (rt0 - ctx.target.rt) * ctx.transform.kz * ctx.transform.sz,
            ],
          };
        }
      }
    }
    return best;
  }

  // grid: cell-centre approximation
  const w = tidx.gridW[tile];
  const cellMz = (tidx.mzMax[tile] - tidx.mzMin[tile]) / w;
  const rowRt = entry.cpu?.rowRt;
  const plane = entry.cpu?.plane;
  if (!rowRt || !plane) return null;
  const row0 = tidx.rtMin[tile]; // B5: row_rt is seconds relative to rt_min
  let row = tidx.gridH[tile] - 1;
  for (let r = 0; r < tidx.gridH[tile]; r++) {
    if (hit.rt < row0 + rowRt[r]) {
      row = Math.max(0, r - 1);
      break;
    }
  }
  let col = Math.floor((hit.mz - tidx.mzMin[tile]) / cellMz);
  col = Math.max(0, Math.min(w - 1, col));
  const raw = plane[row * 128 + col];
  return {
    exact: false,
    mz: tidx.mzMin[tile] + (col + 0.5) * cellMz,
    rt: row0 + rowRt[row],
    intensity: raw,
    tileIdx: tile,
    world: [hit.world[0], surfaceY(raw, ctx.ui, imax), hit.world[2]],
  };
}

/**
 * The data point whose drawn shape contains the hit (a point on the drawn surface, from the
 * depth pick): its own body or shoulders, or the nearer end of the joined segment between it
 * and the next point. null when the hit is on bare ground (no shape drawn there) or on a
 * grid tile; the caller then uses nearest().
 */
export function pointUnderHit(ctx: SurfaceCtx, hit: { mz: number; rt: number }): PickResult | null {
  const tile = tileAt(ctx, hit.mz, hit.rt);
  if (tile < 0) return null;
  const piece = exactPieceAt(ctx, tile, hit.mz, hit.rt);
  if (piece === null || piece === "empty") return null;
  if (!((heightAt(ctx, hit.mz, hit.rt)?.raw ?? 0) > 0)) return null; // a zero-height stretch is ground
  const { ord, off, count, i, pc, f } = piece;
  // a joined segment (point i to the next point) belongs to the nearer end; the ghost
  // (the next tile's first point) is not in this tile, so its half stays with point i
  const p = pc.h1 === 2 && f > 0.5 && i + 1 < count ? off + i + 1 : off + i;
  const cpu = ctx.cache.get(tile)!.cpu!;
  const mz = cpu.mz![p];
  const intensity = cpu.inten![p];
  const rt = ctx.scans.rt[ord];
  const t = ctx.transform;
  return {
    exact: true,
    mz,
    rt,
    intensity,
    scanId: ord,
    spectrumIndex: ctx.scans.spectrumIndex[ord],
    tileIdx: tile,
    world: [
      (mz - ctx.target.mz) * t.kx * t.sx,
      surfaceY(intensity, ctx.ui, ctx.meta.intensity_max),
      (rt - ctx.target.rt) * t.kz * t.sz,
    ],
  };
}

function mzInRange(t: TileIndex, i: number, mz: number): boolean {
  return mz >= t.mzMin[i] && mz <= t.mzMax[i];
}
function rtInRange(t: TileIndex, i: number, rt: number): boolean {
  return rt >= t.rtMin[i] && rt <= t.rtMax[i];
}
