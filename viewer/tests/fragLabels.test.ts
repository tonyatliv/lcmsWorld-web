// R5 (PLAN_FRAGMENTS 3.6-3.9): the pure half of the pane's fragment labels.
import { describe, expect, it } from "vitest";
import {
  AMBIGUOUS_TEXT,
  BORROWED_WARNING,
  borrowedFragments,
  buildFragmentLabels,
  findIdentification,
  formatPeptideMods,
  selectionIdentification,
} from "../src/ms2/fragLabels.ts";
import { fragmentIons } from "../src/annotations/fragments.ts";
import { MassMatcher } from "../src/annotations/matchSpectra.ts";
import { precursorMz } from "../src/annotations/masses.ts";
import type { Annotation } from "../src/annotations/parse.ts";
import type { Ms2Index } from "../src/format/ms2.ts";
import type { PaneSpectrum } from "../src/ui/spectrumPane.ts";

const ann = (over: Partial<Annotation>): Annotation => ({
  mz: 500,
  rt: 100,
  label: "PEPTIDEK",
  score: null,
  accession: "",
  mods: "",
  seq: "PEPTIDEK",
  charge: 2,
  modDeltas: [],
  ...over,
});

function ms2(rows: { mz: number; rt: number; charge?: number }[]): Ms2Index {
  const n = rows.length;
  return {
    count: n,
    rt: Float64Array.from(rows.map((r) => r.rt)),
    precursorMz: Float64Array.from(rows.map((r) => r.mz)),
    isoLo: new Float32Array(n).fill(NaN),
    isoHi: new Float32Array(n).fill(NaN),
    spectrumIndex: Uint32Array.from({ length: n }, (_, i) => i),
    parentIndex: new Uint32Array(n),
    window: new Uint16Array(n),
    charge: Uint8Array.from(rows.map((r) => r.charge ?? 0)),
    flags: new Uint8Array(n),
    block: new Uint32Array(n),
    firstPeak: new Uint32Array(n),
    nPeaks: new Uint32Array(n),
    collisionEnergy: new Float32Array(n),
    precursorIntensity: new Float32Array(n),
  };
}

function specOf(mzs: number[]): PaneSpectrum {
  return {
    mz: Float64Array.from(mzs),
    intensity: Float32Array.from(mzs.map((_, i) => 100 - i)),
    centroid: true,
  };
}

const TOL = { unit: "ppm", value: 20 } as const;

describe("formatPeptideMods (3.7)", () => {
  it("puts each mass in brackets after its residue", () => {
    expect(formatPeptideMods("PEPTMVK", [[5, 15.994915], [7, 8.013572]])).toBe("PEPTM[+15.995]VK[+8.014]");
  });
  it("N-terminal before the first residue, C-terminal after the last", () => {
    expect(formatPeptideMods("PEPT", [[0, 42.010565], [5, -18.010565]])).toBe("[+42.011]PEPT[-18.011]");
  });
  it("keeps the order and stacks several modifications of one residue", () => {
    expect(formatPeptideMods("PEK", [[2, 79.966331], [2, 14.01565], [1, 1.0]])).toBe("P[+1.000]E[+79.966][+14.016]K");
  });
});

describe("findIdentification (3.6)", () => {
  it("rule a wins and the best-scoring row of the spectrum answers", () => {
    const anns = [
      ann({ spectrumIndex: 3, score: 5, placedBy: "native" }),
      ann({ spectrumIndex: 3, score: 9, label: "OTHER", seq: "OTHERK", mz: 900 }),
      ann({ spectrumIndex: 4, score: 99 }),
    ];
    const got = findIdentification(3, anns, ms2([{ mz: 500, rt: 100 }]), new MassMatcher([]));
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.ann.score).toBe(9);
    expect(got.ann.label).toBe("OTHER");
    expect(got.how).toBe("native");
  });

  it("a scan= link reports rule b", () => {
    const got = findIdentification(1, [ann({ spectrumIndex: 1, placedBy: "scan" })], ms2([{ mz: 500, rt: 100 }]), new MassMatcher([]));
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.how).toBe("scan");
  });

  it("rule c answers when no native ID links, and reports its ambiguity", () => {
    const anns = [ann({ mz: 500.001, rt: 100.5 })];
    const got = findIdentification(0, anns, ms2([{ mz: 500.001, rt: 100.5, charge: 2 }]), new MassMatcher(anns));
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.how).toBe("mass");
    const two = [ann({ mz: 500.0, rt: 100, seq: "PEPTIDEK" }), ann({ mz: 500.001, rt: 100, seq: "PEPTIDEL", label: "PEPTIDEL" })];
    expect(findIdentification(0, two, ms2([{ mz: 500.0, rt: 100 }]), new MassMatcher(two))).toEqual({ ambiguous: 2 });
  });

  it("nothing answers for a spectrum with no candidate", () => {
    expect(findIdentification(0, [], ms2([{ mz: 500, rt: 100 }]), new MassMatcher([]))).toBeNull();
  });
});

