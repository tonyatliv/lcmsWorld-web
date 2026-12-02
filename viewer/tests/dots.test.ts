import { describe, expect, it } from "vitest";
import type { Ms2Index } from "../src/format/ms2.ts";
import { MS2_DOT_CAP, buildPrecursorTree, thinToTarget, dotSpacingPx, thinPrecursors, visibleMs2Count, visibleMs2Points, type GroundProjection, uncrowded, CROWD_SHOWN } from "../src/ms2/dots.ts";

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

describe("thinPrecursors", () => {
  // X = mz, Y = rt (CSS px), never behind the camera
  const id: GroundProjection = { xm: 1, xr: 0, x0: 0, ym: 0, yr: 1, y0: 0, wm: 0, wr: 0, w0: 1 };
  const all = { mz0: -1e9, mz1: 1e9, rt0: -1e9, rt1: 1e9 };

  it("never draws two crosses closer than minPx, and keeps the one nearest the centre", () => {
    // centre of a 200x200 view is (100, 100); precursors 4 px apart around it (index sorted by RT)
    const ix = fakeIndex([10, 100, 100, 100], [10, 92, 96, 100]);
    const rows = thinPrecursors(ix, all, id, 200, 200, 12);
    expect(rows[0]).toBe(3); // exactly at the centre, drawn first
    expect(rows).not.toContain(2); // 4 px from row 3
    expect(rows).toContain(0); // far corner, still drawn
    for (const a of rows)
      for (const b of rows)
        if (a !== b) expect(Math.hypot(ix.precursorMz[a] - ix.precursorMz[b], ix.rt[a] - ix.rt[b])).toBeGreaterThanOrEqual(12);
  });

  it("many precursors are thinned, not cut off; zooming in shows a different, local set", () => {
    const rts: number[] = [];
    const mzs: number[] = [];
    for (let i = 0; i < 20000; i++) {
      rts.push(i % 500);
      mzs.push((i * 7.3) % 800);
    }
    const order = rts.map((_, i) => i).sort((a, b) => rts[a] - rts[b]);
    const ix = fakeIndex(order.map((i) => rts[i]), order.map((i) => mzs[i]));
    const rows = thinPrecursors(ix, all, id, 800, 500, 12);
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.length).toBeLessThanOrEqual(300);
    const zoom: GroundProjection = { xm: 4, xr: 0, x0: -1200, ym: 0, yr: 4, y0: -750, wm: 0, wr: 0, w0: 1 };
    const rows2 = thinPrecursors(ix, all, zoom, 800, 500, 3);
    expect(rows2.length).toBeGreaterThan(0);
    for (const r of rows2) {
      expect(ix.precursorMz[r]).toBeGreaterThanOrEqual(300);
      expect(ix.precursorMz[r]).toBeLessThanOrEqual(500);
    }
  });

  it("skips precursors off screen or behind the camera", () => {
    const ix = fakeIndex([10, 20, 30], [-50, 50, 50]);
    // W = 30 - rt: the RT-30 row is at W = 0 (behind)
    const pr: GroundProjection = { xm: 1, xr: 0, x0: 0, ym: 0, yr: 1, y0: 0, wm: 0, wr: 0, w0: 1 };
    expect(thinPrecursors(ix, all, pr, 100, 100, 1).sort()).toEqual([1, 2]);
    const behind: GroundProjection = { ...pr, wr: -1, w0: 30 };
    expect(thinPrecursors(ix, all, behind, 100, 100, 1).includes(2)).toBe(false);
  });

  it("spacing aims at ~200 markers on screen; all are drawn when fewer are in view", () => {
    expect(dotSpacingPx(1000, 700, 150)).toBe(3);
    const s = dotSpacingPx(1000, 700, 50000);
    expect(s).toBeGreaterThan(30);
    expect(s).toBeLessThan(60);
  });
});

describe("buildPrecursorTree", () => {
  it("holds every precursor once; representatives are the most intense in the node", () => {
    const n = 5000;
    const rts: number[] = [];
    const mzs: number[] = [];
    for (let i = 0; i < n; i++) {
      rts.push(i / 10);
      mzs.push(300 + ((i * 37) % 900));
    }
    const ix = fakeIndex(rts, mzs);
    for (let i = 0; i < n; i++) ix.precursorIntensity[i] = (i * 7919) % 1000;
    const tr = buildPrecursorTree(ix);
    expect(tr.count).toBe(n);
    expect([...tr.rows].sort((a, b) => a - b)).toEqual(rts.map((_, i) => i));
    // root representative = global maximum intensity
    let best = 0;
    for (let i = 1; i < n; i++) if (ix.precursorIntensity[i] > ix.precursorIntensity[best]) best = i;
    expect(tr.rep[0]).toBe(best);
  });

  it("identical positions do not recurse forever", () => {
    const ix = fakeIndex(new Array(100).fill(5), new Array(100).fill(500));
    const tr = buildPrecursorTree(ix);
    expect(tr.count).toBe(100);
  });
});

describe("thinToTarget", () => {
  const id: GroundProjection = { xm: 1, xr: 0, x0: 0, ym: 0, yr: 1, y0: 0, wm: 0, wr: 0, w0: 1 };
  const all = { mz0: -1e9, mz1: 1e9, rt0: -1e9, rt1: 1e9 };
  it("lands near 200 markers even when the data covers a corner of the screen", () => {
    const rts: number[] = [];
    const mzs: number[] = [];
    for (let i = 0; i < 30000; i++) {
      rts.push((i % 997) * 0.2); // data occupies 0..200 px of a 1000x700 view
      mzs.push(((i * 7.3) % 300));
    }
    const order = rts.map((_, i) => i).sort((a, b) => rts[a] - rts[b]);
    const ix = fakeIndex(order.map((i) => rts[i]), order.map((i) => mzs[i]));
    const { rows } = thinToTarget(ix, all, id, 1000, 700, buildPrecursorTree(ix));
    expect(rows.length).toBeGreaterThanOrEqual(120);
    expect(rows.length).toBeLessThanOrEqual(300);
  });
  it("draws every precursor when only a few are in view", () => {
    const ix = fakeIndex([10, 20, 30, 40], [100, 200, 300, 400]);
    const { rows } = thinToTarget(ix, all, id, 1000, 700, buildPrecursorTree(ix));
    expect(rows.sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });
});

describe("uncrowded: markers shown only when zoomed in close enough", () => {
  it("hidden while most visible precursors are thinned away, shown once most are kept", () => {
    expect(uncrowded(300, 3000)).toBe(false); // zoomed out on a dense run
    expect(uncrowded(Math.ceil(CROWD_SHOWN * 100) - 1, 100)).toBe(false);
    expect(uncrowded(Math.ceil(CROWD_SHOWN * 100), 100)).toBe(true);
    expect(uncrowded(40, 40)).toBe(true); // everything visible is drawn
    expect(uncrowded(0, 0)).toBe(false);
  });
});
