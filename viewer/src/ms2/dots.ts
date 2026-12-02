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

/** About this many precursor markers on screen at once (user, 2026-11-18: 100-300). */
export const MS2_DOT_TARGET = 200;
/** Hard ceiling on drawn markers. */
export const MS2_DOT_MAX = 300;
/** Smallest spacing: markers this close are the same spot on screen. */
export const MS2_DOT_MIN_PX_FLOOR = 3;
/** Default spacing argument of thinPrecursors (tests); the viewer uses dotSpacingPx. */
export const MS2_DOT_MIN_PX = 12;

/**
 * Marker spacing for the current view: with more than MS2_DOT_TARGET precursors
 * in view, space them so that about that many fit on the screen; with fewer
 * (zoomed in), draw them all, only merging markers that land on the same spot.
 */
export function dotSpacingPx(viewW: number, viewH: number, visible: number): number {
  if (visible <= MS2_DOT_TARGET) return MS2_DOT_MIN_PX_FLOOR;
  return Math.max(MS2_DOT_MIN_PX_FLOOR, Math.sqrt((viewW * viewH) / MS2_DOT_TARGET) * 0.75);
}

/**
 * Ground (m/z, RT) -> CSS pixels as a ratio of linear forms (a perspective
 * projection of the y = 0 plane): X = (xm*mz + xr*rt + x0) / W, Y = (ym*mz +
 * yr*rt + y0) / W, W = wm*mz + wr*rt + w0; W <= 0 is behind the camera.
 */
export interface GroundProjection {
  xm: number; xr: number; x0: number;
  ym: number; yr: number; y0: number;
  wm: number; wr: number; w0: number;
}

/**
 * Quadtree over the precursors' (m/z, RT), built once per file (user,
 * 2026-11-18). Each node stores its bounds and a representative: its most
 * intense precursor (ties: the lower index row). Drawing walks down from the
 * root; once a node is smaller on screen than the spacing, only its
 * representative is a candidate and its neighbours inside are never looked at,
 * so the cost follows the number of crosses that fit on screen, not the number
 * of precursors in the file.
 */
export interface PrecursorTree {
  mz0: Float64Array;
  mz1: Float64Array;
  rt0: Float64Array;
  rt1: Float64Array;
  /** 4 children per node, -1 = none; a node with no children is a leaf */
  child: Int32Array;
  rep: Int32Array;
  /** leaf rows: rows[leafStart[n] .. leafStart[n] + leafCount[n]) */
  leafStart: Int32Array;
  leafCount: Int32Array;
  rows: Uint32Array;
  count: number;
}

const LEAF_ROWS = 8;
const MAX_TREE_DEPTH = 24;

export function buildPrecursorTree(ix: Ms2Index): PrecursorTree {
  const mz0: number[] = [];
  const mz1: number[] = [];
  const rt0: number[] = [];
  const rt1: number[] = [];
  const child: number[] = [];
  const rep: number[] = [];
  const leafStart: number[] = [];
  const leafCount: number[] = [];
  const leafRows: number[] = [];
  const pm = ix.precursorMz;
  const rt = ix.rt;
  const inten = ix.precursorIntensity;
  const all: number[] = [];
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let i = 0; i < ix.count; i++) {
    const m = pm[i];
    const r = rt[i];
    if (!Number.isFinite(m) || !Number.isFinite(r)) continue;
    all.push(i);
    if (m < a0) a0 = m;
    if (m > a1) a1 = m;
    if (r < b0) b0 = r;
    if (r > b1) b1 = r;
  }
  const build = (rows: number[], x0: number, x1: number, y0: number, y1: number, depth: number): number => {
    const id = mz0.length;
    mz0.push(x0); mz1.push(x1); rt0.push(y0); rt1.push(y1);
    child.push(-1, -1, -1, -1);
    let best = rows[0];
    for (const r of rows) {
      const v = inten[r] || 0;
      const bv = inten[best] || 0;
      if (v > bv || (v === bv && r < best)) best = r;
    }
    rep.push(best);
    leafStart.push(-1);
    leafCount.push(0);
    if (rows.length <= LEAF_ROWS || depth >= MAX_TREE_DEPTH) {
      leafStart[id] = leafRows.length;
      leafCount[id] = rows.length;
      for (const r of rows) leafRows.push(r);
      return id;
    }
    const xm = (x0 + x1) / 2;
    const ym = (y0 + y1) / 2;
    const q: number[][] = [[], [], [], []];
    for (const r of rows) q[(pm[r] >= xm ? 1 : 0) + (rt[r] >= ym ? 2 : 0)].push(r);
    if (q.filter((x) => x.length > 0).length === 1 && x1 - x0 < 1e-9 && y1 - y0 < 1e-9) {
      leafStart[id] = leafRows.length;
      leafCount[id] = rows.length;
      for (const r of rows) leafRows.push(r);
      return id;
    }
    for (let k = 0; k < 4; k++) {
      if (q[k].length === 0) continue;
      const cx0 = k & 1 ? xm : x0;
      const cx1 = k & 1 ? x1 : xm;
      const cy0 = k & 2 ? ym : y0;
      const cy1 = k & 2 ? y1 : ym;
      child[id * 4 + k] = build(q[k], cx0, cx1, cy0, cy1, depth + 1);
    }
    return id;
  };
  if (all.length > 0) build(all, a0, a1, b0, b1, 0);
  return {
    mz0: Float64Array.from(mz0),
    mz1: Float64Array.from(mz1),
    rt0: Float64Array.from(rt0),
    rt1: Float64Array.from(rt1),
    child: Int32Array.from(child),
    rep: Int32Array.from(rep),
    leafStart: Int32Array.from(leafStart),
    leafCount: Int32Array.from(leafCount),
    rows: Uint32Array.from(leafRows),
    count: all.length,
  };
}

