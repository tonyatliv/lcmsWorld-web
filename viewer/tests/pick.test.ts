import { describe, expect, it } from "vitest";
import type { Meta } from "../src/format/meta.ts";
import type { ScanTable } from "../src/format/scans.ts";
import type { TileIndex } from "../src/format/tidx.ts";
import { OrbitCamera } from "../src/camera/OrbitCamera.ts";
import { makeTransform } from "../src/coords.ts";
import { TileCache } from "../src/tiles/Cache.ts";
import { heightAt, surfaceY, type SurfaceCtx } from "../src/pick/surface.ts";
import { march } from "../src/pick/march.ts";
import { nearest } from "../src/pick/nearest.ts";

const meta = {
  mz_min: 0, mz_max: 1000, rt_min: 0, rt_max: 600, intensity_max: 1000,
  gap_mz: 1.0, spectrum_mode: "profile",
} as Meta;

describe("surfaceY (height function twin)", () => {
  it("linear: raw/gain/imax clamped, times HEIGHT*sy", () => {
    const ui = { gain: 2, clampN: 1, mode: 0, sy: 0 };
    expect(surfaceY(250, ui, 1000)).toBeCloseTo(0.5 * 0.35); // n=250*2/1000=0.5
  });
  it("sqrt and log match hand-computed values", () => {
    expect(surfaceY(250, { gain: 1, clampN: 1, mode: 1, sy: 0 }, 1000)).toBeCloseTo(Math.sqrt(0.25) * 0.35);
    const imax = 1000;
    expect(surfaceY(500, { gain: 1, clampN: 1, mode: 2, sy: 0 }, imax)).toBeCloseTo(
      (Math.log2(1 + 0.5 * imax) / Math.log2(1 + imax)) * 0.35,
    );
  });
  it("clamp limits heights; sy scales", () => {
    expect(surfaceY(9e9, { gain: 1, clampN: 0.5, mode: 0, sy: 0 }, 1000)).toBeCloseTo(0.5 * 0.35);
    expect(surfaceY(500, { gain: 1, clampN: 1, mode: 0, sy: 2 }, 1000)).toBeCloseTo(0.5 * 0.35 * 3); // sy=2 -> x3
    // F8: negative sy must match the GPU uniform (stretchScale), not 1+sy
    expect(surfaceY(500, { gain: 1, clampN: 1, mode: 0, sy: -1 }, 1000)).toBeCloseTo(0.5 * 0.35 * 0.5);
  });
});

function fakeGridCtx(peakCol: number): { ctx: SurfaceCtx; cache: TileCache; tidx: TileIndex } {
  const n = 1;
  const tidx = {
    tileCount: n, rootCount: n,
    offset: new Float64Array(n), length: new Uint32Array(n), rawLength: new Uint32Array(n),
    kind: new Uint8Array(n), encoding: new Uint8Array(n), level: new Uint16Array(n),
    firstChild: new Uint32Array(n), childCount: new Uint16Array(n),
    gridW: new Uint16Array(n).fill(128), gridH: new Uint16Array(n).fill(64),
    mzMin: new Float64Array(n), mzMax: new Float64Array(n),
    rtMin: new Float64Array(n), rtMax: new Float64Array(n),
    maxIntensity: new Float32Array(n).fill(1000), nPoints: new Uint32Array(n),
  };
  tidx.mzMin[0] = 0; tidx.mzMax[0] = 1000; tidx.rtMin[0] = 0; tidx.rtMax[0] = 600;
  const plane = new Float32Array(128 * 64);
  const peakRow = 32;
  plane[peakRow * 128 + peakCol] = 1000;
  const rowRt = new Float32Array(64);
  for (let r = 0; r < 64; r++) rowRt[r] = (r + 0.5) * (600 / 64);
  const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1e9 });
  cache.insert({
    idx: 0, kind: "grid", firstChild: 0, childCount: 0, gpuLayer: 0, gpuBuf: null,
    bytes: 0, cpu: { id: 0, ok: true, kind: "grid", bytes: 0, plane, rowRt },
  });
  const scans: ScanTable = {
    scanCount: 0, rt: new Float64Array(0), rtEnd: new Float64Array(0),
    spectrumIndex: new Uint32Array(0), nPoints: new Uint32Array(0), tic: new Float32Array(0), flags: new Uint32Array(0),
  };
  const ctx: SurfaceCtx = {
    tidx, scans, meta, cache,
    transform: makeTransform(meta, 0, 0), target: { mz: 500, rt: 300 },
    ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, stickHalfMz: 1, zeroGap: 0.5, drawList: [0],
  };
  return { ctx, cache, tidx };
}

