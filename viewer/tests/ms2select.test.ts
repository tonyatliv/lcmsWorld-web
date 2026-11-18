import { describe, expect, it } from "vitest";
import { averageSpectra } from "../src/ms2/average.ts";
import { boxSelect, nearestSpectrum, reachFor, stepSpectrum } from "../src/ms2/select.ts";
import { MS2_NO_WINDOW, type Ms2Index } from "../src/format/ms2.ts";

function mkIx(rt: number[], prec: number[], iso?: [number, number][], window?: number[]): Ms2Index {
  const n = rt.length;
  return {
    count: n,
    rt: Float64Array.from(rt),
    precursorMz: Float64Array.from(prec),
    isoLo: Float32Array.from(iso ? iso.map((w) => w[0]) : new Array(n).fill(NaN)),
    isoHi: Float32Array.from(iso ? iso.map((w) => w[1]) : new Array(n).fill(NaN)),
    spectrumIndex: Uint32Array.from(rt.map((_, i) => i)),
    parentIndex: new Uint32Array(n).fill(0xffffffff),
    window: Uint16Array.from(window ?? new Array(n).fill(MS2_NO_WINDOW)),
    charge: new Uint8Array(n),
    flags: new Uint8Array(n).fill(3),
    block: new Uint32Array(n).fill(0),
    firstPeak: new Uint32Array(n),
    nPeaks: new Uint32Array(n),
    collisionEnergy: new Float32Array(n),
    precursorIntensity: new Float32Array(n),
  };
}

describe("nearestSpectrum (1.3)", () => {
  const ix = mkIx([10, 20, 30, 40], [500, 501, 600, 700]);
  it("picks the best combined score inside reach", () => {
    expect(nearestSpectrum(ix, 500.5, 21, { acquisition: "dda", rtReach: 5, mzReach: 2 })).toBe(1);
  });
  it("-1 when out of RT reach", () => {
    expect(nearestSpectrum(ix, 500, 18, { acquisition: "dda", rtReach: 1, mzReach: 2 })).toBe(-1);
  });
  it("-1 when out of m/z reach", () => {
    expect(nearestSpectrum(ix, 550, 10, { acquisition: "dda", rtReach: 5, mzReach: 2 })).toBe(-1);
  });
  it("tie goes to the earlier spectrum", () => {
    const tie = mkIx([10, 30], [500, 500]);
    expect(nearestSpectrum(tie, 500, 20, { acquisition: "dda", rtReach: 10.0001, mzReach: 1 })).toBe(0);
  });
  it("DIA: window must contain mz, nearest RT wins", () => {
    const dia = mkIx(
      [10, 20, 30, 100],
      [NaN, NaN, NaN, NaN],
      [
        [400, 420],
        [400, 420],
        [780, 800],
        [400, 420],
      ],
      [0, 0, 1, 0],
    );
    expect(nearestSpectrum(dia, 410, 25, { acquisition: "dia", rtReach: 10, mzReach: 0 })).toBe(1);
    expect(nearestSpectrum(dia, 410, 95, { acquisition: "dia", rtReach: 10, mzReach: 0 })).toBe(3);
    expect(nearestSpectrum(dia, 500, 25, { acquisition: "dia", rtReach: 100, mzReach: 0 })).toBe(-1);
  });
  it("reaches follow the plan formulas", () => {
    expect(reachFor(60, 400, "dda")).toEqual({ rtReach: 3, mzReach: 12 });
    expect(reachFor(10, 1, "dda")).toEqual({ rtReach: 3, mzReach: 0.03 });
  });
});

describe("boxSelect (1.3)", () => {
  const prec = Array.from({ length: 60 }, (_, i) => 500 + i);
  const rt = Array.from({ length: 60 }, (_, i) => i);
  it("DDA: precursor inside the box, capped at 50 nearest RT centre", () => {
    const sel = boxSelect(mkIx(rt, prec), 499, 599, -1, 61, "dda");
    expect(sel.length).toBe(50);
    // centre 30: the kept ones are 5..54
    expect(sel[0]).toBe(5);
    expect(sel[49]).toBe(54);
  });
  it("DIA: whole window must lie inside the m/z range", () => {
    const dia = mkIx(
      [10, 11, 12],
      [NaN, NaN, NaN],
      [
        [400, 420],
        [410, 430],
        [780, 800],
      ],
      [0, 1, 2],
    );
    expect(boxSelect(dia, 400, 420, 5, 15, "dia")).toEqual([0]);
    expect(boxSelect(dia, 400, 430, 5, 15, "dia")).toEqual([0, 1]);
  });
});

describe("stepSpectrum (1.1 item 4)", () => {
  it("DDA steps through in time", () => {
    const ix = mkIx([10, 20, 30], [500, 501, 600]);
    expect(stepSpectrum(ix, 0, 1, "dda")).toBe(1);
    expect(stepSpectrum(ix, 0, -1, "dda")).toBe(-1);
    expect(stepSpectrum(ix, 2, 1, "dda")).toBe(-1);
  });
  it("DIA steps stay in the same window", () => {
    const ix = mkIx([10, 11, 12, 13, 14], [NaN, NaN, NaN, NaN, NaN], [
      [400, 420],
      [780, 800],
      [400, 420],
      [780, 800],
      [400, 420],
    ], [0, 1, 0, 1, 0]);
    expect(stepSpectrum(ix, 0, 1, "dia")).toBe(2);
    expect(stepSpectrum(ix, 2, 1, "dia")).toBe(4);
    expect(stepSpectrum(ix, 4, 1, "dia")).toBe(-1);
    expect(stepSpectrum(ix, 2, -1, "dia")).toBe(0);
  });
});

describe("averageSpectra (1.6)", () => {
  it("averages two known spectra with exact expected output", () => {
    const a = { mz: [100.0, 200.0], intensity: [10, 5] }; // scaled: 1, 0.5
    const b = { mz: [100.0, 300.0], intensity: [2, 4] }; // scaled: 0.5, 1
    const avg = averageSpectra([a, b], 0.1);
    // bins: 100 -> (1+0.5)/2 = 0.75; 200 -> 0.25; 300 -> 0.5; max 0.75 -> 1, 1/3, 2/3
    expect(Array.from(avg.mz)).toEqual([100.0, 200.0, 300.0]);
    expect(avg.intensity[0]).toBeCloseTo(1, 6);
    expect(avg.intensity[1]).toBeCloseTo(1 / 3, 6);
    expect(avg.intensity[2]).toBeCloseTo(2 / 3, 6);
  });
  it("zero-intensity spectra and empties do not divide by zero", () => {
    const avg = averageSpectra([{ mz: [], intensity: [] }, { mz: [50], intensity: [3] }], 0.01);
    expect(Array.from(avg.mz)).toEqual([50]);
    expect(avg.intensity[0]).toBeCloseTo(1, 6);
  });
  it("profile-style dense spectra merge into one polyline", () => {
    const s1 = { mz: [100, 100.01, 100.02], intensity: [1, 2, 1] };
    const s2 = { mz: [100.01, 100.02, 100.03], intensity: [1, 2, 1] };
    const avg = averageSpectra([s1, s2], 0.01);
    expect(avg.mz.length).toBe(4);
    // weighted mean of the 100.02 bin peaks (2 and 2, both max-scaled to 1)
    expect(avg.mz[2]).toBeCloseTo(100.02, 6);
  });
});