/**
 * Which visible precursors to draw (user, 2026-11-18): never cut them all off
 * when there are many; draw those nearest the centre of the screen first and
 * skip any that would land within `minPx` of one already drawn. As the view
 * zooms in the spacing in data units shrinks, so more appear.
 *
 * Candidates come from the quadtree (one per node smaller than `minPx` on
 * screen); they are ordered nearest-the-centre first with 512 distance rings
 * (a counting sort) and accepted greedily against a flat grid of `minPx`
 * cells. Returns index rows in drawing order.
 */
export function thinPrecursors(
  ix: Ms2Index,
  reg: DotRegion,
  pr: GroundProjection,
  viewW: number,
  viewH: number,
  minPx = MS2_DOT_MIN_PX,
  maxDraw = MS2_DOT_MAX,
  tree: PrecursorTree = buildPrecursorTree(ix),
): number[] {
  if (tree.count === 0) return [];
  const { xm, xr, x0, ym, yr, y0, wm, wr, w0 } = pr;
  const rows: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  const pm = ix.precursorMz;
  const rt = ix.rt;
  const addRow = (r: number): void => {
    const m = pm[r];
    const t = rt[r];
    if (!(m >= reg.mz0 && m <= reg.mz1 && t >= reg.rt0 && t <= reg.rt1)) return;
    const w = wm * m + wr * t + w0;
    if (!(w > 0)) return;
    const x = (xm * m + xr * t + x0) / w;
    const y = (ym * m + yr * t + y0) / w;
    if (!(x >= 0 && x <= viewW && y >= 0 && y <= viewH)) return;
    rows.push(r);
    xs.push(x);
    ys.push(y);
  };
  const stack = [0];
  while (stack.length > 0) {
    const nd = stack.pop()!;
    const a0 = tree.mz0[nd], a1 = tree.mz1[nd], b0 = tree.rt0[nd], b1 = tree.rt1[nd];
    if (a1 < reg.mz0 || a0 > reg.mz1 || b1 < reg.rt0 || b0 > reg.rt1) continue;
    const isLeaf = tree.leafStart[nd] >= 0;
    // screen extent of the node's four ground corners
    let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
    let behind = false;
    for (let c = 0; c < 4; c++) {
      const m = c & 1 ? a1 : a0;
      const t = c & 2 ? b1 : b0;
      const w = wm * m + wr * t + w0;
      if (!(w > 0)) {
        behind = true;
        break;
      }
      const x = (xm * m + xr * t + x0) / w;
      const y = (ym * m + yr * t + y0) / w;
      if (x < sx0) sx0 = x;
      if (x > sx1) sx1 = x;
      if (y < sy0) sy0 = y;
      if (y > sy1) sy1 = y;
    }
    if (!behind) {
      if (sx1 < 0 || sx0 > viewW || sy1 < 0 || sy0 > viewH) continue;
      if (Math.max(sx1 - sx0, sy1 - sy0) < minPx) {
        addRow(tree.rep[nd]); // neighbours inside this node are never looked at
        continue;
      }
    }
    if (isLeaf) {
      const st = tree.leafStart[nd];
      for (let k = 0; k < tree.leafCount[nd]; k++) addRow(tree.rows[st + k]);
      continue;
    }
    for (let k = 0; k < 4; k++) {
      const ch = tree.child[nd * 4 + k];
      if (ch >= 0) stack.push(ch);
    }
  }
  const n = rows.length;
  if (n === 0) return [];
  const cx = viewW / 2;
  const cy = viewH / 2;
  const ds = new Float64Array(n);
  let maxD = 0;
  for (let k = 0; k < n; k++) {
    const dx = xs[k] - cx;
    const dy = ys[k] - cy;
    ds[k] = Math.sqrt(dx * dx + dy * dy);
    if (ds[k] > maxD) maxD = ds[k];
  }
  // counting sort into distance rings (nearest first; tree order inside a ring)
  const B = 512;
  const ring = new Uint16Array(n);
  const start = new Uint32Array(B + 1);
  const scale = maxD > 0 ? B / maxD : 0;
  for (let k = 0; k < n; k++) {
    const b = Math.min(B - 1, Math.floor(ds[k] * scale));
    ring[k] = b;
    start[b + 1]++;
  }
  for (let b = 0; b < B; b++) start[b + 1] += start[b];
  const order = new Uint32Array(n);
  const fill = start.slice(0, B);
  for (let k = 0; k < n; k++) order[fill[ring[k]]++] = k;
  // greedy accept; flat grid of minPx cells, each a linked list of accepted points
  const gw = Math.floor(viewW / minPx) + 3;
  const gh = Math.floor(viewH / minPx) + 3;
  const head = new Int32Array(gw * gh).fill(-1);
  const next = new Int32Array(n);
  const min2 = minPx * minPx;
  const out: number[] = [];
  for (let o = 0; o < n && out.length < maxDraw; o++) {
    const k = order[o];
    const x = xs[k];
    const y = ys[k];
    const gx = Math.floor(x / minPx) + 1;
    const gy = Math.floor(y / minPx) + 1;
    let near = false;
    for (let b = gy - 1; b <= gy + 1 && !near; b++) {
      for (let a = gx - 1; a <= gx + 1 && !near; a++) {
        for (let j = head[b * gw + a]; j >= 0; j = next[j]) {
          const ex = xs[j] - x;
          const ey = ys[j] - y;
          if (ex * ex + ey * ey < min2) {
            near = true;
            break;
          }
        }
      }
    }
    if (near) continue;
    const c = gy * gw + gx;
    next[k] = head[c];
    head[c] = k;
    out.push(rows[k]);
  }
  return out;
}

