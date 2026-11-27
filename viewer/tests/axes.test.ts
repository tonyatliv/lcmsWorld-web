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
  it("looking along m/z with the data filling the bottom: m/z numbers stay low, not on the far data edge", () => {
    // found by a random view search: the far m/z lines (packed tight) reached
    // the far time edge in greater numbers than the near ones crossed the
    // window border, so the numbers sat on a row near the horizon (y ~ 257)
    const m = { ...meta, mz_min: 100, mz_max: 2000, rt_min: 0, rt_max: 3600 } as Meta;
    const cam = new OrbitCamera();
    cam.setDistance(0.0394);
    cam.setAzimuth(1.59);
    cam.setElevation((8.8 * Math.PI) / 180);
    const w = 1400;
    const h = 800;
    const inp: AxesInput = {
      meta: m,
      camera: cam,
      transform: makeTransform(m, 0, 0),
      target: { mz: 1588, rt: 1639 },
      vp: cam.viewProjection(w, h) as unknown as Float32Array,
      viewW: w,
      viewH: h,
    };
    layoutAxes(inp);
    const mz = layoutAxes(inp).labels.filter((l) => l.axis === "mz");
    expect(mz.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...mz.map((l) => l.y))).toBeGreaterThan(h * 0.75);
    expect(mz[0].edge === "left" || mz[0].edge === "right").toBe(true);
  });

  it("below 25 degrees the grid step no longer changes with elevation", () => {
    const stepsAt = (deg: number): [number, number] => {
      resetAxesState();
      const cam = new OrbitCamera();
      cam.setDistance(0.1);
      cam.setElevation((deg * Math.PI) / 180);
      const lay = layoutAxes(input(cam));
      return [lay.mzLines[1] - lay.mzLines[0], lay.rtLines[1] - lay.rtLines[0]];
    };
    const at25 = stepsAt(25);
    for (const deg of [20, 12, 8, 5, 3, 2]) {
      const s = stepsAt(deg);
      expect(s[0]).toBeCloseTo(at25[0], 9);
      expect(s[1]).toBeCloseTo(at25[1], 9);
    }
  });

  it("too many grid lines: the ones nearest the camera (bottom of the screen) are kept, the far ones dropped", () => {
    const cam = new OrbitCamera();
    cam.setDistance(0.001);
    cam.setAzimuth(0.4); // eye on the +z (late time) side: time lines run across the view
    cam.setElevation((5 * Math.PI) / 180);
    const inp = input(cam);
    const lay = layoutAxes(inp);
    const reg = visibleRegion(inp);
    const step = lay.rtLines[1] - lay.rtLines[0];
    expect(lay.rtLines.length).toBe(1001); // capped
    // the kept run starts at the near (camera) end of the visible region ...
    expect(lay.rtLines[lay.rtLines.length - 1]).toBeGreaterThan(reg.rt1 - step * 1.001);
    // ... and stops partway towards the far end
    expect(lay.rtLines[0]).toBeGreaterThan(reg.rt0 + step);
    // the bottom of the screen still has time numbers or m/z numbers
    expect(lay.labels.length).toBeGreaterThan(0);
  });

  it("horizon on screen (low elevation, zoomed in): the grid step does not coarsen and m/z numbers stay on the bottom", () => {
    // Below ~22.5 deg the horizon enters the view and the visible region runs
    // to the far data edge; the step used to be capped at region/99, so a
    // one-degree change made the grid ~20x sparser and the m/z numbers rose
    // up the screen or vanished.
    const steps: number[] = [];
    for (let deg = 10; deg <= 30; deg += 0.5) {
      resetAxesState();
      const cam = new OrbitCamera();
      cam.setDistance(0.02);
      cam.setAzimuth(0.4);
      cam.setElevation((deg * Math.PI) / 180);
      const lay = layoutAxes(input(cam));
      steps.push(lay.mzLines[1] - lay.mzLines[0]);
      const mz = lay.labels.filter((l) => l.axis === "mz");
      expect(mz.length).toBeGreaterThanOrEqual(2);
      for (const l of mz) expect(l.y).toBeGreaterThan(H - 30);
      expect(lay.mzLines.length).toBeLessThanOrEqual(1001);
    }
    // the step only ever shrinks as the view steepens, never jumps coarser
    for (let k = 1; k < steps.length; k++) expect(steps[k]).toBeLessThanOrEqual(steps[k - 1] * (1 + 1e-9));
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThanOrEqual(2);
  });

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

  it("(e) at least 16 lines per axis across the whole file, whatever the view (fixes.md)", () => {
    const cam = new OrbitCamera();
    cam.setDistance(6); // far out: the 30 px rule alone picks a much sparser step
    cam.setElevation(0.7);
    const lay = layoutAxes(input(cam));
    const stepOf = (lines: number[]): number => (lines.length > 1 ? lines[1] - lines[0] : Infinity);
    expect(lay.mzLines.length).toBeGreaterThanOrEqual(16);
    expect(stepOf(lay.mzLines)).toBeLessThanOrEqual((meta.mz_max - meta.mz_min) / 16 + 1e-6);
    expect(lay.rtLines.length).toBeGreaterThanOrEqual(16);
    expect(stepOf(lay.rtLines) / 60).toBeLessThanOrEqual((meta.rt_max - meta.rt_min) / 60 / 16 + 1e-6);
  });

  it("(f) a time title along the left edge is shifted 15 px left of the plain 26 px normal (fixes.md)", () => {
    const cam = new OrbitCamera();
    cam.setDistance(3);
    cam.setElevation(0.7);
    cam.setAzimuth(-0.5); // puts the time chain on the left, normal facing left
    const lay = layoutAxes(input(cam));
    const rt = lay.labels.filter((l) => l.axis === "rt");
    expect(rt.length).toBeGreaterThanOrEqual(2);
    const a = rt[0];
    const b = rt[rt.length - 1];
    let ux = b.x - a.x;
    let uy = b.y - a.y;
    const len = Math.hypot(ux, uy);
    ux /= len;
    uy /= len;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    let nx = -uy;
    let ny = ux;
    if (nx * (mx - W / 2) + ny * (my - H / 2) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const t = lay.titles.find((x) => x.text === "time (min)")!;
    expect(t.x).toBeCloseTo(mx + 26 * nx - 15, 3);
    expect(t.y).toBeCloseTo(my + 26 * ny, 3);
  });

  it("(g) zoomed in, looking roughly along time: m/z numbers stay at the bottom, never on a side", () => {
    let checked = 0;
    for (const dist of [0.05, 0.08, 0.12, 0.2, 0.35]) {
      for (const elev of [0.25, 0.4, 0.6, 0.9]) {
        for (const az of [-0.5, -0.25, 0, 0.25, 0.5]) {
          for (const target of [{ mz: 300, rt: 600 }, { mz: 120, rt: 100 }, { mz: 480, rt: 1100 }]) {
            resetAxesState();
            const cam = new OrbitCamera();
            cam.setDistance(dist);
            cam.setElevation(elev);
            cam.setAzimuth(az);
            const lay = layoutAxes(input(cam, target));
            const mz = lay.labels.filter((l) => l.axis === "mz");
            const rt = lay.labels.filter((l) => l.axis === "rt");
            for (const l of mz) expect(["left", "right", "top"]).not.toContain(l.edge);
            for (const l of rt) expect(["bottom", "top"]).not.toContain(l.edge);
            if (mz.length > 0) {
              const meanY = mz.reduce((a, l) => a + l.y, 0) / mz.length;
              expect(meanY).toBeGreaterThan(H / 2);
            }
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});