describe("heightAt on a synthetic single-peak grid", () => {
  it("reads the peak cell and the zeros around it", () => {
    const peakCol = 64; // mz 500.78..508.6
    const { ctx } = fakeGridCtx(peakCol);
    const mz = (peakCol + 0.5) * (1000 / 128);
    const rt = 32.5 * (600 / 64);
    const hit = heightAt(ctx, mz, rt);
    expect(hit?.raw).toBe(1000);
    expect(hit?.y).toBeCloseTo(0.35);
    expect(heightAt(ctx, mz + 100, rt)?.raw).toBe(0);
  });
});

describe("march against the single peak", () => {
  it("a steep ray above the peak hits the surface at the peak", () => {
    const peakCol = 64;
    const { ctx } = fakeGridCtx(peakCol);
    const peakMz = (peakCol + 0.5) * (1000 / 128);
    const peakX = (peakMz - 500) * ctx.transform.kx; // world x of the peak column
    const peakZ = (32.5 * (600 / 64) - 300) * ctx.transform.kz; // world z of the peak row
    const hit = march(ctx, {
      // passes over (peakX, peakZ) at y=0.35, the box entry
      o: [peakX, 2.0, peakZ - 0.2 * 1.65],
      d: [0, -1.0, 0.2],
      worldBox: [-1, 1, 0, 0.35, -0.6, 0.6],
      transform: ctx.transform,
      target: ctx.target,
    });
    expect(hit).not.toBeNull();
    if (!hit!.hitSurface) throw new Error("expected surface hit");
    expect(hit!.world[1]).toBeCloseTo(0.35, 1);
    const col = Math.floor((hit!.mz / 1000) * 128);
    expect(Math.abs(col - peakCol)).toBeLessThanOrEqual(1);
  });

  it("a steep ray over empty ground lands on the base plane (intensity 0)", () => {
    const { ctx } = fakeGridCtx(999);
    const hit = march(ctx, {
      o: [0, 0.3, -0.4], d: [0, -0.5, 1], worldBox: [-1, 1, 0, 0.35, -0.6, 0.6],
      transform: ctx.transform, target: ctx.target,
    });
    expect(hit).not.toBeNull();
    expect(hit!.world[1]).toBeCloseTo(0);
    expect(hit!.mz).toBeGreaterThanOrEqual(0);
    expect(hit!.mz).toBeLessThanOrEqual(1000);
  });
});


function fakeExactCtx(mz: number[], inten: number[]): SurfaceCtx {
  const n = 1;
  const tidx = {
    tileCount: n, rootCount: n,
    offset: new Float64Array(n), length: new Uint32Array(n), rawLength: new Uint32Array(n),
    kind: new Uint8Array(n).fill(1), encoding: new Uint8Array(n), level: new Uint16Array(n),
    firstChild: new Uint32Array(n), childCount: new Uint16Array(n),
    gridW: new Uint16Array(n), gridH: new Uint16Array(n),
    mzMin: new Float64Array(n), mzMax: new Float64Array(n),
    rtMin: new Float64Array(n), rtMax: new Float64Array(n),
    maxIntensity: new Float32Array(n).fill(1000), nPoints: new Uint32Array(n).fill(mz.length),
  };
  tidx.mzMin[0] = 0; tidx.mzMax[0] = 1000; tidx.rtMin[0] = 0; tidx.rtMax[0] = 600;
  const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1e9 });
  cache.insert({
    idx: 0, kind: "exact", firstChild: 0, childCount: 0, gpuLayer: null, gpuBuf: null,
    bytes: 0,
    cpu: {
      id: 0, ok: true, kind: "exact", bytes: 0,
      mz: Float64Array.from(mz), inten: Float32Array.from(inten),
      scanIds: Int32Array.from([0]), scanOff: Int32Array.from([0]), scanCount: Int32Array.from([mz.length]),
      instances: new Float32Array(0), hasGhosts: false,
    },
  });
  const scans: ScanTable = {
    scanCount: 1, rt: Float64Array.from([300]), rtEnd: Float64Array.from([304]),
    spectrumIndex: Uint32Array.from([0]), nPoints: Uint32Array.from([mz.length]), tic: new Float32Array(1), flags: new Uint32Array(1),
  };
  return {
    tidx, scans, meta, cache,
    transform: makeTransform(meta, 0, 0), target: { mz: 500, rt: 300 },
    ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, stickHalfMz: 0.01, zeroGap: 0.5, drawList: [0],
  };
}

