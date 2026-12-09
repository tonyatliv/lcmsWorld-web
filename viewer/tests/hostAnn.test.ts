// PLAN_EMBED E5: the per-item rules of the `annotations` message (3.7) — pure, no page.
import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotations/parse.ts";
import { hostItemToAnnotation, MAX_HOST_IONS, parseHostIons, sameAnnotation } from "../src/embed/hostAnn.ts";

const ok = (item: Record<string, unknown>) => {
  const r = hostItemToAnnotation(item, new Set());
  if ("reason" in r) throw new Error(`unexpected reject: ${r.reason}`);
  return r;
};
const reject = (item: Record<string, unknown>) => {
  const r = hostItemToAnnotation(item, new Set<string>());
  if ("ann" in r) throw new Error("unexpected accept");
  return r.reason;
};

describe("hostItemToAnnotation", () => {
  it("takes a minimal item with the file-row defaults", () => {
    const { ann, annId } = ok({ annId: "a1", label: "PEPTIDEK", mz: 412.2, rt: 120.5 });
    expect(annId).toBe("a1");
    expect(ann).toMatchObject({ mz: 412.2, rt: 120.5, label: "PEPTIDEK", score: null, accession: "", mods: "" });
    expect(ann.charge).toBeUndefined();
    expect(ann.spectrumId).toBeUndefined();
  });

  it("keeps the optional fields, trimming text and dropping an empty spectrum id", () => {
    const { ann } = ok({
      annId: "a",
      label: " x ",
      mz: 150,
      rt: 1,
      score: 42.5,
      accession: " P ",
      mods: " Ox ",
      spectrumId: "  ",
      rtStart: 10,
      rtStop: 20,
    });
    expect(ann).toMatchObject({ label: "x", score: 42.5, accession: "P", mods: "Ox", rtStart: 10, rtStop: 20 });
    expect(ann.spectrumId).toBeUndefined();
  });

  it("keeps #rrggbb color and labelColor and rejects any other form", () => {
    const { ann } = ok({ annId: "a", label: "x", mz: 150, rt: 1, color: "#1A2b3c", labelColor: "#ffffff" });
    expect(ann.color).toBe("#1A2b3c");
    expect(ann.labelColor).toBe("#ffffff");
    for (const bad of ["red", "#123", "1a2b3c", 7]) {
      expect(reject({ annId: "a", label: "x", mz: 150, rt: 1, color: bad })).toBe('color must be "#rrggbb"');
      expect(reject({ annId: "a", label: "x", mz: 150, rt: 1, labelColor: bad })).toBe('labelColor must be "#rrggbb"');
    }
  });

  it("cuts the label like a file row (60, ellipsis inside)", () => {
    const { ann } = ok({ annId: "a", label: "L".repeat(70), mz: 150, rt: 1 });
    expect(ann.label.length).toBe(60);
    expect(ann.label.endsWith("…")).toBe(true);
  });

  it("rejects missing or out-of-range keys and numbers", () => {
    expect(reject({ label: "X", mz: 150, rt: 1 })).toContain("annId");
    expect(reject({ annId: "", label: "X", mz: 150, rt: 1 })).toContain("annId");
    expect(reject({ annId: "a", label: " ", mz: 150, rt: 1 })).toContain("label");
    expect(reject({ annId: "a", label: "X", mz: 0, rt: 1 })).toContain("mz");
    expect(reject({ annId: "a", label: "X", mz: NaN, rt: 1 })).toContain("mz");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: -1 })).toContain("rt");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: "1" })).toContain("rt");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, score: "hi" })).toContain("score");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, accession: 3 })).toContain("accession");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, rtStart: 1 })).toContain("rtStart");
  });

  it("rejects a repeated annId in the same list", () => {
    const seen = new Set<string>();
    expect("ann" in hostItemToAnnotation({ annId: "a", label: "X", mz: 150, rt: 1 }, seen)).toBe(true);
    expect(reject2(seen, { annId: "a", label: "Y", mz: 160, rt: 2 })).toContain("duplicate");
  });

  it("takes charge, seq and modDeltas together, uppercasing the sequence", () => {
    const { ann } = ok({ annId: "a", label: "PEPT[+79.966]IDEK", mz: 150, rt: 1, charge: 2, seq: "peptidek", modDeltas: [[4, 79.966]] });
    expect(ann).toMatchObject({ charge: 2, seq: "PEPTIDEK", modDeltas: [[4, 79.966]] });
  });

  it("rejects one of the ion fields without the others", () => {
    const why = reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2 });
    expect(why).toContain("together");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, seq: "PEPTIDEK" })).toContain("together");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPTIDEK" })).toContain("together");
  });

  it("a residue outside the 20 is an error for the item (3.7), unlike a CSV row", () => {
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPXDEK", modDeltas: [] })).toContain("outside the 20");
  });

  it("checks the ion fields' shapes", () => {
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 0, seq: "PEPTIDEK", modDeltas: [] })).toContain("charge");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "", modDeltas: [] })).toContain("seq");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPTIDEK", modDeltas: [[99, 80]] })).toContain("modDeltas");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPTIDEK", modDeltas: [[0, NaN]] })).toContain("modDeltas");
    expect(reject({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPTIDEK", modDeltas: "x" })).toContain("modDeltas");
    // N-term (0) and C-term (n+1) positions are fine
    const { ann } = ok({ annId: "a", label: "X", mz: 150, rt: 1, charge: 2, seq: "PEPTIDEK", modDeltas: [[0, 42.011], [8, 0.032]] });
    expect(ann.modDeltas).toEqual([[0, 42.011], [8, 0.032]]);
  });
});

