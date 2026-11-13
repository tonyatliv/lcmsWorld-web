import type { TileIndex } from "../format/tidx.ts";
import type { WorldTransform } from "../coords.ts";

/**
 * Per-frame LOD selection (B7 visit algorithm), pure functions.
 * World boxes use camera-relative coords (B7), max height uses the height
 * ceiling t(clampN) * HEIGHT * sy so the frustum box covers any gain.
 */

export interface SelectInput {
  tidx: TileIndex;
  transform: WorldTransform;
  target: { mz: number; rt: number };
  vp: Float32Array | ArrayLike<number>; // column-major 4x4
  viewW: number;
  viewH: number;
  detail: number; // [1,10], C++ Settings::detail
  maxHeight: number; // world y ceiling for tiles
  isResident: (idx: number) => boolean;
}

export interface Wanted {
  idx: number;
  priority: number;
}

export interface Selection {
  draw: number[];
  want: Wanted[];
}

/** Six frustum planes (a·p >= 0 inside) from a column-major VP matrix. */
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
    // positive vertex: the corner furthest along the plane normal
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

/** On-screen size (px) of the tile's ground rectangle; Infinity if any corner is behind. */
export function groundPx(
  tidx: TileIndex,
  idx: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
  vp: ArrayLike<number>,
  viewW: number,
  viewH: number,
): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const mx = tidx.mzMin[idx];
  const Mx = tidx.mzMax[idx];
  const mr = tidx.rtMin[idx];
  const Mr = tidx.rtMax[idx];
  for (const [dMz, dRt] of [
    [mx, mr],
    [Mx, mr],
    [Mx, Mr],
    [mx, Mr],
  ] as [number, number][]) {
    const x = (dMz - target.mz) * t.kx * t.sx;
    const z = (dRt - target.rt) * t.kz * t.sz;
    const clipX = vp[0] * x + vp[4] * 0 + vp[8] * z + vp[12];
    const clipY = vp[1] * x + vp[5] * 0 + vp[9] * z + vp[13];
    const w = vp[3] * x + vp[7] * 0 + vp[11] * z + vp[15];
    if (w <= 0) return Infinity; // corner behind the camera: treat as very large
    minX = Math.min(minX, clipX / w);
    maxX = Math.max(maxX, clipX / w);
    minY = Math.min(minY, clipY / w);
    maxY = Math.max(maxY, clipY / w);
  }
  return Math.max(((maxX - minX) * viewW) / 2, ((maxY - minY) * viewH) / 2);
}

/** B7 visit(): depth-first, draw coarse until all children are resident. */
export function select(input: SelectInput): Selection {
  const { tidx, transform, target, vp, viewW, viewH, detail, maxHeight, isResident } = input;
  const planes = frustumPlanes(vp).map(norm);
  const draw: number[] = [];
  const want: Wanted[] = [];
  const stack: number[] = [];
  for (let i = tidx.rootCount - 1; i >= 0; i--) stack.push(i);
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const [x0, x1, y0, y1, z0, z1] = tileBox(tidx, idx, transform, target, maxHeight);
    if (boxOutsideFrustum(planes, x0, x1, y0, y1, z0, z1)) continue;
    const childCount = tidx.childCount[idx];
    if (childCount > 0) {
      const px = groundPx(tidx, idx, transform, target, vp, viewW, viewH);
      if (px > 1500 / detail) {
        const start = tidx.firstChild[idx];
        let allResident = true;
        let missingPx = 0;
        for (let c = start; c < start + childCount; c++) {
          if (!isResident(c)) {
            allResident = false;
            // children inherit the parent's screen size as a lower bound
            missingPx = px;
          }
        }
        if (!allResident) {
          if (!isResident(idx)) {
            want.push({ idx, priority: px });
            continue;
          }
          for (let c = start; c < start + childCount; c++) {
            if (!isResident(c)) want.push({ idx: c, priority: missingPx });
          }
          draw.push(idx);
          continue;
        }
        for (let c = start + childCount - 1; c >= start; c--) stack.push(c);
        continue;
      }
    }
    if (isResident(idx)) draw.push(idx);
    else want.push({ idx, priority: groundPx(tidx, idx, transform, target, vp, viewW, viewH) });
  }
  return { draw, want };
}
