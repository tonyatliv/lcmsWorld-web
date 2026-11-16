import { describe, expect, it } from "vitest";
import { tOf, GRID_W, GRID_H, HEIGHT } from "../src/render/GridRenderer.ts";
import { RAMP_SIZE, rampRgba } from "../src/render/rampData.ts";

describe("colour ramp", () => {
  const px = rampRgba();
  it("is 512 RGBA8 with opaque alpha", () => {
    expect(px.length).toBe(RAMP_SIZE * 4);
    expect(px.length).toBe(512 * 4);
    for (let i = 0; i < RAMP_SIZE; i++) expect(px[i * 4 + 3]).toBe(255);
  });
  it("starts at the C++ base colour", () => {
    expect([px[0], px[1], px[2]]).toEqual([0x94, 0xa5, 0xbc]);
  });
});

describe("height transform t()", () => {
  it("linear, sqrt, log match B7 and are ordered log > sqrt > linear", () => {
    const imax = 1e6;
    expect(tOf(0.5, 0, imax)).toBeCloseTo(0.5);
    expect(tOf(0.5, 1, imax)).toBeCloseTo(Math.sqrt(0.5));
    expect(tOf(0.5, 2, imax)).toBeCloseTo(Math.log2(1 + 0.5 * imax) / Math.log2(1 + imax));
    expect(tOf(0.5, 1, imax)).toBeGreaterThan(tOf(0.5, 0, imax));
    expect(tOf(0.5, 2, imax)).toBeGreaterThan(tOf(0.5, 1, imax));
    expect(tOf(1, 1, imax)).toBeCloseTo(1);
    expect(tOf(1, 2, imax)).toBeCloseTo(1);
  });
  it("grid constants match the Rust builder", () => {
    expect(GRID_W).toBe(128);
    expect(GRID_H).toBe(64);
    expect(HEIGHT).toBe(0.35);
  });
});
