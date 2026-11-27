import { heightAt, surfaceY, tileAt, type SurfaceCtx } from "../pick/surface.ts";

/**
 * Secret flight mode: the tallest drawn surface inside a data rectangle.
 *
 * Point samples miss real peaks: a centroid or narrow profile peak is far
 * narrower in m/z than any sensible spacing of sample points on an airframe,
 * so the aircraft slipped through tall, thin peaks. Here the rectangle swept
 * by a short piece of airframe is searched directly in the tile data: the
 * drawn surface is piecewise linear between points (exactShape.ts), so its
 * maximum over an interval is at a point inside it (widened by the drawn
 * minimum shoulder) or at the interval's ends. Grid tiles are drawn as a mesh
 * through the cell centres, so the same holds for their vertices and edges.
 */

/**
 * A bucket grid over the data saying which drawn tiles cover each patch, so a
 * point lookup checks a handful of tiles instead of the whole draw list (which
 * grows with the file: large files draw hundreds of tiles). Build once per
 * batch of queries (a ring's placement, a frame's collisions).
 */
export interface TileLookup {
  mz0: number;
  rt0: number;
  cw: number;
  ch: number;
  n: number;
  cells: number[][];
}

const LOOKUP_N = 64;

export function withTileLookup<T extends SurfaceCtx>(ctx: T): T & { lookup: TileLookup } {
  const { tidx } = ctx;
  const mz0 = ctx.meta.mz_min, mz1 = ctx.meta.mz_max, rt0 = ctx.meta.rt_min, rt1 = ctx.meta.rt_max;
  const n = LOOKUP_N;
  const cw = (mz1 - mz0) / n || 1;
  const ch = (rt1 - rt0) / n || 1;
  const cells: number[][] = Array.from({ length: n * n }, () => []);
  const seen = new Set<number>();
  const clampI = (v: number): number => Math.max(0, Math.min(n - 1, v));
  for (const idx of ctx.drawList) {
    if (seen.has(idx) || !ctx.cache.has(idx)) continue;
    seen.add(idx);
    const i0 = clampI(Math.floor((tidx.mzMin[idx] - mz0) / cw)), i1 = clampI(Math.floor((tidx.mzMax[idx] - mz0) / cw));
    const j0 = clampI(Math.floor((tidx.rtMin[idx] - rt0) / ch)), j1 = clampI(Math.floor((tidx.rtMax[idx] - rt0) / ch));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells[j * n + i].push(idx);
  }
  return { ...ctx, lookup: { mz0, rt0, cw, ch, n, cells } };
}

/** the finest drawn tile containing (mz, rt): through the lookup when there is one */
function findTile(ctx: SurfaceCtx & { lookup?: TileLookup }, mz: number, rt: number): number {
  const L = ctx.lookup;
  if (!L) return tileAt(ctx, mz, rt);
  const i = Math.max(0, Math.min(L.n - 1, Math.floor((mz - L.mz0) / L.cw)));
  const j = Math.max(0, Math.min(L.n - 1, Math.floor((rt - L.rt0) / L.ch)));
  const { tidx } = ctx;
  let best = -1;
  for (const idx of L.cells[j * L.n + i]) {
    if (mz < tidx.mzMin[idx] || mz > tidx.mzMax[idx] || rt < tidx.rtMin[idx] || rt > tidx.rtMax[idx]) continue;
    if (best < 0 || tidx.level[idx] > tidx.level[best]) best = idx;
  }
  return best;
}

export interface RectHit {
  y: number;
  raw: number;
  mz: number;
  rt: number;
}

const BLOCK_SHIFT = 5;
const BLOCK = 1 << BLOCK_SHIFT;
const BLOCK_MASK = BLOCK - 1;
/** per exact tile's intensity array (a new array when the tile is reloaded): the maximum of each block of 32 points */
const blockCache = new WeakMap<object, Float32Array>();
function blockMax(inten: ArrayLike<number> & object): Float32Array {
  let bm = blockCache.get(inten);
  if (bm) return bm;
  bm = new Float32Array(Math.ceil(inten.length / BLOCK));
  for (let i = 0; i < inten.length; i++) {
    const k = i >> BLOCK_SHIFT;
    if (inten[i] > bm[k]) bm[k] = inten[i];
  }
  blockCache.set(inten, bm);
  return bm;
}

