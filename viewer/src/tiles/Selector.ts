import { tileUnknown, type TileIndex } from "../format/tidx.ts";
import type { WorldTransform } from "../coords.ts";

/**
 * Per-frame level-of-detail selection (PLAN_FIX2 E1; size measure revised by PLAN_FIX4 H2). Pure
 * functions, apart from scratch buffers and the SizeCache the caller passes in.
 *
 * - Size measure: on-screen size of one grid cell of the tile along its coarser axis, where
 *   it is largest inside the view.
 * - Best first: the blockiest tiles (largest on-screen cells) are decided first.
 * - Per-child fallback: a child that is not loaded is requested, and its area is drawn
 *   from the nearest loaded ancestor, clipped to the child's box. Loaded children are
 *   drawn straight away. There is no "all children must be loaded" rule.
 * - Budget: the selector never asks for more than 70 % of the cache budgets.
 */

export interface Wanted {
  idx: number;
  priority: number;
}

/** World rectangle on the ground: x0, x1 (m/z axis), z0, z1 (time axis). */
export type Clip = [number, number, number, number];

export interface DrawItem {
  idx: number;
  clip: Clip | null; // null = draw the whole tile
}

export interface Selection {
  draw: DrawItem[];
  want: Wanted[];
  refined: Set<number>; // tiles replaced by their children this frame (pass back next frame)
  used: number[]; // every loaded tile this frame's picture depends on (never evict these)
}

export interface SelectBudgets {
  gridLayers: number; // cache limit: number of grid tiles
  exactBytes: number; // cache limit: bytes of exact-tile vertex data
}

export interface SelectInput {
  tidx: TileIndex;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  vp: Float32Array | ArrayLike<number>; // column-major 4x4
  viewW: number;
  viewH: number;
  detail: number; // [1,10]
  maxHeight: number; // world y ceiling for tile boxes
  isResident: (idx: number) => boolean;
  prevRefined: Set<number>;
  budgets: SelectBudgets;
  /**
   * Render distance, in camera distances (the camera's distance from its target): further from
   * the camera than this, tiles must be blockier before they are refined, by the square of how
   * much further (at twice the distance, 4 times). Omitted or Infinity: no limit.
   */
  detailDistance?: number;
  /** nothing further from the camera than this (camera distances) is drawn or fetched; omitted: no limit */
  drawDistance?: number;
  /** the camera's position (world, relative to the target); needed with detailDistance */
  eye?: ArrayLike<number>;
  /** tile sizes kept while the view stays the same (omitted: every tile is measured) */
  sizes?: SizeCache;
}

// refine when a cell is larger than this / detail: 4.8 px at the default detail 5. Was 20
// (4 px); 24 draws about 25 % fewer triangles at detail 5 (user, 2026-11-27; measured on
// datasetA and datasetB_centroid: 79 % and 73 % of the old count, averaged over heavy views)
export const CELL_PX_AT_DETAIL_1 = 24;
export const HYSTERESIS = 0.8;
export const BUDGET_FRACTION = 0.7;
export const EXACT_BYTES_PER_POINT = 16;
const TILE_KIND_GRID = 0;

/** Six frustum planes (dot(plane, point) >= 0 inside) from a column-major VP matrix. */
export function frustumPlanes(vp: ArrayLike<number>): number[][] {
  const m = vp;
  const row = (r: number) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
  const r0 = row(0);
  const r1 = row(1);
  const r2 = row(2);
  const r3 = row(3);
  const add = (a: number[], b: number[], s: number) => a.map((v, i) => v + s * b[i]);
  return [add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1), add(r3, r2, 1), add(r3, r2, -1)];
}

export function boxOutsideFrustum(
  planes: number[][],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): boolean {
  for (const p of planes) {
    const px = p[0] >= 0 ? x1 : x0;
    const py = p[1] >= 0 ? y1 : y0;
    const pz = p[2] >= 0 ? z1 : z0;
    if (p[0] * px + p[1] * py + p[2] * pz + p[3] < 0) return true;
  }
  return false;
}

