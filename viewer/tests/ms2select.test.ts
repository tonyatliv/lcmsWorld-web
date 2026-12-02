import { describe, expect, it } from "vitest";
import { averageSpectra } from "../src/ms2/average.ts";
import { boxSelect, CLICK_PX, clickableSpectrum, DISTINCT_PX, nearestSpectrum, reachFor, stepSpectrum } from "../src/ms2/select.ts";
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
  it("DDA: precursor inside the box, capped at the cap nearest RT centre", () => {
    const sel = boxSelect(mkIx(rt, prec), 499, 599, -1, 61, "dda", 50);
    expect(sel.length).toBe(50);
    // centre 30: the kept ones are 5..54
    expect(sel[0]).toBe(5);
    expect(sel[49]).toBe(54);
  });
  it("DDA: uncapped by default", () => {
    expect(boxSelect(mkIx(rt, prec), 499, 599, -1, 61, "dda")).toHaveLength(60);
  });
  // windows do not overlap here, so each box says exactly which windows it touched
  const dia = mkIx(
    [10, 11, 12],
    [NaN, NaN, NaN],
    [
      [400, 420],
      [440, 460],
      [780, 800],
    ],
    [0, 1, 2],
  );
  it("DIA: a box inside a window selects the whole window (2026-12-01)", () => {
    expect(boxSelect(dia, 405, 410, 5, 15, "dia")).toEqual([0]);
  });
  it("DIA: a box straddling two windows selects both", () => {
    expect(boxSelect(dia, 415, 445, 5, 15, "dia")).toEqual([0, 1]);
  });
  it("DIA: a box in the gap between windows selects none", () => {
    expect(boxSelect(dia, 425, 435, 5, 15, "dia")).toEqual([]);
  });
  it("DIA: the RT range still bounds the cycles", () => {
    expect(boxSelect(dia, 405, 410, 12, 13, "dia")).toEqual([]); // window 0's rows are out of range
    expect(boxSelect(dia, 405, 410, 10, 10.5, "dia")).toEqual([0]);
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

describe("clickableSpectrum: a click selects only a close, distinct marker", () => {
  // a plain linear "screen": k px per m/z and per second
  const proj = (k: number) => (mz: number, rt: number): [number, number] => [mz * k, rt * k];

  it("zoomed in: the marker under the cursor is clickable; one CLICK_PX + away is not", () => {
    const ix = mkIx([10, 20], [500, 510]);
    const p = proj(10); // spectra 100 px apart
    expect(clickableSpectrum(ix, 0, "dda", 500, [5000, 100], p)).toBe(true);
    expect(clickableSpectrum(ix, 0, "dda", 500, [5000 + CLICK_PX + 1, 100], p)).toBe(false);
    expect(clickableSpectrum(ix, -1, "dda", 500, [5000, 100], p)).toBe(false);
  });

  it("zoomed out: neighbours closer than DISTINCT_PX on screen make it not clickable", () => {
    const ix = mkIx([10, 10.2], [500, 500.2]); // 0.2 apart in both
    const far = proj(10); // ~2.8 px apart: too close to tell apart
    expect(Math.hypot(2, 2)).toBeLessThan(DISTINCT_PX);
    expect(clickableSpectrum(ix, 0, "dda", 500, [5000, 100], far)).toBe(false);
    const near = proj(100); // ~28 px apart: distinct
    expect(clickableSpectrum(ix, 0, "dda", 500, [50000, 1000], near)).toBe(true);
  });

  it("DIA: only the same window's other cycles count as neighbours", () => {
    const iso: [number, number][] = [[400, 425], [425, 450], [400, 425]];
    const ix = mkIx([10, 10.1, 12], [NaN, NaN, NaN], iso);
    const p = proj(10); // cycles of window 400-425 are 2 s = 20 px apart; the other window is ignored
    expect(clickableSpectrum(ix, 0, "dia", 410, [4100, 100], p)).toBe(true);
    const far = proj(2); // 4 px apart: not distinct
    expect(clickableSpectrum(ix, 0, "dia", 410, [820, 20], far)).toBe(false);
  });
});