/** first index in [lo, hi) with arr[i] > v */
function upperBound(arr: ArrayLike<number>, lo: number, hi: number, v: number): number {
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** first index in [lo, hi) with arr[i] >= v */
function lowerBound(arr: ArrayLike<number>, lo: number, hi: number, v: number): number {
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * `cells`: for grid tiles, count every cell the rectangle touches at its full
 * value (each cell is the tallest point inside it), not the drawn mesh. That is
 * never lower than anything finer tiles will show there, so placements made
 * from coarse tiles stay clear when the detail arrives (collisions use the
 * drawn mesh: cells = false).
 */
export function maxInRect(ctx: SurfaceCtx & { lookup?: TileLookup }, mz0: number, mz1: number, rt0: number, rt1: number, cells = false): RectHit | null {
  const { tidx, scans, meta, ui } = ctx;
  const imax = meta.intensity_max;
  let best: RectHit | null = null;
  const take = (raw: number, mz: number, rt: number): void => {
    const y = surfaceY(raw, ui, imax);
    if (!best || y > best.y) best = { y, raw, mz, rt };
  };
  // the finest drawn tile at the corners and the centre (the rectangle is small: a piece of airframe)
  const mzc = (mz0 + mz1) / 2;
  const rtc = (rt0 + rt1) / 2;
  const tiles = new Set<number>();
  for (const [m, r] of [[mz0, rt0], [mz1, rt0], [mz0, rt1], [mz1, rt1], [mzc, rtc]]) {
    const t = findTile(ctx, m, r);
    if (t >= 0) tiles.add(t);
  }
  const half = ctx.stickHalfMz; // drawn minimum shoulder: thin peaks look (and are) this wide
  for (const idx of tiles) {
    const e = ctx.cache.get(idx);
    const cpu = e?.cpu;
    if (!e || !cpu) continue;
    const tm0 = Math.max(mz0 - half, tidx.mzMin[idx]);
    const tm1 = Math.min(mz1 + half, tidx.mzMax[idx]);
    const tr0 = Math.max(rt0, tidx.rtMin[idx]);
    const tr1 = Math.min(rt1, tidx.rtMax[idx]);
    if (tm0 > tm1 || tr0 > tr1) continue;
    if (e.kind === "grid") {
      // drawn as a mesh through one vertex per cell (GridRenderer.ts): vertex i sits at the
      // cell centre, except the first and last, which sit on the tile edges; rows at row_rt
      const plane = cpu.plane;
      const rowRt = cpu.rowRt;
      if (!plane || !rowRt) continue;
      const w = tidx.gridW[idx];
      const h = tidx.gridH[idx];
      const mzA = tidx.mzMin[idx];
      const cell = (tidx.mzMax[idx] - mzA) / w;
      const vmz = (i: number): number => (i <= 0 ? mzA : i >= w - 1 ? mzA + w * cell : mzA + (i + 0.5) * cell);
      const vrt = (r: number): number => (r <= 0 ? tidx.rtMin[idx] : r >= h - 1 ? tidx.rtMax[idx] : tidx.rtMin[idx] + rowRt[r]);
      const val = (i: number, r: number): number => plane[r * 128 + i];
      if (cells) {
        const c0 = Math.max(0, Math.min(w - 1, Math.floor((tm0 - mzA) / cell)));
        const c1 = Math.max(0, Math.min(w - 1, Math.floor((tm1 - mzA) / cell)));
        for (let r = 0; r < h; r++) {
          // a row covers from midway to the previous row's time to midway to the next
          const ra = r <= 0 ? tidx.rtMin[idx] : (vrt(r - 1) + vrt(r)) / 2;
          const rb = r >= h - 1 ? tidx.rtMax[idx] : (vrt(r) + vrt(r + 1)) / 2;
          if (rb < tr0 || ra > tr1) continue;
          for (let c = c0; c <= c1; c++) {
            const raw = val(c, r);
            if (raw > 0) take(raw, mzA + (c + 0.5) * cell, vrt(r));
          }
        }
        continue;
      }
      // vertices inside the rectangle
      for (let r = 0; r < h; r++) {
        const rt = vrt(r);
        if (rt < tr0 || rt > tr1) continue;
        for (let i = 0; i < w; i++) {
          const mz = vmz(i);
          if (mz < tm0 || mz > tm1) continue;
          const raw = val(i, r);
          if (raw > 0) take(raw, mz, rt);
        }
      }
      // the surface along the rectangle's edges: bilinear between the four vertices around a point
      const at = (mz: number, rt: number): void => {
        let i = 0;
        while (i < w - 2 && vmz(i + 1) < mz) i++;
        let r = 0;
        while (r < h - 2 && vrt(r + 1) < rt) r++;
        const i1 = Math.min(w - 1, i + 1);
        const r1 = Math.min(h - 1, r + 1);
        const fx = i1 > i ? Math.min(1, Math.max(0, (mz - vmz(i)) / (vmz(i1) - vmz(i)))) : 0;
        const fr = r1 > r ? Math.min(1, Math.max(0, (rt - vrt(r)) / (vrt(r1) - vrt(r)))) : 0;
        const top = val(i, r) + (val(i1, r) - val(i, r)) * fx;
        const bot = val(i, r1) + (val(i1, r1) - val(i, r1)) * fx;
        const raw = top + (bot - top) * fr;
        if (raw > 0) take(raw, mz, rt);
      };
      const ms = [tm0, (tm0 + tm1) / 2, tm1];
      const rs = [tr0, (tr0 + tr1) / 2, tr1];
      for (const mz of ms) for (const rt of rs) at(mz, rt);
    } else {
      const ids = cpu.scanIds;
      const off = cpu.scanOff;
      const cnt = cpu.scanCount;
      const mzs = cpu.mz;
      const inten = cpu.inten;
      if (!ids || !off || !cnt || !mzs || !inten) continue;
      const bm = blockMax(inten);
      for (let s = 0; s < ids.length; s++) {
        const ord = ids[s];
        if (scans.rtEnd[ord] < tr0 || scans.rt[ord] > tr1) continue;
        const a = off[s];
        const b = a + cnt[s];
        const i0 = lowerBound(mzs, a, b, tm0);
        const i1 = upperBound(mzs, i0, b, tm1); // first point past the interval
        const rt = scans.rt[ord];
        // dense profile scans have thousands of points: whole blocks are skipped unless their
        // maximum could beat the best so far (exactly the same answer as visiting every point)
        let i = i0;
        while (i < i1) {
          if ((i & BLOCK_MASK) === 0 && i + BLOCK <= i1) {
            const k = i >> BLOCK_SHIFT;
            const bestRaw = best ? (best as RectHit).raw : 0;
            if (bm[k] <= bestRaw) {
              i += BLOCK;
              continue;
            }
            for (const end = i + BLOCK; i < end; i++) if (inten[i] > 0) take(inten[i], mzs[i], rt);
            continue;
          }
          if (inten[i] > 0) take(inten[i], mzs[i], rt);
          i++;
        }
      }
    }
  }
  // the ends of the interval (a slope or shoulder crossing the edge)
  for (const m of [mz0, mz1]) {
    // heightAt finds its own tile by scanning the draw list: hand it just the one tile
    const t = findTile(ctx, m, rtc);
    if (t < 0) continue;
    const hit = heightAt(ctx.lookup ? { ...ctx, drawList: [t] } : ctx, m, rtc);
    // exact tiles only: for grids heightAt gives the nearest cell, not the drawn mesh (done above)
    if (hit && hit.kind === "exact" && (!best || hit.y > (best as RectHit).y)) best = { y: hit.y, raw: hit.raw, mz: m, rt: rtc };
  }
  return best;
}