describe("heightAt on an exact tile follows revision-2 shapes", () => {
  it("gap larger than zeroGap: zero between the shoulders, halfway down the falling one", () => {
    const ctx = fakeExactCtx([100, 105], [500, 500]);
    expect(heightAt(ctx, 100, 302)?.raw).toBe(500);
    expect(heightAt(ctx, 101, 302)?.raw).toBe(0); // gap 5 > zeroGap 0.5: zero between
    expect(heightAt(ctx, 104.5, 302)?.raw).toBe(0);
    expect(heightAt(ctx, 100.025, 302)?.raw).toBeCloseTo(250); // SHOULDER_MAX 0.05, halfway down
    expect(heightAt(ctx, 104.975, 302)?.raw).toBeCloseTo(250); // rising shoulder
  });

  it("joined run: linear in world height between the points", () => {
    const ctx = fakeExactCtx([100, 100.5], [500, 250]);
    const hit = heightAt(ctx, 100.25, 302);
    expect(hit?.raw).toBeCloseTo(375);
    expect(hit?.y).toBeCloseTo(surfaceY(375, ctx.ui, 1000));
  });

  it("single point, no ghosts: rising and falling shoulders either side", () => {
    const ctx = fakeExactCtx([100], [500]);
    expect(heightAt(ctx, 100, 302)?.raw).toBe(500);
    expect(heightAt(ctx, 99.975, 302)?.raw).toBeCloseTo(250); // rising shoulder
    expect(heightAt(ctx, 100.025, 302)?.raw).toBeCloseTo(250); // falling shoulder
    expect(heightAt(ctx, 99.9, 302)?.raw).toBe(0);
    expect(heightAt(ctx, 100.1, 302)?.raw).toBe(0);
  });
});

