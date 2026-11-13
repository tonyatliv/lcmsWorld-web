import { describe, expect, it } from "vitest";
import { rampTextureData, tOf, GRID_W, GRID_H, HEIGHT } from "../src/render/GridRenderer.ts";

describe("colour ramp", () => {
  const px = rampTextureData();
  it("is 256 RGBA8 with opaque alpha", () => {
    expect(px.length).toBe(256 * 4);
    for (let i = 0; i < 256; i++) expect(px[i * 4 + 3]).toBe(255);
  });
  it("runs dark blue (low) to white (high)", () => {
    expect(px[0] < 30 && px[2] > 40).toBe(true);
    expect(px[255 * 4] > 250 && px[255 * 4 + 1] > 250 && px[255 * 4 + 2] > 250).toBe(true);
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
