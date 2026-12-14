import { mzOfTof, slabImEdges, type MzModel } from "./instances.ts";
import type { Slabs } from "./sum.ts";

export interface MobilityPick {
  mz: number;
  im: number;
  intensity: number;
  scan0: number;
  scan1: number;
}

/**
 * Finds the slab whose 1/K0 edges contain `im`, then the point in that slab
 * nearest `mz` within `mzTol` (PLAN_MOBILITY 3.1).
 */
export function nearestPoint(
  slabs: Slabs,
  model: MzModel,
  oneOverK0: Float64Array,
  mz: number,
  im: number,
  mzTol: number,
): MobilityPick | null {
  if (!Number.isFinite(mz) || !Number.isFinite(im) || !(mzTol >= 0)) return null;
  const nSlabs = slabs.scan0.length;
  let foundSlab = -1;
  for (let g = 0; g < nSlabs; g++) {
    const { lo, hi } = slabImEdges(slabs.scan0[g], slabs.scan1[g], oneOverK0);
    if (im >= lo && im <= hi) {
      foundSlab = g;
      break;
    }
  }
  if (foundSlab < 0) return null;

  const p0 = slabs.slabOffset[foundSlab];
  const p1 = slabs.slabOffset[foundSlab + 1];
  if (p0 >= p1) return null;

  // Binary search for the first point in p0..p1 with pointMz >= mz
  let lo = p0;
  let hi = p1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (mzOfTof(slabs.tof[mid], model) < mz) lo = mid + 1;
    else hi = mid;
  }

  let bestIdx = -1;
  let bestMz = 0;
  let bestDist = Infinity;
  if (lo < p1) {
    const m = mzOfTof(slabs.tof[lo], model);
    const d = Math.abs(m - mz);
    bestIdx = lo;
    bestMz = m;
    bestDist = d;
  }
  if (lo > p0) {
    const prev = lo - 1;
    const m = mzOfTof(slabs.tof[prev], model);
    const d = Math.abs(m - mz);
    if (d <= bestDist) {
      bestIdx = prev;
      bestMz = m;
      bestDist = d;
    }
  }
  if (bestIdx < 0 || bestDist > mzTol) return null;

  const s0 = slabs.scan0[foundSlab];
  const s1 = slabs.scan1[foundSlab];
  return {
    mz: bestMz,
    im: 0.5 * (oneOverK0[s0] + oneOverK0[s1]),
    intensity: slabs.intensity[bestIdx],
    scan0: s0,
    scan1: s1,
  };
}
