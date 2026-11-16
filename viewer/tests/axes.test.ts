import { beforeEach, describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { makeTransform } from "../src/coords.ts";
import { layoutAxes, resetAxesState, visibleRegion, type AxesInput } from "../src/ui/axes.ts";
import type { Meta } from "../src/format/meta.ts";

const meta = {
  mz_min: 100,
  mz_max: 500,
  rt_min: 0,
  rt_max: 1200, // seconds (20 min)
  intensity_max: 1e6,
  gap_mz: 0.4,
  spectrum_mode: "profile",
  scan_count: 100,
  point_count: 1000,
} as unknown as Meta;

const W = 1000;
const H = 700;

function input(cam: OrbitCamera, target = { mz: 300, rt: 600 }): AxesInput {
  const transform = makeTransform(meta, 0, 0);
  const vp = cam.viewProjection(W, H) as unknown as Float32Array;
  return { meta, camera: cam, transform, target, vp, viewW: W, viewH: H };
}

function project(cam: OrbitCamera, mz: number, rt: number): [number, number] {
  const t = makeTransform(meta, 0, 0);
  const vp = cam.viewProjection(W, H);
  const target = { mz: 300, rt: 600 };
  const x = (mz - target.mz) * t.kx * t.sx;
  const z = (rt - target.rt) * t.kz * t.sz;
  const cw = vp[3] * x + vp[11] * z + vp[15];
  const cx = (vp[0] * x + vp[8] * z + vp[12]) / cw;
  const cy = (vp[1] * x + vp[9] * z + vp[13]) / cw;
  return [((cx + 1) / 2) * W, ((1 - cy) / 2) * H];
}

describe("layoutAxes", () => {
  beforeEach(() => resetAxesState());
  it("(a) whole data area in view: numbers lie near the projected near edges", () => {
    const cam = new OrbitCamera();
    cam.setDistance(3);
    cam.setElevation(0.7);
    const lay = layoutAxes(input(cam));
    expect(lay.labels.filter((l) => l.axis === "mz").length).toBeGreaterThanOrEqual(2);
    expect(lay.labels.filter((l) => l.axis === "rt").length).toBeGreaterThanOrEqual(2);
    // the region spans the whole data area at this distance
    const reg = visibleRegion(input(cam));
    expect(reg.mz0).toBeCloseTo(meta.mz_min, 3);
    expect(reg.mz1).toBeCloseTo(meta.mz_max, 3);
    for (const l of lay.labels.filter((x) => x.axis === "mz")) {
      // each mz line's near edge (the rt edge nearer the camera) projects
      // near the placed number
      const v = Number(l.text);
      const nearRt = reg.rt1; // eye sits at +z for azimuth 0
      let best = Infinity;
      for (const mv of lay.mzLines) {
        if (Math.abs(mv - v) > 1e-6) continue;
        const p = project(cam, mv, nearRt);
        best = Math.min(best, Math.hypot(p[0] - l.x, p[1] - l.y));
      }
      expect(best).toBeLessThanOrEqual(30);
    }
  });

  it("(b) zoomed in with no data edge on screen: >=3 numbers per axis, all inside", () => {
    const cam = new OrbitCamera();
    cam.setDistance(0.12);
    cam.setElevation(0.6);
    const lay = layoutAxes(input(cam));
    const mz = lay.labels.filter((l) => l.axis === "mz");
    const rt = lay.labels.filter((l) => l.axis === "rt");
    expect(mz.length).toBeGreaterThanOrEqual(3);
    expect(rt.length).toBeGreaterThanOrEqual(3);
    for (const l of lay.labels) {
      expect(l.x).toBeGreaterThan(0);
      expect(l.x).toBeLessThan(W);
      expect(l.y).toBeGreaterThan(0);
      expect(l.y).toBeLessThan(H);
    }
    // no data edge is on screen at this zoom
    const reg = visibleRegion(input(cam));
    expect(reg.mz0).toBeGreaterThan(meta.mz_min);
    expect(reg.mz1).toBeLessThan(meta.mz_max);
  });

  it("(c) rotating the camera by 90 degrees swaps the title sides", () => {
    const cam = new OrbitCamera();
    cam.setDistance(2);
    cam.setElevation(0.7);
    const lay0 = layoutAxes(input(cam));
    cam.setAzimuth(Math.PI / 2);
    const lay90 = layoutAxes(input(cam));
    cam.setAzimuth(0);
    const side = (lay: typeof lay0, text: string): string => {
      const t = lay.titles.find((x) => x.text === text);
      expect(t).toBeDefined();
      const dx = t!.x - W / 2;
      const dy = t!.y - H / 2;
      return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
    };
    const mzS0 = side(lay0, "m/z");
    const rtS0 = side(lay0, "time (min)");
    const mzS90 = side(lay90, "m/z");
    const rtS90 = side(lay90, "time (min)");
    expect(mzS90).not.toBe(mzS0);
    expect(rtS90).not.toBe(rtS0);
  });

  it("(d) titles move when the camera pans", () => {
    const cam = new OrbitCamera();
    cam.setDistance(2);
    cam.setElevation(0.7);
    const before = layoutAxes(input(cam));
    const after = layoutAxes(input(cam, { mz: 340, rt: 700 }));
    const bt = before.titles.find((t) => t.text === "m/z")!;
    const at = after.titles.find((t) => t.text === "m/z")!;
    expect(Math.hypot(at.x - bt.x, at.y - bt.y)).toBeGreaterThan(10);
  });
});