export function tileBox(
  tidx: TileIndex,
  idx: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
  maxHeight: number,
): [number, number, number, number, number, number] {
  const s = (mz: number) => (mz - target.mz) * t.kx * t.sx;
  const r = (rt: number) => (rt - target.rt) * t.kz * t.sz;
  return [s(tidx.mzMin[idx]), s(tidx.mzMax[idx]), 0, maxHeight, r(tidx.rtMin[idx]), r(tidx.rtMax[idx])];
}

// Clipping runs for every tile considered, every frame: points live in reused buffers,
// four numbers each (clip space x, y, z, w), and only the planes that cut are clipped.
// A slice is 4 points and a plane adds at most one, so 16 points are plenty.
const MAX_POINTS = 16;
const floorPts = new Float64Array(4 * 4);
const topPts = new Float64Array(4 * 4);
const sidePts = new Float64Array(4 * 4);
/** result of the last clipPolygon call (swapped with `spare` while clipping) */
let clipped = new Float64Array(4 * MAX_POINTS);
let spare = new Float64Array(4 * MAX_POINTS);

const NEAR = 1;
const ALL_PLANES = 31; // near, left, right, bottom, top

/** Signed distance inside clip plane `bit` of the point at `o`: w + z, w + x, w - x, w + y, w - y. */
function planeDistance(a: Float64Array, o: number, bit: number): number {
  switch (bit) {
    case 1:
      return a[o + 3] + a[o + 2];
    case 2:
      return a[o + 3] + a[o];
    case 4:
      return a[o + 3] - a[o];
    case 8:
      return a[o + 3] + a[o + 1];
    default:
      return a[o + 3] - a[o + 1];
  }
}

/** Clips a convex polygon of 4 points to the planes in `mask`; the points are left in `clipped`, their number returned. */
function clipPolygon(src: Float64Array, mask: number): number {
  let any = 0; // planes some point is outside of
  let all = mask; // planes every point is outside of
  for (let o = 0; o < 16; o += 4) {
    const x = src[o];
    const y = src[o + 1];
    const w = src[o + 3];
    // the bits of planeDistance
    const code = mask & ((w + src[o + 2] < 0 ? 1 : 0) | (w + x < 0 ? 2 : 0) | (w - x < 0 ? 4 : 0) | (w + y < 0 ? 8 : 0) | (w - y < 0 ? 16 : 0));
    any |= code;
    all &= code;
  }
  if (all !== 0) return 0;
  clipped.set(src);
  let n = 4;
  for (let bit = 1; bit <= any && n > 0; bit <<= 1) {
    if ((any & bit) === 0) continue;
    let m = 0;
    let a = 4 * (n - 1);
    let da = planeDistance(clipped, a, bit);
    for (let i = 0; i < n; i++) {
      const b = 4 * i;
      const db = planeDistance(clipped, b, bit);
      if (da >= 0 !== db >= 0) {
        const f = da / (da - db);
        for (let k = 0; k < 4; k++) spare[4 * m + k] = clipped[a + k] + (clipped[b + k] - clipped[a + k]) * f;
        m++;
      }
      if (db >= 0) {
        for (let k = 0; k < 4; k++) spare[4 * m + k] = clipped[b + k];
        m++;
      }
      a = b;
      da = db;
    }
    const t = clipped;
    clipped = spare;
    spare = t;
    n = m;
  }
  return n;
}

/** Corners of the horizontal slice at height y of a tile's box, in order round the rectangle, in clip space. */
function boxSlice(out: Float64Array, x0: number, x1: number, y: number, z0: number, z1: number, vp: ArrayLike<number>): void {
  for (let k = 0; k < 4; k++) {
    const base = vp[4 + k] * y + vp[12 + k];
    const xa = vp[k] * x0;
    const xb = vp[k] * x1;
    const za = vp[8 + k] * z0 + base;
    const zb = vp[8 + k] * z1 + base;
    out[k] = xa + za;
    out[4 + k] = xb + za;
    out[8 + k] = xb + zb;
    out[12 + k] = xa + zb;
  }
}

/**
 * On-screen size (px) of one grid cell of a tile, along its coarser axis, at the place inside
 * the view where it is largest; 0 when nothing of the tile's box is in view. It decides what
 * is refined and the load order.
 *
 * The largest, not the average over the tile: a tile running away from the camera has cells
 * many times larger at its near end than half way along, and that end is what looks blocky.
 * Only the part in view: a tile reaching past or behind the camera has no meaningful size as
 * a whole.
 */
