/**
 * Exact-level geometry (D1, F7): the up-to-two pieces drawn for each point of a
 * scan slice. Reference implementation shared by the GPU vertex shader (which
 * mirrors this logic) and pick/surface.ts.
 */

export interface ShapeParams {
  joinGap: number; // G: META.gap_mz for profile/mixed, 0 for centroid
  shoulder: number; // S0: gap_mz/5 profile/mixed, CENTROID_SHOULDER_MZ centroid
  profile: boolean;
  minHalfWidthMz: number; // never narrower than half a pixel, in mz units
}

export const CENTROID_SHOULDER_MZ = 0.02;

/** h: 0 = zero height, 1 = this point, 2 = the next point of the same scan. */
export interface Piece {
  x0: number;
  x1: number;
  h0: 0 | 1;
  h1: 0 | 1 | 2;
}

function halfPixel(width: number, minHalf: number): number {
  return Math.max(width, minHalf);
}

/** The up-to-two pieces drawn for point i of a scan slice [off, off+count). */
export function pieces(
  mz: Float64Array,
  off: number,
  count: number,
  i: number,
  p: ShapeParams,
): Piece[] {
  const a = mz[off + i];
  const hasB = i + 1 < count;
  const hasP = i > 0;
  const b = hasB ? mz[off + i + 1] : NaN;
  const pv = hasP ? mz[off + i - 1] : NaN;
  const out: Piece[] = [];

  // right side: segment, falling shoulder, cap or end shoulder
  if (hasB && p.joinGap > 0 && b - a <= p.joinGap) {
    out.push({ x0: a, x1: b, h0: 1, h1: 2 });
  } else if (hasB) {
    const w = halfPixel(Math.min((b - a) / 2, p.shoulder), p.minHalfWidthMz);
    out.push({ x0: a, x1: a + w, h0: 1, h1: 0 });
  } else if (p.profile) {
    out.push({ x0: a, x1: a + halfPixel(p.shoulder / 2, p.minHalfWidthMz), h0: 1, h1: 1 });
  } else {
    out.push({ x0: a, x1: a + halfPixel(p.shoulder, p.minHalfWidthMz), h0: 1, h1: 0 });
  }

  // left side: nothing when joined to P (P's segment covers it); otherwise a
  // rising shoulder, a cap (neighbour absent, profile) or an end shoulder.
  if (hasP) {
    if (!(p.joinGap > 0 && a - pv <= p.joinGap)) {
      const w = halfPixel(Math.min((a - pv) / 2, p.shoulder), p.minHalfWidthMz);
      out.push({ x0: a - w, x1: a, h0: 0, h1: 1 });
    }
  } else if (p.profile) {
    out.push({ x0: a - halfPixel(p.shoulder / 2, p.minHalfWidthMz), x1: a, h0: 1, h1: 1 });
  } else {
    out.push({ x0: a - halfPixel(p.shoulder, p.minHalfWidthMz), x1: a, h0: 0, h1: 1 });
  }
  return out;
}

/** The piece of point i that covers x, or null where nothing is drawn. */
export function pieceAt(
  mz: Float64Array,
  off: number,
  count: number,
  x: number,
  p: ShapeParams,
): { i: number; pc: Piece } | null {
  // candidates: any point whose pieces can reach x. mz is sorted, so walk out
  // from the binary-search position while still within the maximum piece span.
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (mz[off + mid] < x) lo = mid + 1;
    else hi = mid;
  }
  const maxSpan = Math.max(p.joinGap, p.shoulder, p.minHalfWidthMz) + 1e-9;
  let first = lo;
  while (first > 0 && x - mz[off + first - 1] <= maxSpan) first--;
  let last = lo;
  while (last < count && mz[off + last] - x <= maxSpan) last++;
  for (let i = first; i < last; i++) {
    for (const pc of pieces(mz, off, count, i, p)) {
      if (x >= pc.x0 && x <= pc.x1) return { i, pc };
    }
  }
  return null;
}

/** World-height fraction at m/z `x` within the scan slice (0 where nothing is drawn). */
export function heightAt(
  mz: Float64Array,
  heights: Float64Array,
  off: number,
  count: number,
  x: number,
  p: ShapeParams,
): number {
  const found = pieceAt(mz, off, count, x, p);
  if (!found) return 0;
  const { i, pc } = found;
  const h0v = pc.h0 === 0 ? 0 : heights[off + i];
  const h1v = pc.h1 === 0 ? 0 : pc.h1 === 1 ? heights[off + i] : heights[off + i + 1];
  const f = pc.x1 > pc.x0 ? (x - pc.x0) / (pc.x1 - pc.x0) : 0;
  return h0v + (h1v - h0v) * f;
}
