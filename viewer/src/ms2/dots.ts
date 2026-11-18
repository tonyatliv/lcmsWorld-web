import { lowerBoundRt, type Ms2Index } from "../format/ms2.ts";

/**
 * MS2 view 1.1 item 5: precursor dots on the ground. The visible-precursor
 * count comes from the index alone (binary search on RT, then an m/z test),
 * and stops counting once the cap is passed - "more than 3000: no dots and no
 * cost" does not mean scanning every row.
 */

export const MS2_DOT_CAP = 3000;

export interface DotRegion {
  mz0: number;
  mz1: number;
  rt0: number;
  rt1: number;
}

/**
 * Precursors inside the region. Returns a number > cap as soon as the cap is
 * passed (the caller then draws nothing), so the cost of a zoomed-out view is
 * cap iterations, not the whole index.
 */
export function visibleMs2Count(ix: Ms2Index, reg: DotRegion, cap = MS2_DOT_CAP): number {
  const i0 = lowerBoundRt(ix.rt, reg.rt0);
  let n = 0;
  for (let i = i0; i < ix.rt.length && ix.rt[i] <= reg.rt1; i++) {
    const mz = ix.precursorMz[i];
    if (mz >= reg.mz0 && mz <= reg.mz1) {
      n++;
      if (n > cap) return n;
    }
  }
  return n;
}

/** Ground-plane (m/z, RT) of each visible precursor, in index order. */
export function visibleMs2Points(ix: Ms2Index, reg: DotRegion): { mz: number; rt: number }[] {
  const i0 = lowerBoundRt(ix.rt, reg.rt0);
  const out: { mz: number; rt: number }[] = [];
  for (let i = i0; i < ix.rt.length && ix.rt[i] <= reg.rt1; i++) {
    const mz = ix.precursorMz[i];
    if (mz >= reg.mz0 && mz <= reg.mz1) out.push({ mz, rt: ix.rt[i] });
  }
  return out;
}
