import { describe, expect, it } from "vitest";
import type { Ms2Index } from "../src/format/ms2.ts";
import { commonMzRange, mergeSpectra } from "../src/ms2/average.ts";
import { MERGE_MAX, mergeNeighbours } from "../src/ms2/select.ts";

function index(rows: { rt: number; pm?: number; z?: number; lo?: number; hi?: number; win?: number }[]): Ms2Index {
  const n = rows.length;
  const f64 = (f: (r: (typeof rows)[number]) => number) => Float64Array.from(rows.map(f));
  const f32 = (f: (r: (typeof rows)[number]) => number) => Float32Array.from(rows.map(f));
  return {
    count: n,
    rt: f64((r) => r.rt),
    precursorMz: f64((r) => r.pm ?? NaN),
    isoLo: f32((r) => r.lo ?? NaN),
    isoHi: f32((r) => r.hi ?? NaN),
    spectrumIndex: Uint32Array.from(rows.map((_, i) => i)),
    parentIndex: new Uint32Array(n),
    window: Uint16Array.from(rows.map((r) => r.win ?? 0xffff)),
    charge: Uint8Array.from(rows.map((r) => r.z ?? 0)),
    flags: new Uint8Array(n),
    block: new Uint32Array(n),
    firstPeak: new Uint32Array(n),
    nPeaks: new Uint32Array(n),
    collisionEnergy: new Float32Array(n),
    precursorIntensity: new Float32Array(n),
  };
}

describe("mergeNeighbours", () => {
  it("DIA: same window in the cycles before and after, nearest first", () => {
    // 3 windows per cycle, 5 cycles
    const rows = [];
    for (let c = 0; c < 5; c++) for (let w = 0; w < 3; w++) rows.push({ rt: c * 3 + w, lo: 400 + 25 * w, hi: 425 + 25 * w, win: w });
    const ix = index(rows);
    const anchor = 2 * 3 + 1; // cycle 2, window 1
    const nb = mergeNeighbours(ix, anchor, "dia");
    expect(nb.before).toEqual([4, 1]);
    expect(nb.after).toEqual([10, 13]);
  });

  it("DDA: same precursor within 10 ppm, same charge, within 60 s", () => {
    const ix = index([
      { rt: 0, pm: 500.0, z: 2 }, // 100 s before the anchor: too far
      { rt: 60, pm: 500.003, z: 2 }, // 6 ppm: yes
      { rt: 70, pm: 650.0, z: 2 }, // other precursor
      { rt: 80, pm: 500.0, z: 3 }, // other charge
      { rt: 100, pm: 500.001, z: 2 }, // the anchor
      { rt: 120, pm: 500.008, z: 2 }, // 14 ppm: no
      { rt: 130, pm: 499.998, z: 0 }, // charge unknown: yes
      { rt: 170, pm: 500.0, z: 2 }, // 70 s after: too far
    ]);
    const nb = mergeNeighbours(ix, 4, "dda");
    expect(nb.before).toEqual([1]);
    expect(nb.after).toEqual([6]);
  });

  it("DIA lists stop at MERGE_MAX per side", () => {
    const rows = [];
    // well past MERGE_MAX cycles on each side of the anchor, so the cap bites
    for (let c = 0; c < 2 * MERGE_MAX + 10; c++) rows.push({ rt: c, lo: 400, hi: 425, win: 0 });
    const nb = mergeNeighbours(index(rows), MERGE_MAX + 5, "dia");
    expect(nb.before.length).toBe(MERGE_MAX);
    expect(nb.after.length).toBe(MERGE_MAX);
  });
});

describe("mergeSpectra", () => {
  it("sums raw intensities in 10 ppm bins and records how many spectra have each peak", () => {
    const a = { mz: [200.0, 1000.0], intensity: [10, 100] };
    const b = { mz: [200.001, 1000.004, 1000.05], intensity: [30, 300, 5] };
    const m = mergeSpectra([a, b]);
    // 200.000/200.001 (5 ppm) and 1000.000/1000.004 (4 ppm) merge; 1000.05 (50 ppm) does not
    expect(m.mz.length).toBe(3);
    expect(m.intensity[0]).toBeCloseTo(40);
    expect(m.mz[0]).toBeCloseTo((200 * 10 + 200.001 * 30) / 40, 6);
    expect(m.intensity[1]).toBeCloseTo(400);
    expect(m.fraction[1]).toBe(1);
    expect(m.fraction[2]).toBe(0.5);
    expect(m.mz[2]).toBeCloseTo(1000.05, 6);
  });
  it("empty input", () => {
    expect(mergeSpectra([]).mz.length).toBe(0);
  });
});

describe("the overlay and the merged view have one m/z range", () => {
  it("covers every selected spectrum, sorted or not, and the merged one is inside it", () => {
    const a = { mz: [100, 200, 300], intensity: [10, 100, 5] };
    const b = { mz: [400, 99.9999, 250], intensity: [30, 20, 50] };
    const [lo, hi] = commonMzRange([a, b])!;
    expect([lo, hi]).toEqual([99.9999, 400]);
    const m = mergeSpectra([a, b]);
    for (const mz of m.mz) {
      expect(mz).toBeGreaterThanOrEqual(lo);
      expect(mz).toBeLessThanOrEqual(hi);
    }
  });
  it("counts spectra the overlay does not draw (it shows the first 8)", () => {
    const sel = Array.from({ length: 12 }, (_, i) => ({ mz: [100, 500 + 100 * i], intensity: [1, 1] }));
    expect(commonMzRange(sel)).toEqual([100, 1600]);
  });
  it("no peaks: no range", () => {
    expect(commonMzRange([{ mz: [], intensity: [] }])).toBeNull();
  });
});