function projectTest(vp: Float32Array, x: number, y: number, z: number, W: number, H: number): [number, number] | null {
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (!(w > 0)) return null;
  return [((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w) * 0.5 * W + 0.5 * W, (1 - (((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w) * 0.5 + 0.5)) * H];
}

describe("nearest on a hand-built exact tile (D2)", () => {
  it("picks the closest point by screen distance", () => {
    const n = 1;
    const tidx = {
      tileCount: n, rootCount: n,
      offset: new Float64Array(n), length: new Uint32Array(n), rawLength: new Uint32Array(n),
      kind: new Uint8Array(n).fill(1), encoding: new Uint8Array(n), level: new Uint16Array(n),
      firstChild: new Uint32Array(n), childCount: new Uint16Array(n),
      gridW: new Uint16Array(n), gridH: new Uint16Array(n),
      mzMin: new Float64Array(n), mzMax: new Float64Array(n),
      rtMin: new Float64Array(n), rtMax: new Float64Array(n),
      maxIntensity: new Float32Array(n).fill(1000), nPoints: new Uint32Array(n).fill(3),
    };
    tidx.mzMin[0] = 0; tidx.mzMax[0] = 1000; tidx.rtMin[0] = 0; tidx.rtMax[0] = 600;
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1e9 });
    cache.insert({
      idx: 0, kind: "exact", firstChild: 0, childCount: 0, gpuLayer: null, gpuBuf: null,
      bytes: 0,
      cpu: {
        id: 0, ok: true, kind: "exact", bytes: 0,
        mz: Float64Array.from([100, 200, 300]),
        inten: Float32Array.from([100, 900, 50]),
        scanIds: Int32Array.from([0]), scanOff: Int32Array.from([0]), scanCount: Int32Array.from([3]),
        instances: new Float32Array(4 * 4), hasGhosts: false,
      },
    });
    const scans: ScanTable = {
      scanCount: 1, rt: Float64Array.from([300]), rtEnd: Float64Array.from([304]),
      spectrumIndex: Uint32Array.from([7]), nPoints: Uint32Array.from([3]), tic: new Float32Array(1), flags: new Uint32Array(1),
    };
    const cam = new OrbitCamera();
    cam.elevation = 1.0;
    cam.distance = 2;
    const vp = cam.viewProjection(1000, 700) as unknown as Float32Array;
    const t = makeTransform(meta, 0, 0);
    const y200 = surfaceY(900, { gain: 1, clampN: 1, mode: 0, sy: 0 }, 1000);
    const pp = projectTest(vp, (200 - 500) * t.kx, y200, (302 - 300) * t.kz, 1000, 700)!;
    const res = nearest(
      {
        tidx, scans, meta, cache, transform: t, target: { mz: 500, rt: 300 },
        ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, vp, viewW: 1000, viewH: 700,
        cursor: [pp[0] + 4, pp[1]],
      },
      { mz: 210, rt: 302, world: [0, 0.3, 0] },
      [0],
    );
    expect(res?.exact).toBe(true);
    expect(res?.mz).toBe(200);
    expect(res?.intensity).toBe(900);
    expect(res?.scanId).toBe(0);
    expect(res?.spectrumIndex).toBe(7);
  });

  function d2Ctx() {
    const n = 1;
    const tidx = {
      tileCount: n, rootCount: n,
      offset: new Float64Array(n), length: new Uint32Array(n), rawLength: new Uint32Array(n),
      kind: new Uint8Array(n).fill(1), encoding: new Uint8Array(n), level: new Uint16Array(n),
      firstChild: new Uint32Array(n), childCount: new Uint16Array(n),
      gridW: new Uint16Array(n), gridH: new Uint16Array(n),
      mzMin: new Float64Array(n), mzMax: new Float64Array(n),
      rtMin: new Float64Array(n), rtMax: new Float64Array(n),
      maxIntensity: new Float32Array(n).fill(1000), nPoints: new Uint32Array(n).fill(3),
    };
    tidx.mzMin[0] = 0; tidx.mzMax[0] = 1000; tidx.rtMin[0] = 0; tidx.rtMax[0] = 600;
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1e9 });
    cache.insert({
      idx: 0, kind: "exact", firstChild: 0, childCount: 0, gpuLayer: null, gpuBuf: null,
      bytes: 0,
      cpu: {
        id: 0, ok: true, kind: "exact", bytes: 0,
        mz: Float64Array.from([100, 200, 300]),
        inten: Float32Array.from([100, 900, 50]),
        scanIds: Int32Array.from([0]), scanOff: Int32Array.from([0]), scanCount: Int32Array.from([3]),
        instances: new Float32Array(4 * 4), hasGhosts: false,
      },
    });
    const scans: ScanTable = {
      scanCount: 1, rt: Float64Array.from([300]), rtEnd: Float64Array.from([304]),
      spectrumIndex: Uint32Array.from([7]), nPoints: Uint32Array.from([3]), tic: new Float32Array(1), flags: new Uint32Array(1),
    };
    const cam = new OrbitCamera();
    cam.elevation = 1.0;
    cam.distance = 2;
    const vp = cam.viewProjection(1000, 700) as unknown as Float32Array;
    const t = makeTransform(meta, 0, 0);
    return { tidx, scans, cache, vp, t };
  }

  it("a cursor 3 px from a point's projection returns that point", () => {
    const { tidx, scans, cache, vp, t } = d2Ctx();
    const y = surfaceY(50, { gain: 1, clampN: 1, mode: 0, sy: 0 }, 1000); // point 300
    const p300 = projectTest(vp, (300 - 500) * t.kx, y, (300 - 300) * t.kz, 1000, 700)!;
    const res = nearest(
      { tidx, scans, meta, cache, transform: t, target: { mz: 500, rt: 300 },
        ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, vp, viewW: 1000, viewH: 700,
        cursor: [p300[0] + 3, p300[1]] },
      { mz: 300, rt: 302, world: [0, 0.3, 0] },
      [0],
    );
    expect(res?.mz).toBe(300);
  });

  it("a cursor anywhere along a long block (mid scan time) returns that block's point", () => {
    const { tidx, scans, cache, vp, t } = d2Ctx();
    const y = surfaceY(900, { gain: 1, clampN: 1, mode: 0, sy: 0 }, 1000); // point 200
    // hit at rt 303.5: far from the scan start (300); distance must clamp rt to the block
    const onBlock = projectTest(vp, (200 - 500) * t.kx, y, (303.5 - 300) * t.kz, 1000, 700)!;
    const res = nearest(
      { tidx, scans, meta, cache, transform: t, target: { mz: 500, rt: 300 },
        ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, vp, viewW: 1000, viewH: 700,
        cursor: [onBlock[0] + 1, onBlock[1] + 1] },
      { mz: 201, rt: 303.5, world: [0, 0.3, 0] },
      [0],
    );
    expect(res?.mz).toBe(200);
    expect(res?.rt).toBe(300);
  });

  it("world is the point's own coordinates, not the hit's", () => {
    const { tidx, scans, cache, vp, t } = d2Ctx();
    const y = surfaceY(900, { gain: 1, clampN: 1, mode: 0, sy: 0 }, 1000);
    const pp = projectTest(vp, (200 - 500) * t.kx * t.sx, y, 0, 1000, 700)!;
    const res = nearest(
      { tidx, scans, meta, cache, transform: t, target: { mz: 500, rt: 300 },
        ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, vp, viewW: 1000, viewH: 700,
        cursor: [pp[0] + 2, pp[1] + 2] },
      { mz: 210, rt: 302, world: [9, 9, 9] }, // hit world deliberately bogus
      [0],
    );
    expect(res?.world[0]).toBeCloseTo((200 - 500) * t.kx * t.sx, 10);
    expect(res?.world[1]).toBeCloseTo(y, 10);
    expect(res?.world[2]).toBeCloseTo((300 - 300) * t.kz * t.sz, 10);
  });
});