export function visibleCellPx(
  tidx: TileIndex,
  idx: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
  vp: ArrayLike<number>,
  viewW: number,
  viewH: number,
  maxHeight: number,
): number {
  const kx = t.kx * t.sx;
  const kz = t.kz * t.sz;
  const x0 = (tidx.mzMin[idx] - target.mz) * kx;
  const x1 = (tidx.mzMax[idx] - target.mz) * kx;
  const z0 = (tidx.rtMin[idx] - target.rt) * kz;
  const z1 = (tidx.rtMax[idx] - target.rt) * kz;
  // exact tiles have no grid: rated as if they had the standard 128 x 64 one
  const cellX = (x1 - x0) / (tidx.gridW[idx] > 0 ? tidx.gridW[idx] : 128);
  const cellZ = (z1 - z0) / (tidx.gridH[idx] > 0 ? tidx.gridH[idx] : 64);
  const hw = viewW / 2;
  const hh = viewH / 2;
  let best2 = 0; // squared
  // the largest cell (squared px) at the n points in `clipped`: at a point, the on-screen length
  // of a short step along a world axis is |d/dw of the projection| times the step
  const take = (n: number): void => {
    for (let o = 0; o < 4 * n; o += 4) {
      const w = clipped[o + 3];
      if (w <= 0) continue;
      const cx = clipped[o];
      const cy = clipped[o + 1];
      const w2 = w * w;
      const ax = ((vp[0] * w - cx * vp[3]) * hw * cellX) / w2;
      const ay = ((vp[1] * w - cy * vp[3]) * hh * cellX) / w2;
      const bx = ((vp[8] * w - cx * vp[11]) * hw * cellZ) / w2;
      const by = ((vp[9] * w - cy * vp[11]) * hh * cellZ) / w2;
      best2 = Math.max(best2, ax * ax + ay * ay, bx * bx + by * by);
    }
  };
  boxSlice(floorPts, x0, x1, 0, z0, z1, vp);
  const n = clipPolygon(floorPts, ALL_PLANES);
  if (n > 0) take(n);
  else {
    // the ground of the tile is out of view but its peaks may show: the rest of its box
    boxSlice(topPts, x0, x1, maxHeight, z0, z1, vp);
    take(clipPolygon(topPts, ALL_PLANES));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      for (let k = 0; k < 4; k++) {
        sidePts[k] = floorPts[4 * i + k];
        sidePts[4 + k] = floorPts[4 * j + k];
        sidePts[8 + k] = topPts[4 * j + k];
        sidePts[12 + k] = topPts[4 * i + k];
      }
      take(clipPolygon(sidePts, ALL_PLANES));
    }
  }
  return Math.sqrt(best2);
}

/**
 * Tile sizes kept while the view stays the same (a redraw with the camera still, or tiles
 * arriving): they are exact, so nothing is measured twice. Any change of the view drops them.
 */
export class SizeCache {
  /** sizes measured by the last select (0: all were kept) */
  measured = 0;
  private tidx: TileIndex | null = null;
  private sizes = new Map<number, number>();
  private view = new Float64Array(23);

  begin(i: SelectInput): void {
    this.measured = 0;
    const { transform: t, target, vp } = i;
    let same = this.tidx === i.tidx;
    this.tidx = i.tidx;
    const put = (k: number, v: number): void => {
      if (this.view[k] !== v) same = false;
      this.view[k] = v;
    };
    for (let k = 0; k < 16; k++) put(k, vp[k]);
    put(16, target.mz);
    put(17, target.rt);
    put(18, t.kx * t.sx);
    put(19, t.kz * t.sz);
    put(20, i.viewW);
    put(21, i.viewH);
    put(22, i.maxHeight);
    if (!same) this.sizes.clear();
  }

  get(idx: number, measure: () => number): number {
    const kept = this.sizes.get(idx);
    if (kept !== undefined) return kept;
    this.measured++;
    const px = measure();
    this.sizes.set(idx, px);
    return px;
  }
}

