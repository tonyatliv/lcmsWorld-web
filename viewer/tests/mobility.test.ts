import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { decodeMobx, decodeMoim } from "../src/format/mobility.ts";
import { decodeMobilityFrame, type MobilityFrame } from "../src/format/mobilityBlock.ts";
import { openFile } from "../src/format/open.ts";
import type { ByteSource } from "../src/io/ByteSource.ts";
import { framesFor } from "../src/mobility/follow.ts";
import { buildInstances, buildLensInstances, imBounds, mzOfTof, type MzModel } from "../src/mobility/instances.ts";
import { nearestPoint } from "../src/mobility/pick.ts";
import { binSlabsTof, maxIntensity, scaleSlabsTo, sumSlabs, type Slabs } from "../src/mobility/sum.ts";
import { TINY_LCMS_B64 } from "./fixtures/tiny.lcms.base64.ts";

class BufferSource implements ByteSource {
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  async read(offset: number, length: number): Promise<ArrayBuffer> {
    if (offset + length > this.buf.length) throw new Error("out of range");
    return this.buf.slice(offset, offset + length).buffer;
  }
}

const GOLDEN_33 = new Uint8Array([
  4, 0, 0, 0, 5, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 5, 251, 180, 24, 7, 1, 9, 172, 2, 255, 255,
  255, 255, 15, 1, 0,
]);

const MODEL: MzModel = { intercept: 10.0, slope: 7.853768e-5 };

