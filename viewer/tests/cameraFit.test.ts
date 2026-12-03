// PLAN_EMBED E4: fitRegion (camera/fit.ts) — corners, margins and tightness, at three
// camera angles; plus visibleGroundRect containing the fitted region.
import { describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { FIT_MARGIN_NDC, fitRegion, visibleGroundRect, type Region } from "../src/camera/fit.ts";
import { makeTransform, mzToWorld, rtToWorld, type WorldTransform } from "../src/coords.ts";
import type { Pose } from "../src/camera/link.ts";
import type { Meta } from "../src/format/meta.ts";

const meta = { mz_min: 100, mz_max: 500, rt_min: 0, rt_max: 1000 } as Meta;
const W = 960;
const H = 600;
const t0 = makeTransform(meta, 0, 0);

/** project a data point with a fresh OrbitCamera (an oracle independent of fit.ts) */
function ndcAt(pose: Pose, t: WorldTransform, mz: number, rt: number): [number, number] | null {
  const cam = new OrbitCamera();
  cam.setAzimuth(pose.az);
  cam.setElevation(pose.el);
  cam.setDistance(pose.dMz * t.kx * t.sx);
  const vp = cam.viewProjection(W, H);
  const x = mzToWorld(mz, pose.mz, t);
  const z = rtToWorld(rt, pose.rt, t);
  const w = vp[3] * x + vp[11] * z + vp[15];
  if (!(w > 0)) return null;
  return [(vp[0] * x + vp[8] * z + vp[12]) / w, (vp[1] * x + vp[9] * z + vp[13]) / w];
}

const ANGLES: [az: number, el: number][] = [
  [0.175, 0.7], // the viewer's default
  [1.2, 0.25], // shallow, rotated
  [3.5, 1.4], // near top-down
];

const REGIONS: [string, Region][] = [
  ["centre", { mzMin: 290, mzMax: 310, rtMin: 490, rtMax: 510 }],
  ["mz-low / early corner", { mzMin: 100, mzMax: 140, rtMin: 0, rtMax: 40 }],
  ["mz-high / late corner", { mzMin: 460, mzMax: 500, rtMin: 960, rtMax: 1000 }],
];

function corners(r: Region): [number, number][] {
  return [
    [r.mzMin, r.rtMin],
    [r.mzMin, r.rtMax],
    [r.mzMax, r.rtMin],
    [r.mzMax, r.rtMax],
  ];
}

describe("fitRegion", () => {
  for (const [az, el] of ANGLES) {
    for (const [name, region] of REGIONS) {
      it(`keeps all corners inside with the margin and fits tight: ${name} at az ${az} el ${el}`, () => {
        const pose = fitRegion(meta, region, W, H, az, el);
        expect(pose.az).toBe(az);
        expect(pose.el).toBe(el);
        expect(pose.mz).toBeCloseTo((region.mzMin + region.mzMax) / 2, 9);
        expect(pose.rt).toBeCloseTo((region.rtMin + region.rtMax) / 2, 9);
        for (const [mz, rt] of corners(region)) {
          const nd = ndcAt(pose, t0, mz, rt);
          expect(nd, `corner ${mz}/${rt} behind the camera`).not.toBeNull();
          expect(Math.abs(nd![0]), `corner ${mz}/${rt} x`).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
          expect(Math.abs(nd![1]), `corner ${mz}/${rt} y`).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
        }
        // not more than 10 % looser than needed: coming 10 % closer breaks the fit
        const dMin = 0.001 / (t0.kx * t0.sx); // the clamp floor: no tighter fit exists
        if (pose.dMz > dMin * 1.01) {
          const tighter: Pose = { ...pose, dMz: pose.dMz / 1.1001 };
          const anyOut = corners(region).some(([mz, rt]) => {
            const nd = ndcAt(tighter, t0, mz, rt);
            return nd === null || Math.abs(nd[0]) > FIT_MARGIN_NDC + 1e-6 || Math.abs(nd[1]) > FIT_MARGIN_NDC + 1e-6;
          });
          expect(anyOut, "a 10 % tighter fit must push some corner out").toBe(true);
        }
      });
    }
  }

  it("fits a region larger than the file (target clamped, corners still inside)", () => {
    const big = { mzMin: 0, mzMax: 2000, rtMin: -500, rtMax: 4000 };
    const pose = fitRegion(meta, big, W, H, 0.175, 0.7);
    expect(pose.mz).toBe(meta.mz_max); // the centre (1000) clamps to the file edge
    expect(pose.rt).toBe(meta.rt_max);
    for (const [mz, rt] of corners(big)) {
      const nd = ndcAt(pose, t0, mz, rt)!;
      expect(Math.abs(nd[0])).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
      expect(Math.abs(nd[1])).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
    }
  });

  it("clamps a region far larger than any view to the far distance limit", () => {
    const huge = { mzMin: -1e6, mzMax: 1e6, rtMin: -1e6, rtMax: 1e6 };
    const pose = fitRegion(meta, huge, W, H, 0.175, 0.7);
    expect(pose.dMz * t0.kx * t0.sx).toBeCloseTo(100, 6); // MAX_DISTANCE
  });

  it("handles zero-width spans (a line is fitted by its other axis)", () => {
    const line = { mzMin: 300, mzMax: 300, rtMin: 400, rtMax: 600 };
    const pose = fitRegion(meta, line, W, H, 0.175, 0.7);
    expect(pose.mz).toBeCloseTo(300, 9);
    for (const [mz, rt] of corners(line)) {
      const nd = ndcAt(pose, t0, mz, rt)!;
      expect(Math.abs(nd[0])).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
      expect(Math.abs(nd[1])).toBeLessThanOrEqual(FIT_MARGIN_NDC + 1e-6);
    }
  });

  it("the target is clamped into the file like every move", () => {
    const outside = { mzMin: 600, mzMax: 700, rtMin: 1200, rtMax: 1300 };
    const pose = fitRegion(meta, outside, W, H, 0.175, 0.7);
    expect(pose.mz).toBe(meta.mz_max);
    expect(pose.rt).toBe(meta.rt_max);
  });
});

describe("visibleGroundRect", () => {
  it("contains the fitted region", () => {
    const region: Region = { mzMin: 250, mzMax: 350, rtMin: 400, rtMax: 600 };
    const pose = fitRegion(meta, region, W, H, 0.175, 0.7);
    const view = visibleGroundRect(meta, pose, W, H);
    expect(view.mzMin).toBeLessThanOrEqual(region.mzMin + 1e-6);
    expect(view.mzMax).toBeGreaterThanOrEqual(region.mzMax - 1e-6);
    expect(view.rtMin).toBeLessThanOrEqual(region.rtMin + 1e-6);
    expect(view.rtMax).toBeGreaterThanOrEqual(region.rtMax - 1e-6);
  });

  it("is clamped to the file at the whole-file view", () => {
    const pose: Pose = {
      mz: (meta.mz_min + meta.mz_max) / 2,
      rt: (meta.rt_min + meta.rt_max) / 2,
      az: 0.175,
      el: 0.7,
      dMz: 3 / (t0.kx * t0.sx),
    };
    const view = visibleGroundRect(meta, pose, W, H);
    expect(view.mzMin).toBeGreaterThanOrEqual(meta.mz_min - 1e-6);
    expect(view.mzMax).toBeLessThanOrEqual(meta.mz_max + 1e-6);
    expect(view.rtMin).toBeGreaterThanOrEqual(meta.rt_min - 1e-6);
    expect(view.rtMax).toBeLessThanOrEqual(meta.rt_max + 1e-6);
  });

  it("shrinks as the camera zooms in", () => {
    const base: Pose = { mz: 300, rt: 500, az: 0.175, el: 0.7, dMz: 1 / (t0.kx * t0.sx) };
    const wide = visibleGroundRect(meta, base, W, H);
    const near = visibleGroundRect(meta, { ...base, dMz: base.dMz / 4 }, W, H);
    expect(near.mzMax - near.mzMin).toBeLessThan(wide.mzMax - wide.mzMin);
    expect(near.rtMax - near.rtMin).toBeLessThan(wide.rtMax - wide.rtMin);
  });
});
