import { describe, expect, it } from "vitest";
import type { Meta } from "../src/format/meta.ts";
import type { TileIndex } from "../src/format/tidx.ts";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { makeTransform } from "../src/coords.ts";
import { groundPx, select } from "../src/tiles/Selector.ts";

/**
 * Hand-built tree (indices; roots occupy the first rootCount slots):
 *   0 root grid mz[0,1000] rt[0,600], children 1..5
 *   1..4 grid, each mz quarter, children 6..9 (exact leaves)
 *   5 grid far away in m/z (must be culled)
 *   6..9 exact leaves
 */
function mkTree(): TileIndex {
  const n = 10;
  const t = {
    tileCount: n,
    rootCount: 1,
    offset: new Float64Array(n),
    length: new Uint32Array(n),
    rawLength: new Uint32Array(n),
    kind: new Uint8Array(n),
    encoding: new Uint8Array(n),
    level: new Uint16Array(n),
    firstChild: new Uint32Array(n),
    childCount: new Uint16Array(n),
    gridW: new Uint16Array(n).fill(128),
    gridH: new Uint16Array(n).fill(64),
    mzMin: new Float64Array(n),
    mzMax: new Float64Array(n),
    rtMin: new Float64Array(n),
    rtMax: new Float64Array(n),
    maxIntensity: new Float32Array(n).fill(1e6),
    nPoints: new Uint32Array(n),
  };
  const set = (i: number, mz0: number, mz1: number, kind: number, fc: number, cc: number) => {
    t.mzMin[i] = mz0;
    t.mzMax[i] = mz1;
    t.rtMin[i] = 0;
    t.rtMax[i] = 600;
    t.kind[i] = kind;
    t.firstChild[i] = fc;
    t.childCount[i] = cc;
  };
  set(0, 0, 1000, 0, 1, 5);
  for (let c = 0; c < 4; c++) set(1 + c, 250 * c, 250 * (c + 1), 0, 6 + c, 1);
  for (let c = 0; c < 4; c++) set(6 + c, 250 * c, 250 * (c + 1), 1, 0, 0);
  set(5, 50000, 51000, 0, 0, 0);
  return t;
}

const meta = { mz_min: 0, mz_max: 1000, rt_min: 0, rt_max: 600 } as Meta;
const target = { mz: 500, rt: 300 };

function cam(distance: number): { vp: Float32Array } {
  const c = new OrbitCamera();
  c.azimuth = 0;
  c.elevation = 0.7;
  c.distance = distance;
  return { vp: c.viewProjection(1000, 700) as unknown as Float32Array };
}

function run(resident: number[], distance = 3) {
  const tidx = mkTree();
  const { vp } = cam(distance);
  return select({
    tidx,
    transform: makeTransform(meta, 0, 0),
    target,
    vp,
    viewW: 1000,
    viewH: 700,
    detail: 5,
    maxHeight: 0.4,
    isResident: (i) => resident.includes(i),
  });
}

describe("selector (B7 visit)", () => {
  it("refines when close: children drawn, parent not", () => {
    const r = run([0, 1, 2, 3, 4, 5]);
    expect(r.draw.sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    expect(r.draw).not.toContain(0);
  });

  it("never draws parent and child together", () => {
    const r = run([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 1); // very close: two refinements
    expect(r.draw.sort((a, b) => a - b)).toEqual([6, 7, 8, 9]);
    for (const c of [0, 1, 2, 3, 4]) expect(r.draw).not.toContain(c);
    expect(r.want.length).toBe(0);
  });

  it("draws the parent while children are missing and requests them", () => {
    const r = run([0, 1, 3]); // 2, 4 and the far child 5 missing
    expect(r.draw).toContain(0);
    const want = r.want.map((w) => w.idx).sort((a, b) => a - b);
    expect(want).toContain(2);
    expect(want).toContain(4);
    expect(r.want[0].priority).toBeGreaterThan(0);
  });

  it("refines only when screen size passes 1500/detail: far draws the parent alone", () => {
    const r = run([0, 1, 2, 3, 4], 40);
    expect(r.draw).toEqual([0]);
    expect(r.want.length).toBe(0);
  });

  it("culles off-screen tiles", () => {
    const r = run([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 1);
    expect(r.draw).not.toContain(5);
    expect(r.want.map((w) => w.idx)).not.toContain(5);
  });

  it("requests a root that is not yet resident", () => {
    const r = run([]);
    expect(r.want.map((w) => w.idx)).toEqual([0]);
    expect(r.draw.length).toBe(0);
  });

  it("groundPx shrinks with distance and is Infinity behind the camera", () => {
    const tidx = mkTree();
    const t = makeTransform(meta, 0, 0);
    const near = groundPx(tidx, 0, t, target, cam(3).vp, 1000, 700);
    const far = groundPx(tidx, 0, t, target, cam(10).vp, 1000, 700);
    expect(near).toBeGreaterThan(far);
    const c = new OrbitCamera();
    c.azimuth = Math.PI / 2; // eye inside the near edge: far corner is behind
    c.elevation = 0.7;
    c.distance = 0.3;
    const behind = groundPx(tidx, 0, t, target, c.viewProjection(1000, 700) as unknown as Float32Array, 1000, 700);
    expect(behind).toBe(Infinity);
  });
});