/** The viewing focus for load order: centred across, this fraction of the view up from the bottom. */
export const FOCUS_FROM_BOTTOM = 0.3;
const MIN_FOCUS_WEIGHT = 0.1; // a tile whose ground is all behind the camera

/**
 * Load-order weight of a tile: 1 when its on-screen footprint (ground plane) covers the
 * viewing focus, falling with distance from it (about 0.2 at the top of the view, 0.15 at
 * the side of a wide view). Only the order tiles are fetched in uses it.
 */
export function focusWeight(
  tidx: TileIndex,
  idx: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
  vp: ArrayLike<number>,
  viewW: number,
  viewH: number,
): number {
  // the part in front of the camera (all of it, for most tiles)
  const kx = t.kx * t.sx;
  const kz = t.kz * t.sz;
  boxSlice(floorPts, (tidx.mzMin[idx] - target.mz) * kx, (tidx.mzMax[idx] - target.mz) * kx, 0, (tidx.rtMin[idx] - target.rt) * kz, (tidx.rtMax[idx] - target.rt) * kz, vp);
  const n = clipPolygon(floorPts, NEAR);
  if (n === 0) return MIN_FOCUS_WEIGHT; // all behind: only the tops of its peaks can show
  // stage pixels relative to the view centre, y up (0,0 = the centre)
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let o = 0; o < 4 * n; o += 4) {
    const px = ((clipped[o] / clipped[o + 3]) * viewW) / 2;
    const py = ((clipped[o + 1] / clipped[o + 3]) * viewH) / 2;
    x0 = Math.min(x0, px);
    x1 = Math.max(x1, px);
    y0 = Math.min(y0, py);
    y1 = Math.max(y1, py);
  }
  const fx = 0;
  const fy = (FOCUS_FROM_BOTTOM - 0.5) * viewH;
  const dx = Math.max(x0 - fx, 0, fx - x1);
  const dy = Math.max(y0 - fy, 0, fy - y1);
  const dn = Math.hypot(dx, dy) / (0.5 * Math.max(1, Math.min(viewW, viewH)));
  return 1 / (1 + 2 * dn * dn);
}

/** Cache cost of holding one tile. */
export function tileCost(tidx: TileIndex, idx: number): { grid: number; exact: number } {
  if (tidx.kind[idx] === TILE_KIND_GRID) return { grid: 1, exact: 0 };
  return { grid: 0, exact: (tidx.nPoints[idx] + 2) * EXACT_BYTES_PER_POINT };
}

interface Node {
  idx: number;
  fallback: number; // nearest loaded ancestor, or -1
  px: number; // on-screen cell size (see visibleCellPx)
}

