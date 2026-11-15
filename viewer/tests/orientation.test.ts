import { describe, expect, it } from "vitest";
import { orientationArrows } from "../src/ui/orientation.ts";

describe("orientationArrows", () => {
  it("at azimuth 0 the m/z arrow points right", () => {
    const [mz] = orientationArrows(0, 0.7);
    expect(mz.label).toBe("m/z");
    expect(mz.x).toBeGreaterThan(0.5);
  });

  it("the intensity arrow always points up", () => {
    for (const az of [0, Math.PI / 4, Math.PI / 2, Math.PI, (5 * Math.PI) / 4]) {
      for (const el of [0.05, 0.7, 1.5]) {
        const int = orientationArrows(az, el).find((a) => a.label === "int.")!;
        expect(int.y).toBeLessThan(0);
      }
    }
  });

  it("rotating the azimuth by 180 degrees reverses the m/z and time arrows", () => {
    for (const el of [0.2, 0.7, 1.3]) {
      const a0 = orientationArrows(0, el);
      const a180 = orientationArrows(Math.PI, el);
      for (const label of ["m/z", "time"]) {
        const a = a0.find((x) => x.label === label)!;
        const b = a180.find((x) => x.label === label)!;
        expect(b.x).toBeCloseTo(-a.x, 6);
        expect(b.y).toBeCloseTo(-a.y, 6);
      }
    }
  });

  it("arrows pointing away carry negative depth (drawn at 50 %)", () => {
    // at azimuth 0 the +z (time) axis points toward the viewer; -elevation-1.5
    // with azimuth 0 keeps it so; at azimuth pi it points away
    const t0 = orientationArrows(0, 0.7).find((a) => a.label === "time")!;
    const tPi = orientationArrows(Math.PI, 0.7).find((a) => a.label === "time")!;
    expect(t0.depth).toBeGreaterThan(0);
    expect(tPi.depth).toBeLessThan(0);
  });
});
