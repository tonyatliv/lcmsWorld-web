// R4 (PLAN_FRAGMENTS 3.6c): matching an MS2 spectrum to its identification by
// m/z (10 ppm), charge (when both known) and RT (5 s), with the single-candidate rule.
import { describe, expect, it } from "vitest";
import { MASS_MATCH, MassMatcher, peptideKey } from "../src/annotations/matchSpectra.ts";
import type { Annotation } from "../src/annotations/parse.ts";
import type { Ms2Index } from "../src/format/ms2.ts";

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

describe("MassMatcher (3.6c)", () => {
  it("the single candidate within 10 ppm, matching charge and RT answers", () => {
    const m = new MassMatcher([ann({ mz: 500.001 }), ann({ mz: 900, rt: 200 })]);
    const got = m.match(ms2([{ mz: 500.002, rt: 101, charge: 2 }]), 0);
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.ann.mz).toBe(500.001);
    expect(got.how).toBe("mass");
  });

  it("11 ppm is outside; 9 ppm is inside", () => {
    const m = new MassMatcher([ann({ mz: 500 })]);
    expect(m.match(ms2([{ mz: 500 * 1.000011, rt: 100, charge: 2 }]), 0)).toBeNull();
    expect(m.match(ms2([{ mz: 500 * 1.000009, rt: 100, charge: 2 }]), 0)).not.toBeNull();
    expect(MASS_MATCH.ppm).toBe(10);
  });

  it("RT window is 5 s inclusive", () => {
    const m = new MassMatcher([ann({ mz: 500, rt: 100 })]);
    expect(m.match(ms2([{ mz: 500, rt: 105, charge: 2 }]), 0)).not.toBeNull();
    expect(m.match(ms2([{ mz: 500, rt: 105.2, charge: 2 }]), 0)).toBeNull();
  });

  it("charge must agree only when both sides know it", () => {
    const m = new MassMatcher([ann({ mz: 500, charge: 3 })]);
    expect(m.match(ms2([{ mz: 500, rt: 100, charge: 2 }]), 0)).toBeNull();
    expect(m.match(ms2([{ mz: 500, rt: 100, charge: 3 }]), 0)).not.toBeNull();
    expect(m.match(ms2([{ mz: 500, rt: 100 }]), 0)).not.toBeNull(); // spectrum charge unknown
    const unknownAnn = new MassMatcher([ann({ mz: 500, charge: undefined })]);
    expect(unknownAnn.match(ms2([{ mz: 500, rt: 100, charge: 2 }]), 0)).not.toBeNull(); // annotation charge unknown
  });

  it("two different peptides in the window answer nothing; the same peptide at two charges is one candidate", () => {
    const two = new MassMatcher([
      ann({ mz: 500.000, rt: 100, seq: "PEPTIDEK", label: "PEPTIDEK" }),
      ann({ mz: 500.001, rt: 100, seq: "PEPTIDEL", label: "PEPTIDEL" }),
    ]);
    const amb = two.match(ms2([{ mz: 500.0005, rt: 100 }]), 0);
    expect(amb).toEqual({ ambiguous: true, peptides: 2 });
    const samePeptide = new MassMatcher([
      ann({ mz: 500.0, rt: 100, charge: 2, score: 10 }),
      ann({ mz: 500.0, rt: 100, charge: 3, score: 99, label: "PEPTIDEK/3" }),
    ]);
    const got = samePeptide.match(ms2([{ mz: 500.0, rt: 100, charge: 2 }]), 0);
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.ann.score).toBe(10); // only the charge-2 row is a candidate here, but one peptide answered
  });

  it("the best-scoring row of the winning peptide answers; a modification is a different peptide", () => {
    const m = new MassMatcher([
      ann({ mz: 500, rt: 100, score: 5 }),
      ann({ mz: 500, rt: 102, score: 42 }),
      ann({ mz: 500, rt: 300, score: 99, modDeltas: [[3, 79.966331]] }), // same label, different peptide, far away
    ]);
    const got = m.match(ms2([{ mz: 500, rt: 100.5, charge: 2 }]), 0);
    expect(got).not.toBeNull();
    if (got === null || "ambiguous" in got) return;
    expect(got.ann.score).toBe(42);
    // bring the modified variant into the window: two peptides, no answer
    const two = new MassMatcher([
      ann({ mz: 500, rt: 100, score: 5 }),
      ann({ mz: 500, rt: 100, score: 99, modDeltas: [[3, 79.966331]] }),
    ]);
    expect(two.match(ms2([{ mz: 500, rt: 100, charge: 2 }]), 0)).toEqual({ ambiguous: true, peptides: 2 });
  });

  it("rows without an m/z or RT can never match", () => {
    const m = new MassMatcher([ann({ mz: NaN }), ann({ mz: 500, rt: NaN })]);
    expect(m.match(ms2([{ mz: 500, rt: 100 }]), 0)).toBeNull();
  });

  it("peptideKey separates sequence, positions and masses", () => {
    expect(peptideKey(ann({}))).toBe(peptideKey(ann({ label: "other", mods: "Oxidation" }))); // seq fields win
    expect(peptideKey(ann({}))).not.toBe(peptideKey(ann({ seq: "PEPTIDEL" })));
    expect(peptideKey(ann({}))).not.toBe(peptideKey(ann({ modDeltas: [[3, 79.966331]] })));
    expect(peptideKey(ann({ seq: undefined, label: "A", mods: "" }))).toBe(peptideKey(ann({ seq: undefined, label: "A", mods: "" })));
    expect(peptideKey(ann({ seq: undefined, label: "A", mods: "" }))).not.toBe(peptideKey(ann({ seq: undefined, label: "A", mods: "GG" })));
  });

  it("a spectrum with unusable m/z or RT answers nothing", () => {
    const m = new MassMatcher([ann({})]);
    expect(m.match(ms2([{ mz: NaN, rt: 1 }]), 0)).toBeNull();
    expect(m.match(ms2([{ mz: 500, rt: NaN }]), 0)).toBeNull();
  });

  it("matchQuery answers a free (m/z, RT, charge) query the same way (3.9 amendment)", () => {
    const m = new MassMatcher([ann({ mz: 500, rt: 100, charge: 2 })]);
    expect(m.matchQuery(500.001, 101, 2)).not.toBeNull();
    expect(m.matchQuery(500.001, 101, 3)).toBeNull(); // charge disagrees
    expect(m.matchQuery(500.001, 101, 0)).not.toBeNull(); // query charge unknown
    expect(m.matchQuery(500.001, 106.1, 2)).toBeNull(); // 6 s away
    expect(m.matchQuery(NaN, 100, 2)).toBeNull();
  });
});
