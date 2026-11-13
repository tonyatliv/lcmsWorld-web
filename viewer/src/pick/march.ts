import type { WorldTransform } from "../coords.ts";
import { heightAt, type SurfaceCtx } from "./surface.ts";

/**
 * March a camera ray against the height field (S11 step 3): enter the data
 * box, step 256 samples until under the surface, then 16 bisections.
 */

export interface MarchInput {
  o: ArrayLike<number>; // ray origin, camera-relative world
  d: ArrayLike<number>; // ray direction (unnormalised)
  worldBox: number[]; // x0,x1,y0,y1,z0,z1
  transform: WorldTransform;
  target: { mz: number; rt: number };
}

function slabInterval(o: number, d: number, lo: number, hi: number): [number, number] | null {
  if (Math.abs(d) < 1e-12) return o >= lo && o <= hi ? [0, Infinity] : null;
  let t0 = (lo - o) / d;
  let t1 = (hi - o) / d;
  if (t0 > t1) [t0, t1] = [t1, t0];
  return [t0, t1];
}

export function rayBox(o: ArrayLike<number>, d: ArrayLike<number>, box: number[]): [number, number] | null {
  let tmin = 0;
  let tmax = Infinity;
  for (const [i, lo, hi] of [
    [0, box[0], box[1]],
    [1, box[2], box[3]],
    [2, box[4], box[5]],
  ] as [number, number, number][]) {
    const iv = slabInterval(o[i], d[i], lo, hi);
    if (!iv) return null;
    tmin = Math.max(tmin, iv[0]);
    tmax = Math.min(tmax, iv[1]);
  }
  if (tmin > tmax) return null;
  return [tmin, tmax];
}

export interface MarchHit {
  world: [number, number, number];
  mz: number;
  rt: number;
  hitSurface: boolean;
}

export function worldToData(
  x: number,
  z: number,
  t: WorldTransform,
  target: { mz: number; rt: number },
): { mz: number; rt: number } {
  return { mz: target.mz + x / (t.kx * t.sx), rt: target.rt + z / (t.kz * t.sz) };
}

export function march(ctx: SurfaceCtx, input: MarchInput): MarchHit | null {
  const { o, d, worldBox, transform, target } = input;
  const boxIv = rayBox(o, d, worldBox);
  if (boxIv === null) return null;
  const tEnter = boxIv[0];
  // where the ray meets y = 0 (clamped to the box)
  let tEnd = boxIv[1];
  if (d[1] !== 0) {
    const tg = -o[1] / d[1];
    if (tg > 0) tEnd = Math.min(tEnd, tg);
  }
  if (tEnter > tEnd) return null;
  const toData = (t: number) => {
    const x = o[0] + d[0] * t;
    const z = o[2] + d[2] * t;
    return { x, z, y: o[1] + d[1] * t, ...worldToData(x, z, transform, target) };
  };
  const N = 256;
  let tAbove = tEnter;
  let tBelow = -1;
  for (let i = 0; i <= N; i++) {
    const t = tEnter + ((tEnd - tEnter) * i) / N;
    const p = toData(t);
    const surf = heightAt(ctx, p.mz, p.rt);
    if (surf && p.y <= surf.y) {
      tBelow = t;
      break;
    }
    tAbove = t;
  }
  if (tBelow < 0) {
    const p = toData(tEnd);
    return { world: [p.x, p.y, p.z], mz: p.mz, rt: p.rt, hitSurface: false };
  }
  for (let i = 0; i < 16; i++) {
    const tm = (tAbove + tBelow) / 2;
    const p = toData(tm);
    const surf = heightAt(ctx, p.mz, p.rt);
    if (surf && p.y <= surf.y) tBelow = tm;
    else tAbove = tm;
  }
  const p = toData(tBelow);
  return { world: [p.x, p.y, p.z], mz: p.mz, rt: p.rt, hitSurface: true };
}
