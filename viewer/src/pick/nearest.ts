import type { Meta } from "../format/meta.ts";
import type { ScanTable } from "../format/scans.ts";
import type { TileIndex } from "../format/tidx.ts";
import type { TileCache } from "../tiles/Cache.ts";
import type { WorldTransform } from "../coords.ts";
import { surfaceY } from "./surface.ts";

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
  ui: { gain: number; clampN: number; mode: number; sy: number };
  vp: ArrayLike<number>;
  viewW: number;
  viewH: number;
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
  const hitPx = projectPx(ctx, hit.mz, hit.rt, hit.world[1]);
  if (!hitPx) return null;

  if (entry.kind === "exact") {
    const scanIds = entry.cpu?.scanIds;
    const offs = entry.cpu?.scanOff;
    const counts = entry.cpu?.scanCount;
    const mzs = entry.cpu?.mz;
    const intens = entry.cpu?.inten;
    if (!scanIds || !offs || !counts || !mzs || !intens) return null;
    // scan containing the hit, plus its two neighbours in this tile
    let slot = -1;
    for (let s = 0; s < scanIds.length; s++) {
      const o = scanIds[s];
      if (ctx.scans.rt[o] <= hit.rt && hit.rt <= ctx.scans.rtEnd[o]) {
        slot = s;
        break;
      }
    }
    let best: PickResult | null = null;
    let bestD = Infinity;
    for (let s = Math.max(0, slot - 1); s <= Math.min(scanIds.length - 1, slot + 1); s++) {
      const ord = scanIds[s];
      const rt0 = ctx.scans.rt[ord];
      for (let p = offs[s]; p < offs[s] + counts[s]; p++) {
        const y = surfaceY(intens[p], ctx.ui, imax);
        const px = projectPx(ctx, mzs[p], hit.rt, y); // sticks run to rt1; use hit rt
        if (!px) continue;
        const d = (px[0] - hitPx[0]) ** 2 + (px[1] - hitPx[1]) ** 2;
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
            world: [hit.world[0], y, hit.world[2]],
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

function mzInRange(t: TileIndex, i: number, mz: number): boolean {
  return mz >= t.mzMin[i] && mz <= t.mzMax[i];
}
function rtInRange(t: TileIndex, i: number, rt: number): boolean {
  return rt >= t.rtMin[i] && rt <= t.rtMax[i];
}
