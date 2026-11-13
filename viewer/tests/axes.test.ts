import { describe, expect, it } from "vitest";
import { niceStep, tickValues } from "../src/ui/axes.ts";

describe("niceStep", () => {
  it("picks 1/2/5 x 10^k steps", () => {
    expect(niceStep(1000, 10)).toBe(100);
    expect(niceStep(1000, 25)).toBe(50);
    expect(niceStep(1000, 60)).toBe(20);
    expect(niceStep(0.8, 4)).toBe(0.2);
    expect(niceStep(3.2, 10)).toBeCloseTo(0.5);
  });
});

describe("tickValues", () => {
  it("starts at a multiple of the step and stays inside the range", () => {
    const t = tickValues(402, 1007, 10);
    expect(t.step).toBe(100);
    expect(t.values[0]).toBe(500);
    expect(t.values[t.values.length - 1]).toBe(1000);
    expect(t.values.every((v) => v >= 402 && v <= 1007)).toBe(true);
  });
  it("minutes axis gives fractional labels at deep zoom", () => {
    const t = tickValues(3.1, 3.4, 8);
    expect(t.step).toBeLessThanOrEqual(0.05);
    expect(t.values.length).toBeGreaterThanOrEqual(6);
  });
});
