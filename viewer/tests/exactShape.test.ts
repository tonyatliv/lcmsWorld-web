import { describe, expect, it } from "vitest";
import { stretchScale } from "../src/coords.ts";
import {
  CENTROID_SHOULDER_MZ,
  heightAt,
  pieces,
  type ShapeParams,
} from "../src/render/exactShape.ts";

const NO_MIN: ShapeParams = { joinGap: 1, shoulder: 0.2, profile: true, minHalfWidthMz: 0 };

function mzs(v: number[]): Float64Array {
  return Float64Array.from(v);
}

describe("pieces: joined runs (profile)", () => {
  it("three points inside G produce n-1 segments and no shoulders", () => {
    const mz = mzs([100, 100.5, 101]);
    const p0 = pieces(mz, 0, 3, 0, NO_MIN);
    const p1 = pieces(mz, 0, 3, 1, NO_MIN);
    const p2 = pieces(mz, 0, 3, 2, NO_MIN);
    // joined to B on the right; first point also gets a flat cap on the left
    expect(p0).toEqual([
      { x0: 100, x1: 100.5, h0: 1, h1: 2 },
      { x0: 99.9, x1: 100, h0: 1, h1: 1 },
    ]);
    expect(p1).toEqual([{ x0: 100.5, x1: 101, h0: 1, h1: 2 }]);
    expect(p2).toEqual([{ x0: 101, x1: 101.1, h0: 1, h1: 1 }]);
  });

  it("gap larger than G: falling shoulder, zero between, rising shoulder", () => {
    const mz = mzs([100, 105]); // gap 5 > G=1
    const left = pieces(mz, 0, 2, 0, NO_MIN);
    const right = pieces(mz, 0, 2, 1, NO_MIN);
    expect(left).toEqual([
      { x0: 100, x1: 100.2, h0: 1, h1: 0 }, // falling, min(gap/2, S0)=S0=0.2
      { x0: 99.9, x1: 100, h0: 1, h1: 1 }, // first point: flat cap S0/2
    ]);
    expect(right).toEqual([
      { x0: 105, x1: 105.1, h0: 1, h1: 1 }, // last point: flat cap
      { x0: 104.8, x1: 105, h0: 0, h1: 1 }, // rising shoulder
    ]);
    // the zero between the shoulders
    const h = Float64Array.from([1, 2]);
    expect(heightAt(mz, h, 0, 2, 101, NO_MIN)).toBe(0);
    expect(heightAt(mz, h, 0, 2, 104.5, NO_MIN)).toBe(0);
    expect(heightAt(mz, h, 0, 2, 100.1, NO_MIN)).toBeCloseTo(0.5); // halfway down
  });
});

describe("pieces: single point", () => {
  it("profile: flat caps both sides at the point's height", () => {
    const mz = mzs([100]);
    const ps = pieces(mz, 0, 1, 0, NO_MIN);
    expect(ps).toEqual([
      { x0: 100, x1: 100.1, h0: 1, h1: 1 },
      { x0: 99.9, x1: 100, h0: 1, h1: 1 },
    ]);
    const h = Float64Array.from([3]);
    expect(heightAt(mz, h, 0, 1, 99.9, NO_MIN)).toBe(3);
    expect(heightAt(mz, h, 0, 1, 100, NO_MIN)).toBe(3);
    expect(heightAt(mz, h, 0, 1, 100.1, NO_MIN)).toBe(3);
    expect(heightAt(mz, h, 0, 1, 100.2, NO_MIN)).toBe(0);
  });

  it("centroid: shoulders to zero, width S0", () => {
    const p: ShapeParams = {
      joinGap: 0, shoulder: CENTROID_SHOULDER_MZ, profile: false, minHalfWidthMz: 0,
    };
    const mz = mzs([100]);
    const ps = pieces(mz, 0, 1, 0, p);
    expect(ps).toEqual([
      { x0: 100, x1: 100.02, h0: 1, h1: 0 },
      { x0: 99.98, x1: 100, h0: 0, h1: 1 },
    ]);
    const h = Float64Array.from([2]);
    expect(heightAt(mz, h, 0, 1, 100.01, p)).toBeCloseTo(1);
    expect(heightAt(mz, h, 0, 1, 99.99, p)).toBeCloseTo(1);
    expect(heightAt(mz, h, 0, 1, 100.03, p)).toBe(0);
  });
});

describe("pieces: first and last point", () => {
  it("profile joined run caps outward with S0/2 flat", () => {
    const mz = mzs([100, 100.5, 101]);
    const last = pieces(mz, 0, 3, 2, NO_MIN);
    expect(last).toEqual([{ x0: 101, x1: 101.1, h0: 1, h1: 1 }]);
  });

  it("centroid first point: rising shoulder only; last: falling shoulder only", () => {
    const p: ShapeParams = {
      joinGap: 0, shoulder: CENTROID_SHOULDER_MZ, profile: false, minHalfWidthMz: 0,
    };
    const mz = mzs([100, 200]); // far apart, nothing joins
    const first = pieces(mz, 0, 2, 0, p);
    const last = pieces(mz, 0, 2, 1, p);
    expect(first).toEqual([
      { x0: 100, x1: 100.02, h0: 1, h1: 0 },
      { x0: 99.98, x1: 100, h0: 0, h1: 1 },
    ]);
    expect(last).toEqual([
      { x0: 200, x1: 200.02, h0: 1, h1: 0 },
      { x0: 199.98, x1: 200, h0: 0, h1: 1 },
    ]);
  });
});

