/**
 * PLAN_EMBED 3.8: fitting a data region to the screen, and reading the ground area
 * that is on screen. Pure (gl-matrix only, no DOM), so Vitest can check corners and
 * margins. Both functions work in the same camera-relative world space as the
 * renderer: m/z maps to x and RT to z by the WorldTransform, the target is the origin.
 */
import { mat4 } from "gl-matrix";
import { MAX_DISTANCE, MIN_DISTANCE, OrbitCamera } from "./OrbitCamera.ts";
import { clampTarget, makeTransform, mzToWorld, rtToWorld, worldToMz, worldToRt, type WorldTransform } from "../coords.ts";
import type { Meta } from "../format/meta.ts";
import type { Pose } from "./link.ts";

export interface Region {
  mzMin: number;
  mzMax: number;
  rtMin: number;
  rtMax: number;
}

/**
 * How far inside the viewport the fitted region's corners are kept: 5 % of the NDC
 * half-range, i.e. a corner may reach |ndc| = 1 - FIT_MARGIN_NDC = 0.95. Recorded in
 * DECISIONS.md: with a 5 %-of-viewport inset on both sides the fitted box would be
 * ~1.11x the region before the azimuth rotation, which overshoots the 1.25x the plan
 * allows the reported view to be.
 */
export const FIT_MARGIN_NDC = 0.95;

function vpOf(az: number, el: number, distance: number, viewW: number, viewH: number): mat4 {
  const cam = new OrbitCamera();
  cam.setAzimuth(az);
  cam.setElevation(el);
  cam.setDistance(distance);
  return cam.viewProjection(Math.max(1, viewW), Math.max(1, viewH));
}

/** |ndc| worst case of a ground point, or Infinity when it is behind the camera */
function worstNdc(vp: mat4, x: number, z: number): number {
  const y = 0;
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (!(w > 1e-9)) return Infinity;
  const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w;
  const ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w;
  return Math.max(Math.abs(nx), Math.abs(ny));
}

/** the four ground corners of a region as camera-relative world points around a target */
function regionCorners(region: Region, targetMz: number, targetRt: number, t: WorldTransform): [number, number][] {
  return [
    [region.mzMin, region.rtMin],
    [region.mzMin, region.rtMax],
    [region.mzMax, region.rtMin],
    [region.mzMax, region.rtMax],
  ].map(([mz, rt]) => [mzToWorld(mz, targetMz, t), rtToWorld(rt, targetRt, t)] as [number, number]);
}

/**
 * The tightest pose that keeps the region's four ground corners on screen: the target
 * is the (clamped) region centre, the angles are the current ones, and the distance is
 * the smallest that holds every corner within FIT_MARGIN_NDC. Monotone in distance, so
 * a plain bisection finds it; the result is clamped exactly like a wheel move.
 */
export function fitRegion(
  meta: Meta,
  region: Region,
  viewW: number,
  viewH: number,
  az: number,
  el: number,
  sx = 0,
  sz = 0,
): Pose {
  const t = makeTransform(meta, sx, sz);
  const c = clampTarget((region.mzMin + region.mzMax) / 2, (region.rtMin + region.rtMax) / 2, meta);
  const corners = regionCorners(region, c.mz, c.rt, t);
  const fits = (distance: number): boolean => {
    const vp = vpOf(az, el, distance, viewW, viewH);
    return corners.every(([x, z]) => worstNdc(vp, x, z) <= FIT_MARGIN_NDC);
  };
  let lo = MIN_DISTANCE;
  let hi = MAX_DISTANCE;
  if (fits(lo)) {
    // already tight at the closest distance: a degenerate or huge region just gets the limit
    return { mz: c.mz, rt: c.rt, az, el, dMz: lo / (t.kx * t.sx) };
  }
  if (!fits(hi)) {
    return { mz: c.mz, rt: c.rt, az, el, dMz: hi / (t.kx * t.sx) };
  }
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  return { mz: c.mz, rt: c.rt, az, el, dMz: hi / (t.kx * t.sx) };
}

/**
 * The ground area on screen, clamped to the file: the axis-aligned box of the ground
 * points whose projection lies inside the viewport. Each viewport edge is a linear
 * inequality in (x, z), so the visible ground is an intersection of half-planes; it is
 * clipped to the file rectangle with Sutherland-Hodgman and the box of what remains is
 * converted back to m/z and RT.
 */
export function visibleGroundRect(meta: Meta, pose: Pose, viewW: number, viewH: number, sx = 0, sz = 0): Region {
  const t = makeTransform(meta, sx, sz);
  const vp = vpOf(pose.az, pose.el, pose.dMz * t.kx * t.sx, viewW, viewH);
  // a ground point p=(x, z) (y=0) is inside the viewport iff all four value() are >= 0
  // (the four clip inequalities w ± x >= 0, w ± y >= 0, each linear in p since y = 0)
  const edge = (axis: "x" | "y", sign: 1 | -1): ((p: [number, number]) => number) => {
    const o = axis === "x" ? 0 : 1; // column-major: x row starts at 0, y row at 1
    const a = vp[o] * sign + vp[3];
    const b = vp[8 + o] * sign + vp[11];
    const c = vp[12 + o] * sign + vp[15];
    return (p: [number, number]): number => a * p[0] + b * p[1] + c;
  };
  // the file rectangle, in world units around the pose target
  const x0 = mzToWorld(meta.mz_min, pose.mz, t);
  const x1 = mzToWorld(meta.mz_max, pose.mz, t);
  const z0 = rtToWorld(meta.rt_min, pose.rt, t);
  const z1 = rtToWorld(meta.rt_max, pose.rt, t);
  const rect: [number, number][] = [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ];
  let poly = rect;
  const cuts: ((p: [number, number]) => number)[] = [
    edge("x", 1), // left
    edge("x", -1), // right
    edge("y", 1), // bottom
    edge("y", -1), // top
    (p) => p[0] - x0,
    (p) => x1 - p[0],
    (p) => p[1] - z0,
    (p) => z1 - p[1],
  ];
  for (const g of cuts) {
    if (poly.length === 0) break;
    const out: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const fa = g(a);
      const fb = g(b);
      if (fa >= 0) out.push(a);
      if (fa >= 0 !== fb >= 0) {
        const tCut = fa / (fa - fb);
        out.push([a[0] + (b[0] - a[0]) * tCut, a[1] + (b[1] - a[1]) * tCut]);
      }
    }
    poly = out;
  }
  if (poly.length === 0) {
    // nothing of the file is on screen (the camera looks away from it): report the centre
    return { mzMin: pose.mz, mzMax: pose.mz, rtMin: pose.rt, rtMax: pose.rt };
  }
  let mzMin = Infinity;
  let mzMax = -Infinity;
  let rtMin = Infinity;
  let rtMax = -Infinity;
  for (const [x, z] of poly) {
    const mz = worldToMz(x, pose.mz, t);
    const rt = worldToRt(z, pose.rt, t);
    mzMin = Math.min(mzMin, mz);
    mzMax = Math.max(mzMax, mz);
    rtMin = Math.min(rtMin, rt);
    rtMax = Math.max(rtMax, rt);
  }
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
  return {
    mzMin: clamp(mzMin, meta.mz_min, meta.mz_max),
    mzMax: clamp(mzMax, meta.mz_min, meta.mz_max),
    rtMin: clamp(rtMin, meta.rt_min, meta.rt_max),
    rtMax: clamp(rtMax, meta.rt_min, meta.rt_max),
  };
}