describe("buildFragmentLabels (3.5/3.7/3.8)", () => {
  it("all ions present match and the line names peptide, charge, counts, source and rule", () => {
    const ions = fragmentIons("PEPTIDEK", [], 2, true);
    const a = ann({ mz: precursorMz("PEPTIDEK", [], 2) });
    const r = buildFragmentLabels(a, specOf(ions.map((i) => i.mz)), TOL, true, "native");
    expect(r.labels).toHaveLength(ions.length);
    expect(r.text).toContain("PEPTIDEK");
    expect(r.text).toContain("2+");
    expect(r.text).toContain(`${ions.length} of ${ions.length} ions`);
    expect(r.text).toContain("ions calculated");
    expect(r.text).toContain("by spectrum ID");
  });

  it("a peaks absence shows in the counts; ppm is signed and the label keeps the charge", () => {
    const withA = fragmentIons("PEPTIDEK", [], 2, true);
    const withoutA = withA.filter((i) => i.type !== "a");
    const a = ann({ mz: precursorMz("PEPTIDEK", [], 2) });
    const r = buildFragmentLabels(a, specOf(withoutA.map((i) => i.mz)), TOL, false, "mass");
    expect(r.labels.every((l) => l.type !== "a")).toBe(true);
    expect(r.text).toContain(`${withoutA.length} of ${withoutA.length} ions`); // a ions are not calculated at all
    expect(r.text).toContain("by m/z and time");
    // a peak 10 ppm above the ion reads +10 ppm; the label shows a charge above 1
    const ion = withoutA[0];
    const off = buildFragmentLabels(a, specOf([ion.mz * 1.00001]), TOL, true, "native");
    expect(off.labels).toHaveLength(1);
    expect(off.labels[0].ppm).toBeCloseTo(10, 1);
    expect(off.labels[0].charge).toBe(ion.charge);
  });

  it("3.5 failure: the plan's wording and no labels", () => {
    const a = ann({ mz: precursorMz("PEPTIDEK", [], 2) + 5 });
    const r = buildFragmentLabels(a, specOf([500]), TOL, true, "native");
    expect(r.labels).toHaveLength(0);
    expect(r.text).toContain("the modifications do not explain the precursor mass");
  });

  it("no ion data and a too-short peptide say so", () => {
    const noSeq = ann({ seq: undefined, charge: undefined, modDeltas: undefined, label: "MYLABEL" });
    expect(buildFragmentLabels(noSeq, specOf([500]), TOL, true, "native").text).toContain("MYLABEL: this identification carries no sequence");
    const oneResidue = ann({ seq: "A", label: "A", mz: precursorMz("A", [], 2) });
    expect(buildFragmentLabels(oneResidue, specOf([500]), TOL, true, "native").text).toContain("too short");
  });

  it("mzCalculated rows add the note and skip the mass check", () => {
    const a = ann({ mz: precursorMz("PEPTIDEK", [], 2) + 50, mzCalculated: true });
    const r = buildFragmentLabels(a, specOf([]), TOL, true, "scan");
    expect(r.text).toContain("m/z calculated from the sequence");
    expect(r.text).toContain("by scan= in the ID");
    expect(r.text).not.toContain("do not explain");
  });

  it("the modification rendering reaches the line", () => {
    const mods: [number, number][] = [[4, 15.994915]];
    const a = ann({ seq: "PEPMK", label: "PEPMK[O]", modDeltas: mods, mz: precursorMz("PEPMK", mods, 2) });
    const r = buildFragmentLabels(a, specOf([]), TOL, true, "native");
    expect(r.text).toContain("PEPM[+15.995]K"); // position 4 = the M, bracket after it
  });

  it("the ambiguity line is the plan's wording", () => {
    expect(AMBIGUOUS_TEXT).toBe("several identifications fit this spectrum");
  });
});