describe("mobility data layer (PLAN_MOBILITY I4)", () => {
  it("decodeMobilityFrame decodes the 33-byte golden block and rejects truncated or trailing bytes", () => {
    const f = decodeMobilityFrame(GOLDEN_33);
    expect(Array.from(f.offsets)).toEqual([0, 0, 3, 3, 5]);
    expect(Array.from(f.tof)).toEqual([0, 5, 400000, 7, 8]);
    expect(Array.from(f.intensity)).toEqual([9, 300, 4294967295, 1, 0]);

    expect(() => decodeMobilityFrame(GOLDEN_33.subarray(0, GOLDEN_33.length - 1))).toThrow();
    const extra = new Uint8Array(GOLDEN_33.length + 1);
    extra.set(GOLDEN_33);
    expect(() => decodeMobilityFrame(extra)).toThrow(/bytes left over/);
  });

  it("sumSlabs sums equal TOFs across scans and frames and collapses when group > nScans", () => {
    const frameA: MobilityFrame = {
      offsets: new Uint32Array([0, 2, 4, 5, 7]),
      tof: new Uint32Array([10, 20, 20, 30, 15, 15, 40]),
      intensity: new Uint32Array([5, 7, 11, 13, 3, 17, 19]),
    };
    const frameB: MobilityFrame = {
      offsets: new Uint32Array([0, 1, 2, 2, 4]),
      tof: new Uint32Array([20, 25, 15, 50]),
      intensity: new Uint32Array([23, 29, 31, 37]),
    };

    const slabs = sumSlabs([frameA, frameB], 4, 2);
    expect(Array.from(slabs.scan0)).toEqual([0, 2]);
    expect(Array.from(slabs.scan1)).toEqual([1, 3]);
    expect(Array.from(slabs.slabOffset)).toEqual([0, 4, 7]);
    // Slab 0 (scans 0,1): TOF 10 -> 5; TOF 20 -> 7+11+23 = 41; TOF 25 -> 29; TOF 30 -> 13
    expect(Array.from(slabs.tof.subarray(0, 4))).toEqual([10, 20, 25, 30]);
    expect(Array.from(slabs.intensity.subarray(0, 4))).toEqual([5, 41, 29, 13]);
    // Slab 1 (scans 2,3): TOF 15 -> 3+17+31 = 51; TOF 40 -> 19; TOF 50 -> 37
    expect(Array.from(slabs.tof.subarray(4, 7))).toEqual([15, 40, 50]);
    expect(Array.from(slabs.intensity.subarray(4, 7))).toEqual([51, 19, 37]);

    const single = sumSlabs([frameA, frameB], 4, 10);
    expect(Array.from(single.scan0)).toEqual([0]);
    expect(Array.from(single.scan1)).toEqual([3]);
    expect(Array.from(single.slabOffset)).toEqual([0, 7]);
    expect(Array.from(single.tof)).toEqual([10, 15, 20, 25, 30, 40, 50]);
  });

  it("buildInstances writes end dummies, non-negative contiguous slab edges, and ascending m/z per slab", () => {
    const frame: MobilityFrame = {
      offsets: new Uint32Array([0, 2, 3, 5, 6]),
      tof: new Uint32Array([100_000, 120_000, 110_000, 130_000, 150_000, 140_000]),
      intensity: new Uint32Array([10, 20, 30, 40, 50, 60]),
    };
    const oneOverK0 = new Float64Array([1.6, 1.4, 1.2, 1.0]);
    const slabs = sumSlabs([frame], 4, 2);
    const { imLo } = imBounds(oneOverK0);
    const mzOrigin = mzOfTof(100_000, MODEL);
    const inst = buildInstances(slabs, MODEL, oneOverK0, mzOrigin, imLo);

    const nRecords = slabs.tof.length + 2;
    expect(inst.length).toBe(nRecords * 4);
    // Dummies at both ends
    expect(inst[2]).toBe(-1);
    expect(inst[3]).toBe(-1);
    expect(inst[(nRecords - 1) * 4 + 2]).toBe(-1);
    expect(inst[(nRecords - 1) * 4 + 3]).toBe(-1);

    // Real records: t0 >= 0, t0 < t1, m/z ascending within each slab, contiguous slab edges
    const slabRanges: Array<{ t0: number; t1: number }> = [];
    let rec = 1;
    for (let g = 0; g < slabs.scan0.length; g++) {
      const count = slabs.slabOffset[g + 1] - slabs.slabOffset[g];
      expect(count).toBeGreaterThan(0);
      const t0 = inst[rec * 4 + 2];
      const t1 = inst[rec * 4 + 3];
      expect(t0).toBeGreaterThanOrEqual(0);
      expect(t1).toBeGreaterThan(t0);
      slabRanges.push({ t0, t1 });
      let prevDmz = -Infinity;
      for (let i = 0; i < count; i++) {
        const dmz = inst[(rec + i) * 4 + 0];
        expect(dmz).toBeGreaterThan(prevDmz);
        expect(inst[(rec + i) * 4 + 2]).toBe(t0);
        expect(inst[(rec + i) * 4 + 3]).toBe(t1);
        prevDmz = dmz;
      }
      rec += count;
    }
    // Slab 0 (scans 0..1, higher 1/K0) and Slab 1 (scans 2..3, lower 1/K0) share exact edge
    expect(slabRanges[1].t0).toBe(0);
    expect(slabRanges[1].t1).toBe(slabRanges[0].t0);
  });

  it("nearestPoint finds the closest point in the matching slab and returns null outside mzTol", () => {
    const frame: MobilityFrame = {
      offsets: new Uint32Array([0, 2, 4]),
      tof: new Uint32Array([150_000, 200_000, 160_000, 220_000]),
      intensity: new Uint32Array([100, 250, 300, 450]),
    };
    const oneOverK0 = new Float64Array([1.5, 1.1]);
    const slabs = sumSlabs([frame], 2, 1);

    const targetMz = mzOfTof(200_000, MODEL);
    const hit = nearestPoint(slabs, MODEL, oneOverK0, targetMz + 0.002, 1.48, 0.01);
    expect(hit).not.toBeNull();
    expect(hit!.mz).toBeCloseTo(targetMz, 9);
    expect(hit!.intensity).toBe(250);
    expect(hit!.scan0).toBe(0);
    expect(hit!.scan1).toBe(0);
    expect(hit!.im).toBeCloseTo(1.5, 9);

    // Outside mzTol -> null
    expect(nearestPoint(slabs, MODEL, oneOverK0, targetMz + 0.05, 1.48, 0.01)).toBeNull();
    // Outside 1/K0 range -> null
    expect(nearestPoint(slabs, MODEL, oneOverK0, targetMz, 2.5, 1.0)).toBeNull();
  });

  it("framesFor selects n=1 and n=3 centred on targetRt and clips cleanly at both ends", () => {
    const scanRt = new Float64Array([10, 20, 30, 40, 50, 60]);
    const recordOfScan = new Map<number, number>([
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]);

    expect(framesFor(scanRt, recordOfScan, 31, 1)).toEqual([2]);
    expect(framesFor(scanRt, recordOfScan, 31, 3)).toEqual([1, 2, 3]);
    // Near start of run: clipped, still 3 rows
    expect(framesFor(scanRt, recordOfScan, 2, 3)).toEqual([0, 1, 2]);
    expect(framesFor(scanRt, recordOfScan, 11, 3)).toEqual([0, 1, 2]);
    // Near end of run: clipped, still 3 rows
    expect(framesFor(scanRt, recordOfScan, 59, 3)).toEqual([3, 4, 5]);
    expect(framesFor(scanRt, recordOfScan, 999, 3)).toEqual([3, 4, 5]);
  });

  it("decodeMobx tolerates wider record_size and refuses smaller; decodeMoim decodes f64 array", () => {
    const raw = new ArrayBuffer(8 + 40);
    const dv = new DataView(raw);
    dv.setUint32(0, 1, true);
    dv.setUint32(4, 40, true); // 8 extra unknown bytes
    dv.setUint32(8, 7, true);
    dv.setUint32(12, 1234, true);
    dv.setBigUint64(16, 4096n, true);
    dv.setUint32(24, 500, true);
    dv.setUint32(28, 900, true);
    dv.setFloat32(32, 9999, true);
    dv.setUint8(36, 1);
    const recs = decodeMobx(raw);
    expect(recs).toEqual([
      {
        scanId: 7,
        nPoints: 1234,
        offset: 4096,
        length: 500,
        rawLength: 900,
        maxIntensity: 9999,
        encoding: 1,
      },
    ]);

    const small = new ArrayBuffer(8 + 28);
    const dvSmall = new DataView(small);
    dvSmall.setUint32(0, 1, true);
    dvSmall.setUint32(4, 28, true);
    expect(() => decodeMobx(small)).toThrow(/record_size 28 < 32/);

    const moimBuf = new ArrayBuffer(16);
    const dvMoim = new DataView(moimBuf);
    dvMoim.setFloat64(0, 1.6, true);
    dvMoim.setFloat64(8, 0.6, true);
    expect(Array.from(decodeMoim(moimBuf))).toEqual([1.6, 0.6]);
  });

  it("reads small_mobility.lcms from disk: 60 records, 100 1/K0 values, record 0 block matches SCAN row 0 tic", async () => {
    // Plain file without mobility returns null
    const tinyBytes = Uint8Array.from(atob(TINY_LCMS_B64), (c) => c.charCodeAt(0));
    const plainFile = await openFile(new BufferSource(tinyBytes));
    expect(await plainFile.mobility()).toBeNull();

    const fsModuleName = "node:fs/promises";
    const fs = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFile(path: URL): Promise<Uint8Array>;
    };
    const diskBytes = new Uint8Array(
      await fs.readFile(new URL("../public/fixtures/small_mobility.lcms", import.meta.url)),
    );
    const file = await openFile(new BufferSource(diskBytes));
    const mob = await file.mobility();
    expect(mob).not.toBeNull();
    expect(mob!.records.length).toBe(60);
    expect(mob!.oneOverK0.length).toBe(100);
    expect(mob!.oneOverK0[0]).toBeCloseTo(1.6, 9);
    expect(mob!.oneOverK0[99]).toBeCloseTo(0.6, 9);

    const rec0 = mob!.records[0];
    expect(rec0.scanId).toBe(0);
    const stored = new Uint8Array(await file.source.read(rec0.offset, rec0.length));
    const raw = rec0.encoding === 0 ? stored : unzlibSync(stored);
    expect(raw.byteLength).toBe(rec0.rawLength);
    const frame0 = decodeMobilityFrame(raw);
    expect(frame0.tof.length).toBe(rec0.nPoints);
    let sum = 0;
    for (let i = 0; i < frame0.intensity.length; i++) sum += frame0.intensity[i];
    const tic0 = file.scans.tic[0];
    expect(Math.abs(sum - tic0) / Math.max(sum, tic0, 1)).toBeLessThanOrEqual(1e-5);
  });
});

