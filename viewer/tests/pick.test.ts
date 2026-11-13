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
    expect(surfaceY(500, { gain: 1, clampN: 1, mode: 0, sy: 2 }, 1000)).toBeCloseTo(0.5 * 0.35 * 3); // sy=1+2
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
    spectrumIndex: new Uint32Array(0), nPoints: new Uint32Array(0), tic: new Float32Array(0),
  };
  const ctx: SurfaceCtx = {
    tidx, scans, meta, cache,
    transform: makeTransform(meta, 0, 0), target: { mz: 500, rt: 300 },
    ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, stickHalfMz: 1, drawList: [0],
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

describe("nearest on a hand-built exact tile", () => {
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
        instances: new Float32Array(4 * 4),
      },
    });
    const scans: ScanTable = {
      scanCount: 1, rt: Float64Array.from([300]), rtEnd: Float64Array.from([304]),
      spectrumIndex: Uint32Array.from([7]), nPoints: Uint32Array.from([3]), tic: new Float32Array(1),
    };
    const cam = new OrbitCamera();
    cam.elevation = 1.0;
    cam.distance = 2;
    const vp = cam.viewProjection(1000, 700) as unknown as Float32Array;
    const t = makeTransform(meta, 0, 0);
    const res = nearest(
      {
        tidx, scans, meta, cache, transform: t, target: { mz: 500, rt: 300 },
        ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, vp, viewW: 1000, viewH: 700,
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
      spectrumIndex: new Uint32Array(0), nPoints: new Uint32Array(0), tic: new Float32Array(0),
    };
    const ctx: SurfaceCtx = {
      tidx, scans, meta: metaOff, cache,
      transform: makeTransform(metaOff, 0, 0), target: { mz: 500, rt: 2020 },
      ui: { gain: 1, clampN: 1, mode: 0, sy: 0 }, stickHalfMz: 1, drawList: [0],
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
        ui: ctx.ui, vp, viewW: 1000, viewH: 700,
      },
      { mz, rt, world: [0, 0.3, 0] },
      [0],
    );
    expect(res?.exact).toBe(false);
    expect(res?.rt).toBeCloseTo(rt, 1);
    expect(res?.rt).toBeGreaterThan(1700); // pre-fix bug: tile-relative value read as absolute
  });
});
