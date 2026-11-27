/**
 * Exact-level geometry, revision 2 (PLAN_FIX2 E2). This file is the single written
 * statement of the shape rule in TypeScript. The vertex shader in ExactRenderer.ts
 * mirrors it, and pick/surface.ts calls it.
 *
 * For each real point A of a scan (points sorted by m/z) up to two pieces are drawn:
 *   right piece: A joined to the next point B        (x from A to B, height A -> B)
 *                or a falling shoulder to zero       (when the gap to B is above zeroGap,
 *                                                     or there is no next point)
 *   left piece:  a rising shoulder from zero         (only when A is not joined to the
 *                                                     previous point)
 * "Next point" of the last real point of a scan in a tile is the scan's ghost point
 * (the next point of that scan beyond the tile), when the file has one.
 */

export interface ShapeParams {
  /** Z: pairs further apart than this (m/z) are not joined. 0 or less = join every pair. */
  zeroGap: number;
  /** A shoulder is never narrower than this (m/z units; half a pixel). */
  minHalfWidthMz: number;
  /** True when the tile carries ghost points (format with ghosts). */
  hasGhosts: boolean;
}

/** Widest shoulder, m/z (C++ MZLoader.cpp: previous_zero_distance / 2). */
export const SHOULDER_MAX_MZ = 0.05;

/** h: 0 = zero height, 1 = this point's height, 2 = the next point's (or ghost's) height. */
export interface Piece {
  x0: number;
  x1: number;
  h0: 0 | 1;
  h1: 0 | 1 | 2;
}

function joined(gap: number, p: ShapeParams): boolean {
  return p.zeroGap <= 0 || gap <= p.zeroGap;
}

/**
 * Pieces for point i of the scan slice mz[off .. off+count).
 * ghostMz: m/z of the scan's ghost point, or NaN when there is none.
 */
export function pieces(
  mz: Float64Array,
  off: number,
  count: number,
  i: number,
  ghostMz: number,
  p: ShapeParams,
): Piece[] {
  const a = mz[off + i];
  const next = i + 1 < count ? mz[off + i + 1] : ghostMz; // NaN when absent
  const prev = i > 0 ? mz[off + i - 1] : NaN;
  const out: Piece[] = [];

  // right piece
  if (!Number.isNaN(next) && joined(next - a, p)) {
    out.push({ x0: a, x1: next, h0: 1, h1: 2 });
  } else {
    const s = Number.isNaN(next) ? SHOULDER_MAX_MZ : Math.min((next - a) / 2, SHOULDER_MAX_MZ);
    out.push({ x0: a, x1: a + Math.max(s, p.minHalfWidthMz), h0: 1, h1: 0 });
  }

  // left piece
  if (!Number.isNaN(prev)) {
    if (!joined(a - prev, p)) {
      const s = Math.min((a - prev) / 2, SHOULDER_MAX_MZ);
      out.push({ x0: a - Math.max(s, p.minHalfWidthMz), x1: a, h0: 0, h1: 1 });
    }
  } else if (!p.hasGhosts) {
    out.push({ x0: a - Math.max(SHOULDER_MAX_MZ, p.minHalfWidthMz), x1: a, h0: 0, h1: 1 });
  }
  return out;
}

/** The piece covering m/z x, and the point it belongs to; null where nothing is drawn. */
export function pieceAt(
  mz: Float64Array,
  off: number,
  count: number,
  ghostMz: number,
  x: number,
  p: ShapeParams,
): { i: number; pc: Piece } | null {
  // lo = number of points with m/z < x
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (mz[off + mid] < x) lo = mid + 1;
    else hi = mid;
  }
  // Only the points next to x can cover it: the two below and the two at or above.
  // Prefer a joined piece (h1 === 2) over a shoulder when both cover x.
  let best: { i: number; pc: Piece } | null = null;
  for (let i = Math.max(0, lo - 2); i < Math.min(count, lo + 2); i++) {
    for (const pc of pieces(mz, off, count, i, ghostMz, p)) {
      if (x < pc.x0 || x > pc.x1) continue;
      if (pc.h1 === 2) return { i, pc };
      if (!best) best = { i, pc };
    }
  }
  return best;
}

/**
 * Height at m/z x within the scan slice, interpolated in the same units as `heights`
 * (pass world heights, not raw intensities). 0 where nothing is drawn.
 * ghostHeight: height of the ghost point (ignored when ghostMz is NaN).
 */
export function heightAt(
  mz: Float64Array,
  heights: ArrayLike<number>,
  off: number,
  count: number,
  ghostMz: number,
  ghostHeight: number,
  x: number,
  p: ShapeParams,
): number {
  const found = pieceAt(mz, off, count, ghostMz, x, p);
  if (!found) return 0;
  const { i, pc } = found;
  const own = heights[off + i];
  const nextH = i + 1 < count ? heights[off + i + 1] : ghostHeight;
  const h0 = pc.h0 === 0 ? 0 : own;
  const h1 = pc.h1 === 0 ? 0 : pc.h1 === 1 ? own : nextH;
  const f = pc.x1 > pc.x0 ? (x - pc.x0) / (pc.x1 - pc.x0) : 0;
  return h0 + (h1 - h0) * f;
}
