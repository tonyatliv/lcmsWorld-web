import { describe, expect, it } from "vitest";
import type { mat4 } from "gl-matrix";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import {
  decodeDepth24,
  insideSurface,
  invertVp,
  nearestDepth,
  pickMatrix,
  tilesUnderWindow,
  unprojectDepth,
  windowPixelNdc,
  type PickWindow,
} from "../src/pick/depth.ts";

/** JS twin of the shaders' packDepth24 (render/shaders.ts) */
function pack(z: number): [number, number, number, number] {
  let v = Math.floor(Math.min(1, Math.max(0, z)) * 16777215 + 0.5);
  const r = Math.floor(v / 65536);
  v -= r * 65536;
  const g = Math.floor(v / 256);
  return [r, g, v - g * 256, 255];
}

function camera(): { vp: mat4; w: number; h: number } {
  const c = new OrbitCamera();
  c.setDistance(0.35);
  c.setElevation(0.4);
  const w = 800;
  const h = 600;
  return { vp: c.viewProjection(w, h), w, h };
}

/** full-precision projection (the test's reference) */
function project(vp: ArrayLike<number>, p: [number, number, number]): [number, number, number] {
  const c = [0, 1, 2, 3].map((r) => vp[r] * p[0] + vp[4 + r] * p[1] + vp[8 + r] * p[2] + vp[12 + r]);
  return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
}

describe("depth packing", () => {
  it("decodes what the shader packs, to 24-bit precision", () => {
    for (const z of [0, 1e-7, 0.25, 0.5, 0.987654321, 0.9999999, 1]) {
      const [r, g, b] = pack(z);
      expect(Math.abs(decodeDepth24(r, g, b) - z)).toBeLessThanOrEqual(0.5 / 16777215 + 1e-12);
    }
  });

  it("nearestDepth takes the smallest drawn depth and ignores undrawn pixels", () => {
    const size = 3;
    const px = new Uint8Array(size * size * 4); // all alpha 0: nothing drawn
    expect(nearestDepth(px, size)).toBeNull();
    px.set(pack(0.8), (1 * size + 2) * 4); // (2, 1)
    px.set(pack(0.6), (2 * size + 0) * 4); // (0, 2): nearest
    px.set(pack(0.9), (0 * size + 1) * 4);
    const n = nearestDepth(px, size)!;
    expect(n.ix).toBe(0);
    expect(n.iy).toBe(2);
    expect(n.depth).toBeCloseTo(0.6, 6);
  });
});

describe("pick window", () => {
  it("the pick matrix maps the window onto the small target with depth unchanged", () => {
    const { vp, w, h } = camera();
    const p: [number, number, number] = [0.01, 0.005, -0.02];
    const ndc = project(vp, p);
    // a 5 x 5 window centred a little off the point's pixel
    const sx = (ndc[0] * 0.5 + 0.5) * w;
    const sy = (0.5 - ndc[1] * 0.5) * h;
    const win: PickWindow = { cx: sx + 1.2, cy: sy - 0.7, size: 5, bufferW: w, bufferH: h };
    const pv = project(pickMatrix(vp, win), p);
    expect(pv[2]).toBeCloseTo(ndc[2], 12); // same depth
    // the target pixel it lands in, and back to full-frame NDC
    const ix = Math.floor((pv[0] * 0.5 + 0.5) * win.size);
    const iy = Math.floor((pv[1] * 0.5 + 0.5) * win.size);
    expect(ix).toBeGreaterThanOrEqual(0);
    expect(ix).toBeLessThan(5);
    expect(iy).toBeGreaterThanOrEqual(0);
    expect(iy).toBeLessThan(5);
    const [nx, ny] = windowPixelNdc(win, ix, iy);
    expect(Math.abs(nx - ndc[0]) * w * 0.5).toBeLessThanOrEqual(0.5 + 1e-9); // within half a pixel
    expect(Math.abs(ny - ndc[1]) * h * 0.5).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it("unprojectDepth inverts the projection", () => {
    const { vp } = camera();
    const p: [number, number, number] = [0.03, 0.01, 0.04];
    const ndc = project(vp, p);
    const back = unprojectDepth(invertVp(vp)!, ndc[0], ndc[1], ndc[2] * 0.5 + 0.5)!;
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(p[i], 9);
  });

  it("only tiles whose screen rectangle covers the window are drawn", () => {
    const { vp, w, h } = camera();
    const ndc = project(vp, [0, 0, 0]); // the target, at the screen centre
    const win: PickWindow = { cx: (ndc[0] * 0.5 + 0.5) * w, cy: (0.5 - ndc[1] * 0.5) * h, size: 5, bufferW: w, bufferH: h };
    const under = tilesUnderWindow(
      [
        { idx: 1, box: [-0.01, 0.01, -0.01, 0.01] }, // round the target
        { idx: 2, box: [0.15, 0.2, -0.02, 0.02] }, // well off to one side, in front of the camera
      ],
      0.35,
      vp,
      win,
    );
    expect([...under]).toEqual([1]);
  });
});

describe("insideSurface", () => {
  it("moves a hit a quarter of a pixel further from the eye, along the view ray", () => {
    const eye = [0, 0.3, 0.3];
    const p: [number, number, number] = [0.01, 0, -0.02];
    const q = insideSurface(eye, p, 600, Math.PI / 4);
    const d0 = Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);
    const d1 = Math.hypot(q[0] - eye[0], q[1] - eye[1], q[2] - eye[2]);
    const pixel = (2 * Math.tan(Math.PI / 8) * d0) / 600;
    expect(d1 - d0).toBeCloseTo(0.25 * pixel, 12);
    // same direction from the eye
    for (let i = 0; i < 3; i++) expect((q[i] - eye[i]) / d1).toBeCloseTo((p[i] - eye[i]) / d0, 12);
  });
});