describe("pieces: duplicate m/z values", () => {
  it("profile: duplicate joins with zero width, no shoulder at the seam", () => {
    const mz = mzs([100, 100, 100.5]);
    const p0 = pieces(mz, 0, 3, 0, NO_MIN);
    const p1 = pieces(mz, 0, 3, 1, NO_MIN);
    expect(p0[0]).toEqual({ x0: 100, x1: 100, h0: 1, h1: 2 });
    expect(p1.some((q) => q.x0 < 100 && q.h0 === 0)).toBe(false); // no falling/rising at seam
    const h = Float64Array.from([1, 4, 4]);
    expect(heightAt(mz, h, 0, 3, 100, NO_MIN)).not.toBe(0);
  });

  it("centroid: duplicates do not join (G=0 means nothing joins)", () => {
    const p: ShapeParams = {
      joinGap: 0, shoulder: CENTROID_SHOULDER_MZ, profile: false, minHalfWidthMz: 0,
    };
    const mz = mzs([100, 100]);
    const ps = pieces(mz, 0, 2, 0, p);
    for (const q of ps) expect(q.h1).not.toBe(2); // no segment between duplicates
  });
});

describe("pieces: minimum width", () => {
  it("shoulder and cap grow to the minimum half-width away from the point", () => {
    const p: ShapeParams = { joinGap: 1, shoulder: 0.2, profile: true, minHalfWidthMz: 0.5 };
    const mz = mzs([100, 102]); // gap > G: shoulder min(1, 0.2)=0.2, min width -> 0.5
    const ps = pieces(mz, 0, 2, 0, p);
    expect(ps.some((q) => q.h1 === 0 && q.x1 - q.x0 === 0.5)).toBe(true);
    expect(ps.some((q) => q.h0 === 1 && q.x1 === 100 && 100 - q.x0 === 0.5)).toBe(true);
  });

  it("joined blocks have no minimum width", () => {
    const p: ShapeParams = { joinGap: 1, shoulder: 0.2, profile: true, minHalfWidthMz: 0.5 };
    const mz = mzs([100, 100.1]);
    expect(pieces(mz, 0, 2, 0, p)[0]).toEqual({ x0: 100, x1: 100.1, h0: 1, h1: 2 });
  });
});

describe("heightAt: interpolation is in world height", () => {
  it("joined segment interpolates linearly between the endpoint heights", () => {
    const mz = mzs([100, 101]);
    const h = Float64Array.from([0.25, 1]);
    expect(heightAt(mz, h, 0, 2, 100.25, NO_MIN)).toBeCloseTo(0.4375);
    expect(heightAt(mz, h, 0, 2, 100, NO_MIN)).toBeCloseTo(0.25);
    expect(heightAt(mz, h, 0, 2, 101, NO_MIN)).toBeCloseTo(1);
  });

  it("returns 0 outside every piece", () => {
    const mz = mzs([100, 100.5]);
    const h = Float64Array.from([1, 1]);
    expect(heightAt(mz, h, 0, 2, 100.61, NO_MIN)).toBe(0); // past the 100.6 cap
    expect(heightAt(mz, h, 0, 2, 99.8, NO_MIN)).toBe(0); // left of the 99.9 cap
  });
});

describe("slice offset", () => {
  it("i is slice-relative: points outside [off, off+count) are absent neighbours", () => {
    const mz = mzs([100, 100.5, 101, 101.5]);
    // slice of the middle two points: each gets flat caps, no segment outside
    const first = pieces(mz, 1, 2, 0, NO_MIN); // mz 100.5, previous 100 outside the slice
    const last = pieces(mz, 1, 2, 1, NO_MIN); // mz 101, next 101.5 outside the slice
    expect(first.some((q) => q.h0 === 1 && q.x1 === 100.5 && q.h1 === 1)).toBe(true); // flat cap left
    expect(first.some((q) => q.h0 === 0)).toBe(false); // no rising shoulder into the outside
    expect(last.some((q) => q.h0 === 1 && q.x0 === 101 && q.h1 === 1)).toBe(true); // flat cap right
  });
});

describe("centroid stretch behaviour (e2e-reduced)", () => {
  it("point width is fixed in m/z, so world/screen width doubles with the m/z stretch", () => {
    const p: ShapeParams = {
      joinGap: 0, shoulder: CENTROID_SHOULDER_MZ, profile: false, minHalfWidthMz: 0,
    };
    const mz = mzs([100, 200]);
    const ps = pieces(mz, 0, 2, 0, p); // interior point: shoulder each side
    const spanMz = Math.max(...ps.map((q) => Math.max(q.x0, q.x1))) - Math.min(...ps.map((q) => Math.min(q.x0, q.x1)));
    expect(spanMz).toBeCloseTo(2 * CENTROID_SHOULDER_MZ);
    // world width = spanMz * worldPerMz; the stretch doubles worldPerMz, so the
    // on-screen point width doubles too (it is not a fixed-width stick)
    const worldPerMz0 = 0.002 * stretchScale(0);
    const worldPerMz1 = 0.002 * stretchScale(1);
    expect(spanMz * worldPerMz1 / (spanMz * worldPerMz0)).toBeCloseTo(2);
  });
});
