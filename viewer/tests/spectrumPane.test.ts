import { describe, expect, it } from "vitest";
import { chooseLabels, ionLabelText, pctLabel } from "../src/ui/spectrumPane.ts";

describe("chooseLabels: m/z labels on the tallest peaks in view", () => {
  it("tallest first, never overlapping, only in view, capped", () => {
    const px = [10, 20, 60, 100, 300, 500];
    const rel = [0.5, 0.9, 0.3, 0.8, 1.0, 0.7];
    // in view 0..400: 300 (1.0), 20 (0.9), 100 (0.8); 10 is too close to 20; 60 next
    expect(chooseLabels(px, rel, 0, 400, 30, 10, 0.02)).toEqual([4, 1, 3, 2]);
    expect(chooseLabels(px, rel, 0, 400, 30, 2, 0.02)).toEqual([4, 1]);
  });
  it("zooming in (peaks further apart) labels more of them", () => {
    const mz = [100, 100.1, 100.2, 100.3, 100.4];
    const rel = [1, 0.8, 0.6, 0.4, 0.2];
    const at = (pxPerMz: number) => mz.map((v) => (v - 100) * pxPerMz);
    expect(chooseLabels(at(100), rel, 0, 1000, 38, 20, 0.02).length).toBe(2); // 10 px apart
    expect(chooseLabels(at(1000), rel, 0, 1000, 38, 20, 0.02).length).toBe(5); // 100 px apart
  });
  it("peaks too small to see get none; stretching the height brings them in", () => {
    expect(chooseLabels([10, 200], [1, 0.01], 0, 400, 30, 10, 0.02)).toEqual([0]);
    expect(chooseLabels([10, 200], [10, 0.1], 0, 400, 30, 10, 0.02)).toEqual([0, 1]); // x10, clipped
  });
});

describe("pctLabel", () => {
  it("formats the stretched percent axis", () => {
    expect(pctLabel(100)).toBe("100");
    expect(pctLabel(2.5)).toBe("2.5");
    expect(pctLabel(0.25)).toBe("0.25");
  });
});

describe("ionLabelText (3.7, R7)", () => {
  it("letters for a/b/y, the file's ion-type name for other", () => {
    expect(ionLabelText({ type: "b", pos: 5, charge: 1 })).toBe("b5");
    expect(ionLabelText({ type: "y", pos: 3, charge: 2 })).toBe("y3 2+");
    expect(ionLabelText({ type: "other", pos: 0, charge: 1, name: "precursor ion" })).toBe("precursor ion");
    expect(ionLabelText({ type: "other", pos: 0, charge: 2, name: "immonium" })).toBe("immonium 2+");
    expect(ionLabelText({ type: "other", pos: 0, charge: 1 })).toBe("ion"); // a name the table never got
  });
});