describe("row_rt is tile-relative (B5)", () => {
  it("maps absolute rt through rtMin + rowRt for a tile far from rt 0", () => {
    const metaOff = { ...meta, rt_min: 1720, rt_max: 2320 } as Meta;
    const n = 1;
    const tidx = {
      tileCount: n, rootCount: n,
      offset: new Float64Array(n), length: new Uint32Array(n), rawLength: new Uint32Array(n),
      kind: new Uint8Array(n), encoding: new Uint8Array(n), level: new Uint16Array(n),
      firstChild: new Uint32Array(n), childCount: new Uint16Array(n),
      gridW: new Uint16Array(n).fill(128), gridH: new Uint16Array(n).fill(64),
      mzMin: new Float64Array(n), mzMax: new Float64Array(n),
      rtMin: new Float64Array(n), rtMax: new Float64Array(n),
      maxIntensity: new Float32Array(n).fill(1000), nPoints: new Uint32Array(n),
    };
    tidx.mzMin[0] = 0; tidx.mzMax[0] = 1000; tidx.rtMin[0] = 1720; tidx.rtMax[0] = 2320;
    const peakCol = 64;
    const peakRow = 32;
    const plane = new Float32Array(128 * 64);
    plane[peakRow * 128 + peakCol] = 1000;
    const rowRt = new Float32Array(64);
    for (let r = 0; r < 64; r++) rowRt[r] = (r + 0.5) * (600 / 64); // relative to tile rtMin
    const cache = new TileCache({ maxGridLayers: 8, maxExactBytes: 1e9 });
    cache.insert({
      idx: 0, kind: "grid", firstChild: 0, childCount: 0, gpuLayer: 0, gpuBuf: null,
      bytes: 0, cpu: { id: 0, ok: true, kind: "grid", bytes: 0, plane, rowRt },
    });
    const scans: ScanTable = {
      scanCount: 0, rt: new Float64Array(0), rtEnd: new Float64Array(0),
      spectrumIndex: new Uint32Array(0), nPoints: new Uint32Array(0), tic: new Float32Array(0), flags: new Uint32Array(0),
    };
    const ctx: SurfaceCtx = {
      tidx, scans, meta: metaOff, cache,
      transform: makeTransform(metaOff, 0, 0), target: { mz: 500, rt: 2020 },
      ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, stickHalfMz: 1, zeroGap: 0.5, drawList: [0],
    };
    const mz = (peakCol + 0.5) * (1000 / 128);
    const rt = 1720 + (peakRow + 0.5) * (600 / 64);
    expect(heightAt(ctx, mz, rt)?.raw).toBe(1000);
    const cam = new OrbitCamera();
    cam.elevation = 1.0;
    cam.distance = 2;
    const vp = cam.viewProjection(1000, 700) as unknown as Float32Array;
    const res = nearest(
      {
        tidx, scans, meta: metaOff, cache, transform: ctx.transform, target: ctx.target,
        ui: ctx.ui, vp, viewW: 1000, viewH: 700, cursor: [500, 350],
      },
      { mz, rt, world: [0, 0.3, 0] },
      [0],
    );
    expect(res?.exact).toBe(false);
    expect(res?.rt).toBeCloseTo(rt, 1);
    expect(res?.rt).toBeGreaterThan(1700); // pre-fix bug: tile-relative value read as absolute
  });
});
