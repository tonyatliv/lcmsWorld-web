import { tileUnknown, type TileIndex } from "../format/tidx.ts";
import type { WorldTransform } from "../coords.ts";

/**
 * Per-frame level-of-detail selection (PLAN_FIX2 E1; size measure revised by PLAN_FIX4 H2). Pure functions, no module state.
 *
 * - Size measure: on-screen size of one grid cell of the tile along its coarser axis.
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
}

export const CELL_PX_AT_DETAIL_1 = 15; // refine when a cell is larger than this / detail (3 px at detail 5)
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

function norm(p: number[]): number[] {
  const l = Math.hypot(p[0], p[1], p[2]);
  return l > 0 ? [p[0] / l, p[1] / l, p[2] / l, p[3] / l] : p;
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
  for (const raw of planes) {
    const p = norm(raw);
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

/**
 * On-screen length (CSS px) of the tile's two mid-lines: [along m/z, along time].
 * Infinity when an end point is behind the camera.
 */
export function tileScreenSize(
  tidx: TileIndex,
  idx: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
  vp: ArrayLike<number>,
  viewW: number,
  viewH: number,
): [number, number] {
  const project = (mz: number, rt: number): [number, number] | null => {
    const x = (mz - target.mz) * t.kx * t.sx;
    const z = (rt - target.rt) * t.kz * t.sz;
    const w = vp[3] * x + vp[11] * z + vp[15];
    if (w <= 0) return null;
    return [(((vp[0] * x + vp[8] * z + vp[12]) / w) * viewW) / 2, (((vp[1] * x + vp[9] * z + vp[13]) / w) * viewH) / 2];
  };
  const mzMid = (tidx.mzMin[idx] + tidx.mzMax[idx]) / 2;
  const rtMid = (tidx.rtMin[idx] + tidx.rtMax[idx]) / 2;
  const a = project(tidx.mzMin[idx], rtMid);
  const b = project(tidx.mzMax[idx], rtMid);
  const c = project(mzMid, tidx.rtMin[idx]);
  const d = project(mzMid, tidx.rtMax[idx]);
  if (!a || !b || !c || !d) return [Infinity, Infinity];
  return [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - c[0], d[1] - c[1])];
}

/**
 * On-screen size (px) of one grid cell of a grid tile, along its coarser axis:
 * the larger of (width / columns) and (height / rows).
 */
/** The viewing focus for load order: centred across, this fraction of the view up from the bottom. */
export const FOCUS_FROM_BOTTOM = 0.3;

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
  // stage pixels relative to the view centre, y up (as tileScreenSize)
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const mz of [tidx.mzMin[idx], tidx.mzMax[idx]]) {
    for (const rt of [tidx.rtMin[idx], tidx.rtMax[idx]]) {
      const x = (mz - target.mz) * t.kx * t.sx;
      const z = (rt - target.rt) * t.kz * t.sz;
      const w = vp[3] * x + vp[11] * z + vp[15];
      if (w <= 0) return 1; // reaches behind the camera: it is close, treat as at the focus
      const px = (((vp[0] * x + vp[8] * z + vp[12]) / w) * viewW) / 2;
      const py = (((vp[1] * x + vp[9] * z + vp[13]) / w) * viewH) / 2;
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
    }
  }
  const fx = 0;
  const fy = (FOCUS_FROM_BOTTOM - 0.5) * viewH;
  const dx = Math.max(x0 - fx, 0, fx - x1);
  const dy = Math.max(y0 - fy, 0, fy - y1);
  const dn = Math.hypot(dx, dy) / (0.5 * Math.max(1, Math.min(viewW, viewH)));
  return 1 / (1 + 2 * dn * dn);
}

export function cellPx(tidx: TileIndex, idx: number, size: [number, number]): number {
  // exact tiles have no grid: rate them as if they had the standard 128 x 64 one
  const w = tidx.gridW[idx] > 0 ? tidx.gridW[idx] : 128;
  const h = tidx.gridH[idx] > 0 ? tidx.gridH[idx] : 64;
  return Math.max(size[0] / w, size[1] / h);
}

/** Cache cost of holding one tile. */
export function tileCost(tidx: TileIndex, idx: number): { grid: number; exact: number } {
  if (tidx.kind[idx] === TILE_KIND_GRID) return { grid: 1, exact: 0 };
  return { grid: 0, exact: (tidx.nPoints[idx] + 2) * EXACT_BYTES_PER_POINT };
}

interface Node {
  idx: number;
  fallback: number; // nearest loaded ancestor, or -1
  priority: number; // on-screen cell size, px (see cellPx)
  size: [number, number];
}

/** Binary max-heap on priority. */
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
      if (a[p].priority >= a[i].priority) break;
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
        if (l < a.length && a[l].priority > a[m].priority) m = l;
        if (r < a.length && a[r].priority > a[m].priority) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export function select(input: SelectInput): Selection {
  const { tidx, transform, target, vp, viewW, viewH, detail, maxHeight, isResident, prevRefined, budgets } = input;
  const planes = frustumPlanes(vp).map(norm);
  const draw: DrawItem[] = [];
  const want: Wanted[] = [];
  const refined = new Set<number>();
  const used: number[] = [];
  const maxGrid = budgets.gridLayers * BUDGET_FRACTION;
  const maxExact = budgets.exactBytes * BUDGET_FRACTION;
  let costGrid = 0;
  let costExact = 0;
  const heap = new Heap();

  const visible = (idx: number): boolean => {
    const b = tileBox(tidx, idx, transform, target, maxHeight);
    return !boxOutsideFrustum(planes, b[0], b[1], b[2], b[3], b[4], b[5]);
  };
  const makeNode = (idx: number, fallback: number): Node => {
    const size = tileScreenSize(tidx, idx, transform, target, vp, viewW, viewH);
    // the blockiest tile is decided first, so if the budget runs out it is the
    // least blocky tiles that stay coarse
    return { idx, fallback, size, priority: cellPx(tidx, idx, size) };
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
      want.push({ idx, priority: Number.isFinite(n.priority) ? n.priority * fw : 1e9 });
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
      let threshold = CELL_PX_AT_DETAIL_1 / detail;
      if (prevRefined.has(idx)) threshold *= HYSTERESIS;
      if (cellPx(tidx, idx, n.size) > threshold) {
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