/** Binary max-heap on px. */
class Heap {
  private a: Node[] = [];
  get length(): number {
    return this.a.length;
  }
  push(n: Node): void {
    const a = this.a;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].px >= a[i].px) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): Node {
    const a = this.a;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].px > a[m].px) m = l;
        if (r < a.length && a[r].px > a[m].px) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export function select(input: SelectInput): Selection {
  const { tidx, transform, target, vp, viewW, viewH, detail, maxHeight, isResident, prevRefined, budgets, sizes } = input;
  sizes?.begin(input);
  const planes = frustumPlanes(vp);
  const draw: DrawItem[] = [];
  const want: Wanted[] = [];
  const refined = new Set<number>();
  const used: number[] = [];
  const maxGrid = budgets.gridLayers * BUDGET_FRACTION;
  const maxExact = budgets.exactBytes * BUDGET_FRACTION;
  let costGrid = 0;
  let costExact = 0;
  const heap = new Heap();

  // render distance: how much blockier a tile may be, from its nearest point to the camera
  const far = input.detailDistance ?? Infinity;
  const eye = input.eye;
  const camDist = eye ? Math.hypot(eye[0], eye[1], eye[2]) : 0;
  const kxw = transform.kx * transform.sx;
  const kzw = transform.kz * transform.sz;
  const cut = input.drawDistance ?? Infinity;
  /** a tile's nearest point to the camera, in camera distances */
  const nearest = (idx: number): number => {
    if (!eye || !(camDist > 0)) return 0;
    const x0 = (tidx.mzMin[idx] - target.mz) * kxw;
    const x1 = (tidx.mzMax[idx] - target.mz) * kxw;
    const z0 = (tidx.rtMin[idx] - target.rt) * kzw;
    const z1 = (tidx.rtMax[idx] - target.rt) * kzw;
    const dx = Math.max(x0 - eye[0], 0, eye[0] - x1);
    const dy = Math.max(-eye[1], 0, eye[1] - maxHeight);
    const dz = Math.max(z0 - eye[2], 0, eye[2] - z1);
    return Math.hypot(dx, dy, dz) / camDist;
  };
  const farFactor = (idx: number): number => {
    if (!(far < Infinity)) return 1;
    const d = nearest(idx) / far;
    return d > 1 ? d * d : 1;
  };
  const visible = (idx: number): boolean => {
    const b = tileBox(tidx, idx, transform, target, maxHeight);
    if (boxOutsideFrustum(planes, b[0], b[1], b[2], b[3], b[4], b[5])) return false;
    return !(cut < Infinity) || nearest(idx) <= cut;
  };
  const makeNode = (idx: number, fallback: number): Node => {
    // the blockiest tile is decided first, so if the budget runs out it is the
    // least blocky tiles that stay coarse
    const measure = (): number => visibleCellPx(tidx, idx, transform, target, vp, viewW, viewH, maxHeight);
    return { idx, fallback, px: sizes ? sizes.get(idx, measure) : measure() };
  };
  const add = (idx: number, fallback: number): void => {
    const c = tileCost(tidx, idx);
    costGrid += c.grid;
    costExact += c.exact;
    heap.push(makeNode(idx, fallback));
  };

  // K2b rule A4: tiles of unknown kind/encoding are never drawn or requested,
  // and neither are their children (the subtree below one is never enqueued).
  for (let i = 0; i < tidx.rootCount; i++) if (visible(i) && !tileUnknown(tidx, i)) add(i, -1);

  while (heap.length > 0) {
    const n = heap.pop();
    const idx = n.idx;
    if (!isResident(idx)) {
      // not loaded: ask for it, and show its area from the nearest loaded ancestor
      // fetch order: blockiest first, weighted towards the viewing focus
      const fw = focusWeight(tidx, idx, transform, target, vp, viewW, viewH);
      want.push({ idx, priority: n.px * fw });
      if (n.fallback >= 0) {
        const fb = n.fallback;
        const padX = ((tidx.mzMax[fb] - tidx.mzMin[fb]) / Math.max(1, tidx.gridW[fb])) * 0.5;
        const padZ = ((tidx.rtMax[fb] - tidx.rtMin[fb]) / Math.max(1, tidx.gridH[fb])) * 0.5;
        const sx = transform.kx * transform.sx;
        const sz = transform.kz * transform.sz;
        draw.push({
          idx: fb,
          clip: [
            (tidx.mzMin[idx] - padX - target.mz) * sx,
            (tidx.mzMax[idx] + padX - target.mz) * sx,
            (tidx.rtMin[idx] - padZ - target.rt) * sz,
            (tidx.rtMax[idx] + padZ - target.rt) * sz,
          ],
        });
      }
      continue;
    }
    used.push(idx);
    const childCount = tidx.childCount[idx];
    if (childCount > 0) {
      let threshold = (CELL_PX_AT_DETAIL_1 / detail) * farFactor(idx);
      if (prevRefined.has(idx)) threshold *= HYSTERESIS;
      if (n.px > threshold) {
        const first = tidx.firstChild[idx];
        const kids: number[] = [];
        let g = 0;
        let e = 0;
        for (let c = first; c < first + childCount; c++) {
          if (!visible(c) || tileUnknown(tidx, c)) continue; // off-screen and unknown tiles are never requested
          kids.push(c);
          const cc = tileCost(tidx, c);
          g += cc.grid;
          e += cc.exact;
        }
        if (costGrid + g <= maxGrid && costExact + e <= maxExact) {
          refined.add(idx);
          for (const c of kids) add(c, idx);
          continue;
        }
      }
    }
    draw.push({ idx, clip: null });
  }
  return { draw, want, refined, used };
}
