import { describe, expect, it } from "vitest";
import { heightAt, pieces, SHOULDER_MAX_MZ, type ShapeParams } from "../src/render/exactShape.ts";

const P: ShapeParams = { zeroGap: 0.5, minHalfWidthMz: 0, hasGhosts: true };
const NONE = NaN;

describe("exactShape revision 2 (PLAN_FIX2 E2)", () => {
  it("joins every neighbouring pair inside the zero gap", () => {
    const mz = Float64Array.from([100, 100.01, 100.03, 100.2]);
    const h = [1, 2, 3, 4];
    for (let i = 0; i < 3; i++) {
      expect(pieces(mz, 0, 4, i, NONE, P)[0]).toEqual({ x0: mz[i], x1: mz[i + 1], h0: 1, h1: 2 });
    }
    // no blank between first and last point
    for (let x = 100; x <= 100.2; x += 0.001) expect(heightAt(mz, h, 0, 4, NONE, 0, x, P)).toBeGreaterThan(0);
    expect(heightAt(mz, h, 0, 4, NONE, 0, 100.005, P)).toBeCloseTo(1.5, 9);
    expect(heightAt(mz, h, 0, 4, NONE, 0, 100.115, P)).toBeCloseTo(3.5, 9);
  });

  it("spacing that grows with m/z is still joined (no global spacing threshold)", () => {
    const mz = Float64Array.from([300, 300.0006, 1600, 1600.009, 1600.018]);
    expect(pieces(mz, 2, 3, 0, NONE, P)[0]).toEqual({ x0: 1600, x1: 1600.009, h0: 1, h1: 2 });
    expect(pieces(mz, 0, 2, 0, NONE, P)[0]).toEqual({ x0: 300, x1: 300.0006, h0: 1, h1: 2 });
  });

  it("a gap above the zero gap gives two shoulders with zero between", () => {
    const mz = Float64Array.from([100, 102]);
    const h = [5, 7];
    const a = pieces(mz, 0, 2, 0, NONE, P);
    expect(a[0]).toEqual({ x0: 100, x1: 100 + SHOULDER_MAX_MZ, h0: 1, h1: 0 });
    const b = pieces(mz, 0, 2, 1, NONE, P);
    expect(b[1]).toEqual({ x0: 102 - SHOULDER_MAX_MZ, x1: 102, h0: 0, h1: 1 });
    expect(heightAt(mz, h, 0, 2, NONE, 0, 101, P)).toBe(0);
    expect(heightAt(mz, h, 0, 2, NONE, 0, 100.025, P)).toBeCloseTo(2.5, 9);
    expect(heightAt(mz, h, 0, 2, NONE, 0, 101.975, P)).toBeCloseTo(3.5, 9);
  });

  it("a shoulder is at most half the gap", () => {
    const mz = Float64Array.from([100, 100.06]);
    const p = { ...P, zeroGap: 0.01 };
    expect(pieces(mz, 0, 2, 0, NONE, p)[0].x1).toBeCloseTo(100.03, 12);
    expect(pieces(mz, 0, 2, 1, NONE, p)[1].x0).toBeCloseTo(100.03, 12);
  });

  it("zeroGap 0 joins across any gap", () => {
    const mz = Float64Array.from([100, 900]);
    expect(pieces(mz, 0, 2, 0, NONE, { ...P, zeroGap: 0 })[0]).toEqual({ x0: 100, x1: 900, h0: 1, h1: 2 });
  });

  it("the last point joins to its ghost", () => {
    const mz = Float64Array.from([100, 100.01]);
    const h = [1, 2];
    expect(pieces(mz, 0, 2, 1, 100.02, P)[0]).toEqual({ x0: 100.01, x1: 100.02, h0: 1, h1: 2 });
    expect(heightAt(mz, h, 0, 2, 100.02, 4, 100.015, P)).toBeCloseTo(3, 9);
  });

  it("without a ghost the last point gets a falling shoulder", () => {
    const mz = Float64Array.from([100, 100.01]);
    expect(pieces(mz, 0, 2, 1, NONE, P)[0]).toEqual({ x0: 100.01, x1: 100.01 + SHOULDER_MAX_MZ, h0: 1, h1: 0 });
  });

  it("first point: nothing on the left with ghosts, a rising shoulder without", () => {
    const mz = Float64Array.from([100, 100.01]);
    expect(pieces(mz, 0, 2, 0, NONE, P)).toHaveLength(1);
    const old = pieces(mz, 0, 2, 0, NONE, { ...P, hasGhosts: false });
    expect(old[1]).toEqual({ x0: 100 - SHOULDER_MAX_MZ, x1: 100, h0: 0, h1: 1 });
  });

  it("minimum width widens shoulders only", () => {
    const mz = Float64Array.from([100, 100.01, 105]);
    const p = { ...P, minHalfWidthMz: 0.2 };
    expect(pieces(mz, 0, 3, 0, NONE, p)[0]).toEqual({ x0: 100, x1: 100.01, h0: 1, h1: 2 }); // joined: unchanged
    expect(pieces(mz, 0, 3, 1, NONE, p)[0].x1).toBeCloseTo(100.21, 12);
    expect(pieces(mz, 0, 3, 2, NONE, p)[1].x0).toBeCloseTo(104.8, 12);
  });

  it("duplicate m/z values do not break the search", () => {
    const mz = Float64Array.from([100, 100, 100.01]);
    const h = [1, 3, 5];
    expect(heightAt(mz, h, 0, 3, NONE, 0, 100.005, P)).toBeCloseTo(4, 9);
  });

  it("works on a slice in the middle of the array", () => {
    const mz = Float64Array.from([1, 2, 100, 100.01, 100.02, 500]);
    const h = [9, 9, 1, 2, 3, 9];
    expect(heightAt(mz, h, 2, 3, NONE, 0, 100.015, P)).toBeCloseTo(2.5, 9);
    expect(heightAt(mz, h, 2, 3, NONE, 0, 99, P)).toBe(0);
  });
});
