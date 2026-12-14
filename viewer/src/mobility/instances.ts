import type { Slabs } from "./sum.ts";

export interface MzModel {
  intercept: number;
  slope: number;
}

export function mzOfTof(tof: number, model: MzModel): number {
  const root = model.intercept + model.slope * tof;
  return root * root;
}

/**
 * 1/K0 boundary before scan `boundary` (`0 <= boundary <= nScans`):
 * interior boundaries sit at the midpoint between adjacent scans so neighbouring
 * slabs share an exact edge; the two outer boundaries sit half a scan step beyond
 * scan 0 and scan `nScans - 1`.
 */
function scanBoundaryIm(boundary: number, oneOverK0: Float64Array): number {
  const n = oneOverK0.length;
  if (n === 0) return 0;
  if (n === 1) {
    return boundary <= 0 ? oneOverK0[0] + 0.005 : oneOverK0[0] - 0.005;
  }
  if (boundary <= 0) {
    return oneOverK0[0] + 0.5 * (oneOverK0[0] - oneOverK0[1]);
  }
  if (boundary >= n) {
    return oneOverK0[n - 1] + 0.5 * (oneOverK0[n - 1] - oneOverK0[n - 2]);
  }
  return 0.5 * (oneOverK0[boundary - 1] + oneOverK0[boundary]);
}

/** Lowest and highest 1/K0 edges of a slab covering scans `s0 .. s1` (inclusive). */
export function slabImEdges(
  s0: number,
  s1: number,
  oneOverK0: Float64Array,
): { lo: number; hi: number } {
  const a = scanBoundaryIm(s0, oneOverK0);
  const b = scanBoundaryIm(s1 + 1, oneOverK0);
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
}

/** Overall 1/K0 outer bounds across all `0 .. oneOverK0.length - 1` scans. */
export function imBounds(oneOverK0: Float64Array): { imLo: number; imHi: number } {
  if (oneOverK0.length === 0) return { imLo: 0, imHi: 1 };
  const { lo, hi } = slabImEdges(0, oneOverK0.length - 1, oneOverK0);
  return { imLo: lo, imHi: hi };
}

/**
 * Builds the `ExactRenderer` instance buffer `[dummy, slab 0 points…, …, dummy]`,
 * 4 floats per record `(mz - mzOrigin, intensity, t0, t1)` with dummy `t0 = t1 = -1`
 * and no ghost records (PLAN_MOBILITY 3.1).
 */
export function buildInstances(
  slabs: Slabs,
  model: MzModel,
  oneOverK0: Float64Array,
  mzOrigin: number,
  imOrigin: number,
): Float32Array {
  const nPoints = slabs.tof.length;
  const nSlabs = slabs.scan0.length;
  const inst = new Float32Array((nPoints + 2) * 4);
  inst[2] = -1;
  inst[3] = -1;

  let r = 1;
  for (let g = 0; g < nSlabs; g++) {
    const p0 = slabs.slabOffset[g];
    const p1 = slabs.slabOffset[g + 1];
    if (p0 >= p1) continue;
    const { lo, hi } = slabImEdges(slabs.scan0[g], slabs.scan1[g], oneOverK0);
    const t0 = Math.max(0, lo - imOrigin);
    const t1 = Math.max(t0, hi - imOrigin);
    for (let p = p0; p < p1; p++) {
      const mz = mzOfTof(slabs.tof[p], model);
      inst[r * 4 + 0] = mz - mzOrigin;
      inst[r * 4 + 1] = slabs.intensity[p];
      inst[r * 4 + 2] = t0;
      inst[r * 4 + 3] = t1;
      r++;
    }
  }
  inst[r * 4 + 2] = -1;
  inst[r * 4 + 3] = -1;
  return inst;
}

/** One MS1 frame for the magnify lens: its slabs and the time interval it owns (seconds). */
export interface LensFrame {
  slabs: Slabs;
  rt0: number;
  rt1: number;
}

/**
 * Builds the `ExactRenderer` instance buffer for the main view's magnify lens: each
 * frame's slabs are laid side by side across the frame's own time interval, 1/K0
 * increasing with time (slab edges at their share of the overall 1/K0 range), so the
 * lens's time stretch spreads them out. Same record layout as buildInstances:
 * `(mz - mzOrigin, intensity, t0 - rtOrigin, t1 - rtOrigin)` between two dummies.
 */
export function buildLensInstances(
  frames: LensFrame[],
  model: MzModel,
  oneOverK0: Float64Array,
  mzOrigin: number,
  rtOrigin: number,
): Float32Array {
  let nPoints = 0;
  for (const f of frames) nPoints += f.slabs.tof.length;
  const inst = new Float32Array((nPoints + 2) * 4);
  inst[2] = -1;
  inst[3] = -1;
  const { imLo, imHi } = imBounds(oneOverK0);
  const span = imHi - imLo || 1;
  let r = 1;
  for (const f of frames) {
    const slabs = f.slabs;
    for (let g = 0; g < slabs.scan0.length; g++) {
      const p0 = slabs.slabOffset[g];
      const p1 = slabs.slabOffset[g + 1];
      if (p0 >= p1) continue;
      const { lo, hi } = slabImEdges(slabs.scan0[g], slabs.scan1[g], oneOverK0);
      const t0 = f.rt0 + ((lo - imLo) / span) * (f.rt1 - f.rt0) - rtOrigin;
      const t1 = f.rt0 + ((hi - imLo) / span) * (f.rt1 - f.rt0) - rtOrigin;
      for (let p = p0; p < p1; p++) {
        inst[r * 4 + 0] = mzOfTof(slabs.tof[p], model) - mzOrigin;
        inst[r * 4 + 1] = slabs.intensity[p];
        inst[r * 4 + 2] = t0;
        inst[r * 4 + 3] = t1;
        r++;
      }
    }
  }
  inst[r * 4 + 2] = -1;
  inst[r * 4 + 3] = -1;
  return inst;
}
