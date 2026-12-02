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

  it("(f) a time title along the left edge does not overlap its numbers, and stays inside (fixes.md F2)", () => {
    const cam = new OrbitCamera();
    cam.setDistance(3);
    cam.setElevation(0.7);
    cam.setAzimuth(-0.5); // puts the time chain on the left
    const lay = layoutAxes(input(cam));
    const rt = lay.labels.filter((l) => l.axis === "rt");
    expect(rt.length).toBeGreaterThanOrEqual(2);
    const t = lay.titles.find((x) => x.text === "time (min)")!;
    // the title is centred on (x, y); its rotated text's bounding box
    const w = t.text.length * 7.3;
    const r = (t.angleDeg * Math.PI) / 180;
    const hx = Math.abs(Math.cos(r)) * (w / 2) + Math.abs(Math.sin(r)) * 7;
    expect(t.x - hx).toBeGreaterThanOrEqual(0);
    expect(t.x + hx).toBeLessThanOrEqual(W);
    // the title's turned rectangle against each number's box (11 px monospace from (x, y),
    // down and right, or left if flipped): separating-axis test
    const tc = [Math.cos(r), Math.sin(r)];
    const tn = [-Math.sin(r), Math.cos(r)];
    const titleCorners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [
      t.x + a * (w / 2) * tc[0] + b * 7 * tn[0],
      t.y + a * (w / 2) * tc[1] + b * 7 * tn[1],
    ]);
    const apart = (p: number[][], q: number[][]): boolean =>
      [[1, 0], [0, 1], tc, tn].some(([ax, ay]) => {
        const pr = (pts: number[][]) => pts.map(([x, y]) => x * ax + y * ay);
        return Math.max(...pr(p)) <= Math.min(...pr(q)) || Math.max(...pr(q)) <= Math.min(...pr(p));
      });
    for (const l of rt) {
      const lw = l.text.length * 6.7;
      const x0 = l.flipX ? l.x - lw : l.x;
      const box = [[x0, l.y], [x0 + lw, l.y], [x0 + lw, l.y + 13], [x0, l.y + 13]];
      expect(apart(titleCorners, box), `title overlaps number ${l.text}`).toBe(true);
    }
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

describe("user view 2026-11-27 (datasetB_centroid): numbers along the near data edge, time on the left, titles inside", () => {
  // the Diagnostics "view" line of the report
  const v = {
    cam: { distance: 1.28121, azimuth: 0.33384, elevation: 0.92672 },
    target: { mz: 818.86124, rt: 9198.045 },
    view: { mz_min: 299.99859619140625, mz_max: 1649.9052734375, rt_min: 0.0334582152, rt_max: 15900.477599999997 },
    px: [1100, 634] as const,
  };
  const layout = () => {
    const m = { ...v.view, intensity_max: 1e6 } as unknown as Meta;
    const cam = new OrbitCamera();
    cam.setAzimuth(v.cam.azimuth);
    cam.setElevation(v.cam.elevation);
    cam.setDistance(v.cam.distance);
    const [w, h] = v.px;
    resetAxesState();
    return layoutAxes({ meta: m, camera: cam, transform: makeTransform(m, 0, 0), target: v.target, vp: cam.viewProjection(w, h) as unknown as Float32Array, viewW: w, viewH: h });
  };

  it("m/z is numbered along the whole near boundary (data edge, then the window bottom)", () => {
    const mz = layout().labels.filter((l) => l.axis === "mz").map((l) => Number(l.text));
    // the near data edge carries m/z 300..~920 on screen; the bottom border the rest
    expect(Math.min(...mz)).toBeLessThanOrEqual(400);
    expect(Math.max(...mz)).toBeGreaterThanOrEqual(1350);
    expect(mz.length).toBeGreaterThanOrEqual(14);
  });

  it("time is numbered on the left", () => {
    const rt = layout().labels.filter((l) => l.axis === "rt");
    expect(rt.length).toBeGreaterThanOrEqual(5);
    for (const l of rt) expect(l.x).toBeLessThan(1100 / 2);
    // numbers on the data edge (not at the window border) grow leftwards, off the data
    const onDataEdge = rt.filter((l) => l.x > 30);
    expect(onDataEdge.length).toBeGreaterThan(0);
    for (const l of onDataEdge) expect(l.flipX, `time ${l.text} grows over the data`).toBe(true);
  });

  it("titles lie inside the window (centre-anchored, with their text extent)", () => {
    const titles = layout().titles;
    expect(titles.map((t) => t.text).sort()).toEqual(["m/z", "time (min)"]);
    for (const t of titles) {
      const w = t.text.length * 7.2;
      const a = (t.angleDeg * Math.PI) / 180;
      const hx = Math.abs(Math.cos(a)) * (w / 2) + Math.abs(Math.sin(a)) * 7;
      const hy = Math.abs(Math.sin(a)) * (w / 2) + Math.abs(Math.cos(a)) * 7;
      expect(t.x - hx).toBeGreaterThanOrEqual(0);
      expect(t.x + hx).toBeLessThanOrEqual(1100);
      expect(t.y - hy).toBeGreaterThanOrEqual(0);
      expect(t.y + hy).toBeLessThanOrEqual(634);
    }
  });
});

describe("user view 2026-11-27 #2 (from behind, time chain bends round the data corner)", () => {
  const v = {
    cam: { distance: 0.854059, azimuth: 3.12743, elevation: 0.37316 },
    target: { mz: 1301.05599, rt: 9554.198 },
    view: { mz_min: 297.01605756162525, mz_max: 1666.6916085171374, rt_min: 0.0334582152, rt_max: 15900.477599999997 },
    px: [1239, 700] as const,
  };
  const layout = () => {
    const m = { ...v.view, intensity_max: 1e6 } as unknown as Meta;
    const cam = new OrbitCamera();
    cam.setAzimuth(v.cam.azimuth);
    cam.setElevation(v.cam.elevation);
    cam.setDistance(v.cam.distance);
    const [w, h] = v.px;
    resetAxesState();
    return layoutAxes({ meta: m, camera: cam, transform: makeTransform(m, 0, 0), target: v.target, vp: cam.viewProjection(w, h) as unknown as Float32Array, viewW: w, viewH: h });
  };
  it("the time title is level, just above the top time number, not tilted over the data", () => {
    const lay = layout();
    const rt = lay.labels.filter((l) => l.axis === "rt");
    const top = rt.reduce((a, b) => (b.y < a.y ? b : a));
    const t = lay.titles.find((x) => x.text === "time (min)")!;
    expect(t.angleDeg).toBe(0);
    expect(t.y).toBeLessThan(top.y); // above the top number's text
    expect(top.y - t.y).toBeLessThan(20);
    expect(Math.abs(t.x - top.x)).toBeLessThan(60); // over it
  });
});