function reject2(seen: Set<string>, item: Record<string, unknown>): string {
  const r = hostItemToAnnotation(item, seen);
  if ("ann" in r) throw new Error("unexpected accept");
  return r.reason;
}

describe("sameAnnotation", () => {
  const base: Annotation = { mz: 150, rt: 10, label: "PEPTIDEK", score: 5, accession: "", mods: "" };
  it("recognises the spread copy placeBySpectrum returns", () => {
    const copy: Annotation = { ...base, rt: 12.5, spectrumIndex: 7, placedBy: "native" };
    expect(sameAnnotation(base, copy)).toBe(true);
    expect(sameAnnotation(base, base)).toBe(false); // the same object is matched by reference
  });
  it("separates items whose content differs", () => {
    expect(sameAnnotation(base, { ...base, label: "OTHER" })).toBe(false);
    expect(sameAnnotation(base, { ...base, score: 6 })).toBe(false);
    expect(sameAnnotation(base, { ...base, spectrumId: "scan=1" })).toBe(false);
  });
});

describe("parseHostIons", () => {
  it("turns each entry into a named 'other' ion with its colours", () => {
    const r = parseHostIons([
      { mz: 300.1, name: " y2-H2O ", color: "#c92a2a", labelColor: "#8a1c1c" },
      { mz: 98.06, name: "b1" },
    ]);
    expect(r).toEqual({
      ions: [
        { type: "other", pos: 0, charge: 1, mz: 300.1, name: "y2-H2O", color: "#c92a2a", labelColor: "#8a1c1c" },
        { type: "other", pos: 0, charge: 1, mz: 98.06, name: "b1" },
      ],
    });
  });

  it("names the first bad entry", () => {
    expect(parseHostIons("x")).toHaveProperty("error");
    expect(parseHostIons([{ mz: 0, name: "b1" }])).toEqual({ error: "ions.ions[0].mz must be a finite number > 0" });
    expect(parseHostIons([{ mz: 1, name: "b1" }, { mz: 2, name: " " }])).toEqual({ error: "ions.ions[1].name must be a non-empty string" });
    expect(parseHostIons([{ mz: 1, name: "b1", color: "blue" }])).toEqual({ error: 'ions.ions[0].color must be "#rrggbb"' });
    expect(parseHostIons(new Array(MAX_HOST_IONS + 1).fill({ mz: 1, name: "b1" }))).toHaveProperty("error");
  });
});
