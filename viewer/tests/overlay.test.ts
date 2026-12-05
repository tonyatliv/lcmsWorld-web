// The host 3D overlay's parsing (user request 2026-12-05): every rule of
// parseOverlayLines, with the named errors the protocol promises.
import { describe, expect, it } from "vitest";
import { DEFAULT_COLOR, DEFAULT_WIDTH, MAX_LINES, MAX_POINTS, parseOverlayLines } from "../src/overlay/overlay.ts";

const line = (points: [number, number, number][], extra: Record<string, unknown> = {}) => ({ points, ...extra });

describe("parseOverlayLines", () => {
  it("accepts points and fills the defaults", () => {
    const r = parseOverlayLines([line([[100, 10, 0.5], [200, 20, 1]])]);
    expect("lines" in r).toBe(true);
    if (!("lines" in r)) return;
    expect(r.lines).toEqual([{ points: [[100, 10, 0.5], [200, 20, 1]], color: DEFAULT_COLOR, width: DEFAULT_WIDTH }]);
  });

  it("keeps a custom colour and width", () => {
    const r = parseOverlayLines([line([[1, 2, 3]], { color: "#00ff88", width: 4 })]);
    expect("lines" in r).toBe(true);
    if (!("lines" in r)) return;
    expect(r.lines[0].color).toBe("#00ff88");
    expect(r.lines[0].width).toBe(4);
  });

  it("accepts an empty set (the clear)", () => {
    expect(parseOverlayLines([])).toEqual({ lines: [] });
  });

  it("names the bad field", () => {
    const cases: [unknown, string][] = [
      ["nope", "overlay3d.lines must be an array"],
      [[null], "overlay3d.lines[0] must be an object"],
      [[{ points: [] }], "overlay3d.lines[0].points must be a non-empty array"],
      [[{ points: [[1, 2]] }], "overlay3d.lines[0].points[0] must be [mz, rt, height]"],
      [[{ points: [[1, 2, "3"]] }], "overlay3d.lines[0].points[0] must be [mz, rt, height]"],
      [[{ points: [[1, 2, NaN]] }], "overlay3d.lines[0].points[0] must be [mz, rt, height]"],
      [[{ points: [[1, 2, 3]], color: "red" }], 'overlay3d.lines[0].color must be "#rrggbb"'],
      [[{ points: [[1, 2, 3]], width: 0 }], "overlay3d.lines[0].width must be a positive number"],
      [[{ points: [[1, 2, 3]], width: -2 }], "overlay3d.lines[0].width must be a positive number"],
    ];
    for (const [input, why] of cases) {
      const r = parseOverlayLines(input);
      expect("error" in r, JSON.stringify(input)).toBe(true);
      if ("error" in r) expect(r.error).toContain(why);
    }
  });

  it("bounds the chunk", () => {
    const many = Array.from({ length: MAX_LINES + 1 }, () => line([[1, 2, 3]]));
    const r = parseOverlayLines(many);
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toContain(`max ${MAX_LINES}`);
    // one line with too many points: the total bound, named
    const pts = Array.from({ length: MAX_POINTS + 1 }, (_, i) => [i, 0, 0] as [number, number, number]);
    const r2 = parseOverlayLines([line(pts)]);
    expect("error" in r2).toBe(true);
    if ("error" in r2) expect(r2.error).toContain(`max ${MAX_POINTS}`);
  });
});