describe("selectionIdentification (3.9 amendment)", () => {
  // two cycles of the same precursor at 33 s and 36 s
  const ix = ms2([
    { mz: 464.73, rt: 33, charge: 2 },
    { mz: 464.73, rt: 36, charge: 2 },
  ]);
  const at = (row: number, over: Partial<Annotation>): Annotation =>
    ann({ spectrumIndex: row, mz: 464.73, rt: row === 0 ? 33 : 36, ...over });

  it("every member's native link, one peptide: the best score answers, no warning", () => {
    const anns = [at(0, { score: 5 }), at(1, { score: 9 })];
    const got = selectionIdentification([0, 1], anns, ix, new MassMatcher(anns));
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.ann.score).toBe(9);
    expect(got.how).toBe("native");
  });

  it("members on different peptides fall to the merged query - here ambiguous", () => {
    const anns = [at(0, { seq: "PEPTIDEK" }), at(1, { seq: "PEPTIDEL", label: "PEPTIDEL" })];
    expect(selectionIdentification([0, 1], anns, ix, new MassMatcher(anns))).toEqual({ ambiguous: 2 });
  });

  it("no native links at all: rule c against the weighted/mean query says selection", () => {
    const anns = [ann({ mz: 464.73, rt: 34 })];
    const got = selectionIdentification([0, 1], anns, ix, new MassMatcher(anns));
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.how).toBe("selection"); // rt 34 is inside +-5 s of the mean 34.5
  });

  it("a selection with no usable precursor answers nothing", () => {
    const empty = ms2([{ mz: NaN, rt: NaN }]);
    expect(selectionIdentification([0], [ann({ mz: 464.73, rt: 33 })], empty, new MassMatcher([ann({})]))).toBeNull();
  });
});

describe("borrowedFragments (3.9 amendment)", () => {
  it("a consensus identification: ions, line, no warning, no matched count", () => {
    const r = borrowedFragments(ann({ mz: precursorMz("PEPTIDEK", [], 2) }), true, "native");
    expect(r.ions).toHaveLength(21);
    expect(r.warning).toBeNull();
    expect(r.text).toContain("21 ions");
    expect(r.text).toContain("by spectrum ID");
    expect(r.text).not.toMatch(/\d+ of \d+ ions/); // nothing was matched against peaks
  });
  it("a synthesized identification carries the warning", () => {
    const r = borrowedFragments(ann({ mz: precursorMz("PEPTIDEK", [], 2) }), false, "selection");
    expect(r.warning).toBe(BORROWED_WARNING);
    expect(r.text).toContain("identification of the merged selection");
    expect(r.ions).toHaveLength(14); // a ions off is respected here too
  });
});

describe("stored ions in the pane (R7, 3.8)", () => {
  // other 2+ "precursor ion", y3 2+, other 1+ "loss of water" - all matchable peaks
  const store = {
    mz: Float32Array.from([464.7347, 297.13, 120.08]),
    info: Uint8Array.from([3, 2, 0, 1, 2, 2, 3, 0, 3, 1, 0, 2]),
    names: ["", "precursor ion", "loss of water"],
  };
  it("a row with stored ions says so, and its other ions arrive named", () => {
    const a = ann({ mz: precursorMz("PEPTIDEK", [], 2), ionStart: 0, ionCount: 3 });
    const r = buildFragmentLabels(a, specOf([464.7347, 297.13, 120.08]), TOL, true, "native", undefined, store);
    expect(r.text).toContain("ions from the file");
    expect(r.text).not.toContain("ions calculated");
    expect(r.labels).toHaveLength(3);
    expect(r.labels.filter((l) => l.type === "other").map((l) => l.name).sort()).toEqual(["loss of water", "precursor ion"]);
    // the same row without the store calculates instead
    expect(buildFragmentLabels(a, specOf([464.7347, 297.13, 120.08]), TOL, true, "native").text).toContain("ions calculated");
  });
  it("a borrowed identification uses the stored ions too", () => {
    const b = borrowedFragments(ann({ mz: precursorMz("PEPTIDEK", [], 2), ionStart: 0, ionCount: 3 }), true, "native", store);
    expect(b.text).toContain("ions from the file");
    expect(b.ions.some((i) => i.type === "other" && i.name === "precursor ion")).toBe(true);
  });
});
