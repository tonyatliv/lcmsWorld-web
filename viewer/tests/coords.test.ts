import { describe, expect, it } from "vitest";
import {
  clampTarget,
  makeTransform,
  mzToWorld,
  rtToWorld,
  stretchScale,
  worldToMz,
  worldToRt,
} from "../src/coords.ts";
import type { Meta } from "../src/format/meta.ts";

const meta = {
  mz_min: 100,
  mz_max: 300,
  rt_min: 0,
  rt_max: 1200,
} as Meta;

describe("stretchScale", () => {
  it("maps slider [-10,10] as in the C++", () => {
    expect(stretchScale(0)).toBe(1);
    expect(stretchScale(1)).toBe(2);
    expect(stretchScale(10)).toBe(11);
    expect(stretchScale(-1)).toBe(1 / 2);
    expect(stretchScale(-10)).toBeCloseTo(1 / 11);
    // strictly increasing
    for (let s = -10; s < 10; s++) expect(stretchScale(s + 1)).toBeGreaterThan(stretchScale(s));
  });
});

describe("data <-> world round trips", () => {
  for (const s of [-10, -3, 0, 2, 7]) {
    it(`round-trips with stretch slider ${s}`, () => {
      const t = makeTransform(meta, s, s * 0.5);
      const targetMz = 173.25;
      const targetRt = 481.7;
      for (const [mz, rt] of [
        [100, 0],
        [300, 1200],
        [233.1234, 917.258],
        [targetMz, targetRt],
      ]) {
        const x = mzToWorld(mz, targetMz, t);
        const z = rtToWorld(rt, targetRt, t);
        expect(worldToMz(x, targetMz, t)).toBeCloseTo(mz, 10);
        expect(worldToRt(z, targetRt, t)).toBeCloseTo(rt, 10);
      }
    });
  }

  it("kx puts the mz span at 16/9 and the rt span at 1 (B7)", () => {
    const t = makeTransform(meta, 0, 0);
    expect(t.kx).toBeCloseTo(16 / 9 / 200);
    expect(t.kz).toBeCloseTo(1 / 1200);
    const targetMz = (meta.mz_min + meta.mz_max) / 2;
    const targetRt = (meta.rt_min + meta.rt_max) / 2;
    expect(mzToWorld(meta.mz_min, targetMz, t)).toBeCloseTo(-8 / 9);
    expect(mzToWorld(meta.mz_max, targetMz, t)).toBeCloseTo(8 / 9);
    expect(rtToWorld(meta.rt_min, targetRt, t)).toBeCloseTo(-0.5);
    expect(rtToWorld(meta.rt_max, targetRt, t)).toBeCloseTo(0.5);
  });
});

describe("clampTarget", () => {
  it("clamps into the data bbox", () => {
    expect(clampTarget(50, -100, meta)).toEqual({ mz: 100, rt: 0 });
    expect(clampTarget(500, 2000, meta)).toEqual({ mz: 300, rt: 1200 });
    expect(clampTarget(150, 300, meta)).toEqual({ mz: 150, rt: 300 });
  });
});