/**
 * Thin to about MS2_DOT_TARGET markers: start from the spacing that would fit
 * that many on the whole screen, and tighten it (x0.7, at most 8 steps) while
 * fewer than 60 % of the target are drawn - the data usually covers only part
 * of the screen. With few precursors in view all are drawn (3 px spacing).
 */
export function thinToTarget(
  ix: Ms2Index,
  reg: DotRegion,
  pr: GroundProjection,
  viewW: number,
  viewH: number,
  tree: PrecursorTree,
): { rows: number[]; minPx: number } {
  let minPx = dotSpacingPx(viewW, viewH, visibleMs2Count(ix, reg, MS2_DOT_TARGET));
  let rows = thinPrecursors(ix, reg, pr, viewW, viewH, minPx, MS2_DOT_MAX, tree);
  for (let k = 0; k < 8 && rows.length < MS2_DOT_TARGET * 0.6 && minPx > MS2_DOT_MIN_PX_FLOOR; k++) {
    minPx = Math.max(MS2_DOT_MIN_PX_FLOOR, minPx * 0.7);
    rows = thinPrecursors(ix, reg, pr, viewW, viewH, minPx, MS2_DOT_MAX, tree);
  }
  return { rows, minPx };
}

/** Precursor markers are shown once the thinning keeps at least this share of the visible
 *  precursors, i.e. zoomed in close enough that they are not crowded; hidden below it
 *  (user, 2026-11-27: not on far zoomed-out views). The move/settle fade does the rest. */
export const CROWD_SHOWN = 0.5;

/** Whether the precursor markers are shown: `kept` of the `visible` precursors survive thinning. */
export function uncrowded(kept: number, visible: number): boolean {
  return visible > 0 && kept / visible >= CROWD_SHOWN;
}