describe("mobility m/z binning", () => {
  const slabs: Slabs = {
    // slab 0: TOFs 7, 8, 9, 15, 16; slab 1: TOF 8
    tof: Uint32Array.from([7, 8, 9, 15, 16, 8]),
    intensity: Float64Array.from([1, 2, 4, 8, 16, 32]),
    slabOffset: Uint32Array.from([0, 5, 6]),
    scan0: Uint32Array.from([0, 2]),
    scan1: Uint32Array.from([1, 3]),
  };

  it("sums each slab's points into bins of N TOF indices at the bin centre", () => {
    const b = binSlabsTof(slabs, 8);
    // slab 0: bin 0 (TOF 7) -> centre 4; bin 1 (8, 9, 15) -> 12; bin 2 (16) -> 20; slab 1: bin 1 -> 12
    expect(Array.from(b.tof)).toEqual([4, 12, 20, 12]);
    expect(Array.from(b.intensity)).toEqual([1, 14, 16, 32]);
    expect(Array.from(b.slabOffset)).toEqual([0, 3, 4]);
    expect(b.scan0).toBe(slabs.scan0);
  });

  it("returns the slabs unchanged for 1 bin and rejects invalid sizes", () => {
    expect(binSlabsTof(slabs, 1)).toBe(slabs);
    expect(() => binSlabsTof(slabs, 0)).toThrow(/invalid bins/);
    expect(() => binSlabsTof(slabs, 2.5)).toThrow(/invalid bins/);
  });
});

