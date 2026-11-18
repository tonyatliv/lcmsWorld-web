import { describe, expect, it } from "vitest";
import type { Ms2Index } from "../src/format/ms2.ts";
import { MS2_DOT_CAP, visibleMs2Count, visibleMs2Points } from "../src/ms2/dots.ts";

function fakeIndex(rts: number[], mzs: number[]): Ms2Index {
  const isoLo = new Float32Array(rts.length).fill(NaN);
  const isoHi = new Float32Array(rts.length).fill(NaN);
  return {
    count: rts.length,
    rt: Float64Array.from(rts),
    precursorMz: Float64Array.from(mzs),
    isoLo,
    isoHi,
    spectrumIndex: new Uint32Array(rts.length),
    parentIndex: new Uint32Array(rts.length),
    window: new Uint16Array(rts.length),
    charge: new Uint8Array(rts.length),
    flags: new Uint8Array(rts.length),
    block: new Uint32Array(rts.length),
    firstPeak: new Uint32Array(rts.length),
    nPeaks: new Uint32Array(rts.length),
    collisionEnergy: new Float32Array(rts.length),
    precursorIntensity: new Float32Array(rts.length),
  };
}

describe("visibleMs2Count", () => {
  const ix = fakeIndex(
    [10, 20, 30, 40, 50],
    [100, 200, 300, 400, 500],
  );
  it("counts rows inside the region (RT window + m/z test)", () => {
    expect(visibleMs2Count(ix, { mz0: 150, mz1: 350, rt0: 15, rt1: 35 })).toBe(2);
    expect(visibleMs2Count(ix, { mz0: 0, mz1: 1e6, rt0: 0, rt1: 1e6 })).toBe(5);
    expect(visibleMs2Count(ix, { mz0: 0, mz1: 1e6, rt0: 100, rt1: 200 })).toBe(0);
    // boundaries inclusive
    expect(visibleMs2Count(ix, { mz0: 100, mz1: 100, rt0: 10, rt1: 10 })).toBe(1);
  });
  it("stops past the cap so a zoomed-out view stays cheap", () => {
    const n = 5000;
    const rts: number[] = [];
    const mzs: number[] = [];
    for (let i = 0; i < n; i++) {
      rts.push(i);
      mzs.push(100);
    }
    const big = fakeIndex(rts, mzs);
    const got = visibleMs2Count(big, { mz0: 0, mz1: 1e6, rt0: -1, rt1: 1e9 });
    expect(got).toBeGreaterThan(MS2_DOT_CAP);
    expect(got).toBeLessThanOrEqual(MS2_DOT_CAP + 1);
  });
});

describe("visibleMs2Points", () => {
  it("returns the visible rows in order", () => {
    const ix = fakeIndex([10, 20, 30], [100, 200, 300]);
    const pts = visibleMs2Points(ix, { mz0: 150, mz1: 1e6, rt0: 0, rt1: 1e6 });
    expect(pts).toEqual([
      { mz: 200, rt: 20 },
      { mz: 300, rt: 30 },
    ]);
  });
});