describe("magnify lens instances", () => {
  it("lays each frame's slabs across its own time interval, 1/K0 increasing with time", () => {
    const model: MzModel = { intercept: 10, slope: 1e-4 };
    // 4 scans, 1/K0 falling from 1.3 to 1.0 (as in a TIMS ramp); slab edges at 1.35/1.15/0.95
    const k0 = Float64Array.from([1.3, 1.2, 1.1, 1.0]);
    const slabs: Slabs = {
      tof: Uint32Array.from([100, 200]),
      intensity: Float64Array.from([5, 7]),
      slabOffset: Uint32Array.from([0, 1, 2]),
      scan0: Uint32Array.from([0, 2]),
      scan1: Uint32Array.from([1, 3]),
    };
    const inst = buildLensInstances([{ slabs, rt0: 10, rt1: 12 }], model, k0, 0, 10);
    expect(inst.length).toBe(4 * 4);
    expect([inst[2], inst[3]]).toEqual([-1, -1]); // leading dummy
    // slab 0 (scans 0-1, high 1/K0) sits at the late end of the frame's interval
    expect(inst[4]).toBeCloseTo(mzOfTof(100, model), 4);
    expect(inst[5]).toBe(5);
    expect(inst[6]).toBeCloseTo(1, 5);
    expect(inst[7]).toBeCloseTo(2, 5);
    // slab 1 (scans 2-3, low 1/K0) at the early end
    expect(inst[9]).toBe(7);
    expect(inst[10]).toBeCloseTo(0, 5);
    expect(inst[11]).toBeCloseTo(1, 5);
    expect([inst[14], inst[15]]).toEqual([-1, -1]); // trailing dummy
  });
});

describe("magnify lens heights", () => {
  it("scales slabs so their tallest point equals the summed spectrum's tallest point", () => {
    const slabs: Slabs = {
      tof: Uint32Array.from([1, 2, 3]),
      intensity: Float64Array.from([2, 8, 4]),
      slabOffset: Uint32Array.from([0, 3]),
      scan0: Uint32Array.from([0]),
      scan1: Uint32Array.from([0]),
    };
    scaleSlabsTo(slabs, 100);
    expect(Array.from(slabs.intensity)).toEqual([25, 100, 50]);
    expect(maxIntensity(slabs)).toBe(100);
    const empty: Slabs = { ...slabs, tof: new Uint32Array(0), intensity: new Float64Array(0), slabOffset: Uint32Array.from([0, 0]) };
    scaleSlabsTo(empty, 100); // nothing to scale, no error
    expect(empty.intensity.length).toBe(0);
  });
});
